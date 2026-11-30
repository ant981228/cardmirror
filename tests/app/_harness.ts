/**
 * App harness: boots the WHOLE editor (src/editor/index.ts, against the
 * real index.html markup) inside jsdom, on a fake desktop bridge with
 * an in-memory disk. For tests of flows that live in the window code —
 * save, Save As, autosave, journaling, close — which no unit test can
 * reach.
 *
 * One boot per test file: the editor is a module with global state, so
 * a file's tests run as steps against one app.
 */
import { readFileSync } from 'node:fs';
import { EditorState } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import type { Node as PMNode } from 'prosemirror-model';
import { schema, newHeadingId } from '../../src/schema/index.js';
import { serializeNative, parseNative } from '../../src/index.js';
import type { JournalEntry } from '../../src/editor/host/types.js';

export interface FakeDisk {
  /** path → bytes. */
  files: Map<string, Uint8Array>;
  /** How many times each path was written by saveExisting / saveAs /
   *  saveConflictedCopy. */
  writes: Map<string, number>;
  journals: Map<string, JournalEntry>;
  /** Paths whose next in-place save is refused as changed-on-disk
   *  (unless forced). Cleared by a forced save. */
  changedOnDisk: Set<string>;
  /** Paths whose in-place save fails as if the file were gone. */
  gone: Set<string>;
  /** What the Save As picker returns next: a path, or null = cancel. */
  nextSaveAsPath: string | null;
  /** Every bridge method called, in order. */
  calls: string[];
  /** Paths this window registered as open. */
  registered: Set<string>;
  /** Listeners the app registered on the bridge (`on…`), by name. */
  listeners: Map<string, Array<(...args: unknown[]) => void>>;
}

export interface App {
  mod: typeof import('../../src/editor/index.js');
  disk: FakeDisk;
  view(): EditorView;
  /** Type `text` at the end of the document. */
  type(text: string): void;
  /** The document stored in a file on the fake disk. */
  docOnDisk(path: string): PMNode;
  textOnDisk(path: string): string;
  /** Let pending promises and zero-delay timers run. */
  settle(): Promise<void>;
  /** Wait (real time) until `cond` holds; throws after ~5s. For work
   *  that finishes off-thread, like the save's compression. */
  until(cond: () => boolean, what?: string): Promise<void>;
  /** How many times the bridge method was called. */
  called(name: string): number;
  /** Fire a bridge event the app subscribed to (e.g. 'onCloseRequest'). */
  emit(name: string, ...args: unknown[]): void;
  /** The topmost open dialog, or null. */
  dialog(): HTMLElement | null;
  /** Click the button in the open dialog whose label contains `label`. */
  clickDialog(label: string): void;
  /** Fork Save As: pick the mode row named `mode` ("As-Is", "Send Doc", …,
   *  "Custom Save") and press Save As. */
  saveAsWithMode(mode: string): void;
}

export function sampleDoc(text = 'Body text'): PMNode {
  const n = schema.nodes;
  return n['doc']!.createChecked(null, [
    n['card']!.createChecked(null, [
      n['tag']!.create({ id: newHeadingId() }, schema.text('Tag')),
      n['card_body']!.create(null, schema.text(text)),
    ]),
  ]);
}

export function cmirBytes(doc: PMNode, docId?: string): Uint8Array {
  return serializeNative(doc, docId ? { docId } : {});
}

function basename(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1);
}

export interface BootOptions {
  /** Open this file in the window at startup (as a spawned window does). */
  open?: { path: string; doc: PMNode; docId?: string };
  /** Crash-recovery journals left by a previous run. */
  journals?: JournalEntry[];
  /** Files already on the fake disk. */
  files?: Record<string, Uint8Array>;
  /** Values for the app's settings store. */
  settings?: Record<string, unknown>;
  /** Extra / overriding bridge methods. */
  api?: Record<string, (...args: never[]) => unknown>;
}

export async function bootApp(opts: BootOptions = {}): Promise<App> {
  const html = readFileSync('index.html', 'utf8');
  const body = html
    .slice(html.indexOf('<body'), html.indexOf('</body>'))
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/^<body[^>]*>/, '');
  document.body.innerHTML = body;

  const w = window as unknown as Record<string, unknown>;
  w['matchMedia'] = (q: string) => ({
    matches: false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  });
  class Observer {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  const g = globalThis as unknown as Record<string, unknown>;
  g['ResizeObserver'] ??= Observer;
  g['IntersectionObserver'] ??= Observer;
  if (opts.settings) localStorage.setItem('pmd-settings', JSON.stringify(opts.settings));

  const disk: FakeDisk = {
    files: new Map(),
    writes: new Map(),
    journals: new Map(),
    changedOnDisk: new Set(),
    gone: new Set(),
    nextSaveAsPath: null,
    calls: [],
    registered: new Set(),
    listeners: new Map(),
  };
  for (const j of opts.journals ?? []) disk.journals.set(j.uid, j);
  for (const [path, bytes] of Object.entries(opts.files ?? {})) disk.files.set(path, bytes);
  const put = (path: string, bytes: Uint8Array): void => {
    disk.files.set(path, bytes);
    disk.writes.set(path, (disk.writes.get(path) ?? 0) + 1);
  };
  let initial = opts.open
    ? {
        filename: basename(opts.open.path),
        bytes: cmirBytes(opts.open.doc, opts.open.docId),
        handle: opts.open.path,
        format: 'cmir' as const,
        uid: null,
      }
    : null;
  if (opts.open) disk.files.set(opts.open.path, initial!.bytes);

  const known: Record<string, (...args: never[]) => unknown> = {
    getInitialDoc: async () => {
      const p = initial;
      initial = null;
      return p;
    },
    isFirstWindow: async () => true,
    speechGet: async () => ({ uid: null }),
    dropzoneList: async () => [],
    quickCardsList: async () => [],
    pairingInboxList: async () => [],
    readJournals: async () => [...disk.journals.values()],
    writeJournal: async (entry: JournalEntry) => void disk.journals.set(entry.uid, entry),
    deleteJournal: async (uid: string) => void disk.journals.delete(uid),
    statFile: async (path: string) =>
      disk.files.has(path) ? { mtimeMs: 1, size: disk.files.get(path)!.byteLength } : null,
    readFileAtPath: async (path: string) =>
      disk.files.has(path)
        ? {
            name: basename(path),
            bytes: disk.files.get(path)!,
            handle: path,
            format: path.endsWith('.docx') ? 'docx' : 'cmir',
          }
        : null,
    openPathCheck: async () => ({ takenByOther: false }),
    openPathRegister: async (path: string) => {
      disk.registered.add(path);
      return { claim: { status: 'claimed' }, provider: null };
    },
    openPathRelease: async (path: string) => void disk.registered.delete(path),
    saveExisting: async (path: string, bytes: Uint8Array, o?: { force?: boolean }) => {
      if (disk.gone.has(path)) throw new Error(`ENOENT: no such file or directory, open '${path}'`);
      if (disk.changedOnDisk.has(path) && !o?.force) throw new Error(`EMODIFIED: ${path} changed on disk`);
      disk.changedOnDisk.delete(path);
      put(path, bytes);
    },
    saveAs: async (_suggested: string, bytes: Uint8Array) => {
      const path = disk.nextSaveAsPath;
      disk.nextSaveAsPath = null;
      if (!path) return null;
      put(path, bytes);
      return { name: basename(path), handle: path };
    },
    saveConflictedCopy: async (path: string, bytes: Uint8Array) => {
      const copy = path.replace(/(\.[a-z]+)$/, ' (conflicted copy)$1');
      put(copy, bytes);
      return { name: basename(copy), handle: copy };
    },
    ...opts.api,
  };
  w['electronAPI'] = new Proxy(
    {},
    {
      get:
        (_t, key: string) =>
        (...args: never[]) => {
          disk.calls.push(key);
          const fn = known[key];
          // Unknown bridge calls resolve to nothing; listeners
          // (`on…`) return a no-op unsubscribe.
          if (fn) return fn(...args);
          if (key.startsWith('on') && typeof (args as unknown[])[0] === 'function') {
            const list = disk.listeners.get(key) ?? [];
            list.push((args as unknown[])[0] as (...a: unknown[]) => void);
            disk.listeners.set(key, list);
            return () => {};
          }
          return Promise.resolve(undefined);
        },
    },
  );

  const mod = await import('../../src/editor/index.js');
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
  };
  // Startup is async (initial doc, recovery scan): wait for a view.
  // Three-pane asks which pane the starting file goes in: take the first.
  for (let i = 0; i < 300 && !mod.getActiveView(); i++) {
    await settle();
    const slot = [...document.querySelectorAll<HTMLElement>('.pmd-route-dialog button')].find((b) =>
      (b.textContent ?? '').includes('Slot 1'),
    );
    if (slot) slot.click();
  }
  for (let i = 0; i < 10; i++) await settle();

  const view = (): EditorView => {
    const v = mod.getActiveView();
    if (!v) throw new Error('no active view');
    return v;
  };
  const docOnDisk = (path: string): PMNode => {
    const bytes = disk.files.get(path);
    if (!bytes) throw new Error(`nothing on the fake disk at ${path}`);
    return parseNative(bytes).doc;
  };
  const dialog = (): HTMLElement | null => {
    const all = document.querySelectorAll<HTMLElement>(
      '.pmd-route-overlay, .pmd-choice-prompt-overlay, .pmd-confirm-overlay, .pmd-save-as-overlay, [role="dialog"]',
    );
    return all.length ? all[all.length - 1]! : null;
  };
  return {
    mod,
    disk,
    view,
    type(text) {
      const v = view();
      const end = EditorState.create({ doc: v.state.doc }).doc.content.size - 2;
      v.dispatch(v.state.tr.insertText(text, end));
    },
    docOnDisk,
    textOnDisk: (path) => docOnDisk(path).textContent,
    settle,
    async until(cond, what = 'condition') {
      for (let i = 0; i < 500; i++) {
        if (cond()) return;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error(`timed out waiting for ${what}`);
    },
    called: (name) => disk.calls.filter((c) => c === name).length,
    emit(name, ...args) {
      for (const fn of disk.listeners.get(name) ?? []) fn(...args);
    },
    dialog,
    clickDialog(label) {
      const d = dialog();
      if (!d) throw new Error(`no dialog open (wanted "${label}")`);
      const btn = [...d.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes(label));
      if (!btn) {
        throw new Error(
          `no "${label}" button; dialog has: ${[...d.querySelectorAll('button')].map((b) => b.textContent?.trim()).join(' | ')}`,
        );
      }
      btn.click();
    },
    saveAsWithMode(mode) {
      const d = dialog();
      if (!d) throw new Error(`no dialog open (wanted mode "${mode}")`);
      const row = [...d.querySelectorAll<HTMLElement>('.pmd-save-as-radio-row')].find(
        (r) => r.querySelector('.pmd-save-as-radio-row-label')?.textContent === mode,
      );
      const input = row?.querySelector<HTMLInputElement>('input[type="radio"]');
      if (!input) throw new Error(`no "${mode}" mode in the Save As dialog`);
      input.checked = true;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      const save = [...d.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Save As');
      if (!save) throw new Error('no Save As button');
      save.click();
    },
  };
}
