/**
 * Document host service — the documents that live in the background
 * process, and the messages that reach them.
 *
 * A document moves here when it gains a second WINDOW (single-pane New
 * Window). The window that had it packs it up (`DocHandoff`: content,
 * comment threads, cursor, undo history); from then on every window
 * showing it is a `RemoteDocView` of the `RemoteDocHost` created here
 * (remote-doc.ts). The document stays here until its last window
 * closes, even if it goes back down to one window: moving it back would
 * be a second handoff for no gain.
 *
 * This file is the service's logic with no transport: `handle` takes a
 * message from a window, `send` delivers one to a window. The Electron
 * utility process entry (apps/desktop/src/doc-host-main.ts) wires those
 * to message ports; tests call them directly.
 */

import { EditorState, Selection } from 'prosemirror-state';
import type { Schema } from 'prosemirror-model';
import { buildDocumentPlugins } from './document-plugins.js';
import { loadThreads, type Thread } from './comments-plugin.js';
import { restoreHistory, type HistoryJSON } from './history-plugin.js';
import { coordinatorKey, type LeaseRecord } from './ai/edit-coordinator.js';
import { RemoteDocHost, type DocSnapshot, type ToHost, type ToView } from './remote-doc.js';

/** A document as the window that had it hands it over. */
export interface DocHandoff {
  doc: unknown;
  threads: Thread[];
  selection: unknown;
  /** AI edit locks held at the moment of the handoff (an operation may
   *  be mid-flight). */
  locks?: LeaseRecord[];
  /** Null when the window could not pack its history. */
  history: HistoryJSON | null;
}

/** A window → the service. `doc` names the document (its uid). */
export type ServiceRequest =
  | { t: 'create'; doc: string; handoff: DocHandoff }
  | { t: 'attach'; doc: string }
  | { t: 'detach'; doc: string }
  /** Ask for the current list of windows (answered with `views`). */
  | { t: 'count'; doc: string }
  | { t: 'doc'; doc: string; msg: ToHost }
  /** Something for the document's OTHER windows ("I saved it", "it was
   *  renamed"). The service relays it and does not read it. */
  | { t: 'note'; doc: string; note: unknown };

/** The service → a window. */
export type ServiceReply =
  | { t: 'created'; doc: string; historyKept: boolean }
  | { t: 'attached'; doc: string; snapshot: DocSnapshot }
  | { t: 'missing'; doc: string }
  /** The detach was processed: the sender is no longer a view. */
  | { t: 'left'; doc: string }
  | { t: 'doc'; doc: string; msg: ToView }
  | { t: 'note'; doc: string; from: string; note: unknown }
  /** The windows showing the document now, in the order they joined.
   *  A window's place in the list is its view number (Name:1, Name:2);
   *  the first does the document's file work. */
  | { t: 'views'; doc: string; views: string[]; you: string };

export class DocHostService {
  private readonly docs = new Map<string, { host: RemoteDocHost; views: Set<string> }>();

  constructor(
    private readonly schema: Schema,
    private readonly send: (view: string, reply: ServiceReply) => void,
  ) {}

  get documentCount(): number {
    return this.docs.size;
  }

  /** For tests and diagnostics. */
  hostOf(doc: string): RemoteDocHost | null {
    return this.docs.get(doc)?.host ?? null;
  }

  handle(view: string, req: ServiceRequest): void {
    if (req.t === 'create') return this.create(view, req.doc, req.handoff);
    const entry = this.docs.get(req.doc);
    if (!entry) {
      this.send(view, req.t === 'detach' ? { t: 'left', doc: req.doc } : { t: 'missing', doc: req.doc });
      return;
    }
    if (req.t === 'attach') {
      entry.views.add(view);
      this.send(view, { t: 'attached', doc: req.doc, snapshot: entry.host.attach(view) });
      this.announce(req.doc);
    } else if (req.t === 'detach') {
      this.drop(view, req.doc);
      this.send(view, { t: 'left', doc: req.doc });
    } else if (req.t === 'count') {
      this.send(view, { t: 'views', doc: req.doc, views: [...entry.views], you: view });
    } else if (!entry.views.has(view)) {
      return;
    } else if (req.t === 'note') {
      for (const v of entry.views) if (v !== view) this.send(v, { t: 'note', doc: req.doc, from: view, note: req.note });
    } else {
      entry.host.receive(view, req.msg);
    }
  }

  /** A window went away without saying so (closed, crashed). */
  viewGone(view: string): void {
    for (const doc of [...this.docs.keys()]) this.drop(view, doc);
  }

  private create(view: string, doc: string, handoff: DocHandoff): void {
    if (this.docs.has(doc)) {
      // Two windows raced to hand over the same document: the first
      // one's copy is the document. Tell the second to attach instead.
      this.send(view, { t: 'created', doc, historyKept: true });
      return;
    }
    let state = EditorState.create({
      doc: this.schema.nodeFromJSON(handoff.doc),
      plugins: buildDocumentPlugins(),
    });
    if (handoff.threads.length > 0) state = state.apply(loadThreads(state, handoff.threads));
    try {
      state = state.apply(
        state.tr.setSelection(Selection.fromJSON(state.doc, handoff.selection as never)).setMeta('addToHistory', false),
      );
    } catch {
      /* no usable cursor: the start of the document */
    }
    for (const lease of handoff.locks ?? []) {
      state = state.apply(state.tr.setMeta(coordinatorKey, { t: 'register', lease }).setMeta('addToHistory', false));
    }
    let historyKept = false;
    if (handoff.history) {
      const restored = restoreHistory(state, handoff.history);
      if (restored) {
        state = restored;
        historyKept = true;
      }
    }
    const host = new RemoteDocHost(state, (to, msg) => this.send(to, { t: 'doc', doc, msg }));
    this.docs.set(doc, { host, views: new Set() });
    this.send(view, { t: 'created', doc, historyKept });
  }

  private drop(view: string, doc: string): void {
    const entry = this.docs.get(doc);
    if (!entry || !entry.views.delete(view)) return;
    entry.host.detach(view);
    if (entry.views.size === 0) this.docs.delete(doc);
    else this.announce(doc);
  }

  private announce(doc: string): void {
    const entry = this.docs.get(doc);
    if (!entry) return;
    const views = [...entry.views];
    for (const v of views) this.send(v, { t: 'views', doc, views, you: v });
  }
}
