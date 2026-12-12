/**
 * Multi-pane workspace shell.
 *
 * Mounted at boot when `settings.get('multiDocWorkspace')` is true.
 * Owns three slots (`slot1` / `slot2` / `slot3`), each holding a stack
 * of 0+ documents. Renders a per-slot pane with a small title chip,
 * the live ProseMirror EditorView, and a footer (word count + Open
 * file button). The nav pane is split into one section per active
 * slot. The shared ribbon, status bar, and Save / Save As route
 * through the focused pane via `setActiveView` in `editor/index.ts`.
 *
 * Comments: a single shared `#comments-column` sits to the right of
 * the multi-row like a narrow fourth slot. The threads shown follow
 * focus, and cards relayout against `view.coordsAtPos` on every
 * focused-pane scroll tick (the column doesn't share a scroll
 * container with any pane).
 *
 * Layout cells:
 *   - 1 active slot  → full width
 *   - 2 active slots → 50/50
 *   - 3 active slots → compact (thirds) OR wide-scroll (paged)
 *
 * Cross-pane drag = copy (handled in `drag-controller.ts`'s commit
 * branch for cross-view drops). Drag from doc → another doc's nav
 * section works the same way: the destination nav section's surface
 * declares its view, the controller treats it as cross-view.
 */

import { EditorState, Selection, TextSelection, type Command, type Transaction } from 'prosemirror-state';
import {
  noteKeptCopy,
  noteReloaded,
  conflictedCopyUserName,
} from './disk-conflict.js';
import { EditorView } from 'prosemirror-view';
import { setViewDocPath } from './transclusion-doc-path.js';
import { Node as PMNode } from 'prosemirror-model';
import { schema, newHeadingId } from '../schema/index.js';
import { parseNative, NativeDamagedError, NATIVE_FILE_EXTENSION } from '../index.js';
import { openDocxOffThread } from './docx-open.js';
import { settings } from './settings.js';
import { MARK_UNREAD_TOGGLE } from './mark-unread-plugin.js';
import { PMD_READ_MODE_TOGGLE } from './read-mode-plugin.js';
import { NUMBERING_REFRESH, numberingDisplaySig } from './numbering-plugin.js';
import { getHost, getElectronHost, isSameOpenHandle, type OpenedFile } from './host/index.js';
import { isFileOpenInAnotherWindow } from './window-coordination.js';
import { commentsKey, loadThreads, type Thread } from './comments-plugin.js';
import { LinkedViews, isFromHost, type ViewPort } from './doc-views.js';
import { DocumentHost } from './document-host.js';
import { documentIo } from './document-io.js';
import { learnStore, type ShowInContextRequest } from './learn-store-host.js';
import { resolveDescriptor, type AnchorDescriptor } from './learn-anchor.js';
import { preciseScrollIntoView } from './precise-scroll.js';

type DocFormat = 'cmir' | 'docx';

/** Decide which on-disk format a file is, given its filename.
 *  Returns null for filenames with neither a `.cmir` nor `.docx`
 *  extension (the caller can fall back to format detection by
 *  content sniffing, or just default to docx). */
function formatFromFilename(name: string): DocFormat | null {
  const lower = name.toLowerCase();
  if (lower.endsWith('.cmir')) return 'cmir';
  if (lower.endsWith('.docx')) return 'docx';
  return null;
}
import { NavigationPanel, installNavResizeHandle } from './nav-panel.js';
import { EditorDragSurface } from './drag-editor-surface.js';
import { applyReaderViewToTarget, disposeReaderView, readerControllerFor } from './reader-view.js';
import { dragController, rewriteHeadingIds } from './drag-controller.js';
import { isBenchmarkActive } from './benchmark-state.js';
import {
  countReadAloudSplit,
  totalWords,
  formatReadTimeFor,
  formatNumber,
  type ReadAloudCounts,
} from './word-count.js';
import { liveContainerSegment, orderWordCountSegments, primaryReadSegment, remainingReadSegment } from './live-read-time.js';
import { openWordCount } from './word-count-ui.js';
import { isAutosaveOnForPath, setAutosaveForPath } from './autosave-prefs-store.js';
import { isUntouchedBlank, makeBlankDoc } from './blank-doc.js';
import { opensAsBlank, blankDocumentBytes } from './empty-open.js';
import { homeScreen } from './home-screen.js';
import { scheduleIdle, cancelIdle, type IdleHandle } from './idle-scheduler.js';
import { getSpeechDocResolver } from './speech-doc-registry.js';
import { sendToSpeech as runSendToSpeech } from './speech-doc-send.js';
import { selfRefSelectionPos } from './self-transclusion-commands.js';
import { transclusionDivergenceKey } from './transclusion-divergence-plugin.js';
import {
  promptForText,
  alertDialog,
  installModalKeys,
  armDialogFocus,
  captureFocusForDialog,
} from './text-prompt.js';
import { showToast } from './toast.js';
import { recordRecent, recordRecentSave } from './recents-store.js';
import { reportWindowWorkspace, type WorkspaceDoc } from './workspace-store.js';
import { slotPlanForSpeech } from './arrange-plan.js';
import { maybeDecryptForOpen, OpenCancelledError } from './open-encrypted.js';
import {
  checkSessionRejoinForOpenedDoc,
  buildEditorPlugins,
  enableMultiDocMode,
  setActiveView,
  getActiveView,
  applyReadModeToTarget,
  setReadModeStateResolver,
  refreshReaderViewBtn,
  setReaderViewStateResolver,
  applyZoomToTarget,
  setZoomStateResolver,
  refreshZoomStatus,
  clampZoom,
  setAutosaveStateResolver,
  setActiveNavPanelResolver,
  attachClickBelowToEnd,
  confirmCloseUnsaved,
  resolveCoEditedClose,
  runSaveFlow,
  runSaveAsFlow,
  registerDocPath,
  releaseDocPath,
  setMultiDocReloadFromDisk,
  reportAutosaveFailure,
  reportAutosaveSuccess,
  flashSaveSuccess,
  keepBothForActiveFile,
  commitSaveResultFor,
  refreshWindowTitle,
  commentsColumn,
  getCommentsColumnEl,
  notifyCommentsForActiveTransaction,
  sendViewToDropzone,
  offerDamagedSalvage,
} from './index.js';
import { sendViewToStarred } from './pairing/send-to-starred.js';
import { sendViewToRecipient } from './pairing/send-to-recipient.js';
import { isSyncOrigin } from './sync-origin.js';
import { editorNodeViews } from './image-resize-nodeview.js';
import { coordinatorBlocks, coordinatorKey, flashLockedLeases } from './ai/edit-coordinator.js';
import {
  tagCollabTransaction,
  collabCopresenceFor,
  onCollabCopresenceChange,
} from './collab/collab-hooks.js';
import { icon, setIcon } from './icons';
import { formatSpeechFilename } from './speech-filename.js';
import { pushOverlay, popOverlay, isTopOverlay } from './overlay-stack.js';

type SlotId = 'slot1' | 'slot2' | 'slot3';
const SLOT_IDS: SlotId[] = ['slot1', 'slot2', 'slot3'];

let nextDocUid = 1;
function newDocUid(): string {
  return `doc-${nextDocUid++}`;
}

/** Sync the cross-window open-path claim when a record's handle
 *  changes. Releases `prev`'s claim (if any) and registers
 *  `next`'s claim (if any) with the main process. No-op outside
 *  Electron (browser has no cross-window concept). Called from
 *  the record lifecycle: mount (null → handle), Save-As (old →
 *  new), close (handle → null). Best-effort fire-and-forget —
 *  main also cleans up automatically when a window closes, so a
 *  missed release won't permanently block re-opening. */
function syncDocPathClaim(prev: unknown, next: unknown): void {
  if (prev === next) return;
  if (!getElectronHost()) return;
  if (typeof prev === 'string' && prev) releaseDocPath(prev);
  if (typeof next === 'string' && next) void registerDocPath(next);
}

/** Point `record` at a different on-disk file (a Save As, or the
 *  conflicted copy a keep-both save wrote) — the per-record half of
 *  `setFocusedFile`, usable for a record that is not focused (autosave). */
function adoptFileForRecord(
  record: DocRecord,
  file: { filename: string; handle: unknown | null; format: DocFormat | null },
): void {
  record.host.filename = file.filename;
  syncDocPathClaim(record.host.handle, file.handle);
  record.host.handle = file.handle;
  setViewDocPath(record.view, typeof file.handle === 'string' ? file.handle : null);
  record.host.format = file.format;
  record.owner.refreshChipFilename();
  pushPaneDocInfo(record.host.uid, record.host.displayName);
  refreshWindowTitle();
}

/** Push a pane's current filename to main so the Select-Speech-Doc
 *  modal can label it. No-op on web. */
function pushPaneDocInfo(uid: string, filename: string | null): void {
  const electron = getElectronHost();
  if (!electron) return;
  void electron.docInfoUpdate(uid, filename);
}

/** The document a record shows, as the save and journal code needs it:
 *  the shared document when it has several views, else the record's own
 *  editor. */
function documentOf(record: DocRecord): { state: EditorState; dispatch: (tr: Transaction) => void } {
  const group = record.group;
  return group ? { state: group.links.state, dispatch: (tr) => group.links.dispatchHost(tr) } : record.view;
}

/** Whether `record` is the one that stands for its document when
 *  something must happen once per DOCUMENT (journal for a layout
 *  switch, the workspace to reopen, the quit prompt): the record itself
 *  for an ordinary document, the first view for one with several. */
function representsDocument(record: DocRecord): boolean {
  return !record.group || record.group.records[0] === record;
}

/** 1-based view number, or 0 for a document with a single view. */
function viewNumber(record: DocRecord): number {
  return record.group ? record.group.records.indexOf(record) + 1 : 0;
}

/** What a pane calls the record: the file's name, plus `:n` when the
 *  document is open in more than one view (Word's convention). */
function recordLabel(record: DocRecord): string {
  const n = viewNumber(record);
  return n > 0 ? `${record.host.displayName}:${n}` : record.host.displayName;
}

/** Repaint the name wherever any view of `record`'s document shows it. */
function refreshViewLabels(record: DocRecord): void {
  for (const r of record.group?.records ?? [record]) r.owner.refreshChipFilename();
  refreshWindowTitle();
}

/** Give `rec`'s document a second-view capability: move its content and
 *  undo history into a LinkedViews and turn `rec`'s editor into the
 *  first view of it. */
function startViewGroup(rec: DocRecord): ViewGroup {
  const uid = rec.host.uid;
  const group = { records: [rec], speechView: rec } as ViewGroup;
  group.links = linkedViewsFor(rec, rec.view.state);
  rec.view.updateState(
    group.links.viewState(buildEditorPlugins(uid, { history: false }), () => rec.port, rec.view.state),
  );
  rec.group = group;
  group.links.attach(rec.port);
  return group;
}

/** The shared document for `rec`'s views, taking over `live` (an
 *  editor state with the document, its history, threads and locks). */
function linkedViewsFor(rec: DocRecord, live: EditorState): LinkedViews {
  const uid = rec.host.uid;
  return new LinkedViews(live, {
    hostPlugins: () => buildEditorPlugins(uid),
    documentMetas: [commentsKey, coordinatorKey],
    onHostChange: (docChanged) => {
      // What a single editor's dispatch does on a content change, once
      // per document rather than once per view.
      if (!docChanged || isBenchmarkActive()) return;
      rec.host.noteEdit();
      scheduleAutosaveForRecord(rec.anchor.record);
      scheduleJournalForRecord(rec.anchor.record);
    },
  });
}

/** Make `rec` the view of its document that speech sends land in. */
function makeSpeechView(rec: DocRecord): void {
  if (rec.group) rec.group.speechView = rec;
  getSpeechDocResolver().registerView(rec.host.uid, rec.view, {
    onSliceLanded: () => rec.navPanel.applyMaxLevelToNewHeadings(),
  });
}

/** `rec` is being closed while other views of its document stay open:
 *  take it out of the group. Nothing about the DOCUMENT changes — no
 *  save prompt, no journal clear, no path release. When one view is
 *  left the document goes back to being an ordinary single editor. */
function leaveViewGroup(rec: DocRecord): void {
  const group = rec.group;
  if (!group) return;
  group.links.detach(rec.port);
  group.records.splice(group.records.indexOf(rec), 1);
  rec.group = null;
  const first = group.records[0]!;
  if (rec.anchor.record === rec) rec.anchor.record = first;
  // The speech-doc target passes to the lowest-numbered view left.
  if (group.speechView === rec) makeSpeechView(first);
  if (group.records.length === 1) {
    first.view.updateState(
      group.links.release(buildEditorPlugins(first.host.uid), first.view.state.selection),
    );
    first.group = null;
  }
  refreshViewLabels(first);
}

/** Re-arm the journal-write timer for `record` after a doc edit.
 *  No-op when the host doesn't support journaling. */
function scheduleJournalForRecord(record: DocRecord): void {
  if (!getHost().journalsSupported) return;
  record.host.journal.schedule();
}

/** Serialize + write `record`'s current doc as a journal entry under
 *  its uid. False when the write failed (see
 *  DocumentHost.writeJournalNow). */
function runJournalForRecord(record: DocRecord): Promise<boolean> {
  return record.host.writeJournalNow();
}

/** Delete the journal entry for `record`. Called on successful
 *  save and on explicit close. */
function clearJournalForRecord(record: DocRecord): Promise<void> {
  return record.host.clearJournal();
}

/** The file changed on disk under `record`'s autosave: keep both — a
 *  conflicted copy beside the original, this record now editing the
 *  copy, the pill saying so. Never a pause or a dialog. False when
 *  there is no desktop host to write the copy; a failed copy write
 *  throws, and the autosave reports THAT error. */
async function keepBothForRecord(
  record: DocRecord,
  original: string,
  bytes: Uint8Array,
): Promise<boolean> {
  const electron = getElectronHost();
  if (!electron) return false;
  const copy = await electron.saveConflictedCopy(original, bytes, conflictedCopyUserName());
  noteKeptCopy(copy.handle, original);
  adoptFileForRecord(record, { filename: copy.name, handle: copy.handle, format: 'cmir' });
  // No chip or toast: the pill's "Conflicted copy" state is the announcement.
  return true;
}

/** (Re-)arm the per-record autosave debounce. No-op when autosave
 *  is off for the record. Cheap to fire unconditionally; the
 *  inner check short-circuits before scheduling. */
function scheduleAutosaveForRecord(record: DocRecord): void {
  if (!record.autosaveEnabled) return;
  record.host.autosave.schedule();
}

/**
 * One loaded document inside a slot's stack. Owns a live EditorView
 * (so swapping back to this record in the stack restores selection
 * and undo history without a re-mount — they live in the retained
 * view), the per-doc nav surface, and the per-doc editor drag
 * surface. Scroll does NOT live in the retained view: the scroller
 * is the slot's shared `.pmd-pane-body`, which clamps to 0 the
 * moment the editor detaches — so the viewport is carried per-doc
 * via `savedScrollTop` across detach / mount instead. The outline is
 * the same story one column over (shared `.pmd-multi-nav-body`,
 * carried via `savedNavScrollTop`).
 */
/** A document shown in more than one pane (New Window). Its content
 *  and undo history live in `links` (doc-views.ts); each record in
 *  `records` is one view of it, in view-number order (`Name:1`,
 *  `Name:2`, …). Dissolved when one view is left. */
interface ViewGroup {
  links: LinkedViews;
  records: DocRecord[];
  /** The view the speech-doc resolver sends to. */
  speechView: DocRecord;
}

interface DocRecord {
  /** Identity (uid, filename, handle, format, docId) lives on `host`. */
  /** Set while this document has more than one view; null for an
   *  ordinary document (the usual case — it then runs exactly as a
   *  single editor). Views of one document share `host` and `anchor`. */
  group: ViewGroup | null;
  /** Which of the document's records its host works through (journal,
   *  autosave, save). The record itself unless that view was closed
   *  while others remained. */
  anchor: { record: DocRecord };
  /** How a view group reaches this record's editor. */
  port: ViewPort;
  view: EditorView;
  /** Root element holding `view.dom`. Mounted into / detached from
   *  the slot's body when this record becomes / stops being visible. */
  editorEl: HTMLElement;
  /** The pane scroller's `scrollTop` while this doc was last
   *  visible — captured on detach, reapplied on mount (the browser
   *  clamps it against the doc's height). 0 for fresh docs, so a
   *  doc opened on top of another starts at the top. */
  savedScrollTop: number;
  /** Same as `savedScrollTop`, for the slot's outline scroller
   *  (`.pmd-multi-nav-body`) — without it, switching docs in a slot
   *  dropped the outline back to the top (or to wherever the other
   *  doc's outline happened to clamp). */
  savedNavScrollTop: number;
  navPanel: NavigationPanel;
  /** The slot this record currently lives in — maintained by
   *  `Slot.push`. The record's dispatchTransaction refreshes THIS
   *  slot's chrome (word count); a slot captured at build time
   *  would go stale as soon as `sendDocToSlotN` moves the record. */
  owner: Slot;
  /** Root element holding `navPanel`'s output. Mounted into / detached
   *  from the slot's nav section when visibility changes. */
  navEl: HTMLElement;
  dragSurface: EditorDragSurface;
  /** Debounce handle for per-pane "heavy" work (nav re-render +
   *  word-count walk). Both are O(doc-size) operations that PM
   *  fires transactions for several times per keystroke (composite
   *  edits, selection sync, etc.). Single-doc debounces the same
   *  work via `scheduleHeavyUpdate`; we match its 200ms cadence so
   *  per-keystroke editing of a large doc stays responsive.
   *
   *  Also matters for the nav specifically: rebuilding the heading
   *  list replaces every `<li>` element, which would invalidate a
   *  dblclick in progress unless the rebuild waits for a typing
   *  pause. */
  heavyUpdateTimer: IdleHandle | null;
  /** This document's host (document-host.ts): the unsaved-changes flag
   *  (`host.dirty` — drives the per-pane close prompt), the
   *  crash-recovery journal and the autosave debounce, re-armed by
   *  every doc-changing transaction. */
  host: DocumentHost;
  /** Per-doc read-mode state. Multi-doc treats read mode as a
   *  property of an individual open doc — the ribbon toggle flips
   *  this for the focused pane only, leaving other panes untouched. */
  readMode: boolean;
  /** Reading view (paginated columns) — same per-doc story as
   *  `readMode`; session-only, never persisted. */
  readerView: boolean;
  /** Per-pane body-text zoom (50–300%). Same per-doc story as `readMode`: the
   *  zoom controls affect the FOCUSED pane only; other panes stay at theirs.
   *  Opens at `defaultZoomPct`, transient (resets on reload). */
  zoomPct: number;
  /** Per-doc autosave state. Same per-doc story as `readMode`: the
   *  ribbon toggle flips this for the focused pane only. When true
   *  AND the record is saved-as-.cmir, edits debounce into a
   *  per-record `saveExisting` call after `AUTOSAVE_DELAY_MS`. */
  autosaveEnabled: boolean;
}

/**
 * Doc-switcher overlay — the Alt+Tab-style list that appears while
 * the user holds Ctrl+Tab in multi-pane mode. Lists every doc in
 * the focused slot's stack top-to-bottom (no thumbnails, just
 * filenames). Each Tab press while the overlay is open advances
 * the highlighted candidate; Ctrl release commits the highlight as
 * the slot's visible doc; Escape cancels without committing.
 *
 * Snapshots the slot's stack at `open` time so the candidate index
 * doesn't get scrambled if the slot's stack mutates during the
 * cycle (rare but defensive — autosave / async file ops can land
 * in the middle of a Ctrl-hold).
 */
class DocSwitcherOverlay {
  private overlayEl: HTMLElement;
  private listEl: HTMLElement;
  /** Active slot at open() time. Stays bound for the cycle. */
  private slot: Slot | null = null;
  /** Snapshot of the slot's stack at open time, in display order. */
  private candidates: DocRecord[] = [];
  /** Index into `candidates` that's currently highlighted. */
  private index = 0;

  constructor() {
    this.overlayEl = document.createElement('div');
    this.overlayEl.className = 'pmd-doc-switcher';
    this.overlayEl.hidden = true;
    this.listEl = document.createElement('ol');
    this.listEl.className = 'pmd-doc-switcher-list';
    this.overlayEl.appendChild(this.listEl);
    document.body.appendChild(this.overlayEl);
  }

  isOpen(): boolean {
    return !this.overlayEl.hidden;
  }

  /** Open the overlay for the given slot, advancing the highlight
   *  by `direction` from the slot's current visible doc. Mirrors
   *  the OS Alt+Tab pattern where the first chord press already
   *  shows a candidate (typically the next doc, not the current
   *  one). The overlay positions itself centered over the slot's
   *  pane (not the whole viewport) so users can tell at a glance
   *  which slot they're cycling through. */
  open(slot: Slot, direction: 1 | -1): void {
    this.slot = slot;
    this.candidates = [...slot.stack];
    const start = slot.visibleIndex < 0 ? 0 : slot.visibleIndex;
    const len = this.candidates.length;
    this.index = (start + direction + len) % len;
    this.positionOverSlot(slot);
    this.render();
    this.overlayEl.hidden = false;
  }

  /** Place the overlay so its center matches the slot's pane
   *  center. Read live each open() so layout changes (window
   *  resize, expand-mode toggle, etc.) since the last cycle
   *  don't strand the overlay over the wrong region. */
  private positionOverSlot(slot: Slot): void {
    const rect = slot.paneEl.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    this.overlayEl.style.left = `${Math.round(cx)}px`;
    this.overlayEl.style.top = `${Math.round(cy)}px`;
  }

  /** Step the highlight by `delta` (+1 or -1) with wrap-around. */
  advance(delta: 1 | -1): void {
    if (!this.isOpen()) return;
    const len = this.candidates.length;
    if (len < 2) return;
    this.index = (this.index + delta + len) % len;
    this.render();
  }

  /** Make the highlighted candidate the slot's visible doc, then
   *  close the overlay. Re-focuses the slot's view so typing
   *  resumes in the doc. */
  commit(): void {
    if (!this.isOpen() || !this.slot) {
      this.reset();
      return;
    }
    const target = this.candidates[this.index];
    if (target) {
      this.slot.showRecord(target);
      this.slot.visible?.view.focus();
    }
    this.reset();
  }

  /** Close the overlay without committing. */
  cancel(): void {
    if (!this.isOpen()) return;
    this.reset();
  }

  private reset(): void {
    this.overlayEl.hidden = true;
    this.slot = null;
    this.candidates = [];
    this.index = 0;
  }

  private render(): void {
    this.listEl.innerHTML = '';
    for (let i = 0; i < this.candidates.length; i++) {
      const rec = this.candidates[i]!;
      const item = document.createElement('li');
      item.className = 'pmd-doc-switcher-item';
      if (i === this.index) item.classList.add('pmd-doc-switcher-item-active');
      const name = document.createElement('span');
      name.className = 'pmd-doc-switcher-item-name';
      name.textContent = recordLabel(rec) || '(untitled)';
      item.appendChild(name);
      if (rec.host.dirty) {
        const mark = document.createElement('span');
        mark.className = 'pmd-doc-switcher-item-dirty';
        mark.textContent = '●';
        mark.title = 'Unsaved changes';
        item.appendChild(mark);
      }
      this.listEl.appendChild(item);
    }
  }
}

class Slot {
  readonly id: SlotId;
  /** Top-level pane element (chip + editor + footer). Hidden when
   *  the stack is empty. */
  readonly paneEl: HTMLElement;
  /** Title chip text container. */
  private chipNameEl: HTMLElement;
  /** Title chip stack dropdown trigger (shown when stack has 2+). */
  private chipStackBtn: HTMLButtonElement;
  /** Title chip expand / restore toggle — fills this pane to the
   *  full editor + nav-rail surface while the others stay loaded
   *  but hidden, and back. */
  private chipGrabBtn: HTMLButtonElement;
  private chipExpandBtn: HTMLButtonElement;
  /** Chip hide button — hides this slot's pane (the docs stay open).
   *  Only shown when the "Show a Hide button on each slot" setting is on;
   *  the Hide Slot command works either way. */
  private chipHideBtn: HTMLButtonElement;
  /** Title chip × close button. */
  private chipCloseBtn: HTMLButtonElement;
  /** Editor body — DocRecord.editorEl mounts here. */
  private bodyEl: HTMLElement;
  /** Footer word count. */
  private wcEl: HTMLElement;
  /** Footer co-editing indicator — status text + presence dots for THIS slot's
   *  visible doc's session. Hidden when that doc has no live session. */
  private copresenceEl: HTMLElement;
  /** Nav section (in the multi-nav rail). Hidden when stack is empty. */
  readonly navSectionEl: HTMLElement;
  /** Nav body — DocRecord.navEl mounts here. */
  private navBodyEl: HTMLElement;
  /** Top-edge drag handle that resizes this section against the one
   *  above it. Hidden on the topmost visible section. */
  private navResizeHandle: HTMLElement;
  /** Last width we wrote into `--pmd-card-intrinsic-width`. Skips
   *  no-op writes on repeated sync calls (e.g. multiple events
   *  firing in one frame for the same final width). */
  private lastIntrinsicWidth = -1;
  /** Chip outline-toggle button — shows / hides THIS slot's nav
   *  section. The reopen path for a section closed via its × (and a
   *  one-click hide without reaching into the rail). */
  private chipNavBtn: HTMLButtonElement;
  /** True when the user has closed this slot's outline section (via the
   *  section × or the chip toggle). The section stays out of the rail —
   *  the doc itself stays open — until the user reopens it. Per-slot, so
   *  closing one document's outline leaves the others' untouched. */
  navHidden = false;
  /** True when the user has hidden this slot (Hide Slot). Its pane and
   *  outline leave the layout and the other slots share the width; the
   *  docs stay open. Cleared by Reveal All Slots, by focusing the slot
   *  (Mod-1/2/3), by a doc landing in it, and when it empties. */
  paneHidden = false;
  /** Vertical flex weight of this slot's nav section within the rail.
   *  All start at 1 (equal share); dragging a section's resize handle
   *  shifts weight between it and its neighbour. Reset to 1 whenever the
   *  set of open sections changes (so a closed doc doesn't strand a
   *  lopsided split). */
  navFlex = 1;

  /** Live stack. Index 0 = bottom (least recently active);
   *  `visibleIndex` is the doc currently shown. */
  stack: DocRecord[] = [];
  visibleIndex = -1;

  /** Owning shell for routing focus / re-render events. */
  shell: MultiPaneShell;

  constructor(id: SlotId, shell: MultiPaneShell) {
    this.id = id;
    this.shell = shell;
    this.paneEl = document.createElement('div');
    this.paneEl.className = 'pmd-pane';
    this.paneEl.dataset['slot'] = id;
    this.paneEl.hidden = true;
    // Click anywhere in the pane → focus it (route shared ribbon /
    // chrome through this slot's visible doc).
    this.paneEl.addEventListener('mousedown', () => this.shell.focusSlot(this));

    // Title chip.
    const chip = document.createElement('div');
    chip.className = 'pmd-pane-chip';
    this.chipStackBtn = document.createElement('button');
    this.chipStackBtn.type = 'button';
    this.chipStackBtn.className = 'pmd-pane-chip-stack';
    this.chipStackBtn.title = 'Switch document in this slot';
    setIcon(this.chipStackBtn, 'chevron-down');
    this.chipStackBtn.hidden = true;
    this.chipStackBtn.addEventListener('mousedown', (e) => e.preventDefault());
    this.chipStackBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.openStackDropdown();
    });
    chip.appendChild(this.chipStackBtn);
    this.chipNameEl = document.createElement('span');
    this.chipNameEl.className = 'pmd-pane-chip-name';
    chip.appendChild(this.chipNameEl);
    // Slot-number badge — small fixed glyph immediately left of
    // the expand button. Helps users identify which slot they're
    // looking at when only some slots are occupied (a single doc
    // in slot 2 with slots 1 and 3 empty looks the same as a
    // single doc in slot 1, otherwise).
    const slotBadge = document.createElement('span');
    slotBadge.className = 'pmd-pane-chip-slot-num';
    slotBadge.textContent = id.replace('slot', '');
    slotBadge.title = `Slot ${id.replace('slot', '')}`;
    chip.appendChild(slotBadge);
    // Grab handle — a 3×3 grid of dots between the slot number and the
    // expand button: moves this slot's visible document to another
    // slot. Click opens a small picker of the three slots; dragging
    // opens the same picker and also lets the document be dropped on
    // any other pane that is showing (see `beginGrab`).
    this.chipGrabBtn = document.createElement('button');
    this.chipGrabBtn.type = 'button';
    this.chipGrabBtn.className = 'pmd-pane-chip-grab';
    this.chipGrabBtn.title = 'Move this document to another slot (click, or drag onto a slot)';
    this.chipGrabBtn.setAttribute('aria-label', 'Move this document to another slot');
    this.chipGrabBtn.setAttribute('aria-haspopup', 'true');
    setIcon(this.chipGrabBtn, 'grip');
    // Like the strip's other buttons: pressing it must not take the
    // editor's focus or selection.
    this.chipGrabBtn.addEventListener('mousedown', (e) => e.preventDefault());
    this.chipGrabBtn.addEventListener('pointerdown', (e) => this.beginGrab(e));
    // Keyboard activation (Enter / Space) arrives as a click with no
    // pointer behind it; pointer clicks are handled by `beginGrab`.
    this.chipGrabBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.detail === 0) this.toggleSlotPicker();
    });
    chip.appendChild(this.chipGrabBtn);
    this.chipExpandBtn = document.createElement('button');
    this.chipExpandBtn.type = 'button';
    this.chipExpandBtn.className = 'pmd-pane-chip-expand';
    this.chipExpandBtn.title = 'Expand this pane to fill the workspace (Ctrl+Shift+F)';
    setIcon(this.chipExpandBtn, 'expand');
    this.chipExpandBtn.setAttribute('aria-pressed', 'false');
    this.chipExpandBtn.addEventListener('mousedown', (e) => e.preventDefault());
    this.chipExpandBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.shell.toggleExpanded(this);
    });
    chip.appendChild(this.chipExpandBtn);
    this.chipHideBtn = document.createElement('button');
    this.chipHideBtn.type = 'button';
    this.chipHideBtn.className = 'pmd-pane-chip-hide';
    this.chipHideBtn.title = 'Hide this slot (Reveal All Slots brings it back)';
    setIcon(this.chipHideBtn, 'minus');
    this.chipHideBtn.hidden = !settings.get('showHideSlotButton');
    this.chipHideBtn.addEventListener('mousedown', (e) => e.preventDefault());
    this.chipHideBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.shell.hideSlot(this);
    });
    chip.appendChild(this.chipHideBtn);
    // Outline-toggle — shows / hides this slot's nav section. Pressed
    // = outline visible. Doubles as the reopen affordance after the
    // user closes the section with its own × button.
    this.chipNavBtn = document.createElement('button');
    this.chipNavBtn.type = 'button';
    this.chipNavBtn.className = 'pmd-pane-chip-nav';
    setIcon(this.chipNavBtn, 'nav-toggle');
    this.chipNavBtn.addEventListener('mousedown', (e) => e.preventDefault());
    this.chipNavBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.shell.setSlotNavHidden(this, !this.navHidden);
    });
    chip.appendChild(this.chipNavBtn);
    this.chipCloseBtn = document.createElement('button');
    this.chipCloseBtn.type = 'button';
    this.chipCloseBtn.className = 'pmd-pane-chip-close';
    this.chipCloseBtn.title = 'Close this document';
    setIcon(this.chipCloseBtn, 'close');
    this.chipCloseBtn.addEventListener('mousedown', (e) => e.preventDefault());
    this.chipCloseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.closeVisible();
    });
    chip.appendChild(this.chipCloseBtn);
    this.paneEl.appendChild(chip);

    // Editor body container.
    this.bodyEl = document.createElement('div');
    this.bodyEl.className = 'pmd-pane-body';
    this.paneEl.appendChild(this.bodyEl);

    // Footer (word-count button + word count + open file button).
    const footer = document.createElement('div');
    footer.className = 'pmd-pane-footer';
    // Σ button — opens the Word Count Selection modal scoped to this
    // pane's visible doc (mirrors the shared status-bar button that's
    // hidden in multi-doc mode).
    const wcBtn = document.createElement('button');
    wcBtn.type = 'button';
    wcBtn.className = 'pmd-pane-wc-btn';
    wcBtn.title = 'Word Count Selection';
    wcBtn.setAttribute('aria-label', 'Word count selection summary');
    wcBtn.textContent = 'Σ';
    wcBtn.addEventListener('mousedown', (e) => e.preventDefault());
    wcBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const rec = this.visible;
      if (!rec) return;
      this.shell.focusSlot(this);
      openWordCount(rec.view);
    });
    footer.appendChild(wcBtn);
    this.wcEl = document.createElement('span');
    this.wcEl.className = 'pmd-pane-wc';
    this.wcEl.textContent = '—';
    footer.appendChild(this.wcEl);
    // Per-slot co-editing indicator (this doc's session status + who's here).
    // Empty/hidden until the slot's visible doc joins a session.
    this.copresenceEl = document.createElement('span');
    this.copresenceEl.className = 'pmd-pane-copresence';
    this.copresenceEl.hidden = true;
    footer.appendChild(this.copresenceEl);
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'pmd-pane-open';
    openBtn.title = 'Open a file into this slot';
    openBtn.textContent = '+ Open file';
    openBtn.addEventListener('mousedown', (e) => e.preventDefault());
    openBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.shell.openFileIntoSlot(this.id);
    });
    footer.appendChild(openBtn);
    this.paneEl.appendChild(footer);

    // Nav section (lives in the multi-nav rail at left of window).
    this.navSectionEl = document.createElement('section');
    this.navSectionEl.className = 'pmd-multi-nav-section';
    this.navSectionEl.dataset['slot'] = id;
    this.navSectionEl.hidden = true;
    // Clicking anywhere in the nav section focuses this slot —
    // same affordance as clicking the pane itself. Without this,
    // clicking a heading would scroll the doc into view but the
    // chrome (font-size chip, read-mode button, etc.) would
    // continue routing through whatever pane was previously
    // focused, which feels broken when the user is navigating
    // via the nav pane.
    this.navSectionEl.addEventListener('mousedown', () => this.shell.focusSlot(this));
    // Vertical resize handle along the section's TOP edge — drags
    // weight between this section and the visible one above it. The
    // topmost visible section's handle has nothing above it and is
    // hidden by `reconcileNavRail`.
    this.navResizeHandle = document.createElement('div');
    this.navResizeHandle.className = 'pmd-multi-nav-resize';
    this.navResizeHandle.setAttribute('role', 'separator');
    this.navResizeHandle.setAttribute('aria-orientation', 'horizontal');
    this.navResizeHandle.setAttribute('aria-label', 'Resize outline section');
    this.navResizeHandle.title = 'Drag to resize · double-click to reset';
    this.navResizeHandle.addEventListener('mousedown', (e) =>
      this.shell.beginNavSectionResize(this, e),
    );
    this.navResizeHandle.addEventListener('dblclick', () =>
      this.shell.resetNavSectionSizes(),
    );
    this.navSectionEl.appendChild(this.navResizeHandle);
    this.navBodyEl = document.createElement('div');
    this.navBodyEl.className = 'pmd-multi-nav-body';
    this.navSectionEl.appendChild(this.navBodyEl);
  }

  /** Sync the chip's expand button to the shell's current expand
   *  state. Driven by `MultiPaneShell.applyExpandedState`. */
  setHideButtonVisible(visible: boolean): void {
    this.chipHideBtn.hidden = !visible;
  }

  setExpandButtonPressed(pressed: boolean): void {
    this.chipExpandBtn.setAttribute('aria-pressed', pressed ? 'true' : 'false');
    this.chipExpandBtn.title = pressed
      ? 'Restore the multi-pane layout'
      : 'Expand this pane to fill the workspace';
  }

  /** Sync the chip's outline-toggle button + the section's flex weight
   *  to current per-slot state. Called by the shell's nav reconcile. */
  applyNavState(): void {
    const shown = !this.navHidden;
    this.chipNavBtn.setAttribute('aria-pressed', shown ? 'true' : 'false');
    this.chipNavBtn.title = shown
      ? "Hide this document's outline"
      : "Show this document's outline";
    this.navSectionEl.style.flexGrow = String(this.navFlex);
  }

  /** Toggle the resize handle. Hidden on the topmost visible section
   *  (no neighbour above to trade height with). */
  setResizeHandleEnabled(enabled: boolean): void {
    this.navResizeHandle.hidden = !enabled;
  }

  /** Live pixel height of the section in the rail (0 when hidden). */
  navSectionHeight(): number {
    return this.navSectionEl.getBoundingClientRect().height;
  }

  /** Read the visible ProseMirror element's content-area width and
   *  write it into `--pmd-card-intrinsic-width` on the pane root.
   *  Cards inside use this variable as the fallback for
   *  `contain-intrinsic-width` (paired with the `auto` keyword) so
   *  off-screen-never-rendered cards in a narrow multi-pane slot
   *  size close to the real card width rather than a fixed 600px.
   *
   *  Measuring the PM root (not `bodyEl`) is deliberate — bodyEl's
   *  `offsetWidth` includes scrollbar gutter AND doesn't subtract
   *  the editor's inner padding, so it overshoots a card's actual
   *  width by enough to be visible at the doc edge. PM root's
   *  `clientWidth` is scrollbar-independent and we subtract its
   *  computed padding to land exactly on the content box where
   *  cards lay out.
   *
   *  Called explicitly on (a) push, (b) shell window resize, (c)
   *  layout-mode change, (d) active-count change. Deliberately NOT
   *  driven by ResizeObserver — the variable write triggers a
   *  layout pass on every card, and ResizeObserver-driven updates
   *  produced a hard feedback loop where the pane body's measured
   *  width kept growing each iteration after the user clicked into
   *  the editor. Explicit triggers can't re-fire from our own
   *  mutations. */
  syncCardIntrinsicWidth(): void {
    if (this.paneEl.hidden) return;
    const rec = this.visible;
    if (!rec) return;
    const pmEl = rec.view.dom as HTMLElement;
    const cs = getComputedStyle(pmEl);
    const padL = parseFloat(cs.paddingLeft) || 0;
    const padR = parseFloat(cs.paddingRight) || 0;
    const width = Math.round(pmEl.clientWidth - padL - padR);
    if (width <= 0) return;
    if (width === this.lastIntrinsicWidth) return;
    this.lastIntrinsicWidth = width;
    this.paneEl.style.setProperty('--pmd-card-intrinsic-width', `${width}px`);
  }

  /** Public read access to the editor-body element — the shell
   *  uses this to attach a scroll-sync listener for the
   *  comments-column relayout. Stays a private field structurally;
   *  this getter is the only sanctioned read path. */
  get bodyElement(): HTMLElement {
    return this.bodyEl;
  }

  /** The currently-visible doc record (or null when stack is empty). */
  /** Whether `rec` is what the shared ribbon currently speaks for:
   *  the visible document of the focused pane. */
  isActive(rec: DocRecord): boolean {
    return this.visible === rec && this.shell.isFocusedSlot(this);
  }

  get visible(): DocRecord | null {
    if (this.visibleIndex < 0 || this.visibleIndex >= this.stack.length) return null;
    return this.stack[this.visibleIndex]!;
  }

  /** Adopt a freshly-built DocRecord into this slot's stack. New doc
   *  becomes the visible one; previously-visible (if any) drops into
   *  the stack but its EditorView stays live (memory-resident). */
  push(record: DocRecord): void {
    // Detach the OLD visible record first — `detachVisible` reads
    // `this.visible`, which derives from `visibleIndex`, so it must
    // run before we push the new record and shift the index.
    // Otherwise the old record's `editorEl` stays in `bodyEl` and
    // `mountVisible` appends the new one alongside it, rendering
    // both docs on top of each other.
    this.detachVisible();
    this.stack.push(record);
    record.owner = this; // keep the dispatch closure pointed at the live slot
    this.visibleIndex = this.stack.length - 1;
    this.mountVisible();
    // Visibility is owned by the shell: when expand mode is active,
    // a newly-populated non-expanded slot stays hidden until the
    // user restores the multi-pane layout. The shell's
    // notifySlotPopulated does the right thing either way.
    this.shell.notifySlotPopulated(this);
    this.shell.focusSlot(this);
  }

  /** Switch the visible doc to the given record. */
  showRecord(record: DocRecord): void {
    const idx = this.stack.indexOf(record);
    if (idx < 0) return;
    if (idx === this.visibleIndex) return;
    this.detachVisible();
    this.visibleIndex = idx;
    this.mountVisible();
    this.shell.focusSlot(this);
  }

  /** Cycle the visible doc within this slot's stack by `delta`
   *  (+1 = next, -1 = previous, wraps around at the ends). No-op
   *  when the stack has 0 or 1 docs. Used by Ctrl+Tab / Ctrl+Shift-
   *  Tab in the focused slot. Routes through `showRecord` so the
   *  shared chrome / focus dance fires the same way as a click on
   *  the stack-dropdown menu would. */
  cycleVisible(delta: 1 | -1): void {
    if (this.stack.length < 2) return;
    if (this.visibleIndex < 0) return;
    const len = this.stack.length;
    const next = (this.visibleIndex + delta + len) % len;
    this.showRecord(this.stack[next]!);
  }

  /** Detach the visible record from this slot WITHOUT destroying
   *  its view — used by send-to-slot to hand the record to another
   *  slot. Mirrors `closeVisible` minus the destroy / journal-drop
   *  steps (the doc keeps living; only its host slot changes).
   *  Returns the released record, or null if nothing was visible. */
  releaseVisible(): DocRecord | null {
    const idx = this.visibleIndex;
    if (idx < 0) return null;
    const record = this.stack[idx]!;
    this.detachVisible();
    this.stack.splice(idx, 1);
    if (this.stack.length === 0) {
      this.visibleIndex = -1;
      this.paneEl.hidden = true;
      // Reset the per-slot outline-closed flag so a doc opened into
      // this slot later starts with its outline shown.
      this.navHidden = false;
      this.paneHidden = false;
      this.shell.notifySlotEmptied(this);
      this.shell.reconcileNavRail();
      this.shell.refreshLayout();
      this.shell.handleSlotEmptied(this);
      return record;
    }
    this.visibleIndex = Math.min(idx, this.stack.length - 1);
    this.mountVisible();
    return record;
  }

  /** Close the currently-visible doc. Reveals the next stack member
   *  (or empties the slot). Prompts for save / discard / cancel if
   *  the doc has unsaved changes; clean docs close immediately. */
  async closeVisible(opts?: { modeSwitch?: boolean }): Promise<boolean> {
    try {
      return await this.closeVisibleInner(opts);
    } catch (err) {
      // Fail safe: a crash mid-close must read as "didn't close" (false)
      // with a visible reason — not a silently dead ✕ click. Same
      // never-reject contract as the hardened save flows.
      console.error('Pane close crashed:', err);
      void alertDialog(
        `Couldn't close this document: ${err instanceof Error ? err.message : err}`,
      );
      return false;
    }
  }

  private async closeVisibleInner(opts?: { modeSwitch?: boolean }): Promise<boolean> {
    const idx = this.visibleIndex;
    if (idx < 0) return false;
    const closing = this.stack[idx]!;
    // During a mode-switch reduce we suppress the session-aware close: the
    // toggle is a full reload that persists every session (resumable, and the
    // kept doc auto-resumes), so prompting per co-edited pane would be noise —
    // but a DIRTY non-focused doc still gets its normal save prompt below.
    // One of several views of its document: closing it closes a view,
    // not the document. No prompts; the document stays open elsewhere.
    const extraView = closing.group !== null && closing.group.records.length > 1;
    const coedited = !extraView && !opts?.modeSwitch && collabCopresenceFor(closing.host.uid) != null;
    // Focus this pane so the confirm dialogs + save commands (which route via
    // `activeFile()`) target THIS doc, not whichever pane happened to be focused
    // when the user clicked ×.
    if (coedited || (closing.host.dirty && !extraView)) this.shell.focusSlot(this);
    // Unsaved-file prompt (save / save-as / discard / cancel). Returns false to
    // abort the close.
    const runDirtyPrompt = async (): Promise<boolean> => {
      const choice = await confirmCloseUnsaved();
      if (choice === 'cancel') return false;
      if (choice === 'save') return runSaveFlow();
      if (choice === 'saveAs') return runSaveAsFlow();
      return true; // discard: fall through; existing journal-clear path runs.
    };
    if (coedited) {
      // Session-aware close: keep it resumable, or end/leave. Naming the doc.
      const co = await resolveCoEditedClose(closing.host.uid, closing.host.displayName);
      if (co === 'cancel') return false;
      // 'keep' → the session record holds the content; close without a file
      // prompt. 'run-normal' → the session was ended/left; still offer to save
      // the local file if it's dirty.
      if (co === 'run-normal' && closing.host.dirty && !(await runDirtyPrompt())) return false;
    } else if (!extraView && closing.host.dirty && !(await runDirtyPrompt())) {
      return false;
    }
    this.detachVisible();
    if (closing.heavyUpdateTimer !== null) {
      cancelIdle(closing.heavyUpdateTimer);
      closing.heavyUpdateTimer = null;
    }
    if (extraView) {
      leaveViewGroup(closing);
    } else {
      closing.host.journal.cancel();
      closing.host.autosave.cancel();
      // Explicit close → drop the journal. Recovery is for crashes,
      // not "I changed my mind." If the user wanted to keep this
      // doc, they should have saved.
      void clearJournalForRecord(closing);
      // Clear speech-doc designation if the closing doc was it —
      // matches Verbatim's `AutoClose` which clears
      // `Globals.ActiveSpeechDoc` when the speech doc is closed.
      const speechResolver = getSpeechDocResolver();
      if (speechResolver.isSpeechByUid(closing.host.uid)) {
        speechResolver.setSpeechByUid(null);
      }
      speechResolver.unregisterView(closing.host.uid);
      // Release the cross-window path claim before destroying the
      // view — re-opening this file in any window should succeed.
      syncDocPathClaim(closing.host.handle, null);
    }
    // Reading view's overlays sit on the slot body, not in the view: drop
    // them first or they cover the next doc shown in this slot.
    disposeReaderView(closing.view);
    closing.view.destroy();
    closing.dragSurface.detach();
    closing.navPanel.destroy();
    this.stack.splice(idx, 1);
    if (this.stack.length === 0) {
      this.visibleIndex = -1;
      this.paneEl.hidden = true;
      // Reset the per-slot outline-closed flag so a doc opened into
      // this slot later starts with its outline shown.
      this.navHidden = false;
      this.paneHidden = false;
      // If this empty slot was the expanded one, exit expand mode —
      // no doc to expand any more.
      this.shell.notifySlotEmptied(this);
      this.shell.reconcileNavRail();
      this.shell.refreshLayout();
      // If this slot was focused, hand focus to the next active slot.
      this.shell.handleSlotEmptied(this);
      return true;
    }
    // Show the next-newest doc (the one that was second-from-top).
    this.visibleIndex = Math.min(idx, this.stack.length - 1);
    this.mountVisible();
    this.shell.focusSlot(this);
    return true;
  }

  /** Close every doc in this slot except `keep` (if it lives here),
   *  prompting save / discard for dirty ones. Returns false as soon as
   *  the user cancels a prompt (leaving the remaining docs open), true
   *  when the slot is reduced to `keep` (or empty). Used by the web
   *  mode-switch to collapse three-pane down to the focused doc. */
  async closeAllExcept(keep: DocRecord | null, opts?: { modeSwitch?: boolean }): Promise<boolean> {
    // Snapshot: closeVisible mutates the stack + visibleIndex as it goes.
    for (const rec of this.stack.filter((r) => r !== keep)) {
      if (!this.stack.includes(rec)) continue; // already closed (defensive)
      this.showRecord(rec); // make it visible so its save prompt is in context
      if (!(await this.closeVisible(opts))) return false; // user cancelled
    }
    return true;
  }

  /** App-quit path: prompt to save each DIRTY doc in this slot's stack, WITHOUT
   *  closing anything (the window is about to close, and sessions persist on
   *  quit, so no session dialog). Returns false if the user cancels a prompt or
   *  a save fails — the quit aborts and the workspace is left intact. Discard
   *  drops that doc's recovery journal so it doesn't resurface next launch. */
  async promptSaveDirtyForQuit(): Promise<boolean> {
    for (const rec of [...this.stack]) {
      if (!rec.host.dirty) continue;
      // Asked once per document: its first view speaks for it.
      if (!representsDocument(rec)) continue;
      this.showRecord(rec); // surface it so the prompt has context
      this.shell.focusSlot(this); // save commands route via the focused doc
      const choice = await confirmCloseUnsaved();
      if (choice === 'cancel') return false;
      if (choice === 'save') {
        if (!(await runSaveFlow())) return false;
      } else if (choice === 'saveAs') {
        if (!(await runSaveAsFlow())) return false;
      } else if (choice === 'discard') {
        void clearJournalForRecord(rec);
      }
    }
    return true;
  }

  /** Detach the currently-mounted record's DOM (without destroying
   *  its view — the view stays live for fast swap-back). */
  private detachVisible(): void {
    const rec = this.visible;
    if (!rec) return;
    if (rec.editorEl.parentElement === this.bodyEl) {
      // Capture BEFORE removeChild — detaching collapses the
      // scroller's content and the browser clamps scrollTop to 0.
      rec.savedScrollTop = this.bodyEl.scrollTop;
      this.bodyEl.removeChild(rec.editorEl);
    }
    if (rec.navEl.parentElement === this.navBodyEl) {
      // Same capture-before-detach as the editor scroller above.
      this.captureNavScroll();
      this.navBodyEl.removeChild(rec.navEl);
    }
    // Closing the last doc in a slot needs to drop that filename
    // out of the all-slots OS window title. mountVisible refreshes
    // when a new doc replaces the old one, but detachVisible
    // covers the close-with-no-replacement case.
    refreshWindowTitle();
  }

  /** Mount the currently-visible record's editor + nav DOM into the
   *  slot's body / nav section. Updates the chip + word count. */
  private mountVisible(): void {
    const rec = this.visible;
    if (!rec) return;
    this.bodyEl.appendChild(rec.editorEl);
    // A reading-view doc that changed slots takes its overlays along.
    readerControllerFor(rec.view)?.reattach();
    // After the append, so the restored content height is what the
    // browser clamps against.
    this.bodyEl.scrollTop = rec.savedScrollTop;
    this.navBodyEl.appendChild(rec.navEl);
    this.restoreNavScroll();
    this.chipNameEl.textContent = recordLabel(rec);
    this.refreshChip();
    this.refreshWordCount();
    this.refreshCopresence();
    // Speech-chip class lives on the pane element and reflects
    // the currently-visible record vs the speech-doc registry;
    // swapping records via the stack switcher needs to refresh.
    this.shell.refreshSpeechChips();
    // The OS window title summarizes every open slot's filename in
    // multi-pane mode — refresh it on every mount so opening a new
    // doc in a non-focused slot still updates the title bar.
    refreshWindowTitle();
  }

  /** Record the visible doc's outline scroll offset. A hidden section
   *  reads 0 whatever its real offset was, so it keeps the last value
   *  captured while it showed. */
  captureNavScroll(): void {
    const rec = this.visible;
    if (!rec || this.navSectionEl.hidden) return;
    rec.savedNavScrollTop = this.navBodyEl.scrollTop;
  }

  /** Put the visible doc's outline back where `captureNavScroll` left
   *  it. A no-op while the section is hidden — `reconcileNavRail`
   *  calls this again once it shows. */
  restoreNavScroll(): void {
    const rec = this.visible;
    if (!rec) return;
    this.navBodyEl.scrollTop = rec.savedNavScrollTop;
  }

  /** Update the chip's stack-dropdown trigger visibility based on
   *  current stack depth. */
  refreshChip(): void {
    const multi = this.stack.length > 1;
    this.chipStackBtn.hidden = !multi;
    if (multi) {
      this.chipStackBtn.replaceChildren(icon('chevron-down'), document.createTextNode(` ${this.stack.length}`));
    } else {
      setIcon(this.chipStackBtn, 'chevron-down');
    }
  }

  /** Re-render the chip's filename label from the visible record.
   *  Called after Save-As updates `record.filename` so the chip
   *  reflects the user's chosen name. */
  refreshChipFilename(): void {
    const rec = this.visible;
    if (!rec) return;
    this.chipNameEl.textContent = recordLabel(rec);
  }

  /** Paint this slot footer's co-editing indicator from its VISIBLE record's
   *  session — status text + one presence dot per person — or hide it when that
   *  doc has no live session. Focus-independent: a slot always shows its own
   *  doc's state, so swapping the stack's visible tab to a non-session doc hides
   *  it while another doc's session (in the same slot's stack) keeps syncing. */
  refreshCopresence(): void {
    const uid = this.visible?.host.uid ?? null;
    const cp = uid ? collabCopresenceFor(uid) : null;
    if (!cp) {
      this.copresenceEl.hidden = true;
      this.copresenceEl.replaceChildren();
      return;
    }
    this.copresenceEl.hidden = false;
    let text = cp.connected
      ? cp.queued > 0
        ? `Sending ${cp.queued}…`
        : 'Synced'
      : cp.queued > 0
        ? `Offline · ${cp.queued}`
        : 'Offline';
    if (cp.role === 'spectator') text = `Watching · ${text.toLowerCase()}`;
    if (cp.watchers > 0) text += ` · ${cp.watchers} watching`;
    const labelEl = document.createElement('span');
    labelEl.className = 'pmd-pane-copresence-label';
    labelEl.textContent = text;
    // Reuse the status-bar chip's dot classes so per-slot and single-pane
    // presence read identically.
    const dots = document.createElement('span');
    dots.className = 'pmd-collab-chip-dots';
    for (const p of cp.peers) {
      const dot = document.createElement('span');
      dot.className = 'pmd-collab-presence-dot' + (p.self ? ' pmd-collab-presence-dot-self' : '');
      dot.style.background = p.color;
      dot.title = p.self ? `${p.name} (you)` : p.name;
      dots.appendChild(dot);
    }
    this.copresenceEl.replaceChildren(labelEl, dots);
  }

  /** Whole-doc word count keyed on doc identity, so the cursor-move
   *  refreshes `liveContainerReadTime` triggers don't re-walk the doc
   *  (single-pane's `lastWholeDocWords` equivalent — one slot per pane
   *  suffices; the doc reference distinguishes stacked docs too). */
  private wcDocCache: { doc: PMNode; counts: ReadAloudCounts } | null = null;

  /** Recompute and display the visible doc's word count + read times
   *  for the first two configured readers. */
  refreshWordCount(): void {
    const rec = this.visible;
    if (!rec) {
      this.wcEl.textContent = '—';
      return;
    }
    const sel = rec.view.state.selection;
    // Selection-aware readout is opt-in (`liveSelectionWordCount`),
    // matching single-pane: when off, always show the whole-doc count
    // regardless of any selection (the Σ button covers selection counts
    // on demand).
    const hasSel = settings.get('liveSelectionWordCount') && !sel.empty;
    let primary: string | null = null;
    if (hasSel) {
      primary = primaryReadSegment(countReadAloudSplit(rec.view.state.doc, sel.from, sel.to), {
        selection: true,
        selectionLabel: 'Sel',
      });
    } else if (settings.get('liveDocWordCount')) {
      let counts: ReadAloudCounts;
      if (this.wcDocCache && this.wcDocCache.doc === rec.view.state.doc) {
        counts = this.wcDocCache.counts;
      } else {
        counts = countReadAloudSplit(rec.view.state.doc);
        this.wcDocCache = { doc: rec.view.state.doc, counts };
      }
      primary = primaryReadSegment(counts, { selection: false, selectionLabel: 'Sel' });
    }
    // Whole-doc readout off and nothing selected: no doc walk, the
    // footer belongs to the other segments (mirroring single-pane).
    // Pipe-joined in the user's order (this pane's read mode picks
    // which), each independently optional, mirroring single-pane.
    const order = settings.get(rec.readMode ? 'wordCountOrderReadMode' : 'wordCountOrder');
    const segments = orderWordCountSegments(order, {
      doc: primary,
      container: liveContainerSegment(rec.view.state),
      remaining: remainingReadSegment(rec.view.state),
    });
    this.wcEl.textContent = segments.join(' | ');
  }

  /** Open a small dropdown over the chip listing every doc in this
   *  slot's stack. Each entry switches the visible doc; each carries
   *  a × icon that closes that entry. */
  private openStackDropdown(): void {
    closeOpenStackDropdown();
    const dropdown = document.createElement('div');
    dropdown.className = 'pmd-pane-chip-dropdown';
    for (const rec of this.stack) {
      const row = document.createElement('div');
      row.className = 'pmd-pane-chip-dropdown-row';
      if (rec === this.visible) row.classList.add('pmd-active');
      const name = document.createElement('span');
      name.className = 'pmd-pane-chip-dropdown-name';
      name.textContent = recordLabel(rec);
      name.addEventListener('click', () => {
        closeOpenStackDropdown();
        this.showRecord(rec);
      });
      row.appendChild(name);
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'pmd-pane-chip-dropdown-close';
      setIcon(close, 'close');
      close.title = 'Close this document';
      close.addEventListener('mousedown', (e) => e.preventDefault());
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        closeOpenStackDropdown();
        void this.closeRecord(rec);
      });
      row.appendChild(close);
      dropdown.appendChild(row);
    }
    document.body.appendChild(dropdown);
    const rect = this.chipStackBtn.getBoundingClientRect();
    dropdown.style.position = 'absolute';
    dropdown.style.top = `${rect.bottom + window.scrollY + 2}px`;
    dropdown.style.left = `${rect.left + window.scrollX}px`;
    openStackDropdownEl = dropdown;
    const onDoc = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (t && dropdown.contains(t)) return;
      closeOpenStackDropdown();
      document.removeEventListener('pointerdown', onDoc);
    };
    setTimeout(() => document.addEventListener('pointerdown', onDoc), 0);
  }

  // ── Grab handle: move this slot's visible document ────────────────

  /** Open the slot picker under the handle, or close it if it is this
   *  slot's picker that is open. */
  private toggleSlotPicker(): void {
    if (openSlotPicker?.source === this) closeSlotPicker();
    else this.openSlotPicker();
  }

  /** The picker: the three slots side by side. Clicking one moves this
   *  slot's visible document there. The slot the document is already in
   *  is shown but is not a destination. */
  private openSlotPicker(): SlotPicker | null {
    closeSlotPicker();
    closeOpenStackDropdown();
    if (!this.visible) return null;
    const el = document.createElement('div');
    el.className = 'pmd-slot-picker';
    el.setAttribute('role', 'menu');
    el.setAttribute('aria-label', 'Move this document to a slot');
    const cells = new Map<SlotId, HTMLButtonElement>();
    for (const id of SLOT_IDS) {
      const target = this.shell.slotById(id);
      const n = id.replace('slot', '');
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'pmd-slot-picker-cell';
      cell.dataset['slot'] = id;
      cell.setAttribute('role', 'menuitem');
      const num = document.createElement('span');
      num.className = 'pmd-slot-picker-num';
      num.textContent = n;
      cell.appendChild(num);
      const count = target.stack.length;
      if (target === this) {
        cell.classList.add('pmd-slot-picker-here');
        cell.disabled = true;
        cell.title = `Slot ${n} — this document is here`;
      } else {
        if (count === 0) cell.classList.add('pmd-slot-picker-empty');
        cell.title =
          count === 0 ? `Move to slot ${n} (empty)` : `Move to slot ${n} (${count} document${count === 1 ? '' : 's'} there)`;
        cell.addEventListener('mousedown', (e) => e.preventDefault());
        cell.addEventListener('click', (e) => {
          e.stopPropagation();
          closeSlotPicker();
          this.shell.moveVisibleToSlot(this, target);
        });
      }
      cells.set(id, cell);
      el.appendChild(cell);
    }
    // Out of the page's flow BEFORE measuring: as an ordinary block the
    // picker is as wide as the window, which pushed it to the far left.
    el.style.position = 'absolute';
    el.style.top = '0';
    el.style.left = '0';
    document.body.appendChild(el);
    // Right under the handle, centred on it, kept inside the window.
    const rect = this.chipGrabBtn.getBoundingClientRect();
    const width = el.getBoundingClientRect().width;
    const left = Math.max(4, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 4));
    el.style.top = `${rect.bottom + window.scrollY + 2}px`;
    el.style.left = `${left + window.scrollX}px`;
    this.chipGrabBtn.setAttribute('aria-expanded', 'true');
    const onDocDown = (e: PointerEvent): void => {
      const t = e.target as Node | null;
      if (t && (el.contains(t) || this.chipGrabBtn.contains(t))) return;
      closeSlotPicker();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      closeSlotPicker();
    };
    document.addEventListener('pointerdown', onDocDown, true);
    document.addEventListener('keydown', onKey, true);
    const picker: SlotPicker = {
      source: this,
      el,
      cells,
      dispose: () => {
        document.removeEventListener('pointerdown', onDocDown, true);
        document.removeEventListener('keydown', onKey, true);
        this.chipGrabBtn.removeAttribute('aria-expanded');
        el.remove();
      },
    };
    openSlotPicker = picker;
    return picker;
  }

  /** Pointer pressed on the handle. Released without moving: a click,
   *  which toggles the picker. Moved first: a drag — the picker opens
   *  and the document can be dropped on one of its cells or on any
   *  other pane that is showing. Whatever the pointer is over lights
   *  up, so it is plain where the document will land. */
  private beginGrab(down: PointerEvent): void {
    if (down.button !== 0 || !this.visible) return;
    down.preventDefault();
    const startX = down.clientX;
    const startY = down.clientY;
    const wasOpen = openSlotPicker?.source === this;
    let dragging = false;
    let target: Slot | null = null;
    let ghost: HTMLElement | null = null;

    const setTarget = (next: Slot | null): void => {
      if (next === target) return;
      if (target) {
        target.paneEl.classList.remove('pmd-pane-drop-target');
        target.navSectionEl.classList.remove('pmd-pane-drop-target');
        openSlotPicker?.cells.get(target.id)?.classList.remove('pmd-slot-picker-over');
      }
      target = next;
      if (target) {
        // The slot's pane, its outline section and its picker cell all
        // light up together, whichever of them the pointer is over.
        target.paneEl.classList.add('pmd-pane-drop-target');
        target.navSectionEl.classList.add('pmd-pane-drop-target');
        openSlotPicker?.cells.get(target.id)?.classList.add('pmd-slot-picker-over');
      }
    };
    /** The slot the pointer is over: a picker cell, a showing pane, or
     *  a slot's section of the outline. */
    const slotUnder = (e: PointerEvent): Slot | null => {
      const at = e.target instanceof Element ? e.target : null;
      if (!at) return null;
      const cell = at.closest<HTMLElement>('.pmd-slot-picker-cell');
      const pane = cell ? null : at.closest<HTMLElement>('.pmd-pane, .pmd-multi-nav-section');
      const id = (cell?.dataset['slot'] ?? pane?.dataset['slot']) as SlotId | undefined;
      if (!id) return null;
      const slot = this.shell.slotById(id);
      return slot === this ? null : slot;
    };
    const end = (): void => {
      document.removeEventListener('pointermove', onMove, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('pointercancel', onCancel, true);
      document.removeEventListener('keydown', onKey, true);
      setTarget(null);
      ghost?.remove();
      document.documentElement.classList.remove('pmd-pane-grabbing');
    };
    const onMove = (e: PointerEvent): void => {
      if (!dragging) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < GRAB_DRAG_THRESHOLD_PX) return;
        dragging = true;
        if (!wasOpen) this.openSlotPicker();
        document.documentElement.classList.add('pmd-pane-grabbing');
        ghost = document.createElement('div');
        ghost.className = 'pmd-pane-grab-ghost';
        ghost.textContent = this.visible ? recordLabel(this.visible) : '';
        document.body.appendChild(ghost);
      }
      if (ghost) {
        ghost.style.left = `${e.clientX + 12}px`;
        ghost.style.top = `${e.clientY + 14}px`;
      }
      setTarget(slotUnder(e));
    };
    const onUp = (e: PointerEvent): void => {
      const dropOn = dragging ? (slotUnder(e) ?? target) : null;
      end();
      if (!dragging) {
        // A click: toggle the picker.
        if (wasOpen) closeSlotPicker();
        else this.openSlotPicker();
        return;
      }
      closeSlotPicker();
      if (dropOn) this.shell.moveVisibleToSlot(this, dropOn);
    };
    const onCancel = (): void => {
      end();
      if (dragging) closeSlotPicker();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || !dragging) return;
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    };
    document.addEventListener('pointermove', onMove, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onCancel, true);
    document.addEventListener('keydown', onKey, true);
  }

  /** Close a specific record (not necessarily the visible one).
   *  Prompts if the record has unsaved changes. */
  async closeRecord(rec: DocRecord): Promise<void> {
    const idx = this.stack.indexOf(rec);
    if (idx < 0) return;
    if (idx === this.visibleIndex) {
      await this.closeVisible();
      return;
    }
    // One of several views of its document: close the view only.
    const extraView = rec.group !== null && rec.group.records.length > 1;
    if (!extraView && rec.host.dirty) {
      // Surface the doc so the user can see what they're being
      // asked about, AND so save commands route to it.
      this.showRecord(rec);
      this.shell.focusSlot(this);
      await this.closeVisible();
      return;
    }
    // A CLEAN co-edited doc still needs the session-aware close (keep /
    // end / leave) — the raw teardown below would destroy the view out from
    // under a live session with no dialog and nothing persisted. Same
    // surface-first treatment as dirty (audit find, 2026-07-10).
    if (!extraView && collabCopresenceFor(rec.host.uid) != null) {
      this.showRecord(rec);
      this.shell.focusSlot(this);
      await this.closeVisible();
      return;
    }
    if (rec.heavyUpdateTimer !== null) {
      cancelIdle(rec.heavyUpdateTimer);
      rec.heavyUpdateTimer = null;
    }
    if (extraView) {
      leaveViewGroup(rec);
    } else {
      rec.host.journal.cancel();
      rec.host.autosave.cancel();
      // And delete the journal it already has. Cancelling the timer covers
      // only a write still pending; the usual order is edit, journal written,
      // save, close — and that journal stayed on disk, so the closed document
      // came back as a crash-recovery draft at the next launch. After any
      // write still in flight, so it cannot land behind the delete.
      void rec.host.journal.settled().then(() => clearJournalForRecord(rec));
      // Clear speech-doc designation if the closing record was it.
      const speechResolver = getSpeechDocResolver();
      if (speechResolver.isSpeechByUid(rec.host.uid)) {
        speechResolver.setSpeechByUid(null);
      }
      speechResolver.unregisterView(rec.host.uid);
      syncDocPathClaim(rec.host.handle, null);
    }
    disposeReaderView(rec.view);
    rec.view.destroy();
    rec.dragSurface.detach();
    rec.navPanel.destroy();
    this.stack.splice(idx, 1);
    if (idx < this.visibleIndex) this.visibleIndex--;
    this.refreshChip();
  }
}

/** Whether opening a file into this record's slot should close the
 *  record: never saved, no unsaved changes, still the blank doc New
 *  made with no undo history, and not the speech doc or a co-edited
 *  doc (both carry meaning beyond their content). */
function isReplaceableUntitled(rec: DocRecord): boolean {
  if (rec.host.handle != null || rec.host.format != null || rec.host.dirty) return false;
  if (getSpeechDocResolver().isSpeechByUid(rec.host.uid)) return false;
  if (collabCopresenceFor(rec.host.uid) != null) return false;
  return isUntouchedBlank(rec.view.state);
}

/** Run a record's debounced heavy-update work NOW (nav rebuild +
 *  word-count refresh), cancelling the pending timer. Callers that
 *  need an immediate nav update must flush, not just cancel — the
 *  timer also owes the word-count refresh, and cancelling alone
 *  leaves the pane's count stale. */
function flushHeavyUpdateNow(record: DocRecord): void {
  if (record.heavyUpdateTimer !== null) {
    cancelIdle(record.heavyUpdateTimer);
    record.heavyUpdateTimer = null;
  }
  record.navPanel.update(record.view.state.doc);
  record.navPanel.setCaretHeading(
    record.view.state.selection.from,
    selfRefSelectionPos(record.view.state),
    { preserveMultiSelect: true }, // positional resync, not a caret move
  );
  record.owner.refreshWordCount();
}

/** How far the pointer travels from the grab handle before a press
 *  becomes a drag (below it, releasing is a click). */
const GRAB_DRAG_THRESHOLD_PX = 5;

/** The slot picker under a grab handle, when one is open. */
interface SlotPicker {
  source: Slot;
  el: HTMLElement;
  cells: Map<SlotId, HTMLButtonElement>;
  dispose(): void;
}
let openSlotPicker: SlotPicker | null = null;
function closeSlotPicker(): void {
  const picker = openSlotPicker;
  if (!picker) return;
  openSlotPicker = null;
  picker.dispose();
}

let openStackDropdownEl: HTMLElement | null = null;
function closeOpenStackDropdown(): void {
  if (!openStackDropdownEl) return;
  openStackDropdownEl.remove();
  openStackDropdownEl = null;
}

/** Last-applied value of the global `markUnreadAfterMarker` toggle, so the
 *  shell only rebuilds pane decorations when it actually flips. */
let shellLastMarkUnread = settings.get('markUnreadAfterMarker');
let shellLastKeepEntireCite = settings.get('readModeKeepEntireCite');
let shellLastBoldCites = settings.get('readModeBoldCites');
let shellLastShowUndertags = settings.get('readModeShowUndertags');
let shellLastShowBackground = settings.get('readModeShowBackground');
let shellLastNumberingSig = numberingDisplaySig();

class MultiPaneShell {
  private slots: Record<SlotId, Slot>;
  private shellEl: HTMLElement;
  private navRailEl: HTMLElement;
  private rowEl: HTMLElement;
  private focusedSlot: Slot | null = null;
  isFocusedSlot(slot: Slot): boolean {
    return this.focusedSlot === slot;
  }
  /** Active scroll listener for the comments-column relayout —
   *  bound to the focused pane's `.pmd-pane-body`. Single
   *  outstanding listener; focus changes tear down the old one
   *  before installing the new. Null when no pane is focused. */
  private focusedScrollSync: {
    body: HTMLElement;
    handler: () => void;
    rafId: number | null;
  } | null = null;
  private layoutMode: 'compact' | 'wide';
  /** Arrange Windows split in force (speech slot's share of the width),
   *  applied as inline flex on the two panes; cleared by refreshLayout
   *  the moment the layout stops being "two active panes". */
  private arrangedSplit: { speechSlot: SlotId; docsSlot: SlotId; speechPct: number } | null = null;
  /** Set while arrangeForSpeech shuffles records between slots, so the
   *  momentary "every slot empty" state never shows the home screen. */
  private arranging = false;
  /** When non-null, the named slot is "expanded" — visible on its
   *  own with every other pane + nav-section hidden, regardless of
   *  whether those slots have docs loaded. Click the chip's expand
   *  button again to restore the normal multi-pane layout. */
  private expandedSlot: Slot | null = null;
  private unsubscribeSettings: (() => void) | null = null;
  /** Doc-switcher overlay — the Alt+Tab-style list that opens
   *  when the user presses Ctrl+Tab while the focused slot has
   *  2+ docs. Created in the constructor. */
  private docSwitcher!: DocSwitcherOverlay;

  constructor() {
    this.layoutMode = settings.get('multiDocLayoutMode');
    // Build the shell DOM and mount it into #app, alongside the
    // (now-hidden) single-doc surfaces.
    const app = document.getElementById('app')!;
    this.shellEl = document.createElement('div');
    this.shellEl.id = 'multi-pane-shell';
    this.shellEl.className = 'pmd-multi-shell';
    this.shellEl.dataset['layout'] = this.layoutMode;
    app.appendChild(this.shellEl);

    // Nav rail sits at the window's left edge, OUTSIDE the existing
    // #nav-panel (which is hidden in multi-doc mode). Use absolute
    // positioning via CSS to align it with the window edge.
    this.navRailEl = document.createElement('aside');
    this.navRailEl.className = 'pmd-multi-nav';
    document.body.appendChild(this.navRailEl);
    // The per-section NavigationPanels each build their own resize handle,
    // but those are hidden in multi-doc (the sections share the rail evenly
    // and have no independent width). Give the rail one handle that resizes
    // the whole rail via the shared `--nav-width` — same variable the
    // single-doc panel uses, so the setting carries across layouts.
    installNavResizeHandle(this.navRailEl);

    // Pane row (the three editor panes).
    this.rowEl = document.createElement('div');
    this.rowEl.className = 'pmd-multi-row';
    this.rowEl.dataset['layout'] = this.layoutMode;
    this.shellEl.appendChild(this.rowEl);

    // Adopt the shared `#comments-column` as a sibling of the
    // multi-row so the multi-shell becomes
    // `[panes-row | comments-column]`. Visually the column reads
    // like a narrow fourth slot that shrinks the three doc panes
    // equally. Its visibility follows the same `commentsVisible`
    // setting as single-pane (it's hidden via the `hidden` attr
    // when the user toggles it off). Cards re-layout against the
    // focused pane's scroll via `attachFocusedScrollSync`, since
    // the column doesn't share a scroll container with any pane.
    const commentsEl = getCommentsColumnEl();
    if (commentsEl) {
      this.shellEl.appendChild(commentsEl);
      commentsEl.hidden = !settings.get('commentsVisible');
    }

    this.slots = {
      slot1: new Slot('slot1', this),
      slot2: new Slot('slot2', this),
      slot3: new Slot('slot3', this),
    };
    for (const id of SLOT_IDS) {
      this.rowEl.appendChild(this.slots[id].paneEl);
      this.navRailEl.appendChild(this.slots[id].navSectionEl);
    }
    // Repaint every slot footer's co-editing indicator whenever a session's
    // status/presence changes or one starts/ends. The shell is a lifetime
    // singleton (mountMultiPaneShell early-returns if built), so this
    // subscription never needs tearing down.
    onCollabCopresenceChange(() => {
      for (const id of SLOT_IDS) this.slots[id].refreshCopresence();
    });
    // Carry a persisted "nav hidden" preference into three-pane: start every
    // section closed so the rail — and the global toggle — reflect it. The
    // global toggle / per-slot toggles reopen them (reconcileNavRail syncs
    // `navPaneVisible` back to the aggregate).
    if (!settings.get('navPaneVisible')) {
      for (const id of SLOT_IDS) this.slots[id].navHidden = true;
    }

    this.unsubscribeSettings = settings.subscribe((s) => {
      if (s.multiDocLayoutMode !== this.layoutMode) {
        this.layoutMode = s.multiDocLayoutMode;
        this.shellEl.dataset['layout'] = this.layoutMode;
        this.rowEl.dataset['layout'] = this.layoutMode;
        // Layout mode swap → pane widths change → re-sync card
        // intrinsic widths so skipped cards aren't sized for the
        // OLD layout's pane width.
        this.scheduleSyncAllCardIntrinsicWidths();
      }
      // Pane word counts depend on reader settings.
      for (const id of SLOT_IDS) this.slots[id].refreshWordCount();
      for (const id of SLOT_IDS) this.slots[id].setHideButtonVisible(s.showHideSlotButton);
      // Last workspace turned on mid-session: publish the open set now.
      if (s.lastWorkspaceEnabled) this.reportWorkspace();
      // Editor spellcheck is served by the viewport-spellcheck plugin
      // (in buildEditorPlugins), which subscribes to `editorSpellcheck`
      // itself — nothing to push to the views here.
      // Read-mode is per-pane in multi-doc — flipped via the
      // ribbon command's `toggleReadMode` hook below — so we
      // deliberately ignore changes to the global
      // `settings.readMode` here. Otherwise toggling read mode in
      // one pane would force every other open doc into the same
      // state.
      // The `pmd-rm-no-emphasis-borders` and `pmd-rm-para-integrity`
      // flags ARE settings-driven (display preferences, not per-doc),
      // so when they change we re-stamp the classes on every
      // currently-read-mode'd pane to match.
      const hideEmphasisBorders = s.hideEmphasisBordersInReadMode;
      const readParagraphIntegrity = s.readModeParagraphIntegrity;
      const showUndertags = s.readModeShowUndertags;
      for (const id of SLOT_IDS) {
        for (const rec of this.slots[id].stack) {
          if (rec.readMode) {
            rec.editorEl.classList.toggle(
              'pmd-rm-no-emphasis-borders',
              hideEmphasisBorders,
            );
            rec.editorEl.classList.toggle(
              'pmd-rm-para-integrity',
              readParagraphIntegrity,
            );
            rec.editorEl.classList.toggle('pmd-rm-show-undertags', showUndertags);
          }
        }
      }
      // The mark-unread toggle is settings-driven (a global display pref);
      // when it flips, nudge every pane's plugin to rebuild. Diff-gated
      // because the rebuild is O(doc): don't fire on unrelated settings changes.
      if (s.markUnreadAfterMarker !== shellLastMarkUnread) {
        shellLastMarkUnread = s.markUnreadAfterMarker;
        for (const id of SLOT_IDS) {
          for (const rec of this.slots[id].stack) {
            rec.view.dispatch(rec.view.state.tr.setMeta(MARK_UNREAD_TOGGLE, true));
          }
        }
      }
      // "Keep entire cite" changes WHICH text read mode keeps, not just
      // how it's laid out, so every pane currently in read mode rebuilds
      // its decoration set (re-sending the on-toggle is the rebuild; the
      // single-doc path does the same through applyReadMode). Diff-gated
      // like the mark-unread nudge: the rebuild is O(doc).
      if (
        s.readModeKeepEntireCite !== shellLastKeepEntireCite ||
        s.readModeBoldCites !== shellLastBoldCites ||
        s.readModeShowUndertags !== shellLastShowUndertags ||
        s.readModeShowBackground !== shellLastShowBackground
      ) {
        shellLastKeepEntireCite = s.readModeKeepEntireCite;
        shellLastBoldCites = s.readModeBoldCites;
        shellLastShowUndertags = s.readModeShowUndertags;
        shellLastShowBackground = s.readModeShowBackground;
        for (const id of SLOT_IDS) {
          for (const rec of this.slots[id].stack) {
            if (rec.readMode) rec.view.dispatch(rec.view.state.tr.setMeta(PMD_READ_MODE_TOGGLE, true));
          }
        }
      }
      // Numbering display changed (on/off, format, indent, color mode):
      // rebuild every pane's decorations — including hidden stacked docs,
      // whose views are live. Without this, only the focused view (nudged
      // by the single-doc subscriber) would repaint; with the display-off
      // gate in the plugin state, a hidden doc toggled on would otherwise
      // show no numbers until its next edit.
      const numberingSig = numberingDisplaySig();
      if (numberingSig !== shellLastNumberingSig) {
        shellLastNumberingSig = numberingSig;
        for (const id of SLOT_IDS) {
          for (const rec of this.slots[id].stack) {
            rec.view.dispatch(rec.view.state.tr.setMeta(NUMBERING_REFRESH, true));
          }
        }
      }
      // Nav drag changes available pane width — re-sync.
      this.scheduleSyncAllCardIntrinsicWidths();
    });

    // Tell the single-doc index.ts how to query "what should the
    // read-mode button show?" — in multi-doc that's the focused
    // pane's per-doc state, not the global setting.
    setReadModeStateResolver(() => this.focusedSlot?.visible?.readMode ?? false);
    setReaderViewStateResolver(() => this.focusedSlot?.visible?.readerView ?? false);
    // Same story for the status-bar zoom readout — it reflects the focused
    // pane's per-pane zoom (the shell refreshes it on focus change).
    setZoomStateResolver(
      () => this.focusedSlot?.visible?.zoomPct ?? settings.get('defaultZoomPct'),
    );
    // Same story for the autosave button — per-pane in multi-doc.
    setAutosaveStateResolver(() => this.focusedSlot?.visible?.autosaveEnabled ?? false);
    // Find-bar nav highlights land on the focused pane's own nav
    // panel; other panes don't share the find-bar's state.
    setActiveNavPanelResolver(() => this.focusedSlot?.visible?.navPanel ?? null);

    // Keep the speech chip / button state in sync with the
    // registry — the registry fires on every set/clear, including
    // ones the shell itself initiated.
    getSpeechDocResolver().subscribe(() => this.refreshSpeechChips());

    // Window resize is the other event that legitimately changes
    // pane widths. Deliberately NOT a ResizeObserver — see the doc
    // comment on Slot.syncCardIntrinsicWidth for why.
    window.addEventListener('resize', this.onWindowResize);

    // Build the doc-switcher overlay element (Alt+Tab-style list)
    // and stash a reference. The overlay is hidden until
    // `onDocCycleKey` opens it, then survives across Ctrl-Tab
    // chord presses for the duration of the user's Ctrl hold.
    this.docSwitcher = new DocSwitcherOverlay();

    // Mod-Tab / Mod-Shift-Tab cycle the visible doc within the
    // focused slot via the doc-switcher overlay (Alt+Tab-style
    // hold-and-press). Listener stays on `window` instead of
    // going through the ribbon-keymap path the other multi-pane
    // shortcuts use, because the overlay needs to track the
    // modifier hold and respond on keyup — which the discrete
    // single-press ribbon path can't model. The other multi-pane
    // shortcuts (slot focus, send-to-slot, expand toggle, smart
    // close) all go through the ribbon registry and are
    // user-rebindable in Settings → Keybindings.
    window.addEventListener("keydown", this.onDocCycleKey);
    window.addEventListener("keyup", this.onDocCycleKeyUp);

    // Drag-hover focus + post-drop collapse:
    //
    //   - On 'move': the controller's hoverTarget tells us which
    //     view the drop will land in. When the user hovers over
    //     a pane (even before releasing), focus that pane so the
    //     ribbon / chrome retarget. Stash the source/target views
    //     too so we can detect cross-view drops on 'end'.
    //   - On 'end': if this was a cross-view drop, apply the
    //     destination pane's outline-level filter to the freshly-
    //     dropped headings (which got fresh IDs via
    //     rewriteHeadingIds). Existing user expansions stay.
    let lastSourceView: EditorView | null = null;
    let lastTargetView: EditorView | null = null;
    dragController.subscribe((event) => {
      if (event === 'begin') {
        const session = dragController.getSession();
        lastSourceView = session?.view ?? null;
        lastTargetView = null;
      } else if (event === 'move') {
        const target = dragController.getHoverTarget();
        if (target) {
          lastTargetView = target.view;
          const slot = this.findSlotByView(target.view);
          if (slot && this.focusedSlot !== slot) this.focusSlot(slot);
        }
      } else if (event === 'end') {
        if (
          lastSourceView &&
          lastTargetView &&
          lastSourceView !== lastTargetView
        ) {
          const targetSlot = this.findSlotByView(lastTargetView);
          if (targetSlot?.visible) {
            const rec = targetSlot.visible;
            // ORDER CONSTRAINT: the collapse diff must run BEFORE any
            // render of the post-drop doc — every render refreshes the
            // nav's seen-ids baseline, so a render first makes the
            // dropped headings look "already seen" and the collapse
            // no-ops (the drop then lands fully expanded, ignoring the
            // pane's depth setting). applyMaxLevelToNewHeadings reads
            // view.state.doc directly and re-renders itself; the flush
            // afterwards still pays the caret resync + word count the
            // debounced timer owes.
            rec.navPanel.applyMaxLevelToNewHeadings();
            flushHeavyUpdateNow(rec);
          }
        }
        lastSourceView = null;
        lastTargetView = null;
      }
    });

    // First active slot gets focus by default once a doc lands.
  }

  private findSlotByView(view: EditorView): Slot | null {
    for (const id of SLOT_IDS) {
      if (this.slots[id].visible?.view === view) return this.slots[id];
    }
    return null;
  }

  /** Walk every slot's stack — visible AND background — to find
   *  the record that owns the given view. Used by send-to-speech
   *  so it can re-mount the speech record in its slot if a
   *  different record from the same stack is currently visible
   *  (otherwise the dispatch lands in a detached editor, focus
   *  doesn't transfer, and Ctrl-Z reaches the source pane's
   *  empty history instead of the speech doc's). */
  private findRecordForView(view: EditorView): { slot: Slot; record: DocRecord } | null {
    for (const id of SLOT_IDS) {
      const slot = this.slots[id];
      for (const rec of slot.stack) {
        if (rec.view === view) return { slot, record: rec };
      }
    }
    return null;
  }

  /** Refresh the data-attribute count on the row, used by CSS to
   *  size each pane based on how many slots are active. */
  refreshLayout(): void {
    // When a slot is expanded, the layout collapses to "one active
    // pane" regardless of how many other slots have docs loaded —
    // those panes are hidden but kept around so the user can pop
    // back to the normal layout with the same docs intact.
    const active = this.expandedSlot
      ? 1
      : SLOT_IDS.filter((id) => this.slotShown(this.slots[id])).length;
    this.rowEl.dataset['active'] = String(active);
    // An arranged split only means something while exactly its two
    // slots are the active ones; a third doc, an expand, or an emptied
    // slot hands the widths back to the layout CSS.
    if (this.arrangedSplit) {
      const { speechSlot, docsSlot } = this.arrangedSplit;
      const stillTwo =
        active === 2 &&
        this.slots[speechSlot].stack.length > 0 &&
        this.slots[docsSlot].stack.length > 0;
      if (!stillTwo) this.clearArrangedSplit();
    }
    this.navRailEl.dataset['active'] = String(active);
    // Active-count change → pane widths change → re-sync.
    this.scheduleSyncAllCardIntrinsicWidths();
    // Every open / close / send-to-slot lands here, so this is the one
    // place the workspace snapshot needs refreshing (Save As renames go
    // through `setFocusedFile`, which reports separately).
    this.reportWorkspace();
  }

  /** Publish this window's open set to the workspace store, so
   *  "Reopen last workspace" can rebuild it — including which slot
   *  each doc sat in. Unsaved docs (no path) drop out in the store. */
  reportWorkspace(): void {
    const docs: Array<Pick<WorkspaceDoc, 'filename' | 'format' | 'slot'> & { path: unknown }> = [];
    for (const id of SLOT_IDS) {
      for (const rec of this.slots[id].stack) {
        // Extra views are not remembered: the workspace reopens each
        // document once, where its first view was.
        if (!representsDocument(rec)) continue;
        docs.push({ path: rec.host.handle, filename: rec.host.displayName, format: rec.host.format, slot: id });
      }
    }
    reportWindowWorkspace('panes', docs);
  }

  /** Toggle expand mode on `slot`. If the same slot is already
   *  expanded, this restores the normal layout. If a different slot
   *  is expanded, the expansion moves to the new slot. */
  toggleExpanded(slot: Slot): void {
    if (this.expandedSlot === slot) this.setExpandedSlot(null);
    else this.setExpandedSlot(slot);
  }

  /** Whether `slot`'s pane is part of the layout: in expand mode only
   *  the expanded slot; otherwise any slot with a doc that the user
   *  hasn't hidden. */
  private slotShown(slot: Slot): boolean {
    if (this.expandedSlot) return slot === this.expandedSlot;
    return slot.stack.length > 0 && !slot.paneHidden;
  }

  /** Hide Slot: take `slot`'s pane (and outline) out of the layout so
   *  the other slots share the width. Its docs stay open. Ends expand
   *  mode first. Refused for the last slot still showing, so the
   *  workspace never goes blank. Focus moves to a slot still showing. */
  hideSlot(slot: Slot): void {
    if (slot.stack.length === 0 || slot.paneHidden) return;
    if (this.expandedSlot) this.setExpandedSlot(null);
    const othersShown = SLOT_IDS.some(
      (id) => this.slots[id] !== slot && this.slotShown(this.slots[id]),
    );
    if (!othersShown) {
      showToast("Can't hide the only slot that's showing.");
      return;
    }
    slot.paneHidden = true;
    slot.paneEl.classList.remove('pmd-pane-focused');
    this.applyExpandedState();
    if (this.focusedSlot === slot) {
      this.focusedSlot = null;
      const next = SLOT_IDS.map((id) => this.slots[id]).find((s) => this.slotShown(s));
      if (next) {
        this.focusSlot(next);
        next.visible?.view.focus();
      }
    }
  }

  /** Reveal All Slots: bring back every hidden slot that has docs. */
  revealAllSlots(): void {
    let any = false;
    for (const id of SLOT_IDS) {
      if (this.slots[id].paneHidden) {
        this.slots[id].paneHidden = false;
        any = true;
      }
    }
    if (any) this.applyExpandedState();
  }

  /** Hide the focused slot. Used by the `hideSlot` ribbon command. */
  hideFocusedSlot(): void {
    if (this.focusedSlot) this.hideSlot(this.focusedSlot);
  }

  /** Set (or clear) the expanded slot and re-apply hidden states
   *  and CSS hooks on every pane + nav section. */
  private setExpandedSlot(slot: Slot | null): void {
    // A slot with an empty stack has nothing to show — refuse the
    // request rather than expanding to a blank pane.
    if (slot && slot.stack.length === 0) return;
    this.expandedSlot = slot;
    this.applyExpandedState();
  }

  /** Reconcile per-slot pane / nav-section visibility with the
   *  current expand state. When `expandedSlot` is set, only that
   *  slot's pane + nav section are shown; otherwise visibility
   *  reverts to "has a doc loaded and isn't hidden → shown" (see
   *  `slotShown`). Also keeps every
   *  chip's expand-button aria-pressed flag in sync, and writes a
   *  `data-expanded` attribute on the row + nav rail so CSS can
   *  hook on it. Refreshes the layout count afterwards. */
  private applyExpandedState(): void {
    const expanded = this.expandedSlot;
    for (const id of SLOT_IDS) {
      const slot = this.slots[id];
      slot.paneEl.hidden = !this.slotShown(slot);
      slot.setExpandButtonPressed(slot === expanded);
    }
    if (expanded) {
      this.rowEl.dataset['expanded'] = expanded.id;
      this.navRailEl.dataset['expanded'] = expanded.id;
    } else {
      delete this.rowEl.dataset['expanded'];
      delete this.navRailEl.dataset['expanded'];
    }
    // Nav-section visibility (per-slot, honours navHidden) is owned by
    // reconcileNavRail; pane visibility above stays independent.
    this.reconcileNavRail();
    this.refreshLayout();
    if (expanded) this.focusSlot(expanded);
  }

  /** Count of visible nav sections at the last reconcile — used to
   *  detect a composition change (open / close / hide / show) so we
   *  can re-even the vertical split. */
  private lastNavVisibleCount = -1;

  /** Single source of truth for which nav sections show in the rail,
   *  their vertical split, their resize handles, and whether the rail
   *  itself is shown at all. Derives visibility from: expand mode →
   *  only the expanded slot; otherwise every slot with a loaded doc that
   *  isn't hidden (`slotShown`) — minus any outline the user has
   *  individually closed (`navHidden`). */
  reconcileNavRail(): void {
    const visible: Slot[] = [];
    const reshown: Slot[] = [];
    for (const id of SLOT_IDS) {
      const slot = this.slots[id];
      const show = this.slotShown(slot) && !slot.navHidden;
      // Hiding a section zeroes its scroller, so carry the outline's
      // place across a hide / show (outline toggle, expand mode, a doc
      // sent to an empty slot) the same way a doc switch does.
      if (show && slot.navSectionEl.hidden) reshown.push(slot);
      if (!show) slot.captureNavScroll();
      slot.navSectionEl.hidden = !show;
      if (show) visible.push(slot);
    }
    // Composition changed → reset to an even split so a reopened or
    // newly-opened section doesn't inherit a stale, lopsided weight.
    if (visible.length !== this.lastNavVisibleCount) {
      for (const id of SLOT_IDS) this.slots[id].navFlex = 1;
      this.lastNavVisibleCount = visible.length;
    }
    // The topmost visible section has no neighbour above to trade
    // height with, so it gets no resize handle.
    for (let i = 0; i < visible.length; i++) {
      visible[i]!.setResizeHandleEnabled(i > 0);
    }
    // Chip toggle pressed-state + flex weight apply to every slot (a
    // closed section's chip still needs to show the reopen affordance).
    for (const id of SLOT_IDS) this.slots[id].applyNavState();
    // Every open doc's outline closed → drop the rail so the editor row
    // reclaims its width; the CSS `pmd-multi-nav-empty` body class zeroes
    // `#app`'s left margin.
    const railEmpty = visible.length === 0;
    this.navRailEl.hidden = railEmpty;
    document.body.classList.toggle('pmd-multi-nav-empty', railEmpty);
    // Keep the GLOBAL nav toggle in step with the per-section state: it reads
    // "on" iff at least one section is shown, and its `pmd-nav-hidden` body
    // class drives the rail-hide + the left-edge pull-tab. This is what makes
    // the global toggle and the per-slot toggles cooperate — all sections
    // hidden == globally off — instead of overriding each other. Only sync
    // while a doc is actually open, so an empty workspace doesn't flash the
    // pull-tab. `navPaneVisible`'s subscriber (index.ts) applies the class.
    const anyDocOpen = SLOT_IDS.some((id) => this.slots[id].stack.length > 0);
    if (anyDocOpen && settings.get('navPaneVisible') === railEmpty) {
      settings.set('navPaneVisible', !railEmpty);
    }
    // After the rail, the flex weights and the `pmd-nav-hidden` class are
    // settled, so the offset clamps against the section's real height.
    for (const slot of reshown) slot.restoreNavScroll();
    this.scheduleSyncAllCardIntrinsicWidths();
  }

  /** True if any OPEN document's outline section is currently closed. */
  private anyNavHidden(): boolean {
    return SLOT_IDS.some(
      (id) => this.slots[id].stack.length > 0 && this.slots[id].navHidden,
    );
  }

  /** Show or hide EVERY open document's outline section at once — the global
   *  nav toggle's action in three-pane. */
  setAllNavHidden(hidden: boolean): void {
    for (const id of SLOT_IDS) {
      if (this.slots[id].stack.length > 0) this.slots[id].navHidden = hidden;
    }
    this.reconcileNavRail();
  }

  /** Global nav toggle in three-pane: if any section is currently closed, show
   *  them all; otherwise (all shown) hide them all. So the toggle always
   *  restores the whole rail from a partial state and only hides when
   *  everything is already visible. */
  toggleAllNav(): void {
    this.setAllNavHidden(!this.anyNavHidden());
  }

  /** Show / hide a single slot's outline section. The doc stays open;
   *  only its rail section toggles. Reopen via the same chip button or
   *  the section's × (close only). */
  setSlotNavHidden(slot: Slot, hidden: boolean): void {
    if (slot.navHidden === hidden) return;
    slot.navHidden = hidden;
    this.reconcileNavRail();
  }

  /** Reset every section back to an even vertical split (double-click
   *  on a resize handle). */
  resetNavSectionSizes(): void {
    for (const id of SLOT_IDS) this.slots[id].navFlex = 1;
    for (const id of SLOT_IDS) this.slots[id].applyNavState();
  }

  /** Begin a vertical drag on `slot`'s resize handle. Trades flex
   *  weight between `slot` and the visible section directly above it,
   *  keeping their combined weight constant so the other sections hold
   *  their size. Pixel delta → flex delta via the live combined height. */
  beginNavSectionResize(slot: Slot, e: MouseEvent): void {
    e.preventDefault();
    // The section directly above this one in rail (document) order,
    // skipping hidden ones.
    const order = SLOT_IDS.map((id) => this.slots[id]).filter(
      (s) => !s.navSectionEl.hidden,
    );
    const idx = order.indexOf(slot);
    if (idx <= 0) return;
    const above = order[idx - 1]!;

    const startY = e.clientY;
    const aboveH = above.navSectionHeight();
    const selfH = slot.navSectionHeight();
    const totalH = aboveH + selfH;
    const totalFlex = above.navFlex + slot.navFlex;
    if (totalH <= 0 || totalFlex <= 0) return;
    // Don't let a section collapse to nothing — keep room for at least
    // its sticky header.
    const MIN_PX = 48;

    const onMove = (ev: MouseEvent) => {
      let newAboveH = aboveH + (ev.clientY - startY);
      newAboveH = Math.max(MIN_PX, Math.min(totalH - MIN_PX, newAboveH));
      const aboveFlex = (newAboveH / totalH) * totalFlex;
      above.navFlex = aboveFlex;
      slot.navFlex = totalFlex - aboveFlex;
      above.applyNavState();
      slot.applyNavState();
    };
    const onUp = () => {
      document.body.classList.remove('pmd-nav-resize-vertical');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      this.scheduleSyncAllCardIntrinsicWidths();
    };
    document.body.classList.add('pmd-nav-resize-vertical');
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  /** Pending rAF id for the next card-intrinsic-width batch. */
  private syncIntrinsicRaf: number | null = null;

  /** Coalesce multiple sync triggers landing in the same tick into a
   *  single rAF read, so we measure once after layout settles rather
   *  than mid-flight. The cache check inside `syncCardIntrinsicWidth`
   *  is doing the no-op short-circuit; this just avoids stacking
   *  redundant rAFs. */
  scheduleSyncAllCardIntrinsicWidths(): void {
    if (this.syncIntrinsicRaf !== null) return;
    this.syncIntrinsicRaf = requestAnimationFrame(() => {
      this.syncIntrinsicRaf = null;
      for (const id of SLOT_IDS) this.slots[id].syncCardIntrinsicWidth();
    });
  }

  private onWindowResize = (): void => {
    this.scheduleSyncAllCardIntrinsicWidths();
  };

  /** Ctrl-Tab / Ctrl-Shift-Tab → open the doc-switcher overlay for
   *  the focused slot. While Ctrl is held, each Tab advances the
   *  highlighted candidate by one (Shift+Tab reverses); releasing
   *  Ctrl commits the highlighted doc as visible. Escape cancels
   *  without committing. Mirrors the Windows Alt+Tab interaction
   *  pattern.
   *
   *  Also accepts Ctrl-Alt-Tab as a fallback for the web edition
   *  (where the browser reserves plain Ctrl-Tab for tab cycling
   *  and the renderer never sees the keydown). Electron windows
   *  have no tabs to cycle, so plain Ctrl-Tab passes through to
   *  the renderer — both bindings work on desktop. */
  private onDocCycleKey = (e: KeyboardEvent): void => {
    if (e.defaultPrevented) return;
    if (e.key !== 'Tab') return;
    const hasMod = e.ctrlKey || e.metaKey;
    if (!hasMod) return;
    if (this.stepDocSwitcher(e.shiftKey ? -1 : 1)) e.preventDefault();
  };

  /** Open the focused slot's doc switcher, or advance it when already
   *  open. False (nothing done) outside a focused slot holding 2+ docs.
   *  Shared by the Ctrl-Tab listener above and the `switchWindow`
   *  command, which in this workspace means "switch doc in the slot" —
   *  the command's default Mod-Tab claims the keydown before the
   *  listener sees it, so the command has to land here too. Releasing
   *  Ctrl still commits via `onDocCycleKeyUp`. */
  stepDocSwitcher(direction: 1 | -1): boolean {
    const slot = this.focusedSlot;
    if (!slot || slot.stack.length < 2) return false;
    if (this.docSwitcher.isOpen()) {
      this.docSwitcher.advance(direction);
    } else {
      this.docSwitcher.open(slot, direction);
    }
    return true;
  }

  /** Companion to `onDocCycleKey` — when Ctrl (or Meta) is released
   *  while the doc-switcher overlay is open, commit the highlighted
   *  candidate (= make it the slot's visible doc) and close the
   *  overlay. We listen on `keyup` for `Control` / `Meta` so the
   *  commit fires the instant the user releases the modifier,
   *  matching the OS Alt+Tab feel. */
  private onDocCycleKeyUp = (e: KeyboardEvent): void => {
    if (!this.docSwitcher.isOpen()) return;
    if (e.key === 'Control' || e.key === 'Meta') {
      e.preventDefault();
      this.docSwitcher.commit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      this.docSwitcher.cancel();
    }
  };

  /** Focus the slot at `idx` (0/1/2). Used by the `focusSlotN`
   *  ribbon commands. If a slot is currently expanded, this moves
   *  the expansion to the target. */
  focusSlotByIndex(idx: 0 | 1 | 2): void {
    const slot = this.slots[SLOT_IDS[idx]!];
    if (slot.stack.length === 0) return;
    // A hidden slot comes back on focus (see focusSlot).
    if (this.expandedSlot && this.expandedSlot !== slot) {
      this.setExpandedSlot(slot);
    } else {
      this.focusSlot(slot);
    }
    slot.visible?.view.focus();
  }

  /** Cycle the focused slot's visible doc to the next (+1) or previous (-1) doc
   *  in its stack, instantly — no Alt+Tab overlay. No-op outside a focused slot
   *  holding 2+ docs. Bound to the rebindable `cycleDocNext` / `cycleDocPrev`
   *  commands (unbound by default); the hold-to-preview Ctrl-Tab path is
   *  separate. Cycles in stack order from the visible doc, matching Ctrl-Tab. */
  cycleFocusedSlotDoc(direction: 1 | -1): void {
    const slot = this.focusedSlot;
    if (!slot || slot.stack.length < 2) return;
    const len = slot.stack.length;
    const start = slot.visibleIndex < 0 ? 0 : slot.visibleIndex;
    const next = slot.stack[(start + direction + len) % len];
    if (next && next !== slot.visible) {
      slot.showRecord(next);
      slot.visible?.view.focus();
    }
  }

  /** Send the focused slot's visible doc to the slot at `idx`
   *  (0/1/2). Used by the `sendDocToSlotN` ribbon commands. */
  sendVisibleToSlotByIndex(idx: 0 | 1 | 2): void {
    const targetSlot = this.slots[SLOT_IDS[idx]!];
    if (!this.focusedSlot || this.focusedSlot === targetSlot) return;
    const record = this.focusedSlot.releaseVisible();
    if (!record) return;
    targetSlot.push(record);
    targetSlot.visible?.view.focus();
  }

  slotById(id: SlotId): Slot {
    return this.slots[id];
  }

  /** Move `source`'s visible document to `target` (the grab handle).
   *  The document ends up showing and focused in its new slot: expand
   *  mode ends first, and a hidden target slot is revealed, so the
   *  document never moves somewhere out of sight. */
  moveVisibleToSlot(source: Slot, target: Slot): void {
    if (source === target || !source.visible) return;
    if (this.expandedSlot) this.setExpandedSlot(null);
    const record = source.releaseVisible();
    if (!record) return;
    target.push(record);
    this.focusSlot(target);
    target.visible?.view.focus();
  }

  /** Toggle expand-mode on the focused slot. Used by the
   *  `toggleSlotExpand` ribbon command. */
  toggleFocusedSlotExpand(): void {
    if (!this.focusedSlot) return;
    this.toggleExpanded(this.focusedSlot);
  }

  /** Smart-close gesture: if the focused slot has a visible doc,
   *  close it (prompting for unsaved-changes confirmation via
   *  the same `closeVisible` flow the chip-X button uses). Returns
   *  true to signal the caller that the gesture was consumed.
   *  Returns false when the focused slot is empty (or none is
   *  focused) — the caller should fall through to its
   *  window-close default. */
  async tryCloseFocusedVisible(): Promise<boolean> {
    const slot = this.focusedSlot;
    if (!slot || slot.visible === null) return false;
    await slot.closeVisible();
    return true;
  }

  /** Web mode-switch (three-pane → one-per-window): the browser can't reopen
   *  the other docs in their own windows, so close them here — prompting to
   *  save any with unsaved changes — and keep only the focused doc, which the
   *  reload reopens in the single-doc window. Returns false if the user
   *  cancelled a save prompt (the switch aborts and three-pane stays). */
  async reduceToFocusedForModeSwitch(): Promise<boolean> {
    let keep = this.focusedSlot?.visible ?? null;
    // Defensive: if nothing is focused but docs are open, keep the first so we
    // never collapse to a blank window.
    if (!keep) {
      for (const id of SLOT_IDS) {
        const v = this.slots[id].visible;
        if (v) {
          keep = v;
          break;
        }
      }
    }
    for (const id of SLOT_IDS) {
      if (!(await this.slots[id].closeAllExcept(keep, { modeSwitch: true }))) return false;
    }
    return true;
  }

  /** App-quit path (Cmd+Q / OS close in three-pane): prompt to save every
   *  unsaved doc across all panes, without closing them. Returns false if the
   *  user cancels — the caller aborts the quit and the workspace is untouched. */
  async promptSaveAllForQuit(): Promise<boolean> {
    for (const id of SLOT_IDS) {
      if (!(await this.slots[id].promptSaveDirtyForQuit())) return false;
    }
    return true;
  }

  /** Mark `slot` as focused. The shared ribbon / chrome will route
   *  through its visible doc's EditorView. In wide-scroll layout
   *  with three active panes, also scroll the focused pane into
   *  view IF it's not already fully visible — clicking the peeking
   *  third doc brings it into view, but clicking the middle (fully
   *  visible) doc leaves the scroll position alone. */
  focusSlot(slot: Slot): void {
    // Focus follows VISIBILITY: a pane hidden behind an expanded slot
    // can receive docs (the slot picker routes there happily) but must
    // never take the keyboard — the expanded pane is what the user is
    // looking at. Transferring `focusedSlot`/activeView to an invisible
    // doc splits chord routing (view keymaps need DOM focus) from
    // command routing (active view), which reads as "styling does
    // nothing". The slot takes focus normally when it becomes visible.
    // A slot the user hid (Hide Slot) comes back when something focuses
    // it. Every surface-before-prompt path lands here — closeRecord /
    // closeAllExcept on a dirty doc, the quit prompt, a duplicate open,
    // show-in-context — and a save prompt for a doc you can't see, with
    // Save routed to the doc you CAN see, is what hiding must never
    // cause. Under expand mode the guard below still holds: only the
    // expanded pane is visible, exactly as before.
    if (slot.paneHidden && slot.stack.length > 0) {
      slot.paneHidden = false;
      this.applyExpandedState();
    }
    if (slot.paneEl.hidden) return;
    const wasSame = this.focusedSlot === slot && getActiveView() === slot.visible?.view;
    // The focused highlight is DERIVED: stamped across all panes on
    // every focus change, never incrementally transferred. The old
    // remove-from-previous-only bookkeeping leaked a stale class
    // whenever `focusedSlot` was nulled between transfers
    // (handleSlotEmptied): the emptied pane kept its class —
    // invisible while empty and hidden, but the next doc to land in
    // that slot showed BOTH panes as focused (field bug 2026-07-28,
    // surfaced by the focus-follows-visibility guard above; the old
    // hidden-slot focus seizure had re-normalized the class by
    // accident).
    for (const id of SLOT_IDS) {
      const s = this.slots[id];
      s.paneEl.classList.toggle('pmd-pane-focused', s === slot);
    }
    this.focusedSlot = slot;
    if (!wasSame) {
      setActiveView(slot.visible?.view ?? null);
      // The shared comments column lives at the shell-row level, not
      // inside any single pane — so re-resolve this doc's flashcard
      // anchors (the focused doc changed) and re-render its cards, and
      // re-point the scroll listener so cards relayout as the focused
      // pane scrolls. `refreshFlashcardAnchors` re-renders for us (and is
      // a no-op when the column is hidden, same as render()).
      // Gated on the focus actually changing: a click inside the
      // already-focused pane (i.e. every caret placement) would
      // otherwise pay a full O(doc) re-resolution here, and the
      // incremental paths (reconcileAnchors, highlight-range mapping,
      // lastDropCount) already keep anchors current between focus
      // changes.
      commentsColumn?.refreshFlashcardAnchors();
      this.attachFocusedScrollSync(slot);
    }
    const activeCount = SLOT_IDS.filter((id) => this.slotShown(this.slots[id])).length;
    if (this.layoutMode === 'wide' && activeCount === 3) {
      // Compare the pane's box against the row's viewport. If any
      // part of the pane is clipped (off-screen), scroll it into
      // view. The `scroll-snap-type` on the row aligns the landing
      // position to a snap point; if the pane is already fully
      // inside the viewport (e.g., the middle pane), skip the
      // scroll so the user doesn't see an unwanted snap.
      const rowRect = this.rowEl.getBoundingClientRect();
      const paneRect = slot.paneEl.getBoundingClientRect();
      const fullyVisible =
        paneRect.left >= rowRect.left - 0.5 &&
        paneRect.right <= rowRect.right + 0.5;
      if (!fullyVisible) {
        // `behavior: 'auto'` overrides the row's
        // `scroll-behavior: smooth`. Smooth scroll would otherwise
        // get paused mid-animation by ProseMirror's own pointerdown
        // handling on the same tick (focus + cursor placement +
        // implicit focused-element scroll-into-view), which made
        // the user have to hold the mouse button down to see the
        // transition finish. Instant snap with `scroll-snap-type`
        // still keeps the landing position aligned.
        //
        // The rAF defer also helps — PM's handlers run on the
        // current tick; we run on the next so the scroll target
        // doesn't get clobbered before it takes effect.
        const target = slot.paneEl;
        requestAnimationFrame(() => {
          target.scrollIntoView({ inline: 'start', block: 'nearest', behavior: 'auto' });
        });
      }
    }
  }

  /** Re-point the focused-pane scroll listener at `slot`. The
   *  shared comments column sits OUTSIDE every pane's scroll
   *  container in multi-pane, so when the focused editor scrolls,
   *  cards have to reposition to keep aligned with their anchored
   *  ranges. rAF-throttled so a fast scroll doesn't queue
   *  redundant relayouts; old listener is detached before the
   *  new one attaches. */
  private attachFocusedScrollSync(slot: Slot): void {
    this.detachFocusedScrollSync();
    const column = commentsColumn;
    if (!column) return;
    const body = slot.bodyElement;
    const state: { rafId: number | null } = { rafId: null };
    const handler = (): void => {
      if (state.rafId !== null) return;
      state.rafId = requestAnimationFrame(() => {
        state.rafId = null;
        column.relayoutCards();
      });
    };
    body.addEventListener('scroll', handler, { passive: true });
    this.focusedScrollSync = { body, handler, rafId: state.rafId };
  }

  /** Detach the scroll-sync listener (e.g. when focus transitions
   *  to no pane). Idempotent — no-op when no listener is bound. */
  private detachFocusedScrollSync(): void {
    if (!this.focusedScrollSync) return;
    this.focusedScrollSync.body.removeEventListener(
      'scroll',
      this.focusedScrollSync.handler,
    );
    if (this.focusedScrollSync.rafId !== null) {
      cancelAnimationFrame(this.focusedScrollSync.rafId);
    }
    this.focusedScrollSync = null;
  }

  /** Flip the read-mode state of the focused pane's visible doc.
   *  Called by the ribbon's `toggleReadMode` command (the global
   *  command dispatches into the shell via `enableMultiDocMode`'s
   *  `toggleReadMode` hook). No-op if no pane is focused. */
  /** Flip the READING VIEW of the focused pane's visible doc — same
   *  per-doc story as toggleFocusedReadMode below. */
  toggleFocusedReaderView(): void {
    const rec = this.focusedSlot?.visible;
    if (!rec) return;
    rec.readerView = !rec.readerView;
    applyReaderViewToTarget(rec.editorEl, rec.view, rec.readerView);
    setActiveView(rec.view);
    refreshReaderViewBtn();
  }

  toggleFocusedReadMode(): void {
    const rec = this.focusedSlot?.visible;
    if (!rec) return;
    rec.readMode = !rec.readMode;
    applyReadModeToTarget(
      rec.editorEl,
      rec.view,
      rec.readMode,
      settings.get('hideEmphasisBordersInReadMode'),
      settings.get('readModeParagraphIntegrity'),
      settings.get('readModeShowUndertags'),
    );
    // setActiveView is the path that drives `refreshReadModeBtn`,
    // so we route through it to keep the ribbon button in sync.
    setActiveView(rec.view);
    // The footer's readout order depends on this pane's read mode.
    this.focusedSlot?.refreshWordCount();
  }

  /** Zoom the focused pane's body by a delta (per-pane). The zoom commands /
   *  buttons / pinch route here in multi-pane via the `zoomFocusedBy` hook. */
  zoomFocusedBy(deltaPct: number): void {
    const rec = this.focusedSlot?.visible;
    if (!rec) return;
    rec.zoomPct = clampZoom(rec.zoomPct + deltaPct);
    applyZoomToTarget(rec.editorEl, rec.zoomPct);
    refreshZoomStatus();
  }

  /** Reset the focused pane's body zoom to 100%. */
  zoomFocusedReset(): void {
    const rec = this.focusedSlot?.visible;
    if (!rec) return;
    rec.zoomPct = 100;
    applyZoomToTarget(rec.editorEl, rec.zoomPct);
    refreshZoomStatus();
  }

  /** Flip the autosave state of the focused pane's visible doc.
   *  Per-pane just like read mode — toggling on one pane leaves
   *  other open docs untouched. Routes through `setActiveView` so
   *  the ribbon's autosave button re-reads the resolver. */
  /** New Window: open another view of the focused pane's document in a
   *  pane the user picks. Both views show the same document — an edit
   *  in one appears in the other, and they share one undo history. */
  async openNewView(): Promise<void> {
    const rec = this.focusedSlot?.visible;
    if (!rec) return;
    if (collabCopresenceFor(rec.host.uid) != null) {
      void alertDialog(
        'New Window is not available for a document in a co-editing session yet. ' +
          'End or leave the session to open a second view.',
        { title: 'New Window' },
      );
      return;
    }
    const target = await this.promptForSlot(`a new view of ${rec.host.displayName}`);
    if (!target) return;
    // The record may have been closed while the prompt was up.
    if (!rec.owner.stack.includes(rec)) return;
    const group = rec.group ?? startViewGroup(rec);
    const slot = this.slots[target];
    const record = buildDocRecord(rec.host.displayName, group.links.state.doc, slot, {
      handle: rec.host.handle,
      format: rec.host.format,
      share: { group, from: rec },
    });
    slot.push(record);
    refreshViewLabels(rec);
    // Start the new view where the original was looking.
    try {
      record.view.dispatch(
        record.view.state.tr.setSelection(
          Selection.fromJSON(record.view.state.doc, rec.view.state.selection.toJSON()),
        ),
      );
    } catch {
      /* selection not representable: the view opens at the top */
    }
    if (!slot.paneEl.hidden) record.view.focus();
  }

  /** The views of the document with `uid`, for Select Speech Doc (one
   *  row per view). Null for a document with a single view. */
  speechViewsFor(uid: string): Array<{ label: string; isSpeechView: boolean; select: () => void }> | null {
    const hit = this.findRecordByUid(uid);
    const group = hit?.rec.group;
    if (!group) return null;
    return group.records.map((r) => ({
      label: recordLabel(r),
      isSpeechView: group.speechView === r,
      select: () => {
        makeSpeechView(r);
        this.refreshSpeechChips();
      },
    }));
  }

  /** Whether the focused pane's document is open in more than one view. */
  focusedHasLinkedViews(): boolean {
    return this.focusedSlot?.visible?.group != null;
  }

  toggleFocusedAutosave(): void {
    const rec = this.focusedSlot?.visible;
    if (!rec) return;
    rec.autosaveEnabled = !rec.autosaveEnabled;
    // Autosave belongs to the document: every view of it agrees.
    for (const r of rec.group?.records ?? []) r.autosaveEnabled = rec.autosaveEnabled;
    // Remember the choice per-file so it survives close + reopen.
    setAutosaveForPath(rec.host.handle, rec.autosaveEnabled);
    // Turning it ON: secure write permission now, while this click's
    // activation is fresh — the timer-fired write has no gesture to
    // prompt from (same as the single-doc toggle).
    if (rec.autosaveEnabled && rec.host.handle != null) void getHost().ensureWritable(rec.host.handle);
    if (!rec.autosaveEnabled) rec.host.autosave.cancel();
    setActiveView(rec.view);
  }

  /** Any open record with unsaved edits? (web unload prompt) */
  anyDirty(): boolean {
    return SLOT_IDS.some((id) => this.slots[id].stack.some((rec) => rec.host.dirty));
  }

  /** Flush every pending debounced journal NOW (page is being hidden /
   *  closed): cancel the timers and fire the writes immediately. */
  flushJournals(): void {
    for (const id of SLOT_IDS) {
      for (const rec of this.slots[id].stack) {
        rec.host.journal.flush();
      }
    }
  }


  /** The filename currently shown in the focused pane's chip, or
   *  null when no pane is focused. Used by Save-As to prefill
   *  with the active doc's name. */
  /** The focused pane's visible document host; null when it holds none. */
  getFocusedHost(): DocumentHost | null {
    return this.focusedSlot?.visible?.host ?? null;
  }

  getFocusedFilename(): string | null {
    return this.focusedSlot?.visible?.host.displayName ?? null;
  }

  /** Return the focused doc's filename + on-disk handle + format,
   *  for the Save / Save-As flow. Returns null when no pane is
   *  focused or the slot has no visible record. */
  getFocusedFile(): {
    filename: string;
    handle: unknown | null;
    format: DocFormat | null;
    docId: string | null;
    uid: string;
    dirty: boolean;
  } | null {
    const rec = this.focusedSlot?.visible;
    if (!rec) return null;
    return { filename: rec.host.displayName, handle: rec.host.handle, format: rec.host.format, docId: rec.host.docId, uid: rec.host.uid, dirty: rec.host.dirty };
  }

  /** Set the focused doc's Learn id (minted lazily on first save /
   *  flashcard, or forked on Save As). Lightweight on purpose — unlike
   *  `setFocusedFile` it touches none of the filename / handle / chip /
   *  path-claim machinery. */
  setFocusedDocId(docId: string): void {
    const rec = this.focusedSlot?.visible;
    if (rec) rec.host.docId = docId;
  }

  /** Learn docId for a specific record (Save As forks commit here). */
  setDocIdForUid(uid: string, docId: string): void {
    const hit = this.findRecordByUid(uid);
    if (hit) hit.rec.host.docId = docId;
  }

  /** View of any pane holding `docId` — every slot's full stack (visible
   *  AND background), so an inbound request reaches a doc open in an
   *  unfocused pane. Returns null when no open doc has that id.
   *
   *  `raise` decides whether finding the doc is allowed to CHANGE what the
   *  user is looking at. A background (stacked-but-hidden) record keeps its
   *  view memory-resident but its `editorEl` detached, so `/jump` must
   *  raise it: selecting in an invisible editor shows the user nothing, and
   *  `showRecord` mounts synchronously (appendChild) so on return
   *  `scrollToHeadingId` has an element to hit. Raising before resolution
   *  means a jump that then fails `not-found` leaves the record visible
   *  anyway - accepted, the doc was explicitly requested.
   *
   *  It defaults OFF because every other route through here is a silent
   *  one. `/replace` promises no focus, no scrolling and no caret movement,
   *  and `/insert-after` inherits that promise. `showRecord` runs
   *  `detachVisible()` + `mountVisible()` + `focusSlot()`, so a raising
   *  resolution on either path would let a companion app's edit swap what
   *  is on screen, and would pull the `editorEl` of a document being typed
   *  in out of the DOM when the edited doc shares its slot. */
  findViewForDocId(docId: string, opts?: { raise?: boolean }): EditorView | null {
    for (const id of SLOT_IDS) {
      const slot = this.slots[id];
      for (const rec of slot.stack) {
        if (rec.host.docId === docId) {
          if (opts?.raise) slot.showRecord(rec); // no-op when already visible
          return rec.view;
        }
      }
    }
    return null;
  }

  /** Filenames in every slot, in slot order. Empty slots map to
   *  `null` so callers can preserve positional context if they
   *  want (or filter the nulls out). Used by the OS window-title
   *  syncer to summarize the whole multi-pane workspace at once. */
  getAllFilenames(): (string | null)[] {
    return SLOT_IDS.map((id) => {
      const rec = this.slots[id].visible;
      return rec ? recordLabel(rec) : null;
    });
  }

  /** The filename of the open doc with `uid` — searched across every slot's
   *  full stack (not just visible records), so a session owned by a background
   *  (stacked, non-visible) tab still resolves its own name. Null if no open
   *  doc has that uid. Lets collab publish/label a session with its OWNER doc's
   *  name rather than the whole-window title (every open doc joined by " · "). */
  docIdForUid(uid: string): string | null {
    for (const id of SLOT_IDS) {
      for (const rec of this.slots[id].stack) {
        if (rec.host.uid === uid) return rec.host.docId;
      }
    }
    return null;
  }

  filenameForUid(uid: string): string | null {
    for (const id of SLOT_IDS) {
      for (const rec of this.slots[id].stack) {
        if (rec.host.uid === uid) return rec.host.displayName;
      }
    }
    return null;
  }

  /** Every open doc's file handle across all panes and their stacks — for the
   *  web cross-window same-file guard's query responder (a stacked, non-visible
   *  doc is still "open" and can be the duplicate). */
  getAllHandles(): unknown[] {
    const handles: unknown[] = [];
    for (const id of SLOT_IDS) {
      for (const rec of this.slots[id].stack) {
        if (rec.host.handle != null) handles.push(rec.host.handle);
      }
    }
    return handles;
  }

  /** Replace the focused pane's filename with `name` and refresh
   *  the chip. */
  setFocusedFilename(name: string): void {
    const slot = this.focusedSlot;
    if (!slot) return;
    const rec = slot.visible;
    if (!rec) return;
    rec.host.filename = name;
    slot.refreshChipFilename();
    pushPaneDocInfo(rec.host.uid, rec.host.displayName);
  }

  /** Update the focused pane's filename + handle + format together —
   *  called from the editor's Save-As flow once the save commits.
   *  Keeps the chip label, the in-place-save handle, and the format
   *  in sync as the user renames or migrates formats. */
  setFocusedFile(file: { filename: string; handle: unknown | null; format: DocFormat | null }): void {
    const rec = this.focusedSlot?.visible;
    if (rec) this.setFileForUid(rec.host.uid, file);
  }

  /** The slot whose stack holds `uid`, and the record. Null when the doc
   *  was closed meanwhile. */
  private findRecordByUid(uid: string): { slot: Slot; rec: DocRecord } | null {
    for (const id of SLOT_IDS) {
      const slot = this.slots[id];
      const rec = slot.stack.find((r) => r.host.uid === uid);
      if (rec) return { slot, rec };
    }
    return null;
  }

  /** Commit a save result to the doc it was saved FROM, wherever it sits
   *  now. Save As / keep-both capture the uid before their awaits and
   *  commit here, so a pane focused mid-save never inherits another doc's
   *  file (audit item 7, 2026-10-08). */
  setFileForUid(uid: string, file: { filename: string; handle: unknown | null; format: DocFormat | null }): void {
    const hit = this.findRecordByUid(uid);
    if (!hit) return;
    const { slot, rec } = hit;
    rec.host.filename = file.filename;
    // Save-As may have moved this doc to a new on-disk location;
    // re-sync the cross-window path claim so the new path is
    // owned by us and the old one is released.
    syncDocPathClaim(rec.host.handle, file.handle);
    rec.host.handle = file.handle;
    setViewDocPath(rec.view, typeof file.handle === 'string' ? file.handle : null);
    rec.host.format = file.format;
    if (slot.visible === rec) slot.refreshChipFilename();
    pushPaneDocInfo(rec.host.uid, rec.host.displayName);
    // Save As moved the doc (or gave a never-saved doc its first
    // path) — the snapshot's paths are now out of date.
    this.reportWorkspace();
  }

  /** Journal every DocRecord across every slot's stack. Called by
   *  the mode-switch flow before reloading so the post-reload
   *  startup-recovery can rebuild the workspace in the new layout.
   *  Cancels each record's pending debounced timer first so the
   *  explicit write we're about to fire isn't shadowed by a
   *  redundant timer-driven write a few hundred ms later. Returns
   *  each journaled doc's uid + pre-switch dirty state — the
   *  mode-switch marker scopes the post-reload reopen to exactly
   *  this list. */
  async journalAll(): Promise<Array<{ uid: string; dirty: boolean }>> {
    const tasks: Promise<boolean>[] = [];
    const docs: Array<{ uid: string; dirty: boolean }> = [];
    for (const id of SLOT_IDS) {
      for (const rec of this.slots[id].stack) {
        // One journal and one reopen per document, however many views.
        if (!representsDocument(rec)) continue;
        rec.host.journal.cancel();
        tasks.push(runJournalForRecord(rec));
        docs.push({ uid: rec.host.uid, dirty: rec.host.dirty });
      }
    }
    const results = await Promise.all(tasks);
    const failed = results.map((ok, i) => (ok ? null : docs[i]!)).filter((d): d is { uid: string; dirty: boolean } => d !== null);
    if (failed.length > 0) {
      // Abort the switch (caller reverts + alerts) rather than reload with
      // a doc that would silently not come back.
      throw new Error(`${failed.length} document${failed.length === 1 ? '' : 's'} could not be journaled`);
    }
    return docs;
  }

  /** Load a recovered doc into the workspace. Picks the first
   *  empty slot; if all three slots have docs already, stacks the
   *  recovered doc into the focused (or first) slot. Reuses the
   *  journal's uid so the recovered doc continues to crash-recover
   *  under the same slot. */
  private findRecordByHandle(handle: string): { slot: Slot; record: DocRecord } | null {
    for (const id of SLOT_IDS) {
      const slot = this.slots[id];
      const record = slot.stack.find((r) => r.host.handle === handle);
      if (record) return { slot, record };
    }
    return null;
  }

  /** Pill action "Keep their changes" for the pane holding `handle`:
   *  replace the record with a fresh read of the file, discarding unsaved
   *  edits (the option's caption says so; no separate confirmation). The
   *  old record is closed clean (releasing its path claim); the new one
   *  registers the path and so adopts the fresh read as its baseline. */
  async reloadFromDisk(handle: string): Promise<void> {
    const found = this.findRecordByHandle(handle);
    if (!found) return;
    const { slot, record } = found;
    const electron = getElectronHost();
    if (!electron) return;
    const file = await electron.readFileAtPath(handle);
    if (!file) {
      showToast("Couldn't reload — the file is no longer readable at its location.");
      return;
    }
    let parsed: { doc: PMNode; threads: import('./comments-plugin.js').Thread[]; docId: string | null };
    try {
      const bytes = await maybeDecryptForOpen(file.bytes, file.name);
      parsed = file.format === 'docx' ? await openDocxOffThread(bytes) : parseNative(bytes);
    } catch (err) {
      if (err instanceof OpenCancelledError) return;
      showToast(`Reload failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    const group = record.group;
    if (group) {
      // Several views: the DOCUMENT is replaced under them. Every view
      // stays open where it is and shows the file's content; the undo
      // history starts over, as it does for a single view (a fresh
      // record). Discarding unsaved edits is the option's stated effect.
      const uid = record.host.uid;
      let fresh = EditorState.create({ doc: parsed.doc, schema, plugins: buildEditorPlugins(uid) });
      if (parsed.threads.length > 0) fresh = fresh.apply(loadThreads(fresh, parsed.threads));
      const links = linkedViewsFor(group.records[0]!, fresh);
      for (const r of group.records) group.links.detach(r.port);
      group.links = links;
      for (const r of group.records) {
        r.view.updateState(links.viewState(buildEditorPlugins(uid, { history: false }), () => r.port));
        links.attach(r.port);
        flushHeavyUpdateNow(r);
      }
      record.host.docId = parsed.docId;
      record.host.resetClean();
      record.host.journal.cancel();
      record.host.autosave.cancel();
      void record.host.journal.settled().then(() => clearJournalForRecord(record.anchor.record));
      // Same handle as before, so nothing re-registered: claim the fresh
      // read as the changed-on-disk baseline explicitly.
      if (typeof file.handle === 'string') await registerDocPath(file.handle);
      noteReloaded(file.handle);
      const focused = this.focusedSlot?.visible;
      if (focused) setActiveView(focused.view);
      return;
    }
    record.host.setDirty(false); // discarding is the option's stated effect: close without prompting
    await slot.closeRecord(record);
    const fresh = buildDocRecord(file.name, parsed.doc, slot, {
      handle: file.handle,
      format: file.format,
      docId: parsed.docId,
      threads: parsed.threads,
    });
    slot.push(fresh);
    this.focusSlot(slot);
    noteReloaded(file.handle);
  }

  async onRecoveredDoc(entry: {
    uid: string;
    filename: string;
    handle: unknown;
    format: DocFormat | null;
    docId: string | null;
    doc: PMNode;
    threads: import('./comments-plugin.js').Thread[];
    dirty: boolean;
  }): Promise<void> {
    // Pick the first empty slot; otherwise fall back to the
    // currently-focused slot or slot1.
    let target: SlotId = 'slot1';
    for (const id of SLOT_IDS) {
      if (this.slots[id].stack.length === 0) {
        target = id;
        break;
      }
      if (id === SLOT_IDS[SLOT_IDS.length - 1]) {
        target = this.focusedSlot?.id ?? 'slot1';
      }
    }
    const slot = this.slots[target];
    const record = buildDocRecord(entry.filename, entry.doc, slot, {
      handle: entry.handle,
      format: entry.format,
      uid: entry.uid,
      docId: entry.docId,
      threads: entry.threads,
    });
    // Crash recovery restores content that wasn't successfully
    // saved, so it arrives dirty (close-X prompts until the user
    // saves). A mode-switch reopen of a doc that was CLEAN before
    // the switch arrives clean — its on-disk file already matches.
    record.host.setDirty(entry.dirty);
    slot.push(record);
    // Same focus-after-mount as every other slot-populating path
    // (2026-07-27 focus audit) — this one runs on crash recovery AND
    // every mode-switch reload, so a missing focus here made the
    // whole workspace keyboard-dead after switching modes until a
    // click landed on a text line. Recovery restores several docs in
    // sequence; each push re-focuses, leaving focus on the last one,
    // which matches the visible end state (last pushed doc is
    // focused-slot). Hidden-pane guard: focus follows visibility.
    if (!slot.paneEl.hidden) record.view.focus();
  }

  /** A slot's stack just became empty. If it was the expanded
   *  slot, drop expand mode — no doc to expand any more. */
  notifySlotEmptied(slot: Slot): void {
    if (this.expandedSlot === slot) this.setExpandedSlot(null);
  }

  /** A slot's stack just got a fresh doc. If we're in expand mode
   *  and a *different* slot is expanded, keep this newcomer hidden
   *  for now (the user can pop back to multi-pane to see it). If
   *  the populated slot is the expanded one (or if expand mode is
   *  off), show it. */
  notifySlotPopulated(slot: Slot): void {
    // A doc landing in any slot ends the empty-workspace state — the
    // home screen (shown at empty boot / after the last close) yields
    // to the workspace. No-op when home isn't up.
    homeScreen.hide();
    // A doc sent or opened into a hidden slot brings the slot back —
    // the user just asked to put something there.
    slot.paneHidden = false;
    slot.paneEl.hidden = !this.slotShown(slot);
    // Section visibility (honouring navHidden + expand mode) is owned
    // by reconcileNavRail.
    this.reconcileNavRail();
    this.refreshLayout();
  }

  /** Handle a slot becoming empty — if it had focus, transfer to
   *  the next active slot (or clear focus). */
  handleSlotEmptied(slot: Slot): void {
    // Workspace fully empty → land on the home screen rather than a
    // blank window (parity with single-pane's close-to-home). Checked
    // BEFORE the focus bookkeeping: that path early-returns when the
    // emptied slot wasn't the focused one, and the last doc can close
    // from an unfocused slot (clean-doc ✕ needs no focus first).
    if (!this.arranging && !SLOT_IDS.some((id) => this.slots[id].stack.length > 0)) {
      homeScreen.show();
    }
    // While any slot holds docs, at least one slot is shown. hideSlot
    // refuses the last shown slot, but closing the docs in the shown
    // slots can empty every one of them and leave only hidden slots —
    // a workspace with docs and nothing on screen, and nothing focused
    // for Mod-W to act on (field bug 2026-09-25). Bring the hidden
    // slots back, as Reveal All Slots would, before the focus hand-off
    // below looks for a pane.
    if (!SLOT_IDS.some((id) => this.slotShown(this.slots[id]))) this.revealAllSlots();
    if (this.focusedSlot !== slot) return;
    this.focusedSlot = null;
    // Clear the emptied pane's highlight NOW: focusSlot's stamp-all
    // covers the transfer case below, but when no slot remains (or
    // the next slot is hidden and refuses focus) nothing else would
    // remove it — the stale-class leak behind the "both panes look
    // focused" field bug (2026-07-28).
    slot.paneEl.classList.remove('pmd-pane-focused');
    for (const id of SLOT_IDS) {
      if (this.slotShown(this.slots[id])) {
        this.focusSlot(this.slots[id]);
        return;
      }
    }
    setActiveView(null);
    // No focused doc left — tear down the scroll listener so the
    // closed pane's body doesn't keep ferrying events, and render
    // the column once more so it shows the no-view state (empty).
    this.detachFocusedScrollSync();
    commentsColumn?.render();
  }

  /** Ask the host for a file and load it straight into the named
   *  slot — no slot picker, since the user explicitly clicked that
   *  slot's Open button. */
  async openFileIntoSlot(target: SlotId): Promise<void> {
    const host = getHost();
    let opened: OpenedFile[];
    try {
      if (settings.get('openMultipleFiles') && host.openFiles) {
        opened = await host.openFiles();
      } else {
        const one = await host.openFile();
        opened = one ? [one] : [];
      }
    } catch (err) {
      console.error('Open failed:', err);
      void alertDialog(`Failed to open: ${err instanceof Error ? err.message : err}`);
      return;
    }
    if (opened.length === 1) {
      const file = opened[0]!;
      // Cross-window duplicate-open guard. Runs BEFORE the within-window
      // check so a duplicate held by another window jumps focus there
      // (Electron) or is refused (web) rather than landing on this
      // window's existing copy if any.
      if (file.handle != null && (await isFileOpenInAnotherWindow(file.handle))) {
        showToast(`"${file.name}" is already open in another window.`);
        return;
      }
      if (await this.surfaceDuplicateIfOpen(file)) return;
      await this.loadOpenedIntoSlot(file, target);
      return;
    }
    const fresh: OpenedFile[] = [];
    for (const file of opened) {
      if (file.handle != null && (await isFileOpenInAnotherWindow(file.handle))) {
        showToast(`"${file.name}" is already open in another window.`);
        continue;
      }
      fresh.push(file);
    }
    await this.loadBatchIntoSlot(fresh, target);
  }

  /** Called from the ribbon's Open button via `enableMultiDocMode`'s
   *  `onFileOpen` callback. The shell shows the inline slot picker
   *  before loading, since the user didn't pre-choose a destination. */
  async onFileOpen(opened: OpenedFile): Promise<void> {
    if (await this.surfaceDuplicateIfOpen(opened)) return;
    const choice = await this.promptForSlot(opened.name);
    if (!choice) return;
    await this.loadOpenedIntoSlot(opened, choice);
  }

  /** Several files from one Open dialog (the caller has already run the
   *  cross-window guard). One slot picker for the whole batch; every
   *  file lands in that slot's stack, so Ctrl-Tab cycles them. */
  async onFilesOpen(files: OpenedFile[]): Promise<void> {
    if (files.length === 1) {
      await this.onFileOpen(files[0]!);
      return;
    }
    const choice = await this.promptForSlot(`${files.length} files`);
    if (!choice) return;
    await this.loadBatchIntoSlot(files, choice);
  }

  /** Load a batch into one slot, in dialog order. A file already open in
   *  this window is skipped with a toast, and one that fails to load is
   *  reported without stopping the rest. A damaged .cmir gets the same
   *  repair offer a single open gives it, once the rest are in. */
  private async loadBatchIntoSlot(files: OpenedFile[], target: SlotId): Promise<void> {
    const damaged: OpenedFile[] = [];
    for (const file of files) {
      if (await this.findOpenRecordByHandle(file.handle ?? null)) {
        showToast(`"${file.name}" is already open.`);
        continue;
      }
      try {
        await this.loadOpenedIntoSlot(file, target);
      } catch (err) {
        if (err instanceof NativeDamagedError) {
          damaged.push(file);
          continue;
        }
        console.error('Open failed for', file.name, err);
        showToast(`Couldn't open "${file.name}": ${err instanceof Error ? err.message : err}`);
      }
    }
    // Consent-first repair offer (repaired copy, no file handle), the
    // same one the single-file path gives — after the batch, so one bad
    // file never holds up the others.
    for (const file of damaged) await offerDamagedSalvage(file.name, file.bytes);
  }

  /** Flashcard review's "Show in context": reveal the card's source in a
   *  slot of this window, scrolled to the anchored text. If the doc is
   *  already open in a slot, focus + scroll it (no reload). Otherwise
   *  load it into the first empty slot — or slot 1 when all three are
   *  occupied — without prompting (the user picked "show in context", not
   *  "open"), then scroll once it mounts. */
  async showInContext(req: ShowInContextRequest): Promise<void> {
    const existing = await this.findOpenRecordByHandle(req.path);
    if (existing) {
      existing.slot.showRecord(existing.record);
      this.focusSlot(existing.slot);
      const record = existing.record;
      requestAnimationFrame(() => scrollRecordToDescriptor(record, req.descriptor, req.name));
      return;
    }
    const electron = getElectronHost();
    if (!electron) return;
    let file: Awaited<ReturnType<typeof electron.readFileAtPath>>;
    try {
      file = await electron.readFileAtPath(req.path);
    } catch {
      file = null;
    }
    if (!file) {
      showToast(`Couldn't open "${req.name}" — file moved or deleted.`);
      return;
    }
    const target =
      SLOT_IDS.find((id) => this.slots[id].stack.length === 0) ?? 'slot1';
    await this.loadOpenedIntoSlot(
      { name: file.name, bytes: file.bytes, handle: file.handle },
      target,
    );
    const record = this.slots[target].visible;
    if (record) {
      requestAnimationFrame(() => scrollRecordToDescriptor(record, req.descriptor, req.name));
    }
  }

  /** Reopen a saved workspace into this window's slots. Each doc is
   *  read straight from its recorded path — no picker — and lands in
   *  the slot it was saved from; docs saved in single-doc mode (no
   *  slot) fill slot1 → slot2 → slot3 in turn. Docs already open here
   *  or held by another window are skipped rather than duplicated,
   *  and a file that moved or was deleted is skipped with a toast.
   *  Resolves with the number of docs actually opened. */
  async restoreWorkspaceDocs(
    docs: Array<{ path: string; filename: string; slot: SlotId | null }>,
  ): Promise<number> {
    const electron = getElectronHost();
    if (!electron) return 0;
    let opened = 0;
    let missing = 0;
    let nextSlot = 0;
    for (const doc of docs) {
      if (await this.findOpenRecordByHandle(doc.path)) continue;
      if (await isFileOpenInAnotherWindow(doc.path)) continue;
      let file: Awaited<ReturnType<typeof electron.readFileAtPath>>;
      try {
        file = await electron.readFileAtPath(doc.path);
      } catch {
        file = null;
      }
      if (!file) {
        missing += 1;
        continue;
      }
      const target = doc.slot ?? SLOT_IDS[nextSlot % SLOT_IDS.length]!;
      nextSlot += 1;
      try {
        await this.loadOpenedIntoSlot(
          { name: file.name, bytes: file.bytes, handle: file.handle },
          target,
        );
        opened += 1;
      } catch (err) {
        console.error(`Reopening "${doc.filename}" failed:`, err);
        missing += 1;
      }
    }
    if (missing > 0) {
      showToast(
        missing === 1
          ? "1 document couldn't be reopened — it may have moved or been deleted."
          : `${missing} documents couldn't be reopened — they may have moved or been deleted.`,
      );
    }
    return opened;
  }

  /** Duplicate-open guard: if `opened` is already loaded in the
   *  workspace, focus + show the existing copy, toast the user,
   *  and return true so the caller can short-circuit. The shell
   *  doesn't currently support having multiple copies of the same
   *  doc open. */
  private async surfaceDuplicateIfOpen(opened: OpenedFile): Promise<boolean> {
    const existing = await this.findOpenRecordByHandle(opened.handle ?? null);
    if (!existing) return false;
    existing.slot.showRecord(existing.record);
    this.focusSlot(existing.slot);
    showToast(`"${opened.name}" is already open.`);
    return true;
  }

  /** Show the inline "Send to slot…" picker; resolves with the
   *  chosen slot, or null if the user cancels. */
  private promptForSlot(filename: string): Promise<SlotId | null> {
    return new Promise((resolve) => {
      // Register on the shared overlay stack so background number-key
      // handlers stand down — without this, picking a slot with '1'/'2'/
      // '3' over the home screen ALSO fired the matching home action
      // (isAnyOverlayOpen() saw no overlay).
      const overlayToken = pushOverlay();
      // Deterministic focus story (2026-07-27 focus audit: this was
      // the ONE overlay dialog with no focus arming, and Electron's
      // async focus restoration on dialog teardown has twice before
      // landed AFTER a renderer-side .focus() — the prime suspect for
      // the intermittent "new doc ignores styling" repro). Focus moves
      // INTO the dialog on open and is restored synchronously on
      // close, BEFORE the caller's own view.focus() runs — so the
      // caller's focus always wins the ordering.
      const restoreFocus = captureFocusForDialog();
      const overlay = document.createElement('div');
      overlay.className = 'pmd-route-overlay';
      // Single resolution path for all four ways out (slot click,
      // Cancel, Escape, digit key) so the document-level keydown
      // listener always detaches — a mouse-completed pick must not
      // leave a stale handler that eats the next typed '1'/'2'/'3'.
      let removeKeys = (): void => {};
      const finish = (choice: SlotId | null): void => {
        popOverlay(overlayToken);
        removeKeys();
        overlay.remove();
        restoreFocus();
        resolve(choice);
      };
      const dialog = document.createElement('div');
      dialog.className = 'pmd-route-dialog';
      const header = document.createElement('div');
      header.className = 'pmd-route-header';
      header.textContent = `Open ${filename} into…`;
      dialog.appendChild(header);
      const row = document.createElement('div');
      row.className = 'pmd-route-buttons';
      for (const id of SLOT_IDS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pmd-route-btn';
        const slot = this.slots[id];
        const stackLabel =
          slot.stack.length === 0
            ? '(empty)'
            : `${slot.visible ? recordLabel(slot.visible) : ''}${slot.stack.length > 1 ? ` (+${slot.stack.length - 1})` : ''}`;
        // Built from nodes, not innerHTML: the label carries a filename,
        // which on macOS / Linux may contain markup.
        const strong = document.createElement('strong');
        strong.textContent = id.replace('slot', 'Slot ');
        const label = document.createElement('span');
        label.textContent = stackLabel;
        btn.replaceChildren(strong, document.createElement('br'), label);
        btn.addEventListener('click', () => finish(id));
        row.appendChild(btn);
      }
      dialog.appendChild(row);
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'pmd-route-cancel';
      cancel.textContent = 'Cancel';
      cancel.addEventListener('click', () => finish(null));
      dialog.appendChild(cancel);
      overlay.appendChild(dialog);
      document.body.appendChild(overlay);
      // Esc cancels; 1 / 2 / 3 pick the corresponding slot. Skips
      // chords with modifiers so e.g. Ctrl+1 keeps its slot-focus
      // meaning even if a picker is open.
      // Capture-phase + swallow (see installModalKeys): the picker
      // opens over a focused editor on every multi-pane open, so a
      // bubble-phase listener let unhandled keys — Enter especially —
      // reach ProseMirror and edit the doc underneath.
      removeKeys = installModalKeys(dialog, overlayToken, (e) => {
        if (e.key === 'Escape') {
          finish(null);
          return true;
        }
        if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
        let idx = -1;
        if (e.key === '1') idx = 0;
        else if (e.key === '2') idx = 1;
        else if (e.key === '3') idx = 2;
        if (idx >= 0) {
          finish(SLOT_IDS[idx]!);
          return true;
        }
        return false;
      });
      armDialogFocus(dialog, 'dialog', `Open ${filename} into a slot`);
    });
  }

  /** Parse + import + mount the host-provided OpenedFile into the
   *  given slot. Detects format from the filename extension and
   *  routes to the right parser. */
  private async loadOpenedIntoSlot(opened: OpenedFile, target: SlotId): Promise<void> {
    // Duplicate-open guard runs in the entry points
    // (`onFileOpen` + `openFileIntoSlot`) BEFORE the slot picker
    // shows, so we don't pester the user with a slot prompt for a
    // doc they already have open.
    const format = formatFromFilename(opened.name) ?? 'docx';
    // Genuinely-empty file (stat size 0): load as a blank document —
    // same substitution the single-pane funnel does in resolveOpenedFile
    // (the slot-Open button reaches here without passing through it).
    if (opensAsBlank(opened)) {
      opened = {
        ...opened,
        bytes: await blankDocumentBytes(format, makeBlankDoc(), {
          defaultFont: settings.get('bodyFont'),
        }),
      };
    }
    // Password-protected .docx (a compound file, not a zip) → prompt +
    // decrypt to real .docx bytes before parsing; passes through
    // otherwise. Cancel aborts silently; an unsupported scheme shows
    // its own message.
    let openBytes: Uint8Array;
    try {
      openBytes = await maybeDecryptForOpen(opened.bytes, opened.name);
    } catch (err) {
      if (err instanceof OpenCancelledError) return;
      void alertDialog(err instanceof Error ? err.message : String(err));
      return;
    }
    let doc: PMNode;
    let threads: Thread[];
    let docId: string | null;
    // Pick the PARSER by sniffing the bytes, not the filename/format — a
    // recovered .cmir-journal or a mode-switch respawn carries native cmir bytes
    // under a docx name/format. A .docx is a 'PK' zip; cmir never is. (`format`
    // above stays the SAVE format.)
    const isDocxBytes =
      openBytes.length >= 2 && openBytes[0] === 0x50 && openBytes[1] === 0x4b;
    if (!isDocxBytes) {
      ({ doc, threads, docId } = parseNative(openBytes));
    } else {
      ({ doc, threads, docId } = await openDocxOffThread(openBytes));
    }
    const slot = this.slots[target];
    // With the setting on, an Untitled doc nobody has touched gives up its
    // place to the file (VS Code / Sublime behavior), rather than staying
    // stacked under it.
    const replaced =
      settings.get('openReplacesUntitled') && slot.visible && isReplaceableUntitled(slot.visible)
        ? slot.visible
        : null;
    const record = buildDocRecord(opened.name, doc, slot, {
      handle: opened.handle ?? null,
      format,
      docId,
      threads,
    });
    slot.push(record);
    this.maybeAutoMarkSpeech(record, target);
    // Now hidden and clean, so this closes without a prompt.
    if (replaced) await slot.closeRecord(replaced);
    // Open-from-disk rejoin gate (same as the single-doc open path):
    // a file with a resumable session offers rejoin-or-leave instead
    // of silently diverging.
    void checkSessionRejoinForOpenedDoc(docId ?? null, record.host.uid);
    // Multi-pane opens are recents too — this is the one funnel every
    // slot open passes through (Open dialog, palette, drag-drop, OS
    // association, spawn payloads, show-in-context). String-handle only:
    // recovered journals and mode-switch respawns of unsaved docs have
    // no reopenable path, and recording them would render dead rows
    // (mirrors the single-doc mount's recordAsRecent guard). The home
    // screen never mounts in this window; the entry surfaces in other
    // windows' home screens and on the next launch.
    if (typeof opened.handle === 'string') {
      recordRecent({ handle: opened.handle, filename: opened.name, format });
    }
    // DOM focus into the just-opened doc so keyboard chords work with
    // no extra click (2026-07-27 focus audit: this path never focused
    // — push only moves the bookkeeping). Skipped for a pane hidden
    // behind an expanded slot: focus follows visibility.
    if (!slot.paneEl.hidden) record.view.focus();
  }

  /** Look for an already-open DocRecord whose on-disk handle
   *  matches `handle`. Used by the duplicate-open guard. Returns
   *  the slot + record so the caller can re-focus the existing
   *  copy. Null when `handle` is null (never-saved doc) or no
   *  match — never-saved docs aren't deduped (we have no identity
   *  for them yet). */
  private async findOpenRecordByHandle(
    handle: unknown,
  ): Promise<{ slot: Slot; record: DocRecord } | null> {
    if (handle == null) return null;
    for (const id of SLOT_IDS) {
      const slot = this.slots[id];
      for (const record of slot.stack) {
        if (await isSameOpenHandle(record.host.handle, handle)) {
          return { slot, record };
        }
      }
    }
    return null;
  }

  /** Opt-in (off by default): the first doc to land in the speech-side
   *  slot while no speech doc is marked becomes the speech doc. Called
   *  from the open and New paths only, so Arrange Windows and moving a
   *  doc between slots never mark anything. */
  private maybeAutoMarkSpeech(record: DocRecord, target: SlotId): void {
    if (!settings.get('autoMarkSpeechSlotDoc')) return;
    if (target !== slotPlanForSpeech(settings.get('arrangeSpeechSide')).speechSlot) return;
    const resolver = getSpeechDocResolver();
    if (resolver.getSpeechView()) return;
    resolver.setSpeech(record.view);
    this.refreshSpeechChips();
  }

  /** Create an empty doc; prompt for slot. Used by the ribbon's
   *  "New doc" button. */
  async createNewDoc(): Promise<void> {
    const target = await this.promptForSlot('Untitled');
    if (!target) return;
    const doc = makeBlankDoc();
    const slot = this.slots[target];
    const record = buildDocRecord('Untitled', doc, slot, {
      handle: null,
      format: null,
    });
    slot.push(record);
    this.maybeAutoMarkSpeech(record, target);
    // Caret into the empty paragraph + focus, so typing (or arming a
    // style for typing) works immediately with no extra click. Every
    // other slot-populating path focuses too — UNLESS the target pane
    // is hidden behind an expanded slot: the expanded pane keeps the
    // keyboard (focus follows visibility; see focusSlot). A focus()
    // into a hidden subtree would silently no-op anyway.
    const tr = record.view.state.tr.setSelection(Selection.atEnd(record.view.state.doc));
    record.view.dispatch(tr);
    if (!slot.paneEl.hidden) record.view.focus();
  }

  /** Create a fresh unsaved doc to hold a joining/resuming co-editing
   *  session: slot picker first, record after. Returns the new record's
   *  uid, or null when the user cancels the picker. The caller registers
   *  the session under this uid and refreshes plugins — the Loro binding
   *  then replaces the blank content with the session's CRDT state. */
  async createSessionDocIntoSlot(): Promise<string | null> {
    const target = await this.promptForSlot('collaboration session');
    if (!target) return null;
    const doc = makeBlankDoc();
    const slot = this.slots[target];
    const record = buildDocRecord('Session', doc, slot, {
      handle: null,
      format: null,
    });
    slot.push(record);
    // Focus-after-mount, like every slot-populating path (2026-07-27
    // focus audit). The Loro binding replaces the blank content right
    // after; focus survives a state replace. Hidden-pane guard: focus
    // follows visibility.
    if (!slot.paneEl.hidden) record.view.focus();
    return record.host.uid;
  }

  /** Rename the open doc with `uid`, wherever it lives (any pane, any
   *  stack depth). The collab seams name a joined session doc by the
   *  host-published title, and by the time that title arrives focus may
   *  have moved — so this targets the record by uid, not the focused one
   *  (mirrors setFocusedFilename otherwise). */
  setFilenameForUid(uid: string, name: string): void {
    for (const id of SLOT_IDS) {
      const slot = this.slots[id];
      for (const rec of slot.stack) {
        if (rec.host.uid !== uid) continue;
        // A SAVED record keeps its on-disk name — the collab title
        // adoption must not rename a doc the user already saved.
        if (rec.host.handle != null) return;
        rec.host.filename = name;
        // Repaints from the slot's VISIBLE record — correct whether or
        // not that is the renamed one.
        slot.refreshChipFilename();
        pushPaneDocInfo(rec.host.uid, rec.host.displayName);
        return;
      }
    }
  }

  /** Create a new speech document and mark it as the active speech
   *  doc. Verbatim parallels: `Paperless.NewSpeech` prompts for a
   *  round name ("1NC", "2AC vs Hogwarts", etc.); we do the same
   *  via a simple `prompt()` plus the standard slot picker. The
   *  fresh doc auto-registers as the speech doc — that's the
   *  whole point of `NewSpeech` (vs the generic `New doc`). */
  async createNewSpeechDocument(): Promise<void> {
    // Electron disables window.prompt(); route through the in-
    // renderer modal so the desktop edition works too.
    const speechName = await promptForText({
      message: 'Which speech? (e.g. 1NC, 2AC Round 3 vs Hogwarts)',
      placeholder: '1NC',
      okLabel: 'Create',
    });
    if (!speechName) return;
    const trimmed = speechName;
    // Optionally skip the picker: the speech-side slot is where Arrange
    // Windows would put this doc anyway.
    const target = settings.get('newSpeechDocInSpeechSlot')
      ? slotPlanForSpeech(settings.get('arrangeSpeechSide')).speechSlot
      : await this.promptForSlot(`Speech ${trimmed}`);
    if (!target) return;
    const format = settings.get('defaultSpeechDocFormat');
    const filename = formatSpeechFilename(trimmed, format);
    const includePocket = settings.get('includeSpeechDocPocket');
    // With pocket: Pocket heading carrying the filename (sans
    // extension) + trailing paragraph — Verbatim parity, the F4
    // row reads e.g. "Speech 2AC 5-15 12-30AM". Without: a fully
    // blank doc (one paragraph) for users who'd rather title
    // inline.
    const doc = includePocket
      ? makeSpeechBlankDoc(filename.replace(/\.(cmir|docx)$/i, ''))
      : makeBlankDoc();
    const slot = this.slots[target];
    // Format follows the user's `defaultSpeechDocFormat` setting —
    // `.docx` (Verbatim parity) by default, `.cmir` for autosave-
    // eligible speech docs. The user can still Save As to flip
    // format later.
    const record = buildDocRecord(filename, doc, slot, {
      handle: null,
      format,
    });
    slot.push(record);
    // `slot.push` focused the new view. Cursor placement:
    //   - With pocket: drop into the trailing paragraph so the
    //     first ` press inserts BELOW the pocket rather than
    //     inside it. Position math: pocket node occupies
    //     [0, pocket.nodeSize); paragraph cursor lives at
    //     pocket.nodeSize + 1.
    //   - Without pocket: position 1 (inside the only paragraph)
    //     is the natural cursor spot.
    const cursorPos = includePocket ? doc.firstChild!.nodeSize + 1 : 1;
    const tr = record.view.state.tr.setSelection(
      TextSelection.create(record.view.state.doc, cursorPos),
    );
    record.view.dispatch(tr);
    // Same visibility guard as createNewDoc: an expand-obscured pane
    // never takes the keyboard.
    if (!slot.paneEl.hidden) record.view.focus();
    // Mark as the speech doc. The registry hook fires the
    // resolver subscription, which refreshes chrome (the 📌
    // button's aria-pressed + the slot's chip).
    getSpeechDocResolver().setSpeech(record.view);
    this.refreshSpeechChips();
  }

  /** Toggle the focused pane's speech-doc designation. If the
   *  focused doc IS already the speech doc, clear the designation.
   *  Otherwise mark it (replacing any previous). No-op if no pane
   *  is focused. */
  /** Arrange Windows, three-pane edition: the speech doc into the slot
   *  on `side`, every other document stacked into the middle slot (the
   *  one that was showing stays on top), the far slot emptied, and the
   *  width divided by `speechPct`. Returns false when there is nothing
   *  to arrange. Without a marked speech doc everything stacks into the
   *  docs slot and the split still applies (the speech slot stays
   *  empty), mirroring the single-doc command's "no speech doc" case. */
  arrangeForSpeech(side: 'left' | 'right', speechPct: number): boolean {
    const plan = slotPlanForSpeech(side);
    const all: DocRecord[] = SLOT_IDS.flatMap((id) => this.slots[id].stack);
    if (all.length === 0) return false;
    if (this.expandedSlot) this.toggleExpanded(this.expandedSlot);
    // Arranging lays out every doc; a hidden slot would strand its docs
    // off screen.
    this.revealAllSlots();
    const speechView = getSpeechDocResolver().getSpeechView();
    const speechRec = all.find((r) => r.view === speechView) ?? null;
    const onTop = this.focusedSlot?.visible ?? null;
    this.arranging = true;
    try {
      // Docs first, the one that was showing last so it ends up visible.
      const docs = all.filter((r) => r !== speechRec);
      docs.sort((a, b) => (a === onTop ? 1 : b === onTop ? -1 : 0));
      for (const rec of docs) this.moveRecordToSlot(rec, this.slots[plan.docsSlot]);
      if (speechRec) this.moveRecordToSlot(speechRec, this.slots[plan.speechSlot]);
    } finally {
      this.arranging = false;
    }
    this.arrangedSplit = { speechSlot: plan.speechSlot, docsSlot: plan.docsSlot, speechPct };
    this.applyArrangedSplit();
    this.refreshLayout();
    const focusRec = onTop && onTop !== speechRec ? onTop : (this.slots[plan.docsSlot].visible ?? speechRec);
    if (focusRec) {
      focusRec.owner.showRecord(focusRec);
      this.focusSlot(focusRec.owner);
      focusRec.view.focus();
    }
    return true;
  }

  /** Hand `rec` from wherever it lives to `target` (no-op if already
   *  there). Goes through the same release/push pair send-to-slot uses. */
  private moveRecordToSlot(rec: DocRecord, target: Slot): void {
    const from = rec.owner;
    if (from === target) return;
    from.showRecord(rec);
    const released = from.releaseVisible();
    if (released) target.push(released);
  }

  private applyArrangedSplit(): void {
    if (!this.arrangedSplit) return;
    const { speechSlot, docsSlot, speechPct } = this.arrangedSplit;
    const pct = Math.min(90, Math.max(10, Math.round(speechPct)));
    for (const id of SLOT_IDS) this.slots[id].paneEl.style.flex = '';
    this.slots[speechSlot].paneEl.style.flex = `0 0 ${pct}%`;
    this.slots[docsSlot].paneEl.style.flex = `0 0 ${100 - pct}%`;
  }

  private clearArrangedSplit(): void {
    this.arrangedSplit = null;
    for (const id of SLOT_IDS) this.slots[id].paneEl.style.flex = '';
  }

  markFocusedAsSpeech(): void {
    const rec = this.focusedSlot?.visible;
    if (!rec) return;
    const resolver = getSpeechDocResolver();
    const isSpeechView = resolver.getSpeechView() === rec.view;
    // One of several views: pinning THIS view makes it the one speech
    // sends land in (the document may already be the speech doc through
    // another of its views — then the target moves here).
    if (!isSpeechView && rec.group) makeSpeechView(rec);
    resolver.setSpeech(isSpeechView ? null : rec.view);
    this.refreshSpeechChips();
  }

  /** Send the focused slot's selection (or enclosing card / heading
   *  when no selection) to the cross-window dropzone shelf.
   *  Mirrors `sendToSpeech`'s source-resolution; the destination
   *  is the shelf, broadcast via `dropzoneStore`. */
  sendToDropzone(): void {
    const sourceRec = this.focusedSlot?.visible;
    if (!sourceRec) return;
    void sendViewToDropzone(sourceRec.view);
  }

  /** Send the focused pane's cursor card (or selection) to the starred
   *  recipient/group. Mirrors `sendToDropzone`, routed to the relay. */
  sendToStarred(): void {
    const sourceRec = this.focusedSlot?.visible;
    if (!sourceRec) return;
    void sendViewToStarred(sourceRec.view);
  }

  /** Send to Recipient for the focused pane (picker, then the same
   *  source as sendToStarred). */
  sendToRecipient(): void {
    const sourceRec = this.focusedSlot?.visible;
    if (!sourceRec) return;
    void sendViewToRecipient(sourceRec.view);
  }

  /** Send the focused pane's selection (or its enclosing heading-
   *  and-content range if the selection is empty) into the speech
   *  doc. `atEnd` controls the insertion point — true → after the
   *  doc-end, false → at the speech doc's current cursor. Verbatim:
   *  `Paperless.SendToSpeech PasteAtEnd:=true|false`. */
  sendToSpeech(atEnd: boolean): void {
    const sourceRec = this.focusedSlot?.visible;
    if (!sourceRec) return;
    const resolver = getSpeechDocResolver();
    const speechUid = resolver.getSpeechUid();
    // Locate the speech doc's slot + record so we can show it
    // BEFORE dispatching — the view might be BACKGROUND in its
    // slot's stack (user swapped to another record); dispatching
    // on a detached view leaves the changes invisible AND
    // uncatchable by Ctrl-Z because focus never transfers off the
    // source pane.
    const speechView = speechUid ? resolver.viewForUid(speechUid) : null;
    const located = speechView ? this.findRecordForView(speechView) : null;
    if (located && located.slot.visible?.view !== located.record.view) {
      located.slot.showRecord(located.record);
    }
    runSendToSpeech(sourceRec.view, atEnd, () => {
      // Post-insert: focus the destination slot and FLUSH its
      // debounced heavy update so the new headings and word count
      // show up immediately (flush, not just cancel — the timer
      // owes the word-count refresh). Nav-collapse-for-new-headings
      // is handled by the resolver's onSliceLanded hook (registered
      // in `buildDocRecord`), so it fires the same way for cross-
      // window receives.
      if (!located) return;
      this.focusSlot(located.slot);
      flushHeavyUpdateNow(located.record);
    });
  }

  /** Sync the visual speech indicator on every slot's chip with
   *  the registry's current state. Called whenever the speech
   *  designation changes or a slot's visible doc changes. */
  refreshSpeechChips(): void {
    const speechView = getSpeechDocResolver().getSpeechView();
    for (const id of SLOT_IDS) {
      const slot = this.slots[id];
      const isSpeech = !!speechView && slot.visible?.view === speechView;
      slot.paneEl.classList.toggle('pmd-pane-speech', isSpeech);
    }
  }
}


/** Speech-doc variant of `makeBlankDoc`. Same Pocket + trailing
 *  paragraph shape, but the Pocket carries the user-supplied
 *  speech name instead of "Untitled" so the F4 row at the top of
 *  the doc reads as a useful label ("1NC Round 3 vs Hogwarts"). */
function makeSpeechBlankDoc(title: string): PMNode {
  return schema.nodes['doc']!.createChecked(null, [
    schema.nodes['pocket']!.create({ id: newHeadingId() }, schema.text(title)),
    schema.nodes['paragraph']!.create(null),
  ]);
}

/** Single shell instance — multi-pane is a binary mode, so one is
 *  enough. */
let shell: MultiPaneShell | null = null;

/** Focus the slot at `idx` (0/1/2). No-op in single-doc mode, or
 *  when the target slot has no docs loaded. Used by the
 *  `focusSlotN` ribbon commands. */
export function focusSlotByIndex(idx: 0 | 1 | 2): void {
  if (!shell) return;
  shell.focusSlotByIndex(idx);
}

/** Send the focused slot's visible doc to the slot at `idx`
 *  (0/1/2). No-op when no slot is focused, when the focused slot
 *  has no visible doc, or when the target is the focused slot
 *  itself. Used by the `sendDocToSlotN` ribbon commands. */
export function sendVisibleToSlotByIndex(idx: 0 | 1 | 2): void {
  if (!shell) return;
  shell.sendVisibleToSlotByIndex(idx);
}

/** Re-publish the shell's open set to the workspace store. Called at
 *  boot right after the roll-over (which empties the live map) so this
 *  window's docs are represented again straight away. */
export function reportShellWorkspace(): void {
  shell?.reportWorkspace();
}

/** Reopen a saved workspace into the three-pane shell. No-op (0) in
 *  single-doc mode, where `index.ts` restores by spawning a window
 *  per doc instead. */
export async function restoreWorkspaceIntoSlots(
  docs: Array<{ path: string; filename: string; slot: SlotId | null }>,
): Promise<number> {
  if (!shell) return 0;
  return shell.restoreWorkspaceDocs(docs);
}

/** Toggle expand-mode on the focused slot. No-op when no slot is
 *  focused. Used by the `toggleSlotExpand` ribbon command. */
export function toggleFocusedSlotExpand(): void {
  if (!shell) return;
  shell.toggleFocusedSlotExpand();
}

/** Hide the focused slot / reveal every hidden slot. No-ops when the
 *  shell isn't active. Used by the `hideSlot` / `revealAllSlots` commands. */
export function hideFocusedSlot(): void {
  shell?.hideFocusedSlot();
}
export function revealAllSlots(): void {
  shell?.revealAllSlots();
}

/** Cycle the focused slot's visible doc forward (+1) / back (-1). No-op when
 *  the shell isn't active. Used by the `cycleDocNext` / `cycleDocPrev` commands. */
export function cycleFocusedSlotDoc(direction: 1 | -1): void {
  if (!shell) return;
  shell.cycleFocusedSlotDoc(direction);
}

/** Open / advance the focused slot's Ctrl-Tab doc switcher. No-op (false)
 *  when the shell isn't active. Used by the `switchWindow` command. */
export function stepFocusedSlotDocSwitcher(direction: 1 | -1): boolean {
  return shell?.stepDocSwitcher(direction) ?? false;
}

/** If the multi-pane shell is active AND the focused slot has a
 *  visible doc, close that doc (prompting for unsaved changes if
 *  needed). Returns true if it consumed the gesture, false if it
 *  did nothing (caller should fall through to its window-close
 *  default — used by the desktop Ctrl+W handler so a blank
 *  multi-pane window still closes on the second Ctrl+W press). */
export async function tryCloseVisibleInFocusedSlot(): Promise<boolean> {
  if (!shell) return false;
  return shell.tryCloseFocusedVisible();
}

/** Resolve `descriptor` against a record's doc and select + scroll its
 *  view to it (preciseScrollIntoView, like the nav-pane jump). Best-
 *  effort — toasts if the text can't be located, falls back to a caret,
 *  tolerates a not-yet-laid-out position. Call inside a rAF after a
 *  mount / pane switch so the DOM is measurable. */
function scrollRecordToDescriptor(
  record: DocRecord,
  descriptor: AnchorDescriptor,
  name: string,
): void {
  const v = record.view;
  const r = resolveDescriptor(v.state.doc, descriptor);
  if (!r) {
    showToast(`Opened "${name}", but couldn't locate the card's text — it may have changed.`);
    return;
  }
  try {
    v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, r.from, r.to)));
  } catch {
    try {
      v.dispatch(v.state.tr.setSelection(TextSelection.near(v.state.doc.resolve(r.from))));
    } catch {
      /* not selectable — still scroll below */
    }
  }
  try {
    const at = v.domAtPos(r.from);
    let node: Node | null = at.node ?? null;
    while (node && node.nodeType !== Node.ELEMENT_NODE) node = node.parentNode;
    if (node instanceof HTMLElement) preciseScrollIntoView(v, node, 'center');
  } catch {
    /* position detached / not laid out — ignore */
  }
  v.focus();
}

/** Build a fresh DocRecord — wraps the per-doc PM state, nav panel,
 *  editor drag surface, and DOM containers needed for slot mounting. */
function buildDocRecord(
  filename: string,
  doc: PMNode,
  slot: Slot,
  opts: {
    handle: unknown | null;
    format: DocFormat | null;
    uid?: string;
    /** Stable Learn doc id read from the opened/recovered file
     *  (null for a brand-new doc — minted on first save). */
    docId?: string | null;
    /** Threads from the parser (docx / cmir / crash-recovery
     *  journal). Dispatched into the comments plugin AFTER
     *  `record` is initialized — `dispatchTransaction` closes
     *  over `record`, so a load-threads dispatch earlier in this
     *  function would hit a temporal-dead-zone error. */
    threads?: Thread[];
    /** Build a further VIEW of a document that is already open
     *  (New Window), not a document of its own: it shares that
     *  document's host and identity, and its editor follows the
     *  group's shared state. */
    share?: { group: ViewGroup; from: DocRecord };
  },
): DocRecord {
  const editorEl = document.createElement('div');
  editorEl.className = 'pmd-pane-editor';
  // Open each pane's body at the configured default zoom, applied inline so it's
  // independent of the window var and the other panes.
  applyZoomToTarget(editorEl, settings.get('defaultZoomPct'));
  const navEl = document.createElement('div');
  navEl.className = 'pmd-pane-nav-host';
  /** Whether the burst of edits waiting on this pane's heavy update
   *  includes one from a co-editing partner (see the dispatch below). */
  let heavyBurstHasPartnerEdit = false;

  // Resolve this record's uid up front so the editor state can be built for it.
  // A session's collab binding attaches ONLY to its owning uid, so a pane opened
  // during someone else's session stays independent (no document fusion).
  const uid = opts.share?.from.host.uid ?? opts.uid ?? newDocUid();
  const state = opts.share
    ? opts.share.group.links.viewState(buildEditorPlugins(uid, { history: false }), () => record.port)
    : EditorState.create({
        doc,
        schema,
        plugins: buildEditorPlugins(uid),
      });

  // Per-pane EditorView. dispatchTransaction keeps the slot's word
  // count / chip / chrome in sync; if this pane is currently focused,
  // we also nudge the shared chrome (font-size chip etc.) via
  // `setActiveView` so the ribbon stays in sync as the cursor / doc
  // changes.
  // `mounted` guards against a transaction dispatched DURING construction:
  // a plugin that dispatches from its own `view()` setup (the highlight-
  // frequency mount scan is one) fires before `const view` is assigned, so
  // `dispatchTransaction` reading `view` would hit a temporal-dead-zone
  // ReferenceError. Drop those (the mount scan re-runs on the first real
  // edit / settings toggle); real transactions arrive after `mounted` flips.
  let mounted = false;
  const view: EditorView = new EditorView(editorEl, {
    state,
    nodeViews: editorNodeViews,
    // Browser's built-in spellcheck stays OFF — `editorSpellcheck` is
    // served by the custom viewport checker (viewport-spellcheck.ts).
    attributes: { spellcheck: 'false' },
    dispatchTransaction(tx) {
      if (!mounted) return;
      // Stamp collab metas (sync-origin on the Loro binding's remote
      // transactions) BEFORE apply, mirroring the single-doc dispatch.
      tagCollabTransaction(tx);
      // What the shared document sends this view is applied as is.
      const fromHost = isFromHost(tx);
      // Reject a user edit inside a region an AI op has leased; flash the
      // locked region. AI writes carry a bypass tag and pass through.
      if (!fromHost && coordinatorBlocks(view.state, tx)) {
        flashLockedLeases(view, tx);
        return;
      }
      // One of several views of its document: a change that concerns the
      // document is not applied here. It goes to the shared document,
      // which sends every view (this one included) what resulted.
      const links = record.group?.links;
      if (links && links.concerns(tx)) {
        links.forward(record.port, tx);
        return;
      }
      const prevState = view.state;
      const prevDiverged = transclusionDivergenceKey.getState(prevState)?.diverged;
      const next = view.state.apply(tx);
      view.updateState(next);
      // Re-arm the autosave + journal debounces on doc-changing
      // transactions. Autosave is per-record (each DocRecord owns
      // its own enabled flag + timer), so schedule the record's
      // own save, not the single-doc global path. No-ops when
      // autosave is off for this record. Also flip the dirty flag
      // so the pane's close-X knows there are unsaved changes to
      // prompt about.
      // Suppressed while the benchmark drives temporary edits (reverted from a
      // snapshot — must never reach disk or mark the record dirty).
      // (For a document with several views the group does this once per
      // change — see startViewGroup — not each view.)
      if (tx.docChanged && !isBenchmarkActive() && !record.group) {
        record.host.noteEdit();
        scheduleAutosaveForRecord(record);
        scheduleJournalForRecord(record);
      }
      // Keep the shared comments column in sync — same updates the
      // single-doc dispatchTransaction makes, but only when this
      // view is the active one (the helper short-circuits
      // otherwise). Background-stack edits in non-focused panes
      // don't paint over the focused doc's column.
      notifyCommentsForActiveTransaction(view, prevState, next, tx.docChanged);
      // Debounce both O(doc-size) updates into a single timer:
      //   - navPanel.update walks the doc for headings (and
      //     rebuilds every `<li>`, which would invalidate any
      //     dblclick in progress if it ran per keystroke)
      //   - slot.refreshWordCount walks every text node for the
      //     read-aloud count
      // Running these on every transaction makes typing in large
      // docs O(N) per keystroke. The 200ms timer matches the
      // single-doc `scheduleHeavyUpdate` cadence.
      // Only on doc changes: a selection-only transaction (e.g. a nav
      // click's jump) doesn't change the outline, so skip the rebuild —
      // a perf win, and it stops a plain nav click from recreating the
      // `<li>`s mid-double-click.
      if (tx.docChanged) {
        // Keep this pane's cached heading positions current between the
        // debounced rebuilds so caret-tracking doesn't flicker to the next
        // heading while typing just above it (parity with single-doc, index.ts).
        record.navPanel.remapPositions(tx.mapping);
        // A drag in flight follows the edit (a partner's, mid-session).
        dragController.mapThrough(view, tx.mapping);
        // Sync-arrived headings fold to this pane's current depth (the
        // joined-session initial fill used to land fully expanded) —
        // parity with single-doc, and it must run before the debounced
        // rebuild refreshes lastSeenIds. Fold only; that rebuild paints.
        if (isSyncOrigin(tx)) record.navPanel.foldSyncedHeadings(tx);
        // Only a burst that includes a partner's edit gets a maximum
        // wait; your own typing waits for a pause (see index.ts).
        if (isSyncOrigin(tx)) heavyBurstHasPartnerEdit = true;
        if (record.heavyUpdateTimer !== null) {
          cancelIdle(record.heavyUpdateTimer);
        }
        record.heavyUpdateTimer = scheduleIdle(() => {
          record.heavyUpdateTimer = null;
          heavyBurstHasPartnerEdit = false;
          try {
            record.navPanel.update(view.state.doc);
            // Re-apply against the rebuilt entries (fresh positions) so a
            // structural edit doesn't leave the wrong heading lit (parity with
            // single-doc, index.ts). Positional resync → nav multi-select survives.
            record.navPanel.setCaretHeading(
              view.state.selection.from,
              selfRefSelectionPos(view.state),
              { preserveMultiSelect: true },
            );
          } catch (e) {
            console.error('[cardmirror] navPanel.update failed in multi-pane flush:', e);
          }
          // record.owner, not the build-time `slot` — the record may
          // have moved panes (`sendDocToSlotN`); refreshing the old
          // slot would leave this pane's count stale.
          record.owner.refreshWordCount();
        }, 200, heavyBurstHasPartnerEdit ? record.heavyUpdateTimer : null);
      }
      // Selection-only changes refresh just this pane's word-count
      // readout so the read time reflects the selection immediately,
      // mirroring single-pane. `liveSelectionWordCount` needs it only
      // when a range is involved on either side; `liveContainerReadTime`
      // needs every selection change, cursor moves included — the
      // enclosing container follows the caret, as does the boundary
      // `liveRemainingReadTime` counts forward from. Cheap either way:
      // the whole-doc count is cached per doc, the container count per
      // container, and the remaining count comes off a per-doc suffix
      // table plus one top-level child.
      else if (
        !prevState.selection.eq(next.selection) &&
        ((settings.get('liveSelectionWordCount') &&
          (!prevState.selection.empty || !next.selection.empty)) ||
          settings.get('liveContainerReadTime') ||
          settings.get('liveRemainingReadTime'))
      ) {
        record.owner.refreshWordCount();
      }
      // Cheap O(1) chrome refresh — keeps the font-size chip in
      // sync as the cursor moves. `setActiveView`'s call to
      // `refreshWordCount` short-circuits in multi-doc mode
      // because the shared status-bar counter is hidden anyway.
      if (getActiveView() === view) {
        setActiveView(view);
      }
      // The divergence set updates via a meta transaction (no docChanged), so
      // the docChanged-gated rebuild above misses it. Rebuild when the set's
      // identity changes so the "source updated" rail appears/clears in this
      // pane's outline — parity with single-doc (index.ts), which the shared
      // NavigationPanel renders but only when told to re-run.
      if (transclusionDivergenceKey.getState(next)?.diverged !== prevDiverged) {
        try {
          record.navPanel.update(next.doc);
          record.navPanel.setCaretHeading(next.selection.from, selfRefSelectionPos(next), {
            preserveMultiSelect: true, // positional resync, not a caret move
          });
        } catch (e) {
          console.error('[cardmirror] navPanel divergence rebuild failed:', e);
        }
      }
      // Caret-tracking for this pane's nav: highlight the heading whose section
      // contains the cursor (parity with single-doc, index.ts). Gated on the
      // caret position changing so it's cheap; per-pane, so each pane tracks its
      // own cursor. Also refire when the live-view node-selection changes even
      // if `from` held steady, so the window's nav highlight tracks it.
      const nextSelfRef = selfRefSelectionPos(next);
      if (
        prevState.selection.from !== next.selection.from ||
        selfRefSelectionPos(prevState) !== nextSelfRef
      ) {
        record.navPanel.setCaretHeading(next.selection.from, nextSelfRef);
      }
    },
  });
  // View is fully constructed and `view` is now bound — real transactions
  // may flow. (Construction-time plugin dispatches were dropped above.)
  mounted = true;

  // Per-pane nav panel. The outline-level filter is per-panel and
  // transient by construction (each section's 1/2/3/4 buttons act
  // locally; new docs open at the "Default navigation depth" setting).
  // Its × closes just THIS document's outline section (via the slot
  // the record currently lives in — records can move between slots, so
  // resolve `owner` lazily at click time, not build time).
  const navPanel = new NavigationPanel(navEl, {
    onClose: () => record.owner.shell.setSlotNavHidden(record.owner, true),
  });
  navPanel.attach(view);
  // Initial caret-heading highlight so a freshly-mounted pane reflects the
  // cursor before the first selection change (parity with index.ts).
  navPanel.setCaretHeading(view.state.selection.from, selfRefSelectionPos(view.state));

  const dragSurface = new EditorDragSurface();
  dragSurface.attach(view, editorEl);
  // Click below all content → drop the cursor at the doc's end +
  // focus. Matches the single-doc behavior; closes the "I can't
  // tap into an empty doc unless I aim at its tiny rendered line"
  // gap for per-pane editors too.
  attachClickBelowToEnd(editorEl, () => view);

  // Register this pane's view→docPath so transclusion create/refresh can resolve
  // its doc-relative source refs — multi-pane parity with the single-doc path
  // (setCurrentDocHandle in index.ts). Kept in sync on Save-As (setFocusedFile).
  setViewDocPath(view, typeof opts.handle === 'string' ? opts.handle : null);

  const anchor: { record: DocRecord } = opts.share?.from.anchor ?? { record: null as unknown as DocRecord };
  const record: DocRecord = {
    view,
    editorEl,
    navPanel,
    navEl,
    dragSurface,
    owner: slot, // re-pointed by Slot.push on every move
    savedScrollTop: 0,
    savedNavScrollTop: 0,

    heavyUpdateTimer: null,
    group: opts.share?.group ?? null,
    anchor,
    port: {
      get state() {
        return view.state;
      },
      // Through the view's own dispatch, so its chrome follows.
      receive: (tr) => view.dispatch(tr),
    },
    host:
      opts.share?.from.host ??
      new DocumentHost(
        { uid, filename, handle: opts.handle, format: opts.format, docId: opts.docId ?? null },
        {
          io: documentIo,
          // `anchor.record`, not this record: the document outlives a
          // view of it that is closed while others stay open.
          view: () => documentOf(anchor.record),
          autosaveEnabled: () => anchor.record.autosaveEnabled,
          // A save the user asked for commits through the same path as
          // Save As (title, recents, session title) and announces a failed
          // copy; a background autosave adopts the copy quietly.
          keepBoth: (original, bytes, uid, trigger) =>
            trigger === 'manual'
              ? keepBothForActiveFile(
                  { handle: original, filename: anchor.record.host.filename, format: anchor.record.host.format ?? 'cmir' },
                  bytes,
                  uid,
                )
              : keepBothForRecord(anchor.record, original, bytes),
          adoptFile: (uid, filename, handle, format) => commitSaveResultFor(uid, filename, handle, format),
          onAutosaved: () => {
            // The same flash a single-pane autosave gives — but the ribbon
            // buttons are shared, so only for the document they speak for.
            // A background pane's save flashing them would read as the
            // focused document having saved.
            const views = anchor.record.group?.records ?? [anchor.record];
            if (views.some((r) => r.owner.isActive(r))) flashSaveSuccess();
            reportAutosaveSuccess();
            // A saved file is a recent file (throttled: see recents-store).
            recordRecentSave(anchor.record.host, { auto: true });
          },
          onAutosaveFailure: (err) => reportAutosaveFailure(anchor.record.host.displayName, err),
          // One guard-line throw must not kill this record's autosave for
          // the session (same as the single-doc host).
          onAutosaveCrash: (err) => reportAutosaveFailure(anchor.record.host.displayName, err),
        },
      ),
    // New docs always start with read mode OFF. The user toggles
    // it per-pane via the ribbon command after opening.
    readMode: false,
    readerView: false,
    zoomPct: settings.get('defaultZoomPct'),
    // Autosave is per-pane in multi-doc — same intent as read mode.
    // Off by default, but a file the user previously turned autosave
    // ON for restores that choice across close + reopen (keyed by path).
    autosaveEnabled: opts.share ? opts.share.from.autosaveEnabled : isAutosaveOnForPath(opts.handle),
    // Fresh doc: clean. Flipped on first doc-changing transaction;
    // cleared on a successful save (per-record autosave OR the
    // single-doc save flow firing through the clean-token hook).
  };
  // Publish (uid, view) so the speech-doc resolver can resolve uids
  // back to live views and (on Electron) so main learns which
  // window owns this uid. The `onSliceLanded` hook fires on the
  // destination side whenever a speech-doc slice arrives (same-
  // window OR cross-window) — refreshes nav-panel collapse state
  // for newly arrived headings using the local `maxLevel` rule.
  if (opts.share) {
    // A further view of an open document: join its group. The speech
    // target stays with the view that already holds it.
    opts.share.group.records.push(record);
    opts.share.group.links.attach(record.port);
  } else {
    anchor.record = record;
    getSpeechDocResolver().registerView(record.host.uid, record.view, {
      onSliceLanded: () => record.navPanel.applyMaxLevelToNewHeadings(),
    });
  }
  // Seed main's per-uid filename map for this record so the
  // Select-Speech-Doc modal can label it immediately. Subsequent
  // filename changes (setFocusedFilename / setFocusedFile) push
  // their own updates.
  pushPaneDocInfo(record.host.uid, record.host.displayName);

  // Register a known docId (opened/recovered file) so the Learn
  // "By file" view + open-in-context can resolve this doc.
  if (record.host.docId) {
    learnStore.registerDoc({
      docId: record.host.docId,
      path: typeof record.host.handle === 'string' ? record.host.handle : null,
      name: record.host.displayName,
      format: record.host.format,
    });
  }

  // Hydrate comments plugin state from the parser's threads. MUST
  // run AFTER `record` is initialized — `dispatchTransaction`
  // closes over `record`, so dispatching earlier hits a TDZ. The
  // `loadThreads` transaction is `addToHistory: false` so it
  // stays out of the undo stack. Without this, the
  // `comment_range` marks render their inline highlight but the
  // comments column has no thread data to show.
  if (!opts.share && opts.threads && opts.threads.length > 0) {
    view.dispatch(loadThreads(view.state, opts.threads));
  }

  // Register this window's claim on the file path (Electron only)
  // so the cross-window duplicate-open guard can find it. Main's
  // spawn-window handler already claims for the new window's id
  // when a spawn carries a payload.handle, so this re-register is
  // an idempotent no-op for spawn-target initial mounts.
  syncDocPathClaim(null, record.host.handle);

  return record;
}

/** Boot-time entry point — called from editor/index.ts when the
 *  multi-doc setting is on. Installs the multi-pane shell and the
 *  file-routing hook into the shared ribbon. */
export function mountMultiPaneShell(): void {
  if (shell) return;
  shell = new MultiPaneShell();
  setMultiDocReloadFromDisk((handle) => shell!.reloadFromDisk(handle));
  enableMultiDocMode({
    onFileOpen: (file) => shell!.onFileOpen(file),
    onFilesOpen: (files) => shell!.onFilesOpen(files),
    showInContext: (req) => shell!.showInContext(req),
    onNewDoc: () => shell!.createNewDoc(),
    toggleReadMode: () => shell!.toggleFocusedReadMode(),
    arrangeForSpeech: (side, pct) => shell!.arrangeForSpeech(side, pct),
    toggleReaderView: () => shell!.toggleFocusedReaderView(),
    toggleAutosave: () => shell!.toggleFocusedAutosave(),
    newView: () => shell!.openNewView(),
    focusedHasLinkedViews: () => shell!.focusedHasLinkedViews(),
    speechViewsFor: (uid) => shell!.speechViewsFor(uid),
    zoomFocusedBy: (delta) => shell!.zoomFocusedBy(delta),
    zoomFocusedReset: () => shell!.zoomFocusedReset(),
    newSpeechDocument: () => { void shell!.createNewSpeechDocument(); },
    markActiveAsSpeech: () => shell!.markFocusedAsSpeech(),
    sendToSpeechAtCursor: () => shell!.sendToSpeech(false),
    sendToSpeechAtEnd: () => shell!.sendToSpeech(true),
    sendToDropzone: () => shell!.sendToDropzone(),
    sendToStarred: () => shell!.sendToStarred(),
    sendToRecipient: () => shell!.sendToRecipient(),
    getFocusedFilename: () => shell!.getFocusedFilename(),
    setFocusedFilename: (name) => shell!.setFocusedFilename(name),
    getFocusedFile: () => shell!.getFocusedFile(),
    getFocusedHost: () => shell!.getFocusedHost(),
    setFocusedFile: (f) => shell!.setFocusedFile(f),
    setFileForUid: (uid, f) => shell!.setFileForUid(uid, f),
    setFocusedDocId: (id) => shell!.setFocusedDocId(id),
    setDocIdForUid: (uid, id) => shell!.setDocIdForUid(uid, id),
    findViewForDocId: (id, opts) => shell!.findViewForDocId(id, opts),
    getAllFilenames: () => shell!.getAllFilenames(),
    getFilenameForUid: (uid) => shell!.filenameForUid(uid),
    getDocIdForUid: (uid) => shell!.docIdForUid(uid),
    createSessionDoc: () => shell!.createSessionDocIntoSlot(),
    setFilenameForUid: (uid, name) => shell!.setFilenameForUid(uid, name),
    promptSaveAllForQuit: () => shell!.promptSaveAllForQuit(),
    onRecoveredDoc: (entry) => shell!.onRecoveredDoc(entry),
    journalAll: () => shell!.journalAll(),
    anyDirty: () => shell!.anyDirty(),
    flushJournals: () => shell!.flushJournals(),
    reduceToFocusedForModeSwitch: () => shell!.reduceToFocusedForModeSwitch(),
    getOpenHandles: () => shell!.getAllHandles(),
    toggleAllNav: () => shell!.toggleAllNav(),
    showAllNav: () => shell!.setAllNavHidden(false),
  });
}
