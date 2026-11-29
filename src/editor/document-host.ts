/**
 * DocumentHost — the per-document object that owns what belongs to a
 * DOCUMENT rather than to a window or a pane.
 *
 * The single-pane editor (module globals in index.ts) and the
 * three-pane shell (DocRecords in multi-pane-shell.ts) each grew their
 * own copy of the document-lifecycle machinery. This module is where
 * those copies converge, one piece at a time, with no behavior change:
 * it is groundwork for showing one document in several views, where
 * the document's lifecycle cannot belong to any one of them.
 *
 * So far it owns:
 *   - the crash-recovery journal: the debounced write, the write
 *     itself, and deleting the entry;
 *   - autosave: the debounce, the write chain and the save itself;
 *   - Save in place: the file work, reported as a `SaveOutcome` for
 *     the window to act on (it owns every dialog);
 *   - the unsaved-changes flag, the edit generation, and the clean
 *     token a save commits through;
 *
 *   - the document's identity: session uid, filename, file handle,
 *     format and Learn docId.
 *
 * It reads the document's content through `deps`, so the shell stays
 * the owner of that until it moves here too. Single-pane has ONE
 * long-lived host, re-pointed at each document opened; three-pane has
 * one per DocRecord.
 */

import type { EditorState, Transaction } from 'prosemirror-state';
import { serializeNativeAsync } from '../index.js';
import { getCommentsState } from './comments-plugin.js';
import type { DocumentIo } from './document-io.js';
import { getHost } from './host/index.js';
import {
  autosaveBlockedForRecoveredDraft,
  clearRecoveredDraftMark,
  recoveredDraftJournalSavedAt,
} from './journal-staleness.js';
import { captureCleanToken } from './save-clean-token.js';
import { serializeWorkingCopy } from './working-copy.js';
import { clearAutosavePausedNotice, docLiveLinkCounts, noteAutosavePausedByLinks } from './autosave-links-notice.js';

/** Journal debounce: this long after the last doc-changing edit. */
export const JOURNAL_DELAY_MS = 3000;
/** Autosave debounce: this long after the last doc-changing edit. */
export const AUTOSAVE_DELAY_MS = 5000;
/** Debounces are pure trailing: every edit (a co-editing partner's too)
 *  pushed the write back, so a busy stretch could go minutes with no
 *  autosave or crash journal. Past this much pending time the next edit
 *  fires the write immediately instead of re-arming the delay. */
export const PENDING_WRITE_MAX_WAIT_MS = 30_000;

/**
 * A debounced write with a max wait and a strict order.
 *
 * Each `schedule()` pushes the write back by `delayMs`, until edits
 * have been pending for `maxWaitMs`, at which point the next one fires
 * it at once. Runs are chained: with the serialize step async, two
 * rounds could otherwise overlap in flight and land out of order
 * (older bytes clobbering newer). The chain never rejects — a throw
 * from one run goes to `onCrash` and the next run still happens, so
 * one bad round cannot end journaling or autosave for the session.
 */
export class PendingWrite {
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** When the first not-yet-written edit landed (max-wait anchor). */
  private pendingSince: number | null = null;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly delayMs: number,
    private readonly run: () => Promise<unknown>,
    private readonly onCrash: (err: unknown) => void,
    private readonly maxWaitMs: number = PENDING_WRITE_MAX_WAIT_MS,
  ) {}

  /** (Re-)arm the debounce after an edit. */
  schedule(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    const now = Date.now();
    if (this.pendingSince === null) this.pendingSince = now;
    const overdue = now - this.pendingSince >= this.maxWaitMs;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.pendingSince = null;
        this.enqueue();
      },
      overdue ? 0 : this.delayMs,
    );
  }

  /** Whether a write is waiting out its debounce. */
  get armed(): boolean {
    return this.timer !== null;
  }

  /** Drop a write that is waiting out its debounce. A run already in
   *  flight is not affected. */
  cancel(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }

  /** Fire a waiting write NOW instead of at the end of its debounce
   *  (page hiding, window closing). No-op when nothing is waiting. */
  flush(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
    this.enqueue();
  }

  /** Resolves once every run queued so far has settled — for work
   *  that must land BEHIND any write still in flight. */
  settled(): Promise<void> {
    return this.chain;
  }

  private enqueue(): void {
    this.chain = this.chain
      .then(() => this.run())
      .then(() => undefined)
      .catch((err) => this.onCrash(err));
  }
}

/** Who a document is. */
export interface DocIdentity {
  /** Session-scoped uid. Keys the crash-recovery journal entry, so a
   *  document edited but never saved is still recoverable after a hard
   *  kill. */
  uid: string;
  /** Display name: the file's name once it has one. Null for a
   *  single-pane document that was never named. */
  filename: string | null;
  /** Where the file lives: an Electron absolute path string, the
   *  browser's FileSystemFileHandle, or null for a never-saved
   *  document. Save writes here silently; without one, Save falls
   *  through to Save As. */
  handle: unknown;
  /** On-disk format — whether Save goes through the docx exporter or
   *  the native serializer. Null until first saved. */
  format: 'cmir' | 'docx' | null;
  /** Stable per-document id for the Learn annotation layer (SPEC
   *  §3.1). Read from the file on open, minted on first save; null for
   *  a never-saved document. Persisted by every save, autosave and
   *  journal write. */
  docId: string | null;
}

export interface DocumentHostDeps {
  io: DocumentIo;
  /** The document's editor — its current state, and a dispatch for
   *  the comment-thread tidy that precedes a save. Null when no editor
   *  is mounted (nothing to journal or save). */
  view(): { state: EditorState; dispatch: (tr: Transaction) => void } | null;
  /** Whether autosave is switched on for this document right now. */
  autosaveEnabled(): boolean;
  /** The file changed on disk under a save: write `bytes` as a
   *  conflicted copy beside `originalHandle` and switch the document
   *  (whose session uid was `uid` when the save began) to the copy.
   *  `trigger` is who asked: a background autosave must stay silent; a
   *  save the user asked for may announce a failure. False when no
   *  copy could be made. */
  keepBoth(
    originalHandle: string,
    bytes: Uint8Array,
    uid: string,
    trigger: 'auto' | 'manual',
  ): Promise<boolean>;
  /** The document (session uid `uid` when the save began) now lives in
   *  a different file: update its identity and everything hanging off
   *  it — path claim, title, recents, a live session's title. */
  adoptFile(uid: string, filename: string, handle: unknown, format: 'cmir' | 'docx'): void;
  /** An autosave landed (flash the buttons, clear any failure state). */
  onAutosaved(): void;
  /** An autosave attempt failed. */
  onAutosaveFailure(err: unknown): void;
  /** An autosave attempt threw before it could handle its own errors. */
  onAutosaveCrash(err: unknown): void;
  /** Fork: a Word file's autosave was skipped because the document holds
   *  live views or linked copies (refresh the autosave button so it reads
   *  "paused"). */
  onAutosavePaused?(): void;
}

/** What a Save in place did. The document reports; the window decides
 *  what to show and what to do next. */
export type SaveOutcome =
  /** Written. `keptBoth`: the file had changed on disk, so the bytes
   *  went to a conflicted copy beside it and the document now edits
   *  that copy. */
  | { kind: 'saved'; keptBoth: boolean }
  /** The write hung and the user took the watchdog's Save As offer. */
  | { kind: 'wants-save-as' }
  /** The file had changed on disk and the conflicted copy could not be
   *  written either. Already announced by `keepBoth`. */
  | { kind: 'copy-failed' }
  /** The write failed; `error` says how (file gone, folder refused the
   *  write, locked, …). Nothing was announced. */
  | { kind: 'failed'; error: unknown };

/** What a Save As did. */
export type SaveAsOutcome =
  /** Written to the new file, and the document now lives there. */
  | { kind: 'saved'; name: string; handle: unknown }
  /** The user backed out of the Save dialog. Nothing was written. */
  | { kind: 'cancelled' }
  | { kind: 'failed'; error: unknown };

export class DocumentHost implements DocIdentity {
  // Identity. Plain fields for now: the shells still run their own
  // side effects (path claims, titles, recents) when they change one.
  // In single-pane the one host is re-pointed at each document opened.
  uid: string;
  filename: string | null;
  handle: unknown;
  format: 'cmir' | 'docx' | null;
  docId: string | null;

  /** Crash-recovery journal write, debounced. */
  readonly journal: PendingWrite;
  /** Autosave attempt, debounced. */
  readonly autosave: PendingWrite;

  private isDirty = false;
  private generation = 0;

  constructor(
    identity: DocIdentity,
    private readonly deps: DocumentHostDeps,
  ) {
    this.uid = identity.uid;
    this.filename = identity.filename;
    this.handle = identity.handle;
    this.format = identity.format;
    this.docId = identity.docId;
    this.journal = new PendingWrite(
      JOURNAL_DELAY_MS,
      () => this.writeJournalNow(),
      (err) => console.warn('Journal write crashed:', err),
    );
    this.autosave = new PendingWrite(
      AUTOSAVE_DELAY_MS,
      () => this.autosaveNow(),
      (err) => deps.onAutosaveCrash(err),
    );
  }

  /** The name to show: the filename, or "Untitled" before it has one. */
  get displayName(): string {
    return this.filename ?? 'Untitled';
  }

  /** Whether the document has unsaved changes — true on any
   *  doc-changing edit, cleared when a save lands (through its clean
   *  token) and when the document is replaced. Drives the close
   *  prompts: a clean document closes without asking. */
  get dirty(): boolean {
    return this.isDirty;
  }

  /** Edit generation — bumped on every doc-changing edit and on every
   *  `resetClean`. A save captures it right before serializing, so a
   *  save that completes after further edits (or after the document
   *  was replaced) cannot mark the CURRENT content clean. */
  get editGen(): number {
    return this.generation;
  }

  /** A doc-changing edit landed. */
  noteEdit(): void {
    this.isDirty = true;
    this.generation++;
  }

  /** The document was replaced (Open, New, recovery): clean, and any
   *  in-flight save's clean token is invalidated — a save of the
   *  PREVIOUS document must not mark the new one clean. */
  resetClean(): void {
    this.isDirty = false;
    this.generation++;
  }

  /** Set the flag directly, WITHOUT touching the generation: restoring
   *  a document's saved dirty state, or discarding its changes on
   *  purpose. In-flight clean tokens stay valid. */
  setDirty(dirty: boolean): void {
    this.isDirty = dirty;
  }

  /** Capture RIGHT BEFORE serializing a save; call the returned
   *  function after the write lands. It marks the document clean and
   *  drops its journal only when no edit arrived in between (see
   *  save-clean-token.ts), and reports whether it did. */
  captureCleanToken(): () => boolean {
    return captureCleanToken({
      editGen: () => this.generation,
      // Direct flag clear — resetClean() would bump the generation and
      // wrongly invalidate other in-flight tokens.
      markClean: () => {
        this.isDirty = false;
      },
      clearJournal: () => {
        void this.clearJournal();
      },
    });
  }

  /** Serialize the document and write it as a journal entry under its
   *  uid. Returns false when the write FAILED (logged); true when it
   *  landed or there was nothing to do. The debounced path ignores the
   *  result; the mode-switch flow must not — a doc whose journal
   *  failed would silently not reopen (or reopen stale) after the
   *  reload. */
  async writeJournalNow(): Promise<boolean> {
    const state = this.deps.view()?.state;
    if (!state) return true;
    const host = getHost();
    if (!host.journalsSupported) return true;
    // Identity and content captured TOGETHER, before the await: a doc
    // switch landing inside the serialize would otherwise journal doc
    // A's content under doc B's uid / filename / handle, and an
    // in-place recovery save would write A into B's file (audit 8).
    const { uid, handle, format, docId, displayName } = this;
    try {
      const bytes = await serializeNativeAsync(state.doc, {
        threads: Array.from(getCommentsState(state).threads.values()),
        ...(docId ? { docId } : {}),
      });
      // The doc was swapped out while we serialized: these bytes
      // belong to a session that is over, and its journal was cleared
      // by the switch.
      if (uid !== this.uid) return true;
      // A recovered-but-not-yet-saved draft carries its ORIGINAL
      // journal savedAt forward, so the stale-overwrite guard survives
      // relaunches and mode switches even though this write stamps
      // savedAt = now.
      const recoveredFrom = recoveredDraftJournalSavedAt(uid);
      await host.writeJournal({
        uid,
        filename: displayName,
        // Kept as-is: Electron path string OR the browser's
        // FileSystemFileHandle (both survive the journal round-trip).
        handle,
        format,
        savedAt: new Date().toISOString(),
        ...(recoveredFrom ? { recoveredFromSavedAt: recoveredFrom } : {}),
        bytes,
      });
      return true;
    } catch (err) {
      console.warn('Journal write failed:', err);
      return false;
    }
  }

  /** One autosave attempt: write the document to its file in the
   *  background. Does nothing unless autosave is on, the document is a
   *  saved `.cmir` or `.docx` file and the platform can write in place.
   *  (Fork: upstream autosaves `.cmir` only. A `.docx` is skipped while
   *  the document holds live views or linked copies — an autosave can't
   *  ask "this will flatten them" the way a manual save does — with a
   *  one-time notice; it resumes on its own once they are gone.) Reports
   *  its own failures. */
  async autosaveNow(): Promise<void> {
    const { deps } = this;
    const { io } = deps;
    if (!deps.autosaveEnabled()) return;
    const format = this.format;
    if (format !== 'cmir' && format !== 'docx') return;
    // Any on-disk handle: an Electron path string OR the web edition's
    // FileSystemFileHandle.
    const handle = this.handle;
    if (handle == null || handle === '') return;
    if (!io.supportsInPlaceSave()) return;
    // A recovered draft may only be written by a MANUAL save until its
    // first one lands — the stale-overwrite confirmation lives on the
    // manual path, and an autosave here would silently do the exact
    // overwrite it guards against.
    if (autosaveBlockedForRecoveredDraft(this.uid)) return;
    const view = deps.view();
    if (!view) return;
    if (format === 'docx') {
      const { views, copies } = docLiveLinkCounts(view.state.doc);
      if (views + copies > 0) {
        deps.onAutosavePaused?.();
        noteAutosavePausedByLinks(this.uid, views, copies);
        return;
      }
      clearAutosavePausedNotice(this.uid);
    }
    // Captured before any await: a keep-both copy commits to THIS doc.
    const uid = this.uid;
    const name = this.displayName;
    try {
      // Capture before serializing — keystrokes during the write are
      // not in the saved bytes and must keep the doc dirty + journaled.
      const commitClean = this.captureCleanToken();
      // The same bytes a manual Save writes (see working-copy.ts); the
      // doc's identity is preserved — a saved .cmir already has one, and
      // without it the write would strip it.
      const docId = this.docId;
      const bytes = await serializeWorkingCopy(view, format, docId, io.docxOptions);
      // A Word file's version snapshot is kept as .cmir (what the history
      // store reads and dedupes), not as the zip just written.
      io.snapshotVersion(
        docId,
        format === 'docx' ? () => serializeWorkingCopy(view, 'cmir', docId, io.docxOptions) : bytes,
        'auto',
      );
      try {
        await io.writeInPlaceQuietly(handle, bytes, name);
      } catch (err) {
        // Changed on disk under us: keep both, same as a manual save —
        // the write is non-destructive, and a paused autosave would
        // leave edits unsaved for as long as the user failed to notice.
        if (!io.isChangedOnDisk(err) || typeof handle !== 'string') throw err;
        if (!(await deps.keepBoth(handle, bytes, uid, 'auto'))) throw err;
      }
      commitClean();
      deps.onAutosaved();
    } catch (err) {
      deps.onAutosaveFailure(err);
    }
  }

  /** Save the document to its own file, as the user asked — the file
   *  work of the Save command. The caller has already established that
   *  there IS a file to write (`handle` and `format` set, the platform
   *  can write in place, permission granted) and asked whatever it
   *  needed to ask first. Shows nothing itself beyond the slow-save
   *  watchdog; never throws.
   *
   *  `docId` is the identity to embed (minted by the caller on a first
   *  save). `force` overwrites a file that changed on disk — the
   *  user's explicit "keep my changes". */
  async saveInPlace(opts: { docId: string | null; force?: boolean }): Promise<SaveOutcome> {
    const { deps } = this;
    const { io } = deps;
    const view = deps.view();
    const { handle, format, filename } = this;
    if (!view || handle == null || !format) {
      return { kind: 'failed', error: new Error('This document has no file to save to.') };
    }
    // Captured before any await: a keep-both copy commits to THIS doc.
    const uid = this.uid;
    try {
      // Capture the clean token BEFORE serializing: edits that land
      // from here on are not in the written bytes and must keep the doc
      // dirty.
      const commitClean = this.captureCleanToken();
      // A pre-write hang (serialize) is invisible to the write
      // watchdog — surface it instead of waiting silently.
      const bytes = await io.warnIfSlow(
        serializeWorkingCopy(view, format, opts.docId, io.docxOptions),
        filename,
      );
      // Version-history snapshot BEFORE the disk write is awaited: a
      // save whose destination folder hangs (cloud-sync placeholder)
      // still leaves a recoverable version in app data.
      if (!opts.force) {
        io.snapshotVersion(
          opts.docId,
          format === 'docx' ? () => serializeWorkingCopy(view, 'cmir', opts.docId, io.docxOptions) : bytes,
          'manual',
        );
      }
      let keptBoth = false;
      try {
        const result = await io.writeInPlace(handle, bytes, filename, opts.force ? { force: true } : undefined);
        if (result === 'saveAs') return { kind: 'wants-save-as' };
      } catch (err) {
        // The file changed on disk since this window's baseline —
        // another program, device, or sync service wrote the path while
        // this doc was open — or this window holds no baseline for it.
        // Blindly writing would destroy that version, so keep both: the
        // in-memory document becomes a conflicted copy beside the
        // original and the document switches to the copy.
        if (!io.isChangedOnDisk(err) || typeof handle !== 'string') throw err;
        if (!(await deps.keepBoth(handle, bytes, uid, 'manual'))) return { kind: 'copy-failed' };
        keptBoth = true;
      }
      // Written to a file — no longer a stale-recovery-overwrite
      // candidate.
      if (!opts.force) clearRecoveredDraftMark(uid);
      // Marks clean + drops the journal ONLY if no edits landed while
      // the serialize/write was in flight.
      commitClean();
      return { kind: 'saved', keptBoth };
    } catch (err) {
      return { kind: 'failed', error: err };
    }
  }

  /** Save the document to a NEW file the user picks, and move the
   *  document there — the file work of a full Save As. (An export that
   *  drops content is not this: the document keeps its own file, so it
   *  never comes through here.) The window has already collected the
   *  name, format and options; `serialize` produces the bytes for that
   *  choice. Shows the platform's Save dialog and nothing else; never
   *  throws. */
  async saveAsNewFile(opts: {
    suggestedName: string;
    format: 'cmir' | 'docx';
    filters: { name: string; extensions: string[] }[];
    serialize(): Promise<Uint8Array>;
    /** Fork: write somewhere chosen up front (a remembered folder) instead
     *  of showing the platform Save dialog. Null = the user cancelled. */
    writeTo?: (bytes: Uint8Array) => Promise<{ name: string; handle: unknown } | null>;
  }): Promise<SaveAsOutcome> {
    const { deps } = this;
    const { io } = deps;
    // The doc this save is FOR, fixed now: the result commits to it by
    // uid, whatever happens while the dialog is up.
    const uid = this.uid;
    // Open the dialog next to the doc's current path (or, after a
    // rename/move broke it, the nearest surviving parent folder).
    const nearPath = typeof this.handle === 'string' && this.handle ? this.handle : undefined;
    try {
      // Before serializing — mid-write edits must keep the doc dirty.
      const commitClean = this.captureCleanToken();
      // A hung serialize here would suppress even the Save dialog.
      const bytes = await io.warnIfSlow(opts.serialize(), opts.suggestedName);
      const result = opts.writeTo
        ? await opts.writeTo(bytes)
        : await io.saveAs(opts.suggestedName, bytes, {
            filters: opts.filters,
            ...(nearPath ? { nearPath } : {}),
          });
      if (!result) return { kind: 'cancelled' };
      deps.adoptFile(uid, result.name, result.handle, opts.format);
      // Mark clean + drop the now-redundant journal, unless edits
      // landed while the write was in flight.
      commitClean();
      return { kind: 'saved', name: result.name, handle: result.handle };
    } catch (err) {
      return { kind: 'failed', error: err };
    }
  }

  /** Write the document as a conflicted copy beside its file and move
   *  the document to the copy, WITHOUT first trying to save in place —
   *  the user's explicit "keep both". False when there is no file to
   *  sit beside or the copy could not be written (announced by
   *  `keepBoth`). */
  async saveAsConflictedCopy(opts: { docId: string | null }): Promise<boolean> {
    const { deps } = this;
    const view = deps.view();
    const { handle, format } = this;
    if (!view || typeof handle !== 'string' || !handle || !format) return false;
    // Captured before any await: the copy commits to THIS doc.
    const uid = this.uid;
    const commitClean = this.captureCleanToken();
    const bytes = await serializeWorkingCopy(view, format, opts.docId, deps.io.docxOptions);
    if (!(await deps.keepBoth(handle, bytes, uid, 'manual'))) return false;
    commitClean();
    return true;
  }

  /** Delete the document's journal entry — after a successful save,
   *  on explicit close, and when the document is replaced.
   *  Best-effort; failures are logged. */
  async clearJournal(): Promise<void> {
    const host = getHost();
    if (!host.journalsSupported) return;
    try {
      await host.deleteJournal(this.uid);
    } catch (err) {
      console.warn('Journal delete failed:', err);
    }
  }
}
