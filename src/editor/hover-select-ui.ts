/**
 * Hover select: selecting and formatting without pressing a pointer
 * button. While the mode is armed the pointer only hovers. A format
 * key starts a span at the word under the pointer, the pointer glides
 * (or the wheel rolls) to the last word, and a second format key
 * applies that format from one to the other. Around that: a held
 * chunk key moves the far end a phrase at a time, a held acronym key
 * puts the format on the first letter of each word only, a rest of the
 * pointer can stand in for the second press, and a wheel notch straight
 * after a format moves the end of the span that was just formatted.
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
import type { Node as PMNode } from 'prosemirror-model';
import { TextSelection, type Command, type EditorState, type Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { settings } from './settings.js';
import { armingMode, registerArmedMode } from './armed-modes.js';
import { noteHoverSelectArmed } from './text-width.js';
import {
  DRAG_START_PX,
  SLOT_PRECISION,
  STACK_MOVE_PX,
  WHEEL_HOLD_PX,
  WheelReader,
  anchorAt,
  chunkHeadFor,
  chunkModel,
  countWords,
  headForPointer,
  headOnAnchor,
  isTypingKey,
  movedBeyond,
  ordinaryKeyIsAimed,
  pointerAimFor,
  releaseApplies,
  slowAimX,
  spanFor,
  typingLocked,
  restsOnBoundary,
  wheelStep,
  AIM_GAIN,
  type AimOrigin,
  type ChunkModel,
  type FormatSlot,
  type KeyLike,
  type PointerAim,
  type SlotKey,
  type StepUnit,
} from './hover-select-core.js';
import { currentSlots, keyCapLabel, keyLike, releasesSlot } from './hover-select-keys.js';
import { slotOf } from './hover-select-core.js';
import { hoverStateOf, setHoverViewHooks, withHoverMeta, type HoverSelectState } from './hover-select-plugin.js';
import { formatDirection, refusalText, reportAcronymFormat, reportFormat } from './format-report.js';
import { blocksAround, changedRanges, markDiff, restoreMarks } from './mark-diff.js';
import { ModeKeyDisplay, type KeyCapModel } from './mode-key-display.js';
import { tallyKey, tallyNotches, tallyNudge, tallyRows, tallySpan } from './mode-stats.js';
import { PrecisionLoupe } from './precision-loupe.js';
import {
  SpanPainter,
  charRectAfter,
  dropOverlay,
  geometryChanged,
  inkRange,
  lineRects,
  motionReduced,
  onContentReflow,
  overlayFor,
  placeBox,
  type Box,
  popIn,
  posAtPointIn,
  type OverlayLayer,
} from './mode-overlay.js';
import {
  acronymHeld,
  acronymKeyDown,
  acronymKeyUp,
  chunkHeld,
  chunkKeyDown,
  chunkKeyUp,
  onPrecisionChange,
  precisionHeld,
  precisionKeyDown,
  precisionKeyUp,
  releasePrecision,
  resetAcronymLatch,
  resetPrecisionLatch,
} from './precision-key.js';
import {
  FMT_EMPHASIS,
  FMT_HIGHLIGHT,
  FMT_UNDERLINE,
  besideAtom,
  pointedUnit,
  stepBounds,
  textBlocksIn,
  unitAt,
  type TextBlock,
  type Unit,
} from './text-units.js';
import { setTextEntry } from './typing-surface.js';
import { acronymRangesFor, commandLabelFor, ribbonCommandForKey, ribbonKeyStringFor } from './ribbon-commands.js';
import { edgeAutoscrollDelta, startDragSelection } from './word-selection-plugin.js';
import { getSimilarSelectionState } from './similar-selection-plugin.js';

export type HoverFormatCommand = 'applyUnderline' | 'applyEmphasis' | 'applyHighlight';

export interface HoverSelectDeps {
  /** The ribbon command for a format, bound to the app's context. */
  buildCommand(id: HoverFormatCommand): Command;
  /** The command that puts a format on the acronym letters of the
   *  selection. Highlight's obeys "Highlight underlined text only". */
  buildAcronymCommand(format: 'underline' | 'emphasis' | 'highlight'): Command;
  /** The active highlight color as CSS, for the key cap's swatch. */
  highlightCss?: () => string | null;
  /** Open Settings, for the bar's settings button. */
  openSettings?: () => void;
  /** Any ribbon command by id, bound to the app's context, for the
   *  ordinary formatting keys the mode aims at the pointer. */
  buildCommandById?: (id: string) => Command | null;
}

const FORMAT: Record<
  FormatSlot,
  { id: HoverFormatCommand; name: string; past: string; tone: 'underline' | 'emphasis' | 'highlight'; bit: number }
> = {
  1: { id: 'applyUnderline', name: 'Underline', past: 'Underlined', tone: 'underline', bit: FMT_UNDERLINE },
  2: { id: 'applyEmphasis', name: 'Emphasis', past: 'Emphasized', tone: 'emphasis', bit: FMT_EMPHASIS },
  3: { id: 'applyHighlight', name: 'Highlight', past: 'Highlighted', tone: 'highlight', bit: FMT_HIGHLIGHT },
};

/** One format applied to a span: which, and whether to the whole of it
 *  or to its acronym letters. */
interface Applied {
  slot: FormatSlot;
  acronym: boolean;
}

const appliedKey = (a: Applied): string => `${a.slot}${a.acronym ? 'a' : ''}`;

function commandFor(a: Applied): Command | undefined {
  return a.acronym ? deps?.buildAcronymCommand(FORMAT[a.slot].tone) : deps?.buildCommand(FORMAT[a.slot].id);
}

/** Whether a key or chord, in the ribbon's key-string form, types a
 *  character when nothing takes it first. */
function chordTypes(chord: string): boolean {
  const parts = chord.split('-');
  if (parts.includes('Mod') || parts.includes('Alt')) return false;
  const main = parts[parts.length - 1] ?? '';
  return main.length === 1 || main === 'Space' || main === 'Enter';
}

/** How long the lens takes to settle on a new word. Short enough that
 *  it never trails the pointer by a visible distance; long enough to
 *  read as motion, not a jump. */
const LENS_MS = 85;
/** A lens shown again within this long of being taken away glides on
 *  from where it was. About the length of its wait and fade-out
 *  (style.css), so one that has gone from sight arrives in place
 *  instead. */
const LENS_BACK_MS = 150;
/** The share of the time since the lens last changed word that its
 *  next glide may take. */
const LENS_PACE = 0.6;
/** A glide shorter than this is not worth a frame: the lens is put on
 *  the word at once. */
const LENS_MIN_MS = 14;
/** The fade-in of a lens arriving from nothing. */
const LENS_IN_MS = 60;
/** The pointer counts as over a word this far outside its box, so the
 *  gaps between words and lines are not dead zones. */
const SLOP_X = 14;
const SLOP_Y = 7;
/** With nothing pending, the pointer has left a line this far outside
 *  the word it was over. */
const LINE_SLOP_IDLE = 3;
/** The line a pending span's far end is on is taller to the pointer by
 *  this share of its height, above and below: the next word wanted is
 *  usually on the same line. The lines beside it keep most of their
 *  own height, so they stay easy to reach. */
const LINE_HOLD = 0.4;
/** How far into the next word the pointer goes before the word
 *  changes, as a share of the line's height, for each strength of the
 *  "Steadier word outline" setting. */
const GRIP = { off: 0, light: 0.22, firm: 0.45 } as const;
/** Added to that while a pending span's far end rests where spans tend
 *  to end. */
const BOUNDARY_GRIP = 0.35;
/** A hold never takes more than this share of the next word. */
const GRIP_MAX_SHARE = 1 / 3;
/** A dwell survives the pointer drifting this far. */
const DWELL_MOVE_PX = 5;
/** The dwell ring appears only after this long, so a glide that merely
 *  slows does not flash one. */
const DWELL_GRACE_MS = 140;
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

// ─── Slower aim ───────────────────────────────────────────────────

const loupe = new PrecisionLoupe();
/** Where slower aim began or was last re-centred; null while it is off. */
let aimOrigin: AimOrigin | null = null;

function slowAim(): boolean {
  return precisionHeld() && settings.get('precisionMagnifier') === 'slow';
}

/** The x the pointer stands for when looking for a letter edge. With
 *  the precision key on and slower aim chosen it moves a third as far
 *  as the pointer; otherwise it is the pointer's own. Up and down is
 *  always the pointer's own, so the next line is no further away. */
function aimX(): number {
  if (!slowAim()) return ptr.x;
  aimOrigin ??= { docX: ptr.x, ptrX: ptr.x };
  return slowAimX(aimOrigin, ptr.x);
}

/** The view holding a pending or just-committed span. */
let spanView: EditorView | null = null;
let wheelHold: { x: number; y: number } | null = null;
let stackTimer = 0;
let stackOrigin: { x: number; y: number } | null = null;
let stackApplied = new Set<FormatSlot>();
let press: { x: number; y: number; view: EditorView } | null = null;
const reader = new WheelReader();

let display: ModeKeyDisplay | null = null;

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
    display ??= new ModeKeyDisplay('pmd-keydisplay-hover', {
      onClose: () => setHoverSelectArmed(false),
      closeLabel: 'Turn hover select off',
      onSettings: () => deps?.openSettings?.(),
      settingsLabel: 'Hover select settings',
      tally: tallyRows,
    });
    display.setCapsVisible(settings.get('hoverSelectKeyDisplay'));
    display.setTallyVisible(settings.get('dragFreeTally'));
    display.show(true);
    display.announce('Hover select on');
    syncTextEntry();
    schedule();
  } else {
    dropSpan(false);
    endStacking();
    armed = false;
    syncTextEntry();
    removeListeners();
    hideLens(true);
    for (const v of views) {
      v.dom.classList.remove('pmd-hover-armed', 'pmd-hover-precise', 'pmd-mode-span-on');
    }
    releasePrecision();
    resetPrecisionLatch();
    resetAcronymLatch();
    display?.announce('Hover select off');
    display?.show(false);
  }
  syncDisplay();
  // Last, so that the mode is fully on or off before the text rewraps.
  noteHoverSelectArmed(on);
}

registerArmedMode('hoverSelect', () => setHoverSelectArmed(false));

setHoverViewHooks({
  attach(view) {
    views.add(view);
    if (armed) {
      view.dom.classList.add('pmd-hover-armed');
      syncTextEntry();
    }
  },
  update(view, prev) {
    onViewUpdate(view, prev);
  },
  detach(view) {
    // A pane's plugins are rebuilt whenever a setting changes or a pane
    // takes focus; the plugin view is destroyed and made again while the
    // editor lives on. Only a destroyed editor is forgotten, and that
    // can be told only once the teardown has finished.
    queueMicrotask(() => {
      if (!view.isDestroyed) return;
      views.delete(view);
      if (spanView === view) {
        spanView = null;
        clearSpanBoxes();
        endStackTimer();
        cancelDwell();
        stack = null;
      }
      if (lens?.layer.view === view) hideLens(true);
      if (hit?.view === view) hit = null;
      if (live?.view === view) live = null;
      blockOf = null;
      dropOverlay(view);
    });
  },
});

onPrecisionChange(() => {
  if (!armed) return;
  if (slowAim()) {
    aimOrigin = { docX: ptr.x, ptrX: ptr.x };
  } else {
    // The pointer is now somewhere the far end is not: the far end
    // stays where slower aim left it until the pointer moves again.
    if (aimOrigin && spanIsPending() && Math.abs(ptr.x - slowAimX(aimOrigin, ptr.x)) > 1) wheelHold = { x: ptr.x, y: ptr.y };
    aimOrigin = null;
    if (!precisionHeld()) loupe.hide();
  }
  for (const v of views) v.dom.classList.toggle('pmd-hover-precise', precisionHeld());
  hit = null;
  syncLetters();
  // The far end is placed again under the new unit without waiting for
  // the pointer to move.
  schedule();
});

settings.subscribe(() => {
  if (!armed) return;
  display?.setCapsVisible(settings.get('hoverSelectKeyDisplay'));
  display?.setTallyVisible(settings.get('dragFreeTally'));
  if (!settings.get('hoverSelectDwell')) cancelDwell();
  if (!settings.get('hoverSelectHoldToApply')) holding = null;
  if (settings.get('precisionMagnifier') !== 'slow') aimOrigin = null;
  schedule();
  signature = '';
  syncTextEntry();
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
  stopReflowWatch = onContentReflow(textMoved);
}

let stopReflowWatch: (() => void) | null = null;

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
  stopReflowWatch?.();
  stopReflowWatch = null;
  holding = null;
  aimOrigin = null;
  loupe.destroy();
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
  // Nor does the key-up of a held format key: its span stays open.
  holding = null;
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
  geometryChanged();
  textMoved();
}

/** Text has moved on screen with no scroll and perhaps no edit (the
 *  window or a pane resized, a zoom, text above changing height): what
 *  is remembered about the pointed word is void, and a span on screen
 *  is measured again. */
function textMoved(): void {
  layoutStamp++;
  hit = null;
  dockedTo = null;
  flushHead();
  if (spanView && hoverStateOf(spanView.state).phase === 'pending') drawSelectionSpan(spanView, false);
  if (windowRing) {
    const box = windowRingBox(windowRing.view);
    if (box) placeBox(windowRing.el, box);
  }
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
 *  resize, a zoom, a pane rearranged (`textMoved`). */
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
function walkFrom(view: EditorView, doc: EditorState['doc'], h: Hit, lineHold: boolean, grip: number): Hit | undefined {
  const slopY = lineHold ? Math.max(SLOP_Y, LINE_HOLD * (h.rect.bottom - h.rect.top)) : LINE_SLOP_IDLE;
  if (ptr.y < h.rect.top - slopY || ptr.y > h.rect.bottom + slopY) return undefined;
  if (ptr.x >= h.rect.left && ptr.x <= h.rect.right) return h.beyond ? { ...h, beyond: false } : h;
  const dir: 1 | -1 = ptr.x > h.rect.right ? 1 : -1;
  let cur: { from: number; to: number; rect: Rect } = h;
  let holding = grip > 0;
  const lineMid = (h.rect.top + h.rect.bottom) / 2;
  for (let i = 0; i < 14; i++) {
    const n = neighbourWord(doc, cur, dir);
    const r = n ? unitRect(view, n.from, n.to) : null;
    // No further word on this line: the pointer is in the margin past
    // the line's last (or first) word.
    if (!n || !r || lineMid < r.top || lineMid > r.bottom) {
      return { view, doc, scroll: scrollStamp, layout: layoutStamp, precise: false, from: cur.from, to: cur.to, rect: cur.rect, beyond: true };
    }
    // Two neighbours meet at the middle of the gap between them. The
    // word the pointer was resting on holds a little further, into the
    // next word, when a hold is asked for.
    let edge = dir === 1 ? (cur.rect.right + r.left) / 2 : (cur.rect.left + r.right) / 2;
    // The hold is spent on the first word reached, not on a comma or a
    // full stop passed on the way to it.
    if (holding && n.cls === 'word') {
      holding = false;
      const g = Math.min(grip, (r.right - r.left) * GRIP_MAX_SHARE);
      edge = dir === 1 ? Math.max(edge, r.left + g) : Math.min(edge, r.right - g);
    }
    const here = dir === 1 ? ptr.x < edge : ptr.x > edge;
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
    const fast = posAtPointIn(view, block.from, block.to, aimX(), ptr.y);
    if (fast !== null) return fast;
  }
  return view.posAtCoords({ left: aimX(), top: ptr.y })?.pos ?? null;
}

function hitTest(view: EditorView, doc: EditorState['doc'], precise: boolean): Hit | null {
  let pos = posUnderPointer(view, doc);
  if (pos === null) return null;
  if (precise) {
    // The search answers with the letter under the point, which is the
    // edge on its left; the edge wanted is the nearer of its two.
    const r = charRectAfter(view, pos);
    const x = aimX();
    if (r && x > (r.left + r.right) / 2 && x <= r.right + 1 && ptr.y >= r.top && ptr.y <= r.bottom && pos < doc.content.size) pos += 1;
  }
  if (besideAtom(doc, pos)) return null;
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
    if (ptr.y < c.top - SLOP_Y || ptr.y > c.bottom + SLOP_Y || Math.abs(aimX() - c.left) > SLOP_X * 2) return null;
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
function resolveHit(view: EditorView, pending = false): Hit | null {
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
    const hold = GRIP[settings.get('hoverSelectGrip')] + (pending && headSticky ? BOUNDARY_GRIP : 0);
    const walked = walkFrom(view, doc, h, pending, hold * (h.rect.bottom - h.rect.top));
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
    updateDwell(sv, st);
    if (edgeScroll(sv, under, now)) schedule();
  } else {
    const target = under && under.editable ? resolveHit(under) : null;
    overText = !!target && !target.beyond;
    if (target && !target.beyond) showLens(target);
    else hideLens(false);
  }
  syncLoupe(under, sv, st);
  // With the pointer outside every pane and none focused, the bar still
  // needs a pane to sit in.
  dockDisplay(under ?? sv ?? focusedView() ?? views.values().next().value ?? null);
  syncDisplay();
}

/** The pointer keeps this far inside the magnifier under slower aim;
 *  nearer its edge, the enlarged line is re-centred on the pointer. */
const LOUPE_EDGE = 40;

/** Show the precision key's magnifier on the line being aimed at, or
 *  take it away. */
function syncLoupe(under: EditorView | null, sv: EditorView | null, st: HoverSelectState | null): void {
  const mode = settings.get('precisionMagnifier');
  if (mode === 'off' || !precisionHeld() || !ptr.has || !under) {
    loupe.hide();
    return;
  }
  let pos: number | null = null;
  if (sv && st && st.phase === 'pending') pos = under === sv ? currentHead(sv, st) : null;
  else if (hit && hit.precise && hit.view === under) pos = hit.from;
  if (pos === null) {
    loupe.hide();
    return;
  }
  if (mode === 'slow' && aimOrigin && Math.abs(ptr.x - aimOrigin.ptrX) > loupe.halfWidth() - LOUPE_EDGE) {
    aimOrigin = { docX: slowAimX(aimOrigin, ptr.x), ptrX: ptr.x };
  }
  loupe.show(under, pos, {
    ptrX: ptr.x,
    aimX: aimX(),
    centerX: mode === 'slow' && aimOrigin ? aimOrigin.ptrX : ptr.x,
    gain: AIM_GAIN,
    scale: overlayFor(under).frame().scale,
    stamp: `${scrollStamp}|${layoutStamp}`,
    minTop: scrollerOf(under)?.getBoundingClientRect().top ?? 0,
    span: spanShown && spanShown.view === under ? { from: spanShown.from, to: spanShown.to } : null,
  });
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
/** The far end rests where a span is likely to end, so it holds a
 *  little longer (`BOUNDARY_GRIP`). */
let headSticky = false;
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
  const byChunk = !precise && chunkHeld();
  let head: number | null = null;
  let wordRect: Rect | null = null;
  if (!precise && !a.exact) {
    const h = resolveHit(view, true);
    if (h) {
      const range = byChunk ? stepRange(view.state.doc, a.point) : null;
      if (range) {
        head = chunkHeadFor(chunksOf(range), a, h.from, h.to);
      } else {
        if (h.from >= a.to) head = h.to;
        else if (h.to <= a.from) head = h.from;
        else head = a.point;
        if (head !== a.point) wordRect = h.rect;
      }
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
    const at = view.posAtCoords({ left: aimX(), top: y });
    if (!at) return;
    head = headForPointer(view.state.doc, a, at.pos, precise);
  }
  if (head === currentHead(view, st)) return;
  live = { view, head };
  headSticky = false;
  if (!precise && settings.get('hoverSelectStickyEnds')) {
    const range = stepRange(view.state.doc, a.point);
    headSticky = !!range && restsOnBoundary(chunksOf(range), a, head);
  }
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

let lens: {
  layer: OverlayLayer;
  el: HTMLDivElement;
  shown: boolean;
  hiddenAt: number;
  /** The word it was last put on, when it moved there, and its box. */
  from: number;
  to: number;
  movedAt: number;
  box: Box | null;
} | null = null;

function sameBox(a: Box, b: Box): boolean {
  return Math.abs(a.left - b.left) < 0.25 && Math.abs(a.top - b.top) < 0.25 && Math.abs(a.width - b.width) < 0.25 && Math.abs(a.height - b.height) < 0.25;
}

function showLens(h: Hit): void {
  const layer = overlayFor(h.view);
  if (!lens || lens.layer !== layer || !lens.el.isConnected) {
    lens?.el.remove();
    lens = { layer, el: layer.make('pmd-hover-lens'), shown: false, hiddenAt: 0, from: -1, to: -1, movedAt: 0, box: null };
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
  const now = performance.now();
  // Taken away a moment ago, it is still fading where it was: the
  // pointer crossed a strip that belongs to no line (between two
  // paragraphs, above small text on a tall line). It carries on from
  // there, where a lens that started again from nothing would blink on
  // every line the pointer changes.
  const back = !wasShown && lens.hiddenAt > 0 && now - lens.hiddenAt < LENS_BACK_MS;
  // A glide is as long as the pointer's pace allows: a share of the
  // time since the lens last changed word, up to the full glide for a
  // lens at rest. It has then arrived before the next word is due, so
  // it is never sent on again from part-way there, which is what left
  // it between words for the whole of a fast sweep. At that speed the
  // share comes to less than a frame and the lens is simply put on
  // each word.
  const moved = h.from !== lens.from || h.to !== lens.to;
  const same = !moved && !!lens.box && sameBox(lens.box, box);
  const pace = Math.min(LENS_MS, (now - lens.movedAt) * LENS_PACE);
  if (moved) {
    lens.from = h.from;
    lens.to = h.to;
    lens.movedAt = now;
  }
  lens.box = box;
  // On the word it is already on (or heading for), it is left alone: a
  // glide under way runs out instead of being started again each frame.
  if (!same || !wasShown) {
    placeBox(lens.el, box, (wasShown || back) && moved && pace >= LENS_MIN_MS ? pace : 0);
  }
  if (!wasShown) {
    lens.shown = true;
    lens.el.classList.add('is-on');
    if (!back) popIn(lens.el, LENS_IN_MS);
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
  lens.hiddenAt = performance.now();
  lens.el.classList.remove('is-on');
}

// ─── The span ─────────────────────────────────────────────────────

const spanPainter = new SpanPainter();
/** The layout stamp the span was last drawn at. */
let spanLayout = -1;

/** The span as it is on screen, which may be ahead of the selection. */
let spanShown: { view: EditorView; from: number; to: number } | null = null;

function clearSpanBoxes(): void {
  spanPainter.clear();
  spanShown = null;
  clearLetters();
}

function drawSpan(view: EditorView, from: number, to: number, forward: boolean, animate: boolean): void {
  spanPainter.draw(view, from, to, forward, animate);
  spanLayout = layoutStamp;
  spanShown = { view, from, to };
  syncLetters();
}

function extendSpanOnLine(view: EditorView, from: number, to: number, forward: boolean, wordRect: Rect): boolean {
  if (spanLayout !== layoutStamp) return false;
  if (!spanPainter.extendOnLine(view, from, to, forward, wordRect)) return false;
  spanShown = { view, from, to };
  syncLetters();
  return true;
}

// ─── The letters an acronym format would mark ─────────────────────

/** With the acronym key down, each letter the format would land on is
 *  shaded darker inside the span: one box per letter, keyed by its
 *  position, so a far end moving along the span measures only the
 *  letters it adds. The boxes hold for one document and one layout. */
const letterBoxes = new Map<number, HTMLDivElement>();
let lettersOn: { layer: OverlayLayer; doc: PMNode; layout: number } | null = null;

function clearLetters(): void {
  for (const el of letterBoxes.values()) el.remove();
  letterBoxes.clear();
  lettersOn = null;
}

function syncLetters(): void {
  const s = spanShown;
  // Which letters depends on the format (highlight may be held to
  // underlined text); the key that started the span is the likeliest
  // one to end it, and is the one a rest applies.
  if (!s || startSlot === null || !acronymHeld()) {
    if (letterBoxes.size > 0) clearLetters();
    return;
  }
  const layer = overlayFor(s.view);
  const doc = s.view.state.doc;
  if (!lettersOn || lettersOn.layer !== layer || lettersOn.doc !== doc || lettersOn.layout !== layoutStamp) {
    clearLetters();
    lettersOn = { layer, doc, layout: layoutStamp };
  }
  const want = new Set<number>();
  let f: ReturnType<OverlayLayer['frame']> | null = null;
  for (const r of acronymRangesFor(doc, s.from, s.to, FORMAT[startSlot].tone)) {
    for (let pos = r.from; pos < r.to; pos++) {
      want.add(pos);
      if (letterBoxes.has(pos)) continue;
      const rect = charRectAfter(s.view, pos);
      if (!rect) continue;
      f ??= layer.frame();
      const el = layer.make('pmd-mode-span-letter');
      placeBox(el, layer.toLocal(f, { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }));
      letterBoxes.set(pos, el);
    }
  }
  for (const [pos, el] of letterBoxes) {
    if (want.has(pos)) continue;
    el.remove();
    letterBoxes.delete(pos);
  }
}

/** Draw the span the selection holds. */
function drawSelectionSpan(view: EditorView, animate: boolean): void {
  const sel = view.state.selection;
  drawSpan(view, sel.from, sel.to, sel.head >= sel.anchor, animate);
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
    view.dom.classList.add('pmd-mode-span-on');
    const ahead = live && live.view === view;
    if (!ahead && (was.phase !== 'pending' || docChanged || !view.state.selection.eq(prev.selection))) {
      drawSelectionSpan(view, was.phase === 'pending' && !docChanged);
    }
  } else if (was.phase === 'pending') {
    view.dom.classList.remove('pmd-mode-span-on');
    clearSpanBoxes();
    window.clearTimeout(flushTimer);
    live = null;
    wheelHold = null;
    press = null;
    holding = null;
    headSticky = false;
    cancelDwell();
    resetPrecisionLatch();
    if (st.phase === 'idle') resetAcronymLatch();
    reader.reset();
    if (st.phase === 'idle' && spanView === view) spanView = null;
    if (st.lostAnchor) announce('Span dropped: its text was deleted');
    schedule();
  } else if (was.phase === 'stacking' && st.phase === 'idle') {
    if (spanView === view) spanView = null;
    endStackTimer();
    stack = null;
    resetAcronymLatch();
  }
  syncWheelListening();
  syncDisplay();
}

/** The wheel is the mode's while a span is pending, and for the moment
 *  after a format in which a notch still moves that span's end. */
function syncWheelListening(): void {
  const sv = spanView;
  const phase = sv ? hoverStateOf(sv.state).phase : 'idle';
  setWheelListening(phase === 'pending' || (phase === 'stacking' && !!stack && settings.get('hoverSelectNudge')));
}

/** With a slot on a letter key, typing is off for as long as the mode
 *  is armed; the editors then stop taking text entry at all (see
 *  `typing-surface.ts`). */
function syncTextEntry(): void {
  const lock = armed && typingLocked(currentSlots(), false);
  for (const v of views) setTextEntry(v, !lock);
}

// ─── Resting to apply ─────────────────────────────────────────────

/** The format key that started the pending span: what a dwell applies. */
let startSlot: FormatSlot | null = null;
let dwell: { view: EditorView; head: number; x: number; y: number; timer: number; el: HTMLDivElement } | null = null;

/** Where a ring at an end of a span goes, in its layer's own pixels:
 *  just past the end, level with the top of the line. */
function endRingBox(view: EditorView, pos: number, forward: boolean): Box | null {
  let c: { left: number; top: number };
  try {
    c = view.coordsAtPos(pos, forward ? -1 : 1);
  } catch {
    return null;
  }
  const f = overlayFor(view).frame();
  const x = c.left + (forward ? 3 : -3 - END_RING_PX);
  return { left: (x - f.left) / f.scale, top: (c.top - 6 - f.top) / f.scale, width: END_RING_PX / f.scale, height: END_RING_PX / f.scale };
}
const END_RING_PX = 12;

function cancelDwell(): void {
  if (!dwell) return;
  window.clearTimeout(dwell.timer);
  dwell.el.remove();
  dwell = null;
}

/** Start, keep or cancel the dwell for the far end as it is now. A
 *  dwell runs only once the far end has left the first word, so a
 *  pointer parked where the span began never applies anything. */
function updateDwell(view: EditorView, st: HoverSelectState): void {
  if (!settings.get('hoverSelectDwell') || startSlot === null || press || !st.anchor || st.phase !== 'pending') {
    cancelDwell();
    return;
  }
  const head = currentHead(view, st);
  if (head === null || headOnAnchor(st.anchor, head)) {
    cancelDwell();
    return;
  }
  if (dwell && dwell.view === view && dwell.head === head && !movedBeyond(ptr.x, ptr.y, dwell.x, dwell.y, DWELL_MOVE_PX)) return;
  cancelDwell();
  const ms = Math.max(300, settings.get('hoverSelectDwellSeconds') * 1000);
  const layer = overlayFor(view);
  const forward = head > st.anchor.to;
  const el = layer.make('pmd-hover-dwell');
  const fill = document.createElement('i');
  el.appendChild(fill);
  const box = endRingBox(view, head, forward);
  if (box) placeBox(el, box);
  if (!motionReduced()) {
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 90, delay: DWELL_GRACE_MS, fill: 'backwards' });
    fill.animate([{ transform: 'scale(0)' }, { transform: 'scale(1)' }], {
      duration: Math.max(1, ms - DWELL_GRACE_MS),
      delay: DWELL_GRACE_MS,
      fill: 'both',
      easing: 'linear',
    });
  }
  dwell = { view, head, x: ptr.x, y: ptr.y, el, timer: window.setTimeout(fireDwell, ms) };
}

function fireDwell(): void {
  const d = dwell;
  cancelDwell();
  const slot = startSlot;
  if (!d || !armed || spanView !== d.view || slot === null) return;
  flushHead();
  const st = hoverStateOf(d.view.state);
  if (st.phase !== 'pending' || st.head !== d.head) return;
  commit(d.view, slot);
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
  const acronymKey = settings.get('hoverSelectAcronymKey');
  const shiftIsAcronym = acronymKey === 'Shift';
  const pressed = keyLike(e);
  let slot = slotOf(slots, pressed);
  // With Shift as the acronym key, a key pressed with Shift down is
  // still the key it is without: Shift-S is the underline key. A slot
  // that is itself a Shift chord has matched already.
  const k = slot < 0 && shiftIsAcronym && e.shiftKey ? withoutShift(pressed) : pressed;
  if (k !== pressed) slot = slotOf(slots, k);
  if (slot === SLOT_PRECISION) {
    consume(e);
    // Auto-repeat of a held key is not a second press.
    if (e.repeat) return;
    tallyKey('hover');
    precisionKeyDown();
    display?.press(0);
    return;
  }
  if (slot > 0) {
    consume(e);
    if (e.repeat) return;
    tallyKey('hover');
    display?.press(slot);
    const wasPending = spanIsPending();
    onFormatKey(slot as FormatSlot);
    // Only the press that started the span is held for its release; any
    // other format key ends a hold.
    holding =
      !wasPending && spanIsPending() && spanView && settings.get('hoverSelectHoldToApply')
        ? { slot: slot as FormatSlot, view: spanView, since: e.timeStamp }
        : null;
    schedule();
    return;
  }
  const sv = spanView;
  const phase = sv ? hoverStateOf(sv.state).phase : 'idle';
  // The chunk key means something only while a span is pending; held
  // past the end of one, its repeats are still swallowed so they do
  // not type.
  const chunkKey = settings.get('hoverSelectChunkKey');
  if (chunkKey !== '' && k.chord === chunkKey && (phase === 'pending' || (e.repeat && chunkKeyIsDown))) {
    consume(e);
    if (e.repeat) return;
    chunkKeyIsDown = true;
    tallyKey('hover');
    chunkKeyDown();
    display?.press(4);
    return;
  }
  if (shiftIsAcronym) {
    if (e.key === 'Shift') {
      // Never consumed: Shift is still Shift to everything else.
      if (e.repeat) return;
      const live = acronymKeyLive(phase, slots, acronymKey);
      // Held, Shift counts from before a span starts, so it can be
      // down for the whole of one. As a latch it is a tap, and a tap
      // means something only while there are words to apply it to.
      if (settings.get('precisionKeyLatches') && !live) return;
      acronymKeyIsDown = true;
      if (live) tallyKey('hover');
      acronymKeyDown();
      display?.press(acronymCap);
      if (phase === 'stacking') beginStackTimer();
      return;
    }
  } else if (acronymKey !== '' && k.chord === acronymKey && (acronymKeyLive(phase, slots, acronymKey) || (e.repeat && acronymKeyIsDown))) {
    consume(e);
    if (e.repeat) return;
    acronymKeyIsDown = true;
    tallyKey('hover');
    acronymKeyDown();
    display?.press(acronymCap);
    // Pressed after a format, it is for a second one: the time to add
    // it starts again.
    if (phase === 'stacking') beginStackTimer();
    return;
  }
  if (e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && phase !== 'idle') {
    consume(e);
    if (phase === 'pending') dropSpan(true);
    else endStacking();
    return;
  }
  // Q drops an open span as Esc does, without the reach. Only while a
  // span is open, when nothing types anyway: at any other time Q is
  // whatever it usually is.
  if (phase === 'pending' && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'q' || e.key === 'Q')) {
    consume(e);
    if (!e.repeat) dropSpan(true);
    return;
  }
  const ordinary = ordinaryFormatKey(e);
  if (ordinary) {
    const focused = focusedView();
    const aimed = ordinaryKeyIsAimed({
      phase,
      typingOffForMode: typingLocked(slots, false),
      otherSelectionShowing: phase !== 'pending' && !!focused && focused.editable && hasSelection(focused),
    });
    if (aimed) {
      consume(e);
      if (e.repeat) return;
      tallyKey('hover');
      runOrdinaryCommand(ordinary.id, ordinary.aim);
      schedule();
      return;
    }
  }
  if (phase === 'stacking' && !isModifierKey(e)) endStacking();
  if (isTypingKey(k) && typingLocked(slots, phase === 'pending')) {
    consume(e);
    display?.nudge();
  }
}

/** The ordinary formatting command a key is bound to, with how hover
 *  select aims it, or null for any other key. */
function ordinaryFormatKey(e: KeyboardEvent): { id: string; aim: PointerAim } | null {
  // Cheap early bail, as in the editor's own key handler: without a
  // modifier or a function key it cannot be a command.
  if (!e.ctrlKey && !e.metaKey && !e.altKey && !/^F\d+$/.test(e.key)) return null;
  const id = ribbonCommandForKey(ribbonKeyStringFor(e), settings.get('ribbonKeyOverrides'));
  const aim = pointerAimFor(id);
  return id !== null && aim !== null ? { id, aim } : null;
}

/**
 * Run an ordinary formatting command where hover select is pointing:
 * on the open span, which it finishes; in the moment after a format, on
 * the text just formatted; otherwise on the pointed word, or at the
 * pointed place for a command that acts on a paragraph or a card.
 */
function runOrdinaryCommand(id: string, aim: PointerAim): void {
  const command = deps?.buildCommandById?.(id) ?? null;
  if (!command) return;
  cancelDwell();
  const sv = spanView;
  const st = sv ? hoverStateOf(sv.state) : null;
  let view: EditorView;
  let range: { from: number; to: number };
  if (sv && st && st.phase === 'pending') {
    const sel = sv.state.selection;
    if (sel.empty) {
      dropSpan(true);
      display?.refuse();
      return;
    }
    view = sv;
    range = { from: sel.from, to: sel.to };
  } else if (sv && st && st.phase === 'stacking' && st.lastSpan) {
    view = sv;
    range = st.lastSpan;
    endStacking();
  } else {
    const under = viewAtPointer();
    const target = under && under.editable ? resolveHit(under) : null;
    if (!under || !target || target.beyond) {
      display?.refuse();
      display?.flash(`Point at the text first. ${commandLabelFor(id)} applies where the pointer is.`);
      return;
    }
    view = under;
    range = aim === 'cursor' ? { from: target.from, to: target.from } : { from: target.from, to: target.to };
  }

  const before = view.state.selection;
  const doc = view.state.doc;
  const wanted = TextSelection.between(doc.resolve(range.from), doc.resolve(range.to));
  if (!wanted.eq(before)) view.dispatch(view.state.tr.setSelection(wanted));
  if (!view.hasFocus()) view.focus();

  // Follow the end of the range through whatever the command changes,
  // to leave the cursor just after the text it acted on.
  let end = range.to;
  const ok = command(
    view.state,
    (tr) => {
      end = tr.mapping.map(end, -1);
      view.dispatch(tr);
    },
    view,
  );
  if (!ok) {
    // Nothing was done: put the selection back and leave an open span open.
    if (!wanted.eq(before)) {
      const size = view.state.doc.content.size;
      const back = TextSelection.between(
        view.state.doc.resolve(Math.min(size, before.anchor)),
        view.state.doc.resolve(Math.min(size, before.head)),
      );
      view.dispatch(view.state.tr.setSelection(back));
    }
    display?.refuse();
    display?.flash(`${commandLabelFor(id)} does not apply there.`);
    return;
  }
  const after = view.state.doc;
  const at = Math.max(0, Math.min(after.content.size, end));
  const cursor = aim === 'cursor' && range.from === range.to ? view.state.selection : TextSelection.near(after.resolve(at), -1);
  // Tagged, so an open span ends here and the mode goes back to idle.
  view.dispatch(withHoverMeta(view.state.tr.setSelection(cursor), { type: 'idle' }));
  endStackTimer();
  announce(commandLabelFor(id));
  syncWheelListening();
}

/** A key event as it would be with Shift up. */
function withoutShift(k: KeyLike): KeyLike {
  return { ...k, shiftKey: false, chord: k.chord.replace(/(^|-)Shift-/, '$1') };
}

let chunkKeyIsDown = false;
let acronymKeyIsDown = false;
/** Where the acronym key's cap sits on the bar. */
let acronymCap = -1;

/** The acronym key is listened for while a span is open, and after a
 *  format for as long as a second one can be added. In that second
 *  stretch typing may be on, and a key that types is then left to
 *  type. */
function acronymKeyLive(phase: HoverSelectState['phase'], slots: readonly SlotKey[], key: string): boolean {
  if (phase === 'pending') return true;
  return phase === 'stacking' && (typingLocked(slots, false) || !chordTypes(key));
}

function onKeyUp(e: KeyboardEvent): void {
  if (!armed) return;
  const h = holding;
  const heldKey = h ? currentSlots()[h.slot] : undefined;
  if (h && heldKey && releasesSlot(e, heldKey)) {
    holding = null;
    letGo(h, e.timeStamp);
    schedule();
  }
  const latches = settings.get('precisionKeyLatches');
  const slot = currentSlots()[SLOT_PRECISION];
  if (slot && releasesSlot(e, slot) && !latches) precisionKeyUp();
  const chunkKey = settings.get('hoverSelectChunkKey');
  if (chunkKeyIsDown && releasesSlot(e, { by: 'chord', value: chunkKey, label: '', printing: false })) {
    chunkKeyIsDown = false;
    if (!latches) chunkKeyUp();
  }
  const acronymKey = settings.get('hoverSelectAcronymKey');
  if (acronymKeyIsDown && releasesSlot(e, { by: 'chord', value: acronymKey, label: '', printing: false })) {
    acronymKeyIsDown = false;
    if (!latches) acronymKeyUp();
  }
}

/** With "Hold a format key, let go to apply" on: the key whose press
 *  started the pending span, for as long as it stays down. */
let holding: { slot: FormatSlot; view: EditorView; since: number } | null = null;

function spanIsPending(): boolean {
  return !!spanView && hoverStateOf(spanView.state).phase === 'pending';
}

/** The key that started the span has come up: apply its format, unless
 *  that was a tap on the first word. */
function letGo(h: { slot: FormatSlot; view: EditorView; since: number }, now: number): void {
  flushHead();
  const st = hoverStateOf(h.view.state);
  if (spanView !== h.view || st.phase !== 'pending' || !st.anchor || st.head === null) return;
  if (!releaseApplies(!headOnAnchor(st.anchor, st.head), now - h.since)) return;
  commit(h.view, h.slot);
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
    commandFor({ slot, acronym: acronymHeld() })?.(focused.state, focused.dispatch, focused);
    return;
  }
  const under = viewAtPointer();
  const target = under && under.editable ? resolveHit(under) : null;
  if (!under || !target || target.beyond) {
    display?.refuse();
    return;
  }
  start(under, target.from, slot);
}

function hasSelection(view: EditorView): boolean {
  if (!view.state.selection.empty) return true;
  const shadow = getSimilarSelectionState(view.state);
  return !!shadow && shadow.matches.length > 0;
}

function start(view: EditorView, pos: number, slot: FormatSlot): void {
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
  startSlot = slot;
  headSticky = false;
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
 *  the commit is one undo step and the result is visible at once.
 *  `ends` are the span's anchor and far end, kept so the wheel can
 *  still move the end. */
function runAndCollapse(
  view: EditorView,
  what: Applied,
  span: { from: number; to: number },
  ends?: { anchor: NonNullable<HoverSelectState['anchor']>; head: number },
): 'done' | 'refused' | 'same' {
  let captured: Transaction | null = null;
  const ok = commandFor(what)?.(view.state, (t) => {
    captured = t;
  }, view);
  const tr = captured as Transaction | null;
  if (!ok || !tr) return 'refused';
  // An acronym format only adds: on letters that all carry it already
  // it runs and changes nothing.
  if (what.acronym && !tr.docChanged) return 'same';
  const end = Math.min(tr.doc.content.size, tr.mapping.map(span.to, -1));
  tr.setSelection(TextSelection.near(tr.doc.resolve(end), -1));
  view.dispatch(withHoverMeta(tr, { type: 'commit', span, ends }));
  return 'done';
}

function whyNot(what: Applied, outcome: 'refused' | 'same'): string {
  return outcome === 'same' ? `Those letters already have ${FORMAT[what.slot].name.toLowerCase()}.` : refusalText(FORMAT[what.slot]);
}

/** A format key that did nothing to the span: say why, and leave the
 *  span open so another format can still be applied to it. */
function explainRefusal(what: Applied, outcome: 'refused' | 'same'): void {
  display?.refuse();
  display?.flash(`${whyNot(what, outcome)} The span is still open.`);
}

function report(view: EditorView, before: PMNode, span: { from: number; to: number }, what: Applied, stacked: boolean): ReturnType<typeof reportFormat> {
  return what.acronym ? reportAcronymFormat(view, before, span, FORMAT[what.slot]) : reportFormat(view, before, span, FORMAT[what.slot], stacked);
}

function commit(view: EditorView, slot: FormatSlot): void {
  cancelDwell();
  const sel = view.state.selection;
  const span = { from: sel.from, to: sel.to };
  if (sel.empty) {
    dropSpan(true);
    display?.refuse();
    return;
  }
  const st = hoverStateOf(view.state);
  const ends = st.anchor && st.head !== null ? { anchor: st.anchor, head: st.head } : undefined;
  const before = view.state.doc;
  const what: Applied = { slot, acronym: acronymHeld() };
  const outcome = runAndCollapse(view, what, span, ends);
  if (outcome !== 'done') {
    explainRefusal(what, outcome);
    return;
  }
  const said = report(view, before, span, what, false);
  announce(said.text);
  stack = { view, before, after: view.state.doc, steps: [what], dirs: new Map([[appliedKey(what), said.dir]]) };
  stackApplied = new Set([slot]);
  tallySpan('hover', said.words, Date.now());
  beginStackTimer();
  syncWheelListening();
}

function restack(view: EditorView, span: { from: number; to: number }, slot: FormatSlot): void {
  const doc = view.state.doc;
  const sel = TextSelection.between(doc.resolve(span.from), doc.resolve(span.to));
  // Selection-only, so it adds no undo step of its own; tagged, so the
  // plugin does not read it as the user selecting something else.
  view.dispatch(withHoverMeta(view.state.tr.setSelection(sel), { type: 'commit', span }));
  const what: Applied = { slot, acronym: acronymHeld() };
  const outcome = runAndCollapse(view, what, span);
  if (outcome !== 'done') {
    // The span was selected for the command; it goes back to a caret at
    // its end, as a format leaves it.
    const end = Math.min(view.state.doc.content.size, span.to);
    const caret = TextSelection.near(view.state.doc.resolve(end), -1);
    view.dispatch(withHoverMeta(view.state.tr.setSelection(caret), { type: 'commit', span }));
    display?.refuse();
    display?.flash(whyNot(what, outcome));
    beginStackTimer();
    return;
  }
  const said = report(view, doc, span, what, true);
  announce(said.text);
  if (stack && stack.view === view && stack.after === doc) {
    stack.after = view.state.doc;
    const key = appliedKey(what);
    if (!stack.steps.some((x) => appliedKey(x) === key)) stack.steps.push(what);
    stack.dirs.set(key, said.dir);
  } else {
    stack = null;
  }
  stackApplied.add(slot);
  beginStackTimer();
  syncWheelListening();
}

function beginStackTimer(): void {
  // A window that starts again keeps its ring.
  const ring = windowRing;
  windowRing = null;
  endStackTimer();
  windowRing = ring;
  const ms = Math.max(0, settings.get('hoverSelectStackSeconds')) * 1000;
  if (ms === 0) {
    endStacking();
    return;
  }
  stackOrigin = { x: ptr.x, y: ptr.y };
  stackTimer = window.setTimeout(() => {
    // Run out: the ring has drained, and its empty outline goes with a
    // smaller pop than a window cut short.
    closeWindowRing('spent');
    endStacking();
  }, ms);
  showWindowRing(ms);
}

/** Stop the window's clock. A ring still on screen bursts: the window
 *  was cut short (the pointer moved, Esc, a click, an edit). */
function endStackTimer(): void {
  window.clearTimeout(stackTimer);
  stackTimer = 0;
  stackOrigin = null;
  closeWindowRing('burst');
}

// ─── The ring that shows the window for another format ────────────

/** A full ring at the end of the words just formatted, draining for as
 *  long as another format key would go on the same words. Gone means
 *  the next press starts a new span. */
let windowRing: { view: EditorView; el: HTMLDivElement; ring: HTMLElement; fill: HTMLElement; drain: Animation | null } | null = null;
const RING_POP_MS = 130;
const RING_BURST_MS = 160;
const RING_SPENT_MS = 140;

/** The end of the formatted words the ring sits at: where the span was
 *  ended, which is its start when it was made backwards. */
function windowRingBox(view: EditorView): Box | null {
  const st = hoverStateOf(view.state);
  const span = st.lastSpan;
  if (st.phase !== 'stacking' || !span) return null;
  const backward = !!st.anchor && st.head !== null && st.head < st.anchor.from;
  return backward ? endRingBox(view, span.from, false) : endRingBox(view, span.to, true);
}

function showWindowRing(ms: number): void {
  const view = spanView;
  const box = view ? windowRingBox(view) : null;
  if (!view || !box) {
    closeWindowRing('drop');
    return;
  }
  const layer = overlayFor(view);
  let w = windowRing;
  const fresh = !w || w.view !== view || w.el.parentElement !== layer.el;
  if (!w || fresh) {
    closeWindowRing('drop');
    const el = layer.make('pmd-hover-window');
    const ring = document.createElement('b');
    const fill = document.createElement('i');
    ring.appendChild(fill);
    el.appendChild(ring);
    w = windowRing = { view, el, ring, fill, drain: null };
  }
  placeBox(w.el, box);
  w.drain?.cancel();
  w.drain = null;
  if (motionReduced()) return;
  // The pop is for a ring arriving, full; a window that starts again
  // (a second format, a wheel notch) only refills it.
  const pop = fresh ? RING_POP_MS : 0;
  if (fresh) {
    w.ring.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.35)', offset: 0.45 }, { transform: 'scale(1)' }], {
      duration: RING_POP_MS,
      easing: 'ease-out',
    });
  }
  w.drain = w.fill.animate([{ transform: 'scale(1)' }, { transform: 'scale(0)' }], {
    duration: Math.max(1, ms - pop),
    delay: pop,
    fill: 'both',
    easing: 'linear',
  });
}

/** Take the ring away. `drop` removes it and nothing more. `burst` is a
 *  window cut short, and goes as a bubble does: the fill vanishes and
 *  the outline swells and fades. `spent` is a window run out: the
 *  outline, empty by then, swells a little and fades. Both run on the
 *  compositor and nothing waits on them. */
function closeWindowRing(how: 'drop' | 'burst' | 'spent'): void {
  const w = windowRing;
  if (!w) return;
  windowRing = null;
  if (how === 'drop' || motionReduced() || !w.el.isConnected) {
    w.el.remove();
    return;
  }
  w.drain?.cancel();
  w.ring.classList.add('is-burst');
  const spent = how === 'spent';
  const a = w.ring.animate([{ transform: 'scale(1)', opacity: 1 }, { transform: `scale(${spent ? 1.7 : 2.2})`, opacity: 0 }], {
    duration: spent ? RING_SPENT_MS : RING_BURST_MS,
    easing: 'cubic-bezier(0.2, 0.9, 0.25, 1)',
    fill: 'forwards',
  });
  const done = (): void => w.el.remove();
  a.onfinish = done;
  a.oncancel = done;
}

function endStacking(): void {
  endStackTimer();
  stackApplied = new Set();
  stack = null;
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

interface StepRange {
  doc: PMNode;
  from: number;
  to: number;
  blocks: TextBlock[];
  chunks: ChunkModel | null;
}
let blocksCache: StepRange | null = null;

/** The card (or lone textblock) around `pos` as a stepping range, kept
 *  until the document changes. */
function stepRange(doc: PMNode, pos: number): StepRange | null {
  const bounds = stepBounds(doc, pos);
  if (!bounds) return null;
  if (!blocksCache || blocksCache.doc !== doc || blocksCache.from !== bounds.from || blocksCache.to !== bounds.to) {
    blocksCache = { doc, ...bounds, blocks: textBlocksIn(doc, bounds.from, bounds.to), chunks: null };
  }
  return blocksCache;
}

function chunksOf(range: StepRange): ChunkModel {
  return (range.chunks ??= chunkModel(range.blocks));
}

function stepUnit(): StepUnit {
  return precisionHeld() ? 'char' : chunkHeld() ? 'chunk' : 'word';
}

/** Read a wheel event as far-end steps, or null when it should scroll
 *  the page. */
function readWheel(e: WheelEvent): number | null {
  return reader.read(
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
}

/** Move a far end `steps` units from `head`. Null when it cannot move
 *  at all. */
function stepHead(range: StepRange, anchor: NonNullable<HoverSelectState['anchor']>, head: number, steps: number, unit: StepUnit): number | null {
  const dir = steps > 0 ? 1 : -1;
  const model = unit === 'chunk' ? chunksOf(range) : undefined;
  let at = head;
  for (let i = 0; i < Math.abs(steps); i++) {
    const r = wheelStep(range.blocks, anchor, at, dir, unit, range, model);
    if (!r.moved) break;
    at = r.head;
  }
  return at === head ? null : at;
}

function onWheel(e: WheelEvent): void {
  const sv = spanView;
  if (!armed || !sv) return;
  flushHead();
  const st = hoverStateOf(sv.state);
  // Over the navigation pane, the ribbon or a scrollbar the wheel
  // scrolls as usual.
  if (!(e.target instanceof Node) || !sv.dom.contains(e.target)) return;
  if (st.phase === 'stacking') {
    nudge(e, sv, st);
    return;
  }
  if (st.phase !== 'pending' || !st.anchor || st.head === null) return;
  const steps = readWheel(e);
  if (steps === null) return;
  consume(e);
  if (steps === 0) return;
  const range = stepRange(sv.state.doc, st.anchor.point);
  if (!range) return;
  const head = stepHead(range, st.anchor, st.head, steps, stepUnit());
  if (head === null) {
    display?.refuse();
    return;
  }
  tallyNotches('hover', steps);
  wheelHold = { x: ptr.x, y: ptr.y };
  headSticky = false;
  setHead(sv, st, head);
  keepInView(sv, head);
  updateDwell(sv, hoverStateOf(sv.state));
}

// ─── Moving the end of a span already formatted ───────────────────

/**
 * What it takes to move the end of the span just formatted: the
 * document before the first format, the document as the formats left
 * it, and the formats in the order they were applied.
 *
 * A nudge does not edit the result. It puts the marks back as they
 * were before the first format and applies the same formats to the
 * moved span, so the outcome is the one the user would have had by
 * ending the span there in the first place: toggles, the
 * underlined-only highlight filter and gap bridging all decide again
 * on the new span.
 */
let stack: {
  view: EditorView;
  before: PMNode;
  after: PMNode;
  steps: Applied[];
  /** Whether each format added its mark (1) or took it off (-1), by
   *  `appliedKey`. */
  dirs: Map<string, number>;
} | null = null;

function nudge(e: WheelEvent, view: EditorView, st: HoverSelectState): void {
  const s = stack;
  if (!settings.get('hoverSelectNudge') || !s || s.view !== view || !st.anchor || st.head === null || !st.lastSpan) return;
  // Anything else that changed the document since (a co-editor, an
  // undo) leaves nothing safe to put back.
  if (view.state.doc !== s.after) return;
  const steps = readWheel(e);
  if (steps === null) return;
  consume(e);
  if (steps === 0) return;
  const doc = view.state.doc;
  const range = stepRange(doc, st.anchor.point);
  const head = range ? stepHead(range, st.anchor, st.head, steps, precisionHeld() ? 'char' : 'word') : null;
  if (head === null) {
    display?.refuse();
    return;
  }
  const want = spanFor(st.anchor, head);
  const span = { from: Math.min(want.anchor, want.head), to: Math.max(want.anchor, want.head) };
  if (span.to <= span.from) {
    display?.refuse();
    return;
  }
  const reach = blocksAround(doc, Math.min(span.from, st.lastSpan.from), Math.max(span.to, st.lastSpan.to));
  const undo = view.state.tr;
  if (!restoreMarks(undo, s.before, reach.from, reach.to)) {
    display?.refuse();
    return;
  }
  // Rehearse on a copy of the state first: a format that would now go
  // the other way (taking underline off where it had put it on) means
  // the moved span is not the same request, and nothing is changed.
  let trial = view.state.apply(undo);
  trial = trial.apply(trial.tr.setSelection(TextSelection.between(trial.doc.resolve(span.from), trial.doc.resolve(span.to))));
  const todo: Applied[] = [];
  for (const step of s.steps) {
    let made: Transaction | null = null;
    const ok = commandFor(step)?.(trial, (t) => {
      made = t;
    }, view);
    const tr = made as Transaction | null;
    if (!ok || !tr) continue;
    if (step.acronym && !tr.docChanged) continue;
    const slot = step.slot;
    const was = s.dirs.get(appliedKey(step)) ?? 0;
    const now = formatDirection(trial.doc, tr.doc, span, FORMAT[slot].bit);
    if (was !== 0 && now !== 0 && was !== now) {
      display?.refuse();
      display?.flash('The end cannot move there: the formatting next to it would flip.');
      return;
    }
    trial = trial.apply(tr);
    todo.push(step);
  }
  if (todo.length === 0) {
    display?.refuse();
    return;
  }
  const ends = { anchor: st.anchor, head };
  const previous = s.after;
  view.dispatch(withHoverMeta(undo, { type: 'commit', span, ends }));
  for (const step of todo) {
    // Each format collapses the selection when it is done; the next one
    // needs the span selected again.
    const sel = TextSelection.between(view.state.doc.resolve(span.from), view.state.doc.resolve(span.to));
    view.dispatch(withHoverMeta(view.state.tr.setSelection(sel), { type: 'commit', span }));
    runAndCollapse(view, step, span);
  }
  s.after = view.state.doc;
  const changed = changedRanges(markDiff(previous, s.after, reach.from, reach.to) ?? []);
  const tone = FORMAT[todo[todo.length - 1]!.slot].tone;
  for (const r of changed) inkRange(view, r.from, r.to, tone);
  const words = countWords(view.state.doc, span.from, span.to);
  announce(`The span is now ${words} ${words === 1 ? 'word' : 'words'}`);
  tallyNotches('hover', steps);
  tallyNudge('hover', Date.now());
  beginStackTimer();
  keepInView(view, head);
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

function announce(text: string): void {
  display?.announce(text);
}

let dockedTo: HTMLElement | null = null;
function dockDisplay(view: EditorView | null): void {
  if (!display || !view) return;
  const host = scrollerOf(view) ?? view.dom.parentElement;
  if (host === dockedTo && display.isOver(view.dom)) return;
  dockedTo = host;
  display.dock(host, view.dom);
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
  const byChunk = chunkHeld();
  const chunkKey = settings.get('hoverSelectChunkKey');
  const initials = acronymHeld();
  const acronymKey = settings.get('hoverSelectAcronymKey');
  // Shown while a format key would heed it: for as long as it is
  // listened for, and while it is on over words or a selection. Shift
  // held to type a capital is not that.
  const acronymLive =
    acronymKey !== '' && (acronymKeyLive(phase, slots, acronymKey) || (initials && (phase !== 'idle' || selected)));
  const latches = settings.get('precisionKeyLatches');
  const nudges = phase === 'stacking' && !!stack && settings.get('hoverSelectNudge');
  const dwells = settings.get('hoverSelectDwell');
  const holds = settings.get('hoverSelectHoldToApply');
  const held = !!holding;
  const sig = `${phase}|${precise}|${byChunk}|${overText}|${selected}|${[...stackApplied].join('')}|${slots.map((s) => s.label).join(',')}|${settings.get('hoverSelectWheel')}|${latches}|${chunkKey}|${nudges}|${dwells}|${initials}|${acronymKey}|${acronymLive}|${holds}|${held}`;
  if (sig === signature) return;
  signature = sig;

  const hl = deps?.highlightCss?.() ?? null;
  const caps: KeyCapModel[] = [
    {
      key: slots[0]!.label,
      action: latches ? (precise ? 'Letters: on' : 'Letters') : 'Hold: letters',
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
      // The key wears its format even while it only says "Start".
      format: f.tone,
      formatColor: s === 3 ? hl : null,
    });
  }
  // The chunk key is the fifth cap, and only while it means something.
  if (phase === 'pending' && chunkKey !== '') {
    caps.push({
      key: keyCapLabel(chunkKey),
      action: latches ? (byChunk ? 'Phrases: on' : 'Phrases') : 'Hold: phrases',
      state: byChunk ? 'lit' : 'normal',
      tone: 'precision',
    });
  }
  // The acronym key follows it, for as long as a format key would heed it.
  acronymCap = -1;
  if (acronymLive) {
    acronymCap = caps.length;
    caps.push({
      key: keyCapLabel(acronymKey),
      action: latches ? (initials ? 'Acronym: on' : 'Acronym') : 'Hold: acronym',
      state: initials ? 'lit' : 'normal',
      tone: 'precision',
    });
  }
  const wheelOn = settings.get('hoverSelectWheel') !== 'off';
  let chip: string | undefined;
  if (phase === 'pending' && wheelOn) chip = precise ? 'Wheel: 1 letter' : byChunk ? 'Wheel: 1 phrase' : 'Wheel: 1 word';
  else if (nudges && wheelOn) chip = 'Wheel: moves the end';
  display.update({
    title: 'Hover select',
    note: locked || phase === 'pending' ? 'Typing off' : '',
    caps,
    chip,
    hint:
      initials && acronymLive
        ? phase === 'pending'
          ? 'Acronym: a format now goes on the first letter of each word. Q or Esc drops the span.'
          : phase === 'stacking'
            ? 'Acronym: another format now goes on the first letter of each of these words.'
            : 'Acronym: a format now goes on the first letter of each selected word.'
        : phase === 'pending'
        ? held
          ? 'Glide or roll to the last word, then let go of the key. Q or Esc drops the span.'
          : dwells
          ? 'Glide or roll to the last word, then press a format or rest there. Q or Esc drops the span.'
          : 'Glide or roll to the last word, then press a format. Q or Esc drops the span.'
        : phase === 'stacking'
          ? nudges && wheelOn
            ? 'Press another format to add it, or roll the wheel to move the end of these words.'
            : 'Press another format to add it to the same words.'
          : selected
            ? 'A format key applies to the selection.'
            : overText
              ? holds
                ? 'Hold a key and glide, or tap it to start a span on this word.'
                : 'Press a key to start a span on this word.'
              : 'Point at text.',
  });
}
