/**
 * Hat mode: cutting a card from the keyboard alone, modelled on
 * Vimium's link hints. A window of words in one card carries
 * one-letter labels, called hats. Typing a hat picks a word, a second
 * hat ends the span, and the user's ordinary format key applies.
 * Enter goes inside a single word, where typing its letters marks
 * them.
 *
 * This module is the mode's controller: it enters and leaves the mode
 * on a card, reads keys, draws the hats and runs the commit. Which
 * words a window labels and how letters mark a word are pure functions
 * in `hat-mode-core.ts`; the mapped state is in `hat-mode-plugin.ts`.
 *
 * The hats are boxes on the overlay layer (`mode-overlay.ts`), not
 * decorations in the text. Moving the window therefore changes no
 * document DOM and reflows nothing: the only layout shift is the one
 * on entering the mode, when the card's lines open up to make room.
 *
 * Esc never leaves the mode. A user who believes the mode is on when
 * it is off types hat letters into the card as text, so leaving takes
 * the one deliberate key that entered it.
 */
import { TextSelection, type Command, type EditorState, type Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import type { Node as PMNode } from 'prosemirror-model';
import { settings } from './settings.js';
import { armingMode, registerArmedMode } from './armed-modes.js';
import {
  NO_LETTERS,
  assignHats,
  hatAlphabet,
  markLetter,
  markedRuns,
  moveWindow,
  unmarkLast,
  wordIndexAt,
  type Hat,
  type Word,
} from './hat-mode-core.js';
import { hatStateOf, setHatViewHooks, withHatMeta, type HatModeState } from './hat-mode-plugin.js';
import { countWords } from './hover-select-core.js';
import { ModeKeyDisplay, type KeyCapModel } from './mode-key-display.js';
import {
  SpanPainter,
  charRectAfter,
  geometryChanged,
  inkRange,
  lineRects,
  motionReduced,
  overlayFor,
  placeBox,
  type Box,
  type OverlayLayer,
} from './mode-overlay.js';
import { DEFAULT_RIBBON_KEYS, allKeysFor, formatKeyForDisplay, primaryKeyFor, ribbonKeyStringFor } from './ribbon-commands.js';
import { setManualShadowSelection } from './similar-selection-plugin.js';
import { flatText, wordsIn, type TextBlock } from './text-units.js';

export type HatFormatCommand = 'applyUnderline' | 'applyEmphasis' | 'applyHighlight';

export interface HatModeDeps {
  buildCommand(id: HatFormatCommand): Command;
  /** The view the command was run in. */
  getView(): EditorView | null;
  notify(text: string): void;
  highlightCss?: () => string | null;
  openSettings?: () => void;
}

const FORMATS: { id: HatFormatCommand; name: string; past: string; tone: 'underline' | 'emphasis' | 'highlight' }[] = [
  { id: 'applyUnderline', name: 'Underline', past: 'Underlined', tone: 'underline' },
  { id: 'applyEmphasis', name: 'Emphasis', past: 'Emphasized', tone: 'emphasis' },
  { id: 'applyHighlight', name: 'Highlight', past: 'Highlighted', tone: 'highlight' },
];

/** Hat size on screen, whatever the text is zoomed to. */
const HAT_W = 14;
const HAT_H = 14;
/** Room kept clear of the pane's edges around the window: the key
 *  display sits over the bottom. */
const CLEAR_TOP = 40;
const CLEAR_BOTTOM = 170;

let deps: HatModeDeps | null = null;
let active: EditorView | null = null;
let display: ModeKeyDisplay | null = null;
let applied = new Set<number>();

export function configureHatMode(d: HatModeDeps): void {
  deps = d;
}

export function isHatModeActive(): boolean {
  return active !== null;
}

/** The `toggleHatMode` ribbon command. */
export function toggleHatMode(): void {
  if (active) leave();
  else enter();
}

registerArmedMode('hatMode', () => {
  if (active) leave();
});

setHatViewHooks({
  update(view, prev) {
    if (view !== active) return;
    const st = hatStateOf(view.state);
    if (!st.active) {
      // The card was deleted from under the mode.
      teardown(view);
      return;
    }
    if (st !== hatStateOf(prev) || view.state.doc !== prev.doc) render(view, st, hatStateOf(prev));
  },
  detach(view) {
    // A plugin view is also destroyed when a pane's plugins are rebuilt
    // (a setting changed, a pane took focus) while the editor lives on.
    // The mode ends only with the editor itself.
    queueMicrotask(() => {
      if (view.isDestroyed && view === active) teardown(view);
    });
  },
});

settings.subscribe(() => {
  if (!active) return;
  model = null;
  hatsCache = null;
  display?.setCapsVisible(settings.get('hoverSelectKeyDisplay'));
  render(active, hatStateOf(active.state), null);
});

// ─── The card's words ─────────────────────────────────────────────

interface WordModel {
  doc: PMNode;
  cardFrom: number;
  blocks: TextBlock[];
  words: Word[];
}
let model: WordModel | null = null;

/** The words hats can sit on: the card's body paragraphs, or the
 *  analytic's own text. Tags and cites are not cut. */
function wordModel(doc: PMNode, card: { from: number; to: number }): WordModel {
  if (model && model.doc === doc && model.cardFrom === card.from) return model;
  const blocks: TextBlock[] = [];
  const node = doc.nodeAt(card.from);
  if (node) {
    if (node.isTextblock) {
      blocks.push({ start: card.from + 1, text: flatText(node) });
    } else {
      node.forEach((child, offset) => {
        if (child.type.name === 'card_body') blocks.push({ start: card.from + 1 + offset + 1, text: flatText(child) });
      });
    }
  }
  model = { doc, cardFrom: card.from, blocks, words: wordsIn(blocks) };
  return model;
}

/** Letters the user has bound to a command as a bare key. They keep
 *  running that command, so they cannot be hats. */
function takenLetters(): Set<string> {
  const out = new Set<string>();
  const overrides = settings.get('ribbonKeyOverrides');
  const ids = new Set([...Object.keys(DEFAULT_RIBBON_KEYS), ...Object.keys(overrides)]);
  for (const id of ids) {
    for (const key of allKeysFor(id as Parameters<typeof allKeysFor>[0], overrides)) {
      if (/^[a-z]$/i.test(key)) out.add(key.toLowerCase());
    }
  }
  return out;
}

let hatsCache: { doc: PMNode; cardFrom: number; windowStart: number; hats: Hat[]; startIndex: number; alphabet: string[] } | null = null;

function currentHats(view: EditorView, st: HatModeState): { hats: Hat[]; startIndex: number; alphabet: string[] } {
  const doc = view.state.doc;
  const card = st.card;
  if (!card) return { hats: [], startIndex: 0, alphabet: [] };
  if (hatsCache && hatsCache.doc === doc && hatsCache.cardFrom === card.from && hatsCache.windowStart === st.windowStart) return hatsCache;
  const m = wordModel(doc, card);
  const alphabet = hatAlphabet(settings.get('hatModeOrder'), takenLetters());
  const startIndex = m.words.length ? wordIndexAt(m.words, st.windowStart) : 0;
  const hats = assignHats(m.blocks, m.words, startIndex, alphabet, settings.get('hatModeSentenceTrim'));
  hatsCache = { doc, cardFrom: card.from, windowStart: st.windowStart, hats, startIndex, alphabet };
  return hatsCache;
}

// ─── Entering and leaving ─────────────────────────────────────────

function cardAt(state: EditorState): { from: number; to: number } | null {
  const $from = state.selection.$from;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === 'card') return { from: $from.before(d), to: $from.after(d) };
  }
  if ($from.parent.isTextblock && $from.parent.type.name === 'analytic') {
    return { from: $from.before($from.depth), to: $from.after($from.depth) };
  }
  return null;
}

function scrollerOf(view: EditorView): HTMLElement | null {
  let cur: HTMLElement | null = view.dom.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const oy = getComputedStyle(cur).overflowY;
    if (oy === 'auto' || oy === 'scroll') return cur;
    cur = cur.parentElement;
  }
  return null;
}

/** Run a change that reflows the card (its lines opening or closing)
 *  while holding the word at `pos` at the same height on screen, so
 *  the text under the eyes does not jump. */
function holdingStill(view: EditorView, pos: number, change: () => void): void {
  const before = charRectAfter(view, pos)?.top ?? null;
  change();
  if (before === null) return;
  const after = charRectAfter(view, Math.min(pos, view.state.doc.content.size))?.top ?? null;
  const scroller = scrollerOf(view);
  if (after === null || !scroller) return;
  scroller.scrollTop += after - before;
}

function enter(): void {
  const view = deps?.getView() ?? null;
  if (!view) return;
  if (!view.editable) {
    deps?.notify('Hat mode works in a document you can edit.');
    return;
  }
  const card = cardAt(view.state);
  if (!card) {
    deps?.notify('Put the cursor in a card first.');
    return;
  }
  const m = wordModel(view.state.doc, card);
  if (m.words.length === 0) {
    deps?.notify('This card has no body text to cut.');
    return;
  }
  armingMode('hatMode');
  // Open at the cursor when it is already in the body, else at the
  // body's first word.
  const sel = view.state.selection.from;
  const inBody = m.blocks.some((b) => sel >= b.start && sel <= b.start + b.text.length);
  const start = m.words[inBody ? wordIndexAt(m.words, sel) : 0]!;
  active = view;
  applied = new Set();
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('resize', onResize, { passive: true });
  display ??= new ModeKeyDisplay('pmd-keydisplay-hat', {
    onClose: () => leave(),
    closeLabel: 'Leave hat mode',
    onSettings: () => deps?.openSettings?.(),
    settingsLabel: 'Hat mode settings',
  });
  display.setCapsVisible(settings.get('hoverSelectKeyDisplay'));
  display.dock(scrollerOf(view) ?? view.dom.parentElement);
  display.show(true);
  holdingStill(view, start.from, () => {
    view.dispatch(withHatMeta(view.state.tr, { type: 'enter', card, windowStart: start.from }));
  });
  if (!view.hasFocus()) view.focus();
  observeLayout(view);
  render(view, hatStateOf(view.state), null);
  keepWindowInView(view);
  display.announce('Hat mode on. Type a letter to pick a word.');
}

function leave(): void {
  const view = active;
  if (!view) return;
  const st = hatStateOf(view.state);
  const hold = st.first?.from ?? st.windowStart;
  teardown(view);
  if (st.active) {
    holdingStill(view, hold, () => {
      view.dispatch(withHatMeta(view.state.tr, { type: 'exit' }));
    });
  }
  display?.announce('Hat mode off');
}

function teardown(view: EditorView): void {
  if (active !== view) return;
  active = null;
  window.removeEventListener('keydown', onKeyDown, true);
  window.removeEventListener('resize', onResize);
  layoutObserver?.disconnect();
  layoutObserver = null;
  clearDrawing();
  view.dom.classList.remove('pmd-mode-span-on');
  display?.show(false);
  model = null;
  hatsCache = null;
}

let layoutObserver: ResizeObserver | null = null;

/** Hats are placed from measured word boxes, so anything that reflows
 *  the text (a resize, a zoom, a font arriving) has to place them
 *  again. */
function observeLayout(view: EditorView): void {
  layoutObserver?.disconnect();
  if (typeof ResizeObserver === 'undefined') return;
  let first = true;
  layoutObserver = new ResizeObserver(() => {
    if (first) {
      first = false;
      return;
    }
    if (active === view) render(view, hatStateOf(view.state), null);
  });
  layoutObserver.observe(view.dom);
}

function onResize(): void {
  if (active) render(active, hatStateOf(active.state), null);
}

// ─── Drawing ──────────────────────────────────────────────────────

interface HatBox {
  el: HTMLDivElement;
  shownFor: number;
}
const hatEls = new Map<string, HatBox>();
const extraEls: HTMLDivElement[] = [];
let rail: HTMLDivElement | null = null;
let drawLayer: OverlayLayer | null = null;
const spanPainter = new SpanPainter();
let drawnWindow = -1;

function clearDrawing(): void {
  for (const h of hatEls.values()) h.el.remove();
  hatEls.clear();
  for (const el of extraEls) el.remove();
  extraEls.length = 0;
  rail?.remove();
  rail = null;
  spanPainter.clear();
  drawLayer = null;
  drawnWindow = -1;
}

function render(view: EditorView, st: HatModeState, was: HatModeState | null): void {
  const layer = overlayFor(view);
  if (drawLayer !== layer) {
    clearDrawing();
    drawLayer = layer;
  }
  // The card's lines may have just opened or closed, or an edit
  // reflowed them: the layer's remembered position is not to be
  // trusted across a render.
  geometryChanged();
  const f = layer.frame();
  const { hats } = currentHats(view, st);
  const inLetters = st.phase === 'letters' && !!st.first;

  for (const el of extraEls) el.remove();
  extraEls.length = 0;

  // Hats: one reused element per letter.
  const windowMoved = drawnWindow !== st.windowStart;
  drawnWindow = st.windowStart;
  const seen = new Set<string>();
  const hw = HAT_W / f.scale;
  const hh = HAT_H / f.scale;
  let top = Infinity;
  let bottom = -Infinity;
  let left = Infinity;
  // The right edge of the hat before, and the line it was on: a short
  // word ("a", "is") is narrower than a hat, and two hats must not
  // cover each other.
  let prevRight = -Infinity;
  let prevTop = NaN;
  if (!inLetters) {
    hats.forEach((hat, i) => {
      const r = charRectAfter(view, hat.from);
      if (!r) return;
      seen.add(hat.letter);
      top = Math.min(top, r.top);
      bottom = Math.max(bottom, r.bottom);
      left = Math.min(left, r.left);
      let h = hatEls.get(hat.letter);
      if (!h) {
        const el = layer.make('pmd-hatlabel');
        el.textContent = hat.letter.toUpperCase();
        h = { el, shownFor: -1 };
        hatEls.set(hat.letter, h);
      }
      const box: Box = {
        left: (r.left - f.left) / f.scale - 1 / f.scale,
        top: (r.top - f.top) / f.scale - hh + 2 / f.scale,
        width: hw,
        height: hh,
      };
      if (Math.abs(box.top - prevTop) < hh / 2 && box.left < prevRight + 1 / f.scale) box.left = prevRight + 1 / f.scale;
      prevRight = box.left + hw;
      prevTop = box.top;
      h.el.style.fontSize = `${10.5 / f.scale}px`;
      placeBox(h.el, box);
      h.el.classList.toggle('is-first', !!st.first && st.first.from === hat.from);
      h.el.classList.toggle('is-far', !!st.far && st.far.from === hat.from && (!st.first || st.first.from !== hat.from));
      if (h.shownFor !== st.windowStart) {
        h.shownFor = st.windowStart;
        if (windowMoved && !motionReduced()) {
          // A short wave in reading order: the eye is led along the
          // new window instead of meeting 26 labels at once.
          h.el.animate(
            [
              { opacity: 0, transform: `translate3d(${box.left}px, ${box.top + 4 / f.scale}px, 0) scale(0.7)` },
              { opacity: 1, transform: `translate3d(${box.left}px, ${box.top}px, 0) scale(1)` },
            ],
            { duration: 130, delay: Math.min(i * 5, 110), easing: 'cubic-bezier(0.2, 0.9, 0.25, 1)', fill: 'backwards' },
          );
        }
      }
    });
  }
  for (const [letter, h] of hatEls) {
    if (seen.has(letter)) continue;
    h.el.remove();
    hatEls.delete(letter);
  }

  // The rail: a thin bar in the margin beside the lines the window
  // covers. Text outside the window is left alone.
  if (!inLetters && Number.isFinite(top)) {
    rail ??= layer.make('pmd-hatmode-rail');
    const box: Box = {
      left: (left - f.left) / f.scale - 12 / f.scale,
      top: (top - f.top) / f.scale,
      width: 3 / f.scale,
      height: (bottom - top) / f.scale,
    };
    placeBox(rail, box, windowMoved && was ? 140 : 0);
  } else {
    rail?.remove();
    rail = null;
  }

  // The span, or the word being marked.
  const spanOn = st.phase === 'span' || inLetters;
  view.dom.classList.toggle('pmd-mode-span-on', spanOn);
  if (st.phase === 'span' && st.first && st.far) {
    const from = Math.min(st.first.from, st.far.from);
    const to = Math.max(st.first.to, st.far.to);
    spanPainter.draw(view, from, to, st.far.from >= st.first.from, !!was && was.phase === 'span');
  } else {
    spanPainter.clear();
  }
  if (inLetters && st.first) {
    const word = st.first;
    for (const r of lineRects(view, word.from, word.to)) {
      const el = layer.make('pmd-hatmode-wordbox');
      placeBox(el, {
        left: (r.left - 3 - f.left) / f.scale,
        top: (r.top - 2 - f.top) / f.scale,
        width: (r.width + 6) / f.scale,
        height: (r.height + 4) / f.scale,
      });
      extraEls.push(el);
    }
    for (const run of markedRuns(st.letters)) {
      for (const r of lineRects(view, word.from + run.from, word.from + run.to)) {
        const el = layer.make('pmd-hatmode-mark');
        placeBox(el, {
          left: (r.left - f.left) / f.scale,
          top: (r.top - f.top) / f.scale,
          width: r.width / f.scale,
          height: r.height / f.scale,
        });
        extraEls.push(el);
      }
    }
    const tie = st.letters.tie;
    if (tie) {
      tie.candidates.slice(0, 9).forEach((idx, n) => {
        const r = charRectAfter(view, word.from + idx);
        if (!r) return;
        const el = layer.make('pmd-hatlabel is-digit');
        el.textContent = String(n + 1);
        el.style.fontSize = `${10.5 / f.scale}px`;
        placeBox(el, {
          left: (r.left + r.width / 2 - f.left) / f.scale - hw / 2,
          top: (r.top - f.top) / f.scale - hh + 1 / f.scale,
          width: hw,
          height: hh,
        });
        extraEls.push(el);
      });
    }
  }
  syncDisplay(view, st);
}

function keepWindowInView(view: EditorView): void {
  const st = hatStateOf(view.state);
  const { hats } = currentHats(view, st);
  const first = hats[0];
  const last = hats[hats.length - 1];
  const scroller = scrollerOf(view);
  if (!first || !last || !scroller) return;
  const a = charRectAfter(view, first.from);
  const z = charRectAfter(view, last.from);
  if (!a || !z) return;
  const r = scroller.getBoundingClientRect();
  let dy = 0;
  if (a.top < r.top + CLEAR_TOP) dy = a.top - (r.top + CLEAR_TOP);
  else if (z.bottom > r.bottom - CLEAR_BOTTOM) dy = Math.min(z.bottom - (r.bottom - CLEAR_BOTTOM), a.top - (r.top + CLEAR_TOP));
  if (Math.abs(dy) < 1) return;
  scroller.scrollBy({ top: dy, behavior: motionReduced() ? 'auto' : 'smooth' });
}

// ─── Keys ─────────────────────────────────────────────────────────

function keysBelongElsewhere(view: EditorView): boolean {
  const a = document.activeElement;
  if (!a || a === document.body || a === document.documentElement) return false;
  return !view.dom.contains(a);
}

function consume(e: Event): void {
  e.preventDefault();
  e.stopPropagation();
}

const sameKey = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** Which format, if any, the user has bound to this key. Hat mode has
 *  no format keys of its own: it uses the ribbon's. */
function formatFor(chord: string): number {
  const overrides = settings.get('ribbonKeyOverrides');
  return FORMATS.findIndex((f) => allKeysFor(f.id, overrides).some((k) => sameKey(k, chord)));
}

function letterOf(e: KeyboardEvent): string {
  if (/^[a-z0-9]$/i.test(e.key)) return e.key.toLowerCase();
  // A layout that does not produce Latin letters: the key's position.
  if (/^Key[A-Z]$/.test(e.code) && e.key.length === 1) return e.code.slice(3).toLowerCase();
  return '';
}

function onKeyDown(e: KeyboardEvent): void {
  const view = active;
  if (!view || e.isComposing || keysBelongElsewhere(view)) return;
  const st = hatStateOf(view.state);
  if (!st.active) return;
  const format = formatFor(ribbonKeyStringFor(e));
  if (format >= 0) {
    // With nothing picked, the key formats whatever selection there
    // is, through the ribbon as always.
    if (st.phase === 'window' || (st.phase === 'committed' && !st.lastSpan)) return;
    consume(e);
    if (!e.repeat) onFormat(view, st, format);
    return;
  }
  // Undo, save, copy and every other chord keep working.
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  switch (e.key) {
    case 'Escape':
      consume(e);
      onEscape(view, st);
      return;
    case 'Backspace':
    case 'Delete':
      consume(e);
      onBackspace(view, st);
      return;
    case 'Enter':
      consume(e);
      if (!e.repeat) onEnter(view, st);
      return;
    case ' ':
      consume(e);
      move(view, st, e.shiftKey ? 'prev' : 'next');
      return;
    case 'ArrowDown':
      consume(e);
      move(view, st, 'nextParagraph');
      return;
    case 'ArrowUp':
      consume(e);
      move(view, st, 'prevParagraph');
      return;
    case 'Home':
      consume(e);
      move(view, st, 'home');
      return;
  }
  if (e.key.length !== 1) return;
  // Every remaining printing key is swallowed: letters are hats here,
  // never text.
  consume(e);
  if (e.repeat) return;
  const c = letterOf(e);
  if (c) onChar(view, st, c, e.shiftKey);
  else refuse();
}

function refuse(): void {
  display?.refuse();
}

function selectWords(view: EditorView, first: Word, far: Word): Transaction {
  const doc = view.state.doc;
  const forward = far.from >= first.from;
  const anchor = forward ? first.from : first.to;
  const head = forward ? far.to : far.from;
  return view.state.tr.setSelection(TextSelection.between(doc.resolve(anchor), doc.resolve(head)));
}

function onChar(view: EditorView, st: HatModeState, c: string, shift: boolean): void {
  if (st.phase === 'letters' && st.first) {
    const word = view.state.doc.textBetween(st.first.from, st.first.to);
    const next = markLetter(word, st.letters, c, shift);
    if (!next) {
      refuse();
      return;
    }
    view.dispatch(withHatMeta(view.state.tr, { type: 'letters', letters: next }));
    return;
  }
  if (/^[0-9]$/.test(c)) {
    refuse();
    return;
  }
  const { hats } = currentHats(view, st);
  const hat = hats.find((h) => h.letter === c);
  if (!hat) {
    refuse();
    return;
  }
  const word: Word = { from: hat.from, to: hat.to };
  // The first hat picks a word; the next sets the far end, and each
  // one after replaces it.
  const first = st.phase === 'span' && st.first ? st.first : word;
  applied = new Set();
  view.dispatch(withHatMeta(selectWords(view, first, word), { type: 'pick', first, far: word }));
  const n = countWords(view.state.doc, Math.min(first.from, word.from), Math.max(first.to, word.to));
  display?.announce(n === 1 ? 'One word picked' : `${n} words picked`);
}

function onEscape(view: EditorView, st: HatModeState): void {
  if (st.phase === 'letters' && st.first) {
    view.dispatch(withHatMeta(view.state.tr, { type: 'letters', letters: null }));
    return;
  }
  if (st.phase === 'span' && st.first) {
    dropSpan(view, st.first.from);
    return;
  }
  // Nothing pending: Esc does nothing here on purpose.
  refuse();
}

function onBackspace(view: EditorView, st: HatModeState): void {
  if (st.phase === 'letters') {
    const next = st.letters.history.length > 0 ? unmarkLast(st.letters) : null;
    view.dispatch(withHatMeta(view.state.tr, { type: 'letters', letters: next }));
    return;
  }
  if (st.phase === 'span' && st.first) {
    dropSpan(view, st.first.from);
    return;
  }
  refuse();
}

function dropSpan(view: EditorView, caret: number): void {
  const doc = view.state.doc;
  view.dispatch(withHatMeta(view.state.tr.setSelection(TextSelection.near(doc.resolve(caret), 1)), { type: 'drop' }));
}

function onEnter(view: EditorView, st: HatModeState): void {
  if (st.phase !== 'span' || !st.first || !st.far || st.first.from !== st.far.from) {
    refuse();
    return;
  }
  view.dispatch(withHatMeta(view.state.tr, { type: 'letters', letters: NO_LETTERS }));
  display?.announce('Inside the word. Type its letters to mark them.');
}

function move(view: EditorView, st: HatModeState, kind: 'next' | 'prev' | 'nextParagraph' | 'prevParagraph' | 'home'): void {
  if (!st.card || st.phase === 'letters') {
    refuse();
    return;
  }
  const m = wordModel(view.state.doc, st.card);
  const { hats, startIndex, alphabet } = currentHats(view, st);
  const target = moveWindow(m.blocks, m.words, startIndex, hats.length, kind, alphabet.length);
  if (target === null) {
    refuse();
    display?.announce(kind === 'next' || kind === 'nextParagraph' ? 'End of the card' : 'Start of the card');
    return;
  }
  view.dispatch(withHatMeta(view.state.tr, { type: 'window', windowStart: m.words[target]!.from }));
  keepWindowInView(view);
}

/** Where the window goes after a span ending at `end` is formatted:
 *  the first word after it, so the labels follow the work from the
 *  front of the card to the back. */
function advancedStart(view: EditorView, st: HatModeState, end: number): number {
  if (!settings.get('hatModeAutoAdvance') || !st.card) return st.windowStart;
  const m = wordModel(view.state.doc, st.card);
  const next = m.words.find((w) => w.from >= end);
  return next ? next.from : st.windowStart;
}

function runCollapsed(view: EditorView, format: number, span: { from: number; to: number }, windowStart: number): boolean {
  let captured: Transaction | null = null;
  const ok = deps?.buildCommand(FORMATS[format]!.id)(view.state, (t) => {
    captured = t;
  }, view);
  const tr = captured as Transaction | null;
  if (!ok || !tr) return false;
  const end = Math.min(tr.doc.content.size, tr.mapping.map(span.to, -1));
  tr.setSelection(TextSelection.near(tr.doc.resolve(end), -1));
  view.dispatch(withHatMeta(tr, { type: 'commit', span, windowStart }));
  return true;
}

function onFormat(view: EditorView, st: HatModeState, format: number): void {
  const f = FORMATS[format]!;
  if (st.phase === 'span' && st.first && st.far) {
    const span = { from: Math.min(st.first.from, st.far.from), to: Math.max(st.first.to, st.far.to) };
    const words = countWords(view.state.doc, span.from, span.to);
    if (!runCollapsed(view, format, span, advancedStart(view, st, span.to))) {
      refuse();
      return;
    }
    applied = new Set([format]);
    inkRange(view, span.from, span.to, f.tone);
    keepWindowInView(view);
    display?.announce(`${f.past} ${words} ${words === 1 ? 'word' : 'words'}`);
    return;
  }
  if (st.phase === 'committed' && st.lastSpan) {
    // Another format on the span just formatted. The selection goes
    // back on it first; that step changes no text, so it is not an
    // undo step of its own.
    const span = st.lastSpan;
    const doc = view.state.doc;
    const sel = TextSelection.between(doc.resolve(span.from), doc.resolve(span.to));
    view.dispatch(withHatMeta(view.state.tr.setSelection(sel), { type: 'commit', span, windowStart: st.windowStart }));
    if (!runCollapsed(view, format, span, st.windowStart)) {
      refuse();
      return;
    }
    applied.add(format);
    inkRange(view, span.from, span.to, f.tone);
    display?.announce(f.past);
    syncDisplay(view, hatStateOf(view.state));
    return;
  }
  if (st.phase === 'letters' && st.first) {
    const word = st.first;
    const runs = markedRuns(st.letters).map((r) => ({ from: word.from + r.from, to: word.from + r.to }));
    const next = advancedStart(view, st, word.to);
    if (runs.length <= 1) {
      const span = runs[0] ?? { from: word.from, to: word.to };
      const doc = view.state.doc;
      view.dispatch(
        withHatMeta(view.state.tr.setSelection(TextSelection.create(doc, span.from, span.to)), {
          type: 'pick',
          first: word,
          far: word,
        }),
      );
      if (!runCollapsed(view, format, span, next)) {
        refuse();
        return;
      }
      applied = new Set([format]);
      inkRange(view, span.from, span.to, f.tone);
    } else {
      // Letters that are not next to each other: a multi-range
      // selection, the kind Ctrl/Cmd-click makes, which the format
      // commands already act across.
      setManualShadowSelection(view, runs);
      deps?.buildCommand(f.id)(view.state, view.dispatch, view);
      setManualShadowSelection(view, [], Math.min(word.to, view.state.doc.content.size));
      for (const r of runs) inkRange(view, r.from, r.to, f.tone);
      const now = hatStateOf(view.state);
      if (now.active) view.dispatch(withHatMeta(view.state.tr, { type: 'window', windowStart: next }));
    }
    keepWindowInView(view);
    display?.announce(`${f.past} part of a word`);
  }
}

// ─── The key display ──────────────────────────────────────────────

function formatKeyLabel(id: HatFormatCommand): string {
  return formatKeyForDisplay(primaryKeyFor(id, settings.get('ribbonKeyOverrides'))) || '—';
}

function syncDisplay(view: EditorView, st: HatModeState): void {
  if (!display) return;
  const hl = deps?.highlightCss?.() ?? null;
  const pending = st.phase === 'span' || st.phase === 'letters';
  const again = st.phase === 'committed' && !!st.lastSpan;
  const formatCaps: KeyCapModel[] = FORMATS.map((f, i) => ({
    key: formatKeyLabel(f.id),
    action: f.name,
    tone: f.tone,
    state: again && applied.has(i) ? 'done' : pending || again ? 'normal' : 'dim',
    swatch: f.tone === 'highlight' && (pending || again) ? hl : null,
  }));
  const oneWord = st.phase === 'span' && !!st.first && !!st.far && st.first.from === st.far.from;
  let caps: KeyCapModel[];
  let hint: string;
  if (st.phase === 'letters') {
    const tie = st.letters.tie;
    caps = [
      { key: 'a–z', action: 'Mark a letter', tone: 'precision' },
      { key: '⇧ a–z', action: 'Through it' },
      { key: tie ? `1–${Math.min(9, tie.candidates.length)}` : '1–9', action: 'Which one', state: tie ? 'lit' : 'dim' },
      ...formatCaps,
    ];
    hint = tie
      ? 'That letter appears more than once: a digit picks which, any other key keeps the first.'
      : 'Type the letters to mark, then a format key. Backspace unmarks, Esc goes back to the whole word.';
  } else if (st.phase === 'span') {
    caps = [
      { key: 'A–Z', action: oneWord ? 'End of a run' : 'Move the end', tone: 'precision' },
      { key: 'Enter', action: 'Inside the word', state: oneWord ? 'normal' : 'dim' },
      ...formatCaps,
      { key: 'Esc', action: 'Drop' },
    ];
    hint = oneWord
      ? 'A format key applies to this word. Another letter makes it a run; Space brings more words into reach.'
      : 'A format key applies to the run. Another letter moves its end; Space brings more words into reach.';
  } else {
    caps = [
      { key: 'A–Z', action: 'Pick a word', tone: 'precision' },
      { key: 'Space', action: 'Next words' },
      ...formatCaps,
    ];
    hint = again
      ? 'Press another format to add it to the same words, or a letter for the next span.'
      : 'Type the letter over a word to pick it. Shift-Space goes back; ↑ and ↓ move by paragraph.';
  }
  display.update({ title: 'Hat mode', note: 'Typing off', caps, hint });
  void view;
}
