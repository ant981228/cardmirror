/**
 * DocumentHost (document-host.ts): the debounced journal/autosave
 * writes and the journal write itself, shared by the single-pane
 * session and the three-pane shell's records. These pin the timing
 * and ordering rules both layouts relied on before the code was
 * shared.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toastSpy = vi.hoisted(() => vi.fn());
vi.mock('../../src/editor/toast.js', () => ({ showToast: toastSpy }));
import { EditorState } from 'prosemirror-state';
import { schema, newHeadingId } from '../../src/schema/index.js';
import {
  AUTOSAVE_DELAY_MS,
  DocumentHost,
  JOURNAL_DELAY_MS,
  PENDING_WRITE_MAX_WAIT_MS,
  PendingWrite,
  type DocIdentity,
} from '../../src/editor/document-host.js';
import * as hostModule from '../../src/editor/host/index.js';
import type { JournalEntry } from '../../src/editor/host/types.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('PendingWrite', () => {
  it('fires once, delay after the LAST schedule', async () => {
    const run = vi.fn(async () => {});
    const w = new PendingWrite(3000, run, () => {});
    w.schedule();
    await vi.advanceTimersByTimeAsync(2000);
    w.schedule();
    await vi.advanceTimersByTimeAsync(2999);
    expect(run).not.toHaveBeenCalled();
    expect(w.armed).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(w.armed).toBe(false);
  });

  it('stops pushing the write back once edits have been pending for the max wait', async () => {
    const run = vi.fn(async () => {});
    const w = new PendingWrite(3000, run, () => {}, 10_000);
    // An edit every 2s: the 3s quiet gap never comes.
    for (let t = 0; t < 10_000; t += 2000) {
      w.schedule();
      await vi.advanceTimersByTimeAsync(2000);
    }
    expect(run).not.toHaveBeenCalled();
    w.schedule(); // 10s pending: this one fires at once
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    // The anchor resets: the next edit waits the full delay again.
    w.schedule();
    await vi.advanceTimersByTimeAsync(2999);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('runs strictly one after another, in order', async () => {
    const log: string[] = [];
    let release!: () => void;
    let n = 0;
    const w = new PendingWrite(
      100,
      async () => {
        const id = ++n;
        log.push(`start ${id}`);
        if (id === 1) await new Promise<void>((r) => (release = r));
        log.push(`end ${id}`);
      },
      () => {},
    );
    w.schedule();
    await vi.advanceTimersByTimeAsync(100);
    w.schedule();
    await vi.advanceTimersByTimeAsync(100);
    expect(log).toEqual(['start 1']); // second round waits for the first
    release();
    await w.settled();
    expect(log).toEqual(['start 1', 'end 1', 'start 2', 'end 2']);
  });

  it('a run that throws goes to onCrash and does not end the chain', async () => {
    const crashes: unknown[] = [];
    let n = 0;
    const w = new PendingWrite(
      100,
      async () => {
        if (++n === 1) throw new Error('boom');
      },
      (err) => crashes.push(err),
    );
    w.schedule();
    await vi.advanceTimersByTimeAsync(100);
    await w.settled();
    w.schedule();
    await vi.advanceTimersByTimeAsync(100);
    await w.settled();
    expect(n).toBe(2);
    expect(crashes).toHaveLength(1);
  });

  it('cancel drops a waiting write; flush fires it now; both are no-ops when idle', async () => {
    const run = vi.fn(async () => {});
    const w = new PendingWrite(3000, run, () => {});
    w.cancel();
    w.flush();
    expect(run).not.toHaveBeenCalled();
    w.schedule();
    w.cancel();
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).not.toHaveBeenCalled();
    w.schedule();
    w.flush();
    await w.settled();
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(1); // the timer was consumed
  });
});

describe('DocumentHost', () => {
  const doc = schema.nodes['doc']!.createChecked(null, [
    schema.nodes['paragraph']!.create(null, schema.text('hello')),
  ]);
  const state = EditorState.create({ doc });
  const CHANGED = new Error('EMODIFIED');
  const SLOW = new Error('slow');

  function fakePlatform(opts: { supported?: boolean; failWrite?: boolean } = {}) {
    const written: JournalEntry[] = [];
    const deleted: string[] = [];
    vi.spyOn(hostModule, 'getHost').mockReturnValue({
      journalsSupported: opts.supported ?? true,
      writeJournal: async (entry: JournalEntry) => {
        if (opts.failWrite) throw new Error('disk full');
        written.push(entry);
      },
      deleteJournal: async (uid: string) => {
        deleted.push(uid);
      },
    } as never);
    return { written, deleted };
  }

  interface Rig {
    enabled: boolean;
    inPlace: boolean;
    writes: Array<{ handle: unknown; bytes: Uint8Array }>;
    snapshots: number;
    /** Next writes fail with these errors, in order. */
    failWith: unknown[];
    keepBoth: Array<{ original: string; uid: string; trigger: string }>;
    keepBothResult: boolean;
    /** Where the Save dialog lands; null = cancelled. */
    pick: string | null;
    adopted: Array<{ uid: string; filename: string; handle: unknown; format: string }>;
    saved: number;
    failures: unknown[];
    crashes: unknown[];
    gcDispatches: number;
  }

  function makeHost(over: Partial<DocIdentity> = {}, docState: EditorState = state) {
    const rig: Rig = {
      enabled: true,
      inPlace: true,
      writes: [],
      snapshots: 0,
      failWith: [],
      keepBoth: [],
      keepBothResult: true,
      pick: null,
      adopted: [],
      saved: 0,
      failures: [],
      crashes: [],
      gcDispatches: 0,
    };
    let current = docState;
    const crashes = rig.crashes;
    const host = new DocumentHost(
      {
        uid: 'doc-1',
        filename: 'File.cmir',
        handle: '/tmp/File.cmir',
        format: 'cmir',
        docId: 'learn-id',
        ...over,
      },
      {
        io: {
          supportsInPlaceSave: () => rig.inPlace,
          snapshotVersion: () => void rig.snapshots++,
          writeInPlaceQuietly: async (handle, bytes) => {
            if (rig.failWith.length) throw rig.failWith.shift();
            rig.writes.push({ handle, bytes });
          },
          writeInPlace: async (handle, bytes, _name, o) => {
            if (rig.failWith.length) {
              const next = rig.failWith.shift();
              if (next === SLOW) return 'saveAs';
              if (!(next === CHANGED && o?.force)) throw next;
            }
            rig.writes.push({ handle, bytes });
            return 'done';
          },
          saveAs: async (_name, bytes) => {
            if (rig.failWith.length) throw rig.failWith.shift();
            if (rig.pick === null) return null;
            rig.writes.push({ handle: rig.pick, bytes });
            return { name: rig.pick.slice(rig.pick.lastIndexOf('/') + 1), handle: rig.pick };
          },
          warnIfSlow: (work) => work,
          docxOptions: () => ({ defaultFont: 'Calibri', generator: { application: 'T', version: '0' } }),
          isChangedOnDisk: (err) => err === CHANGED,
        },
        view: () => ({
          get state() {
            return current;
          },
          dispatch: (tr) => {
            rig.gcDispatches++;
            current = current.apply(tr);
          },
        }),
        autosaveEnabled: () => rig.enabled,
        keepBoth: async (original, _bytes, uid, trigger) => {
          rig.keepBoth.push({ original, uid, trigger });
          return rig.keepBothResult;
        },
        adoptFile: (uid, filename, handle, format) => void rig.adopted.push({ uid, filename, handle, format }),
        onAutosaved: () => void rig.saved++,
        onAutosaveFailure: (err) => void rig.failures.push(err),
        onAutosaveCrash: (err) => void rig.crashes.push(err),
      },
    );
    const identity = host; // identity lives on the host itself
    return { host, identity, rig, crashes };
  }

  it('writes the journal under the document identity, a debounce after the edit', async () => {
    const { written } = fakePlatform();
    const { host } = makeHost();
    host.journal.schedule();
    await vi.advanceTimersByTimeAsync(JOURNAL_DELAY_MS - 1);
    expect(written).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await host.journal.settled();
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      uid: 'doc-1',
      filename: 'File.cmir',
      handle: '/tmp/File.cmir',
      format: 'cmir',
    });
    expect(written[0]!.bytes.byteLength).toBeGreaterThan(0);
    expect(written[0]!.recoveredFromSavedAt).toBeUndefined();
  });

  it('a never-named document journals as "Untitled"', async () => {
    const { written } = fakePlatform();
    const { host } = makeHost({ filename: null, handle: null, format: null, docId: null });
    expect(await host.writeJournalNow()).toBe(true);
    expect(written[0]).toMatchObject({ filename: 'Untitled', handle: null, format: null });
  });

  it('does not journal bytes under the wrong document when the document is swapped mid-write', async () => {
    const { written } = fakePlatform();
    const { host, identity } = makeHost();
    const pending = host.writeJournalNow();
    identity.uid = 'doc-2'; // the session moved on while serializing
    expect(await pending).toBe(true);
    expect(written).toHaveLength(0);
  });

  it('reports a failed write as false, and "nothing to do" as true', async () => {
    fakePlatform({ failWrite: true });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await makeHost().host.writeJournalNow()).toBe(false);
    vi.restoreAllMocks();
    const { written } = fakePlatform({ supported: false });
    expect(await makeHost().host.writeJournalNow()).toBe(true);
    expect(written).toHaveLength(0);
  });

  it('displayName falls back to "Untitled"', () => {
    fakePlatform();
    expect(makeHost().host.displayName).toBe('File.cmir');
    expect(makeHost({ filename: null }).host.displayName).toBe('Untitled');
  });

  it('clearJournal deletes the CURRENT identity\'s entry', async () => {
    const { deleted } = fakePlatform();
    const { host, identity } = makeHost();
    await host.clearJournal();
    identity.uid = 'doc-9';
    await host.clearJournal();
    expect(deleted).toEqual(['doc-1', 'doc-9']);
  });

  it('autosave writes the document a debounce after the edit, marks it clean and drops the journal', async () => {
    const { deleted } = fakePlatform();
    const { host, rig } = makeHost();
    host.noteEdit();
    host.autosave.schedule();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS - 1);
    expect(rig.writes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await host.autosave.settled();
    expect(rig.writes).toHaveLength(1);
    expect(rig.writes[0]!.handle).toBe('/tmp/File.cmir');
    expect(rig.writes[0]!.bytes.byteLength).toBeGreaterThan(0);
    expect(rig.snapshots).toBe(1);
    expect(rig.saved).toBe(1);
    expect(host.dirty).toBe(false);
    expect(deleted).toEqual(['doc-1']);
    expect(PENDING_WRITE_MAX_WAIT_MS).toBe(30_000);
  });

  it('autosave does nothing when off, without a file, or where in-place saves are unsupported', async () => {
    fakePlatform();
    const cases: Array<(r: ReturnType<typeof makeHost>) => void> = [
      (r) => (r.rig.enabled = false),
      (r) => (r.host.handle = null),
      (r) => (r.host.handle = ''),
      (r) => (r.rig.inPlace = false),
    ];
    for (const arrange of cases) {
      const r = makeHost();
      arrange(r);
      r.host.noteEdit();
      await r.host.autosaveNow();
      expect(r.rig.writes).toHaveLength(0);
      expect(r.rig.saved).toBe(0);
      expect(r.rig.failures).toHaveLength(0);
      expect(r.host.dirty).toBe(true);
    }
  });

  it('autosaves a Word file too (fork), but not while it holds a live view', async () => {
    fakePlatform();
    const plain = makeHost({ format: 'docx', filename: 'File.docx', handle: '/tmp/File.docx' });
    plain.host.noteEdit();
    await plain.host.autosaveNow();
    expect(plain.rig.writes).toHaveLength(1);
    expect(plain.host.dirty).toBe(false);

    const id = newHeadingId();
    const linked = EditorState.create({
      doc: schema.nodes['doc']!.createChecked(null, [
        schema.nodes['block']!.create({ id }, schema.text('Source')),
        schema.nodes['self_ref']!.create({ source_heading_id: id, source_label: 'Source' }),
      ]),
    });
    const paused = makeHost({ uid: 'linked-1', format: 'docx', filename: 'L.docx', handle: '/tmp/L.docx' }, linked);
    paused.host.noteEdit();
    await paused.host.autosaveNow();
    expect(paused.rig.writes).toHaveLength(0);
    expect(paused.host.dirty).toBe(true);
    expect(String(toastSpy.mock.calls.at(-1)?.[0])).toContain('Autosave is paused');
  });

  it('a recovered draft is not autosaved until its first manual save', async () => {
    fakePlatform();
    const staleness = await import('../../src/editor/journal-staleness.js');
    const { host, rig } = makeHost({ uid: 'recovered-1' });
    staleness.markRecoveredDraft('recovered-1', '2026-01-01T00:00:00Z');
    try {
      await host.autosaveNow();
      expect(rig.writes).toHaveLength(0);
    } finally {
      staleness.clearRecoveredDraftMark('recovered-1');
    }
    await host.autosaveNow();
    expect(rig.writes).toHaveLength(1);
  });

  it('typing during the write keeps the document dirty', async () => {
    fakePlatform();
    const { host, rig } = makeHost();
    host.noteEdit();
    const saving = host.autosaveNow();
    host.noteEdit(); // lands while serializing
    await saving;
    expect(rig.writes).toHaveLength(1);
    expect(host.dirty).toBe(true);
  });

  it('a failed write is reported, and the document stays dirty', async () => {
    fakePlatform();
    const { host, rig } = makeHost();
    host.noteEdit();
    const boom = new Error('ENOENT');
    rig.failWith.push(boom);
    await host.autosaveNow();
    expect(rig.failures).toEqual([boom]);
    expect(rig.saved).toBe(0);
    expect(host.dirty).toBe(true);
    expect(rig.keepBoth).toHaveLength(0);
  });

  it('changed on disk: keeps both and counts as saved; if no copy can be made, reports the refusal', async () => {
    fakePlatform();
    const a = makeHost();
    a.host.noteEdit();
    a.rig.failWith.push(CHANGED);
    await a.host.autosaveNow();
    expect(a.rig.keepBoth).toEqual([{ original: '/tmp/File.cmir', uid: 'doc-1', trigger: 'auto' }]);
    expect(a.rig.saved).toBe(1);
    expect(a.host.dirty).toBe(false);

    const b = makeHost();
    b.host.noteEdit();
    b.rig.keepBothResult = false;
    b.rig.failWith.push(CHANGED);
    await b.host.autosaveNow();
    expect(b.rig.failures).toEqual([CHANGED]);
    expect(b.host.dirty).toBe(true);

    // A browser file handle has no "beside it" to put a copy.
    const c = makeHost({ handle: { kind: 'file' } });
    c.rig.failWith.push(CHANGED);
    await c.host.autosaveNow();
    expect(c.rig.keepBoth).toHaveLength(0);
    expect(c.rig.failures).toEqual([CHANGED]);
  });

  it('an edit marks the document dirty; a save that saw no later edit marks it clean and drops the journal', async () => {
    const { deleted } = fakePlatform();
    const { host } = makeHost();
    expect(host.dirty).toBe(false);
    host.noteEdit();
    expect(host.dirty).toBe(true);
    const commit = host.captureCleanToken();
    expect(commit()).toBe(true);
    expect(host.dirty).toBe(false);
    await Promise.resolve();
    expect(deleted).toEqual(['doc-1']);
  });

  it('a save overtaken by an edit, or by the document being replaced, does not mark it clean', async () => {
    const { deleted } = fakePlatform();
    const { host } = makeHost();
    host.noteEdit();
    const overtaken = host.captureCleanToken();
    host.noteEdit(); // typed while the write was in flight
    expect(overtaken()).toBe(false);
    expect(host.dirty).toBe(true);

    const stale = host.captureCleanToken();
    host.resetClean(); // another document was opened in the meantime
    host.noteEdit();
    expect(stale()).toBe(false);
    expect(host.dirty).toBe(true);
    await Promise.resolve();
    expect(deleted).toEqual([]);
  });

  it('two saves in flight both commit: a commit does not invalidate the other token', () => {
    fakePlatform();
    const { host } = makeHost();
    host.noteEdit();
    const a = host.captureCleanToken();
    const b = host.captureCleanToken();
    expect(a()).toBe(true);
    expect(b()).toBe(true);
  });

  it('setDirty changes the flag without invalidating an in-flight save', () => {
    fakePlatform();
    const { host } = makeHost();
    const token = host.captureCleanToken();
    host.setDirty(true); // restoring a saved dirty state
    expect(host.dirty).toBe(true);
    expect(token()).toBe(true);
    expect(host.dirty).toBe(false);
  });

  describe('saveInPlace', () => {
    it('writes the file, snapshots a version, marks the document clean and drops the journal', async () => {
      const { deleted } = fakePlatform();
      const { host, rig } = makeHost();
      host.noteEdit();
      expect(await host.saveInPlace({ docId: 'learn-id' })).toEqual({ kind: 'saved', keptBoth: false });
      expect(rig.writes).toHaveLength(1);
      expect(rig.snapshots).toBe(1);
      expect(host.dirty).toBe(false);
      await Promise.resolve();
      expect(deleted).toEqual(['doc-1']);
    });

    it('works with autosave off and for a docx file', async () => {
      fakePlatform();
      const { host, rig } = makeHost({ format: 'docx', handle: '/tmp/File.docx', filename: 'File.docx' });
      rig.enabled = false;
      expect((await host.saveInPlace({ docId: null })).kind).toBe('saved');
      // A real .docx: a zip.
      expect(Array.from(rig.writes[0]!.bytes.slice(0, 2))).toEqual([0x50, 0x4b]);
    });

    it('typing during the write leaves the document dirty, but the save still counts', async () => {
      fakePlatform();
      const { host } = makeHost();
      host.noteEdit();
      const saving = host.saveInPlace({ docId: null });
      host.noteEdit();
      expect((await saving).kind).toBe('saved');
      expect(host.dirty).toBe(true);
    });

    it('changed on disk: keeps both as a MANUAL save and reports it', async () => {
      fakePlatform();
      const { host, rig } = makeHost();
      host.noteEdit();
      rig.failWith.push(CHANGED);
      expect(await host.saveInPlace({ docId: null })).toEqual({ kind: 'saved', keptBoth: true });
      expect(rig.keepBoth).toEqual([{ original: '/tmp/File.cmir', uid: 'doc-1', trigger: 'manual' }]);
      expect(host.dirty).toBe(false);
    });

    it('changed on disk and no copy could be written: reports that, document stays dirty', async () => {
      fakePlatform();
      const { host, rig } = makeHost();
      host.noteEdit();
      rig.keepBothResult = false;
      rig.failWith.push(CHANGED);
      expect(await host.saveInPlace({ docId: null })).toEqual({ kind: 'copy-failed' });
      expect(host.dirty).toBe(true);
    });

    it('force overwrites a changed file: no copy, no version snapshot', async () => {
      fakePlatform();
      const { host, rig } = makeHost();
      host.noteEdit();
      rig.failWith.push(CHANGED);
      expect(await host.saveInPlace({ docId: null, force: true })).toEqual({ kind: 'saved', keptBoth: false });
      expect(rig.keepBoth).toHaveLength(0);
      expect(rig.snapshots).toBe(0);
      expect(rig.writes).toHaveLength(1);
    });

    it('hands back any other failure without throwing, and the user taking Save As from a hung write', async () => {
      fakePlatform();
      const { host, rig } = makeHost();
      host.noteEdit();
      const gone = new Error('ENOENT');
      rig.failWith.push(gone);
      expect(await host.saveInPlace({ docId: null })).toEqual({ kind: 'failed', error: gone });
      rig.failWith.push(SLOW);
      expect(await host.saveInPlace({ docId: null })).toEqual({ kind: 'wants-save-as' });
      expect(host.dirty).toBe(true);
      const none = makeHost({ handle: null });
      expect((await none.host.saveInPlace({ docId: null })).kind).toBe('failed');
    });

    it('a recovered draft stops being one once saved', async () => {
      fakePlatform();
      const staleness = await import('../../src/editor/journal-staleness.js');
      const { host } = makeHost({ uid: 'recovered-2' });
      staleness.markRecoveredDraft('recovered-2', '2026-01-01T00:00:00Z');
      await host.saveInPlace({ docId: null });
      expect(staleness.autosaveBlockedForRecoveredDraft('recovered-2')).toBe(false);
    });
  });

  describe('saveAsNewFile', () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const ask = (host: DocumentHost) =>
      host.saveAsNewFile({ suggestedName: 'New', format: 'cmir', filters: [], serialize: async () => bytes });

    it('writes where the user picked, moves the document there, and marks it clean', async () => {
      const { deleted } = fakePlatform();
      const { host, rig } = makeHost();
      host.noteEdit();
      rig.pick = '/tmp/New.cmir';
      expect(await ask(host)).toEqual({ kind: 'saved', name: 'New.cmir', handle: '/tmp/New.cmir' });
      expect(rig.writes).toEqual([{ handle: '/tmp/New.cmir', bytes }]);
      expect(rig.adopted).toEqual([{ uid: 'doc-1', filename: 'New.cmir', handle: '/tmp/New.cmir', format: 'cmir' }]);
      expect(host.dirty).toBe(false);
      await Promise.resolve();
      expect(deleted).toEqual(['doc-1']);
    });

    it('a cancelled Save dialog changes nothing', async () => {
      fakePlatform();
      const { host, rig } = makeHost();
      host.noteEdit();
      expect(await ask(host)).toEqual({ kind: 'cancelled' });
      expect(rig.adopted).toHaveLength(0);
      expect(host.dirty).toBe(true);
    });

    it('a failed write is handed back, and the document stays where it was', async () => {
      fakePlatform();
      const { host, rig } = makeHost();
      host.noteEdit();
      const boom = new Error('EACCES');
      rig.pick = '/tmp/New.cmir';
      rig.failWith.push(boom);
      expect(await ask(host)).toEqual({ kind: 'failed', error: boom });
      expect(rig.adopted).toHaveLength(0);
      expect(host.dirty).toBe(true);
    });

    it('typing while the Save dialog is up keeps the document dirty in its new file', async () => {
      fakePlatform();
      const { host, rig } = makeHost();
      rig.pick = '/tmp/New.cmir';
      const saving = ask(host);
      host.noteEdit();
      expect((await saving).kind).toBe('saved');
      expect(host.dirty).toBe(true);
    });
  });

  describe('saveAsConflictedCopy', () => {
    it('writes a copy through keepBoth without trying the original, and marks clean', async () => {
      fakePlatform();
      const { host, rig } = makeHost();
      host.noteEdit();
      expect(await host.saveAsConflictedCopy({ docId: null })).toBe(true);
      expect(rig.writes).toHaveLength(0);
      expect(rig.keepBoth).toEqual([{ original: '/tmp/File.cmir', uid: 'doc-1', trigger: 'manual' }]);
      expect(host.dirty).toBe(false);
    });

    it('is refused for a document with no file, or when the copy cannot be written', async () => {
      fakePlatform();
      expect(await makeHost({ handle: null }).host.saveAsConflictedCopy({ docId: null })).toBe(false);
      const { host, rig } = makeHost();
      host.noteEdit();
      rig.keepBothResult = false;
      expect(await host.saveAsConflictedCopy({ docId: null })).toBe(false);
      expect(host.dirty).toBe(true);
    });
  });
});
