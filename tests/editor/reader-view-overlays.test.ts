// @vitest-environment jsdom

/**
 * Reading view's gutters and flip buttons live on the host's PARENT (the
 * three-pane slot body), not inside the view. Closing a reading-view doc
 * left them over the next doc shown in that slot, and moving the doc to
 * another slot left them behind in the old one. `disposeReaderView` drops
 * them without a dispatch (for a view about to be destroyed); `reattach`
 * re-homes them onto the host's new parent.
 */

import { describe, expect, it, afterEach } from 'vitest';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { schema } from '../../src/schema/index.js';
import {
  applyReaderViewToTarget,
  disposeReaderView,
  readerControllerFor,
} from '../../src/editor/reader-view.js';

function setup(opts: { laidOut?: boolean } = {}) {
  const bodyA = document.createElement('div');
  const bodyB = document.createElement('div');
  document.body.append(bodyA, bodyB);
  const editorEl = document.createElement('div');
  // jsdom has no layout: fake a host on screen so relayout shows the overlays.
  if (opts.laidOut) Object.defineProperty(editorEl, 'clientWidth', { value: 800 });
  bodyA.appendChild(editorEl);
  const doc = schema.nodes['doc']!.create(null, [
    schema.nodes['paragraph']!.create(null, schema.text('Some text')),
  ]);
  const view = new EditorView(editorEl, { state: EditorState.create({ doc }) });
  applyReaderViewToTarget(editorEl, view, true);
  return { bodyA, bodyB, editorEl, view };
}

const overlayCount = (el: Element): number =>
  el.querySelectorAll('.pmd-reader-gutter, .pmd-reader-edge, .pmd-reader-page-indicator').length;

afterEach(() => {
  document.body.innerHTML = '';
});

describe('reading-view overlays follow their doc', () => {
  it('disposeReaderView removes the overlays from the slot body', () => {
    const { bodyA, view } = setup();
    expect(overlayCount(bodyA)).toBe(5);
    expect(bodyA.classList.contains('pmd-reader-overlay-host')).toBe(true);
    disposeReaderView(view);
    view.destroy();
    expect(overlayCount(bodyA)).toBe(0);
    expect(bodyA.classList.contains('pmd-reader-overlay-host')).toBe(false);
    expect(readerControllerFor(view)).toBeNull();
  });

  it('reattach moves the overlays to the host’s new parent', () => {
    const { bodyA, bodyB, editorEl, view } = setup();
    bodyB.appendChild(editorEl); // Slot.push re-parents editorEl
    readerControllerFor(view)!.reattach();
    expect(overlayCount(bodyA)).toBe(0);
    expect(bodyA.classList.contains('pmd-reader-overlay-host')).toBe(false);
    expect(overlayCount(bodyB)).toBe(5);
    expect(bodyB.classList.contains('pmd-reader-overlay-host')).toBe(true);
    disposeReaderView(view);
    expect(overlayCount(bodyB)).toBe(0);
    view.destroy();
  });

  it('a relayout after the view is destroyed hides any overlay it still holds', () => {
    const { bodyA, view } = setup({ laidOut: true });
    const shown = (): HTMLElement[] =>
      Array.from(bodyA.querySelectorAll<HTMLElement>('.pmd-reader-gutter, .pmd-reader-edge')).filter(
        (el) => el.style.display !== 'none',
      );
    expect(shown()).toHaveLength(4);
    const ctl = readerControllerFor(view)!;
    view.destroy(); // strip gone, controller not disposed
    ctl.relayout();
    expect(shown()).toHaveLength(0);
  });
});
