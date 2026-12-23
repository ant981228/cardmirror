/**
 * Hat mode: the per-view state of keyboard-only cutting on one card.
 *
 * The mode works inside one card (or one analytic). A window of its
 * words carries one-letter hats; typing a hat picks a word, a second
 * hat ends the span, and a format key applies. This plugin holds what
 * has to survive edits: the card's range, where the window starts,
 * the two words of a pending span, the span last formatted (for a
 * second format, and for finding the way back to it), and the letters
 * marked inside one word. Every position is mapped through
 * every transaction.
 *
 * It also holds the way back from a format. Undo puts the document and
 * the selection back, but a selection is not a picked span: without
 * the mode's own state the words would look picked and answer to no
 * key. So each format remembers the state it was applied from, and an
 * undo that lands on the document as it was then restores that state
 * whole.
 *
 * The hats themselves are not state. They are a pure function of the
 * card's text, the window's start and the hat alphabet
 * (`hat-mode-core.ts`), drawn on the overlay layer by `hat-mode-ui.ts`,
 * so they never enter the document, the export or the collaboration
 * stream. The only decoration is a class on the card, which opens its
 * line spacing to make room for them.
 */
import type { Node as PMNode } from 'prosemirror-model';
import { Plugin, PluginKey, type EditorState, type Transaction } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import { NO_LETTERS, type LetterState, type Word } from './hat-mode-core.js';

export type HatPhase = 'window' | 'span' | 'committed' | 'letters';

export interface HatModeState {
  active: boolean;
  /** The card or analytic node: the position before it and after it. */
  card: { from: number; to: number } | null;
  /** Start of the first labelled word. */
  windowStart: number;
  phase: HatPhase;
  /** The word the first hat picked, and the word the latest hat
   *  picked. Equal for a one-word span. */
  first: Word | null;
  far: Word | null;
  /** The span last formatted, while a format key may apply again. */
  lastSpan: { from: number; to: number } | null;
  /** Marks inside `first`, in the letters phase. */
  letters: LetterState;
  /** The marking is finished (Enter): the next key is a format, not a
   *  letter of the word. */
  lettersDone: boolean;
  /** The words last formatted since the mode was turned on, in this
   *  card or another, so the labels can be brought back to them. */
  lastFormat: { from: number; to: number } | null;
  /** The state the latest format was applied from, and the document
   *  as it was then. `to` carries the entry before it, so a run of
   *  undos walks back through a run of formats. */
  undo: HatUndoPoint | null;
}

export interface HatUndoPoint {
  to: HatModeState;
  before: PMNode;
}

export type HatMeta =
  | { type: 'enter'; card: { from: number; to: number }; windowStart: number }
  | { type: 'exit' }
  | { type: 'window'; windowStart: number; undo?: HatUndoPoint }
  | { type: 'pick'; first: Word; far: Word }
  | { type: 'drop' }
  | { type: 'commit'; span: { from: number; to: number }; windowStart: number; undo?: HatUndoPoint }
  | { type: 'letters'; letters: LetterState | null; done?: boolean };

export const hatModeKey = new PluginKey<HatModeState>('hatMode');

const OFF: HatModeState = {
  active: false,
  card: null,
  windowStart: 0,
  phase: 'window',
  first: null,
  far: null,
  lastSpan: null,
  letters: NO_LETTERS,
  lettersDone: false,
  lastFormat: null,
  undo: null,
};

export function hatStateOf(state: EditorState): HatModeState {
  return hatModeKey.getState(state) ?? OFF;
}

export function withHatMeta(tr: Transaction, meta: HatMeta): Transaction {
  return tr.setMeta(hatModeKey, meta);
}

function mapWord(tr: Transaction, w: Word | null): Word | null {
  if (!w) return null;
  const from = tr.mapping.map(w.from, 1);
  const to = tr.mapping.map(w.to, -1);
  return to > from ? { from, to } : null;
}

/** The next state. Exported for tests. */
export function applyHatState(tr: Transaction, prev: HatModeState): HatModeState {
  const meta = tr.getMeta(hatModeKey) as HatMeta | undefined;
  if (meta) {
    switch (meta.type) {
      case 'enter':
        // Moving to another card keeps the memory of the last format.
        return { ...OFF, active: true, card: meta.card, windowStart: meta.windowStart, lastFormat: prev.active ? mapWord(tr, prev.lastFormat) : null };
      case 'exit':
        return OFF;
      case 'window':
        return prev.active ? { ...prev, windowStart: meta.windowStart, undo: meta.undo ? capped(meta.undo) : prev.undo } : prev;
      case 'pick':
        return prev.active
          ? { ...prev, phase: 'span', first: meta.first, far: meta.far, lastSpan: null, letters: NO_LETTERS, lettersDone: false }
          : prev;
      case 'drop':
        return prev.active
          ? { ...prev, phase: 'window', first: null, far: null, lastSpan: null, letters: NO_LETTERS, lettersDone: false }
          : prev;
      case 'commit':
        return prev.active
          ? {
              ...prev,
              phase: 'committed',
              first: null,
              far: null,
              letters: NO_LETTERS,
              lettersDone: false,
              undo: meta.undo ? capped(meta.undo) : prev.undo,
              lastSpan: { from: tr.mapping.map(meta.span.from, 1), to: tr.mapping.map(meta.span.to, -1) },
              lastFormat: { from: tr.mapping.map(meta.span.from, 1), to: tr.mapping.map(meta.span.to, -1) },
              windowStart: tr.mapping.map(meta.windowStart, 1),
            }
          : prev;
      case 'letters':
        if (!prev.active || !prev.first) return prev;
        return meta.letters === null
          ? { ...prev, phase: 'span', letters: NO_LETTERS, lettersDone: false }
          : { ...prev, phase: 'letters', letters: meta.letters, lettersDone: !!meta.done };
    }
  }
  if (!prev.active || !prev.card) return prev;
  // An undo that brings the document back to where a format was
  // applied from: the mode goes back there too. The positions in the
  // remembered state are good because the document is the same one.
  // One undo can take back more than one format (the history joins
  // edits made in quick succession), so every remembered point is tried.
  if (prev.undo && tr.docChanged && isHistoryUndo(tr)) {
    for (let u: HatUndoPoint | null = prev.undo; u; u = u.to.undo) {
      if (tr.doc.eq(u.before)) return u.to;
    }
  }
  let next = prev;
  if (tr.docChanged) {
    const from = tr.mapping.map(prev.card.from, 1);
    const to = tr.mapping.map(prev.card.to, -1);
    // The card itself went: nothing left to work on.
    if (to <= from) return OFF;
    const first = mapWord(tr, prev.first);
    const far = mapWord(tr, prev.far);
    const lost = (prev.first && !first) || (prev.far && !far);
    const lastSpan = prev.lastSpan ? mapWord(tr, prev.lastSpan) : null;
    next = {
      ...prev,
      lastFormat: mapWord(tr, prev.lastFormat),
      card: { from, to },
      windowStart: tr.mapping.map(prev.windowStart, 1),
      first: lost ? null : first,
      far: lost ? null : far,
      phase: lost ? 'window' : prev.phase === 'committed' && !lastSpan ? 'window' : prev.phase,
      lastSpan,
      // Letter indices are offsets into the word; an edit inside it
      // would make them point at other letters.
      letters: lost || wordEdited(tr, prev.first) ? NO_LETTERS : prev.letters,
    };
    if (next.phase === 'letters' && next.letters === NO_LETTERS && prev.letters !== NO_LETTERS) {
      next = { ...next, phase: 'span', lettersDone: false };
    }
  }
  // A selection the mode did not set ends a pending span: a click, an
  // arrow key, another command.
  if (tr.selectionSet && (next.phase === 'span' || next.phase === 'letters')) {
    return { ...next, phase: 'window', first: null, far: null, letters: NO_LETTERS, lettersDone: false };
  }
  if (tr.selectionSet && next.phase === 'committed') return { ...next, phase: 'window', lastSpan: null };
  return next;
}

/** How many formats back the mode can be restored. Each point holds
 *  the document of its time, so the chain is not left to grow for a
 *  whole session. */
const UNDO_DEPTH = 20;

function capped(u: HatUndoPoint): HatUndoPoint {
  let depth = 0;
  for (let p: HatUndoPoint | null = u; p; p = p.to.undo) depth++;
  return depth > UNDO_DEPTH ? { to: { ...u.to, undo: null }, before: u.before } : u;
}

/** prosemirror-history stamps its undo and redo transactions with its
 *  plugin key. */
function isHistoryUndo(tr: Transaction): boolean {
  const h = tr.getMeta('history$') as { redo?: boolean } | undefined;
  return !!h && !h.redo;
}

function wordEdited(tr: Transaction, w: Word | null): boolean {
  if (!w) return false;
  let touched = false;
  tr.mapping.maps.forEach((map) => {
    map.forEach((from, to) => {
      if (from < w.to && to > w.from) touched = true;
    });
  });
  return touched;
}

export interface HatViewHooks {
  update(view: EditorView, prev: EditorState): void;
  detach(view: EditorView): void;
}

let hooks: HatViewHooks | null = null;

export function setHatViewHooks(h: HatViewHooks): void {
  hooks = h;
}

export function hatModePlugin(): Plugin<HatModeState> {
  return new Plugin<HatModeState>({
    key: hatModeKey,
    state: {
      init: () => OFF,
      apply: applyHatState,
    },
    props: {
      decorations(state) {
        const st = hatModeKey.getState(state);
        if (!st || !st.active || !st.card) return null;
        const { from, to } = st.card;
        if (from < 0 || to > state.doc.content.size || to <= from) return null;
        return DecorationSet.create(state.doc, [Decoration.node(from, to, { class: 'pmd-hatmode-card' })]);
      },
    },
    view(view) {
      return {
        update(v, prev) {
          hooks?.update(v, prev);
        },
        destroy() {
          hooks?.detach(view);
        },
      };
    },
  });
}
