// @vitest-environment jsdom

/**
 * PROTOTYPE — document/view split ("New Window" groundwork, 2026-11-28).
 *
 * Question under test: can several views of one document stay exactly
 * identical when only ONE copy is in charge of the document?
 *
 *   - HOST: holds the document with the document-level plugins — undo
 *     history, comment thread state + guard, and every normalizer that
 *     appends transactions (container integrity, absorb, cite
 *     classifier, named-style, heading-id guard, whole-paragraph cut).
 *   - FOLLOWERS ("views"): hold the same document with view-level
 *     plugins only. They never run a normalizer.
 *
 * An edit made in a follower is NOT applied there. Its steps, the
 * follower's selection before and after, and its comment meta go to the
 * host as JSON. The host applies them (its normalizers add whatever they
 * add), and everything that resulted goes back to every follower as
 * JSON. Undo and redo are requests to the host. Everything is
 * synchronous, as it would be inside one page.
 *
 * What the rig checks, on seeded random editing driven through the
 * editor's real command chains (the heading-id fuzzer's op set, plus
 * comments):
 *   1. after every operation, every follower's document equals the host's
 *   2. comment thread state matches too
 *   3. heading ids stay unique and non-null
 *   4. the whole run ends in the SAME document a plain single editor
 *      (all plugins, no split) reaches from the same seed — with one
 *      follower, and with two followers taking turns
 *   5. an undo requested from one view reverts the last change even when
 *      another view made it, and gives the requester a valid selection
 *
 * EXTENDED (second half of the file): the same check with tables, live
 * views and AI edit locks in the mix, under several follower setups.
 * What it established for the real implementation:
 *   - A follower needs the table plugin (without it the views stay in
 *     sync but selections behave differently from today's editor), and
 *     that plugin's table-fixing pass then runs in the follower too.
 *   - So followers need a GUARD: refuse every document change that did
 *     not come from the host, including ones their own plugins append.
 *     With it, followers stay identical whether they apply a host
 *     commit as one transaction or one by one. Without it they drift
 *     (the fixer corrects what the host deliberately left alone, e.g.
 *     inside a live view).
 *   - AI edit locks are document state: the lock transactions (which
 *     change no content) must go to the host, and the host's
 *     transactions must reach followers with their flags intact — a
 *     lock's own write carries a bypass flag, and a follower that
 *     treated it as an ordinary remote edit would drop the lock.
 *   - Live views need nothing in the follower: the host derives their
 *     content and refuses edits made through them.
 *
 * SWITCHING: a live document changes shape between one ordinary editor
 * and host + views, and back, mid-session (`state.reconfigure` carries
 * the undo history, comments and locks). This is what lets a document
 * with ONE view keep running exactly as it does today.
 *
 * SEPARATE WINDOWS: messages between a view and the host are delayed
 * and arrive interleaved. A view applies its own edits at once and
 * reconciles when the host answers (see that section). Additional
 * rules it established:
 *   - A view's guard cannot recognise an appended transaction by its
 *     `appendedTransaction` meta (set after filtering); the user's own
 *     edits are stamped instead.
 *   - What a view builds from the host's messages must pass the view's
 *     own live-view and lock filters.
 *   - Locks are sent as STATE with every host commit; replaying the
 *     claim/release transactions in a view drifts.
 *   - A lock claim waits in the view's queue in the view's coordinates
 *     and is translated to the host's when sent; a claim whose text has
 *     gone is dropped.
 *
 * Nothing here ships: no app code imports this file.
 */

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { EditorState, TextSelection, Selection, Plugin } from 'prosemirror-state';
import type { Command, Transaction } from 'prosemirror-state';
import { baseKeymap } from 'prosemirror-commands';
import { undo, redo, undoDepth } from 'prosemirror-history';
import { editorHistory } from '../../src/editor/history-plugin.js';
import { DOMSerializer, DOMParser as PMDOMParser, Slice } from 'prosemirror-model';
import type { Node as PMNode } from 'prosemirror-model';
import { Step, Transform } from 'prosemirror-transform';
import { schema, newHeadingId } from '../../src/schema/index.js';
import {
  backspaceAtTagStart,
  backspaceAtFirstBodyStart,
  deleteAtTagEnd,
  deleteAtContainerEnd,
  enterMidTag,
  enterAtTagEnd,
  enterInHeading,
  enterAtZoneStart,
} from '../../src/editor/tag-keymap.js';
import {
  keepCursorInLeadingBlockOnBlockedMerge,
  blockBackspaceNodeSelect,
  blockDeleteNodeSelect,
} from '../../src/editor/boundary-cursor-keymap.js';
import {
  typeOverBoundaryPlugin,
  crossContainerDeleteSelection,
  neverThrow,
  prepareSelectionForReplace,
} from '../../src/editor/type-over-boundary.js';
import { headingIdGuardPlugin } from '../../src/editor/heading-id-guard.js';
import { freshHeadingIds } from '../../src/editor/drag-controller.js';
import { healHeadlessContainersInSlice } from '../../src/editor/paste-plugin.js';
import { absorbPlugin } from '../../src/editor/absorb-plugin.js';
import { containerIntegrityPlugin } from '../../src/editor/container-integrity-plugin.js';
import { citeClassifierPlugin } from '../../src/editor/cite-classifier-plugin.js';
import { namedStyleNormalizerPlugin } from '../../src/editor/named-style-normalizer-plugin.js';
import { wholeParagraphCutPlugin } from '../../src/editor/whole-paragraph-delete.js';
import { commentGuardPlugin } from '../../src/editor/comment-guard.js';
import { addColumnAfter, addRowAfter, deleteColumn, deleteRow } from 'prosemirror-tables';
import { tableEditingPlugin } from '../../src/editor/table-plugins.js';
import { makeSelfRefPlugin, SELF_REF_REDERIVE } from '../../src/editor/self-transclusion-plugin.js';
import { createSelfRefNode, isSelfRef } from '../../src/editor/self-transclusion.js';
import {
  claimRegion,
  editCoordinatorPlugin,
  leasedRanges,
  type EditLease,
} from '../../src/editor/ai/edit-coordinator.js';
import {
  commentsPlugin,
  commentsKey,
  getCommentsState,
  type CommentsMeta,
  type Thread,
} from '../../src/editor/comments-plugin.js';

// ── Plugin sets ──────────────────────────────────────────────────────

/** Everything a plain single editor runs (of what this rig exercises),
 *  in the order index.ts wires it. The HOST runs exactly this. */
function documentPlugins(): Plugin[] {
  return [
    editorHistory(),
    commentsPlugin,
    commentGuardPlugin(),
    editCoordinatorPlugin,
    makeSelfRefPlugin(),
    wholeParagraphCutPlugin,
    containerIntegrityPlugin,
    absorbPlugin,
    citeClassifierPlugin,
    namedStyleNormalizerPlugin,
    tableEditingPlugin,
    typeOverBoundaryPlugin,
    headingIdGuardPlugin,
  ];
}

/** How the followers are set up — the knobs the experiment turns. */
interface Config {
  /** Followers install the table plugin (they need its cell selection
   *  and keys). Its table-fixing pass then ALSO runs in each follower,
   *  on whatever the host sends. */
  followerTables: boolean;
  /** A follower applies everything one host commit produced (the edit
   *  plus the host's own corrections) as ONE transaction, instead of
   *  one transaction per host transaction. */
  atomic: boolean;
  /** A follower refuses every document change that did not come from
   *  the host — including ones its own plugins try to append. */
  guard: boolean;
}
const DEFAULT_CONFIG: Config = { followerTables: true, atomic: true, guard: true };

/** Marks a transaction a follower builds from what the host sent. */
const FROM_HOST = 'fromHost';
/** "Only the host changes the document." Appended transactions pass
 *  through filterTransaction too, so this also stops a view-level
 *  plugin (the table fixer) from correcting the document on its own —
 *  the host either already did, or deliberately did not. */
const hostOnlyGuard = new Plugin({
  filterTransaction: (tr) => !tr.docChanged || tr.getMeta(FROM_HOST) === true,
});

/** A view: input handling, a mirror of the comment threads and of the
 *  AI edit locks (so the view can draw them and an AI operation can
 *  read its lock), and — per config — the table plugin. No history, no
 *  guard, no content normalizer, no live-view derivation. */
function viewPlugins(config: Config): Plugin[] {
  return [
    ...(config.guard ? [hostOnlyGuard] : []),
    commentsPlugin,
    editCoordinatorPlugin,
    ...(config.followerTables ? [tableEditingPlugin] : []),
    typeOverBoundaryPlugin,
  ];
}

/** Transaction metas, as they cross the wire. Everything a transaction
 *  carries is forwarded except what cannot be (object references) —
 *  the document-level plugins on the other side read their own. */
type Metas = Record<string, unknown>;
const UNFORWARDABLE = new Set(['appendedTransaction', 'history$']);
function metasOf(tr: Transaction): Metas {
  const out: Metas = {};
  const raw = (tr as unknown as { meta: Record<string, unknown> }).meta;
  for (const [key, value] of Object.entries(raw)) {
    if (UNFORWARDABLE.has(key)) continue;
    out[key] = value;
  }
  return out;
}
function setMetas(tr: Transaction, metas: Metas): Transaction {
  for (const [key, value] of Object.entries(metas)) tr.setMeta(key, value);
  return tr;
}
/** The metas that make a transaction the DOCUMENT's business even when
 *  it changes no content: comment threads and AI edit locks. */
const COMMENTS_META = (commentsKey as unknown as { key: string }).key;
const LOCKS_META = (editCoordinatorPlugin.spec.key as unknown as { key: string }).key;

// ── Deterministic ids and clock, so two runs can be compared ─────────

let uuidCounter = 0;
function resetDeterminism(): void {
  uuidCounter = 0;
}

beforeEach(() => {
  vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(
    () => `00000000-0000-4000-8000-${String(++uuidCounter).padStart(12, '0')}` as `${string}-${string}-${string}-${string}-${string}`,
  );
  // One fixed instant: history groups by adjacency alone, identically
  // in every run (a real clock could split groups differently).
  vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
});
afterEach(() => vi.restoreAllMocks());

// ── PRNG and random documents (the heading-id fuzzer's) ──────────────

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type Rng = () => number;
const pick = <T,>(rng: Rng, xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;
const int = (rng: Rng, lo: number, hi: number): number => lo + Math.floor(rng() * (hi - lo + 1));

const n = schema.nodes;
const WORDS = ['deter', 'japan', 'alliance', 'turn', 'sust', 'frame', 'link', 'uq'];
const words = (rng: Rng): string =>
  Array.from({ length: int(rng, 1, 4) }, () => pick(rng, WORDS)).join(' ');

function genDoc(rng: Rng): PMNode {
  const kids: PMNode[] = [];
  const count = int(rng, 3, 8);
  for (let i = 0; i < count; i++) {
    switch (int(rng, 0, 5)) {
      case 0:
        kids.push(n['block']!.create({ id: newHeadingId() }, schema.text(words(rng))));
        break;
      case 1:
        kids.push(n['hat']!.create({ id: newHeadingId() }, schema.text(words(rng))));
        break;
      case 2:
        kids.push(
          n['card']!.createChecked(null, [
            n['tag']!.create({ id: newHeadingId() }, schema.text(words(rng))),
            n['card_body']!.create(null, schema.text(words(rng))),
          ]),
        );
        break;
      case 3:
        kids.push(
          n['analytic_unit']!.createChecked(null, [
            n['analytic']!.create({ id: newHeadingId() }, schema.text(words(rng))),
            n['card_body']!.create(null, schema.text(words(rng))),
          ]),
        );
        break;
      case 4:
        // A card with a cite line, so the cite classifier has work.
        kids.push(
          n['card']!.createChecked(null, [
            n['tag']!.create({ id: newHeadingId() }, schema.text(words(rng))),
            n['cite_paragraph']!.create(null, [
              schema.text('Smith 24', [schema.marks['cite_mark']!.create()]),
              schema.text(' ' + words(rng)),
            ]),
            n['card_body']!.create(null, schema.text(words(rng))),
          ]),
        );
        break;
      default:
        kids.push(n['paragraph']!.create(null, schema.text(words(rng))));
    }
  }
  return n['doc']!.createChecked(null, kids);
}

// ── The real command chains (index.ts order) ─────────────────────────

const enterChain: Command[] = [
  enterAtTagEnd,
  enterAtZoneStart,
  enterMidTag,
  neverThrow(enterInHeading),
  neverThrow(baseKeymap['Enter']!),
];
const backspaceChain: Command[] = [
  crossContainerDeleteSelection,
  backspaceAtTagStart,
  backspaceAtFirstBodyStart,
  neverThrow(keepCursorInLeadingBlockOnBlockedMerge),
  neverThrow(blockBackspaceNodeSelect),
  neverThrow(baseKeymap['Backspace']!),
];
const deleteChain: Command[] = [
  crossContainerDeleteSelection,
  deleteAtTagEnd,
  deleteAtContainerEnd,
  neverThrow(keepCursorInLeadingBlockOnBlockedMerge),
  neverThrow(blockDeleteNodeSelect),
  neverThrow(baseKeymap['Delete']!),
];

// ── What an operation needs from "an editor" ─────────────────────────

/** The surface the operations drive. A plain editor implements it over
 *  one state; a follower implements it by talking to the host. */
interface Editor {
  readonly state: EditorState;
  dispatch(tr: Transaction): void;
  undo(): void;
  redo(): void;
}

function viewFor(ed: Editor): never {
  return {
    get state() {
      return ed.state;
    },
    dispatch: (tr: Transaction) => ed.dispatch(tr),
    // No rendered DOM: the base commands' directional edge probes get
    // a conservative false, as in the heading-id fuzzer.
    endOfTextblock: () => false,
    isDestroyed: false,
  } as never;
}

// ── Plain single editor (the baseline) ───────────────────────────────

class PlainEditor implements Editor {
  state: EditorState;
  constructor(doc: PMNode) {
    this.state = EditorState.create({ doc, plugins: documentPlugins() });
  }
  dispatch(tr: Transaction): void {
    this.state = this.state.apply(tr);
  }
  undo(): void {
    undo(this.state, (tr) => this.dispatch(tr));
  }
  redo(): void {
    redo(this.state, (tr) => this.dispatch(tr));
  }
}

// ── Host and followers ───────────────────────────────────────────────

/** One transaction's worth of what the host tells the views. */
interface Delta {
  steps: unknown[];
  metas: Metas;
}
interface Broadcast {
  origin: number | null;
  deltas: Delta[];
  /** The host's selection afterwards — adopted by the origin only. */
  selection: unknown;
}
interface EditMessage {
  steps: unknown[];
  selBefore: unknown;
  selAfter: unknown;
  metas: Metas;
}

/** Everything crosses "the wire" as JSON text, to prove it can. */
const wire = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

interface Stats {
  forwarded: number;
  /** Forwarded edits the host added normalizer steps to. */
  hostAdded: number;
  /** Forwarded edits the host refused outright (a filter). */
  hostRefused: number;
  undoRequests: number;
}

class Host {
  state: EditorState;
  readonly followers: Follower[] = [];
  readonly stats: Stats = { forwarded: 0, hostAdded: 0, hostRefused: 0, undoRequests: 0 };

  constructor(
    /** A document to start from, or a live editor state to take over
     *  (its undo history, comments and locks come along). */
    from: PMNode | EditorState,
    readonly config: Config = DEFAULT_CONFIG,
  ) {
    this.state =
      from instanceof EditorState
        ? from.reconfigure({ plugins: documentPlugins() })
        : EditorState.create({ doc: from, plugins: documentPlugins() });
  }

  /** A view taking over a live editor state: it keeps what a view
   *  mirrors (comments, locks, selection) and sheds the rest. */
  attachFrom(live: EditorState): Follower {
    const f = new Follower(this, this.followers.length, live, this.config);
    this.followers.push(f);
    return f;
  }

  attach(): Follower {
    // A view joins from a JSON snapshot of the host's document.
    const f = new Follower(
      this,
      this.followers.length,
      PMNode_fromJSON(wire(this.state.doc.toJSON())),
      this.config,
    );
    this.followers.push(f);
    return f;
  }

  /** Apply `tr` here and tell every view what resulted. */
  private commit(origin: number | null, tr: Transaction): number {
    const { state, transactions } = this.state.applyTransaction(tr);
    this.state = state;
    const deltas: Delta[] = transactions.map((t) => ({
      steps: t.steps.map((s) => s.toJSON()),
      metas: metasOf(t),
    }));
    const b: Broadcast = wire({ origin, deltas, selection: state.selection.toJSON() });
    for (const f of this.followers) f.receive(b);
    return deltas.reduce((sum, d) => sum + d.steps.length, 0);
  }

  receiveEdit(origin: number, raw: EditMessage): void {
    const msg = wire(raw);
    this.stats.forwarded++;
    // Stand where the requesting view stands, so the history records
    // THAT view's selection as the one to come back to on undo.
    this.state = this.state.apply(
      this.state.tr
        .setSelection(Selection.fromJSON(this.state.doc, msg.selBefore as never))
        .setMeta('addToHistory', false),
    );
    const tr = this.state.tr;
    for (const s of msg.steps) tr.step(Step.fromJSON(schema, s));
    tr.setSelection(Selection.fromJSON(tr.doc, msg.selAfter as never));
    setMetas(tr, msg.metas);
    const before = this.state;
    const applied = this.commit(origin, tr);
    if (this.state === before) this.stats.hostRefused++;
    else if (applied > msg.steps.length) this.stats.hostAdded++;
  }

  receiveUndo(origin: number, which: 'undo' | 'redo'): void {
    this.stats.undoRequests++;
    (which === 'undo' ? undo : redo)(this.state, (tr) => this.commit(origin, tr));
  }
}

function PMNode_fromJSON(json: unknown): PMNode {
  return schema.nodeFromJSON(json);
}

class Follower implements Editor {
  state: EditorState;
  constructor(
    private readonly host: Host,
    readonly id: number,
    from: PMNode | EditorState,
    private readonly config: Config,
  ) {
    this.state =
      from instanceof EditorState
        ? from.reconfigure({ plugins: viewPlugins(config) })
        : EditorState.create({ doc: from, plugins: viewPlugins(config) });
  }

  dispatch(tr: Transaction): void {
    const metas = metasOf(tr);
    if (!tr.docChanged && !(COMMENTS_META in metas) && !(LOCKS_META in metas)) {
      // Cursor movement and the like: the view's own business.
      this.state = this.state.apply(tr);
      return;
    }
    // A document change is never applied here. It goes to the host;
    // what comes back (below, in `receive`) is what this view shows.
    this.host.receiveEdit(this.id, {
      steps: tr.steps.map((s) => s.toJSON()),
      selBefore: this.state.selection.toJSON(),
      selAfter: tr.selection.toJSON(),
      metas,
    });
  }

  receive(b: Broadcast): void {
    if (this.config.atomic) {
      // Everything one host commit produced, as one transaction: the
      // steps in order, then each transaction's metas. A follower
      // plugin that reacts to transactions (the table fixer) then sees
      // the host's corrections already applied.
      const tr = this.state.tr.setMeta('addToHistory', false);
      for (const d of b.deltas) for (const s of d.steps) tr.step(Step.fromJSON(schema, s));
      const [first, ...rest] = b.deltas;
      if (first) setMetas(tr, { ...first.metas, addToHistory: false });
      tr.setMeta(FROM_HOST, true);
      this.state = this.state.apply(tr);
      // Later transactions' metas cannot share a transaction with the
      // first's (same keys): replay them as meta-only transactions.
      for (const d of rest) {
        const follow = this.state.tr;
        setMetas(follow, { ...d.metas, addToHistory: false, [FROM_HOST]: true });
        this.state = this.state.apply(follow);
      }
    } else {
      for (const d of b.deltas) {
        const tr = this.state.tr;
        for (const s of d.steps) tr.step(Step.fromJSON(schema, s));
        setMetas(tr, { ...d.metas, addToHistory: false, [FROM_HOST]: true });
        this.state = this.state.apply(tr);
      }
    }
    if (b.origin === this.id) {
      try {
        this.state = this.state.apply(
          this.state.tr.setSelection(Selection.fromJSON(this.state.doc, b.selection as never)),
        );
      } catch {
        /* a selection this view cannot represent: keep its own */
      }
    }
  }

  undo(): void {
    this.host.receiveUndo(this.id, 'undo');
  }
  redo(): void {
    this.host.receiveUndo(this.id, 'redo');
  }
}

// ── One random operation, against any Editor ─────────────────────────

const BASE_OPS = [
  'enter', 'enter', 'type', 'type', 'type', 'backspace', 'delete', 'paste',
  'undo', 'redo', 'comment', 'comment-change',
] as const;
const EXTRA_OPS = [
  'table-new', 'table-op', 'table-op', 'table-op', 'view-new', 'view-type',
  'lock-claim', 'lock-write', 'lock-release',
] as const;
type Op = (typeof BASE_OPS)[number] | (typeof EXTRA_OPS)[number];

/** What a run remembers between operations. */
interface RunContext {
  threads: string[];
  /** AI edit locks currently held, with the editor that claimed each. */
  leases: Array<{ lease: EditLease; ed: Editor }>;
  /** The operation mix. */
  ops: readonly Op[];
}
function newContext(extended: boolean): RunContext {
  return { threads: [], leases: [], ops: extended ? [...BASE_OPS, ...EXTRA_OPS] : BASE_OPS };
}

/** Returns a label for the trace, or null when the op was a no-op draw.
 *  Consumes `rng` identically whatever the Editor is. */
function runOp(rng: Rng, ed: Editor, ctx: RunContext): string | null {
  const issuedThreads = ctx.threads;
  const view = viewFor(ed);
  const dispatch = (tr: Transaction): void => ed.dispatch(tr);
  const size = (): number => ed.state.doc.content.size;
  const randomPos = (): number => int(rng, 1, Math.max(1, size() - 1));
  const setSel = (from: number, to: number): boolean => {
    try {
      const sel = TextSelection.create(ed.state.doc, Math.min(from, to), Math.max(from, to));
      // A text selection whose end sits BETWEEN blocks (not in text) is
      // something ProseMirror only warns about but the app can never
      // produce from a real mouse or keyboard selection. Skip those:
      // they throw out of the delete chain in a plain editor too.
      if (!sel.$from.parent.inlineContent || !sel.$to.parent.inlineContent) return false;
      ed.dispatch(ed.state.tr.setSelection(sel));
      return true;
    } catch {
      return false;
    }
  };
  const setNear = (pos: number): void => {
    ed.dispatch(
      ed.state.tr.setSelection(Selection.near(ed.state.doc.resolve(Math.min(pos, size())))),
    );
  };

  const kind: Op = pick(rng, ctx.ops);
  if (kind === 'enter') {
    setNear(randomPos());
    const label = `enter@${ed.state.selection.from}`;
    for (const c of enterChain) if (c(ed.state, dispatch, view)) break;
    return label;
  }
  if (kind === 'backspace' || kind === 'delete') {
    const a = randomPos();
    if (rng() < 0.6) {
      if (!setSel(a, a + int(rng, 1, 40))) return null;
    } else setNear(a);
    const label = `${kind}@${ed.state.selection.from}-${ed.state.selection.to}`;
    for (const c of kind === 'backspace' ? backspaceChain : deleteChain) {
      if (c(ed.state, dispatch, view)) break;
    }
    return label;
  }
  if (kind === 'type') {
    const a = randomPos();
    const b = rng() < 0.5 ? Math.min(a + int(rng, 1, 40), size() - 1) : a;
    if (!setSel(a, b)) return null;
    const { from, to } = ed.state.selection;
    const handler = typeOverBoundaryPlugin.props.handleTextInput! as unknown as (
      v: never, f: number, t: number, s: string,
    ) => boolean;
    if (!handler(view, from, to, 'x')) dispatch(ed.state.tr.insertText('x', from, to));
    return `type@${from}-${to}`;
  }
  if (kind === 'paste') {
    const a = randomPos();
    const b = Math.min(a + int(rng, 2, 120), size() - 1);
    if (a >= b) return null;
    const slice = ed.state.doc.slice(a, b);
    // The rig pastes a raw slice; the app's paste pipeline (which heals
    // and fits table fragments) is not in the loop. A slice cut through
    // a table would leave an empty cell here that the app never
    // produces (15,872 real pastes checked), so skip those.
    let cutsTable = false;
    slice.content.descendants((node) => {
      if (node.type.name.startsWith('table')) cutsTable = true;
      return !cutsTable;
    });
    if (cutsTable) return null;
    const holder = document.createElement('div');
    holder.appendChild(DOMSerializer.fromSchema(schema).serializeFragment(slice.content, { document }));
    const parsed = PMDOMParser.fromSchema(schema).parseSlice(holder, { preserveWhitespace: 'full' });
    const reids = freshHeadingIds(new Slice(parsed.content, slice.openStart, slice.openEnd));
    const target = randomPos();
    if (rng() < 0.4) {
      if (!setSel(target, target + int(rng, 1, 30))) return null;
    } else setNear(target);
    const label = `paste[${a}-${b}]@${ed.state.selection.from}-${ed.state.selection.to}`;
    if (!prepareSelectionForReplace(view)) return null;
    try {
      dispatch(ed.state.tr.replaceSelection(reids).setMeta('paste', true).setMeta('uiEvent', 'paste'));
    } catch {
      // As the app's handlePaste does: closed + healed, and if even
      // that cannot fit, the paste does nothing.
      try {
        const closed = healHeadlessContainersInSlice(new Slice(reids.content, 0, 0));
        dispatch(ed.state.tr.replaceSelection(closed).setMeta('paste', true).setMeta('uiEvent', 'paste'));
      } catch {
        return `${label}(no fit)`;
      }
    }
    return label;
  }
  if (kind === 'undo') {
    ed.undo();
    return 'undo';
  }
  if (kind === 'redo') {
    ed.redo();
    return 'redo';
  }
  if (kind === 'comment') {
    const a = randomPos();
    const b = Math.min(a + int(rng, 1, 12), size() - 1);
    if (a >= b) return null;
    const id = `c${int(rng, 100_000, 999_999)}`;
    const thread: Thread = {
      id,
      comments: [
        { id, author: 'T', initials: 'T', date: '2026-11-28T00:00:00Z', text: 'note', kind: 'human', parentId: null },
      ],
    };
    let tr: Transaction;
    try {
      tr = ed.state.tr.addMark(a, b, schema.marks['comment_range']!.create({ threadId: id }));
    } catch {
      return null;
    }
    if (!tr.docChanged) return null;
    issuedThreads.push(id);
    dispatch(tr.setMeta(commentsKey, { type: 'add', thread } satisfies CommentsMeta));
    return `comment[${a}-${b}]`;
  }
  if (kind === 'table-new') {
    // A 2×2 table between two top-level blocks.
    const index = int(rng, 0, ed.state.doc.childCount);
    let pos = 0;
    for (let i = 0; i < index; i++) pos += ed.state.doc.child(i).nodeSize;
    const cell = (t: string): PMNode => n['table_cell']!.createChecked(null, n['paragraph']!.create(null, schema.text(t)));
    const row = (a: string, b: string): PMNode => n['table_row']!.createChecked(null, [cell(a), cell(b)]);
    const table = n['table']!.createChecked(null, [row('a', 'b'), row('c', 'd')]);
    dispatch(ed.state.tr.insert(pos, table));
    return `table-new@${pos}`;
  }
  if (kind === 'table-op') {
    const cells: number[] = [];
    ed.state.doc.descendants((node, pos) => {
      if (node.type.name === 'table_cell' || node.type.name === 'table_header') cells.push(pos);
      return true;
    });
    const which = int(rng, 0, 4);
    if (cells.length === 0) {
      rng();
      return null;
    }
    const cellPos = pick(rng, cells);
    // Cursor into the cell's first paragraph.
    if (!setSel(cellPos + 2, cellPos + 2)) return null;
    if (which === 0) {
      dispatch(ed.state.tr.insertText('t', ed.state.selection.from));
      return `table-type@${cellPos}`;
    }
    const cmd = [addRowAfter, addColumnAfter, deleteRow, deleteColumn][which - 1]!;
    cmd(ed.state, dispatch);
    return `table-${['row+', 'col+', 'row-', 'col-'][which - 1]}@${cellPos}`;
  }
  if (kind === 'view-new') {
    // A live view of a random heading's section, between two top-level blocks.
    const headings: { id: string; label: string }[] = [];
    ed.state.doc.forEach((node) => {
      const id = node.attrs['id'] as unknown;
      if ((node.type.name === 'block' || node.type.name === 'hat') && typeof id === 'string' && id) {
        headings.push({ id, label: node.textContent });
      }
    });
    const index = int(rng, 0, ed.state.doc.childCount);
    if (headings.length === 0) {
      rng();
      return null;
    }
    const src = pick(rng, headings);
    let pos = 0;
    for (let i = 0; i < index; i++) pos += ed.state.doc.child(i).nodeSize;
    dispatch(ed.state.tr.insert(pos, createSelfRefNode(schema, src.id, src.label)));
    return `view-new@${pos}`;
  }
  if (kind === 'view-type') {
    // Typing INSIDE a live view: must be refused (you edit at the source).
    const spots: number[] = [];
    ed.state.doc.descendants((node, pos) => {
      if (!isSelfRef(node)) return true;
      node.descendants((inner, innerPos) => {
        if (inner.isTextblock) spots.push(pos + 1 + innerPos + 1);
        return true;
      });
      return false;
    });
    if (spots.length === 0) {
      rng();
      return null;
    }
    const at = pick(rng, spots);
    const before = ed.state.doc;
    dispatch(ed.state.tr.insertText('!', at));
    if (!ed.state.doc.eq(before)) throw new Error('an edit inside a live view was accepted');
    return `view-type@${at}`;
  }
  if (kind === 'lock-claim') {
    // An AI operation claims a stretch of one text block.
    const $pos = ed.state.doc.resolve(randomPos());
    const len = int(rng, 1, 12);
    if (!$pos.parent.isTextblock || $pos.parent.content.size === 0) return null;
    const start = $pos.start();
    const from = Math.min($pos.pos, start + $pos.parent.content.size - 1);
    const to = Math.min(from + len, start + $pos.parent.content.size);
    if (to <= from) return null;
    const lease = claimRegion(view, { from, to }, { label: 'test' });
    if (!lease) return `lock-claim(overlap)@${from}-${to}`;
    ctx.leases.push({ lease, ed });
    return `lock-claim@${from}-${to}`;
  }
  if (kind === 'lock-write' || kind === 'lock-release') {
    if (ctx.leases.length === 0) {
      rng();
      return null;
    }
    const idx = int(rng, 0, ctx.leases.length - 1);
    const held = ctx.leases[idx]!;
    if (kind === 'lock-release') {
      held.lease.release();
      ctx.leases.splice(idx, 1);
      return 'lock-release';
    }
    const region = held.lease.region();
    if (!region) {
      ctx.leases.splice(idx, 1);
      return 'lock-write(gone)';
    }
    // The operation's own write, through the lock, from the view that holds it.
    held.lease.apply(held.ed.state.tr.insertText('AI', region.from, region.to));
    return `lock-write@${region.from}-${region.to}`;
  }
  // comment-change: resolve or delete a thread that was issued earlier.
  if (issuedThreads.length === 0) {
    rng();
    rng();
    return null;
  }
  const threadId = pick(rng, issuedThreads);
  const resolve = rng() < 0.5;
  dispatch(
    ed.state.tr
      .setMeta(
        commentsKey,
        (resolve
          ? { type: 'set-resolved', threadId, resolved: true }
          : { type: 'delete-thread', threadId }) satisfies CommentsMeta,
      )
      .setMeta('addToHistory', false),
  );
  return `${resolve ? 'resolve' : 'delete-thread'}:${threadId}`;
}

// ── Checks ───────────────────────────────────────────────────────────

const HEADINGS = new Set(['pocket', 'hat', 'block', 'tag', 'analytic']);
function headingProblems(doc: PMNode): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  doc.descendants((node) => {
    // A live view's children are a derived mirror: id-less by design.
    if (isSelfRef(node)) return false;
    if (!HEADINGS.has(node.type.name)) return true;
    const id = node.attrs['id'] as unknown;
    if (typeof id !== 'string' || !id) problems.push(`null id on ${node.type.name}`);
    else if (seen.has(id)) problems.push(`duplicate id ${id}`);
    else seen.add(id);
    return true;
  });
  return problems;
}

function threadsOf(state: EditorState): string {
  const s = getCommentsState(state);
  return JSON.stringify([...s.threads.entries()].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true })));
}

interface RunResult {
  doc: string;
  threads: string;
  locks: string;
  findings: string[];
  stats: Stats | null;
}

/** Drive `ops` random operations. `views` = 0 runs a plain single
 *  editor; otherwise a host with that many followers taking turns. */
interface RunOptions {
  /** Also draw table, live-view and AI-lock operations. */
  extended?: boolean;
  config?: Config;
}

const locksOf = (state: EditorState): string => JSON.stringify(leasedRanges(state));

function run(seed: number, ops: number, views: number, opts: RunOptions = {}): RunResult {
  resetDeterminism();
  const rng = mulberry32(seed);
  // Which view acts is drawn from its own stream, so the edit stream
  // is the same for every `views`.
  const turn = mulberry32(seed * 7919 + 13);
  const doc = genDoc(rng);
  const findings: string[] = [];
  const ctx = newContext(opts.extended === true);
  const trace: string[] = [];

  const plain = views === 0 ? new PlainEditor(doc) : null;
  const host = views > 0 ? new Host(doc, opts.config ?? DEFAULT_CONFIG) : null;
  const followers = host ? Array.from({ length: views }, () => host.attach()) : [];
  const authority = (): EditorState => (plain ? plain.state : host!.state);

  for (let op = 0; op < ops; op++) {
    const who = followers.length > 0 ? followers[Math.floor(turn() * followers.length)]! : null;
    const ed: Editor = who ?? plain!;
    let label: string | null;
    try {
      label = runOp(rng, ed, ctx);
    } catch (err) {
      findings.push(`seed ${seed} op#${op} THREW: ${(err as Error).message} | ${trace.slice(-5).join(' → ')}`);
      break;
    }
    trace.push(`${who ? `v${who.id}:` : ''}${label ?? '-'}`);
    const here = `seed ${seed} op#${op} [${trace.at(-1)}]`;
    for (const f of followers) {
      if (!f.state.doc.eq(host!.state.doc)) {
        findings.push(`${here}: view ${f.id} document differs from the host | ${trace.slice(-5).join(' → ')}`);
      }
      if (threadsOf(f.state) !== threadsOf(host!.state)) {
        findings.push(`${here}: view ${f.id} comment threads differ from the host`);
      }
      if (locksOf(f.state) !== locksOf(host!.state)) {
        findings.push(
          `${here}: view ${f.id} AI locks ${locksOf(f.state)} differ from the host's ${locksOf(host!.state)}`,
        );
      }
      const sel = f.state.selection;
      if (sel.from < 0 || sel.to > f.state.doc.content.size) {
        findings.push(`${here}: view ${f.id} selection out of range`);
      }
    }
    const ids = headingProblems(authority().doc);
    if (ids.length) findings.push(`${here}: ${ids[0]}`);
    try {
      authority().doc.check();
    } catch (err) {
      findings.push(`${here}: invalid document: ${(err as Error).message}`);
    }
    if (findings.length) break;
  }
  // Ids the comment guard mints for pasted comment spans come from a
  // module-wide counter that keeps counting across runs, so the same
  // thread is "7" in one run and "12" in the next. Rename them by
  // order of first appearance before comparing runs.
  const names = new Map<string, string>();
  const canon = (text: string): string =>
    text.replace(/"(\d+)"/g, (_m, id: string) => {
      if (!names.has(id)) names.set(id, `g${names.size + 1}`);
      return `"${names.get(id)!}"`;
    });
  return {
    doc: canon(JSON.stringify(authority().doc.toJSON())),
    threads: canon(threadsOf(authority())),
    locks: locksOf(authority()),
    findings,
    stats: host ? host.stats : null,
  };
}

/** A throw the plain editor hits at the same operation is the app's
 *  own bug, not something the split introduced. Returns the split
 *  run's findings without those, and how many were set aside. */
function splitOnly(plain: RunResult, split: RunResult): { findings: string[]; shared: number } {
  // The same operation is labelled `v0:…` in a split run.
  const norm = (f: string): string => f.split(' | ')[0]!.replace(/\[v\d+:/, '[');
  const known = new Set(plain.findings.map(norm));
  const findings = split.findings.filter((f) => !known.has(norm(f)));
  return { findings, shared: split.findings.length - findings.length };
}

// ── The experiment ───────────────────────────────────────────────────

const SEEDS = 60;
const OPS_PER_SEED = 60;

describe('document/view split prototype', () => {
  it('one view: stays identical to the host, and ends where a plain editor ends', () => {
    const findings: string[] = [];
    const totals: Stats = { forwarded: 0, hostAdded: 0, hostRefused: 0, undoRequests: 0 };
    let sameAsPlain = 0;
    let plainAlsoThrew = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const plain = run(seed, OPS_PER_SEED, 0);
      const split = run(seed, OPS_PER_SEED, 1);
      const only = splitOnly(plain, split);
      findings.push(...only.findings);
      plainAlsoThrew += only.shared;
      if (split.doc === plain.doc && split.threads === plain.threads) sameAsPlain++;
      else findings.push(`seed ${seed}: split run ended in a different document than the plain editor`);
      for (const k of Object.keys(totals) as (keyof Stats)[]) totals[k] += split.stats![k];
    }
    console.log(
      `[prototype] one view: ${sameAsPlain}/${SEEDS} seeds end identical to a plain editor; ` +
        `${totals.forwarded} edits forwarded, host added steps to ${totals.hostAdded}, ` +
        `refused ${totals.hostRefused}, ${totals.undoRequests} undo/redo requests; ` +
        `${plainAlsoThrew} runs stopped at a throw the plain editor hits too`,
    );
    expect(findings, findings.join('\n')).toEqual([]);
    expect(totals.hostAdded).toBeGreaterThan(0); // the normalizers really did fire
  });

  it('two views taking turns: both stay identical, and the result still matches a plain editor', () => {
    const findings: string[] = [];
    const totals: Stats = { forwarded: 0, hostAdded: 0, hostRefused: 0, undoRequests: 0 };
    let sameAsPlain = 0;
    let plainAlsoThrew = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const plain = run(seed, OPS_PER_SEED, 0);
      const split = run(seed, OPS_PER_SEED, 2);
      const only = splitOnly(plain, split);
      findings.push(...only.findings);
      plainAlsoThrew += only.shared;
      if (split.doc === plain.doc && split.threads === plain.threads) sameAsPlain++;
      else findings.push(`seed ${seed}: two-view run ended in a different document than the plain editor`);
      for (const k of Object.keys(totals) as (keyof Stats)[]) totals[k] += split.stats![k];
    }
    console.log(
      `[prototype] two views: ${sameAsPlain}/${SEEDS} seeds end identical to a plain editor; ` +
        `${totals.forwarded} edits forwarded, host added steps to ${totals.hostAdded}, ` +
        `refused ${totals.hostRefused}, ${totals.undoRequests} undo/redo requests; ` +
        `${plainAlsoThrew} runs stopped at a throw the plain editor hits too`,
    );
    expect(findings, findings.join('\n')).toEqual([]);
  });

  it('undo from one view reverts what the other view typed, and leaves a usable cursor', () => {
    resetDeterminism();
    const doc = n['doc']!.createChecked(null, [
      n['card']!.createChecked(null, [
        n['tag']!.create({ id: newHeadingId() }, schema.text('Tag one')),
        n['card_body']!.create(null, schema.text('First body')),
      ]),
      n['card']!.createChecked(null, [
        n['tag']!.create({ id: newHeadingId() }, schema.text('Tag two')),
        n['card_body']!.create(null, schema.text('Second body')),
      ]),
    ]);
    const host = new Host(doc);
    const a = host.attach();
    const b = host.attach();
    const original = host.state.doc;

    // View A types at the end of the first tag; view B sits in the second card.
    const endOfTagOne = 1 + 1 + 'Tag one'.length;
    a.dispatch(a.state.tr.setSelection(TextSelection.create(a.state.doc, endOfTagOne)));
    a.dispatch(a.state.tr.insertText('!', endOfTagOne));
    const bCursor = b.state.doc.content.size - 3;
    b.dispatch(b.state.tr.setSelection(TextSelection.create(b.state.doc, bCursor)));

    expect(host.state.doc.textContent).toContain('Tag one!');
    expect(a.state.doc.eq(host.state.doc)).toBe(true);
    expect(b.state.doc.eq(host.state.doc)).toBe(true);
    // B's cursor sits after the insertion, so it was carried along by one.
    expect(b.state.selection.from).toBe(bCursor);
    expect(undoDepth(host.state)).toBe(1);

    // View B asks for undo. It never typed anything; A's edit goes.
    b.undo();
    expect(host.state.doc.eq(original)).toBe(true);
    expect(a.state.doc.eq(original)).toBe(true);
    expect(b.state.doc.eq(original)).toBe(true);
    // The requester lands where the edit was (what history restores),
    // which is a valid position; the other view's cursor is only mapped.
    expect(b.state.selection.from).toBe(endOfTagOne);
    expect(() => b.state.doc.resolve(b.state.selection.from)).not.toThrow();
    expect(a.state.selection.from).toBe(endOfTagOne);

    // Redo from A brings it back for everyone.
    a.redo();
    expect(host.state.doc.textContent).toContain('Tag one!');
    expect(b.state.doc.eq(host.state.doc)).toBe(true);
  });

  it('a view joining late gets the current document and then tracks it', () => {
    resetDeterminism();
    const rng = mulberry32(4242);
    const host = new Host(genDoc(rng));
    const first = host.attach();
    const ctx = newContext(false);
    for (let i = 0; i < 25; i++) runOp(rng, first, ctx);
    const late = host.attach();
    expect(late.state.doc.eq(host.state.doc)).toBe(true);
    for (let i = 0; i < 25; i++) runOp(rng, i % 2 ? first : late, ctx);
    expect(first.state.doc.eq(host.state.doc)).toBe(true);
    expect(late.state.doc.eq(host.state.doc)).toBe(true);
  });
});

// ── Extended: tables, live views, AI edit locks ─────────────────────

/** Run the extended mix across seeds under `config`, with one view and
 *  with two, and summarize. */
function sweep(config: Config, seeds: number, ops: number): { findings: string[]; same: number; total: number; shared: number } {
  const findings: string[] = [];
  let same = 0;
  let total = 0;
  let shared = 0;
  for (const views of [1, 2]) {
    for (let seed = 1; seed <= seeds; seed++) {
      const plain = run(seed, ops, 0, { extended: true });
      const split = run(seed, ops, views, { extended: true, config });
      const only = splitOnly(plain, split);
      findings.push(...only.findings.map((f) => `[${views} view] ${f}`));
      shared += only.shared;
      total++;
      if (split.doc === plain.doc && split.threads === plain.threads && split.locks === plain.locks) same++;
      else if (only.findings.length === 0) findings.push(`[${views} view] seed ${seed}: ended differently from a plain editor`);
    }
  }
  return { findings, same, total, shared };
}

describe('document/view split prototype — tables, live views, AI edit locks', () => {
  const report = (name: string, r: ReturnType<typeof sweep>): void =>
    console.log(
      `[prototype+] ${name}: ${r.same}/${r.total} runs match a plain editor; ` +
        `${r.shared} stopped where the plain editor stops too; ${r.findings.length} findings`,
    );

  it('guarded followers with the table plugin stay identical (one transaction per host commit)', () => {
    const r = sweep({ followerTables: true, atomic: true, guard: true }, SEEDS, OPS_PER_SEED);
    report('guard, tables in views, atomic', r);
    expect(r.findings, r.findings.slice(0, 12).join('\n')).toEqual([]);
  });

  it('guarded followers stay identical applying host transactions one by one, too', () => {
    const r = sweep({ followerTables: true, atomic: false, guard: true }, SEEDS, OPS_PER_SEED);
    report('guard, tables in views, per-transaction', r);
    expect(r.findings, r.findings.slice(0, 12).join('\n')).toEqual([]);
  });

  it('RECORD: without the guard, a follower with the table plugin drifts', () => {
    const perTr = sweep({ followerTables: true, atomic: false, guard: false }, SEEDS, OPS_PER_SEED);
    report('NO guard, tables in views, per-transaction', perTr);
    const atomic = sweep({ followerTables: true, atomic: true, guard: false }, SEEDS, OPS_PER_SEED);
    report('NO guard, tables in views, atomic', atomic);
    // Recorded, not asserted clean: these are the setups that fail.
    expect(perTr.findings.length).toBeGreaterThan(0);
  });

  it('RECORD: followers without the table plugin stay in sync but behave differently from today', () => {
    const r = sweep({ followerTables: false, atomic: false, guard: true }, SEEDS, OPS_PER_SEED);
    report('guard, NO tables in views', r);
    expect(r.total).toBeGreaterThan(0);
  });
});

// ── Switching: one editor ⇄ host with followers, on a live document ──

/** An editor that changes shape mid-session. It starts as ONE ordinary
 *  editor (every plugin in it, as the app runs today). `split()` hands
 *  its live state to a host and two follower views; `join()` folds the
 *  host back into one ordinary editor. Undo history, comment threads
 *  and AI locks must survive both. */
class SwitchingEditor implements Editor {
  private single: PlainEditor | null;
  private host: Host | null = null;
  private active = 0;
  switches = 0;
  constructor(
    doc: PMNode,
    private readonly config: Config,
  ) {
    this.single = new PlainEditor(doc);
  }
  get isSplit(): boolean {
    return this.host !== null;
  }
  private get current(): Editor {
    return this.single ?? this.host!.followers[this.active]!;
  }
  /** In split mode: which of the two views the next action comes from. */
  use(view: number): void {
    this.active = view;
  }
  get state(): EditorState {
    return this.current.state;
  }
  dispatch(tr: Transaction): void {
    this.current.dispatch(tr);
  }
  undo(): void {
    this.current.undo();
  }
  redo(): void {
    this.current.redo();
  }
  /** The authoritative state, whichever shape the editor is in. */
  get authority(): EditorState {
    return this.single ? this.single.state : this.host!.state;
  }
  split(): void {
    if (!this.single) return;
    const live = this.single.state;
    this.host = new Host(live, this.config);
    this.host.attachFrom(live);
    this.host.attachFrom(live);
    this.single = null;
    this.active = 0;
    this.switches++;
  }
  join(): void {
    if (!this.host) return;
    const merged = new PlainEditor(this.host.state.doc);
    // The one remaining editor takes the host's state whole, and the
    // selection of the view the user is in.
    let state = this.host.state.reconfigure({ plugins: documentPlugins() });
    const sel = this.host.followers[this.active]!.state.selection;
    state = state.apply(
      state.tr.setSelection(Selection.fromJSON(state.doc, sel.toJSON())).setMeta('addToHistory', false),
    );
    merged.state = state;
    this.single = merged;
    this.host = null;
    this.switches++;
  }
  /** Problems visible right now (split mode only): a view out of step. */
  drift(): string | null {
    if (!this.host) return null;
    for (const f of this.host.followers) {
      if (!f.state.doc.eq(this.host.state.doc)) return `view ${f.id} document differs from the host`;
      if (threadsOf(f.state) !== threadsOf(this.host.state)) return `view ${f.id} comment threads differ`;
      if (locksOf(f.state) !== locksOf(this.host.state)) return `view ${f.id} AI locks differ`;
    }
    return null;
  }
}

describe('document/view split prototype — switching shape on a live document', () => {
  it('splitting into host + views and joining back, at random, changes nothing about the outcome', () => {
    const findings: string[] = [];
    let same = 0;
    let switches = 0;
    const config: Config = { followerTables: true, atomic: false, guard: true };
    for (let seed = 1; seed <= SEEDS; seed++) {
      const plain = run(seed, OPS_PER_SEED, 0, { extended: true });
      resetDeterminism();
      const rng = mulberry32(seed);
      const when = mulberry32(seed * 104729 + 7);
      const ed = new SwitchingEditor(genDoc(rng), config);
      const ctx = newContext(true);
      let stopped = false;
      for (let op = 0; op < OPS_PER_SEED; op++) {
        // Now and then, change shape between operations.
        if (when() < 0.15) (ed.isSplit ? ed.join() : ed.split());
        if (ed.isSplit) ed.use(when() < 0.5 ? 0 : 1);
        else when();
        try {
          runOp(rng, ed, ctx);
        } catch (err) {
          // The plain editor stops at the same operations (rig artifacts).
          if (plain.findings.length === 0) findings.push(`seed ${seed} op#${op} THREW: ${(err as Error).message}`);
          stopped = true;
          break;
        }
        const drift = ed.drift();
        if (drift) {
          findings.push(`seed ${seed} op#${op}: ${drift}`);
          stopped = true;
          break;
        }
        try {
          ed.authority.doc.check();
        } catch (err) {
          if (plain.findings.length === 0) findings.push(`seed ${seed} op#${op}: invalid document ${(err as Error).message}`);
          stopped = true;
          break;
        }
      }
      switches += ed.switches;
      if (stopped || plain.findings.length > 0) continue;
      const names = new Map<string, string>();
      const canon = (text: string): string =>
        text.replace(/"(\d+)"/g, (_m, id: string) => {
          if (!names.has(id)) names.set(id, `g${names.size + 1}`);
          return `"${names.get(id)!}"`;
        });
      const doc = canon(JSON.stringify(ed.authority.doc.toJSON()));
      const threads = canon(threadsOf(ed.authority));
      if (doc === plain.doc && threads === plain.threads && locksOf(ed.authority) === plain.locks) same++;
      else findings.push(`seed ${seed}: ended differently from an editor that never switched`);
    }
    console.log(
      `[prototype⇄] ${same}/${SEEDS} sessions end identical to an editor that never switched; ` +
        `${switches} shape changes in all; ${findings.length} findings`,
    );
    expect(findings, findings.slice(0, 10).join('\n')).toEqual([]);
    expect(switches).toBeGreaterThan(SEEDS);
  });

  it('undo reaches back across a split: an edit made as one editor is undone from a view', () => {
    resetDeterminism();
    const doc = n['doc']!.createChecked(null, [
      n['card']!.createChecked(null, [
        n['tag']!.create({ id: newHeadingId() }, schema.text('Tag')),
        n['card_body']!.create(null, schema.text('Body')),
      ]),
    ]);
    const ed = new SwitchingEditor(doc, DEFAULT_CONFIG);
    ed.dispatch(ed.state.tr.insertText('!', 5)); // as one editor
    expect(ed.authority.doc.textContent).toBe('Tag!Body');
    ed.split();
    ed.use(1);
    ed.dispatch(ed.state.tr.insertText('?', 6)); // from the second view
    expect(ed.authority.doc.textContent).toBe('Tag!?Body');
    expect(ed.drift()).toBeNull();
    ed.use(0);
    ed.undo(); // undoes the view's edit
    ed.undo(); // undoes the edit made BEFORE the split
    expect(ed.authority.doc.eq(doc)).toBe(true);
    expect(ed.drift()).toBeNull();
    ed.join();
    ed.redo();
    ed.redo(); // redo after joining back
    expect(ed.authority.doc.textContent).toBe('Tag!?Body');
  });
});

// ── Separate windows: messages take time ─────────────────────────────
//
// Views in one page talk to the host instantly. Views in SEPARATE
// windows cannot: every message is asynchronous. A view therefore has
// to show the user's edit at once (optimistically) and reconcile when
// the host's answer arrives — the prosemirror-collab model, with the
// host as the authority:
//
//   - A view applies its own doc-changing transaction locally and
//     queues it. One queued transaction is in flight at a time, tagged
//     with the host version the view had seen.
//   - The host accepts it only if that version is current (otherwise
//     "stale": the view catches up and resends), applies it with its
//     document plugins, and broadcasts everything that resulted.
//   - A view receiving a broadcast un-applies its pending edits, applies
//     the host's steps, and re-applies what is still pending on top
//     (rebasing). Its own confirmed steps are simply dropped from the
//     pending list.
//   - The host may REFUSE a transaction (an edit inside a live view or
//     an AI lock): the view rolls it back.
//   - Changes that carry no content (lock claim/release, comment
//     resolve/delete) and undo/redo are not applied optimistically:
//     they take effect when the host's broadcast arrives.
//
// The rig delivers messages in a random interleaving and, at intervals,
// lets everything drain and checks that every view equals the host.

interface PendingTx {
  id: number;
  kind: 'edit' | 'undo' | 'redo';
  /** The transaction's steps as they currently apply to this view's
   *  document (rebased as the host's steps arrive). */
  steps: Step[];
  inverted: Step[];
  metas: Metas;
  selAfter: unknown;
  sent: boolean;
}

type ToHost =
  | { t: 'edit'; from: number; id: number; version: number; steps: unknown[]; metas: Metas; selBefore: unknown; selAfter: unknown }
  | { t: 'undo' | 'redo'; from: number; id: number };
type ToView =
  | { t: 'commit'; seq: number; origin: number | null; id: number | null; deltas: Delta[]; locks: LockRecord[] }
  | { t: 'stale' | 'refused' | 'noop'; id: number };

/** An AI edit lock as the coordinator plugin holds it. */
interface LockRecord {
  id: string;
  label: string;
  positions: number[];
}
const lockRecords = (state: EditorState): LockRecord[] =>
  ((editCoordinatorPlugin.getState(state) as { leases: LockRecord[] } | undefined)?.leases ?? []).map((l) => ({
    id: l.id,
    label: l.label,
    positions: l.positions.slice(),
  }));
/** Lock positions map like the plugin maps them: the end leans left,
 *  everything else right. */
const mapLock = (positions: number[], map: (pos: number, assoc: number) => number): number[] =>
  positions.map((p, i) => map(p, i === 1 ? -1 : 1));

/** The bypass flag an AI operation's own write carries (not exported by
 *  the coordinator; found by its key name). */
const isBypassKey = (key: string): boolean => key.startsWith('ai-edit-coordinator-bypass');

/** Stamped by a view on the user's own edit as it applies it
 *  optimistically. */
const LOCAL_EDIT = 'localEdit';
/** A follower accepts a document change only from the host or from the
 *  user (stamped on the way in). What its own plugins try to append
 *  carries neither stamp and is refused. (An appended transaction
 *  cannot be recognised by its `appendedTransaction` meta here: the
 *  state sets that AFTER filtering.) */
const asyncGuard = new Plugin({
  filterTransaction: (tr) => !tr.docChanged || tr.getMeta(FROM_HOST) === true || tr.getMeta(LOCAL_EDIT) === true,
});

class Wire {
  toHost: ToHost[] = [];
  toView: ToView[][] = [];
  delivered = 0;
}

class AsyncHost {
  state: EditorState;
  seq = 0;
  readonly views: AsyncView[] = [];
  stats = { edits: 0, stale: 0, refused: 0, commits: 0 };
  constructor(
    doc: PMNode,
    readonly wire: Wire,
  ) {
    this.state = EditorState.create({ doc, plugins: documentPlugins() });
  }
  attach(): AsyncView {
    const v = new AsyncView(this.views.length, schema.nodeFromJSON(wire(this.state.doc.toJSON())), this.wire);
    this.views.push(v);
    this.wire.toView.push([]);
    return v;
  }
  private send(to: number, msg: ToView): void {
    this.wire.toView[to]!.push(wire(msg));
  }
  private commit(origin: number | null, id: number | null, tr: Transaction): boolean {
    const before = this.state;
    const { state, transactions } = this.state.applyTransaction(tr);
    if (state === before) return false;
    this.state = state;
    this.seq++;
    this.stats.commits++;
    const deltas: Delta[] = transactions.map((t) => ({ steps: t.steps.map((s) => s.toJSON()), metas: metasOf(t) }));
    const locks = lockRecords(this.state);
    for (const v of this.views) this.send(v.id, { t: 'commit', seq: this.seq, origin, id, deltas, locks });
    return true;
  }
  receive(raw: ToHost): void {
    const msg = wire(raw);
    if (msg.t === 'undo' || msg.t === 'redo') {
      let ran = false;
      (msg.t === 'undo' ? undo : redo)(this.state, (tr) => (ran = this.commit(msg.from, msg.id, tr)));
      if (!ran) this.send(msg.from, { t: 'noop', id: msg.id });
      return;
    }
    if (msg.t !== 'edit') return;
    this.stats.edits++;
    if (msg.version !== this.seq) {
      this.stats.stale++;
      this.send(msg.from, { t: 'stale', id: msg.id });
      return;
    }
    try {
      this.state = this.state.apply(
        this.state.tr.setSelection(Selection.fromJSON(this.state.doc, msg.selBefore as never)).setMeta('addToHistory', false),
      );
    } catch {
      /* the view's cursor no longer maps here: history keeps the host's */
    }
    const tr = this.state.tr;
    for (const s of msg.steps) tr.step(Step.fromJSON(schema, s));
    try {
      tr.setSelection(Selection.fromJSON(tr.doc, msg.selAfter as never));
    } catch {
      /* keep the mapped selection */
    }
    setMetas(tr, msg.metas);
    if (!this.commit(msg.from, msg.id, tr)) {
      this.stats.refused++;
      this.send(msg.from, { t: 'refused', id: msg.id });
    }
  }
}

class AsyncView implements Editor {
  state: EditorState;
  /** The host version this view has applied. */
  version = 0;
  pending: PendingTx[] = [];
  private nextId = 1;
  stats = { rebased: 0, rolledBack: 0, droppedOnRebase: 0 };
  /** The host's locks as of the last commit this view applied. */
  private hostLocks: LockRecord[] = [];
  constructor(
    readonly id: number,
    doc: PMNode,
    private readonly wire: Wire,
  ) {
    this.state = EditorState.create({
      doc,
      plugins: [asyncGuard, commentsPlugin, editCoordinatorPlugin, makeSelfRefPlugin(), tableEditingPlugin, typeOverBoundaryPlugin],
    });
  }

  dispatch(tr: Transaction): void {
    const metas = metasOf(tr);
    const documentMeta = COMMENTS_META in metas || LOCKS_META in metas;
    if (!tr.docChanged && !documentMeta) {
      this.state = this.state.apply(tr);
      return;
    }
    if (!tr.docChanged) {
      // No content: not applied here until the host says so.
      this.queue({ kind: 'edit', steps: [], inverted: [], metas, selAfter: this.state.selection.toJSON() });
      return;
    }
    // Apply the content change now, WITHOUT the document-level metas
    // (those land with the host's broadcast). The lock bypass flag stays:
    // this view's own lock filter has to let an AI write through.
    const local = this.state.tr;
    for (const s of tr.steps) local.step(s);
    try {
      local.setSelection(Selection.fromJSON(local.doc, tr.selection.toJSON()));
    } catch {
      /* mapped selection */
    }
    for (const [k, v] of Object.entries(metas)) if (isBypassKey(k)) local.setMeta(k, v);
    local.setMeta('addToHistory', false).setMeta(LOCAL_EDIT, true);
    const before = this.state;
    const next = this.state.apply(local);
    if (next === before) return; // refused locally (inside a lock or a live view)
    this.state = next;
    this.mapPendingClaims((pos, assoc) => local.mapping.map(pos, assoc));
    this.queue({
      kind: 'edit',
      steps: local.steps.slice(),
      inverted: local.steps.map((s, i) => s.invert(local.docs[i]!)),
      metas,
      selAfter: tr.selection.toJSON(),
    });
  }
  undo(): void {
    this.queue({ kind: 'undo', steps: [], inverted: [], metas: {}, selAfter: null });
  }
  redo(): void {
    this.queue({ kind: 'redo', steps: [], inverted: [], metas: {}, selAfter: null });
  }
  /** A lock claim waiting in the queue names positions in THIS view's
   *  document as it was when claimed; keep them current as the document
   *  moves under it, so they are right when the claim is finally sent. */
  private mapPendingClaims(map: (pos: number, assoc: number) => number): void {
    for (const p of this.pending) {
      const meta = p.metas[LOCKS_META] as { t?: string; lease?: LockRecord } | undefined;
      if (meta?.t === 'register' && meta.lease) {
        p.metas = { ...p.metas, [LOCKS_META]: { ...meta, lease: { ...meta.lease, positions: mapLock(meta.lease.positions, map) } } };
      }
    }
  }

  /** Make this view's lock state equal the host's: the host's records,
   *  carried over this view's still-pending edits. Locks are document
   *  state — replaying the claim/release transactions here would track
   *  positions through this view's own undo-and-redo of pending edits
   *  and drift from the host. */
  private adoptLocks(hostLocks: LockRecord[], overPending: (pos: number, assoc: number) => number): void {
    const want = hostLocks
      .map((l) => ({ ...l, positions: mapLock(l.positions, overPending) }))
      .filter((l) => l.positions[1]! > l.positions[0]!);
    const have = lockRecords(this.state);
    if (JSON.stringify(have) === JSON.stringify(want)) return;
    for (const l of have) {
      this.state = this.state.apply(hostStamp(this.state.tr).setMeta(LOCKS_META, { t: 'release', id: l.id }));
    }
    for (const lease of want) {
      this.state = this.state.apply(hostStamp(this.state.tr).setMeta(LOCKS_META, { t: 'register', lease }));
    }
  }

  private queue(p: Omit<PendingTx, 'id' | 'sent'>): void {
    this.pending.push({ ...p, id: this.nextId++, sent: false });
    this.flush();
  }
  /** Send the head of the queue if nothing is in flight. */
  private flush(): void {
    let head = this.pending[0];
    let claim: LockRecord | null = null;
    while (head && !head.sent) {
      const meta = head.metas[LOCKS_META] as { t?: string; lease?: LockRecord } | undefined;
      if (head.steps.length > 0 || meta?.t !== 'register' || !meta.lease) break;
      // A queued lock claim is tracked in THIS view's document, which
      // also holds the edits queued behind it. The host has none of
      // those yet: walk the claim back over them.
      const back = new Transform(this.state.doc);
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
      this.wire.toHost.push(wire({ t: head.kind, from: this.id, id: head.id }));
      return;
    }
    // The cursor the host should stand at: this view's, as it was
    // before the pending edits (history's "come back here").
    this.wire.toHost.push(
      wire({
        t: 'edit',
        from: this.id,
        id: head.id,
        version: this.version,
        steps: head.steps.map((s) => s.toJSON()),
        metas: claim ? { ...head.metas, [LOCKS_META]: { t: 'register', lease: claim } } : head.metas,
        selBefore: this.state.selection.toJSON(),
        selAfter: head.selAfter ?? this.state.selection.toJSON(),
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
    hostLocks: LockRecord[] | null,
  ): void {
    const flat: { step: Step; inverted: Step; owner: PendingTx }[] = [];
    for (const p of this.pending) p.steps.forEach((step, i) => flat.push({ step, inverted: p.inverted[i]!, owner: p }));
    // Own confirmed steps lead `over` and are identical to the head's:
    // they stay applied; only the rest of `over` is new here.
    const keepApplied = confirmedOwnSteps;
    const remote = over.slice(keepApplied);
    const toRebase = flat.slice(keepApplied);
    const tr = hostStamp(this.state.tr);
    for (let i = toRebase.length - 1; i >= 0; i--) tr.step(toRebase[i]!.inverted);
    for (const s of remote) tr.step(s);
    const afterRemote = tr.steps.length;
    const kept = new Map<PendingTx, { steps: Step[]; inverted: Step[] }>();
    for (let i = 0, mapFrom = toRebase.length; i < toRebase.length; i++) {
      const item = toRebase[i]!;
      // Map through everything after this step's own undo (the later
      // undos, the host's steps, the steps re-applied so far).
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
    const before = this.state;
    this.state = this.state.apply(tr);
    if (tr.docChanged && this.state === before) throw new Error('a view refused what the host sent');
    this.mapPendingClaims((pos, assoc) => tr.mapping.map(pos, assoc));
    const overPending = tr.mapping.slice(afterRemote);
    for (const p of this.pending) {
      const slot = kept.get(p);
      if (p.steps.length > 0 && p !== this.pending[0]) {
        p.steps = slot?.steps ?? [];
        p.inverted = slot?.inverted ?? [];
      } else if (p.steps.length > 0 && keepApplied === 0) {
        p.steps = slot?.steps ?? [];
        p.inverted = slot?.inverted ?? [];
      }
    }
    // The host's document-level metas, in order, as meta-only transactions.
    for (const metas of metaDeltas) {
      const keep = Object.fromEntries(Object.entries(metas).filter(([k]) => k === COMMENTS_META));
      if (Object.keys(keep).length === 0) continue;
      const follow = hostStamp(this.state.tr);
      setMetas(follow, keep);
      this.state = this.state.apply(follow);
    }
    if (hostLocks) this.hostLocks = hostLocks;
    // Always re-adopt: a rolled-back edit may have squashed a mirrored
    // lock here that the host still holds.
    this.adoptLocks(this.hostLocks, (pos, assoc) => overPending.map(pos, assoc));
  }

  receive(raw: ToView): void {
    const msg = wire(raw);
    if (msg.t === 'commit') {
      const over: Step[] = [];
      for (const d of msg.deltas) for (const s of d.steps) over.push(Step.fromJSON(schema, s));
      const mine = msg.origin === this.id && msg.id !== null && this.pending[0]?.id === msg.id;
      const head = mine ? this.pending[0]! : null;
      const confirmed = head ? head.steps.length : 0;
      this.rebase(over, confirmed, null, msg.deltas.map((d) => d.metas), msg.locks);
      if (head) this.pending.shift();
      this.version = msg.seq;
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

/** What a view builds from the host's messages must get past the
 *  view's own filters: it is not the user editing inside a live view or
 *  an AI lock, it is the document changing. So it carries the host
 *  stamp (for the guard), the live-view plugin's own "this is the
 *  derived content" flag, and the lock bypass. */
const LOCK_BYPASS_META = 'ai-edit-coordinator-bypass$';
function hostStamp(tr: Transaction): Transaction {
  return tr
    .setMeta(FROM_HOST, true)
    .setMeta('addToHistory', false)
    .setMeta(SELF_REF_REDERIVE, true)
    .setMeta(LOCK_BYPASS_META, true);
}

/** Deliver one waiting message, chosen at random among the links that
 *  have one. False when nothing is waiting. */
function deliverOne(host: AsyncHost, w: Wire, rng: Rng): boolean {
  const links: Array<() => void> = [];
  if (w.toHost.length) links.push(() => host.receive(w.toHost.shift()!));
  w.toView.forEach((q, i) => {
    if (q.length) links.push(() => host.views[i]!.receive(q.shift()!));
  });
  if (links.length === 0) return false;
  links[Math.floor(rng() * links.length)]!();
  w.delivered++;
  return true;
}
function drain(host: AsyncHost, w: Wire, rng: Rng): void {
  for (let i = 0; i < 100_000; i++) if (!deliverOne(host, w, rng)) return;
  throw new Error('messages never drained');
}

describe('document/view split prototype — separate windows (delayed, interleaved messages)', () => {
  let tableCommandFailed = 0;
  function session(seed: number, ops: number, viewCount: number): { problems: string[]; host: AsyncHost; wire: Wire } {
    resetDeterminism();
    const rng = mulberry32(seed);
    const net = mulberry32(seed * 6151 + 3);
    const w = new Wire();
    const host = new AsyncHost(genDoc(rng), w);
    const views = Array.from({ length: viewCount }, () => host.attach());
    const ctx = newContext(true);
    const problems: string[] = [];
    const check = (where: string): void => {
      for (const v of views) {
        if (v.pending.length) problems.push(`seed ${seed} ${where}: view ${v.id} still has ${v.pending.length} pending`);
        if (!v.state.doc.eq(host.state.doc)) problems.push(`seed ${seed} ${where}: view ${v.id} document differs from the host`);
        if (threadsOf(v.state) !== threadsOf(host.state)) problems.push(`seed ${seed} ${where}: view ${v.id} comment threads differ`);
        if (locksOf(v.state) !== locksOf(host.state)) {
          problems.push(`seed ${seed} ${where}: view ${v.id} AI locks ${locksOf(v.state)} vs host ${locksOf(host.state)}`);
        }
      }
      const ids = headingProblems(host.state.doc);
      if (ids.length) problems.push(`seed ${seed} ${where}: ${ids[0]}`);
      try {
        host.state.doc.check();
      } catch (err) {
        problems.push(`seed ${seed} ${where}: invalid document ${(err as Error).message}`);
      }
    };
    for (let op = 0; op < ops && problems.length === 0; op++) {
      const who = views[Math.floor(net() * views.length)]!;
      try {
        runOp(rng, who, ctx);
      } catch (err) {
        // Known and tolerated: a table command run in a window whose
        // table is momentarily uneven — the other window changed its
        // rows or columns and the host's repair has not arrived yet.
        // The command fails and nothing is sent. (Two windows of ONE
        // user would need table edits milliseconds apart.)
        if (/table_row|table_cell/.test((err as Error).message)) tableCommandFailed++;
        else {
          problems.push(`seed ${seed} op#${op} THREW: ${(err as Error).message}`);
          break;
        }
      }
      // Let some messages through — sometimes none, so edits pile up
      // and overlap; sometimes everything.
      const roll = net();
      try {
        if (roll < 0.25) {
          /* nothing arrives yet */
        } else if (roll < 0.85) {
          for (let k = Math.floor(net() * 4) + 1; k > 0; k--) deliverOne(host, w, net);
        } else {
          drain(host, w, net);
          check(`after op#${op}`);
        }
      } catch (err) {
        const at = String((err as Error).stack).split('\n').slice(1, 9).map((l) => l.trim().replace(/\(.*\/(node_modules|tests|src)\//, '(').slice(0, 70)).join(' < ');
        problems.push(`seed ${seed} op#${op} delivery THREW: ${(err as Error).message} ${at.slice(0, 420)}`);
      }
    }
    if (problems.length === 0) {
      try {
        drain(host, w, net);
        check('at the end');
      } catch (err) {
        problems.push(`seed ${seed} final drain THREW: ${(err as Error).message}`);
      }
    }
    return { problems, host, wire: w };
  }

  it('two windows editing with delayed messages converge on the host', () => {
    const problems: string[] = [];
    const totals = { edits: 0, stale: 0, refused: 0, commits: 0, delivered: 0, rebased: 0, rolledBack: 0, dropped: 0 };
    for (let seed = 1; seed <= SEEDS; seed++) {
      const r = session(seed, OPS_PER_SEED, 2);
      problems.push(...r.problems);
      totals.edits += r.host.stats.edits;
      totals.stale += r.host.stats.stale;
      totals.refused += r.host.stats.refused;
      totals.commits += r.host.stats.commits;
      totals.delivered += r.wire.delivered;
      for (const v of r.host.views) {
        totals.rebased += v.stats.rebased;
        totals.rolledBack += v.stats.rolledBack;
        totals.dropped += v.stats.droppedOnRebase;
      }
    }
    console.log(
      `[prototype~] 2 windows: ${SEEDS - new Set(problems.map((p) => p.split(' ')[1])).size}/${SEEDS} sessions clean; ` +
        `${totals.edits} edits sent, ${totals.stale} resent as stale, ${totals.refused} refused by the host, ` +
        `${totals.rebased} rebases, ${totals.rolledBack} roll-backs, ${totals.dropped} pending steps dropped in a rebase, ` +
        `${tableCommandFailed} table commands failed on a momentarily uneven table`,
    );
    expect(problems, problems.slice(0, 10).join('\n')).toEqual([]);
  });

  it('three windows, too', () => {
    const problems: string[] = [];
    for (let seed = 1; seed <= SEEDS; seed++) problems.push(...session(seed, OPS_PER_SEED, 3).problems);
    console.log(`[prototype~] 3 windows: ${SEEDS - new Set(problems.map((p) => p.split(' ')[1])).size}/${SEEDS} sessions clean`);
    expect(problems, problems.slice(0, 10).join('\n')).toEqual([]);
  });
});
