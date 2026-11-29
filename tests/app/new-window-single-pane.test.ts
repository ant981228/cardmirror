// @vitest-environment jsdom
/**
 * New Window in single-pane: the document moves to the document host
 * and a second OS window follows it. One running app is the FIRST
 * window; the host service runs in-process; the second window is a bare
 * follower (the same RemoteDocView a real window uses) so both ends of
 * every exchange are real code.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { EditorState } from 'prosemirror-state';
import { bootApp, sampleDoc, type App } from './_harness.js';
import { schema } from '../../src/schema/index.js';
import { DocHostService, type ServiceReply, type ServiceRequest } from '../../src/editor/doc-host-service.js';
import { setDocHostLineFactoryForTests, type DocHostLine } from '../../src/editor/doc-host-client.js';
import { RemoteDocView, remoteViewState } from '../../src/editor/remote-doc.js';
import { commentsPlugin } from '../../src/editor/comments-plugin.js';

const PATH = '/docs/File.cmir';
let app: App;
const spawned: Array<Record<string, unknown>> = [];

// The host service, with message delivery on a later tick (as a port).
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
    close: () => {
      handlers.delete(view);
      setTimeout(() => service.viewGone(view), 0);
    },
  };
}

/** The second window: a state following the document. */
class Follower {
  state!: EditorState;
  link!: RemoteDocView;
  views: string[] = [];
  notes: unknown[] = [];
  line = openLine();
  constructor(readonly doc: string) {
    this.line.onReply((r) => {
      if (r.t === 'attached') {
        this.state = remoteViewState(schema, r.snapshot, [commentsPlugin]);
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        const self = this;
        this.link = new RemoteDocView({
          id: this.line.view,
          editor: { get state() { return self.state; }, apply: (tr) => { self.state = self.state.apply(tr); } },
          send: (msg) => this.line.send({ t: 'doc', doc, msg }),
          version: r.snapshot.seq,
        });
        this.link.adoptSnapshot(r.snapshot);
      } else if (r.t === 'doc') this.link.receive(r.msg);
      else if (r.t === 'views') this.views = r.views;
      else if (r.t === 'note') this.notes.push(r.note);
    });
    this.line.send({ t: 'attach', doc });
  }
  type(text: string): void {
    this.link.dispatch(this.state.tr.insertText(text, this.state.doc.content.size - 2));
  }
}

const text = (): string => app.view().state.doc.textContent;
const pause = (): Promise<void> => new Promise((r) => setTimeout(r, 600));

beforeAll(async () => {
  setDocHostLineFactoryForTests(async () => openLine());
  app = await bootApp({
    open: { path: PATH, doc: sampleDoc('Body text'), docId: 'doc-id-1' },
    api: { spawnWindow: async (p: Record<string, unknown>) => void spawned.push(p) } as never,
  });
}, 60_000);

let second: Follower;

describe('New Window in single-pane (whole app, in-process document host)', () => {
  it('hands the document to the host and opens a window that follows it', async () => {
    app.type(' ONE');
    await pause();
    const before = text();
    app.mod.runRibbon('newWindow');
    await app.until(() => spawned.length === 1, 'the second window to be spawned');
    const p = spawned[0]!;
    expect(typeof p['linkDoc']).toBe('string');
    expect(p['handle']).toBe(PATH);
    expect(p['markDirty']).toBe(true);
    expect((p['bytes'] as Uint8Array).length).toBe(0);
    expect(service.documentCount).toBe(1);
    expect(service.hostOf(p['linkDoc'] as string)!.state.doc.textContent).toBe(before);
    second = new Follower(p['linkDoc'] as string);
    await app.until(() => document.title.startsWith('File.cmir:1'), 'the first window to be numbered');
    expect(second.state.doc.textContent).toBe(before);
  });

  it('edits made in either window show in both', async () => {
    app.type(' FIRST');
    second.type(' SECOND');
    await app.until(() => text().includes('FIRST') && text().includes('SECOND') && second.state.doc.eq(app.view().state.doc), 'both windows to agree');
    expect(second.state.doc.textContent).toBe(text());
  });

  it('undo is shared and reaches back before the second window opened', async () => {
    await pause();
    const undo = (): void => void app.mod.runRibbon('undo');
    for (let i = 0; i < 6 && text().includes('ONE'); i++) {
      undo();
      await app.settle();
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(text()).toBe('TagBody text');
    await app.until(() => second.state.doc.textContent === 'TagBody text', 'the second window to follow the undo');
  });

  it('this window still journals and can save; the other window hears about it', async () => {
    app.type(' KEPT');
    await app.until(() => second.state.doc.textContent.includes('KEPT'), 'the edit to reach the document');
    app.mod.runRibbon('save');
    await app.until(() => app.textOnDisk(PATH).includes('KEPT'), 'the save to land');
    await app.until(() => second.notes.some((n) => (n as { t: string }).t === 'saved'), 'the saved note');
  });

  it('a save asked for in the other window is done by this one', async () => {
    second.type(' MORE');
    await app.until(() => text().includes('MORE'), 'the edit to arrive');
    second.line.send({ t: 'note', doc: second.doc, note: { t: 'please-save' } });
    await app.until(() => app.textOnDisk(PATH).includes('MORE'), 'the delegated save to land');
  });

  it('a Save As done in the other window moves this window to the new file', async () => {
    const NEW = '/docs/Renamed.cmir';
    app.disk.files.set(NEW, app.disk.files.get(PATH)!);
    second.line.send({
      t: 'note',
      doc: second.doc,
      note: { t: 'saved', version: -1, filename: 'Renamed.cmir', handle: NEW, format: 'cmir', docId: 'doc-id-1' },
    });
    await app.until(() => document.title.startsWith('Renamed.cmir:1'), 'the new name');
    app.type(' AFTER');
    await app.until(() => second.state.doc.textContent.includes('AFTER'), 'the edit to reach the document');
    app.mod.runRibbon('save');
    await app.until(() => app.textOnDisk(NEW).includes('AFTER'), 'the save to land in the new file');
    expect(app.textOnDisk(PATH)).not.toContain('AFTER');
  });

  it('the cloud badge state reaches the other window, and its decisions are carried out here', async () => {
    const disk = await import('../../src/editor/disk-conflict.js');
    const handle = 'Renamed.cmir';
    const P = '/docs/Renamed.cmir';
    void handle;
    const diskNotes = (): Array<{ info: { state: string } | null }> =>
      second.notes.filter((n) => (n as { t: string }).t === 'disk') as never;
    disk.noteDocRegistered(P, 'fresh', 'dropbox');
    await app.until(() => diskNotes().at(-1)?.info?.state === 'synced', 'the synced state');
    disk.noteDiskChanged(P);
    await app.until(() => diskNotes().at(-1)?.info?.state === 'changed', 'the changed state');

    // "Keep my changes", chosen in the other window: this window overwrites the file.
    app.type(' MINE');
    await app.until(() => second.state.doc.textContent.includes('MINE'), 'the edit to reach the document');
    second.line.send({ t: 'note', doc: second.doc, note: { t: 'disk-choice', choice: 'mine' } });
    await app.until(() => app.textOnDisk(P).includes('MINE'), 'the forced save');

    // "Keep their changes", chosen in the other window: the file's content
    // replaces the document in BOTH windows, and they stay linked.
    const { cmirBytes } = await import('./_harness.js');
    app.disk.files.set(P, cmirBytes(sampleDoc('From the other device'), 'doc-id-1'));
    second.line.send({ t: 'note', doc: second.doc, note: { t: 'disk-choice', choice: 'theirs' } });
    await app.until(() => text().includes('From the other device'), 'the reload here');
    await app.until(() => second.state.doc.textContent.includes('From the other device'), 'the reload in the other window');
    expect(text()).not.toContain('MINE');
    app.type(' STILL LINKED');
    await app.until(() => second.state.doc.textContent.includes('STILL LINKED'), 'the windows to still be linked');
  });

  it('takes the speech-document pin when the window that held it closes', async () => {
    const { getSpeechDocResolver } = await import('../../src/editor/speech-doc-registry.js');
    const resolver = getSpeechDocResolver();
    expect(resolver.getSpeechUid()).toBeNull();
    // The other window (number 2) held the pin and is closing.
    second.line.send({ t: 'note', doc: second.doc, note: { t: 'take-speech' } });
    await app.until(() => resolver.getSpeechUid() !== null, 'this window to take the pin');
    expect(resolver.viewForUid(resolver.getSpeechUid()!)).toBe(app.view());
  });

  it('a closing window that holds the pin tells the others to take it', async () => {
    // (This window holds it now, from the step above; it closes in the next step.)
    expect(second.notes.some((n) => (n as { t: string }).t === 'take-speech')).toBe(false);
  });

  it('closing this window while the other is open asks nothing, even with unsaved changes', async () => {
    app.type(' UNSAVED');
    await app.until(() => second.state.doc.textContent.includes('UNSAVED'), 'the edit to reach the document');
    const closes = app.called('closeSelf');
    app.emit('onCloseRequest');
    await app.until(() => app.called('closeSelf') === closes + 1, 'the window to close');
    expect(app.dialog()).toBeNull();
    // The document lives on with the other window, edit included.
    await app.until(() => second.views.length === 1, 'the other window to be the only view');
    expect(second.notes.some((n) => (n as { t: string }).t === 'take-speech')).toBe(true);
    expect(service.hostOf(second.doc)!.state.doc.textContent).toContain('UNSAVED');
  });
});
