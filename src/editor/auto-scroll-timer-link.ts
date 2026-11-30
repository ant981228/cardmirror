/**
 * "Start and pause Auto-Scroll with the timer" (`autoScrollWithTimer`, off by
 * default). The clock leads:
 *
 *   - pressing the Auto-Scroll button also starts the speech clock;
 *   - the timer's own Start button never starts Auto-Scroll;
 *   - when the clock is paused while Auto-Scroll runs, Auto-Scroll stops; and
 *   - stopping Auto-Scroll, however it stops (its button, Stop on the speed
 *     card, Escape, scrolling by hand, the end of the document), leaves the
 *     clock running. (Until 2026-11-29 it paused the clock too; the user found
 *     the clock stopping when they only turned the scroll off.)
 *
 * Only the speech countdown is touched: a prep clock is never started or paused
 * from here, and with no speech time loaded (which would start a count-up
 * stopwatch) the clock is left alone.
 */

import { settings } from './settings.js';
import { getTimerState, startTimer, subscribeTimer } from './timer-state.js';
import { isAutoScrolling, stopAutoScroll } from './auto-scroll.js';

/** Start the speech clock for an Auto-Scroll run that is starting. Returns true
 *  when it was this call that started the clock (so a start that then fails can
 *  undo it). */
export function startClockWithAutoScroll(): boolean {
  if (!settings.get('autoScrollWithTimer')) return false;
  const s = getTimerState();
  if (s.running) return false;
  if (s.mode !== 'speech' || s.stopwatch || s.speechBaseRemainingMs <= 0) return false;
  startTimer();
  return getTimerState().running;
}

let mounted = false;

/** Stop Auto-Scroll when the clock goes from running to paused (any window's
 *  pause button, a reset, the clock running out). */
export function mountAutoScrollTimerLink(): void {
  if (mounted) return;
  mounted = true;
  let wasRunning = getTimerState().running;
  subscribeTimer((s) => {
    const paused = wasRunning && !s.running;
    wasRunning = s.running;
    if (paused && settings.get('autoScrollWithTimer') && isAutoScrolling()) stopAutoScroll();
  });
}
