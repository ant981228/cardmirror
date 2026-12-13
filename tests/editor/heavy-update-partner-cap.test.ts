import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelIdle, scheduleIdle, type IdleHandle } from '../../src/editor/idle-scheduler.js';

/** The heavy-update callers' pattern: every edit re-arms the wait, and
 *  only a burst that includes a partner's edit keeps its deadline. */
function makeScheduler(run: () => void) {
  let pending: IdleHandle | null = null;
  let burstHasPartnerEdit = false;
  return (fromPartner = false): void => {
    if (fromPartner) burstHasPartnerEdit = true;
    if (pending !== null) cancelIdle(pending);
    pending = scheduleIdle(
      () => {
        pending = null;
        burstHasPartnerEdit = false;
        run();
      },
      200,
      burstHasPartnerEdit ? pending : null,
    );
  };
}

describe('heavy update: a maximum wait only for bursts with a partner edit', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('requestIdleCallback', undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('your own nonstop typing waits for a pause, however long', () => {
    const run = vi.fn();
    const edit = makeScheduler(run);
    for (let t = 0; t < 5000; t += 100) {
      edit();
      vi.advanceTimersByTime(100);
    }
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('a partner typing nonstop is caught up with about every second', () => {
    const run = vi.fn();
    const edit = makeScheduler(run);
    for (let t = 0; t < 5000; t += 100) {
      edit(true);
      vi.advanceTimersByTime(100);
    }
    expect(run.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(run.mock.calls.length).toBeLessThanOrEqual(6);
  });

  it('one partner edit in the middle of your typing bounds the rest of that burst', () => {
    const run = vi.fn();
    const edit = makeScheduler(run);
    for (let t = 0; t < 2000; t += 100) {
      edit();
      vi.advanceTimersByTime(100);
    }
    expect(run).not.toHaveBeenCalled();
    edit(true);
    for (let t = 0; t < 1300; t += 100) {
      vi.advanceTimersByTime(100);
      if (run.mock.calls.length === 0) edit();
    }
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('after the work runs, the next burst of your own typing is unbounded again', () => {
    const run = vi.fn();
    const edit = makeScheduler(run);
    edit(true);
    vi.advanceTimersByTime(250);
    expect(run).toHaveBeenCalledTimes(1);
    for (let t = 0; t < 3000; t += 100) {
      edit();
      vi.advanceTimersByTime(100);
    }
    expect(run).toHaveBeenCalledTimes(1);
  });
});
