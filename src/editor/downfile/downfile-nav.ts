/**
 * Downfile's markers in the two outlines. A row whose own item differs
 * gets that difference's color down its left edge; a heading row whose
 * section holds differences gets a small count at its right, with one
 * dot per kind present, so a collapsed section still shows that there
 * is something inside it.
 *
 * The outline is drawn by NavigationPanel, which knows nothing about
 * Downfile. This marks the rows it has drawn (each carries the position
 * of its heading) and marks them again whenever the list is redrawn.
 */

import type { DownfileChangeKind, DownfileDiff, DiffItem } from './downfile-diff.js';
import type { DownfileSession } from './downfile-session.js';

const ORDER: readonly DownfileChangeKind[] = ['added', 'changed', 'moved', 'format', 'removed'];
const WORDS: Record<DownfileChangeKind, string> = {
  added: 'new in the canon',
  changed: 'changed',
  moved: 'moved',
  format: 'formatting',
  removed: 'only in your copy',
};

interface RowMark {
  /** The row's own item differs in this way. */
  own: DownfileChangeKind | null;
  /** Differences inside the row's section, by kind (headings only). */
  inside: Partial<Record<DownfileChangeKind, number>>;
}

/** The position an item's outline row carries: the heading itself, or
 *  the tag / analytic line inside a card or analytic unit. */
const rowPos = (it: DiffItem): number => (it.kind === 'card' || it.kind === 'analytic' ? it.pos + 1 : it.pos);

/** For one side, what each outline row should show. Keyed by row position. */
export function navMarks(session: DownfileSession, side: 'from' | 'to'): Map<number, RowMark> {
  const diff: DownfileDiff = session.current();
  const items = side === 'from' ? diff.from : diff.to;
  /** Per item index: the kinds of difference that sit on it. */
  const at = new Map<number, DownfileChangeKind[]>();
  const note = (index: number, kind: DownfileChangeKind): void => {
    const list = at.get(index);
    if (list) list.push(kind);
    else at.set(index, [kind]);
  };
  /** Differences with no item on this side, counted where they would
   *  land: after this item (-1 = before everything). */
  const landing = new Map<number, DownfileChangeKind[]>();
  for (const c of session.visible()) {
    const own = side === 'from' ? c.from : c.to;
    if (own.length) {
      for (const i of own) note(i, c.kind);
    } else if (side === 'to' && c.kind === 'added') {
      const list = landing.get(c.after);
      if (list) list.push(c.kind);
      else landing.set(c.after, [c.kind]);
    }
  }

  const out = new Map<number, RowMark>();
  const mark = (it: DiffItem): RowMark => {
    const key = rowPos(it);
    let m = out.get(key);
    if (!m) out.set(key, (m = { own: null, inside: {} }));
    return m;
  };
  /** Open headings above the current item, innermost last. */
  const stack: DiffItem[] = [];
  const count = (kinds: readonly DownfileChangeKind[]): void => {
    for (const h of stack) {
      const m = mark(h);
      for (const k of kinds) m.inside[k] = (m.inside[k] ?? 0) + 1;
    }
  };
  if (landing.has(-1) && items[0]) {
    // New material before anything of yours: show it on the first row.
    const m = mark(items[0]);
    for (const k of landing.get(-1)!) m.inside[k] = (m.inside[k] ?? 0) + 1;
  }
  items.forEach((it, i) => {
    if (it.level <= 3) {
      while (stack.length && stack[stack.length - 1]!.level >= it.level) stack.pop();
    }
    const kinds = at.get(i);
    if (kinds) {
      // The worst-first order above decides the row's own color.
      mark(it).own = ORDER.find((k) => kinds.includes(k)) ?? null;
      count(kinds);
    }
    if (it.level <= 3) stack.push(it);
    const lands = landing.get(i);
    if (lands) count(lands);
  });
  return out;
}

export interface NavMarker {
  refresh(): void;
  destroy(): void;
}

/** Keep the rows of `list` (a NavigationPanel's `.pmd-nav-list`) marked. */
export function markNavList(list: HTMLElement, session: DownfileSession, side: 'from' | 'to'): NavMarker {
  let marks = new Map<number, RowMark>();
  const apply = (): void => {
    observer.disconnect();
    for (const li of list.querySelectorAll<HTMLElement>('li[data-pos]')) {
      for (const k of ORDER) li.classList.remove(`pmd-df-nav-${k}`);
      li.querySelector(':scope > .pmd-df-nav-badge')?.remove();
      const m = marks.get(Number(li.dataset['pos']));
      if (!m) continue;
      if (m.own) li.classList.add(`pmd-df-nav-${m.own}`);
      const kinds = ORDER.filter((k) => (m.inside[k] ?? 0) > 0);
      if (kinds.length === 0) continue;
      const badge = document.createElement('span');
      badge.className = 'pmd-df-nav-badge';
      let total = 0;
      for (const k of kinds) {
        total += m.inside[k]!;
        const dot = document.createElement('span');
        dot.className = `pmd-df-nav-dot pmd-df-nav-dot-${k}`;
        badge.appendChild(dot);
      }
      badge.appendChild(document.createTextNode(String(total)));
      badge.title = `In this section: ${kinds.map((k) => `${m.inside[k]} ${WORDS[k]}`).join(', ')}`;
      li.appendChild(badge);
    }
    observer.observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-pos'] });
  };
  let queued = false;
  const observer = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      apply();
    });
  });
  return {
    refresh() {
      marks = navMarks(session, side);
      apply();
    },
    destroy() {
      observer.disconnect();
    },
  };
}
