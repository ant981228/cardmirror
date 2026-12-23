/**
 * The precision key: held, it makes whichever end of a selection is
 * being placed exact to the character instead of a whole word. It is
 * the first of the four hover-select keys, and it also works during an
 * ordinary mouse drag when no mode is armed.
 *
 * Its state is one module-level flag, read by the selection code at the
 * moment an end is placed. Key-down and key-up come from capture-phase
 * listeners, and a window blur counts as a release, since the key-up of
 * a key held while the window loses focus never arrives.
 */
import { settings } from './settings.js';
import { currentSlots, releasesSlot, slotOfEvent } from './hover-select-keys.js';
import { SLOT_PRECISION } from './hover-select-core.js';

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

/** Drop the latch: it lasts for one span. */
export function resetPrecisionLatch(): void {
  if (!latched) return;
  latched = false;
  emit();
}

/** Forget a held key whose release was not seen. */
export function releasePrecision(): void {
  set(false);
}

let dragDepth = 0;
let removeDragListeners: (() => void) | null = null;

/**
 * Listen for the precision key for the length of one mouse-drag
 * selection. Outside a drag the key keeps its ordinary meaning (it may
 * be a letter), so the listeners exist only between these two calls.
 * `onChange` runs when the key goes down or up, so the drag can
 * re-place its end without waiting for the pointer to move.
 */
export function beginDragPrecision(onChange: () => void): void {
  if (!settings.get('precisionKeyInDrags')) return;
  if (dragDepth++ > 0) return;
  const onDown = (e: KeyboardEvent): void => {
    if (slotOfEvent(e) !== SLOT_PRECISION) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    precisionKeyDown();
    onChange();
  };
  const onUp = (e: KeyboardEvent): void => {
    const slot = currentSlots()[SLOT_PRECISION];
    if (!slot || !releasesSlot(e, slot)) return;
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
