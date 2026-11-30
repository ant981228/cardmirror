// @vitest-environment jsdom
/**
 * Single-pane crash recovery, end to end: a journal left by a previous
 * run is offered at startup, opens as an unsaved document, is held back
 * from autosave until its first manual save, and stops being offered
 * once saved. Whole app on a fake disk (see _harness.ts).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { bootApp, cmirBytes, sampleDoc, type App } from './_harness.js';

const PATH = '/docs/Lost.cmir';
let app: App;

beforeAll(async () => {
  app = await bootApp({
    files: { [PATH]: cmirBytes(sampleDoc('Saved words'), 'doc-id-9') },
    journals: [
      {
        uid: 'u-lost',
        filename: 'Lost.cmir',
        handle: PATH,
        format: 'cmir',
        savedAt: new Date().toISOString(),
        bytes: cmirBytes(sampleDoc('Unsaved words'), 'doc-id-9'),
      },
    ],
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

/** Fork: autosave is on by default, so set it rather than toggle it. */
function setAutosave(on: boolean): void {
  if (app.mod.isAutosaveOnForActive() !== on) app.mod.runRibbon('toggleAutosave');
}

describe('single-pane crash recovery (whole app, fake disk)', () => {
  it('offers the journal at startup and opens it as an unsaved document on its file', async () => {
    await app.until(() => document.querySelector('.pmd-recovery-sidebar-row') !== null, 'the recovery offer');
    expect(document.querySelector('.pmd-recovery-sidebar-row-name')?.textContent).toContain('Lost');
    document.querySelector<HTMLElement>('.pmd-recovery-sidebar-row-btn-open')!.click();
    await app.until(() => app.view().state.doc.textContent === 'TagUnsaved words', 'the recovered document');
    expect(document.title).toContain('Lost');
    // Unsaved: the recovered words exist nowhere on disk.
    expect(app.textOnDisk(PATH)).toBe('TagSaved words');
    app.emit('onCloseRequest');
    await app.settle();
    expect(app.dialog()).not.toBeNull();
    app.clickDialog('Cancel');
    await app.settle();
  });

  it('keeps journaling under the SAME slot, so a second crash offers one entry, not two', async () => {
    await after(3000, () => app.type(' more'));
    await app.until(
      () => app.disk.journals.get('u-lost')?.recoveredFromSavedAt !== undefined,
      'the re-journal of the recovered draft',
    );
    expect([...app.disk.journals.keys()]).toEqual(['u-lost']);
  });

  it('does not autosave a recovered draft before its first manual save', async () => {
    setAutosave(true);
    await after(5000, () => app.type(' text'));
    await app.settle();
    expect(app.disk.writes.get(PATH) ?? 0).toBe(0);
    expect(app.textOnDisk(PATH)).toBe('TagSaved words');
  });

  it('a manual Save writes it, drops the journal, and autosave works from then on', async () => {
    expect(await app.mod.runSaveFlow()).toBe(true);
    await app.until(() => app.disk.journals.size === 0, 'the journal to be dropped');
    expect(app.textOnDisk(PATH)).toBe('TagUnsaved words more text');
    await after(5000, () => app.type(' again'));
    await app.until(() => app.disk.writes.get(PATH) === 2, 'the autosave write');
    expect(app.textOnDisk(PATH)).toBe('TagUnsaved words more text again');
  });
});
