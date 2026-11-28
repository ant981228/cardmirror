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
 *   - the autosave debounce and its write chain (the save itself is
 *     still supplied by the shell);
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

import type { EditorState } from 'prosemirror-state';
import { serializeNativeAsync } from '../index.js';
import { getCommentsState } from './comments-plugin.js';
import { getHost } from './host/index.js';
import { recoveredDraftJournalSavedAt } from './journal-staleness.js';
import { captureCleanToken } from './save-clean-token.js';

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
  /** The document's current editor state; null when no editor is
   *  mounted (nothing to journal). */
  state(): EditorState | null;
  /** The shell's autosave attempt for this document. Handles its own
   *  write errors; a throw from its guard lines goes to
   *  `onAutosaveCrash`. */
  runAutosave(): Promise<void>;
  onAutosaveCrash(err: unknown): void;
}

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
      () => deps.runAutosave(),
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
    const state = this.deps.state();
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
