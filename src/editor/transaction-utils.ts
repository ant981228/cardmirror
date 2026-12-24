/**
 * Small helpers shared across plugins that need to scope their work
 * to the regions of the doc that actually moved in the current
 * dispatch. Walking the full doc on every transaction is the
 * dominant per-keystroke cost in large workspaces; restricting to
 * `tr.steps`' mapped ranges keeps editing O(1) regardless of doc
 * size for the common typing case.
 */

import type { Transaction } from 'prosemirror-state';
import { AddMarkStep, RemoveMarkStep } from 'prosemirror-transform';
import { hasMirrors } from './decoration-range.js';

/**
 * Union of every step's affected range in the new doc, across the
 * given transactions. Returns `null` when none of the transactions
 * changed the doc.
 *
 * For structural steps (ReplaceStep, etc.), the range comes from
 * `Step.getMap().forEach` (which yields `(oldFrom, oldTo, newFrom,
 * newTo)`; we collect the new-side bounds because the walk happens
 * against the post-state doc).
 *
 * For mark steps (AddMarkStep / RemoveMarkStep), `getMap` returns
 * `StepMap.empty` — the step doesn't shift any positions — so
 * `forEach` yields nothing. Callers like `cite-classifier-plugin`
 * and `named-style-normalizer-plugin` care about mark changes
 * (a cite_mark add should promote the containing paragraph to
 * `cite_paragraph`), so we extract the mark step's
 * `from`/`to` directly and contribute those to the union too.
 */
export function changedRange(
  transactions: readonly Transaction[],
): { from: number; to: number } | null {
  let from = Infinity;
  let to = -Infinity;
  const expand = (lo: number, hi: number): void => {
    if (lo < from) from = lo;
    if (hi > to) to = hi;
  };
  for (const tr of transactions) {
    if (!tr.docChanged) continue;
    if (hasMirrors(tr.mapping)) {
      expandBySlices(tr, expand);
      continue;
    }
    // Each step's ends are in the document as that step left it; the
    // steps after it shift them into the final one. Mapping keeps
    // order, so one running pair carried through each later map lands
    // where a mapping slice per step would, at the cost of the
    // transaction's length and not its square.
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < tr.steps.length; i++) {
      const step = tr.steps[i]!;
      const stepMap = step.getMap();
      if (lo !== Infinity) lo = stepMap.map(lo, -1);
      if (hi !== -Infinity) hi = stepMap.map(hi, 1);
      stepMap.forEach((_oldFrom, _oldTo, newFrom, newTo) => {
        if (newFrom < lo) lo = newFrom;
        if (newTo > hi) hi = newTo;
      });
      // Mark-only steps have an empty stepMap, so the loop above
      // contributes nothing; surface their explicit from/to (see the
      // JSDoc above for why mark changes must count).
      if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
        if (step.from < lo) lo = step.from;
        if (step.to > hi) hi = step.to;
      }
    }
    if (lo !== Infinity) expand(lo, hi);
  }
  if (from === Infinity) return null;
  return { from, to };
}

/** One transaction's contribution to `changedRange` by a mapping slice
 *  per step, for a mapping with mirrored maps. */
function expandBySlices(tr: Transaction, expand: (lo: number, hi: number) => void): void {
  for (let i = 0; i < tr.steps.length; i++) {
    const step = tr.steps[i]!;
    const subMapping = tr.mapping.slice(i + 1);
    step.getMap().forEach((_oldFrom, _oldTo, newFrom, newTo) => {
      expand(subMapping.map(newFrom, -1), subMapping.map(newTo, 1));
    });
    if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
      expand(subMapping.map(step.from, -1), subMapping.map(step.to, 1));
    }
  }
}
