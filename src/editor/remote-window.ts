/**
 * Remote window — one single-pane window's side of a document that is
 * shown in several windows.
 *
 * The document lives in the background document host
 * (doc-host-service.ts); this object owns the window's line to it and
 * the `RemoteDocView` that keeps the window's editor in step
 * (remote-doc.ts). Two ways in:
 *
 *   - `handOff`: this window HAS the document and is about to gain a
 *     sibling. It packs the document (content, threads, cursor, undo
 *     history, locks), sends it to the host, and switches its editor to
 *     following — in one synchronous step, so no edit falls between.
 *   - `join`: this window was opened to show a document the host
 *     already holds. It asks for the current state and mounts it.
 *
 * The windows of a document are ordered by when they joined. A window's
 * place is its view number (Name:1, Name:2); the FIRST does the
 * document's file work (journal, autosave, saving), and the others ask
 * it to. When the first closes, the next becomes first.
 */

import type { EditorState, Plugin, Transaction } from 'prosemirror-state';
import type { Schema } from 'prosemirror-model';
import { getCommentsState } from './comments-plugin.js';
import { queuedThreadAdds } from './comment-clipboard.js';
import { leaseRecords } from './ai/edit-coordinator.js';
import { serializeHistory } from './history-plugin.js';
import { docHistoryLinkPlugin } from './doc-views.js';
import { RemoteDocView, remoteViewGuardPlugin, remoteViewState } from './remote-doc.js';
import { openDocHostLine, type DocHostLine } from './doc-host-client.js';
import type { ServiceReply } from './doc-host-service.js';

export interface RemoteWindowDeps {
  schema: Schema;
  /** The window's editor. */
  state(): EditorState;
  /** Apply through the editor's normal dispatch path (chrome follows). */
  apply(tr: Transaction): void;
  /** Swap the editor's state wholesale (plugin reconfiguration). */
  setState(state: EditorState): void;
  /** The window's plugin list WITHOUT the undo history. */
  viewPlugins(): Plugin[];
  /** View numbering or the window count changed. */
  onViews(): void;
  /** Undo / redo availability changed. */
  onHistory(): void;
  /** Another window of the document sent a note. */
  onNote(note: unknown, from: string): void;
  /** The line to the host broke: this window keeps its document and
   *  goes back to standing alone. */
  onLost(reason: string): void;
}

export class RemoteWindow {
  private link!: RemoteDocView;
  private views: string[] = [];
  private closed = false;
  private idleWaiters: Array<() => void> = [];
  private countWaiters: Array<() => void> = [];
  private leftWaiters: Array<() => void> = [];
  /** False when the host could not rebuild the undo history. */
  historyKept = true;

  private constructor(
    readonly doc: string,
    private readonly line: DocHostLine,
    private readonly deps: RemoteWindowDeps,
  ) {}

  /** This window's view number, from 1. 0 until the host has said. */
  get number(): number {
    return this.views.indexOf(this.line.view) + 1;
  }

  /** How many windows show the document. */
  get count(): number {
    return Math.max(1, this.views.length);
  }

  /** Whether this window does the document's file work. */
  get primary(): boolean {
    return this.views.length === 0 || this.views[0] === this.line.view;
  }

  /** Whether this window is the lowest-numbered one once `leaving` is
   *  gone. */
  lowestAfter(leaving: string): boolean {
    return this.views.filter((v) => v !== leaving)[0] === this.line.view;
  }

  /** The host version this window has applied; with `settled`, what a
   *  save made now contains. */
  get version(): number {
    return this.link.appliedVersion;
  }

  /** Nothing typed here is still waiting for the host's answer. */
  get settled(): boolean {
    return this.link.pendingCount === 0;
  }

  /** Resolves once nothing is waiting (at once if nothing is). */
  whenSettled(): Promise<void> {
    if (this.settled || this.closed) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private historyPlugin(): Plugin {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    return docHistoryLinkPlugin({
      get undoDepth() {
        return self.link.undoDepth;
      },
      get redoDepth() {
        return self.link.redoDepth;
      },
      undo: () => self.link.undo(),
      redo: () => self.link.redo(),
    });
  }

  private makeLink(version: number): void {
    this.link = new RemoteDocView({
      id: this.line.view,
      editor: {
        state: undefined as never,
        apply: (tr) => this.deps.apply(tr),
      },
      send: (msg) => this.line.send({ t: 'doc', doc: this.doc, msg }),
      version,
      pastedThreads: queuedThreadAdds,
      onHistory: () => this.deps.onHistory(),
    });
    // `editor.state` must read the live state every time.
    Object.defineProperty((this.link as unknown as { editor: object }).editor, 'state', {
      get: () => this.deps.state(),
    });
  }

  private listen(onAttached: (reply: Extract<ServiceReply, { t: 'attached' }>) => void, onMissing: () => void): void {
    this.line.onReply((reply) => {
      if (this.closed || reply.doc !== this.doc) return;
      try {
        if (reply.t === 'created') this.historyKept = reply.historyKept;
        else if (reply.t === 'attached') onAttached(reply);
        else if (reply.t === 'missing') onMissing();
        else if (reply.t === 'views') {
          this.views = reply.views;
          for (const w of this.countWaiters.splice(0)) w();
          this.deps.onViews();
        } else if (reply.t === 'left') for (const w of this.leftWaiters.splice(0)) w(); else if (reply.t === 'note') this.deps.onNote(reply.note, reply.from);
        else if (reply.t === 'doc') {
          this.link.receive(reply.msg);
          if (this.settled) for (const w of this.idleWaiters.splice(0)) w();
        }
      } catch (err) {
        // The editor could not take what the document sent: this window
        // is no longer a faithful view. Stand alone rather than drift.
        console.error('[cardmirror] remote window: lost step with the document', err);
        this.lost('This window fell out of step with the document.');
      }
    });
  }

  private lost(reason: string): void {
    if (this.closed) return;
    this.leave();
    this.deps.onLost(reason);
  }

  /** This window has the document; move it to the host and follow it.
   *  Null when no line could be opened or the undo history could not be
   *  packed (the window is untouched). */
  static async handOff(doc: string, deps: RemoteWindowDeps): Promise<RemoteWindow | null> {
    const line = await openDocHostLine();
    if (!line) return null;
    // From here to the end of this function nothing awaits: the state
    // packed is the state the editor switches away from.
    const state = deps.state();
    const history = serializeHistory(state);
    if (!history) {
      line.close();
      return null;
    }
    const win = new RemoteWindow(doc, line, deps);
    win.makeLink(0);
    win.listen(
      (reply) => win.link.adoptSnapshot({ locks: reply.snapshot.locks, undoDepth: reply.snapshot.undoDepth, redoDepth: reply.snapshot.redoDepth }),
      () => win.lost('The shared document is no longer available.'),
    );
    line.send({
      t: 'create',
      doc,
      handoff: {
        doc: state.doc.toJSON(),
        threads: Array.from(getCommentsState(state).threads.values()),
        selection: state.selection.toJSON(),
        locks: leaseRecords(state),
        history,
      },
    });
    line.send({ t: 'attach', doc });
    deps.setState(
      state.reconfigure({ plugins: [remoteViewGuardPlugin, win.historyPlugin(), ...deps.viewPlugins()] }),
    );
    return win;
  }

  /** Show a document the host already holds. `mount` receives the
   *  state to build the editor from. Null when the host has no such
   *  document (or no line). */
  static async join(
    doc: string,
    deps: RemoteWindowDeps,
    mount: (state: EditorState) => void,
  ): Promise<RemoteWindow | null> {
    const line = await openDocHostLine();
    if (!line) return null;
    const win = new RemoteWindow(doc, line, deps);
    const ok = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 10_000);
      win.listen(
        (reply) => {
          clearTimeout(timer);
          mount(remoteViewState(deps.schema, reply.snapshot, [win.historyPlugin(), ...deps.viewPlugins()]));
          win.makeLink(reply.snapshot.seq);
          win.link.adoptSnapshot(reply.snapshot);
          resolve(true);
        },
        () => {
          clearTimeout(timer);
          resolve(false);
        },
      );
      line.send({ t: 'attach', doc });
    });
    if (!ok) {
      win.closed = true;
      line.close();
      return null;
    }
    return win;
  }

  /** Whether `tr` is the document's business (then hand it to
   *  `dispatch` and do not apply it). */
  concerns(tr: Transaction): boolean {
    return !this.closed && this.link.concerns(tr);
  }

  dispatch(tr: Transaction): void {
    this.link.dispatch(tr);
  }

  /** Tell the document's other windows something. */
  note(note: unknown): void {
    if (!this.closed) this.line.send({ t: 'note', doc: this.doc, note });
  }

  /** Ask the host how many windows show the document RIGHT NOW. The
   *  count this object holds lags a sibling's close by a message; a
   *  close decision ("am I the last window? then ask about unsaved
   *  changes") must not be made on a stale one. */
  async freshCount(): Promise<number> {
    if (this.closed) return 1;
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(resolve, 1500);
      this.countWaiters.push(done);
      this.line.send({ t: 'count', doc: this.doc });
    });
    return this.count;
  }

  /** `leave`, resolved once the host has processed it — so the next
   *  window to ask sees this one gone. */
  async leaveConfirmed(): Promise<void> {
    if (this.closed) return;
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(resolve, 1500);
      this.leftWaiters.push(done);
      try {
        this.line.send({ t: 'detach', doc: this.doc });
      } catch {
        done();
      }
    });
    this.closed = true;
    this.line.close();
    for (const w of this.idleWaiters.splice(0)) w();
  }

  /** Stop following (the window is closing, or opening something
   *  else). The editor keeps whatever it shows. */
  leave(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.line.send({ t: 'detach', doc: this.doc });
    } catch {
      /* the line is already gone */
    }
    this.line.close();
    for (const w of this.idleWaiters.splice(0)) w();
  }
}
