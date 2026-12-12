/**
 * scheduleIdle's quiet period must be bounded for callers that pass the
 * handle they replace. A partner's co-edit batches arrive about every
 * 120ms while they type, with no 200ms gap, and each one re-armed the
 * heavy update (outline, word count, comments), so the outline stayed
 * stale for as long as the partner kept typing.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scheduleIdle, cancelIdle, type IdleHandle } from '../../src/editor/idle-scheduler.js';

describe('scheduleIdle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** requestIdleCallback that fires on the next tick (an idle browser). */
  function stubEagerIdle(): void {
    vi.stubGlobal('requestIdleCallback', (cb: () => void) => setTimeout(cb, 1));
    vi.stubGlobal('cancelIdleCallback', (id: ReturnType<typeof setTimeout>) => clearTimeout(id));
  }

  /** Mimic a dispatchTransaction caller: cancel the previous handle and
   *  schedule a fresh one passing the old, per edit; null it on run. */
  function editor(cb: () => void): () => void {
    let handle: IdleHandle | null = null;
    return () => {
      if (handle !== null) cancelIdle(handle);
      handle = scheduleIdle(() => {
        handle = null;
        cb();
      }, 200, handle);
    };
  }

  it('coalesces a short burst into one run after the pause', () => {
    stubEagerIdle();
    const run = vi.fn();
    const edit = editor(run);
    for (let i = 0; i < 6; i++) {
      edit();
      vi.advanceTimersByTime(120);
    }
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('runs a stream with no pause at the max wait, then debounces afresh', () => {
    stubEagerIdle();
    const run = vi.fn();
    const edit = editor(run);
    // Edits at 0, 120, … 960: never a 200ms gap.
    for (let i = 0; i < 9; i++) {
      edit();
      vi.advanceTimersByTime(i < 8 ? 120 : 39);
    }
    expect(run).not.toHaveBeenCalled(); // t = 999
    vi.advanceTimersByTime(2); // the first edit's 1000ms deadline, plus the idle tick
    expect(run).toHaveBeenCalledTimes(1);
    // The run nulled the handle, so the next edits get a fresh deadline
    // and wait for a pause again.
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(120);
      edit();
    }
    vi.advanceTimersByTime(190);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(20);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('keeps the bound when the browser is never idle', () => {
    // requestIdleCallback that only ever fires at its timeout.
    vi.stubGlobal('requestIdleCallback', (cb: () => void, opts?: { timeout?: number }) =>
      setTimeout(cb, opts?.timeout ?? 1e9),
    );
    vi.stubGlobal('cancelIdleCallback', (id: ReturnType<typeof setTimeout>) => clearTimeout(id));
    const run = vi.fn();
    const edit = editor(run);
    // Edits every 120ms; each cancels the pending idle wait.
    for (let t = 0; t < 1199; t += 120) {
      edit();
      vi.advanceTimersByTime(Math.min(120, 1199 - t));
    }
    expect(run).not.toHaveBeenCalled(); // t = 1199
    vi.advanceTimersByTime(1); // max wait + the 200ms idle cap
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('runs at the max wait without requestIdleCallback', () => {
    const run = vi.fn();
    const edit = editor(run);
    for (let t = 0; t < 999; t += 120) {
      edit();
      vi.advanceTimersByTime(Math.min(120, 999 - t));
    }
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('without a previous handle each call is a plain debounce', () => {
    stubEagerIdle();
    const run = vi.fn();
    let handle: IdleHandle | null = null;
    for (let i = 0; i < 20; i++) {
      if (handle !== null) cancelIdle(handle);
      handle = scheduleIdle(run, 200);
      vi.advanceTimersByTime(120);
    }
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
