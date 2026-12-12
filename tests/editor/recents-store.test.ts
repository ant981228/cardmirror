// @vitest-environment jsdom
/**
 * Recents store — cap, de-dup-to-front, and the cross-window storage
 * sync (2026-07-29): a write in ANOTHER window arrives as a DOM
 * `storage` event and must re-notify this window's subscribers, so a
 * home screen sitting visible repaints live.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  listRecents,
  recordRecent,
  recordRecentSave,
  recordRecentExport,
  listRecentExports,
  clearRecentExports,
  subscribeRecentExports,
  MAX_RECENT_EXPORTS,
  AUTOSAVE_RECENT_INTERVAL_MS,
  removeRecent,
  forgetRecent,
  forgetRecentExport,
  clearRecents,
  subscribeRecents,
  type RecentFile,
} from '../../src/editor/recents-store.js';

const KEY = 'pmd-recent-files';

beforeEach(() => {
  localStorage.clear();
});

function record(handle: string): void {
  recordRecent({ handle, filename: handle.split('/').pop()!, format: 'cmir' });
}

describe('recents store', () => {
  it('forgets one entry from one list, leaving the rest and the other list', () => {
    record('/r/a.cmir');
    record('/r/b.cmir');
    recordRecentExport({ handle: '/r/a.cmir', filename: 'a.cmir', format: 'cmir' });
    recordRecentExport({ handle: '/r/c.docx', filename: 'c.docx', format: 'docx' });
    const seen: number[] = [];
    const unsub = subscribeRecents(() => seen.push(listRecents().length));
    forgetRecent(listRecents().find((r) => r.handle === '/r/a.cmir')!);
    unsub();
    expect(listRecents().map((r) => r.handle)).toEqual(['/r/b.cmir']);
    expect(seen).toEqual([1]);
    expect(listRecentExports().map((r) => r.handle)).toEqual(['/r/c.docx', '/r/a.cmir']);
    forgetRecentExport(listRecentExports()[0]!);
    expect(listRecentExports().map((r) => r.handle)).toEqual(['/r/a.cmir']);
    expect(listRecents()).toHaveLength(1);
  });

  it('forgets a browser entry, which has no path, by name', () => {
    recordRecent({ handle: null, filename: 'web.cmir', format: 'cmir' });
    record('/r/b.cmir');
    forgetRecent(listRecents().find((r) => r.handle === null)!);
    expect(listRecents().map((r) => r.filename)).toEqual(['b.cmir']);
  });

  it('caps at 10, newest first, oldest rotated out', () => {
    for (let i = 1; i <= 12; i++) {
      record(`/r/file-${i}.cmir`);
    }
    const items = listRecents();
    expect(items).toHaveLength(10);
    expect(items[0]!.handle).toBe('/r/file-12.cmir');
    expect(items[9]!.handle).toBe('/r/file-3.cmir');
  });

  it('re-recording moves the entry to the front without duplicating', () => {
    record('/r/a.cmir');
    record('/r/b.cmir');
    record('/r/a.cmir');
    const items = listRecents();
    expect(items.map((r) => r.handle)).toEqual(['/r/a.cmir', '/r/b.cmir']);
  });

  it('removeRecent drops by handle', () => {
    record('/r/a.cmir');
    record('/r/b.cmir');
    removeRecent('/r/a.cmir');
    expect(listRecents().map((r) => r.handle)).toEqual(['/r/b.cmir']);
  });

  it('a storage event for our key re-notifies subscribers (cross-window write)', () => {
    const seen: RecentFile[][] = [];
    const unsubscribe = subscribeRecents((items) => seen.push(items));
    // Simulate another window's write: localStorage changes underneath
    // us (no local notify), then the storage event arrives.
    localStorage.setItem(
      KEY,
      JSON.stringify([
        { handle: '/r/other-window.cmir', filename: 'other-window.cmir', format: 'cmir', lastOpenedAt: 5 },
      ]),
    );
    expect(seen).toHaveLength(0); // nothing yet — no event, no local write
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }));
    expect(seen).toHaveLength(1);
    expect(seen[0]!.map((r) => r.handle)).toEqual(['/r/other-window.cmir']);
    unsubscribe();
  });

  it('ignores storage events for unrelated keys', () => {
    let calls = 0;
    const unsubscribe = subscribeRecents(() => calls++);
    window.dispatchEvent(new StorageEvent('storage', { key: 'pmd-settings' }));
    expect(calls).toBe(0);
    // A null key is a wholesale localStorage.clear() — recents were part
    // of it, so that DOES notify.
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    expect(calls).toBe(1);
    unsubscribe();
  });

  it('clearRecents empties the list and notifies locally', () => {
    record('/r/a.cmir');
    let last: RecentFile[] | null = null;
    const unsubscribe = subscribeRecents((items) => (last = items));
    clearRecents();
    expect(listRecents()).toEqual([]);
    expect(last).toEqual([]);
    unsubscribe();
  });
});

describe('saving moves a file to the top (2026-12)', () => {
  // The list used to follow opens only, so a file edited and saved all
  // day sank as other files were opened.
  afterEach(() => vi.useRealTimers());
  const file = (name: string): { handle: string; filename: string; format: 'cmir' } => ({
    handle: `/docs/${name}`,
    filename: name,
    format: 'cmir',
  });
  const order = (): string[] => listRecents().map((r) => r.filename);

  it('a manual save always moves the file to the top', () => {
    record('/docs/a.cmir');
    record('/docs/b.cmir');
    record('/docs/c.cmir');
    recordRecentSave(file('a.cmir'), { auto: false });
    expect(order()).toEqual(['a.cmir', 'c.cmir', 'b.cmir']);
    recordRecentSave(file('b.cmir'), { auto: false });
    expect(order()).toEqual(['b.cmir', 'a.cmir', 'c.cmir']);
    expect(listRecents()).toHaveLength(3);
  });

  it('an autosave moves it too, but at most once per interval', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    record('/docs/a.cmir');
    record('/docs/b.cmir');
    // a.cmir went on the list a moment ago: its autosave does not jump the queue yet.
    recordRecentSave(file('a.cmir'), { auto: true });
    expect(order()).toEqual(['b.cmir', 'a.cmir']);
    vi.setSystemTime(1_800_000_000_000 + AUTOSAVE_RECENT_INTERVAL_MS + 1);
    recordRecentSave(file('a.cmir'), { auto: true });
    expect(order()).toEqual(['a.cmir', 'b.cmir']);
    // Then b is opened, and a keeps autosaving: held until the interval passes again.
    record('/docs/b.cmir');
    recordRecentSave(file('a.cmir'), { auto: true });
    expect(order()).toEqual(['b.cmir', 'a.cmir']);
    vi.setSystemTime(1_800_000_000_000 + 2 * AUTOSAVE_RECENT_INTERVAL_MS + 2);
    recordRecentSave(file('a.cmir'), { auto: true });
    expect(order()).toEqual(['a.cmir', 'b.cmir']);
  });

  it('an autosave of the file already on top writes nothing', () => {
    record('/docs/a.cmir');
    const before = localStorage.getItem(KEY);
    let notified = 0;
    const off = subscribeRecents(() => notified++);
    recordRecentSave(file('a.cmir'), { auto: true });
    expect(localStorage.getItem(KEY)).toBe(before);
    expect(notified).toBe(0);
    off();
  });

  it('an autosave puts back a file that had fallen off the list', () => {
    for (let i = 0; i < 11; i++) record(`/docs/f${i}.cmir`);
    expect(order()).not.toContain('f0.cmir');
    recordRecentSave(file('f0.cmir'), { auto: true });
    expect(order()[0]).toBe('f0.cmir');
    expect(listRecents()).toHaveLength(10);
  });

  it('ignores an unsaved document and treats a non-path handle as none', () => {
    recordRecentSave({ handle: null, filename: null, format: null }, { auto: false });
    expect(listRecents()).toEqual([]);
    recordRecentSave({ handle: { kind: 'file' }, filename: 'web.cmir', format: 'cmir' }, { auto: false });
    expect(listRecents()[0]).toMatchObject({ handle: null, filename: 'web.cmir' });
  });
});

describe('exports have their own list (2026-12)', () => {
  // Send / read / marked / custom copies used to take places on the
  // list of ten, pushing working files off it.
  const exp = (name: string): void => recordRecentExport({ handle: `/out/${name}`, filename: name, format: 'docx' });

  it('an export does not touch recents, and recents do not touch exports', () => {
    record('/docs/a.cmir');
    exp('a (send).docx');
    expect(listRecents().map((r) => r.filename)).toEqual(['a.cmir']);
    expect(listRecentExports().map((r) => r.filename)).toEqual(['a (send).docx']);
    record('/docs/b.cmir');
    expect(listRecentExports()).toHaveLength(1);
  });

  it('caps at five, newest first, and re-exporting a file moves it up', () => {
    expect(MAX_RECENT_EXPORTS).toBe(5);
    for (let i = 0; i < 7; i++) exp(`e${i}.docx`);
    expect(listRecentExports().map((r) => r.filename)).toEqual(['e6.docx', 'e5.docx', 'e4.docx', 'e3.docx', 'e2.docx']);
    exp('e3.docx');
    expect(listRecentExports().map((r) => r.filename)).toEqual(['e3.docx', 'e6.docx', 'e5.docx', 'e4.docx', 'e2.docx']);
  });

  it('notifies its own subscribers, clears on its own, and a pruned file leaves both lists', () => {
    let exportsSeen = 0;
    let recentsSeen = 0;
    const offA = subscribeRecentExports(() => exportsSeen++);
    const offB = subscribeRecents(() => recentsSeen++);
    exp('x.docx');
    expect([exportsSeen, recentsSeen]).toEqual([1, 0]);
    record('/out/x.docx'); // the export was opened: an ordinary recent too
    removeRecent('/out/x.docx'); // …and then found missing on disk
    expect(listRecents()).toEqual([]);
    expect(listRecentExports()).toEqual([]);
    exp('y.docx');
    record('/docs/keep.cmir');
    clearRecentExports();
    expect(listRecentExports()).toEqual([]);
    expect(listRecents().map((r) => r.filename)).toEqual(['keep.cmir']);
    offA();
    offB();
  });

  it('a write from another window re-notifies subscribers', () => {
    const seen: number[] = [];
    const off = subscribeRecentExports((items) => seen.push(items.length));
    localStorage.setItem(
      'pmd-recent-exports',
      JSON.stringify([{ handle: '/out/z.docx', filename: 'z.docx', format: 'docx', lastOpenedAt: 1 }]),
    );
    window.dispatchEvent(new StorageEvent('storage', { key: 'pmd-recent-exports' }));
    expect(seen).toEqual([1]);
    off();
  });
});
