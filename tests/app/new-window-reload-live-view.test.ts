// @vitest-environment jsdom
/**
 * Reload from disk in a document that has a LIVE VIEW and is open in
 * two windows. The reload replaces the whole document through the
 * document host; the live view's read-only rule (in the window and in
 * the host) must not refuse it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { EditorState } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { bootApp, cmirBytes, type App } from './_harness.js';
import { schema, newHeadingId } from '../../src/schema/index.js';
import { DocHostService, type ServiceReply, type ServiceRequest } from '../../src/editor/doc-host-service.js';
import { setDocHostLineFactoryForTests, type DocHostLine } from '../../src/editor/doc-host-client.js';
import { RemoteDocView, remoteViewState } from '../../src/editor/remote-doc.js';
import { commentsPlugin } from '../../src/editor/comments-plugin.js';
import { makeSelfRefPlugin } from '../../src/editor/self-transclusion-plugin.js';

const PATH = '/docs/Live.cmir';
const n = schema.nodes;
function docWithLiveView(sourceText: string): PMNode {
  const id = newHeadingId();
  return n['doc']!.createChecked(null, [
    n['block']!.create({ id }, schema.text('Source')),
    n['paragraph']!.create(null, schema.text(sourceText)),
    n['block']!.create({ id: newHeadingId() }, schema.text('Elsewhere')),
    n['self_ref']!.create({ source_heading_id: id, source_label: 'Source' }),
  ]);
}

const handlers = new Map<string, (r: ServiceReply) => void>();
const service = new DocHostService(schema, (view, reply) => {
  const copy = JSON.parse(JSON.stringify(reply)) as ServiceReply;
  setTimeout(() => handlers.get(view)?.(copy), 0);
});
let lines = 0;
function openLine(): DocHostLine {
  const view = `line-${++lines}`;
  return {
    view,
    send: (req) => {
      const copy = JSON.parse(JSON.stringify(req)) as ServiceRequest;
      setTimeout(() => service.handle(view, copy), 0);
    },
    onReply: (h) => void handlers.set(view, h),
    close: () => void handlers.delete(view),
  };
}

let app: App;
const spawned: Array<Record<string, unknown>> = [];
let second: { state: EditorState; line: DocHostLine; doc: string };

beforeAll(async () => {
  setDocHostLineFactoryForTests(async () => openLine());
  app = await bootApp({
    open: { path: PATH, doc: docWithLiveView('first version'), docId: 'live-1' },
    api: { spawnWindow: async (p: Record<string, unknown>) => void spawned.push(p) } as never,
  });
}, 60_000);

const text = (): string => app.view().state.doc.textContent;

describe('reload from disk: live view + two windows', () => {
  it('the live view is filled, and a second window follows the document', async () => {
    // A live view is filled when its source next changes: touch the source.
    const v0 = app.view();
    v0.dispatch(v0.state.tr.insertText('!', 9));
    await app.until(() => (text().match(/first version/g) ?? []).length === 2, 'the live view to be filled');
    app.mod.runRibbon('newWindow');
    await app.until(() => spawned.length === 1, 'the second window');
    const doc = spawned[0]!['linkDoc'] as string;
    const line = openLine();
    second = { state: undefined as never, line, doc };
    let link: RemoteDocView | null = null;
    line.onReply((r) => {
      if (r.t === 'attached') {
        second.state = remoteViewState(schema, r.snapshot, [commentsPlugin, makeSelfRefPlugin()]);
        link = new RemoteDocView({
          id: line.view,
          editor: { get state() { return second.state; }, apply: (tr) => { second.state = second.state.apply(tr); } },
          send: (msg) => line.send({ t: 'doc', doc, msg }),
          version: r.snapshot.seq,
        });
        link.adoptSnapshot(r.snapshot);
      } else if (r.t === 'doc') link!.receive(r.msg);
    });
    line.send({ t: 'attach', doc });
    await app.until(() => !!second.state && second.state.doc.eq(app.view().state.doc), 'the second window to match');
  });

  it('"Keep their changes" replaces the document in both windows, live view included', async () => {
    app.disk.files.set(PATH, cmirBytes(docWithLiveView('SECOND VERSION from another device'), 'live-1'));
    second.line.send({ t: 'note', doc: second.doc, note: { t: 'disk-choice', choice: 'theirs' } });
    await app.until(() => (text().match(/SECOND VERSION/g) ?? []).length === 2, 'the reload here, source and live view');
    expect(text()).not.toContain('first version');
    await app.until(() => second.state.doc.eq(app.view().state.doc), 'the second window to match after the reload');
    expect(service.hostOf(second.doc)!.state.doc.eq(app.view().state.doc)).toBe(true);
  });

  it('the windows stay linked and the live view still follows its source', async () => {
    const v = app.view();
    // Edit the SOURCE paragraph (right after the first heading).
    let pos = -1;
    v.state.doc.descendants((node, p) => {
      if (pos < 0 && node.type.name === 'paragraph') pos = p + 1;
      return pos < 0;
    });
    v.dispatch(v.state.tr.insertText('EDITED ', pos));
    await app.until(() => (text().match(/EDITED /g) ?? []).length === 2, 'the live view to follow the edit');
    await app.until(() => second.state.doc.eq(app.view().state.doc), 'the second window to follow');
  });

  it('one undo step takes the edit back; another takes the reload back', async () => {
    await new Promise((r) => setTimeout(r, 600));
    app.mod.runRibbon('undo');
    await app.until(() => !text().includes('EDITED'), 'the edit undone');
    app.mod.runRibbon('undo');
    await app.until(() => text().includes('first version') && !text().includes('SECOND VERSION'), 'the reload undone');
    await app.until(() => second.state.doc.eq(app.view().state.doc), 'the second window to follow the undo');
  });
});
