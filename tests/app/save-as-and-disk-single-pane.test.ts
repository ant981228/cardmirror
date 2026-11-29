// @vitest-environment jsdom
/**
 * Single-pane: Save As, a file that vanished, and reloading from disk —
 * the flows where the window asks the user something. Whole app on a
 * fake disk (see _harness.ts); steps against one running app.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { bootApp, cmirBytes, sampleDoc, type App } from './_harness.js';

const PATH = '/docs/File.cmir';
const RENAMED = '/docs/Renamed.cmir';
const RESCUED = '/elsewhere/Rescued.cmir';
let app: App;

beforeAll(async () => {
  app = await bootApp({ open: { path: PATH, doc: sampleDoc('Body text'), docId: 'doc-id-1' } });
}, 60_000);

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

describe('single-pane Save As and disk flows (whole app, fake disk)', () => {
  it('Save As: cancelling the options dialog saves nothing and leaves the document unsaved', async () => {
    app.type(' one');
    const done = app.mod.runSaveAsFlow();
    await app.settle();
    expect(app.dialog()).not.toBeNull();
    app.clickDialog('Cancel');
    expect(await done).toBe(false);
    expect(app.disk.writes.size).toBe(0);
    expect(await closeAsks()).toBe(true);
  });

  it('Save As: cancelling the file picker also saves nothing', async () => {
    app.disk.nextSaveAsPath = null;
    const done = app.mod.runSaveAsFlow();
    await app.settle();
    app.saveAsWithMode('As-Is');
    expect(await done).toBe(false);
    expect(app.disk.writes.size).toBe(0);
    expect(document.title).toContain('File');
  });

  it('Save As: writes the new file, switches the window to it, and later Saves go there', async () => {
    app.disk.nextSaveAsPath = RENAMED;
    const done = app.mod.runSaveAsFlow();
    await app.settle();
    app.saveAsWithMode('As-Is');
    expect(await done).toBe(true);
    await app.settle();
    expect(app.textOnDisk(RENAMED)).toBe('TagBody text one');
    expect(app.textOnDisk(PATH)).toBe('TagBody text'); // original untouched
    expect(document.title).toContain('Renamed');
    expect(app.disk.registered.has(RENAMED)).toBe(true);
    expect(app.disk.registered.has(PATH)).toBe(false);
    expect(await closeAsks()).toBe(false);

    app.type(' two');
    expect(await app.mod.runSaveFlow()).toBe(true);
    expect(app.textOnDisk(RENAMED)).toBe('TagBody text one two');
    expect(app.textOnDisk(PATH)).toBe('TagBody text');
  });

  it('a Save As copy gets its own document id, not the original\'s', async () => {
    const { readDocIdFromBytes } = await import('../../src/index.js');
    const id = await readDocIdFromBytes(app.disk.files.get(RENAMED)!, 'cmir');
    expect(id).toBeTruthy();
    expect(id).not.toBe('doc-id-1');
  });

  it('Save when the file has vanished: offers Save As; declining keeps the work unsaved', async () => {
    app.disk.gone.add(RENAMED);
    app.type(' three');
    const done = app.mod.runSaveFlow();
    await app.until(() => app.dialog() !== null, 'the "location not found" dialog');
    expect(app.dialog()!.textContent).toContain('no longer exists');
    app.clickDialog('Cancel');
    expect(await done).toBe(false);
    expect(await closeAsks()).toBe(true);
  });

  it('Save when the file has vanished: accepting leads through Save As to a new location', async () => {
    app.disk.nextSaveAsPath = RESCUED;
    const done = app.mod.runSaveFlow();
    await app.until(() => app.dialog() !== null, 'the "location not found" dialog');
    app.clickDialog('Save As');
    await app.until(() => app.dialog()?.className.includes('save-as') ?? false, 'the Save As dialog');
    app.saveAsWithMode('As-Is');
    expect(await done).toBe(true);
    await app.settle();
    expect(app.textOnDisk(RESCUED)).toBe('TagBody text one two three');
    expect(document.title).toContain('Rescued');
    expect(await closeAsks()).toBe(false);
  });

  it('reload from disk replaces the document with the file\'s content and leaves it clean', async () => {
    app.type(' mine');
    // Another program rewrote the file.
    app.disk.files.set(RESCUED, cmirBytes(sampleDoc('Their text')));
    app.emit('onDiskChanged', { path: RESCUED, mtimeMs: 2, size: 1 });
    await app.settle();
    const pill = document.querySelector<HTMLElement>('#status-file-badge .pmd-pane-disk-badge');
    expect(pill).not.toBeNull();
    pill!.click();
    await app.until(() => app.dialog() !== null, 'the disk-conflict choices');
    app.clickDialog('Keep their changes');
    await app.until(() => app.view().state.doc.textContent === 'TagTheir text', 'the reload');
    expect(await closeAsks()).toBe(false);
    expect(app.textOnDisk(RESCUED)).toBe('TagTheir text');
  });

  it('"Keep my changes" overwrites a file that changed on disk, with no conflicted copy', async () => {
    app.type(' mine');
    app.disk.files.set(RESCUED, cmirBytes(sampleDoc('Their newer text')));
    app.disk.changedOnDisk.add(RESCUED);
    app.emit('onDiskChanged', { path: RESCUED, mtimeMs: 3, size: 1 });
    await app.settle();
    document.querySelector<HTMLElement>('#status-file-badge .pmd-pane-disk-badge')!.click();
    await app.until(() => app.dialog() !== null, 'the disk-conflict choices');
    app.clickDialog('Keep my changes');
    await app.until(() => app.textOnDisk(RESCUED) === 'TagTheir text mine', 'the overwrite');
    expect([...app.disk.files.keys()].some((p) => p.includes('conflicted copy'))).toBe(false);
    expect(await closeAsks()).toBe(false);
  });

  it('"Keep both" writes my version as a conflicted copy, leaves theirs alone, and moves the window to the copy', async () => {
    app.type(' again');
    app.disk.files.set(RESCUED, cmirBytes(sampleDoc('Theirs once more')));
    app.disk.changedOnDisk.add(RESCUED);
    app.emit('onDiskChanged', { path: RESCUED, mtimeMs: 4, size: 1 });
    await app.settle();
    document.querySelector<HTMLElement>('#status-file-badge .pmd-pane-disk-badge')!.click();
    await app.until(() => app.dialog() !== null, 'the disk-conflict choices');
    app.clickDialog('Keep both');
    const copy = '/elsewhere/Rescued (conflicted copy).cmir';
    await app.until(() => app.disk.files.has(copy), 'the conflicted copy');
    expect(app.textOnDisk(copy)).toBe('TagTheir text mine again');
    expect(app.textOnDisk(RESCUED)).toBe('TagTheirs once more');
    await app.until(() => document.title.includes('conflicted copy'), 'the window to move to the copy');
    expect(await closeAsks()).toBe(false);
  });
});
