/**
 * The document host service with no transport and no page (Node
 * environment): a window hands a document over, two windows edit it,
 * undo reaches back before the handoff, and the document goes away with
 * its last window.
 */
import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { undo } from 'prosemirror-history';
import { schema, newHeadingId } from '../../src/schema/index.js';
import { buildDocumentPlugins } from '../../src/editor/document-plugins.js';
import { getCommentsState, loadThreads } from '../../src/editor/comments-plugin.js';
import { serializeHistory } from '../../src/editor/history-plugin.js';
import { DocHostService, type ServiceReply, type ServiceRequest } from '../../src/editor/doc-host-service.js';
import { RemoteDocView, remoteViewState } from '../../src/editor/remote-doc.js';
import { commentsPlugin } from '../../src/editor/comments-plugin.js';

const n = schema.nodes;
const startDoc = () =>
  n['doc']!.createChecked(null, [
    n['card']!.createChecked(null, [
      n['tag']!.create({ id: newHeadingId() }, schema.text('Tag')),
      n['card_body']!.create(null, schema.text('body text')),
    ]),
  ]);

/** A window: a state, a link, and a queue of messages from the service. */
class Win {
  state!: EditorState;
  link!: RemoteDocView;
  inbox: ServiceReply[] = [];
  views = 0;
  constructor(readonly id: string, readonly svc: () => DocHostService, readonly outbox: Array<[string, ServiceRequest]>) {}
  ask(req: ServiceRequest): void {
    this.outbox.push([this.id, JSON.parse(JSON.stringify(req))]);
  }
  pump(): void {
    for (const m of this.inbox.splice(0)) {
      if (m.t === 'attached') {
        this.state = remoteViewState(schema, m.snapshot, [commentsPlugin]);
        this.link = new RemoteDocView({
          id: this.id,
          editor: { get state() { return self.state; }, apply: (tr) => { self.state = self.state.apply(tr); } },
          send: (msg) => this.ask({ t: 'doc', doc: 'D', msg }),
          version: m.snapshot.seq,
        });
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        const self = this;
        this.link.adoptSnapshot(m.snapshot);
      } else if (m.t === 'doc') this.link.receive(m.msg);
      else if (m.t === 'views') this.views = m.views.length;
    }
  }
  type(text: string, at: number): void {
    const tr = this.state.tr.insertText(text, at);
    this.link.dispatch(tr);
  }
}

function rig() {
  const outbox: Array<[string, ServiceRequest]> = [];
  const wins = new Map<string, Win>();
  const svc = new DocHostService(schema, (view, reply) => wins.get(view)?.inbox.push(JSON.parse(JSON.stringify(reply))));
  const win = (id: string) => { const w = new Win(id, () => svc, outbox); wins.set(id, w); return w; };
  const drain = () => {
    for (let i = 0; i < 1000; i++) {
      const next = outbox.shift();
      if (next) svc.handle(next[0], next[1]);
      for (const w of wins.values()) w.pump();
      if (outbox.length === 0 && [...wins.values()].every((w) => w.inbox.length === 0)) return;
    }
    throw new Error('did not settle');
  };
  return { svc, win, drain };
}

describe('document host service', () => {
  it('takes a document over with its threads and undo history, and serves two windows', () => {
    // The window's document before New Window: two edits and a comment thread.
    let local = EditorState.create({ doc: startDoc(), plugins: buildDocumentPlugins() });
    local = local.apply(local.tr.setSelection(TextSelection.create(local.doc, 8)));
    local = local.apply(local.tr.insertText('FIRST '));
    local = local.apply(loadThreads(local, [{ id: 't1', comments: [{ id: 't1', author: 'A', initials: 'A', date: '2026-11-28T00:00:00Z', text: 'hi', kind: 'human', parentId: null }] } as never]));
    const beforeEdit = startDoc().textContent;

    const { svc, win, drain } = rig();
    const a = win('a'), b = win('b');
    a.ask({ t: 'create', doc: 'D', handoff: { doc: local.doc.toJSON(), threads: [...getCommentsState(local).threads.values()], selection: local.selection.toJSON(), history: serializeHistory(local) } });
    a.ask({ t: 'attach', doc: 'D' });
    b.ask({ t: 'attach', doc: 'D' });
    drain();
    expect(svc.documentCount).toBe(1);
    expect(a.views).toBe(2);
    expect(b.state.doc.eq(local.doc)).toBe(true);
    expect([...getCommentsState(b.state).threads.keys()]).toEqual(['t1']);
    expect(a.link.undoDepth).toBe(1);

    // Both windows type before either hears back.
    a.type('A', 3);
    b.type('B', b.state.doc.content.size - 2);
    drain();
    const host = svc.hostOf('D')!;
    expect(a.state.doc.eq(host.state.doc)).toBe(true);
    expect(b.state.doc.eq(host.state.doc)).toBe(true);

    // Undo three times from the SECOND window: its edit, the first
    // window's, then the edit made before the document moved here.
    for (let i = 0; i < 3; i++) { b.link.undo(); drain(); }
    expect(host.state.doc.textContent).toBe(beforeEdit);
    expect(a.state.doc.eq(host.state.doc)).toBe(true);
    expect(b.link.undoDepth).toBe(0);
    expect(b.link.redoDepth).toBe(3);
    void undo;

    // Windows leave; the document goes with the last one.
    b.ask({ t: 'detach', doc: 'D' });
    drain();
    expect(a.views).toBe(1);
    expect(svc.documentCount).toBe(1);
    svc.viewGone('a');
    expect(svc.documentCount).toBe(0);
  });

  it('answers "missing" for a document it does not hold', () => {
    const { win, drain } = rig();
    const a = win('a');
    a.ask({ t: 'attach', doc: 'nope' });
    let missing = false;
    const pump = a.pump.bind(a);
    a.pump = () => { missing ||= a.inbox.some((m) => m.t === 'missing'); a.inbox.length = 0; void pump; };
    drain();
    expect(missing).toBe(true);
  });
});
