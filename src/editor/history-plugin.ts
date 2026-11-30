/**
 * The editor's undo history: prosemirror-history, with one correction.
 *
 * THE PROBLEM. Our normalizer plugins append their own transactions to
 * whatever the user does — including to an UNDO. When the user undoes
 * an edit to a live view's source, the view's content is re-derived in
 * an appended transaction; undoing a paste can make a structural
 * normalizer step in. prosemirror-history files a transaction appended
 * to an undo into the REDO branch (so a redo first reverses it), which
 * is right — but it does not tell the UNDO branch that the document
 * moved. Every older undo step still points at where things were
 * before the appended change. The next undo then acts on shifted
 * positions: it removed the wrong character further down the document
 * (found 2026-11-28: type below a live view, edit the view's source,
 * undo twice), or threw "Position N out of range" and left Undo dead.
 * The mirror case exists for redo.
 *
 * THE CORRECTION. After prosemirror-history has processed a
 * doc-changing transaction that was appended to an undo (or redo), add
 * that transaction's position maps to the other branch — exactly what
 * the library already does for any other change it does not record.
 *
 * This reaches into the history state's shape (`done` / `undone`
 * branches with `addMaps`, and its constructor's argument order). That
 * shape is not public API: tests/editor/history-plugin.test.ts fails
 * loudly if an upgrade changes it, and the correction steps aside
 * (plain library behavior) rather than guess.
 */

import { history } from 'prosemirror-history';
import {
  AllSelection,
  EditorState,
  NodeSelection,
  Plugin,
  Selection,
  TextSelection,
  type Transaction,
} from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { Step, StepMap, type Mappable } from 'prosemirror-transform';

interface BranchLike {
  addMaps(maps: readonly StepMap[]): BranchLike;
}
interface HistoryStateLike {
  done: BranchLike;
  undone: BranchLike;
  prevRanges: unknown;
  prevTime: unknown;
  prevComposition: unknown;
}
type HistoryStateCtor = new (
  done: BranchLike,
  undone: BranchLike,
  prevRanges: unknown,
  prevTime: unknown,
  prevComposition: unknown,
) => HistoryStateLike;

function looksLikeHistoryState(v: unknown): v is HistoryStateLike {
  const s = v as Partial<HistoryStateLike> | null;
  return (
    !!s &&
    typeof s.done?.addMaps === 'function' &&
    typeof s.undone?.addMaps === 'function' &&
    'prevRanges' in s &&
    'prevTime' in s &&
    'prevComposition' in s
  );
}

export function editorHistory(config?: Parameters<typeof history>[0]): Plugin {
  const base = history(config);
  const key = base.spec.key!;
  const baseState = base.spec.state!;
  return new Plugin({
    ...base.spec,
    state: {
      init: baseState.init,
      apply(tr: Transaction, value, oldState, newState) {
        const next: unknown = baseState.apply.call(this, tr, value, oldState, newState);
        if (!tr.docChanged || tr.getMeta(key)) return next;
        const root = tr.getMeta('appendedTransaction') as Transaction | undefined;
        const undoOrRedo = root?.getMeta(key) as { redo?: boolean } | undefined;
        if (!undoOrRedo || !looksLikeHistoryState(next)) return next;
        // Appended to a redo: the library filed it under `done`; the
        // redo branch must learn the document moved. Appended to an
        // undo: the reverse.
        const stale = undoOrRedo.redo ? next.undone : next.done;
        const mapped = stale.addMaps(tr.mapping.maps);
        if (mapped === stale) return next; // nothing recorded there
        const Ctor = (next as object).constructor as HistoryStateCtor;
        return undoOrRedo.redo
          ? new Ctor(next.done, mapped, next.prevRanges, next.prevTime, next.prevComposition)
          : new Ctor(mapped, next.undone, next.prevRanges, next.prevTime, next.prevComposition);
      },
    },
  });
}

// ── Moving a history between processes ────────────────────────────────
//
// A document that gains a second WINDOW moves to a background process
// (remote-doc.ts). Its undo history must come along: "I opened a second
// window and can no longer undo what I just did" is not acceptable.
// prosemirror-history has no export/import, so this packs its state as
// JSON and rebuilds it on the other side.
//
// What a history is (prosemirror-history's own comment explains why):
// two branches (undo, redo), each a sequence of ITEMS. An item always
// has a position map; it may have a step (the inverse of a change) and,
// when it starts an undo event, the selection to restore. Maps and
// steps have JSON forms. Selections are stored as bookmarks, which do
// not — they are rebuilt here as `PortableBookmark`, which behaves the
// same way (history only ever maps a bookmark and resolves it).
//
// Like `editorHistory`, this depends on the library's internal shape.
// `restoreHistory` checks that shape and returns null rather than guess;
// the caller then starts the document with an empty history.

interface BookmarkJSON {
  kind: 'text' | 'node' | 'all';
  anchor: number;
  head: number;
}
interface ItemJSON {
  map: { ranges: number[]; inverted: boolean };
  step?: unknown;
  selection?: BookmarkJSON;
  mirrorOffset?: number;
}
interface BranchJSON {
  eventCount: number;
  items: ItemJSON[];
}
/** An undo history as JSON. */
export interface HistoryJSON {
  v: 1;
  done: BranchJSON;
  undone: BranchJSON;
  prevRanges: number[] | null;
  prevTime: number;
  prevComposition: number;
}

/** A selection to come back to, as history stores it: positions only,
 *  resolved against a document when the event is undone. */
class PortableBookmark {
  constructor(
    readonly kind: BookmarkJSON['kind'],
    readonly anchor: number,
    readonly head: number,
  ) {}
  map(mapping: Mappable): PortableBookmark {
    return new PortableBookmark(this.kind, mapping.map(this.anchor), mapping.map(this.head));
  }
  resolve(doc: PMNode): Selection {
    if (this.kind === 'all') return new AllSelection(doc);
    const clamp = (pos: number): number => Math.max(0, Math.min(pos, doc.content.size));
    if (this.kind === 'node') {
      const $pos = doc.resolve(clamp(this.anchor));
      const node = $pos.nodeAfter;
      return node && NodeSelection.isSelectable(node) ? new NodeSelection($pos) : Selection.near($pos);
    }
    return TextSelection.between(doc.resolve(clamp(this.anchor)), doc.resolve(clamp(this.head)));
  }
}

function bookmarkToJSON(bookmark: unknown): BookmarkJSON {
  const b = bookmark as { anchor?: unknown; head?: unknown; kind?: unknown };
  if (b instanceof PortableBookmark) return { kind: b.kind, anchor: b.anchor, head: b.head };
  if (typeof b.anchor === 'number' && typeof b.head === 'number') return { kind: 'text', anchor: b.anchor, head: b.head };
  if (typeof b.anchor === 'number') return { kind: 'node', anchor: b.anchor, head: b.anchor };
  return { kind: 'all', anchor: 0, head: 0 };
}

interface RopeLike<T> {
  length: number;
  forEach(f: (item: T, index: number) => void): void;
  append(items: T[]): RopeLike<T>;
}
interface ItemLike {
  map: StepMap;
  step?: Step;
  selection?: unknown;
  mirrorOffset?: number;
}
interface BranchInternals {
  items: RopeLike<ItemLike>;
  eventCount: number;
}
interface HistoryInternals {
  done: BranchInternals;
  undone: BranchInternals;
  prevRanges: number[] | null;
  prevTime: number;
  prevComposition: number;
}

function historyPluginOf(state: EditorState): Plugin | null {
  return state.plugins.find((p) => (p.spec.key as unknown as { key?: string } | undefined)?.key === 'history$') ?? null;
}

function internalsOf(state: EditorState): HistoryInternals | null {
  const hist = historyPluginOf(state)?.getState(state) as HistoryInternals | undefined;
  if (!hist || !looksLikeHistoryState(hist)) return null;
  const ok = (b: BranchInternals): boolean =>
    !!b && typeof b.eventCount === 'number' && !!b.items && typeof b.items.forEach === 'function' && typeof b.items.append === 'function';
  return ok(hist.done) && ok(hist.undone) ? hist : null;
}

/** The undo history of `state` as JSON, or null when the state has none
 *  (or the library's shape is not the one this code knows). */
export function serializeHistory(state: EditorState): HistoryJSON | null {
  const hist = internalsOf(state);
  if (!hist) return null;
  const branch = (b: BranchInternals): BranchJSON => {
    const items: ItemJSON[] = [];
    b.items.forEach((item) => {
      const map = item.map as unknown as { ranges: number[]; inverted: boolean };
      items.push({
        map: { ranges: Array.from(map.ranges), inverted: map.inverted },
        ...(item.step ? { step: item.step.toJSON() } : {}),
        ...(item.selection ? { selection: bookmarkToJSON(item.selection) } : {}),
        ...(item.mirrorOffset != null ? { mirrorOffset: item.mirrorOffset } : {}),
      });
    });
    return { eventCount: b.eventCount, items };
  };
  return {
    v: 1,
    done: branch(hist.done),
    undone: branch(hist.undone),
    prevRanges: hist.prevRanges ? Array.from(hist.prevRanges) : null,
    prevTime: hist.prevTime,
    prevComposition: hist.prevComposition,
  };
}

/** The library's item class, taken from an item it made itself (the
 *  class is not exported, and items need its `merge` method). */
let itemCtor: (new (map: StepMap, step?: Step, selection?: unknown, mirrorOffset?: number) => ItemLike) | null = null;
function findItemCtor(state: EditorState): typeof itemCtor {
  if (itemCtor) return itemCtor;
  // Make the library record one change in a scratch state: insert any
  // block the schema allows at the top of an empty document.
  let scratch = EditorState.create({ schema: state.schema, plugins: [history()] });
  for (const type of Object.values(state.schema.nodes)) {
    if (!type.isBlock || type === state.schema.topNodeType) continue;
    try {
      const node = type.createAndFill();
      if (!node) continue;
      const tr = scratch.tr.insert(0, node);
      tr.doc.check();
      scratch = scratch.apply(tr);
      break;
    } catch {
      /* not allowed at the top level: try the next type */
    }
  }
  const hist = internalsOf(scratch);
  let found: ItemLike | null = null;
  hist?.done.items.forEach((item) => {
    found ??= item;
  });
  if (!found) return null;
  itemCtor = (found as object).constructor as unknown as typeof itemCtor;
  return itemCtor;
}

/** `state` with the packed history installed in place of its own, or
 *  null when that cannot be done faithfully (no history plugin, an
 *  unknown format, or a library shape this code does not know). The
 *  document in `state` must be the one the history was packed against. */
export function restoreHistory(state: EditorState, json: HistoryJSON): EditorState | null {
  if (json?.v !== 1) return null;
  const current = internalsOf(state);
  const plugin = historyPluginOf(state);
  const Item = findItemCtor(state);
  if (!current || !plugin || !Item) return null;
  // A fresh state's branches are the library's empty branch: their item
  // sequence is the empty rope, which can only grow by `append`.
  const fresh = internalsOf(EditorState.create({ schema: state.schema, plugins: [history()] }));
  if (!fresh || fresh.done.items.length !== 0) return null;
  const Branch = (fresh.done as object).constructor as new (items: RopeLike<ItemLike>, eventCount: number) => BranchInternals;
  const HistoryState = (current as object).constructor as new (
    done: BranchInternals,
    undone: BranchInternals,
    prevRanges: number[] | null,
    prevTime: number,
    prevComposition: number,
  ) => HistoryInternals;
  const MapCtor = StepMap as unknown as new (ranges: number[], inverted: boolean) => StepMap;
  try {
    const branch = (b: BranchJSON): BranchInternals =>
      new Branch(
        fresh.done.items.append(
          b.items.map(
            (item) =>
              new Item(
                new MapCtor(item.map.ranges, item.map.inverted),
                item.step === undefined ? undefined : Step.fromJSON(state.schema, item.step),
                item.selection ? new PortableBookmark(item.selection.kind, item.selection.anchor, item.selection.head) : undefined,
                item.mirrorOffset,
              ),
          ),
        ),
        b.eventCount,
      );
    const historyState = new HistoryState(
      branch(json.done),
      branch(json.undone),
      json.prevRanges,
      json.prevTime,
      json.prevComposition,
    );
    // The library adopts a history state handed to it under its own key.
    const key = (plugin.spec.key as unknown as { key: string }).key;
    const next = state.apply(state.tr.setMeta(key, { historyState }).setMeta('addToHistory', false));
    return internalsOf(next) ? next : null;
  } catch {
    return null;
  }
}
