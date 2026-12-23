/**
 * Hover select: selecting and formatting without pressing a pointer
 * button. While the mode is armed the pointer only hovers. A format
 * key starts a span at the word under the pointer, the pointer glides
 * (or the wheel rolls) to the last word, and a second format key
 * applies that format from one to the other.
 *
 * This module is the mode's one controller for the whole window. It
 * tracks the pointer, reads the four slot keys and the wheel, draws
 * the lens over the word that would be picked and the span being
 * placed, and runs the commit. The rules for where ends land are in
 * `hover-select-core.ts`; the span's mapped positions are plugin state
 * in `hover-select-plugin.ts`.
 *
 * Smoothness is a design constraint here, not a finish. The pointer
 * moves far more often than the word under it changes, so a pointer
 * event stores two numbers and nothing else; the work happens once per
 * animation frame, only on a frame where something changed, and a
 * pointer still inside the word it was last over costs one rectangle
 * test. Nothing that follows the pointer dispatches a transaction: the
 * lens and the span are boxes on a layer of their own
 * (`mode-overlay.ts`), moved by compositor animations. The selection
 * itself changes only when the far end reaches another word.
 */
import { TextSelection, type Command, type EditorState, type Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { settings } from './settings.js';
import { armingMode, registerArmedMode } from './armed-modes.js';
import {
  DRAG_START_PX,
  SLOT_PRECISION,
  STACK_MOVE_PX,
  WHEEL_HOLD_PX,
  WheelReader,
  anchorAt,
  countWords,
  headForPointer,
  isTypingKey,
  movedBeyond,
  spanFor,
  typingLocked,
  wheelStep,
  type FormatSlot,
} from './hover-select-core.js';
import { currentSlots, keyLike, releasesSlot } from './hover-select-keys.js';
import { slotOf } from './hover-select-core.js';
import { hoverStateOf, setHoverViewHooks, withHoverMeta, type HoverSelectState } from './hover-select-plugin.js';
import { ModeKeyDisplay, type KeyCapModel } from './mode-key-display.js';
import {
  dropOverlay,
  fadeOutAndRemove,
  geometryChanged,
  lineRects,
  motionReduced,
  posAtPointIn,
  overlayFor,
  placeBox,
  popIn,
  type Box,
  type OverlayLayer,
} from './mode-overlay.js';
import {
  onPrecisionChange,
  precisionHeld,
  precisionKeyDown,
  precisionKeyUp,
  releasePrecision,
  resetPrecisionLatch,
} from './precision-key.js';
import { besideAtom, pointedUnit, stepBounds, textBlocksIn, unitAt, type TextBlock, type Unit } from './text-units.js';
import { edgeAutoscrollDelta, startDragSelection } from './word-selection-plugin.js';
import { getSimilarSelectionState } from './similar-selection-plugin.js';

export type HoverFormatCommand = 'applyUnderline' | 'applyEmphasis' | 'applyHighlight';

export interface HoverSelectDeps {
  /** The ribbon command for a format, bound to the app's context. */
  buildCommand(id: HoverFormatCommand): Command;
  /** The active highlight color as CSS, for the key cap's swatch. */
  highlightCss?: () => string | null;
  /** Open Settings at the hover-select section. */
  openSettings?: () => void;
  /** A toast, for the rare message that must be seen. */
  notify?: (text: string) => void;
}

const FORMAT: Record<FormatSlot, { id: HoverFormatCommand; name: string; past: string; tone: 'underline' | 'emphasis' | 'highlight' }> = {
  1: { id: 'applyUnderline', name: 'Underline', past: 'Underlined', tone: 'underline' },
  2: { id: 'applyEmphasis', name: 'Emphasis', past: 'Emphasized', tone: 'emphasis' },
  3: { id: 'applyHighlight', name: 'Highlight', past: 'Highlighted', tone: 'highlight' },
};

/** How long the lens takes to settle on a new word, and the span to
 *  reach one. Short enough that neither ever trails the pointer by a
 *  visible distance; long enough to read as motion, not a jump. */
const LENS_MS = 85;
const SPAN_MS = 70;
/** The pointer counts as over a word this far outside its box, so the
 *  gaps between words and lines are not dead zones. */
const SLOP_X = 14;
const SLOP_Y = 7;
/** Edge autoscroll runs only while the pointer moved toward that edge
 *  this recently: a pointer parked near an edge must not run the page
 *  away. */
const EDGE_INTENT_MS = 300;

let deps: HoverSelectDeps | null = null;
let armed = false;
const views = new Set<EditorView>();

const ptr = { x: 0, y: 0, has: false, target: null as EventTarget | null, lastY: 0, towardBottomAt: -Infinity, towardTopAt: -Infinity };
let rafId = 0;
let scrollStamp = 0;

/** The view holding a pending or just-committed span. */
let spanView: EditorView | null = null;
let wheelHold: { x: number; y: number } | null = null;
let stackTimer = 0;
let stackOrigin: { x: number; y: number } | null = null;
let stackApplied = new Set<FormatSlot>();
let press: { x: number; y: number; view: EditorView } | null = null;
const reader = new WheelReader();

let display: ModeKeyDisplay | null = null;
let pill: HTMLDivElement | null = null;
let pillEcho: HTMLSpanElement | null = null;

// ─── Public surface ───────────────────────────────────────────────

export function configureHoverSelect(d: HoverSelectDeps): void {
  deps = d;
}

export function isHoverSelectArmed(): boolean {
  return armed;
}

/** The `toggleHoverSelect` ribbon command. */
export function toggleHoverSelect(): void {
  setHoverSelectArmed(!armed);
}

export function setHoverSelectArmed(on: boolean): void {
  if (armed === on) return;
  if (on) {
    armingMode('hoverSelect');
    armed = true;
    addListeners();
    for (const v of views) v.dom.classList.add('pmd-hover-armed');
    refreshCursor();
    showPill(true);
    display ??= new ModeKeyDisplay('pmd-keydisplay-hover');
    display.show(settings.get('hoverSelectKeyDisplay'));
    display.announce('Hover select on');
    schedule();
  } else {
    dropSpan(false);
    armed = false;
    removeListeners();
    hideLens(true);
    for (const v of views) {
      v.dom.classList.remove('pmd-hover-armed', 'pmd-hover-precise', 'pmd-hover-pending');
    }
    releasePrecision();
    resetPrecisionLatch();
    showPill(false);
    display?.announce('Hover select off');
    display?.show(false);
  }
  syncDisplay();
}

registerArmedMode('hoverSelect', () => setHoverSelectArmed(false));

setHoverViewHooks({
  attach(view) {
    views.add(view);
    if (armed) view.dom.classList.add('pmd-hover-armed');
  },
  update(view, prev) {
    onViewUpdate(view, prev);
  },
  detach(view) {
    views.delete(view);
    if (spanView === view) {
      spanView = null;
      clearSpanBoxes();
      endStackTimer();
    }
    if (lens?.layer.view === view) hideLens(true);
    if (hit?.view === view) hit = null;
    if (live?.view === view) live = null;
    blockOf = null;
    dropOverlay(view);
  },
});

onPrecisionChange(() => {
  if (!armed) return;
  for (const v of views) v.dom.classList.toggle('pmd-hover-precise', precisionHeld());
  hit = null;
  schedule();
});

settings.subscribe(() => {
  if (!armed) return;
  display?.show(settings.get('hoverSelectKeyDisplay'));
  signature = '';
  syncDisplay();
});

// ─── Listeners ────────────────────────────────────────────────────

function addListeners(): void {
  window.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
  document.addEventListener('pointerleave', onPointerGone, true);
  window.addEventListener('blur', onBlur);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('scroll', onScroll, { capture: true, passive: true });
  window.addEventListener('resize', onResize, { passive: true });
  window.addEventListener('mousedown', onMouseDown, true);
  window.addEventListener('mouseup', onMouseUp, true);
  window.addEventListener('click', onClick, true);
}

function removeListeners(): void {
  window.removeEventListener('pointermove', onPointerMove, { capture: true });
  document.removeEventListener('pointerleave', onPointerGone, true);
  window.removeEventListener('blur', onBlur);
  window.removeEventListener('keydown', onKeyDown, true);
  window.removeEventListener('keyup', onKeyUp, true);
  window.removeEventListener('scroll', onScroll, { capture: true });
  window.removeEventListener('resize', onResize);
  window.removeEventListener('mousedown', onMouseDown, true);
  window.removeEventListener('mouseup', onMouseUp, true);
  window.removeEventListener('click', onClick, true);
  setWheelListening(false);
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
}

/** The wheel listener cannot be passive, since it has to stop the page
 *  scrolling, and a non-passive wheel listener makes the browser wait
 *  for it before every scroll. So it exists only while a span is
 *  pending. */
let wheelListening = false;
function setWheelListening(on: boolean): void {
  if (wheelListening === on) return;
  wheelListening = on;
  if (on) window.addEventListener('wheel', onWheel, { capture: true, passive: false });
  else window.removeEventListener('wheel', onWheel, { capture: true });
}

function schedule(): void {
  if (rafId === 0 && armed) rafId = requestAnimationFrame(frame);
}

function onPointerMove(e: PointerEvent): void {
  if (e.pointerType === 'touch') return;
  const dy = e.clientY - ptr.lastY;
  if (dy > 0.5) ptr.towardBottomAt = e.timeStamp;
  else if (dy < -0.5) ptr.towardTopAt = e.timeStamp;
  ptr.lastY = e.clientY;
  ptr.x = e.clientX;
  ptr.y = e.clientY;
  ptr.target = e.target;
  ptr.has = true;
  if (press && movedBeyond(e.clientX, e.clientY, press.x, press.y, DRAG_START_PX)) becomeDrag();
  if (stackOrigin && movedBeyond(e.clientX, e.clientY, stackOrigin.x, stackOrigin.y, STACK_MOVE_PX)) endStacking();
  schedule();
}

function onPointerGone(e: PointerEvent): void {
  if (e.target !== document && e.target !== document.documentElement) return;
  ptr.has = false;
  schedule();
}

function onBlur(): void {
  flushHead();
  // The key-up of a key held across a focus change never arrives.
  releasePrecision();
}

function onScroll(): void {
  scrollStamp++;
  geometryChanged();
  // After a wheel step the view is brought along on purpose; text
  // moving under the still pointer must not take the far end back.
  if (!wheelHold) schedule();
}

function onResize(): void {
  layoutStamp++;
  geometryChanged();
  hit = null;
  dockedTo = null;
  pillDockedTo = null;
  flushHead();
  if (spanView && hoverStateOf(spanView.state).phase === 'pending') drawSelectionSpan(spanView, false);
  schedule();
}

// ─── Finding what the pointer is over ─────────────────────────────

function viewAtPointer(): EditorView | null {
  if (!ptr.has) return null;
  const t = ptr.target;
  if (!(t instanceof Node)) return null;
  for (const v of views) {
    if (v.dom.contains(t) || v.dom.parentElement === t) return v;
  }
  return null;
}

type Rect = { left: number; top: number; right: number; bottom: number };

interface Hit {
  view: EditorView;
  doc: EditorState['doc'];
  scroll: number;
  layout: number;
  precise: boolean;
  /** The pointed word, or with precision the caret position. */
  from: number;
  to: number;
  rect: Rect;
  /** The pointer is past the end of the line the word is on: the word
   *  is the nearest one, but the pointer is not over it. */
  beyond: boolean;
}
let hit: Hit | null = null;
/** Bumped when text may have moved without a scroll or an edit: a
 *  resize, a zoom, a pane rearranged. */
let layoutStamp = 0;

function unitRect(view: EditorView, from: number, to: number): Rect | null {
  try {
    const a = view.coordsAtPos(from, 1);
    const b = view.coordsAtPos(to, -1);
    if (Math.abs(a.top - b.top) > 2) {
      const first = lineRects(view, from, to)[0];
      return first ? { left: first.left, top: first.top, right: first.right, bottom: first.bottom } : null;
    }
    return { left: a.left, top: Math.min(a.top, b.top), right: b.left, bottom: Math.max(a.bottom, b.bottom) };
  } catch {
    return null;
  }
}

/** The word or punctuation unit next to `u` in its textblock, in the
 *  direction `dir`, passing over the space between. */
function neighbourWord(doc: EditorState['doc'], u: { from: number; to: number }, dir: 1 | -1): Unit | null {
  let from = u.from;
  let to = u.to;
  for (let i = 0; i < 3; i++) {
    const n = dir === 1 ? unitAt(doc, to) : from > 0 ? unitAt(doc, from - 1) : null;
    if (!n) return null;
    // At the edge of the block the lookup clamps to the unit asked from.
    if (dir === 1 ? n.from < to : n.to > from) return null;
    if (n.cls !== 'space' && n.cls !== 'tab') return n;
    from = n.from;
    to = n.to;
  }
  return null;
}

/**
 * The word under the pointer, found by walking along the line from
 * the word it was last over. Asking the browser what is under a point
 * means a hit test of the whole document, about a millisecond on a
 * long file; reading the box of one neighbouring word costs a tenth of
 * that. A glide along a line is therefore answered by reading one or
 * two boxes per word crossed, and the hit test is kept for a jump to
 * another line.
 *
 * Returns undefined when the walk cannot answer (the pointer is on
 * another line, or too far along this one).
 */
function walkFrom(view: EditorView, doc: EditorState['doc'], h: Hit): Hit | undefined {
  if (ptr.y < h.rect.top - SLOP_Y || ptr.y > h.rect.bottom + SLOP_Y) return undefined;
  if (ptr.x >= h.rect.left && ptr.x <= h.rect.right) return h.beyond ? { ...h, beyond: false } : h;
  const dir: 1 | -1 = ptr.x > h.rect.right ? 1 : -1;
  let cur: { from: number; to: number; rect: Rect } = h;
  const lineMid = (h.rect.top + h.rect.bottom) / 2;
  for (let i = 0; i < 14; i++) {
    const n = neighbourWord(doc, cur, dir);
    const r = n ? unitRect(view, n.from, n.to) : null;
    // No further word on this line: the pointer is in the margin past
    // the line's last (or first) word.
    if (!n || !r || lineMid < r.top || lineMid > r.bottom) {
      return { view, doc, scroll: scrollStamp, layout: layoutStamp, precise: false, from: cur.from, to: cur.to, rect: cur.rect, beyond: true };
    }
    const here = dir === 1 ? ptr.x < (cur.rect.right + r.left) / 2 : ptr.x > (cur.rect.left + r.right) / 2;
    if (here) {
      return { view, doc, scroll: scrollStamp, layout: layoutStamp, precise: false, from: cur.from, to: cur.to, rect: cur.rect, beyond: false };
    }
    cur = { from: n.from, to: n.to, rect: r };
    if (dir === 1 ? ptr.x <= r.right : ptr.x >= r.left) {
      return { view, doc, scroll: scrollStamp, layout: layoutStamp, precise: false, from: n.from, to: n.to, rect: r, beyond: false };
    }
  }
  return undefined;
}

/** The textblock under the pointer, from the element the browser
 *  already found for the pointer event. Remembered per element, since
 *  a pointer crosses many lines of one paragraph. */
let blockOf: { el: EventTarget; doc: EditorState['doc']; from: number; to: number } | null = null;

function blockUnderPointer(view: EditorView, doc: EditorState['doc']): { from: number; to: number } | null {
  const t = ptr.target;
  if (!(t instanceof Element) || t === view.dom) return null;
  if (blockOf && blockOf.el === t && blockOf.doc === doc) return blockOf;
  let pos: number;
  try {
    pos = view.posAtDOM(t, 0);
  } catch {
    return null;
  }
  if (pos < 0 || pos > doc.content.size) return null;
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock || $pos.parent.content.size === 0) return null;
  blockOf = { el: t, doc, from: $pos.start(), to: $pos.end() };
  return blockOf;
}

/** The document position under the pointer. The browser's own answer
 *  (`posAtCoords`) hit-tests the whole document, about a millisecond on
 *  a long file; the pointer event already says which paragraph it is
 *  over, and a bisection inside that paragraph finds the character in
 *  a fraction of the time. The hit test remains the fallback. */
function posUnderPointer(view: EditorView, doc: EditorState['doc']): number | null {
  const block = blockUnderPointer(view, doc);
  if (block) {
    const fast = posAtPointIn(view, block.from, block.to, ptr.x, ptr.y);
    if (fast !== null) return fast;
  }
  return view.posAtCoords({ left: ptr.x, top: ptr.y })?.pos ?? null;
}

function hitTest(view: EditorView, doc: EditorState['doc'], precise: boolean): Hit | null {
  const pos = posUnderPointer(view, doc);
  if (pos === null || besideAtom(doc, pos)) return null;
  const at = { pos };
  const stamp = { view, doc, scroll: scrollStamp, layout: layoutStamp, precise, beyond: false };
  if (precise) {
    if (!unitAt(doc, at.pos)) return null;
    let c: { left: number; top: number; bottom: number };
    try {
      c = view.coordsAtPos(at.pos);
    } catch {
      return null;
    }
    if (ptr.y < c.top - SLOP_Y || ptr.y > c.bottom + SLOP_Y || Math.abs(ptr.x - c.left) > SLOP_X * 2) return null;
    return { ...stamp, from: at.pos, to: at.pos, rect: { left: c.left - 1, top: c.top, right: c.left + 1, bottom: c.bottom } };
  }
  const unit = pointedUnit(doc, at.pos);
  if (!unit || unit.cls === 'space' || unit.cls === 'tab') return null;
  const rect = unitRect(view, unit.from, unit.to);
  if (!rect) return null;
  if (ptr.y < rect.top - SLOP_Y || ptr.y > rect.bottom + SLOP_Y) return null;
  const beyond = ptr.x < rect.left - SLOP_X || ptr.x > rect.right + SLOP_X;
  return { ...stamp, from: unit.from, to: unit.to, rect, beyond };
}

/** What the pointer is aiming at: with the precision key held, the
 *  letter edge nearest it; otherwise the nearest word on its line.
 *  Null when the pointer is not on a line of text. A pointer that has
 *  not left the word it was last over, with nothing scrolled or edited
 *  since, is answered from memory with no DOM read at all. */
function resolveHit(view: EditorView): Hit | null {
  const precise = precisionHeld();
  const doc = view.state.doc;
  const h = hit;
  if (
    h &&
    !precise &&
    !h.precise &&
    h.view === view &&
    h.doc === doc &&
    h.scroll === scrollStamp &&
    h.layout === layoutStamp
  ) {
    const walked = walkFrom(view, doc, h);
    if (walked !== undefined) return (hit = walked);
  }
  return (hit = hitTest(view, doc, precise));
}

// ─── The frame ────────────────────────────────────────────────────

let overText = false;

function frame(now: number): void {
  rafId = 0;
  if (!armed) return;
  const under = viewAtPointer();
  const sv = spanView;
  const st = sv ? hoverStateOf(sv.state) : null;
  if (sv && st && st.phase === 'pending') {
    hideLens(false);
    followPointer(sv, st, under);
    if (edgeScroll(sv, under, now)) schedule();
  } else {
    const target = under && under.editable ? resolveHit(under) : null;
    overText = !!target && !target.beyond;
    if (target && !target.beyond) showLens(target);
    else hideLens(false);
  }
  dockDisplay(under ?? sv ?? focusedView());
  syncDisplay();
}

/**
 * The far end as the pointer has it now. While the pointer glides it
 * is ahead of the real selection: the span on screen is drawn from
 * this, and the selection is brought level when the pointer rests or
 * anything is about to read it (`flushHead`). The span is the mode's
 * own drawing, so nothing visible waits for the selection.
 */
let live: { view: EditorView; head: number } | null = null;
let flushTimer = 0;
/** The pointer has rested this long: bring the selection level. */
const FLUSH_REST_MS = 70;

function currentHead(view: EditorView, st: HoverSelectState): number | null {
  return live && live.view === view ? live.head : st.head;
}

function followPointer(view: EditorView, st: HoverSelectState, under: EditorView | null): void {
  const a = st.anchor;
  if (!a) return;
  if (wheelHold) {
    if (!movedBeyond(ptr.x, ptr.y, wheelHold.x, wheelHold.y, WHEEL_HOLD_PX)) return;
    wheelHold = null;
  }
  // A span cannot cross panes: outside its own, the far end stays put.
  if (under !== view || !ptr.has || press) return;
  const precise = precisionHeld();
  let head: number | null = null;
  let wordRect: Rect | null = null;
  if (!precise && !a.exact) {
    const h = resolveHit(view);
    if (h) {
      if (h.from >= a.to) head = h.to;
      else if (h.to <= a.from) head = h.from;
      else head = a.point;
      if (head !== a.point) wordRect = h.rect;
    }
  }
  if (head === null) {
    // Off the text, at a letter edge, or from an exact anchor: the
    // nearest position, as a drag has it.
    let y = ptr.y;
    const scroller = scrollerOf(view);
    if (scroller) {
      const r = scroller.getBoundingClientRect();
      y = Math.max(r.top + 1, Math.min(r.bottom - 1, y));
    }
    const at = view.posAtCoords({ left: ptr.x, top: y });
    if (!at) return;
    head = headForPointer(view.state.doc, a, at.pos, precise);
  }
  if (head === currentHead(view, st)) return;
  live = { view, head };
  const want = spanFor(a, head);
  const from = Math.min(want.anchor, want.head);
  const to = Math.max(want.anchor, want.head);
  const forward = want.head >= want.anchor;
  if (!wordRect || !extendSpanOnLine(view, from, to, forward, wordRect)) drawSpan(view, from, to, forward, true);
  window.clearTimeout(flushTimer);
  flushTimer = window.setTimeout(flushHead, FLUSH_REST_MS);
}

/** Make the real selection the span on screen. Cheap to call when
 *  there is nothing to do, and called before anything reads the
 *  selection: a key, the wheel, a click, a commit. */
function flushHead(): void {
  window.clearTimeout(flushTimer);
  flushTimer = 0;
  const l = live;
  live = null;
  if (!l || !views.has(l.view)) return;
  const st = hoverStateOf(l.view.state);
  if (st.phase !== 'pending' || st.head === l.head) return;
  setHead(l.view, st, l.head);
}

function setHead(view: EditorView, st: HoverSelectState, head: number): void {
  if (!st.anchor) return;
  const want = spanFor(st.anchor, head);
  const doc = view.state.doc;
  const sel = TextSelection.between(doc.resolve(want.anchor), doc.resolve(want.head));
  view.dispatch(withHoverMeta(view.state.tr.setSelection(sel), { type: 'head', head }));
}

function edgeScroll(view: EditorView, under: EditorView | null, now: number): boolean {
  if (wheelHold || under !== view || !ptr.has) return false;
  const scroller = scrollerOf(view);
  if (!scroller) return false;
  const r = scroller.getBoundingClientRect();
  const dy = edgeAutoscrollDelta(r.top, r.bottom, ptr.y);
  if (dy === 0) return false;
  const intent = dy > 0 ? ptr.towardBottomAt : ptr.towardTopAt;
  if (now - intent > EDGE_INTENT_MS) return false;
  const before = scroller.scrollTop;
  scroller.scrollTop = before + dy;
  return scroller.scrollTop !== before;
}

const scrollers = new WeakMap<EditorView, HTMLElement | null>();

function scrollerOf(view: EditorView): HTMLElement | null {
  const known = scrollers.get(view);
  // The pane's DOM can be re-parented; a remembered scroller is good
  // only while it still contains the view.
  if (known && known.contains(view.dom)) return known;
  let cur: HTMLElement | null = view.dom.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const oy = getComputedStyle(cur).overflowY;
    if (oy === 'auto' || oy === 'scroll') break;
    cur = cur.parentElement;
  }
  const found = cur && cur !== document.body && cur !== document.documentElement ? cur : null;
  scrollers.set(view, found);
  return found;
}

function focusedView(): EditorView | null {
  for (const v of views) if (v.hasFocus()) return v;
  return null;
}

// ─── The lens ─────────────────────────────────────────────────────

let lens: { layer: OverlayLayer; el: HTMLDivElement; shown: boolean } | null = null;

function showLens(h: Hit): void {
  const layer = overlayFor(h.view);
  if (!lens || lens.layer !== layer || !lens.el.isConnected) {
    lens?.el.remove();
    lens = { layer, el: layer.make('pmd-hover-lens'), shown: false };
  }
  const f = layer.frame();
  const pad = h.precise ? { x: 0, y: 1 } : { x: 3, y: 1 };
  const box = layer.toLocal(f, {
    left: h.rect.left - pad.x * f.scale,
    top: h.rect.top - pad.y * f.scale,
    right: h.rect.right + pad.x * f.scale,
    bottom: h.rect.bottom + pad.y * f.scale,
  });
  lens.el.classList.toggle('is-caret', h.precise);
  const wasShown = lens.shown;
  placeBox(lens.el, box, wasShown ? LENS_MS : 0);
  if (!wasShown) {
    lens.shown = true;
    lens.el.classList.add('is-on');
    popIn(lens.el, 90);
  }
}

function hideLens(remove: boolean): void {
  if (!lens) return;
  if (remove) {
    lens.el.remove();
    lens = null;
    return;
  }
  if (!lens.shown) return;
  lens.shown = false;
  lens.el.classList.remove('is-on');
}

// ─── The span ─────────────────────────────────────────────────────

interface SpanLine {
  el: HTMLDivElement;
  box: Box;
}
/** The pending span's bars, keyed by the line's top in layer
 *  coordinates (stable while the text does not reflow), plus what they
 *  were drawn for. */
const spanBoxes = new Map<number, SpanLine>();
let spanLayer: OverlayLayer | null = null;
let spanDrawn: { from: number; to: number; forward: boolean; doc: EditorState['doc']; layout: number } | null = null;

function clearSpanBoxes(): void {
  for (const line of spanBoxes.values()) line.el.remove();
  spanBoxes.clear();
  spanLayer = null;
  spanDrawn = null;
}

/**
 * Extend the drawn span to a far end on the line it already ends on,
 * from the far word's box alone. Moving along a line is the common
 * case, and here it costs no measurement of the span at all: one bar
 * gets a new edge. False when the far end is on another line or the
 * span turned around, which needs the full drawing.
 */
function extendSpanOnLine(view: EditorView, from: number, to: number, forward: boolean, wordRect: Rect): boolean {
  const d = spanDrawn;
  const layer = spanLayer;
  if (!d || !layer || layer.view !== view || d.forward !== forward || d.doc !== view.state.doc || d.layout !== layoutStamp) return false;
  // The fixed end must not have moved.
  if (forward ? d.from !== from : d.to !== to) return false;
  const f = layer.frame();
  const w = layer.toLocal(f, wordRect);
  const mid = w.top + w.height / 2;
  let line: SpanLine | null = null;
  let edgeKey = forward ? -Infinity : Infinity;
  for (const [key, l] of spanBoxes) {
    if (forward ? key > edgeKey : key < edgeKey) {
      edgeKey = key;
      line = l;
    }
  }
  if (!line || mid < line.box.top || mid > line.box.top + line.box.height) return false;
  const b = line.box;
  const next: Box = forward
    ? { left: b.left, top: b.top, width: w.left + w.width + 1 - b.left, height: b.height }
    : { left: w.left - 1, top: b.top, width: b.left + b.width - (w.left - 1), height: b.height };
  if (next.width <= 0) return false;
  line.box = next;
  placeBox(line.el, next, SPAN_MS);
  spanDrawn = { ...d, from, to };
  return true;
}

/** Draw a pending span as one bar per line. A bar that already
 *  exists glides to its new extent; a line the span has just reached
 *  grows from the side the span came from. */
function drawSpan(view: EditorView, from: number, to: number, forward: boolean, animate: boolean): void {
  const layer = overlayFor(view);
  if (spanLayer !== layer) {
    clearSpanBoxes();
    spanLayer = layer;
  }
  const rects = lineRects(view, from, to);
  const f = layer.frame();
  const seen = new Set<number>();
  for (const r of rects) {
    const box = layer.toLocal(f, { left: r.left - 1, top: r.top, right: r.right + 1, bottom: r.bottom });
    const key = Math.round(box.top);
    seen.add(key);
    const line = spanBoxes.get(key);
    if (!line) {
      const el = layer.make('pmd-hover-span');
      spanBoxes.set(key, { el, box });
      if (animate) {
        const seed: Box = { left: forward ? box.left : box.left + box.width, top: box.top, width: 0.01, height: box.height };
        placeBox(el, seed);
        placeBox(el, box, SPAN_MS);
      } else {
        placeBox(el, box);
      }
    } else {
      line.box = box;
      placeBox(line.el, box, animate ? SPAN_MS : 0);
    }
  }
  for (const [key, line] of spanBoxes) {
    if (seen.has(key)) continue;
    spanBoxes.delete(key);
    if (animate) fadeOutAndRemove(line.el, 60);
    else line.el.remove();
  }
  spanDrawn = { from, to, forward, doc: view.state.doc, layout: layoutStamp };
}

/** Draw the span the selection holds. */
function drawSelectionSpan(view: EditorView, animate: boolean): void {
  const sel = view.state.selection;
  drawSpan(view, sel.from, sel.to, sel.head >= sel.anchor, animate);
}

/** Leave a brief mark of the format on the span just committed, where
 *  the eyes already are. */
function inkSpan(view: EditorView, from: number, to: number, tone: string): void {
  if (motionReduced()) return;
  const layer = overlayFor(view);
  const f = layer.frame();
  for (const r of lineRects(view, from, to)) {
    const el = layer.make(`pmd-hover-ink is-${tone}`);
    placeBox(el, layer.toLocal(f, { left: r.left - 1, top: r.top, right: r.right + 1, bottom: r.bottom }));
    el.addEventListener('animationend', () => el.remove(), { once: true });
    window.setTimeout(() => el.remove(), 700);
  }
}

function onViewUpdate(view: EditorView, prev: EditorState): void {
  if (!armed) return;
  const st = hoverStateOf(view.state);
  const was = hoverStateOf(prev);
  const docChanged = view.state.doc !== prev.doc;
  if (docChanged) {
    hit = null;
    blocksCache = null;
    geometryChanged();
    // Positions moved under a far end the selection has not caught up
    // with; the next frame places it again from the pointer.
    if (live && live.view === view) live = null;
    schedule();
  }
  if (st === was && view !== spanView) return;
  if (st.phase === 'pending') {
    spanView = view;
    view.dom.classList.add('pmd-hover-pending');
    setWheelListening(true);
    const ahead = live && live.view === view;
    if (!ahead && (was.phase !== 'pending' || docChanged || !view.state.selection.eq(prev.selection))) {
      drawSelectionSpan(view, was.phase === 'pending' && !docChanged);
    }
  } else if (was.phase === 'pending') {
    view.dom.classList.remove('pmd-hover-pending');
    setWheelListening(false);
    clearSpanBoxes();
    window.clearTimeout(flushTimer);
    live = null;
    wheelHold = null;
    press = null;
    resetPrecisionLatch();
    reader.reset();
    if (st.phase === 'idle' && spanView === view) spanView = null;
    if (st.lostAnchor) announce('Span dropped: its text was deleted');
    schedule();
  } else if (was.phase === 'stacking' && st.phase === 'idle') {
    if (spanView === view) spanView = null;
    endStackTimer();
  }
  syncDisplay();
}

// ─── Keys ─────────────────────────────────────────────────────────

/** Whether keys should be left alone because the user is in some other
 *  text field or a dialog. */
function keysBelongElsewhere(): boolean {
  const a = document.activeElement;
  if (!a || a === document.body || a === document.documentElement) return false;
  for (const v of views) if (v.dom.contains(a)) return false;
  return true;
}

function consume(e: Event): void {
  e.preventDefault();
  e.stopPropagation();
}

function onKeyDown(e: KeyboardEvent): void {
  if (!armed) return;
  // Whatever this key does, it must see the span as it is on screen.
  flushHead();
  if (e.isComposing || keysBelongElsewhere()) return;
  const slots = currentSlots();
  const k = keyLike(e);
  const slot = slotOf(slots, k);
  if (slot === SLOT_PRECISION) {
    consume(e);
    // Auto-repeat of a held key is not a second press.
    if (e.repeat) return;
    precisionKeyDown();
    display?.press(0);
    return;
  }
  if (slot > 0) {
    consume(e);
    if (e.repeat) return;
    display?.press(slot);
    onFormatKey(slot as FormatSlot);
    return;
  }
  const sv = spanView;
  const phase = sv ? hoverStateOf(sv.state).phase : 'idle';
  if (e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && phase !== 'idle') {
    consume(e);
    if (phase === 'pending') dropSpan(true);
    else endStacking();
    return;
  }
  if (phase === 'stacking' && !isModifierKey(e)) endStacking();
  if (isTypingKey(k) && typingLocked(slots, phase === 'pending')) {
    consume(e);
    flashPill();
  }
}

function onKeyUp(e: KeyboardEvent): void {
  if (!armed) return;
  const slot = currentSlots()[SLOT_PRECISION];
  if (slot && releasesSlot(e, slot) && !settings.get('precisionKeyLatches')) precisionKeyUp();
}

function isModifierKey(e: KeyboardEvent): boolean {
  return e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta';
}

function onFormatKey(slot: FormatSlot): void {
  const sv = spanView;
  const st = sv ? hoverStateOf(sv.state) : null;
  if (sv && st && st.phase === 'pending') {
    commit(sv, slot);
    return;
  }
  if (sv && st && st.phase === 'stacking' && st.lastSpan) {
    restack(sv, st.lastSpan, slot);
    return;
  }
  // A selection made any other way takes one press, as it always has.
  const focused = focusedView();
  if (focused && focused.editable && hasSelection(focused)) {
    deps?.buildCommand(FORMAT[slot].id)(focused.state, focused.dispatch, focused);
    return;
  }
  const under = viewAtPointer();
  const target = under && under.editable ? resolveHit(under) : null;
  if (!under || !target || target.beyond) {
    display?.refuse();
    return;
  }
  start(under, target.from);
}

function hasSelection(view: EditorView): boolean {
  if (!view.state.selection.empty) return true;
  const shadow = getSimilarSelectionState(view.state);
  return !!shadow && shadow.matches.length > 0;
}

function start(view: EditorView, pos: number): void {
  const doc = view.state.doc;
  const anchor = anchorAt(doc, pos, precisionHeld());
  if (!anchor) {
    display?.refuse();
    return;
  }
  const cur = view.state.selection;
  const want = spanFor(anchor, anchor.point);
  const sel = TextSelection.between(doc.resolve(want.anchor), doc.resolve(want.head));
  endStacking();
  spanView = view;
  hideLens(false);
  view.dispatch(
    withHoverMeta(view.state.tr.setSelection(sel), {
      type: 'start',
      anchor,
      head: anchor.point,
      before: { anchor: cur.anchor, head: cur.head },
    }),
  );
  if (!view.hasFocus()) view.focus();
  announce('Span started');
}

/** Run a format command on the current selection and collapse the
 *  selection to the span's trailing edge in the same transaction, so
 *  the commit is one undo step and the result is visible at once. */
function runAndCollapse(view: EditorView, slot: FormatSlot, span: { from: number; to: number }): boolean {
  let captured: Transaction | null = null;
  const ok = deps?.buildCommand(FORMAT[slot].id)(view.state, (t) => {
    captured = t;
  }, view);
  const tr = captured as Transaction | null;
  if (!ok || !tr) return false;
  const end = Math.min(tr.doc.content.size, tr.mapping.map(span.to, -1));
  tr.setSelection(TextSelection.near(tr.doc.resolve(end), -1));
  view.dispatch(withHoverMeta(tr, { type: 'commit', span }));
  return true;
}

function commit(view: EditorView, slot: FormatSlot): void {
  const sel = view.state.selection;
  const span = { from: sel.from, to: sel.to };
  if (sel.empty) {
    dropSpan(true);
    display?.refuse();
    return;
  }
  const words = countWords(view.state.doc, span.from, span.to);
  if (!runAndCollapse(view, slot, span)) {
    dropSpan(true);
    display?.refuse();
    return;
  }
  inkSpan(view, span.from, span.to, FORMAT[slot].tone);
  stackApplied = new Set([slot]);
  beginStackTimer();
  announce(`${FORMAT[slot].past} ${words} ${words === 1 ? 'word' : 'words'}`);
}

function restack(view: EditorView, span: { from: number; to: number }, slot: FormatSlot): void {
  const doc = view.state.doc;
  const sel = TextSelection.between(doc.resolve(span.from), doc.resolve(span.to));
  // Selection-only, so it adds no undo step of its own; tagged, so the
  // plugin does not read it as the user selecting something else.
  view.dispatch(withHoverMeta(view.state.tr.setSelection(sel), { type: 'commit', span }));
  if (!runAndCollapse(view, slot, span)) {
    endStacking();
    return;
  }
  inkSpan(view, span.from, span.to, FORMAT[slot].tone);
  stackApplied.add(slot);
  beginStackTimer();
  announce(FORMAT[slot].past);
}

function beginStackTimer(): void {
  endStackTimer();
  const ms = Math.max(0, settings.get('hoverSelectStackSeconds')) * 1000;
  if (ms === 0) {
    endStacking();
    return;
  }
  stackOrigin = { x: ptr.x, y: ptr.y };
  stackTimer = window.setTimeout(endStacking, ms);
}

function endStackTimer(): void {
  window.clearTimeout(stackTimer);
  stackTimer = 0;
  stackOrigin = null;
}

function endStacking(): void {
  endStackTimer();
  stackApplied = new Set();
  const sv = spanView;
  if (sv && hoverStateOf(sv.state).phase === 'stacking') {
    sv.dispatch(withHoverMeta(sv.state.tr, { type: 'idle' }));
  }
  syncDisplay();
}

/** End a pending span without formatting. `restore` puts the caret
 *  back where it was before the first press. */
function dropSpan(restore: boolean): void {
  flushHead();
  endStackTimer();
  const sv = spanView;
  if (!sv) return;
  const st = hoverStateOf(sv.state);
  if (st.phase === 'idle') return;
  let tr = sv.state.tr;
  if (restore && st.phase === 'pending' && st.before) {
    const doc = sv.state.doc;
    const size = doc.content.size;
    const a = Math.max(0, Math.min(size, st.before.anchor));
    const h = Math.max(0, Math.min(size, st.before.head));
    tr = tr.setSelection(TextSelection.between(doc.resolve(a), doc.resolve(h)));
  }
  sv.dispatch(withHoverMeta(tr, { type: 'idle' }));
}

// ─── The wheel ────────────────────────────────────────────────────

let blocksCache: { doc: EditorState['doc']; from: number; to: number; blocks: TextBlock[] } | null = null;

function onWheel(e: WheelEvent): void {
  const sv = spanView;
  if (!armed || !sv) return;
  flushHead();
  const st = hoverStateOf(sv.state);
  if (st.phase !== 'pending' || !st.anchor || st.head === null) return;
  // Over the navigation pane, the ribbon or a scrollbar the wheel
  // scrolls as usual.
  if (!(e.target instanceof Node) || !sv.dom.contains(e.target)) return;
  const steps = reader.read(
    {
      deltaY: e.deltaY,
      deltaX: e.deltaX,
      deltaMode: e.deltaMode,
      wheelDeltaY: (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY,
      ctrlKey: e.ctrlKey || e.metaKey,
      timeStamp: e.timeStamp,
    },
    { mode: settings.get('hoverSelectWheel'), stepSize: settings.get('hoverSelectWheelStep') },
  );
  if (steps === null) return;
  consume(e);
  if (steps === 0) return;
  const doc = sv.state.doc;
  const bounds = stepBounds(doc, st.anchor.point);
  if (!bounds) return;
  if (!blocksCache || blocksCache.doc !== doc || blocksCache.from !== bounds.from || blocksCache.to !== bounds.to) {
    blocksCache = { doc, ...bounds, blocks: textBlocksIn(doc, bounds.from, bounds.to) };
  }
  const dir = steps > 0 ? 1 : -1;
  let head = st.head;
  let stopped = false;
  for (let i = 0; i < Math.abs(steps); i++) {
    const r = wheelStep(blocksCache.blocks, st.anchor, head, dir, precisionHeld(), bounds);
    if (!r.moved) {
      stopped = true;
      break;
    }
    head = r.head;
  }
  if (stopped && head === st.head) {
    display?.refuse();
    return;
  }
  wheelHold = { x: ptr.x, y: ptr.y };
  setHead(sv, st, head);
  keepInView(sv, head);
}

/** The page cannot scroll under the wheel while a span is pending, so
 *  the view follows the far end: within three lines of the top or
 *  bottom, it is brought a third of the way in. */
function keepInView(view: EditorView, head: number): void {
  const scroller = scrollerOf(view);
  if (!scroller) return;
  let c: { top: number; bottom: number };
  try {
    c = view.coordsAtPos(head);
  } catch {
    return;
  }
  const r = scroller.getBoundingClientRect();
  const line = Math.max(12, c.bottom - c.top);
  let dy = 0;
  if (c.bottom > r.bottom - 3 * line) dy = c.top - (r.top + (r.height * 2) / 3);
  else if (c.top < r.top + 3 * line) dy = c.top - (r.top + r.height / 3);
  if (Math.abs(dy) < 1) return;
  scroller.scrollBy({ top: dy, behavior: motionReduced() ? 'auto' : 'smooth' });
}

// ─── Clicks while a span is pending ───────────────────────────────

function pendingViewFor(e: MouseEvent): EditorView | null {
  const sv = spanView;
  if (!armed || !sv || e.button !== 0) return null;
  if (hoverStateOf(sv.state).phase !== 'pending') return null;
  if (!(e.target instanceof Node) || !sv.dom.contains(e.target)) return null;
  return sv;
}

function onMouseDown(e: MouseEvent): void {
  if (armed) flushHead();
  const sv = pendingViewFor(e);
  if (!sv) return;
  // A tap on a tap-to-click trackpad must not throw the span away: the
  // press is held back until it proves to be a drag.
  consume(e);
  press = { x: e.clientX, y: e.clientY, view: sv };
}

function onMouseUp(e: MouseEvent): void {
  if (!press) return;
  consume(e);
  press = null;
  // The far end goes to where the tap landed, which is where the
  // pointer is.
  wheelHold = null;
  schedule();
}

function onClick(e: MouseEvent): void {
  if (pendingViewFor(e)) consume(e);
}

/** A press that moved is a deliberate drag: the span is dropped and an
 *  ordinary drag selection starts from where the button went down. */
function becomeDrag(): void {
  const p = press;
  press = null;
  if (!p) return;
  const at = p.view.posAtCoords({ left: p.x, top: p.y });
  dropSpan(false);
  if (at) startDragSelection(p.view, at.pos);
}

// ─── Cursor, pill, key display ────────────────────────────────────

function cursorUri(precise: boolean, accent: string): string {
  // An I-beam, so the exact column is still readable, with the mode's
  // mark beside it: a filled dot for whole words, a split bar for
  // letters.
  const mark = precise
    ? `<path d="M15 9v10M12.5 9h5M12.5 19h5" stroke="${accent}" stroke-width="1.6" stroke-linecap="round" fill="none"/>`
    : `<circle cx="16" cy="14" r="3.2" fill="${accent}" stroke="white" stroke-width="1"/>`;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="28" viewBox="0 0 24 28">` +
    `<path d="M5 5h2.5M9.5 5H12M8.5 5.5v17M5 23h2.5M9.5 23H12" stroke="white" stroke-width="3" stroke-linecap="round" fill="none"/>` +
    `<path d="M5 5h2.5M9.5 5H12M8.5 5.5v17M5 23h2.5M9.5 23H12" stroke="black" stroke-width="1.2" stroke-linecap="round" fill="none"/>` +
    mark +
    `</svg>`;
  return `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}") 8 14, text`;
}

function refreshCursor(): void {
  const root = document.documentElement;
  const accent = getComputedStyle(root).getPropertyValue('--pmd-c-accent').trim() || 'currentColor';
  root.style.setProperty('--pmd-hover-cursor', cursorUri(false, accent));
  root.style.setProperty('--pmd-hover-cursor-precise', cursorUri(true, accent));
}

function showPill(on: boolean): void {
  pill?.remove();
  pill = null;
  pillEcho = null;
  pillDockedTo = null;
  if (!on) return;
  pill = document.createElement('div');
  pill.className = 'pmd-mode-pill pmd-hover-pill';
  const dot = document.createElement('span');
  dot.className = 'pmd-mode-pill-dot';
  const name = document.createElement('span');
  name.textContent = 'Hover select';
  pillEcho = document.createElement('span');
  pillEcho.className = 'pmd-mode-pill-note';
  const gear = document.createElement('button');
  gear.type = 'button';
  gear.title = 'Hover select settings';
  gear.setAttribute('aria-label', 'Hover select settings');
  gear.textContent = '⚙';
  gear.addEventListener('click', () => deps?.openSettings?.());
  const off = document.createElement('button');
  off.type = 'button';
  off.title = 'Turn hover select off';
  off.setAttribute('aria-label', 'Turn hover select off');
  off.textContent = '✕';
  off.addEventListener('click', () => setHoverSelectArmed(false));
  pill.append(dot, name, pillEcho, gear, off);
  document.body.appendChild(pill);
}

let pillDockedTo: HTMLElement | null = null;
function dockPill(host: HTMLElement | null): void {
  if (!pill || !host || host === pillDockedTo) return;
  pillDockedTo = host;
  const r = host.getBoundingClientRect();
  pill.style.left = `${Math.round(r.left + r.width / 2)}px`;
  pill.style.top = `${Math.round(r.top) + 8}px`;
}

/** A swallowed key: show where it went. */
function flashPill(): void {
  if (!pill || motionReduced()) return;
  pill.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.06)' }, { transform: 'scale(1)' }], { duration: 160, easing: 'ease-out' });
}

function announce(text: string): void {
  display?.announce(text);
}

let dockedTo: HTMLElement | null = null;
function dockDisplay(view: EditorView | null): void {
  if (!display || !view) return;
  const host = scrollerOf(view) ?? view.dom.parentElement;
  if (host === dockedTo) return;
  dockedTo = host;
  display.dock(host);
  dockPill(host);
}

let signature = '';

function syncDisplay(): void {
  if (!armed || !display) return;
  const slots = currentSlots();
  const sv = spanView;
  const phase = sv ? hoverStateOf(sv.state).phase : 'idle';
  const precise = precisionHeld();
  const locked = typingLocked(slots, false);
  const focused = focusedView();
  const selected = phase === 'idle' && !!focused && hasSelection(focused);
  const sig = `${phase}|${precise}|${overText}|${selected}|${[...stackApplied].join('')}|${slots.map((s) => s.label).join(',')}|${settings.get('hoverSelectWheel')}|${settings.get('precisionKeyLatches')}`;
  if (sig === signature) return;
  signature = sig;

  if (pillEcho) {
    pillEcho.textContent = locked || phase === 'pending' ? 'Typing off' : '';
    pillEcho.classList.toggle('is-warn', locked || phase === 'pending');
  }

  const hl = deps?.highlightCss?.() ?? null;
  const caps: KeyCapModel[] = [
    {
      key: slots[0]!.label,
      action: settings.get('precisionKeyLatches') ? (precise ? 'Letters: on' : 'Letters') : 'Hold: letters',
      state: precise ? 'lit' : 'normal',
      tone: 'precision',
    },
  ];
  for (const s of [1, 2, 3] as const) {
    const f = FORMAT[s];
    const formats = phase !== 'idle' || selected;
    const dim = phase === 'idle' && !selected && !overText;
    caps.push({
      key: slots[s]!.label,
      action: formats ? f.name : 'Start',
      state: stackApplied.has(s) ? 'done' : dim ? 'dim' : 'normal',
      tone: formats ? f.tone : 'plain',
      swatch: formats && s === 3 ? hl : null,
    });
  }
  const wheelOn = settings.get('hoverSelectWheel') !== 'off';
  display.update({
    title: 'Hover select',
    caps,
    chip: phase === 'pending' && wheelOn ? (precise ? 'Wheel: 1 letter' : 'Wheel: 1 word') : undefined,
    hint:
      phase === 'pending'
        ? 'Glide or roll to the last word, then press a format. Esc drops the span.'
        : phase === 'stacking'
          ? 'Press another format to add it to the same words.'
          : selected
            ? 'A format key applies to the selection.'
            : overText
              ? 'Press a key to start a span on this word.'
              : 'Point at text.',
  });
}
