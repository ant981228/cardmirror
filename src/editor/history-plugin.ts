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
import { Plugin, type Transaction } from 'prosemirror-state';
import type { StepMap } from 'prosemirror-transform';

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
