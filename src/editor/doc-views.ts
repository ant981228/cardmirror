/**
 * Linked views — several editors showing ONE document.
 *
 * A document normally lives in one editor, which runs every plugin. When
 * a second view of it is opened, the document moves into a `LinkedViews`:
 *
 *   - the HOST is an `EditorState` with the full plugin set and the undo
 *     history. It is the document. It has no window.
 *   - each VIEW is an ordinary editor on its own copy of the document,
 *     with the same plugins minus the undo history, plus a guard that
 *     refuses every document change that did not come from the host.
 *
 * An edit made in a view is not applied there. Its steps, selection and
 * flags go to the host; the host applies them (its normalizer plugins
 * add whatever they add); and everything that resulted is dispatched
 * into every view, the originating one included. All of this is
 * synchronous: the views are in one page.
 *
 * When only one view is left, the host's state is handed back to it and
 * the document is an ordinary single editor again (`release`).
 *
 * The design and its rules were established with a prototype rig before
 * any of this was written: tests/editor/doc-view-split-prototype.test.ts.
 * The ones that matter here:
 *
 *   - Views need the guard. A view runs plugins that correct the
 *     document after a change (the table fixer, the normalizers); in a
 *     view they would correct what the host already corrected, or what
 *     the host deliberately left alone, and the copies would drift.
 *   - What the host sends is a fact, not a proposal: it is tagged
 *     sync-origin so every filter in the view admits it.
 *   - Transaction flags cross in both directions. Comment threads and AI
 *     edit locks live in plugin state driven by flags; a lock's own
 *     write carries a bypass flag the host's lock filter must see.
 *   - Changes that carry no content can still be the document's
 *     business (claiming a lock, resolving a comment): those are
 *     forwarded too.
 *   - Undo and redo are requests to the host.
 */

import { EditorState, Plugin, PluginKey, Selection, type Command, type Transaction } from 'prosemirror-state';
import { undo, redo, undoDepth, redoDepth } from 'prosemirror-history';
import { markSyncOrigin } from './sync-origin.js';

/** Stamped on every transaction a view receives from the host. */
export const FROM_HOST_META = 'docViewsFromHost';

export function isFromHost(tr: Transaction): boolean {
  return tr.getMeta(FROM_HOST_META) === true;
}

/** "Only the host changes the document." First in a view's plugin list.
 *  Transactions a view's own plugins append pass through
 *  filterTransaction too, so this also stops them. */
export const viewGuardPlugin = new Plugin({
  key: new PluginKey('docViewsGuard'),
  filterTransaction: (tr) => !tr.docChanged || isFromHost(tr),
});

/** Present in every view of a linked document: says which document it
 *  belongs to and which view it is. How code that only has an
 *  `EditorState` (a command, a plugin) reaches the document's undo
 *  history, which a view does not hold. */
const linkedDocKey = new PluginKey('docViewsLink');
/** The shared document's undo history, as a view reaches it. */
export interface DocHistoryHandle {
  readonly undoDepth: number;
  readonly redoDepth: number;
  undo(): void;
  redo(): void;
}

function linkOf(state: EditorState): DocHistoryHandle | null {
  const plugin = linkedDocKey.get(state);
  return plugin ? (plugin.spec as unknown as { link: DocHistoryHandle }).link : null;
}

/** The plugin that marks a state as one of several views of a document
 *  and gives commands its undo history. In-page views get it from
 *  `LinkedViews.viewState`; a window following a document in another
 *  process (remote-doc.ts) adds it itself. */
export function docHistoryLinkPlugin(handle: DocHistoryHandle): Plugin {
  return new Plugin({ key: linkedDocKey, link: handle } as never);
}

/** Whether `state` is one of several views of a document. */
export function isLinkedView(state: EditorState): boolean {
  return linkOf(state) !== null;
}

/** Undo steps available for the document `state` shows — its own
 *  history's, or the shared document's when it is one of several views. */
export function docUndoDepth(state: EditorState): number {
  const link = linkOf(state);
  return link ? link.undoDepth : (undoDepth(state) as number);
}

export function docRedoDepth(state: EditorState): number {
  const link = linkOf(state);
  return link ? link.redoDepth : (redoDepth(state) as number);
}

/** Undo for the document `state` shows. In a linked view it asks the
 *  shared document (the `dispatch` argument is only a "do it" flag
 *  there: the result arrives through the view's normal update path). */
export const docUndo: Command = (state, dispatch, view) => {
  const link = linkOf(state);
  if (!link) return undo(state, dispatch, view);
  if (link.undoDepth === 0) return false;
  if (dispatch) link.undo();
  return true;
};

export const docRedo: Command = (state, dispatch, view) => {
  const link = linkOf(state);
  if (!link) return redo(state, dispatch, view);
  if (link.redoDepth === 0) return false;
  if (dispatch) link.redo();
  return true;
};

/** Whether a view's own plugins would let `tr` through. A view never
 *  applies its own document changes, so its filters (read mode, the
 *  reading view, a live view's read-only rule) would otherwise never be
 *  asked — and an edit they forbid would reach the document through the
 *  back door. Asked before anything is forwarded. */
function viewAdmits(state: EditorState, tr: Transaction): boolean {
  for (const plugin of state.plugins) {
    if (plugin === viewGuardPlugin) continue;
    const filter = plugin.spec.filterTransaction;
    if (filter && !filter.call(plugin, tr, state)) return false;
  }
  return true;
}

/** More document changes than this inside one second is a loop, not
 *  editing (a held key repeats ~30 times a second; a paste is one). */
const RUNAWAY_COMMITS = 300;

/** Flags that cannot or must not cross between host and view: object
 *  references, and the history plugin's own bookkeeping. */
const UNFORWARDABLE = new Set(['appendedTransaction', 'history$', FROM_HOST_META]);

function metasOf(tr: Transaction): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const raw = (tr as unknown as { meta: Record<string, unknown> }).meta;
  for (const key of Object.keys(raw)) if (!UNFORWARDABLE.has(key)) out[key] = raw[key];
  return out;
}

function copyMetas(into: Transaction, metas: Record<string, unknown>): Transaction {
  for (const key of Object.keys(metas)) into.setMeta(key, metas[key]);
  return into;
}

/** One editor showing the document. */
export interface ViewPort {
  readonly state: EditorState;
  /** Apply a transaction the host produced. Goes through the view's
   *  normal dispatch path so its chrome (outline, word count, comments
   *  column) follows; the transaction carries `FROM_HOST_META`. */
  receive(tr: Transaction): void;
}

export interface LinkedViewsOptions {
  /** The full plugin set for this document, history included — the
   *  host's. Fresh instances each call. */
  hostPlugins(): Plugin[];
  /** Flags that make a transaction the document's business even when it
   *  changes no content (comment threads, AI edit locks). */
  documentMetas: readonly (PluginKey | string)[];
  /** The host's state changed (content or document-level plugin state).
   *  `docChanged` says whether content did. */
  onHostChange?(docChanged: boolean): void;
}

export class LinkedViews {
  private hostState: EditorState;
  private readonly ports = new Set<ViewPort>();
  private readonly documentMetaKeys: string[];

  /** Take over a live editor state: its document, undo history, comment
   *  threads and locks become the host's. */
  constructor(
    live: EditorState,
    private readonly opts: LinkedViewsOptions,
  ) {
    this.hostState = live.reconfigure({ plugins: opts.hostPlugins() });
    this.documentMetaKeys = opts.documentMetas.map((k) =>
      typeof k === 'string' ? k : (k as unknown as { key: string }).key,
    );
  }

  /** The document. */
  get state(): EditorState {
    return this.hostState;
  }

  get viewCount(): number {
    return this.ports.size;
  }

  /** The state a view of this document starts from: the host's current
   *  document and document-level plugin state, under the view's own
   *  plugin list (`viewPlugins` — no history; the guard and the link
   *  back to this document are added here). `port` is the view's port,
   *  resolved lazily: it usually does not exist yet when the state is
   *  built. */
  viewState(viewPlugins: Plugin[], port: () => ViewPort, from: EditorState = this.hostState): EditorState {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const links = this;
    const link = docHistoryLinkPlugin({
      get undoDepth() {
        return links.undoDepth;
      },
      get redoDepth() {
        return links.redoDepth;
      },
      undo: () => links.undo(port()),
      redo: () => links.redo(port()),
    });
    return from.reconfigure({ plugins: [viewGuardPlugin, link, ...viewPlugins] });
  }

  attach(port: ViewPort): void {
    this.ports.add(port);
  }

  detach(port: ViewPort): void {
    this.ports.delete(port);
  }

  /** Fold the document back into one ordinary editor: the host's state
   *  under `plugins` (the full single-editor set), with `selection`
   *  (the remaining view's). The LinkedViews is finished after this. */
  release(plugins: Plugin[], selection: Selection): EditorState {
    let state = this.hostState.reconfigure({ plugins });
    try {
      state = state.apply(
        state.tr
          .setSelection(Selection.fromJSON(state.doc, selection.toJSON()))
          .setMeta('addToHistory', false),
      );
    } catch {
      /* a selection the document no longer has: keep the host's */
    }
    this.ports.clear();
    return state;
  }

  /** Whether `tr`, dispatched in a view, is the document's business. */
  concerns(tr: Transaction): boolean {
    if (isFromHost(tr)) return false;
    if (tr.docChanged) return true;
    const raw = (tr as unknown as { meta: Record<string, unknown> }).meta;
    return this.documentMetaKeys.some((k) => k in raw);
  }

  /** A transaction dispatched in `origin` that concerns the document:
   *  apply it to the host and tell every view what resulted. Returns
   *  false when the host refused it (nothing changed anywhere). */
  forward(origin: ViewPort, tr: Transaction): boolean {
    if (!viewAdmits(origin.state, tr)) return false;
    // Stand where the originating view stands, so the undo history
    // records THAT view's cursor as the one to come back to.
    this.standAt(origin.state.selection);
    const hostTr = this.hostState.tr;
    for (const step of tr.steps) hostTr.step(step);
    try {
      hostTr.setSelection(Selection.fromJSON(hostTr.doc, tr.selection.toJSON()));
    } catch {
      /* keep the mapped selection */
    }
    if (tr.storedMarksSet) hostTr.setStoredMarks(tr.storedMarks);
    copyMetas(hostTr, metasOf(tr));
    return this.commit(hostTr, origin, tr.scrolledIntoView);
  }

  /** A change made by the document itself, not by any view (the
   *  save's comment-thread tidy, for instance). */
  dispatchHost(tr: Transaction): void {
    this.commit(tr, null, false);
  }

  /** Undo, asked for from `origin`. False when there was nothing to undo. */
  undo(origin: ViewPort): boolean {
    return undo(this.hostState, (tr) => void this.commit(tr, origin, true));
  }

  redo(origin: ViewPort): boolean {
    return redo(this.hostState, (tr) => void this.commit(tr, origin, true));
  }

  get undoDepth(): number {
    return undoDepth(this.hostState) as number;
  }

  get redoDepth(): number {
    return redoDepth(this.hostState) as number;
  }

  private standAt(selection: Selection): void {
    try {
      this.hostState = this.hostState.apply(
        this.hostState.tr
          .setSelection(Selection.fromJSON(this.hostState.doc, selection.toJSON()))
          .setMeta('addToHistory', false),
      );
    } catch {
      /* the view's cursor does not map here: the host keeps its own */
    }
  }

  /** True while a commit is telling the views what happened. */
  private broadcasting = false;
  /** Document changes a view asked for WHILE being told about an
   *  earlier one (a plugin reacting to the update). They run after the
   *  current broadcast finishes, so every view sees changes in order. */
  private readonly deferred: Array<() => void> = [];
  /** Times of recent commits, for the runaway check. */
  private recent: number[] = [];
  private recentLog: string[] = [];
  private tripped = false;

  /** A view that answers every update from the host with another
   *  document change makes a loop that never ends (the two views feed
   *  each other). Better to stop forwarding and say so than to hang the
   *  window: past `RUNAWAY_COMMITS` commits inside one second, further
   *  changes are dropped until the burst ends. */
  private runaway(describe: () => string): boolean {
    const now = Date.now();
    this.recent.push(now);
    this.recentLog.push(describe());
    if (this.recentLog.length > 12) this.recentLog.shift();
    while (this.recent.length && now - this.recent[0]! > 1000) this.recent.shift();
    if (this.recent.length <= RUNAWAY_COMMITS) {
      this.tripped = false;
      return false;
    }
    if (!this.tripped) {
      this.tripped = true;
      console.error(
        `[cardmirror] linked views: ${this.recent.length} document changes in one second — ` +
          `a view is answering every update with another change. Dropping changes until it stops. ` +
          `Last: ${this.recentLog.join(' || ')}`,
      );
    }
    return true;
  }

  private commit(tr: Transaction, origin: ViewPort | null, scroll: boolean): boolean {
    if (this.broadcasting) {
      // Asked for from inside a view's `receive`: the transaction was
      // built on that view's document as it stood mid-broadcast, which
      // is this host's document — replay it once the broadcast is done.
      this.deferred.push(() => {
        const replay = this.hostState.tr;
        try {
          for (const step of tr.steps) replay.step(step);
        } catch {
          return; // no longer applies
        }
        copyMetas(replay, metasOf(tr));
        this.commit(replay, origin, scroll);
      });
      return true;
    }
    const ports0 = [...this.ports];
    if (
      this.runaway(
        () =>
          `view ${origin ? ports0.indexOf(origin) : 'host'} steps=${tr.steps.length} ` +
          `metas=${Object.keys(metasOf(tr)).join(',')}`,
      )
    ) {
      return false;
    }
    const before = this.hostState;
    const { state, transactions } = this.hostState.applyTransaction(tr);
    if (state === before) return false;
    this.hostState = state;
    let docChanged = false;
    // Every view applies exactly what the host applied, one transaction
    // per host transaction, with its flags.
    const ports = [...this.ports];
    this.broadcasting = true;
    try {
      this.broadcast(transactions, ports, origin, scroll, state);
    } finally {
      this.broadcasting = false;
    }
    for (const t of transactions) if (t.docChanged) docChanged = true;
    this.opts.onHostChange?.(docChanged);
    // Changes views asked for while being updated, in the order asked.
    while (this.deferred.length) this.deferred.shift()!();
    return true;
  }

  private broadcast(
    transactions: readonly Transaction[],
    ports: ViewPort[],
    origin: ViewPort | null,
    scroll: boolean,
    state: EditorState,
  ): void {
    transactions.forEach((applied, index) => {
      const last = index === transactions.length - 1;
      const metas = metasOf(applied);
      for (const port of ports) {
        const follow = port.state.tr;
        for (const step of applied.steps) follow.step(step);
        copyMetas(follow, metas);
        markSyncOrigin(follow).setMeta(FROM_HOST_META, true).setMeta('addToHistory', false);
        if (last && port === origin) {
          // The originating view lands where the host's selection is.
          try {
            follow.setSelection(Selection.fromJSON(follow.doc, state.selection.toJSON()));
          } catch {
            /* keep the mapped selection */
          }
          if (scroll) follow.scrollIntoView();
        }
        // A meta-only host transaction with nothing a view mirrors
        // would be an empty dispatch: skip it.
        if (follow.steps.length === 0 && Object.keys(metas).length === 0 && !(last && port === origin)) continue;
        port.receive(follow);
      }
    });
  }
}
