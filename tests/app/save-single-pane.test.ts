// @vitest-environment jsdom
/**
 * Single-pane save flows, end to end: the real editor module on a fake
 * desktop bridge with an in-memory disk (see _harness.ts). These pin
 * what the user sees from Save, autosave, the crash journal and the
 * close prompt, so the code behind them can be reorganized safely.
 *
 * The tests are STEPS against one running app, in order.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { bootApp, sampleDoc, type App } from './_harness.js';

const PATH = '/docs/File.cmir';
const COPY = '/docs/File (conflicted copy).cmir';
let app: App;

beforeAll(async () => {
  app = await bootApp({ open: { path: PATH, doc: sampleDoc('Body text'), docId: 'doc-id-1' } });
}, 60_000);

afterEach(() => vi.useRealTimers());

/** Run `fn` with fake timers, then advance `ms` and let the app settle. */
async function after(ms: number, fn: () => void): Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  fn();
  await vi.advanceTimersByTimeAsync(ms);
  vi.useRealTimers();
  await app.settle();
}

/** Fork: autosave is on by default, so set it rather than toggle it. */
function setAutosave(on: boolean): void {
  if (app.mod.isAutosaveOnForActive() !== on) app.mod.runRibbon('toggleAutosave');
}

describe('single-pane save flows (whole app, fake disk)', () => {
  it('opens the file it was started with, clean', async () => {
    expect(app.view().state.doc.textContent).toBe('TagBody text');
    expect(app.disk.registered.has(PATH)).toBe(true);
    expect(document.title).toContain('File');
    // A clean document closes without asking.
    app.emit('onCloseRequest');
    await app.settle();
    expect(app.dialog()).toBeNull();
    expect(app.called('closeSelf')).toBe(1);
  });

  it('an edit is journaled a few seconds later, under the file identity', async () => {
    await after(3000, () => app.type(' one'));
    await app.until(() => app.disk.journals.size === 1, 'the journal write');
    const [entry] = [...app.disk.journals.values()];
    expect(entry).toMatchObject({ filename: 'File.cmir', handle: PATH, format: 'cmir' });
    expect(entry!.bytes.byteLength).toBeGreaterThan(0);
    // The file itself is untouched: autosave is off.
    expect(app.textOnDisk(PATH)).toBe('TagBody text');
  });

  it('an unsaved document asks before closing; cancelling keeps the window', async () => {
    const closes = app.called('closeSelf');
    app.emit('onCloseRequest');
    await app.settle();
    expect(app.dialog()).not.toBeNull();
    app.clickDialog('Cancel');
    await app.settle();
    expect(app.dialog()).toBeNull();
    expect(app.called('closeSelf')).toBe(closes);
  });

  it('Save writes the document in place, drops the journal, and the close prompt goes away', async () => {
    expect(await app.mod.runSaveFlow()).toBe(true);
    await app.settle();
    expect(app.textOnDisk(PATH)).toBe('TagBody text one');
    expect(app.disk.writes.get(PATH)).toBe(1);
    expect(app.disk.journals.size).toBe(0);
    const closes = app.called('closeSelf');
    app.emit('onCloseRequest');
    await app.settle();
    expect(app.dialog()).toBeNull();
    expect(app.called('closeSelf')).toBe(closes + 1);
  });

  it('the saved file keeps the document id it was opened with', async () => {
    const { readDocIdFromBytes } = await import('../../src/index.js');
    expect(await readDocIdFromBytes(app.disk.files.get(PATH)!, 'cmir')).toBe('doc-id-1');
  });

  it('autosave, once turned on, writes the file a few seconds after an edit and leaves it clean', async () => {
    setAutosave(true);
    const before = app.disk.writes.get(PATH) ?? 0;
    await after(5000, () => app.type(' two'));
    await app.until(() => app.disk.writes.get(PATH) === before + 1, 'the autosave write');
    expect(app.textOnDisk(PATH)).toBe('TagBody text one two');
    expect(app.disk.writes.get(PATH)).toBe(before + 1);
    await app.until(() => app.disk.journals.size === 0, 'the journal to be dropped');
    const closes = app.called('closeSelf');
    app.emit('onCloseRequest');
    await app.settle();
    expect(app.dialog()).toBeNull();
    expect(app.called('closeSelf')).toBe(closes + 1);
  });

  it('autosave refused because the file changed on disk keeps both: a conflicted copy, original untouched', async () => {
    app.disk.changedOnDisk.add(PATH);
    await after(5000, () => app.type(' three'));
    await app.until(() => app.disk.files.has(COPY), 'the conflicted copy');
    expect(app.textOnDisk(PATH)).toBe('TagBody text one two'); // not overwritten
    expect(app.textOnDisk(COPY)).toBe('TagBody text one two three');
    expect(document.title).toContain('conflicted copy');
    expect(app.dialog()).toBeNull(); // never a dialog mid-typing
    // The window now edits the copy: the next autosave goes there.
    await after(5000, () => app.type(' four'));
    await app.until(() => app.disk.writes.get(COPY) === 2, 'the autosave to the copy');
    expect(app.textOnDisk(COPY)).toBe('TagBody text one two three four');
    expect(app.textOnDisk(PATH)).toBe('TagBody text one two');
  });

  it('a manual Save refused the same way also keeps both', async () => {
    setAutosave(false); // off again
    app.disk.changedOnDisk.add(COPY);
    app.type(' five');
    expect(await app.mod.runSaveFlow()).toBe(true);
    await app.settle();
    expect(app.textOnDisk(COPY)).toBe('TagBody text one two three four');
    const second = [...app.disk.files.keys()].filter((p) => p.includes('conflicted copy')).sort();
    expect(second.length).toBe(2);
    expect(app.dialog()).toBeNull();
  });
});
