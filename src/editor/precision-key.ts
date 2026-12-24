/**
 * The precision key: held, it makes whichever end of a selection is
 * being placed exact to the character instead of a whole word. In
 * hover select it is the first of the mode's four keys. An ordinary
 * mouse drag, with no mode armed, has a precision key of its own
 * (`dragPrecisionKey`, none by default): hover select's may be a
 * letter, which must not change what a drag does just by being held.
 *
 * The chunk key is its opposite and lives here too: held while a hover
 * span is pending, it makes the far end move a phrase at a time. So
 * does the acronym key, which decides what a format key marks: held,
 * the format goes on the first letter of each word of the span and
 * not on the whole of it. All three share the latch setting and the
 * listeners that watch for changes.
 *
 * Each key's state is one module-level flag, read by the selection code
 * at the moment an end is placed. Key-down and key-up come from capture-phase
 * listeners, and a window blur counts as a release, since the key-up of
 * a key held while the window loses focus never arrives.
 */
import { settings } from './settings.js';
import { keyLike, releasesSlot } from './hover-select-keys.js';
import type { SlotKey } from './hover-select-core.js';

let held = false;
let latched = false;
const listeners = new Set<() => void>();

/** Whether the end being placed right now should be exact. */
export function precisionHeld(): boolean {
  return held || latched;
}

export function onPrecisionChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit(): void {
  for (const fn of listeners) fn();
}

function set(next: boolean): void {
  if (held === next) return;
  held = next;
  emit();
}

/** A press of the precision key. With the latch setting on, a press
 *  flips the latch and nothing needs holding. */
export function precisionKeyDown(): void {
  if (settings.get('precisionKeyLatches')) {
    latched = !latched;
    emit();
    return;
  }
  set(true);
}

export function precisionKeyUp(): void {
  set(false);
}

/** Drop the latches: they last for one span. */
export function resetPrecisionLatch(): void {
  if (!latched && !chunkLatched) return;
  latched = false;
  chunkLatched = false;
  emit();
}

/** Forget held keys whose release was not seen. */
export function releasePrecision(): void {
  const was = held || chunk || acronym;
  held = false;
  chunk = false;
  acronym = false;
  if (was) emit();
}

let chunk = false;
let chunkLatched = false;

/** Whether the far end should move by chunks. The precision key wins
 *  when both are down. */
export function chunkHeld(): boolean {
  return (chunk || chunkLatched) && !precisionHeld();
}

export function chunkKeyDown(): void {
  if (settings.get('precisionKeyLatches')) {
    chunkLatched = !chunkLatched;
    emit();
    return;
  }
  if (chunk) return;
  chunk = true;
  emit();
}

export function chunkKeyUp(): void {
  if (!chunk) return;
  chunk = false;
  emit();
}

let acronym = false;
let acronymLatched = false;

/** Whether a format key pressed now should mark first letters only. */
export function acronymHeld(): boolean {
  return acronym || acronymLatched;
}

export function acronymKeyDown(): void {
  if (settings.get('precisionKeyLatches')) {
    acronymLatched = !acronymLatched;
    emit();
    return;
  }
  if (acronym) return;
  acronym = true;
  emit();
}

export function acronymKeyUp(): void {
  if (!acronym) return;
  acronym = false;
  emit();
}

/** Drop the acronym latch. It outlasts the other two: a second format
 *  on the same words is still part of the span it was set for, so it
 *  is dropped when those words are done with, not when the first
 *  format lands. */
export function resetAcronymLatch(): void {
  if (!acronymLatched) return;
  acronymLatched = false;
  emit();
}

let dragDepth = 0;
let removeDragListeners: (() => void) | null = null;

/**
 * Listen for the drag precision key for the length of one mouse-drag
 * selection. Outside a drag the key keeps its ordinary meaning, so the
 * listeners exist only between these two calls, and not at all when no
 * key is set. `onChange` runs when the key goes down or up, so the
 * drag can re-place its end without waiting for the pointer to move.
 */
export function beginDragPrecision(onChange: () => void): void {
  const key = settings.get('dragPrecisionKey');
  if (key === '') return;
  if (dragDepth++ > 0) return;
  const slot: SlotKey = { by: 'chord', value: key, label: '', printing: false };
  const onDown = (e: KeyboardEvent): void => {
    if (keyLike(e).chord !== key) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    precisionKeyDown();
    onChange();
  };
  const onUp = (e: KeyboardEvent): void => {
    if (!releasesSlot(e, slot)) return;
    precisionKeyUp();
    onChange();
  };
  window.addEventListener('keydown', onDown, true);
  window.addEventListener('keyup', onUp, true);
  window.addEventListener('blur', releasePrecision);
  removeDragListeners = () => {
    window.removeEventListener('keydown', onDown, true);
    window.removeEventListener('keyup', onUp, true);
    window.removeEventListener('blur', releasePrecision);
  };
}

export function endDragPrecision(): void {
  if (dragDepth === 0) return;
  if (--dragDepth > 0) return;
  removeDragListeners?.();
  removeDragListeners = null;
  releasePrecision();
  resetPrecisionLatch();
}
