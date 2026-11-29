// @vitest-environment jsdom
/**
 * New Window in the three-pane workspace: a second view of the same
 * document in another pane. Whole app on a fake disk (see _harness.ts);
 * steps against one running app.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { EditorView } from 'prosemirror-view';
import { bootApp, sampleDoc, type App } from './_harness.js';

const PATH = '/docs/File.cmir';
let app: App;
let v1: EditorView;
let v2: EditorView;

const text = (v: EditorView): string => v.state.doc.textContent;
/** The names on the visible panes' chips. */
const chips = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('.pmd-pane-chip-name')]
    .filter((e) => !(e.closest('.pmd-pane') as HTMLElement | null)?.hidden)
    .map((e) => e.textContent ?? '')
    .filter(Boolean);
function typeIn(v: EditorView, t: string): void {
  v.dispatch(v.state.tr.insertText(t, v.state.doc.content.size - 2));
}
/** Make `v`'s pane the focused one, as a click into it does. */
function focusPane(v: EditorView): void {
  // On the pane, not the editor: jsdom cannot answer the editor's own
  // "which position was clicked" lookup.
  v.dom.closest('.pmd-pane')!.dispatchEvent(new MouseEvent('mousedown'));
}
/** Long enough that the next edit is its own undo step. */
const pause = (): Promise<void> => new Promise((r) => setTimeout(r, 600));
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

beforeAll(async () => {
  app = await bootApp({
    settings: { multiDocWorkspace: true },
    open: { path: PATH, doc: sampleDoc('Body text'), docId: 'doc-id-1' },
  });
  v1 = app.view();
}, 60_000);

describe('New Window in three-pane (whole app, fake disk)', () => {
  it('opens a second view of the document in the pane you pick, named :1 and :2', async () => {
    expect(chips()).toEqual(['File.cmir']);
    app.mod.runRibbon('newWindow');
    await app.until(() => app.dialog() !== null, 'the which-pane prompt');
    app.clickDialog('Slot 2');
    await app.until(() => app.mod.getActiveView() !== v1, 'the new view');
    v2 = app.view();
    expect(v2).not.toBe(v1);
    expect(text(v2)).toBe('TagBody text');
    expect(chips()).toEqual(['File.cmir:1', 'File.cmir:2']);
    expect(document.title).toContain('File.cmir:1');
    expect(document.title).toContain('File.cmir:2');
    // Opening a view is not an edit.
    expect(await closeAsks()).toBe(false);
  });

  it('typing in either view appears in the other', () => {
    typeIn(v2, ' two');
    expect(text(v1)).toBe('TagBody text two');
    typeIn(v1, ' one');
    expect(text(v2)).toBe('TagBody text two one');
    expect(v1.state.doc.eq(v2.state.doc)).toBe(true);
  });

  it('undo is shared: from one view it reverts what the other typed', async () => {
    await pause();
    typeIn(v1, ' X');
    focusPane(v2);
    app.mod.runRibbon('undo');
    expect(text(v1)).toBe('TagBody text two one');
    expect(text(v2)).toBe('TagBody text two one');
    app.mod.runRibbon('redo');
    expect(text(v2)).toBe('TagBody text two one X');
    app.mod.runRibbon('undo');
  });

  it('there is one document: one save, one journal, one unsaved state', async () => {
    expect(await closeAsks()).toBe(true);
    expect(await app.mod.runSaveFlow()).toBe(true);
    await app.settle();
    expect(app.textOnDisk(PATH)).toBe('TagBody text two one');
    expect(app.disk.writes.get(PATH)).toBe(1);
    expect(await closeAsks()).toBe(false);
  });

  it('closing one view with unsaved changes asks nothing and loses nothing', async () => {
    await pause(); // its own undo step
    typeIn(v1, ' unsaved');
    // The × on the second view's pane.
    v2.dom.closest('.pmd-pane')!.querySelector<HTMLElement>('.pmd-pane-chip-close')!.click();
    await app.settle();
    expect(app.dialog()).toBeNull();
    expect(chips()).toEqual(['File.cmir']); // the number goes when one view is left
    expect(text(v1)).toBe('TagBody text two one unsaved');
    // Still unsaved, and still editable and undoable as an ordinary document.
    expect(await closeAsks()).toBe(true);
    focusPane(v1);
    await pause();
    typeIn(v1, '!');
    expect(text(v1)).toBe('TagBody text two one unsaved!');
    // Undo reaches back past the moment the second view closed: first
    // the edit made as a single document, then one made as two views.
    app.mod.runRibbon('undo');
    expect(text(v1)).toBe('TagBody text two one unsaved');
    app.mod.runRibbon('undo');
    expect(text(v1)).toBe('TagBody text two one');
  });

  it('a third view can be opened again afterwards, and Save still writes the one file', async () => {
    focusPane(v1);
    app.mod.runRibbon('newWindow');
    await app.until(() => app.dialog() !== null, 'the which-pane prompt');
    app.clickDialog('Slot 3');
    await app.until(() => app.mod.getActiveView() !== v1, 'the new view');
    const v3 = app.view();
    expect(chips()).toEqual(['File.cmir:1', 'File.cmir:2']);
    typeIn(v3, ' again');
    expect(text(v1)).toBe('TagBody text two one again');
    expect(await app.mod.runSaveFlow()).toBe(true);
    expect(app.textOnDisk(PATH)).toBe('TagBody text two one again');
  });
});
