// @vitest-environment jsdom
/**
 * Three-pane save flows, end to end — the same scenarios as the
 * single-pane file, against the shell's per-document records. Whole app
 * on a fake disk (see _harness.ts); steps against one running app.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { bootApp, sampleDoc, type App } from './_harness.js';

const PATH = '/docs/File.cmir';
const COPY = '/docs/File (conflicted copy).cmir';
const RENAMED = '/docs/Renamed.cmir';
let app: App;

beforeAll(async () => {
  app = await bootApp({
    settings: { multiDocWorkspace: true },
    open: { path: PATH, doc: sampleDoc('Body text'), docId: 'doc-id-1' },
  });
}, 60_000);

afterEach(() => vi.useRealTimers());

async function after(ms: number, fn: () => void): Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  fn();
  await vi.advanceTimersByTimeAsync(ms);
  vi.useRealTimers();
  await app.settle();
}

/** Ask the window to close; report whether it asked about unsaved work
 *  (and back out if it did). */
async function closeAsks(): Promise<boolean> {
  const closes = app.called('closeSelf');
  app.emit('onCloseRequest');
  await app.settle();
  if (app.dialog()) {
    app.clickDialog('Cancel');
    await app.settle();
    return true;
  }
  expect(app.called('closeSelf')).toBe(closes + 1);
  return false;
}

/** Fork: autosave is on by default, so set it rather than toggle it. */
function setAutosave(on: boolean): void {
  if (app.mod.isAutosaveOnForActive() !== on) app.mod.runRibbon('toggleAutosave');
}

describe('three-pane save flows (whole app, fake disk)', () => {
  it('opens the file into a pane, clean', async () => {
    expect(document.querySelector('.pmd-multi-pane, .pmd-pane')).not.toBeNull();
    expect(app.view().state.doc.textContent).toBe('TagBody text');
    expect(app.disk.registered.has(PATH)).toBe(true);
    expect(await closeAsks()).toBe(false);
  });

  it('an edit is journaled a few seconds later, under the file identity', async () => {
    await after(3000, () => app.type(' one'));
    await app.until(() => app.disk.journals.size === 1, 'the journal write');
    const [entry] = [...app.disk.journals.values()];
    expect(entry).toMatchObject({ filename: 'File.cmir', handle: PATH, format: 'cmir' });
    expect(app.textOnDisk(PATH)).toBe('TagBody text');
    expect(await closeAsks()).toBe(true);
  });

  it('Save writes the document in place, drops the journal, and it closes without asking', async () => {
    expect(await app.mod.runSaveFlow()).toBe(true);
    await app.until(() => app.disk.journals.size === 0, 'the journal to be dropped');
    expect(app.textOnDisk(PATH)).toBe('TagBody text one');
    expect(app.disk.writes.get(PATH)).toBe(1);
    expect(await closeAsks()).toBe(false);
    const { readDocIdFromBytes } = await import('../../src/index.js');
    expect(await readDocIdFromBytes(app.disk.files.get(PATH)!, 'cmir')).toBe('doc-id-1');
  });

  it('autosave, once turned on, writes the file a few seconds after an edit and leaves it clean', async () => {
    setAutosave(true);
    await after(5000, () => app.type(' two'));
    await app.until(() => app.disk.writes.get(PATH) === 2, 'the autosave write');
    expect(app.textOnDisk(PATH)).toBe('TagBody text one two');
    await app.until(() => app.disk.journals.size === 0, 'the journal to be dropped');
    expect(await closeAsks()).toBe(false);
  });

  it('autosave refused because the file changed on disk keeps both, and the pane moves to the copy', async () => {
    app.disk.changedOnDisk.add(PATH);
    await after(5000, () => app.type(' three'));
    await app.until(() => app.disk.files.has(COPY), 'the conflicted copy');
    expect(app.textOnDisk(PATH)).toBe('TagBody text one two');
    expect(app.textOnDisk(COPY)).toBe('TagBody text one two three');
    expect(app.dialog()).toBeNull();
    await after(5000, () => app.type(' four'));
    await app.until(() => app.disk.writes.get(COPY) === 2, 'the autosave to the copy');
    expect(app.textOnDisk(COPY)).toBe('TagBody text one two three four');
    expect(app.textOnDisk(PATH)).toBe('TagBody text one two');
  });

  it('Save As writes the new file and later Saves go there', async () => {
    setAutosave(false); // off
    app.type(' five');
    app.disk.nextSaveAsPath = RENAMED;
    const done = app.mod.runSaveAsFlow();
    await app.settle();
    app.saveAsWithMode('As-Is');
    expect(await done).toBe(true);
    await app.settle();
    expect(app.textOnDisk(RENAMED)).toBe('TagBody text one two three four five');
    expect(app.disk.registered.has(RENAMED)).toBe(true);
    expect(await closeAsks()).toBe(false);
    app.type(' six');
    expect(await app.mod.runSaveFlow()).toBe(true);
    expect(app.textOnDisk(RENAMED)).toBe('TagBody text one two three four five six');
    expect(app.textOnDisk(COPY)).toBe('TagBody text one two three four');
  });

  it('a manual Save refused because the file changed on disk keeps both, with no dialog', async () => {
    app.disk.changedOnDisk.add(RENAMED);
    app.type(' seven');
    expect(await app.mod.runSaveFlow()).toBe(true);
    await app.settle();
    const copy = '/docs/Renamed (conflicted copy).cmir';
    expect(app.textOnDisk(RENAMED)).toBe('TagBody text one two three four five six');
    expect(app.textOnDisk(copy)).toBe('TagBody text one two three four five six seven');
    expect(app.disk.registered.has(copy)).toBe(true);
    expect(app.dialog()).toBeNull();
    expect(await closeAsks()).toBe(false);
    // Later saves go to the copy.
    app.type(' eight');
    expect(await app.mod.runSaveFlow()).toBe(true);
    expect(app.textOnDisk(copy)).toBe('TagBody text one two three four five six seven eight');
  });
});
