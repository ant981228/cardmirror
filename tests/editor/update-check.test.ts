// @vitest-environment jsdom
/**
 * The manual update check (update-check.ts), shared by the Settings
 * button and the Check for CardMirror Updates command.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const toasts: string[] = [];
vi.mock('../../src/editor/toast.js', () => ({ showToast: (m: string) => void toasts.push(m) }));
let host: { checkForUpdates: () => Promise<{ status: string; message?: string }> } | null = null;
vi.mock('../../src/editor/host/index.js', () => ({ getElectronHost: () => host }));

import { canCheckForUpdates, checkForUpdatesNow } from '../../src/editor/update-check.js';

beforeEach(() => {
  toasts.length = 0;
  host = null;
});

describe('check for updates', () => {
  it('reports each outcome', async () => {
    const outcomes: [{ status: string; message?: string }, RegExp][] = [
      [{ status: 'latest' }, /latest version/],
      [{ status: 'updating' }, /downloading in the background/],
      [{ status: 'dev' }, /packaged builds/],
      [{ status: 'error', message: 'offline' }, /failed: offline/],
    ];
    for (const [result, said] of outcomes) {
      host = { checkForUpdates: async () => result };
      await checkForUpdatesNow();
      expect(toasts.pop()).toMatch(said);
    }
  });

  it('reports a rejected call instead of hanging', async () => {
    host = { checkForUpdates: () => Promise.reject(new Error('no handler')) };
    await checkForUpdatesNow();
    expect(toasts).toEqual(['Update check failed: no handler']);
  });

  it('two requests at once run one check', async () => {
    let release: (v: { status: string }) => void = () => {};
    const check = vi.fn(() => new Promise<{ status: string }>((r) => (release = r)));
    host = { checkForUpdates: check };
    const a = checkForUpdatesNow();
    const b = checkForUpdatesNow();
    release({ status: 'latest' });
    await Promise.all([a, b]);
    expect(check).toHaveBeenCalledTimes(1);
    expect(toasts).toHaveLength(1);
  });

  it('is desktop only', async () => {
    expect(canCheckForUpdates()).toBe(false);
    await checkForUpdatesNow();
    expect(toasts.pop()).toMatch(/desktop app/);
  });
});
