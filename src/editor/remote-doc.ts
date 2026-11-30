/**
 * Remote document — a document that lives in ANOTHER process from the
 * windows showing it.
 *
 * In one page, several views of a document talk to it instantly
 * (doc-views.ts). Across processes every message takes time, so a view
 * cannot wait for the document before showing what the user typed. This
 * module is the prosemirror-collab model with the document's process as
 * the authority:
 *
 *   - `RemoteDocHost` IS the document: an `EditorState` with the
 *     document plugins (document-plugins.ts) and the undo history. It
 *     accepts a view's transaction only if the view had seen the
 *     current version; applies it (its plugins add their corrections);
 *     and tells every view what resulted.
 *   - `RemoteDocView` sits between one window's editor and the host. It
 *     applies the user's edit to the window at once, queues it, and
 *     keeps one queued transaction in flight. When the host's answer
 *     arrives it un-applies what is still pending, applies the host's
 *     steps, and re-applies the pending edits on top (rebasing). A
 *     transaction the host refuses is rolled back.
 *
 * Changes that carry no content (claiming or releasing an AI edit lock,
 * resolving a comment) and undo / redo are not applied optimistically:
 * they take effect when the host's broadcast arrives.
 *
 * Both classes speak plain JSON messages and know nothing about how
 * those travel. The rules here were worked out, and are fuzzed, in
 * tests/editor/doc-view-split-prototype.test.ts ("separate windows").
 * The ones a reader would not guess:
 *
 *   - A view accepts a document change only from the host or from the
 *     user. The user's edits are STAMPED on the way in; what the view's
 *     own plugins try to append carries no stamp and is refused. (An
 *     appended transaction cannot be recognised by its
 *     `appendedTransaction` meta: the state sets that after filtering.)
 *   - What a view builds from the host's messages is tagged sync-origin
 *     and lock-bypass, so the view's own read-only rules (a live view,
 *     an AI lock, read mode) let the document change under them.
 *   - AI edit locks are sent as STATE with every commit. Replaying
 *     claim / release transactions in a view would carry lock positions
 *     through that view's own un-apply and re-apply of pending edits,
 *     and they drift.
 *   - A lock claim waits in the view's queue in the view's coordinates
 *     and is translated to the host's when it is sent; a claim whose
 *     text has since gone is dropped.
 *   - Rebasing uses `Mapping.setMirror`, exactly as prosemirror-collab
 *     does, so a position inside an un-applied and re-applied step maps
 *     back to itself.
 */

import { EditorState, Plugin, PluginKey, Selection, type Transaction } from 'prosemirror-state';
import type { Node as PMNode, Schema } from 'prosemirror-model';
import { Step, Transform } from 'prosemirror-transform';
import { undo, redo, undoDepth, redoDepth } from 'prosemirror-history';
import { markSyncOrigin } from './sync-origin.js';
import { commentsKey, getCommentsState, type Thread } from './comments-plugin.js';
import { queueThreadAdds } from './comment-clipboard.js';
import { coordinatorKey, leaseRecords, markBypass, type LeaseRecord } from './ai/edit-coordinator.js';
import { FROM_HOST_META } from './doc-views.js';

// ── Messages ──────────────────────────────────────────────────────────

/** Transaction flags, as they cross between processes. */
export type Metas = Record<string, unknown>;

/** One transaction the host applied. */
export interface Delta {
  steps: unknown[];
  metas: Metas;
}

/** A view → the host. */
export type ToHost =
  | {
      t: 'edit';
      id: number;
      /** The host version this transaction was made against. */
      version: number;
      steps: unknown[];
      metas: Metas;
      selBefore: unknown;
      selAfter: unknown;
      /** Comment threads waiting for a pasted span to land. */
      pastedThreads?: Thread[];
    }
  | { t: 'undo' | 'redo'; id: number };

/** The host → a view. */
export type ToView =
  | {
      t: 'commit';
      seq: number;
      /** The view whose transaction this was, or null (the host's own). */
      origin: string | null;
      id: number | null;
      deltas: Delta[];
      locks: LeaseRecord[];
      undoDepth: number;
      redoDepth: number;
    }
  | { t: 'stale' | 'refused' | 'noop'; id: number };

/** What a view needs to start showing the document. */
export interface DocSnapshot {
  seq: number;
  doc: unknown;
  threads: Thread[];
  locks: LeaseRecord[];
  undoDepth: number;
  redoDepth: number;
}

// ── Shared helpers ────────────────────────────────────────────────────

/** Flags that cannot or must not cross: object references, the history
 *  plugin's bookkeeping, and this module's own stamps. */
const UNFORWARDABLE = new Set(['appendedTransaction', 'history$', FROM_HOST_META, 'remoteDocLocalEdit', 'syncOrigin']);

function metasOf(tr: Transaction): Metas {
  const out: Metas = {};
  const raw = (tr as unknown as { meta: Metas }).meta;
  for (const key of Object.keys(raw)) if (!UNFORWARDABLE.has(key)) out[key] = raw[key];
  return out;
}
function setMetas(tr: Transaction, metas: Metas): Transaction {
  for (const key of Object.keys(metas)) tr.setMeta(key, metas[key]);
  return tr;
}
const keyOf = (key: PluginKey): string => (key as unknown as { key: string }).key;
const COMMENTS_META = keyOf(commentsKey);
const LOCKS_META = keyOf(coordinatorKey);

/** Everything that crosses is JSON. */
const wire = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Lock positions map like the plugin maps them: the end leans left,
 *  everything else right. */
const mapLock = (positions: number[], map: (pos: number, assoc: number) => number): number[] =>
  positions.map((p, i) => map(p, i === 1 ? -1 : 1));

// ── The host ──────────────────────────────────────────────────────────

export class RemoteDocHost {
  private current: EditorState;
  private version = 0;
  private readonly views = new Set<string>();
  readonly stats = { edits: 0, stale: 0, refused: 0, commits: 0 };

  constructor(
    state: EditorState,
    /** Deliver a message to one view. */
    private readonly send: (view: string, msg: ToView) => void,
    /** The document changed (content or document-level plugin state). */
    private readonly onChange?: (docChanged: boolean) => void,
  ) {
    this.current = state;
  }

  /** The document. */
  get state(): EditorState {
    return this.current;
  }

  get seq(): number {
    return this.version;
  }

  get viewCount(): number {
    return this.views.size;
  }

  /** A window starts showing the document. Returns what it needs to
   *  build its editor; everything after reaches it through `send`. */
  attach(view: string): DocSnapshot {
    this.views.add(view);
    return wire({
      seq: this.version,
      doc: this.current.doc.toJSON(),
      threads: Array.from(getCommentsState(this.current).threads.values()),
      locks: leaseRecords(this.current),
      undoDepth: undoDepth(this.current) as number,
      redoDepth: redoDepth(this.current) as number,
    });
  }

  detach(view: string): void {
    this.views.delete(view);
  }

  /** A change made by the document itself, not by any view. */
  dispatch(tr: Transaction): boolean {
    return this.commit(null, null, tr);
  }

  private commit(origin: string | null, id: number | null, tr: Transaction): boolean {
    const before = this.current;
    const { state, transactions } = this.current.applyTransaction(tr);
    if (state === before) return false;
    this.current = state;
    this.version++;
    this.stats.commits++;
    const msg: ToView = wire({
      t: 'commit',
      seq: this.version,
      origin,
      id,
      deltas: transactions.map((t) => ({ steps: t.steps.map((s) => s.toJSON()), metas: metasOf(t) })),
      locks: leaseRecords(state),
      undoDepth: undoDepth(state) as number,
      redoDepth: redoDepth(state) as number,
    });
    for (const v of this.views) this.send(v, msg);
    this.onChange?.(transactions.some((t) => t.docChanged));
    return true;
  }

  receive(view: string, raw: ToHost): void {
    const msg = wire(raw);
    if (msg.t === 'undo' || msg.t === 'redo') {
      let ran = false;
      (msg.t === 'undo' ? undo : redo)(this.current, (tr) => {
        ran = this.commit(view, msg.id, tr);
      });
      if (!ran) this.send(view, { t: 'noop', id: msg.id });
      return;
    }
    if (msg.t !== 'edit') return;
    this.stats.edits++;
    if (msg.version !== this.version) {
      // Made against a version this document has moved past: the view
      // catches up and sends it again, rebased.
      this.stats.stale++;
      this.send(view, { t: 'stale', id: msg.id });
      return;
    }
    const schema: Schema = this.current.schema;
    // Stand where the requesting view stood, so the undo history
    // records THAT view's cursor as the one to come back to.
    try {
      this.current = this.current.apply(
        this.current.tr
          .setSelection(Selection.fromJSON(this.current.doc, msg.selBefore as never))
          .setMeta('addToHistory', false),
      );
    } catch {
      /* the view's cursor does not map here: the host keeps its own */
    }
    let tr: Transaction;
    try {
      tr = this.current.tr;
      for (const s of msg.steps) tr.step(Step.fromJSON(schema, s));
    } catch {
      // Cannot be applied to this version at all (should not happen at
      // a matching version): refuse, and the view rolls it back.
      this.stats.refused++;
      this.send(view, { t: 'refused', id: msg.id });
      return;
    }
    try {
      tr.setSelection(Selection.fromJSON(tr.doc, msg.selAfter as never));
    } catch {
      /* keep the mapped selection */
    }
    // A pasted comment's thread waits (in the WINDOW's memory) for its
    // span to land; the window sent the waiting threads along.
    if (msg.pastedThreads?.length) queueThreadAdds(msg.pastedThreads);
    setMetas(tr, msg.metas);
    if (!this.commit(view, msg.id, tr)) {
      this.stats.refused++;
      this.send(view, { t: 'refused', id: msg.id });
    }
  }
}

// ── The view ──────────────────────────────────────────────────────────

/** Stamped on the user's own edit as a view applies it optimistically. */
const LOCAL_EDIT_META = 'remoteDocLocalEdit';

/** First in a remote view's plugin list: a document change is accepted
 *  only from the host or from the user. */
export const remoteViewGuardPlugin = new Plugin({
  key: new PluginKey('remoteDocGuard'),
  filterTransaction: (tr) =>
    !tr.docChanged || tr.getMeta(FROM_HOST_META) === true || tr.getMeta(LOCAL_EDIT_META) === true,
});

/** Build a transaction from the host's messages: a fact, not a
 *  proposal, so it passes the view's own read-only rules. */
function hostStamp(tr: Transaction): Transaction {
  return markBypass(markSyncOrigin(tr)).setMeta(FROM_HOST_META, true).setMeta('addToHistory', false);
}

/** One window's editor, as a remote view drives it. */
export interface RemoteEditor {
  readonly state: EditorState;
  /** Apply `tr` to the editor (its normal update path, so the window's
   *  chrome follows). The state may refuse it; check `state` after. */
  apply(tr: Transaction): void;
}

interface Pending {
  id: number;
  kind: 'edit' | 'undo' | 'redo';
  /** The transaction's steps as they currently apply to this view's
   *  document (rebased as the host's steps arrive). */
  steps: Step[];
  inverted: Step[];
  metas: Metas;
  selAfter: unknown;
  pastedThreads: Thread[];
  sent: boolean;
}

export interface RemoteDocViewOptions {
  /** This view's name, unique among the document's views. */
  id: string;
  editor: RemoteEditor;
  send(msg: ToHost): void;
  /** The host version the editor's document corresponds to. */
  version: number;
  /** Comment threads staged by a paste in this window (the window's
   *  clipboard queue), sent along with each forwarded content change. */
  pastedThreads?: () => Thread[];
  /** The document's undo depths changed. */
  onHistory?(undoDepth: number, redoDepth: number): void;
}

export class RemoteDocView {
  readonly id: string;
  private readonly editor: RemoteEditor;
  private readonly sendToHost: (msg: ToHost) => void;
  private readonly opts: RemoteDocViewOptions;
  /** The host version this view has applied. */
  private version: number;
  private pending: Pending[] = [];
  private nextId = 1;
  /** The host's locks as of the last commit this view applied. */
  private hostLocks: LeaseRecord[] = [];
  private depths = { undo: 0, redo: 0 };
  readonly stats = { rebased: 0, rolledBack: 0, droppedOnRebase: 0 };

  constructor(opts: RemoteDocViewOptions) {
    this.opts = opts;
    this.id = opts.id;
    this.editor = opts.editor;
    this.sendToHost = opts.send;
    this.version = opts.version;
  }

  /** The host version this view has applied. */
  get appliedVersion(): number {
    return this.version;
  }

  /** Transactions still waiting for the host's answer. */
  get pendingCount(): number {
    return this.pending.length;
  }

  get undoDepth(): number {
    return this.depths.undo;
  }

  get redoDepth(): number {
    return this.depths.redo;
  }

  /** Seed lock state and history depths from the snapshot the view was
   *  built from. */
  adoptSnapshot(snapshot: Pick<DocSnapshot, 'locks' | 'undoDepth' | 'redoDepth'>): void {
    this.hostLocks = snapshot.locks;
    this.adoptLocks(this.hostLocks, (pos) => pos);
    this.setDepths(snapshot.undoDepth, snapshot.redoDepth);
  }

  /** Whether `tr`, dispatched in the window, is the document's
   *  business (the caller then hands it to `dispatch` and does not
   *  apply it itself). */
  concerns(tr: Transaction): boolean {
    if (tr.getMeta(FROM_HOST_META) === true || tr.getMeta(LOCAL_EDIT_META) === true) return false;
    if (tr.docChanged) return true;
    const raw = (tr as unknown as { meta: Metas }).meta;
    return COMMENTS_META in raw || LOCKS_META in raw;
  }

  /** A transaction the user's action produced in this window. */
  dispatch(tr: Transaction): void {
    const metas = metasOf(tr);
    if (!tr.docChanged) {
      // No content: not applied here until the host says so.
      this.queue({
        kind: 'edit',
        steps: [],
        inverted: [],
        metas,
        selAfter: this.editor.state.selection.toJSON(),
        pastedThreads: [],
      });
      return;
    }
    // Apply the content change now, WITHOUT the document-level flags
    // (comment threads and locks land with the host's broadcast). Every
    // other flag stays: the window's own plugins read them — read mode
    // admits a reading-marker edit by its flag, an AI write passes the
    // lock filter by its bypass.
    const local = this.editor.state.tr;
    for (const s of tr.steps) local.step(s);
    try {
      local.setSelection(Selection.fromJSON(local.doc, tr.selection.toJSON()));
    } catch {
      /* mapped selection */
    }
    if (tr.storedMarksSet) local.setStoredMarks(tr.storedMarks);
    if (tr.scrolledIntoView) local.scrollIntoView();
    for (const [key, value] of Object.entries(metas)) {
      if (key !== COMMENTS_META && key !== LOCKS_META) local.setMeta(key, value);
    }
    local.setMeta('addToHistory', false).setMeta(LOCAL_EDIT_META, true);
    const before = this.editor.state;
    this.editor.apply(local);
    if (this.editor.state === before) return; // refused here (read mode, a lock, a live view)
    this.mapPendingClaims((pos, assoc) => local.mapping.map(pos, assoc));
    this.queue({
      kind: 'edit',
      steps: local.steps.slice(),
      inverted: local.steps.map((s, i) => s.invert(local.docs[i]!)),
      metas,
      selAfter: tr.selection.toJSON(),
      pastedThreads: this.opts.pastedThreads?.() ?? [],
    });
  }

  undo(): void {
    this.queue({ kind: 'undo', steps: [], inverted: [], metas: {}, selAfter: null, pastedThreads: [] });
  }

  redo(): void {
    this.queue({ kind: 'redo', steps: [], inverted: [], metas: {}, selAfter: null, pastedThreads: [] });
  }

  private setDepths(undoN: number, redoN: number): void {
    if (this.depths.undo === undoN && this.depths.redo === redoN) return;
    this.depths = { undo: undoN, redo: redoN };
    this.opts.onHistory?.(undoN, redoN);
  }

  private applyFromHost(tr: Transaction): void {
    const before = this.editor.state;
    this.editor.apply(tr);
    if (tr.docChanged && this.editor.state === before) {
      // A view that cannot take what the document sent is no longer a
      // view of it. Loud: nothing downstream can heal this.
      throw new Error('remote-doc: a view refused a change sent by the document');
    }
  }

  /** A lock claim waiting in the queue names positions in THIS view's
   *  document as it was when claimed; keep them current as the document
   *  moves under it, so they are right when the claim is finally sent. */
  private mapPendingClaims(map: (pos: number, assoc: number) => number): void {
    for (const p of this.pending) {
      const meta = p.metas[LOCKS_META] as { t?: string; lease?: LeaseRecord } | undefined;
      if (meta?.t === 'register' && meta.lease) {
        p.metas = {
          ...p.metas,
          [LOCKS_META]: { ...meta, lease: { ...meta.lease, positions: mapLock(meta.lease.positions, map) } },
        };
      }
    }
  }

  /** Make this view's lock state equal the host's: the host's records,
   *  carried over this view's still-pending edits. */
  private adoptLocks(hostLocks: LeaseRecord[], overPending: (pos: number, assoc: number) => number): void {
    const want = hostLocks
      .map((l) => ({ ...l, positions: mapLock(l.positions, overPending) }))
      .filter((l) => l.positions[1]! > l.positions[0]!);
    const have = leaseRecords(this.editor.state);
    if (JSON.stringify(have) === JSON.stringify(want)) return;
    for (const l of have) {
      this.editor.apply(hostStamp(this.editor.state.tr).setMeta(coordinatorKey, { t: 'release', id: l.id }));
    }
    for (const lease of want) {
      this.editor.apply(hostStamp(this.editor.state.tr).setMeta(coordinatorKey, { t: 'register', lease }));
    }
  }

  private queue(p: Omit<Pending, 'id' | 'sent'>): void {
    this.pending.push({ ...p, id: this.nextId++, sent: false });
    this.flush();
  }

  /** Send the head of the queue if nothing is in flight. */
  private flush(): void {
    let head = this.pending[0];
    let claim: LeaseRecord | null = null;
    while (head && !head.sent) {
      const meta = head.metas[LOCKS_META] as { t?: string; lease?: LeaseRecord } | undefined;
      if (head.steps.length > 0 || meta?.t !== 'register' || !meta.lease) break;
      // A queued lock claim is tracked in THIS view's document, which
      // also holds the edits queued behind it. The host has none of
      // those yet: walk the claim back over them.
      const back = new Transform(this.editor.state.doc);
      const later = this.pending.slice(1);
      for (let i = later.length - 1; i >= 0; i--) {
        for (let j = later[i]!.inverted.length - 1; j >= 0; j--) back.step(later[i]!.inverted[j]!);
      }
      const positions = mapLock(meta.lease.positions, (pos, assoc) => back.mapping.map(pos, assoc));
      // A claim whose stretch of text was deleted or turned inside out
      // by other edits is void: never send it.
      if (positions[1]! > positions[0]! && positions.every((p) => p >= 0 && p <= back.doc.content.size)) {
        claim = { ...meta.lease, positions };
        break;
      }
      this.pending.shift();
      head = this.pending[0];
    }
    if (!head || head.sent) return;
    head.sent = true;
    if (head.kind !== 'edit') {
      this.sendToHost(wire({ t: head.kind, id: head.id }));
      return;
    }
    this.sendToHost(
      wire({
        t: 'edit',
        id: head.id,
        version: this.version,
        steps: head.steps.map((s) => s.toJSON()),
        metas: claim ? { ...head.metas, [LOCKS_META]: { t: 'register', lease: claim } } : head.metas,
        // The cursor the host should stand at: this view's.
        selBefore: this.editor.state.selection.toJSON(),
        selAfter: head.selAfter ?? this.editor.state.selection.toJSON(),
        ...(head.pastedThreads.length ? { pastedThreads: head.pastedThreads } : {}),
      }),
    );
  }

  /** Un-apply the pending edits, apply `over` (the host's steps), and
   *  re-apply what is still pending on top. `drop` removes one pending
   *  transaction for good (the host refused it). */
  private rebase(
    over: Step[],
    confirmedOwnSteps: number,
    drop: number | null,
    metaDeltas: Metas[],
    hostLocks: LeaseRecord[] | null,
  ): void {
    const flat: { step: Step; inverted: Step; owner: Pending }[] = [];
    for (const p of this.pending) p.steps.forEach((step, i) => flat.push({ step, inverted: p.inverted[i]!, owner: p }));
    // This view's own confirmed steps lead `over` and are identical to
    // the head's: they stay applied; only the rest of `over` is new.
    const remote = over.slice(confirmedOwnSteps);
    const toRebase = flat.slice(confirmedOwnSteps);
    const tr = hostStamp(this.editor.state.tr);
    for (let i = toRebase.length - 1; i >= 0; i--) tr.step(toRebase[i]!.inverted);
    for (const s of remote) tr.step(s);
    const afterRemote = tr.steps.length;
    const kept = new Map<Pending, { steps: Step[]; inverted: Step[] }>();
    for (let i = 0, mapFrom = toRebase.length; i < toRebase.length; i++) {
      const item = toRebase[i]!;
      // Map through everything after this step's own un-apply (the later
      // un-applies, the host's steps, the steps re-applied so far).
      const mapped = item.owner.id === drop ? null : item.step.map(tr.mapping.slice(mapFrom));
      mapFrom--;
      if (mapped && !tr.maybeStep(mapped).failed) {
        (tr.mapping as unknown as { setMirror(a: number, b: number): void }).setMirror(mapFrom, tr.steps.length - 1);
        const slot = kept.get(item.owner) ?? { steps: [], inverted: [] };
        slot.steps.push(mapped);
        slot.inverted.push(mapped.invert(tr.docs[tr.docs.length - 1]!));
        kept.set(item.owner, slot);
      } else if (item.owner.id !== drop) {
        this.stats.droppedOnRebase++;
      }
    }
    if (tr.docChanged) this.stats.rebased++;
    // Keep the user's cursor where it was relative to the text: the
    // transaction maps it through the un-apply / apply / re-apply.
    if (tr.docChanged || tr.steps.length > 0) this.applyFromHost(tr);
    this.mapPendingClaims((pos, assoc) => tr.mapping.map(pos, assoc));
    const overPending = tr.mapping.slice(afterRemote);
    for (const p of this.pending) {
      if (p.steps.length === 0) continue;
      // The head keeps its steps while they are being confirmed.
      if (p === this.pending[0] && confirmedOwnSteps > 0) continue;
      const slot = kept.get(p);
      p.steps = slot?.steps ?? [];
      p.inverted = slot?.inverted ?? [];
    }
    // The host's comment-thread changes, in order.
    for (const metas of metaDeltas) {
      if (!(COMMENTS_META in metas)) continue;
      this.editor.apply(hostStamp(this.editor.state.tr).setMeta(commentsKey, metas[COMMENTS_META]));
    }
    if (hostLocks) this.hostLocks = hostLocks;
    // Always re-adopt: a rolled-back edit may have squashed a mirrored
    // lock here that the host still holds.
    this.adoptLocks(this.hostLocks, (pos, assoc) => overPending.map(pos, assoc));
  }

  receive(raw: ToView): void {
    const msg = wire(raw);
    if (msg.t === 'commit') {
      const schema: Schema = this.editor.state.schema;
      const over: Step[] = [];
      for (const d of msg.deltas) for (const s of d.steps) over.push(Step.fromJSON(schema, s));
      const mine = msg.origin === this.id && msg.id !== null && this.pending[0]?.id === msg.id;
      const head = mine ? this.pending[0]! : null;
      this.rebase(over, head ? head.steps.length : 0, null, msg.deltas.map((d) => d.metas), msg.locks);
      if (head) this.pending.shift();
      this.version = msg.seq;
      this.setDepths(msg.undoDepth, msg.redoDepth);
    } else if (msg.t === 'stale') {
      const head = this.pending[0];
      if (head && head.id === msg.id) head.sent = false;
    } else if (msg.t === 'refused') {
      const head = this.pending[0];
      if (head && head.id === msg.id) {
        if (head.steps.length > 0) {
          this.stats.rolledBack++;
          this.rebase([], 0, head.id, [], null);
        }
        this.pending.shift();
      }
    } else {
      const head = this.pending[0];
      if (head && head.id === msg.id) this.pending.shift();
    }
    this.flush();
  }
}

/** The editor state a new view starts from: the snapshot's document and
 *  comment threads under `plugins` (the window's list without history;
 *  the guard is added here). */
export function remoteViewState(schema: Schema, snapshot: DocSnapshot, plugins: Plugin[]): EditorState {
  const doc: PMNode = schema.nodeFromJSON(snapshot.doc);
  let state = EditorState.create({ doc, plugins: [remoteViewGuardPlugin, ...plugins] });
  if (snapshot.threads.length > 0) {
    state = state.apply(
      hostStamp(state.tr).setMeta(commentsKey, { type: 'load', threads: snapshot.threads }),
    );
  }
  return state;
}
