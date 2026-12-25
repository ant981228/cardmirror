/**
 * Hover select, the parts with no DOM in them: which keys are the
 * mode's four slots, where the two ends of a span land, how the wheel
 * moves the far end, and how a stream of wheel events is read. The
 * plugin (`hover-select-plugin.ts`) and the pointer tracking
 * (`hover-select-ui.ts`) are thin over these, which is what lets the
 * rules be tested without a browser.
 *
 * A span has an anchor, placed by the first key press, and a far end
 * (the head) that follows the pointer or the wheel until a second key
 * press applies a format. Each end is a whole word unless the
 * precision key was held when that end was placed, and the far end
 * moves a phrase at a time while the chunk key is held.
 */
import type { Node as PMNode } from 'prosemirror-model';
import {
  flatFormat,
  nextCharPos,
  nextWordEnd,
  nextWordStart,
  pointedUnit,
  prevCharPos,
  prevWordEnd,
  prevWordStart,
  unitAt,
  wordsIn,
  type TextBlock,
} from './text-units.js';

// ─── The four keys ────────────────────────────────────────────────

/** Slot order is fixed: a resting place for four fingers. */
export const SLOT_PRECISION = 0;
export const SLOT_UNDERLINE = 1;
export const SLOT_EMPHASIS = 2;
export const SLOT_HIGHLIGHT = 3;
export type FormatSlot = 1 | 2 | 3;

export type HoverKeyPreset = 'frow' | 'homerow' | 'custom';

export interface HoverKeyConfig {
  preset: HoverKeyPreset;
  /** First of four consecutive F keys, 2 to 9. */
  fRowStart: number;
  /** First of four adjacent home-row keys, as its letter on a US
   *  layout: `a` to `j`. */
  homeRowStart: string;
  /** One key string per slot, in the format the ribbon's key
   *  bindings use (`F8`, `Alt-q`, `d`). */
  custom: readonly string[];
}

export const HOME_ROW: readonly { code: string; label: string }[] = [
  { code: 'KeyA', label: 'A' },
  { code: 'KeyS', label: 'S' },
  { code: 'KeyD', label: 'D' },
  { code: 'KeyF', label: 'F' },
  { code: 'KeyG', label: 'G' },
  { code: 'KeyH', label: 'H' },
  { code: 'KeyJ', label: 'J' },
  { code: 'KeyK', label: 'K' },
  { code: 'KeyL', label: 'L' },
  { code: 'Semicolon', label: ';' },
];
/** Letters a home-row preset may start on (it needs three more keys
 *  to its right). */
export const HOME_ROW_STARTS: readonly string[] = ['a', 's', 'd', 'f', 'g', 'h', 'j'];

export interface SlotKey {
  /** What the key event is compared against: the produced key (`F9`),
   *  the physical key (`KeyD`), or a whole chord string. */
  by: 'key' | 'code' | 'chord';
  value: string;
  /** What the cap shows. */
  label: string;
  /** A key that types a character when pressed alone. */
  printing: boolean;
}

function chordIsPrinting(chord: string): boolean {
  if (chord === '') return false;
  const parts = chord.split('-');
  const main = parts[parts.length - 1] ?? '';
  const mods = parts.slice(0, -1).filter((m) => m !== 'Shift');
  if (mods.length > 0) return false;
  return main.length === 1 || main === 'Space';
}

function chordLabel(chord: string): string {
  if (chord === '') return '—';
  const parts = chord.split('-');
  const main = parts.pop() ?? '';
  return [...parts, main.length === 1 ? main.toUpperCase() : main].join('+');
}

/** The four slot keys a configuration means. An out-of-range start
 *  falls back to the preset's default, so a damaged setting still
 *  yields four working keys. */
export function resolveSlots(cfg: HoverKeyConfig): SlotKey[] {
  if (cfg.preset === 'homerow') {
    let i = HOME_ROW.findIndex((k) => k.label.toLowerCase() === cfg.homeRowStart.toLowerCase());
    if (i < 0 || i > HOME_ROW.length - 4) i = 0;
    return HOME_ROW.slice(i, i + 4).map((k) => ({ by: 'code', value: k.code, label: k.label, printing: true }));
  }
  if (cfg.preset === 'custom') {
    return [0, 1, 2, 3].map((i) => {
      const chord = cfg.custom[i] ?? '';
      return { by: 'chord', value: chord, label: chordLabel(chord), printing: chordIsPrinting(chord) };
    });
  }
  const start = Number.isInteger(cfg.fRowStart) && cfg.fRowStart >= 2 && cfg.fRowStart <= 9 ? cfg.fRowStart : 8;
  return [0, 1, 2, 3].map((i) => ({ by: 'key', value: `F${start + i}`, label: `F${start + i}`, printing: false }));
}

/** The parts of a key event the slot match needs. `chord` is the
 *  event as a ribbon key string. */
export interface KeyLike {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  chord: string;
}

/** Which slot a key event is, or -1. The F-row and home-row presets
 *  match the bare key only, so a chord on the same key (Alt-F11) still
 *  reaches its own command. */
export function slotOf(slots: readonly SlotKey[], e: KeyLike): number {
  const bare = !e.ctrlKey && !e.metaKey && !e.altKey;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i]!;
    if (s.value === '') continue;
    if (s.by === 'chord') {
      if (e.chord === s.value) return i;
    } else if (bare && !e.shiftKey) {
      if (s.by === 'key' ? e.key === s.value : e.code === s.value) return i;
    }
  }
  return -1;
}

/** A key that would type a character into the document: one character
 *  (or Enter, which types a line), with no Ctrl, Cmd or Alt. */
export function isTypingKey(e: KeyLike): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  return e.key.length === 1 || e.key === 'Enter';
}

/** Typing is off for as long as the mode is armed when any slot sits on
 *  a key that types; otherwise only while a span is pending, so nothing
 *  types over the span. */
export function typingLocked(slots: readonly SlotKey[], spanPending: boolean): boolean {
  return spanPending || slots.some((s) => s.printing);
}

// ─── The ordinary formatting keys ─────────────────────────────────

/**
 * How one of the editor's ordinary formatting commands is aimed while
 * hover select has the text cursor hidden:
 *   - `'word'`: at the pointed word, selected for the command. For
 *     formats that act on a selection.
 *   - `'cursor'`: at the pointed place, as a bare cursor. For commands
 *     that act on the paragraph or the card the cursor is in.
 */
export type PointerAim = 'word' | 'cursor';

const POINTER_AIMS: Readonly<Record<string, PointerAim>> = {
  applyCite: 'word',
  applyUnderline: 'word',
  toggleUnderlineTyping: 'word',
  applyEmphasis: 'word',
  applyEmphasisAndShading: 'word',
  emphasizeAcronym: 'word',
  applyHighlight: 'word',
  highlightAcronym: 'word',
  underlineAcronym: 'word',
  applyShading: 'word',
  clearToNormal: 'word',
  toggleBold: 'word',
  toggleItalic: 'word',
  toggleStrikethrough: 'word',
  toggleSuperscript: 'word',
  toggleSubscript: 'word',
  toggleCase: 'word',
  setPocket: 'cursor',
  setHat: 'cursor',
  setBlock: 'cursor',
  setTag: 'cursor',
  setAnalytic: 'cursor',
  setUndertag: 'cursor',
  shrink: 'cursor',
  smartShrink: 'cursor',
  regrow: 'cursor',
  condenseDefault: 'cursor',
  condenseNoIntegrity: 'cursor',
  condenseNoIntegrityWithPilcrows: 'cursor',
  condenseWithWarning: 'cursor',
  condenseAndShrink: 'cursor',
  uncondense: 'cursor',
};

/** Every command id that has an aim, for checks that the list keeps up
 *  with the editor's commands. */
export function pointerAimedCommandIds(): string[] {
  return Object.keys(POINTER_AIMS);
}

/**
 * The aim for a command, or null when the command is not a formatting
 * command and keeps its ordinary meaning in hover select.
 *
 * While hover select hides the text cursor, a formatting key would
 * otherwise act at a place nothing on screen points to. These commands
 * act where the pointer is instead: "the pointer is the cursor".
 */
export function pointerAimFor(commandId: string | null): PointerAim | null {
  if (commandId === null) return null;
  return Object.prototype.hasOwnProperty.call(POINTER_AIMS, commandId) ? POINTER_AIMS[commandId]! : null;
}

/**
 * Whether an ordinary formatting key is taken over and aimed by hover
 * select, or left to act as it does outside the mode.
 *
 * It is taken over while a span is open (it applies to the span), and
 * while typing is off for the whole mode (the text cursor is hidden).
 * It is left alone when a selection made some other way is showing,
 * which is a visible target of its own, and when typing is on, because
 * the text cursor is then on screen.
 */
export function ordinaryKeyIsAimed(input: {
  phase: 'idle' | 'pending' | 'stacking';
  typingOffForMode: boolean;
  otherSelectionShowing: boolean;
}): boolean {
  if (input.phase === 'pending') return true;
  if (input.otherSelectionShowing) return false;
  return input.typingOffForMode;
}

// ─── Where the ends land ──────────────────────────────────────────

export interface HoverAnchor {
  /** The anchor word, with the spaces after it, as a double-click
   *  selects it. Equal to `point` on both sides for an exact anchor. */
  from: number;
  to: number;
  /** The position the pointer resolved to at the first press. */
  point: number;
  /** Placed with the precision key held: the anchor is `point`, not a
   *  word. */
  exact: boolean;
}

/** The anchor a first press at `pos` places, or null where there is no
 *  text to anchor on. */
export function anchorAt(doc: PMNode, pos: number, precise: boolean): HoverAnchor | null {
  if (precise) {
    return unitAt(doc, pos) ? { from: pos, to: pos, point: pos, exact: true } : null;
  }
  const aimed = pointedUnit(doc, pos);
  if (!aimed) return null;
  const word = unitAt(doc, aimed.from, true) ?? aimed;
  return { from: word.from, to: word.to, point: pos, exact: false };
}

const leftEdge = (a: HoverAnchor): number => (a.exact ? a.point : a.from);
const rightEdge = (a: HoverAnchor): number => (a.exact ? a.point : a.to);

/** Whether a far end sits on the anchor itself: the span is then the
 *  anchor word (or empty, for an exact anchor). */
export function headOnAnchor(a: HoverAnchor, head: number): boolean {
  return head >= leftEdge(a) && head <= rightEdge(a);
}

/** How many times its size the precision magnifier draws text, and,
 *  with slower aim, how many pixels the pointer travels for one of the
 *  far end's. */
export const AIM_GAIN = 3;

/** Where slower aim began: a document x, and the pointer x that stood
 *  for it. */
export interface AimOrigin {
  docX: number;
  ptrX: number;
}

/** The document x the pointer stands for under slower aim: it moves
 *  one pixel for every `gain` the pointer moves from the origin. */
export function slowAimX(o: AimOrigin, ptrX: number, gain = AIM_GAIN): number {
  return o.docX + (ptrX - o.ptrX) / gain;
}

/** Where the magnifier draws document x on screen: enlarged `gain`
 *  times about the aim, which it puts at the pointer. */
export function loupeX(docX: number, aimX: number, ptrX: number, gain = AIM_GAIN): number {
  return ptrX + (docX - aimX) * gain;
}

/** How long a format key has to stay down on the first word for its
 *  release to apply there. Under it, a press and release with the far
 *  end still on that word is a tap, which leaves the span open. */
export const HOLD_ONE_WORD_MS = 350;

/** Whether letting go of the key that started a span applies its
 *  format ("hold to apply"). It does once the far end has left the
 *  first word, or after a deliberate hold on that word. */
export function releaseApplies(farEndMoved: boolean, heldMs: number): boolean {
  return farEndMoved || heldMs >= HOLD_ONE_WORD_MS;
}

/** The far end a pointer at `pos` asks for. With `precise` it is the
 *  position itself; otherwise the outer edge of the word under the
 *  pointer, on the side away from the anchor. */
export function headForPointer(doc: PMNode, a: HoverAnchor, pos: number, precise: boolean): number {
  const right = pos >= rightEdge(a);
  const left = pos <= leftEdge(a);
  if (!right && !left) return pos; // inside a word anchor
  if (precise) return pos;
  const unit = unitAt(doc, pos);
  if (!unit) return pos;
  return right ? unit.to : unit.from;
}

/** The selection for an anchor and a far end, as ProseMirror's anchor
 *  and head. A word anchor stays whole whichever side the far end is
 *  on. */
export function spanFor(a: HoverAnchor, head: number): { anchor: number; head: number } {
  if (head > rightEdge(a)) return { anchor: leftEdge(a), head };
  if (head < leftEdge(a)) return { anchor: rightEdge(a), head };
  return { anchor: a.from, head: a.to };
}

// ─── Chunks ───────────────────────────────────────────────────────

/** What one step of the far end covers. */
export type StepUnit = 'word' | 'char' | 'chunk';

/** The words of a stepping range, for chunk lookups. */
export interface ChunkModel {
  blocks: readonly TextBlock[];
  words: readonly { from: number; to: number }[];
}

export function chunkModel(blocks: readonly TextBlock[]): ChunkModel {
  return { blocks, words: wordsIn(blocks) };
}

/** The most words one chunk step covers when nothing in the text says
 *  where to stop. */
export const CHUNK_MAX_WORDS = 10;

/** Punctuation that ends a clause when it stands in the gap between
 *  two words with a space beside it. An apostrophe, a hyphen inside a
 *  compound and a full stop inside a number have no space, so they do
 *  not count. */
const CLAUSE_MARK = /[,;:()[\]{}"“”«»—–…!?.]|\s-\s/;

/** Words a long run with no punctuation is split in front of. */
const JOINERS = new Set([
  'and', 'or', 'but', 'that', 'which', 'who', 'because', 'although', 'though',
  'while', 'if', 'unless', 'until', 'when', 'where', 'since', 'than',
]);

function blockHolding(blocks: readonly TextBlock[], pos: number): TextBlock | null {
  for (const b of blocks) if (pos >= b.start && pos <= b.start + b.text.length) return b;
  return null;
}

/**
 * Whether a chunk ends after word `i`: at the end of a paragraph, at
 * clause or sentence punctuation, or where the formatting changes (the
 * edge of an underlined, emphasized or highlighted run).
 *
 * These are tests on characters and marks, not a parse, so text that
 * is not ordinary prose (a cut fragment, a list, a line with no
 * punctuation at all) cannot make them fail: it only yields fewer
 * boundaries, and `CHUNK_MAX_WORDS` bounds the step.
 */
export function chunkBreakAfter(m: ChunkModel, i: number): boolean {
  const w = m.words[i];
  const next = m.words[i + 1];
  if (!w) return false;
  if (!next) return true;
  const b = blockHolding(m.blocks, w.from);
  if (!b || next.from > b.start + b.text.length) return true;
  const gap = b.text.slice(w.to - b.start, next.from - b.start);
  if (/\s/.test(gap) && CLAUSE_MARK.test(gap)) return true;
  if (b.node) {
    const f = flatFormat(b.node);
    if (f[w.to - b.start - 1] !== f[next.from - b.start]) return true;
  }
  return false;
}

function joinerFollows(m: ChunkModel, i: number): boolean {
  const next = m.words[i + 1];
  if (!next) return false;
  const b = blockHolding(m.blocks, next.from);
  if (!b) return false;
  return JOINERS.has(b.text.slice(next.from - b.start, next.to - b.start).toLowerCase());
}

/** The last word of the chunk that runs on from word `i`. With no
 *  boundary within `CHUNK_MAX_WORDS`, the chunk stops in front of the
 *  last joining word in that stretch, else at the limit. */
export function chunkEndIndex(m: ChunkModel, i: number): number {
  const n = m.words.length;
  let soft = -1;
  for (let j = i; j < n; j++) {
    if (chunkBreakAfter(m, j)) return j;
    if (j - i + 1 >= CHUNK_MAX_WORDS) return soft >= 0 ? soft : j;
    if (joinerFollows(m, j)) soft = j;
  }
  return Math.max(0, n - 1);
}

/** The first word of the chunk that runs back from word `i`. */
export function chunkStartIndex(m: ChunkModel, i: number): number {
  let soft = -1;
  for (let j = i; j >= 0; j--) {
    if (j === 0 || chunkBreakAfter(m, j - 1)) return j;
    if (i - j + 1 >= CHUNK_MAX_WORDS) return soft >= 0 ? soft : j;
    if (joinerFollows(m, j - 1)) soft = j;
  }
  return 0;
}

/** Index of the first word that ends after `pos`, or -1. */
function firstEndingAfter(words: ChunkModel['words'], pos: number): number {
  let lo = 0;
  let hi = words.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid]!.to <= pos) lo = mid + 1;
    else hi = mid;
  }
  return lo < words.length ? lo : -1;
}

/** Index of the last word that starts before `pos`, or -1. */
function lastStartingBefore(words: ChunkModel['words'], pos: number): number {
  let lo = 0;
  let hi = words.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid]!.from < pos) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** The far end the chunk key asks for when the pointer is over the
 *  unit `[from, to]`: the end of the chunk that unit is in, on the
 *  side away from the anchor. */
export function chunkHeadFor(m: ChunkModel, a: HoverAnchor, from: number, to: number): number {
  if (from >= rightEdge(a)) {
    const k = firstEndingAfter(m.words, from);
    return k < 0 ? to : m.words[chunkEndIndex(m, k)]!.to;
  }
  if (to <= leftEdge(a)) {
    const k = lastStartingBefore(m.words, to);
    return k < 0 ? from : m.words[chunkStartIndex(m, k)]!.from;
  }
  return a.point;
}

/** Whether a far end at `head` rests on a place a span is likely to
 *  end: the last word of a chunk when the span runs forward, the first
 *  word of one when it runs back. */
export function restsOnBoundary(m: ChunkModel, a: HoverAnchor, head: number): boolean {
  if (head > rightEdge(a)) {
    const k = lastStartingBefore(m.words, head);
    return k >= 0 && m.words[k]!.to <= head && chunkBreakAfter(m, k);
  }
  if (head < leftEdge(a)) {
    const k = firstEndingAfter(m.words, head);
    return k >= 0 && m.words[k]!.from >= head && (k === 0 || chunkBreakAfter(m, k - 1));
  }
  return false;
}

/** One wheel notch. `dir` 1 is toward the end of the document. A notch
 *  counts words, not units: the punctuation and spaces between two
 *  words are crossed with the word, and the far end never rests on a
 *  space. Rolling back shrinks the span to the anchor, then grows it on
 *  the other side. With `unit` `char` a notch is one character; with
 *  `chunk` (and a `model`) it runs to the next chunk boundary. `moved`
 *  is false at the edge of the range. */
export function wheelStep(
  blocks: readonly TextBlock[],
  a: HoverAnchor,
  head: number,
  dir: 1 | -1,
  unit: StepUnit,
  bounds: { from: number; to: number },
  model?: ChunkModel,
): { head: number; moved: boolean } {
  const L = leftEdge(a);
  const R = rightEdge(a);
  const onAnchor = headOnAnchor(a, head);
  let next: number | null;
  if (unit === 'char') {
    const from = onAnchor ? (dir === 1 ? R : L) : head;
    next = dir === 1 ? nextCharPos(blocks, from) : prevCharPos(blocks, from);
  } else if (unit === 'chunk' && model) {
    const ws = model.words;
    if (dir === 1) {
      const k = firstEndingAfter(ws, onAnchor ? R : head);
      if (onAnchor || head > R) {
        next = k < 0 ? null : ws[chunkEndIndex(model, k)]!.to;
      } else {
        const after = k < 0 ? undefined : ws[chunkEndIndex(model, k) + 1];
        next = after && after.from < L ? after.from : L;
      }
    } else {
      const k = lastStartingBefore(ws, onAnchor ? L : head);
      if (onAnchor || head < L) {
        next = k < 0 ? null : ws[chunkStartIndex(model, k)]!.from;
      } else {
        const s = k < 0 ? 0 : chunkStartIndex(model, k);
        const before = s > 0 ? ws[s - 1] : undefined;
        next = before && before.to > R ? before.to : R;
      }
    }
  } else if (dir === 1) {
    if (onAnchor || head > R) {
      next = nextWordEnd(blocks, onAnchor ? R : head);
    } else {
      next = nextWordStart(blocks, head);
      if (next === null || next >= L) next = L;
    }
  } else if (onAnchor || head < L) {
    next = prevWordStart(blocks, onAnchor ? L : head);
  } else {
    next = prevWordEnd(blocks, head);
    if (next === null || next <= R) next = R;
  }
  if (next === null || next < bounds.from || next > bounds.to) return { head, moved: false };
  if (next === head) return { head, moved: false };
  // Landing on the anchor from outside always counts as a move: the
  // span shrank to the anchor word.
  return { head: next, moved: true };
}

// ─── Reading the wheel ────────────────────────────────────────────

export type WheelMode = 'auto' | 'on' | 'off';

/** The fields of a wheel event the reader uses. `wheelDeltaY` is the
 *  legacy field browsers still fill in: a notched wheel reports whole
 *  multiples of 120 there, on every desktop platform, while a trackpad
 *  reports three times its pixel delta. */
export interface WheelLike {
  deltaY: number;
  deltaX: number;
  deltaMode: number;
  wheelDeltaY?: number;
  ctrlKey: boolean;
  timeStamp: number;
}

export interface WheelReaderOptions {
  mode: WheelMode;
  /** Delta units per step for streams that are not whole notches. */
  stepSize: number;
}

/** Events closer together than this belong to one gesture. */
const GESTURE_GAP_MS = 200;
/** At most one step per this many milliseconds: a free-spinning wheel
 *  delivers dozens of notches in one flick. */
const MIN_STEP_GAP_MS = 20;
/** Forced-on mode tames trackpad momentum with a longer gap and a
 *  larger step. */
const FORCED_STEP_GAP_MS = 100;
const FORCED_STEP_SCALE = 3;
/** An event this small in auto mode marks the gesture as a trackpad's. */
const NOTCH_MIN_DELTA = 50;
const LINES_PER_NOTCH = 3;

/**
 * Turns a stream of wheel events into far-end steps, or says the
 * stream is not a wheel's and should scroll the page.
 *
 * In auto mode a gesture extends only while every event in it looks
 * like a notch: line-mode deltas, whole multiples of 120 in the legacy
 * field, or pixel deltas of 50 or more, with no sideways component.
 * One event that fails marks the whole gesture as a trackpad's, so a
 * swipe that happens to contain a notch-sized event does not start
 * selecting halfway through.
 */
export class WheelReader {
  private total = 0;
  private lastT = -Infinity;
  private lastDir = 0;
  private lastStepT = -Infinity;
  private gestureIsTrackpad = false;

  reset(): void {
    this.total = 0;
    this.lastT = -Infinity;
    this.lastDir = 0;
    this.gestureIsTrackpad = false;
  }

  /** Signed steps to take for this event (positive = toward the end of
   *  the document), or null when the event should scroll the page. */
  read(e: WheelLike, opts: WheelReaderOptions): number | null {
    if (opts.mode === 'off' || e.ctrlKey) return null;
    const t = e.timeStamp;
    const newGesture = t - this.lastT > GESTURE_GAP_MS;
    if (newGesture) {
      this.total = 0;
      this.lastDir = 0;
      this.gestureIsTrackpad = false;
    }
    this.lastT = t;
    if (e.deltaY === 0) {
      if (opts.mode === 'auto' && e.deltaX !== 0) this.gestureIsTrackpad = true;
      return opts.mode === 'auto' ? null : 0;
    }
    const dir = e.deltaY > 0 ? 1 : -1;
    if (dir !== this.lastDir) this.total = 0;
    this.lastDir = dir;

    const legacy = e.wheelDeltaY ?? 0;
    const wholeNotches = e.deltaMode === 0 && legacy !== 0 && legacy % 120 === 0 ? Math.abs(legacy) / 120 : 0;

    if (opts.mode === 'auto') {
      const notchLike =
        e.deltaX === 0 && (e.deltaMode !== 0 || wholeNotches > 0 || Math.abs(e.deltaY) >= NOTCH_MIN_DELTA);
      if (!notchLike) this.gestureIsTrackpad = true;
      if (this.gestureIsTrackpad) return null;
    }

    const forced = opts.mode === 'on' && wholeNotches === 0 && e.deltaMode === 0;
    const stepSize = Math.max(1, opts.stepSize) * (forced ? FORCED_STEP_SCALE : 1);
    let units: number;
    if (wholeNotches > 0) units = wholeNotches * stepSize;
    else if (e.deltaMode === 1) units = (Math.abs(e.deltaY) / LINES_PER_NOTCH) * stepSize;
    else if (e.deltaMode === 2) units = Math.abs(e.deltaY) * stepSize;
    else units = Math.abs(e.deltaY);
    this.total += units;

    let steps = Math.floor(this.total / stepSize + 1e-9);
    if (steps === 0) return 0;
    const gap = forced ? FORCED_STEP_GAP_MS : MIN_STEP_GAP_MS;
    const allowed = this.lastStepT === -Infinity ? steps : Math.floor((t - this.lastStepT) / gap);
    steps = Math.min(steps, Math.max(0, allowed), 4);
    // Whatever the rate limit refuses is dropped, not owed: a flick
    // must not keep stepping after the wheel has stopped.
    this.total = Math.min(this.total - steps * stepSize, stepSize - 1e-9);
    if (this.total < 0) this.total = 0;
    if (steps === 0) return 0;
    this.lastStepT = t;
    return dir * steps;
  }
}

// ─── Small rules ──────────────────────────────────────────────────

/** A second format key applies to the same span until the pointer has
 *  moved this far. */
export const STACK_MOVE_PX = 6;
/** After a wheel step the pointer has to move this far before it takes
 *  the far end back: a hand resting on a mouse twitches. */
export const WHEEL_HOLD_PX = 12;
/** A press that moves this far is a drag, and takes over. */
export const DRAG_START_PX = 3;

export function movedBeyond(ax: number, ay: number, bx: number, by: number, px: number): boolean {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy > px * px;
}

/** Words between two positions, for the announcement after a commit. */
export function countWords(doc: PMNode, from: number, to: number): number {
  const text = doc.textBetween(Math.min(from, to), Math.max(from, to), ' ', ' ');
  const m = text.match(/[\p{L}\p{N}'’]+/gu);
  return m ? m.length : 0;
}
