// @vitest-environment jsdom
/**
 * The reading view button speaks for the FOCUSED pane (three-pane).
 * It used to be repainted only when toggled, so it stayed lit after
 * focus moved to a pane that was not in reading view.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { EditorView } from 'prosemirror-view';
import { bootApp, sampleDoc, type App } from './_harness.js';

let app: App;
let v1: EditorView;
let v2: EditorView;
const lit = (): boolean => document.getElementById('reader-view-btn')!.classList.contains('pmd-active');
const focusPane = (v: EditorView): void => {
  v.dom.closest('.pmd-pane')!.dispatchEvent(new MouseEvent('mousedown'));
};

beforeAll(async () => {
  app = await bootApp({
    settings: { multiDocWorkspace: true },
    open: { path: '/docs/File.cmir', doc: sampleDoc('Body text') },
  });
  v1 = app.view();
  app.mod.runRibbon('newWindow');
  await app.until(() => app.dialog() !== null, 'the which-pane prompt');
  app.clickDialog('Slot 2');
  await app.until(() => app.mod.getActiveView() !== v1, 'the new view');
  v2 = app.view();
}, 60_000);

describe('reading view button in three-pane (whole app)', () => {
  it('is lit only while the focused pane is in reading view', async () => {
    expect(lit()).toBe(false);
    focusPane(v2);
    app.mod.runRibbon('toggleReaderView');
    await app.settle();
    expect(lit()).toBe(true);
    focusPane(v1);
    await app.settle();
    expect(lit()).toBe(false); // the other pane is not in reading view
    focusPane(v2);
    await app.settle();
    expect(lit()).toBe(true);
    app.mod.runRibbon('toggleReaderView');
    await app.settle();
    expect(lit()).toBe(false);
  });
});
