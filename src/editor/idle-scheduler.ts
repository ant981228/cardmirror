/**
 * Debounced idle scheduler, with a setTimeout fallback for browsers
 * that don't support `requestIdleCallback`.
 *
 * Used by the editor and multi-pane shell to push per-pause "heavy"
 * work (nav rebuild, word count, comments GC, comments column
 * render) out of a typing burst. A finite `delay` is a real quiet
 * period: the work waits `delay` ms (re-armed by each cancel +
 * reschedule), then for the next idle frame, capped at another
 * `delay` ms. requestIdleCallback alone was NOT a debounce — the
 * browser has an idle frame between nearly any two keystrokes, so
 * the O(doc) burst ran after every key (~75ms per key on a
 * 25M-character file).
 *
 * `delay: Infinity` means no quiet period and NO cap: run only on a
 * genuinely idle frame, however long that takes. Callers whose work
 * is a monolithic main-thread block (the palette's file parses) use
 * it so the work can never be forced into an active typing burst.
 *
 * The quiet period can be bounded. A caller that passes the handle it is
 * replacing (`prev`) keeps that burst's deadline: an edit stream with
 * no `delay` gap still runs the work `maxWait` ms after its first edit,
 * plus at most `delay` for the idle frame. A partner's co-edit batches
 * arrive about every 120ms while they type, so without the bound the
 * outline, word count and comments could stay stale for as long as
 * the partner kept typing. Callers null their handle when the work
 * runs, so the next burst starts a fresh deadline.
 *
 * The heavy-update callers pass `prev` only for a burst that includes
 * a partner's edit. A burst of the user's own typing passes none, so
 * it waits for a real pause however long it runs: the work is the
 * dominant cost on a large document and stays off the typing path.
 */

export interface IdleHandle {
  timer: ReturnType<typeof setTimeout> | null;
  idle: number | null;
  /** Date.now() by which this burst's quiet wait ends regardless. */
  deadline: number;
}

export function scheduleIdle(
  callback: () => void,
  delay = 200,
  prev: IdleHandle | null = null,
  maxWait = 1000,
): IdleHandle {
  const now = Date.now();
  const deadline = prev ? prev.deadline : now + maxWait;
  const handle: IdleHandle = { timer: null, idle: null, deadline };
  const hasIdle = typeof requestIdleCallback === 'function';
  if (!Number.isFinite(delay)) {
    // The fallback can't observe idleness; 1s approximates "probably
    // between bursts".
    if (hasIdle) handle.idle = requestIdleCallback(() => callback());
    else handle.timer = setTimeout(callback, 1000);
    return handle;
  }
  handle.timer = setTimeout(() => {
    handle.timer = null;
    // Past the deadline the idle wait shrinks too; each reschedule
    // would otherwise restart its cap.
    const left = deadline + delay - Date.now();
    // The IdleDeadline arg is unused — our heavy callbacks run to
    // completion regardless of how much budget the browser advertised.
    if (hasIdle && left > 0) handle.idle = requestIdleCallback(() => callback(), { timeout: Math.min(delay, left) });
    else callback();
  }, Math.max(0, Math.min(delay, deadline - now)));
  return handle;
}

export function cancelIdle(handle: IdleHandle): void {
  if (handle.timer !== null) clearTimeout(handle.timer);
  if (handle.idle !== null && typeof cancelIdleCallback === 'function') cancelIdleCallback(handle.idle);
  handle.timer = null;
  handle.idle = null;
}
