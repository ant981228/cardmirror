/**
 * Hat mode: cutting a card from the keyboard alone, modelled on
 * Vimium's link hints. A window of words in one card carries
 * one-letter labels, called hats. Typing a hat picks a word, a second
 * hat ends the span, and a format key applies. Enter goes inside a
 * single word, where typing its letters marks them.
 *
 * The keyboard is split by hand. Hats are the letters the left hand's
 * four fingers and the right index finger reach; the rest of the right
 * hand is the mode's own keys: K, L and ; apply underline, emphasis
 * and highlight, Space clears, I and O (the keys above K and L) move
 * the labels back and forward, a paragraph at a time with Shift, and P
 * returns them to the words last formatted. Q drops what is picked,
 * as Esc does. The user's ordinary format keys work as well.
 *
 * This module is the mode's controller: it enters and leaves the mode
 * on a card, reads keys and the wheel, draws the hats and runs the
 * commit. Which words a window labels and how letters mark a word are
 * pure functions in `hat-mode-core.ts`; the mapped state is in
 * `hat-mode-plugin.ts`.
 *
 * The hats are boxes on the overlay layer (`mode-overlay.ts`), not
 * decorations in the text. Moving the window therefore changes no
 * document DOM and reflows nothing: the only layout shift is the one
 * on entering a card, when its lines open up to make room.
 *
 * Whenever the window moves, the page glides so that the window sits a
 * fixed share of the way down the pane (`WINDOW_AT`): the labels are
 * always found in the same place, and moving them is also how the
 * page is scrolled.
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
import { refusalText, reportFormat, type FormatInfo } from './format-report.js';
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
import { hatStateOf, setHatViewHooks, withHatMeta, type HatModeState, type HatUndoPoint } from './hat-mode-plugin.js';
import { WheelReader, countWords } from './hover-select-core.js';
import { ModeKeyDisplay, type KeyCapModel } from './mode-key-display.js';
import {
  SpanPainter,
  charRectAfter,
  geometryChanged,
  lineRects,
  motionReduced,
  overlayFor,
  placeBox,
  type Box,
  type OverlayLayer,
} from './mode-overlay.js';
import { tallyKey, tallyNotches, tallyRows, tallySpan } from './mode-stats.js';
import { DEFAULT_RIBBON_KEYS, allKeysFor, ribbonKeyStringFor } from './ribbon-commands.js';
import { setManualShadowSelection } from './similar-selection-plugin.js';
import {
  FMT_EMPHASIS,
  FMT_HIGHLIGHT,
  FMT_UNDERLINE,
  flatFormat,
  flatText,
  wordsIn,
  type TextBlock,
} from './text-units.js';
import { setTextEntry } from './typing-surface.js';

export type HatFormatCommand = 'applyUnderline' | 'applyEmphasis' | 'applyHighlight' | 'clearToNormal';

export interface HatModeDeps {
  buildCommand(id: HatFormatCommand): Command;
  /** The view the command was run in. */
  getView(): EditorView | null;
  notify(text: string): void;
  highlightCss?: () => string | null;
  openSettings?: () => void;
}

/** The four things a key can do to picked words, with the mode's own
 *  key for each. `key` is what the cap shows. */
const FORMATS: (FormatInfo & { id: HatFormatCommand; key: string; cap: 'underline' | 'emphasis' | 'highlight' | 'plain' })[] = [
  { id: 'applyUnderline', name: 'Underline', past: 'Underlined', tone: 'underline', cap: 'underline', bit: FMT_UNDERLINE, key: 'K' },
  { id: 'applyEmphasis', name: 'Emphasis', past: 'Emphasized', tone: 'emphasis', cap: 'emphasis', bit: FMT_EMPHASIS, key: 'L' },
  { id: 'applyHighlight', name: 'Highlight', past: 'Highlighted', tone: 'highlight', cap: 'highlight', bit: FMT_HIGHLIGHT, key: ';' },
  { id: 'clearToNormal', name: 'Clear', past: 'Cleared', tone: 'clear', cap: 'plain', bit: 0, key: 'Space' },
];

/** Hat size on screen, whatever the text is zoomed to. */
const HAT_W = 14;
const HAT_H = 14;
/** Clear space kept between a hat and the line above it, on screen. */
const HAT_CLEAR = 1;
/** Where the window's first line is held, as a share of the pane's
 *  height from its top: a little above the middle, so the lines still
 *  to come are in view below it and the key display is clear of it. */
const WINDOW_AT = 0.35;
/** How quickly the page closes on where it is going, as a time
 *  constant. Short enough to keep up with a wheel, long enough to be
 *  seen as movement. */
const GLIDE_MS = 60;
/** The wheel moves the labels at most this often. */
const WHEEL_GAP_MS = 70;
/** A held I or O moves the labels at most this often: the keyboard
 *  repeats faster than a window can be read as it goes by. */
const REPEAT_GAP_MS = 90;

let deps: HatModeDeps | null = null;
let active: EditorView | null = null;
let display: ModeKeyDisplay | null = null;
let applied = new Set<number>();
/** The formats ticked on the bar at each state a format was applied
 *  from, for when an undo returns to it. */
const appliedAt = new WeakMap<HatModeState, Set<number>>();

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
    setTextEntry(view, false);
    // A click or a jump that put the cursor in another card takes the
    // mode there.
    if (!view.state.selection.eq(prev.selection) && st.card && st.phase !== 'span' && st.phase !== 'letters') {
      const here = cardAt(view.state);
      if (here && here.from !== st.card.from) {
        // Not from inside the view's own update: the move is a
        // transaction of its own.
        queueMicrotask(() => {
          if (active !== view || view.isDestroyed) return;
          const now = cardAt(view.state);
          const cur = hatStateOf(view.state).card;
          if (now && cur && now.from !== cur.from) enterCard(view, now, view.state.selection.from, false);
        });
        return;
      }
    }
    const was = hatStateOf(prev);
    // An undo put the mode back where a format was applied from: the
    // ticks on the bar go back with it, and so does the page.
    let restored = false;
    for (let u = was.undo; u && !restored; u = u.to.undo) restored = u.to === st;
    if (restored) applied = new Set(appliedAt.get(st) ?? []);
    if (st !== was || view.state.doc !== prev.doc) render(view, st, was);
    if (restored) anchorWindow(view);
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
  display?.setTallyVisible(settings.get('dragFreeTally'));
  setWheelListening(settings.get('hatModeWheel') === 'window');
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
      blocks.push({ start: card.from + 1, text: flatText(node), node });
    } else {
      node.forEach((child, offset) => {
        if (child.type.name === 'card_body') blocks.push({ start: card.from + 1 + offset + 1, text: flatText(child), node: child });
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
  if (wordModel(view.state.doc, card).words.length === 0) {
    deps?.notify('This card has no body text to cut.');
    return;
  }
  armingMode('hatMode');
  active = view;
  applied = new Set();
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('resize', onResize, { passive: true });
  setWheelListening(settings.get('hatModeWheel') === 'window');
  display ??= new ModeKeyDisplay('pmd-keydisplay-hat', {
    onClose: () => leave(),
    closeLabel: 'Leave hat mode',
    onSettings: () => deps?.openSettings?.(),
    settingsLabel: 'Hat mode settings',
    tally: tallyRows,
  });
  display.setCapsVisible(settings.get('hoverSelectKeyDisplay'));
  display.setTallyVisible(settings.get('dragFreeTally'));
  display.dock(scrollerOf(view) ?? view.dom.parentElement, view.dom);
  display.show(true);
  setTextEntry(view, false);
  if (!view.hasFocus()) view.focus();
  observeLayout(view);
  enterCard(view, card, view.state.selection.from, false);
  display.announce('Hat mode on. Type a letter to pick a word.');
}

/**
 * Put the mode on a card, with the window at the word at or after
 * `near` (the card's first word when `near` is outside its body).
 * `moveCaret` also brings the text cursor there, which is what tells a
 * later click in some other card apart from where the mode already is.
 */
function enterCard(view: EditorView, card: { from: number; to: number }, near: number, moveCaret: boolean): void {
  const m = wordModel(view.state.doc, card);
  if (m.words.length === 0) return;
  const inBody = m.blocks.some((b) => near >= b.start && near <= b.start + b.text.length);
  const start = m.words[inBody ? wordIndexAt(m.words, near) : 0]!;
  setHatRoom(view);
  holdingStill(view, start.from, () => {
    let tr = view.state.tr;
    if (moveCaret) tr = tr.setSelection(TextSelection.near(view.state.doc.resolve(start.from), 1));
    view.dispatch(withHatMeta(tr, { type: 'enter', card, windowStart: start.from }));
  });
  applied = new Set();
  render(view, hatStateOf(view.state), null);
  anchorWindow(view);
}

/** Tell the card's style sheet how much room a hat needs over each
 *  line, in the editor's own pixels: a hat is a fixed size on screen,
 *  so the room grows as the text is zoomed out. Set before the card's
 *  lines open, so they open once. */
function setHatRoom(view: EditorView): void {
  const scale = overlayFor(view).frame().scale || 1;
  const room = `${Math.round(((HAT_H + HAT_CLEAR) / scale) * 100) / 100}px`;
  if (view.dom.style.getPropertyValue('--pmd-hat-room') !== room) view.dom.style.setProperty('--pmd-hat-room', room);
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
  setWheelListening(false);
  stopGlide();
  layoutObserver?.disconnect();
  layoutObserver = null;
  clearDrawing();
  view.dom.classList.remove('pmd-mode-span-on');
  view.dom.style.removeProperty('--pmd-hat-room');
  if (!view.isDestroyed) setTextEntry(view, true);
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
  // A zoom since the last render changes how much room a hat needs.
  setHatRoom(view);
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
    // Measure first. The words of a cut card are several sizes, and a
    // hat placed by its own word's height would sit lower over a small
    // word than over the large one beside it, on top of that one's
    // ascenders. So the hats of one line share the height of its
    // tallest word, and read as a row.
    const rects = hats.map((hat) => charRectAfter(view, hat.from));
    const rowTop: number[] = [];
    let rowStart = 0;
    let rowBottom = -Infinity;
    let lastLeft = -Infinity;
    const closeRow = (end: number): void => {
      let t = Infinity;
      for (let k = rowStart; k < end; k++) if (rects[k]) t = Math.min(t, rects[k]!.top);
      for (let k = rowStart; k < end; k++) rowTop[k] = t;
      rowStart = end;
    };
    rects.forEach((r, k) => {
      if (!r) return;
      // A new line starts further left, or wholly below the row so far.
      if (r.left < lastLeft || r.top >= rowBottom) {
        closeRow(k);
        rowBottom = r.bottom;
      } else {
        rowBottom = Math.max(rowBottom, r.bottom);
      }
      lastLeft = r.left;
    });
    closeRow(rects.length);
    hats.forEach((hat, i) => {
      const r = rects[i];
      if (!r) return;
      const lineTop = rowTop[i] ?? r.top;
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
        // On top of the line's text box, not into it: small text has
        // no slack above its letters to spare.
        top: (lineTop - f.top) / f.scale - hh,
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

/** Where the page is gliding to. The position is kept as a fraction,
 *  since a scroll position read back from the element is rounded;
 *  `wrote` is what the element was last given, so that a scroll from
 *  anywhere else (the user's wheel, the mode holding a word still
 *  while a card's lines open) can be told from the glide's own. */
let glide: { scroller: HTMLElement; pos: number; target: number; raf: number; last: number; wrote: number } | null = null;

/** Whether the scroller is still where the glide last put it. */
function glideOwnsScroll(g: NonNullable<typeof glide>): boolean {
  return Math.abs(g.scroller.scrollTop - g.wrote) <= 1.5;
}

function stopGlide(): void {
  if (!glide) return;
  cancelAnimationFrame(glide.raf);
  glide = null;
}

/** Glide a scroller to `target`. Called again while a glide is under
 *  way, it only changes where the glide is heading, so a run of window
 *  moves reads as one motion. */
function glideTo(scroller: HTMLElement, target: number): void {
  const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const to = Math.max(0, Math.min(max, target));
  if (motionReduced()) {
    stopGlide();
    scroller.scrollTop = to;
    return;
  }
  if (glide && glide.scroller === scroller && glideOwnsScroll(glide)) {
    glide.target = to;
    return;
  }
  stopGlide();
  const g = { scroller, pos: scroller.scrollTop, target: to, raf: 0, last: performance.now(), wrote: scroller.scrollTop };
  const step = (now: number): void => {
    // Something else moved the page: it is theirs now.
    if (!glideOwnsScroll(g)) {
      if (glide === g) glide = null;
      return;
    }
    const dt = Math.min(64, now - g.last);
    g.last = now;
    g.pos += (g.target - g.pos) * (1 - Math.exp(-dt / GLIDE_MS));
    const done = Math.abs(g.target - g.pos) < 0.5;
    scroller.scrollTop = done ? g.target : g.pos;
    g.wrote = scroller.scrollTop;
    if (done) {
      if (glide === g) glide = null;
      return;
    }
    g.raf = requestAnimationFrame(step);
  };
  g.raf = requestAnimationFrame(step);
  glide = g;
}

/** Bring the page to where the window's first line sits `WINDOW_AT` of
 *  the way down the pane. */
function anchorWindow(view: EditorView): void {
  const st = hatStateOf(view.state);
  const first = currentHats(view, st).hats[0];
  const scroller = scrollerOf(view);
  if (!first || !scroller) return;
  const a = charRectAfter(view, first.from);
  if (!a) return;
  const r = scroller.getBoundingClientRect();
  const dy = a.top - (r.top + r.height * WINDOW_AT);
  // Measured from where the page is now: mid-glide that is the glide's
  // own fractional position, unless something else has scrolled since.
  const gliding = !!glide && glide.scroller === scroller && glideOwnsScroll(glide);
  const base = gliding ? glide!.pos : scroller.scrollTop;
  if (Math.abs(dy) < 1 && !gliding) return;
  glideTo(scroller, base + dy);
}

// ─── The wheel ────────────────────────────────────────────────────

const wheelReader = new WheelReader();
let wheelListening = false;
let lastWheelMove = -Infinity;

/** The wheel listener has to be able to stop the page scrolling, so it
 *  cannot be passive; it exists only while the wheel is the labels'. */
function setWheelListening(on: boolean): void {
  if (wheelListening === on) return;
  wheelListening = on;
  if (on) window.addEventListener('wheel', onWheel, { capture: true, passive: false });
  else window.removeEventListener('wheel', onWheel, { capture: true });
}

function onWheel(e: WheelEvent): void {
  const view = active;
  if (!view || !(e.target instanceof Node) || !view.dom.contains(e.target)) return;
  const st = hatStateOf(view.state);
  if (!st.active) return;
  // Every stream is read as steps here, a trackpad's too: with the
  // window held in place there is nothing for it to scroll.
  const steps = wheelReader.read(
    {
      deltaY: e.deltaY,
      deltaX: e.deltaX,
      deltaMode: e.deltaMode,
      wheelDeltaY: (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY,
      ctrlKey: e.ctrlKey || e.metaKey,
      timeStamp: e.timeStamp,
    },
    { mode: 'on', stepSize: settings.get('hoverSelectWheelStep') },
  );
  if (steps === null) return;
  consume(e);
  if (steps === 0 || e.timeStamp - lastWheelMove < WHEEL_GAP_MS) return;
  lastWheelMove = e.timeStamp;
  tallyNotches('hat', 1);
  move(view, st, steps > 0 ? 'next' : 'prev');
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

function letterOf(e: KeyboardEvent): string {
  if (/^[a-z0-9]$/i.test(e.key)) return e.key.toLowerCase();
  // A layout that does not produce Latin letters: the key's position.
  if (/^Key[A-Z]$/.test(e.code) && e.key.length === 1) return e.code.slice(3).toLowerCase();
  return '';
}

/** While the letters of a word are being marked, every letter key is a
 *  letter of that word, K and L included. */
function markingLetters(st: HatModeState): boolean {
  return st.phase === 'letters' && !st.lettersDone;
}

/** Which format a key is, and whether by the user's own ribbon binding
 *  (which must keep working when nothing is picked) or by the mode's
 *  key for it. */
function formatFor(e: KeyboardEvent, st: HatModeState): { index: number; own: boolean } | null {
  const chord = ribbonKeyStringFor(e);
  const overrides = settings.get('ribbonKeyOverrides');
  const bound = FORMATS.findIndex((f) => allKeysFor(f.id, overrides).some((k) => sameKey(k, chord)));
  if (bound >= 0) return { index: bound, own: false };
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return null;
  if (e.key === ' ' || e.code === 'Space') return { index: 3, own: true };
  if (e.key === ';' || (e.code === 'Semicolon' && !/^[a-z]$/i.test(e.key))) return { index: 2, own: true };
  if (markingLetters(st)) return null;
  const c = letterOf(e);
  if (c === 'k') return { index: 0, own: true };
  if (c === 'l') return { index: 1, own: true };
  return null;
}

function onKeyDown(e: KeyboardEvent): void {
  const view = active;
  if (!view || e.isComposing || keysBelongElsewhere(view)) return;
  const st = hatStateOf(view.state);
  if (!st.active) return;
  const format = formatFor(e, st);
  if (format) {
    const nothingPicked = st.phase === 'window' || (st.phase === 'committed' && !st.lastSpan);
    // With nothing picked, the user's own format key formats whatever
    // selection there is, through the ribbon as always.
    if (nothingPicked && !format.own) return;
    consume(e);
    if (e.repeat) return;
    tallyKey('hat');
    if (nothingPicked) {
      refuse();
      display?.flash('Pick a word first: type the letter over it.');
      return;
    }
    onFormat(view, st, format.index);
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
    // Comma and full stop (marked < and >) move the labels as I and O
    // do; they are a stretch from K and L, so they are the spare pair.
    case ',':
    case '<':
      consume(e);
      move(view, st, 'prev');
      return;
    case '.':
    case '>':
      consume(e);
      move(view, st, 'next');
      return;
    case "'":
      consume(e);
      anchorWindow(view);
      return;
    case '/':
      consume(e);
      windowToView(view, st);
      return;
  }
  if (e.key.length !== 1) return;
  // Every remaining printing key is swallowed: letters are hats here,
  // never text.
  consume(e);
  const c = letterOf(e);
  const marking = markingLetters(st);
  // I and O move the labels back and forward, a paragraph at a time
  // with Shift, and keep moving while held.
  if (!marking && st.phase !== 'letters' && (c === 'i' || c === 'o')) {
    if (e.repeat && e.timeStamp - lastRepeatMove < REPEAT_GAP_MS) return;
    lastRepeatMove = e.timeStamp;
    if (!e.repeat) tallyKey('hat');
    const forward = c === 'o';
    move(view, st, e.shiftKey ? (forward ? 'nextParagraph' : 'prevParagraph') : forward ? 'next' : 'prev', e.repeat);
    return;
  }
  if (e.repeat) return;
  tallyKey('hat');
  if (!c) {
    refuse();
    return;
  }
  if (!marking) {
    // Q is Esc without the reach. While letters are being marked it is
    // a letter of the word like any other.
    if (c === 'q') {
      onEscape(view, st);
      return;
    }
    if (st.phase === 'letters') {
      refuse();
      display?.flash('The letters are marked: press a format, or Backspace to mark more.');
      return;
    }
    if (c === 'p') {
      windowToLastFormat(view, st);
      return;
    }
  }
  onChar(view, st, c, e.shiftKey);
}

let lastRepeatMove = -Infinity;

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
    // From finished back to marking; from marking, one mark at a time,
    // then back out to the whole word.
    if (st.lettersDone) {
      view.dispatch(withHatMeta(view.state.tr, { type: 'letters', letters: st.letters }));
      return;
    }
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
  if (st.phase === 'letters') {
    // Enter ends the marking, which frees K and L to be format keys
    // again.
    if (st.lettersDone || st.letters.history.length === 0) {
      refuse();
      return;
    }
    view.dispatch(withHatMeta(view.state.tr, { type: 'letters', letters: st.letters, done: true }));
    display?.announce('Letters marked. Press a format.');
    return;
  }
  if (st.phase !== 'span' || !st.first || !st.far || st.first.from !== st.far.from) {
    refuse();
    return;
  }
  view.dispatch(withHatMeta(view.state.tr, { type: 'letters', letters: NO_LETTERS }));
  display?.announce('Inside the word. Type its letters to mark them, then Enter.');
}

// ─── Moving the window ────────────────────────────────────────────

/** Move the window. `quiet` is for a held key running into the end of
 *  the document: it stops there without shaking the bar on every
 *  repeat. */
function move(
  view: EditorView,
  st: HatModeState,
  kind: 'next' | 'prev' | 'nextParagraph' | 'prevParagraph' | 'home',
  quiet = false,
): void {
  if (!st.card || st.phase === 'letters') {
    if (!quiet) refuse();
    return;
  }
  const m = wordModel(view.state.doc, st.card);
  const { hats, startIndex, alphabet } = currentHats(view, st);
  const target = moveWindow(m.blocks, m.words, startIndex, hats.length, kind, alphabet.length, settings.get('hatModeSentenceTrim'));
  if (target === null) {
    // Past either end of the card, the labels carry on into the card
    // beside it.
    const dir = kind === 'next' || kind === 'nextParagraph' ? 1 : kind === 'home' ? 0 : -1;
    const beside = dir === 0 ? null : neighbourCard(view.state.doc, st.card, dir);
    if (!beside) {
      if (!quiet) {
        refuse();
        display?.announce(dir === 1 ? 'End of the last card' : 'Start of the first card');
      }
      return;
    }
    const words = wordModel(view.state.doc, beside).words;
    const at = dir === 1 ? words[0]! : words[Math.max(0, words.length - alphabet.length)]!;
    enterCard(view, beside, at.from, true);
    display?.announce(dir === 1 ? 'Next card' : 'Previous card');
    return;
  }
  view.dispatch(withHatMeta(view.state.tr, { type: 'window', windowStart: m.words[target]!.from }));
  anchorWindow(view);
}

function isCuttable(node: PMNode): boolean {
  return node.type.name === 'card' || (node.isTextblock && node.type.name === 'analytic');
}

/** The nearest card or analytic with body text after (`dir` 1) or
 *  before the one the mode is on. */
function neighbourCard(doc: PMNode, card: { from: number; to: number }, dir: 1 | -1): { from: number; to: number } | null {
  let found: { from: number; to: number } | null = null;
  const from = dir === 1 ? card.to : 0;
  const to = dir === 1 ? doc.content.size : card.from;
  doc.nodesBetween(from, to, (node, pos) => {
    if (dir === 1 && found) return false;
    if (!isCuttable(node)) return !node.isTextblock;
    const range = { from: pos, to: pos + node.nodeSize };
    if (range.from >= from && range.to <= to && wordModel(doc, range).words.length > 0) found = range;
    return false;
  });
  return found;
}

/** Slash: put the labels on what is on screen, at the line where the
 *  window is held. */
function windowToView(view: EditorView, st: HatModeState): void {
  const scroller = scrollerOf(view);
  if (!scroller || !st.card || st.phase === 'letters') {
    refuse();
    return;
  }
  const r = scroller.getBoundingClientRect();
  const d = view.dom.getBoundingClientRect();
  const at = view.posAtCoords({ left: d.left + Math.min(80, d.width / 4), top: r.top + r.height * WINDOW_AT });
  if (!at) {
    refuse();
    return;
  }
  const card = cardAround(view.state.doc, at.pos);
  if (!card) {
    refuse();
    display?.flash('No card on that line.');
    return;
  }
  if (card.from !== st.card.from) {
    enterCard(view, card, at.pos, true);
    return;
  }
  const m = wordModel(view.state.doc, card);
  if (m.words.length === 0) return;
  view.dispatch(withHatMeta(view.state.tr, { type: 'window', windowStart: m.words[wordIndexAt(m.words, at.pos)]!.from }));
  anchorWindow(view);
}

function cardAround(doc: PMNode, pos: number): { from: number; to: number } | null {
  const $pos = doc.resolve(Math.max(0, Math.min(doc.content.size, pos)));
  for (let d = $pos.depth; d > 0; d--) {
    if (isCuttable($pos.node(d))) return { from: $pos.before(d), to: $pos.after(d) };
  }
  return null;
}

/** The last run of formatted words in a card: where work on it left
 *  off, when the mode has no memory of its own to go by. */
function lastFormattedIn(m: WordModel): Word | null {
  for (let i = m.words.length - 1; i >= 0; i--) {
    const w = m.words[i]!;
    const b = m.blocks.find((x) => w.from >= x.start && w.to <= x.start + x.text.length);
    if (!b?.node) continue;
    const f = flatFormat(b.node);
    const has = (word: Word): boolean => {
      for (let k = word.from - b.start; k < word.to - b.start; k++) if (f[k]) return true;
      return false;
    };
    if (!has(w)) continue;
    // Back to the first word of this run.
    let first = i;
    while (first > 0) {
      const p = m.words[first - 1]!;
      if (p.from < b.start || !has(p)) break;
      first--;
    }
    return m.words[first]!;
  }
  return null;
}

/** P: put the labels back on the words last formatted, in whichever
 *  card they are. */
function windowToLastFormat(view: EditorView, st: HatModeState): void {
  if (!st.card || st.phase === 'letters') {
    refuse();
    return;
  }
  const doc = view.state.doc;
  if (st.lastFormat) {
    const card = cardAround(doc, st.lastFormat.from);
    if (card && card.from !== st.card.from) {
      enterCard(view, card, st.lastFormat.from, true);
      return;
    }
  }
  const m = wordModel(doc, st.card);
  const target = st.lastFormat ? m.words[wordIndexAt(m.words, st.lastFormat.from)] : lastFormattedIn(m);
  if (!target) {
    refuse();
    display?.flash('Nothing in this card is formatted yet.');
    return;
  }
  view.dispatch(withHatMeta(view.state.tr, { type: 'window', windowStart: target.from }));
  anchorWindow(view);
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

function runCollapsed(
  view: EditorView,
  format: number,
  span: { from: number; to: number },
  windowStart: number,
  undo: HatUndoPoint,
): boolean {
  let captured: Transaction | null = null;
  const ok = deps?.buildCommand(FORMATS[format]!.id)(view.state, (t) => {
    captured = t;
  }, view);
  const tr = captured as Transaction | null;
  if (!ok || !tr) return false;
  const end = Math.min(tr.doc.content.size, tr.mapping.map(span.to, -1));
  tr.setSelection(TextSelection.near(tr.doc.resolve(end), -1));
  view.dispatch(withHatMeta(tr, { type: 'commit', span, windowStart, undo }));
  return true;
}

function refuseFormat(f: FormatInfo): void {
  refuse();
  display?.flash(refusalText(f));
}

function onFormat(view: EditorView, st: HatModeState, format: number): void {
  const f = FORMATS[format]!;
  const before = view.state.doc;
  // Where an undo of this format comes back to.
  const undo: HatUndoPoint = { to: st, before };
  appliedAt.set(st, new Set(applied));
  if (st.phase === 'span' && st.first && st.far) {
    const span = { from: Math.min(st.first.from, st.far.from), to: Math.max(st.first.to, st.far.to) };
    if (!runCollapsed(view, format, span, advancedStart(view, st, span.to), undo)) {
      refuseFormat(f);
      return;
    }
    applied = new Set([format]);
    const report = reportFormat(view, before, span, f, false);
    tallySpan('hat', report.words, Date.now());
    anchorWindow(view);
    display?.announce(report.text);
    return;
  }
  if (st.phase === 'committed' && st.lastSpan) {
    // Another format on the span just formatted. The selection goes
    // back on it first; that step changes no text, so it is not an
    // undo step of its own.
    const span = st.lastSpan;
    const sel = TextSelection.between(before.resolve(span.from), before.resolve(span.to));
    view.dispatch(withHatMeta(view.state.tr.setSelection(sel), { type: 'commit', span, windowStart: st.windowStart }));
    if (!runCollapsed(view, format, span, st.windowStart, undo)) {
      refuseFormat(f);
      return;
    }
    applied.add(format);
    display?.announce(reportFormat(view, before, span, f, true).text);
    syncDisplay(view, hatStateOf(view.state));
    return;
  }
  if (st.phase === 'letters' && st.first) {
    const word = st.first;
    const runs = markedRuns(st.letters).map((r) => ({ from: word.from + r.from, to: word.from + r.to }));
    const next = advancedStart(view, st, word.to);
    if (runs.length <= 1) {
      const span = runs[0] ?? { from: word.from, to: word.to };
      view.dispatch(
        withHatMeta(view.state.tr.setSelection(TextSelection.create(before, span.from, span.to)), {
          type: 'pick',
          first: word,
          far: word,
        }),
      );
      if (!runCollapsed(view, format, span, next, undo)) {
        refuseFormat(f);
        return;
      }
      applied = new Set([format]);
    } else {
      // Letters that are not next to each other: a multi-range
      // selection, the kind Ctrl/Cmd-click makes, which the format
      // commands already act across.
      setManualShadowSelection(view, runs);
      deps?.buildCommand(f.id)(view.state, view.dispatch, view);
      setManualShadowSelection(view, [], Math.min(word.to, view.state.doc.content.size));
      const now = hatStateOf(view.state);
      if (now.active) view.dispatch(withHatMeta(view.state.tr, { type: 'window', windowStart: next, undo }));
    }
    reportFormat(view, before, word, f, false);
    tallySpan('hat', 1, Date.now());
    anchorWindow(view);
    display?.announce(`${f.past} part of a word`);
  }
}

// ─── The key display ──────────────────────────────────────────────

function syncDisplay(view: EditorView, st: HatModeState): void {
  if (!display) return;
  const hl = deps?.highlightCss?.() ?? null;
  const marking = markingLetters(st);
  const pending = st.phase === 'span' || (st.phase === 'letters' && !marking);
  const again = st.phase === 'committed' && !!st.lastSpan;
  const formatCaps: KeyCapModel[] = FORMATS.map((f, i) => ({
    // While letters are being marked, K and L are letters of the word.
    key: marking && i < 2 ? '—' : f.key,
    action: f.name,
    tone: f.cap,
    state: again && applied.has(i) ? 'done' : pending || again || (marking && i >= 2) ? 'normal' : 'dim',
    swatch: f.cap === 'highlight' && (pending || again) ? hl : null,
    format: f.cap === 'plain' || (marking && i < 2) ? undefined : f.cap,
    formatColor: f.cap === 'highlight' ? hl : null,
  }));
  const oneWord = st.phase === 'span' && !!st.first && !!st.far && st.first.from === st.far.from;
  const wheel = settings.get('hatModeWheel') === 'window';
  let caps: KeyCapModel[];
  let hint: string;
  if (st.phase === 'letters') {
    const tie = st.letters.tie;
    caps = marking
      ? [
          { key: 'a–z', action: 'Mark a letter', tone: 'precision' },
          { key: '⇧ a–z', action: 'Through it' },
          { key: tie ? `1–${Math.min(9, tie.candidates.length)}` : '1–9', action: 'Which one', state: tie ? 'lit' : 'dim' },
          { key: 'Enter', action: 'Done', state: st.letters.history.length > 0 ? 'normal' : 'dim' },
          ...formatCaps.slice(2),
        ]
      : [...formatCaps, { key: '⌫', action: 'Mark more' }];
    hint = !marking
      ? 'Press a format for the marked letters. Backspace goes back to marking, Q to the whole word.'
      : tie
        ? 'That letter appears more than once: a digit picks which, any other key keeps the first.'
        : 'Type the letters to mark, then Enter. Backspace unmarks, Esc goes back to the whole word.';
  } else if (st.phase === 'span') {
    caps = [
      { key: 'A–Z', action: oneWord ? 'End of a run' : 'Move the end', tone: 'precision' },
      { key: 'Enter', action: 'Inside the word', state: oneWord ? 'normal' : 'dim' },
      ...formatCaps,
      { key: 'Q', action: 'Drop' },
    ];
    hint = oneWord
      ? 'K, L or ; formats this word and Space clears it. Another letter makes it a run.'
      : 'K, L or ; formats the run and Space clears it. Another letter moves its end.';
  } else {
    caps = [
      { key: 'A–Z', action: 'Pick a word', tone: 'precision' },
      { key: 'I  O', action: 'Move labels' },
      { key: '⇧ I  O', action: 'By paragraph' },
      ...formatCaps,
    ];
    hint = again
      ? 'Press another format to add it to the same words, or a letter for the next span.'
      : wheel
        ? 'Type the letter over a word to pick it. The wheel, or I and O, moves the labels; P goes back to your last format.'
        : "Type the letter over a word to pick it. I and O move the labels; ' shows them, / puts them here, P goes to your last format.";
  }
  display.update({ title: 'Hat mode', note: 'Typing off', caps, hint });
  void view;
}
