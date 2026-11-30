// @vitest-environment jsdom
/**
 * Undo in a document with a live view, through the real Undo command
 * (whole app; see _harness.ts). The field shape of the bug fixed by
 * history-plugin.ts: type below a live view, edit the view's source,
 * undo twice — the second undo removed the wrong character.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { schema, newHeadingId } from '../../src/schema/index.js';
import { bootApp, type App } from './_harness.js';

let app: App;
const text = (): string => app.view().state.doc.textContent;
const pause = (): Promise<void> => new Promise((r) => setTimeout(r, 600)); // separate undo steps

beforeAll(async () => {
  const n = schema.nodes;
  const id = newHeadingId();
  const doc = n['doc']!.createChecked(null, [
    n['block']!.create({ id }, schema.text('Source')),
    n['paragraph']!.create(null, schema.text('one')),
    n['block']!.create({ id: newHeadingId() }, schema.text('Other')),
    n['self_ref']!.create({ source_heading_id: id, source_label: 'Source' }, [
      n['paragraph']!.create(null, schema.text('one')),
    ]),
    n['paragraph']!.create(null, schema.text('abcdefgh')),
  ]);
  app = await bootApp({ open: { path: '/docs/View.cmir', doc } });
}, 60_000);

describe('undo with a live view (whole app)', () => {
  it('undoing a source edit, then an edit below the view, removes the right text', async () => {
    const v = app.view();
    const start = v.state.doc;
    expect(text()).toBe('SourceoneOtheroneabcdefgh');
    v.dispatch(v.state.tr.insertText('X', 32)); // inside "abcdefgh", below the view
    await pause();
    v.dispatch(app.view().state.tr.insertText('q', 10)); // inside "one", the view's source
    await pause();
    expect(text()).toBe('SourceoqneOtheroqneabcdXefgh');
    app.mod.runRibbon('undo');
    expect(text()).toBe('SourceoneOtheroneabcdXefgh');
    app.mod.runRibbon('undo');
    expect(text()).toBe('SourceoneOtheroneabcdefgh');
    expect(app.view().state.doc.eq(start)).toBe(true);
    app.mod.runRibbon('redo');
    app.mod.runRibbon('redo');
    expect(text()).toBe('SourceoqneOtheroqneabcdXefgh');
  });
});
