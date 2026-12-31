/**
 * The width the document text column is limited to.
 *
 * Two things can limit it. The user's own "Maximum text width"
 * (`maxTextWidthPx`) always wins when it is on. When it is off, hover
 * select borrows the limit for as long as it is armed
 * (`hoverSelectLimitsTextWidth`), so that lines are short enough to
 * cross with the pointer, and gives the full width back when it is
 * disarmed. The width it borrows is the one in the Maximum text width
 * box, which is kept while that setting is off
 * (`maxTextWidthChosenPx`).
 *
 * This module only answers "how wide, right now" and says when the
 * answer changes because hover select was armed or disarmed. Applying
 * the width to the page is `applyMaxTextWidth` in index.ts; a change to
 * either setting reaches it through the settings store as usual.
 */
import { settings } from './settings.js';

let hoverSelectArmed = false;
const listeners = new Set<() => void>();

/** The limit in force, in px; 0 = none. */
export function effectiveMaxTextWidthPx(): number {
  const own = settings.get('maxTextWidthPx');
  if (own > 0) return own;
  return hoverSelectArmed && settings.get('hoverSelectLimitsTextWidth') ? settings.get('maxTextWidthChosenPx') : 0;
}

/** Called by hover select when it is armed or disarmed. Listeners run
 *  only when that changes the limit in force. */
export function noteHoverSelectArmed(on: boolean): void {
  if (hoverSelectArmed === on) return;
  const before = effectiveMaxTextWidthPx();
  hoverSelectArmed = on;
  if (effectiveMaxTextWidthPx() === before) return;
  for (const fn of [...listeners]) fn();
}

/** Run `fn` when arming or disarming hover select changes the limit in
 *  force. It runs before the new limit is on the page, so it can note
 *  what is on screen first. Returns an unsubscribe function. */
export function onHoverSelectTextWidthChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
