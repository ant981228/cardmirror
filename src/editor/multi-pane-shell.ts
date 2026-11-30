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

import { positionFloatingMenu } from './context-menu-position.js';
import { EditorState, Selection, TextSelection, type Command, type Transaction } from 'prosemirror-state';
import { isFileChangedOnDiskError } from './error-surface.js';
import {
  noteKeptCopy,
  noteReloaded,
  reportReloadFailure,
  clearReloadFailure,
  conflictedCopyUserName,
  createPaneDiskBadge,
  type DiskBadgeDeps,
  type PaneDiskBadgeHandle,
} from './disk-conflict.js';
import { getTimerState, subscribeTimer } from './timer-state.js';
import { refreshTimerPace } from './timer-pace.js';
import { refreshPaceMarker } from './pace-marker.js';
import { EditorView } from 'prosemirror-view';
import { setViewDocPath } from './transclusion-doc-path.js';
import { Node as PMNode } from 'prosemirror-model';
import { schema, newHeadingId } from '../schema/index.js';
import { autoApplyDiskChange, DISK_SYNC_META, type AutoApplyOutcome } from './disk-auto-apply.js';
import { fromDocxFull, parseNative, serializeNativeAsync, toDocx, NativeDamagedError, NATIVE_FILE_EXTENSION } from '../index.js';
import { isSelfRef, flattenSelfRefs } from './self-transclusion.js';
import { isTransclusionNode } from './transclusion.js';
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
import { captureReloadPosition, restoreReloadPosition } from './reload-position.js';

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
import { applyReaderViewToTarget } from './reader-view.js';
import { dragController, rewriteHeadingIds } from './drag-controller.js';
import { isBenchmarkActive } from './benchmark-state.js';
import {
  countReadAloudSplit,
  totalWords,
  formatReadTimeFor,
  formatNumber,
  type ReadAloudCounts,
} from './word-count.js';
import {
  hasLaySpeeds,
  canSwitchSpeedMode,
  defaultLaySpeaking,
  liveContainerSegment,
  orderWordCountSegments,
  primaryReadSegment,
  remainingReadSegment,
  watchScrollForRemaining,
} from './live-read-time.js';
import { openWordCount } from './word-count-ui.js';
import { isAutosaveOnForPath, setAutosaveForPath } from './autosave-prefs-store.js';
import { isLaySpeakingForPath, setLaySpeakingForPath } from './lay-speaking-store.js';
import {
  autosaveBlockedForRecoveredDraft,
  recoveredDraftJournalSavedAt,
} from './journal-staleness.js';
import { isUntouchedBlank, makeBlankDoc, makeStyledBlock, seedCursorOffset } from './blank-doc.js';
import { opensAsBlank, blankDocumentBytes } from './empty-open.js';
import { homeScreen } from './home-screen.js';
import { scheduleIdle, cancelIdle, type IdleHandle } from './idle-scheduler.js';
import { getSpeechDocResolver } from './speech-doc-registry.js';
import { ctrlOrCmdWord, displayFilename } from './platform.js';
import { duplicateNamePaths } from './duplicate-names.js';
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
import { clearAutosavePausedNotice, noteAutosavePausedByLinks } from './autosave-links-notice.js';
import { jumpRevealNeeded, jumpRevealToast } from './jump-reveal.js';
import { recordRecent } from './recents-store.js';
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
  confirmCloseUnsavedBatch,
  type CloseDialogChoice,
  isHandlePathMissing,
  resolveCoEditedClose,
  runSaveFlow,
  runSaveAsFlow,
  registerDocPath,
  releaseDocPath,
  setMultiDocReloadFromDisk,
  setMultiDocAutoApply,
  reportAutosaveFailure,
  reportAutosaveSuccess,
  flashSavedGlyph,
  flashSaveSuccess,
  keepBothForActiveFile,
  commitSaveResultFor,
  refreshWindowTitle,
  commentsColumn,
  getCommentsColumnEl,
  notifyCommentsForActiveTransaction,
  sendViewToDropzone,
  saveActiveAsConflictedCopy,
  saveActiveForcingDisk,
  openFileByPath,
  renameFocusedDoc,
  listMoveDocTargets,
  moveFocusedDocToWindow,
  offerDamagedSalvage,
} from './index.js';
import { installInlineRename, isInlineRenaming, docDisplayName } from './doc-rename.js';
import { createChipSpeechButton, type ChipSpeechButton } from './chip-speech-button.js';
import { filePathOf, startNativeFileDrag } from './file-drag.js';
import { installPaneChipDrag } from './pane-drag.js';
import {
  describeMoveTarget,
  showMoveTray,
  type MoveTray,
  type MoveTrayWindow,
  type MoveTraySlot,
} from './pane-move-tray.js';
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
import { attachRowReorder } from './row-reorder.js';
import { stackRowNames } from './stack-row-names.js';
import { blankSpawnPayload } from './host/types.js';
import { maybeSnapshotVersion } from './version-history.js';
import { awaitWithSaveWatchdog } from './save-watchdog.js';

type SlotId = 'slot1' | 'slot2' | 'slot3';
const SLOT_IDS: SlotId[] = ['slot1', 'slot2', 'slot3'];

// `doc-${n}` looked fine in a single window, but every Electron window is
// its own renderer process — a second window's counter restarts at 1, so
// its first pane collides with the first window's `doc-1`. The speech-doc
// registry keys everything off this uid (main process broadcasts one
// global uid; each renderer resolves it against its OWN local view map),
// so a colliding uid made a brand-new pane in the new window "become" the
// speech doc the moment it registered — the new window's `views.get(uid)`
// resolved to ITS OWN (wrong) view for the uid main already had marked,
// and refreshSpeechChips had no way to tell the collision apart from the
// real thing (2026-09-10 field report: two panes in two windows both
// showing the mic marker after opening a second window, having only
// marked one). Match `newSessionDocUid`'s scheme so uids are unique
// across processes, not just within one.
function newDocUid(): string {
  return `doc-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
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
  // The doc's PATH just changed (Save As minted one, a rename moved
  // it), and the last-workspace snapshot is keyed by path — without
  // this it keeps pointing at where the file used to be, and "Reopen
  // last workspace" comes back with a missing file. Single-doc mode
  // already re-reports through `setCurrentDocHandle`.
  record.owner.shell.reportWorkspace();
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
/** `:2` for the second view of a document, '' for a document with one
 *  view (see `viewNumber`). */
function viewSuffix(record: DocRecord): string {
  const n = viewNumber(record);
  return n > 0 ? `:${n}` : '';
}

/** The pane chip's name: the file name without its extension (fork), plus
 *  the view number when the document is open in several views. */
function chipLabel(record: DocRecord): string {
  return docDisplayName(record.host.displayName) + viewSuffix(record);
}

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

/** Debounce delay before an autosave attempt fires after the user
 *  pauses editing. Matches the single-doc constant in editor/index.ts. */
const AUTOSAVE_DELAY_MS = 5000;

/** Live views + linked copies in `doc` — same check as the single-doc
 *  `activeSaveDocLiveLinkCounts` in editor/index.ts, but against an
 *  arbitrary record's own doc rather than the module-level focused view:
 *  a background pane's autosave must gate on ITS content regardless of
 *  which pane currently has focus. */
function docLiveLinkCount(doc: PMNode): number {
  const { views, copies } = docLiveLinkCounts(doc);
  return views + copies;
}

/** Same traversal as `docLiveLinkCount`, split by kind — for callers (the
 *  autosave button's "paused" tooltip) that need to phrase which kind(s)
 *  are present rather than just gate on a nonzero total. */
function docLiveLinkCounts(doc: PMNode): { views: number; copies: number } {
  const counts = { views: 0, copies: 0 };
  doc.descendants((node) => {
    if (isSelfRef(node)) {
      counts.views++;
      return false;
    }
    if (isTransclusionNode(node)) {
      counts.copies++;
      return false;
    }
    return true;
  });
  return counts;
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
  adoptFileForRecord(record, { filename: copy.name, handle: copy.handle, format: record.host.format ?? 'cmir' });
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
  /** Per-doc lay-speaking toggle for THIS pane's footer readout — same
   *  per-doc story as `readMode`: session-only, never persisted, and
   *  flipped only for the pane whose readout was clicked. Switches every
   *  reader shown from their flow rate to their lay rate (`layWpm`), or
   *  "—" for a reader with no lay rate configured. */
  laySpeaking: boolean;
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
  /** Whether this record's LAST autosave attempt failed — read into its
   *  chip's tooltip by `Slot.refreshChipSaveState`. Cleared by the next
   *  successful save. */
  autosaveError: boolean;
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
  /** The title chip itself — the strip the user drags to move this
   *  slot's visible doc to another pane. */
  private chipEl!: HTMLElement;
  /** "Drop in Slot N" placeholder, present only while an empty pane is
   *  standing in as a drop zone during a chip drag. */
  private dropHintEl: HTMLElement | null = null;
  /** Title chip text container. */
  private chipNameEl: HTMLElement;
  /** The speech-doc marker at the chip's left: a ghost mic on hover, solid on
   *  the speech doc; a click toggles this doc's speech designation. */
  private chipSpeech: ChipSpeechButton;
  /** Small full-path text beside the name, shown only while another open
   *  doc in this window shares the name (see duplicate-names.ts). */
  private chipPathEl: HTMLElement;
  /** Title chip stack dropdown trigger (shown when stack has 2+). */
  private chipStackBtn: HTMLButtonElement;
  /** Title chip Save button — saves THIS slot's visible doc specifically
   *  (focuses this slot first, then runs the ordinary save flow), so it's
   *  unambiguous which document a click actually saves — unlike the
   *  shared ribbon Save button, which is hidden in multi-pane mode. */
  private chipSaveBtn: HTMLButtonElement;
  /** Title chip autosave toggle — same per-pane-unambiguous rationale as
   *  chipSaveBtn, for THIS slot's visible doc's `autosaveEnabled`. */
  private chipAutosaveBtn: HTMLButtonElement;
  /** Title chip expand / restore toggle — fills this pane to the
   *  full editor + nav-rail surface while the others stay loaded
   *  but hidden, and back. */
  private chipExpandBtn: HTMLButtonElement;
  /** Chip hide button — hides this slot's pane (the docs stay open).
   *  Only shown when the "Show a Hide button on each slot" setting is on;
   *  the Hide Slot command works either way. */
  /** Title chip × close button. */
  private chipCloseBtn: HTMLButtonElement;
  /** Editor body — DocRecord.editorEl mounts here. */
  private bodyEl: HTMLElement;
  /** Footer word count. */
  private wcEl: HTMLButtonElement;
  /** Footer co-editing indicator — status text + presence dots for THIS slot's
   *  visible doc's session. Hidden when that doc has no live session. */
  private copresenceEl: HTMLElement;
  /** Footer cloud-sync badge for THIS slot's visible doc specifically —
   *  the multi-pane, per-pane equivalent of the single-doc window's
   *  shared bottom-right cloud pill (see `disk-conflict.ts`). */
  private diskBadge: PaneDiskBadgeHandle;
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
    // Speech-doc marker, leftmost. Focus this slot first so the toggle acts on
    // the document whose bar was clicked.
    this.chipSpeech = createChipSpeechButton(() => {
      if (!this.visible) return;
      this.shell.focusSlot(this);
      this.shell.markFocusedAsSpeech();
    });
    chip.appendChild(this.chipSpeech.el);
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
    this.chipNameEl.title = 'Double-click to rename';
    chip.appendChild(this.chipNameEl);
    this.chipPathEl = document.createElement('span');
    this.chipPathEl.className = 'pmd-pane-chip-path';
    this.chipPathEl.hidden = true;
    chip.appendChild(this.chipPathEl);
    // Double-click the name to rename the doc — on disk too. Focus
    // this slot first (same as the chip's Save / Autosave buttons):
    // the rename acts on the FOCUSED doc, so clicking a background
    // pane's name must move focus there before it commits, or it
    // would rename whichever doc happened to be focused.
    installInlineRename(this.chipNameEl, {
      currentName: () => (this.visible ? docDisplayName(this.visible.host.displayName) : null),
      commit: (typed) => {
        this.shell.focusSlot(this);
        void renameFocusedDoc(typed).then(() => this.refreshChipFilename());
      },
      restore: () => this.refreshChipFilename(),
    });
    // Drag the chip onto another pane to move this doc there — the
    // same operation as the `sendDocToSlotN` commands, reachable
    // without knowing they exist. Installed on the whole chip (its
    // buttons opt out inside the helper) so the grab target is the
    // strip the user already reads as "this document".
    this.chipEl = chip;
    installPaneChipDrag(chip, {
      // Allowed in expand mode too: the other panes are out of sight there,
      // but the move tray still offers every slot, a new window and the other
      // windows, which is where a fullscreened document usually wants to go.
      canDrag: () => this.visible !== null,
      label: () => (this.visible ? docDisplayName(this.visible.host.displayName) : ''),
      slotAtPoint: (x, y) => this.shell.slotIdAtPoint(x, y),
      armedLabel: (target) => this.shell.describeDropTarget(target),
      // Dragged out of the window: hand the document's file to whatever app is
      // under the pointer (nothing happens for a document with no file yet).
      onExitWindow: () => startNativeFileDrag(getElectronHost(), filePathOf(this.visible?.host.handle)),
      onDragStart: () => this.shell.beginChipDrag(this),
      onDragEnd: () => this.shell.endChipDrag(),
      onHover: (id) => this.shell.highlightDropSlot(this, id),
      onDrop: (id) => this.shell.dropChipOnSlot(this, id),
    });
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
    // Save — saves THIS slot's visible doc, unambiguously (the shared
    // ribbon Save button is hidden while in multi-pane mode; see
    // body.pmd-multi-doc #export-btn in style.css).
    this.chipSaveBtn = document.createElement('button');
    this.chipSaveBtn.type = 'button';
    this.chipSaveBtn.className = 'pmd-pane-chip-save';
    setIcon(this.chipSaveBtn, 'save');
    this.chipSaveBtn.addEventListener('mousedown', (e) => e.preventDefault());
    this.chipSaveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.shell.focusSlot(this);
      void runSaveFlow();
    });
    chip.appendChild(this.chipSaveBtn);
    // Autosave toggle — flips `autosaveEnabled` for THIS slot's visible
    // doc specifically. Focusing first (same as Save above) makes
    // `toggleFocusedAutosave` act on the doc the user actually clicked.
    this.chipAutosaveBtn = document.createElement('button');
    this.chipAutosaveBtn.type = 'button';
    this.chipAutosaveBtn.className = 'pmd-pane-chip-autosave';
    setIcon(this.chipAutosaveBtn, 'autosave');
    this.chipAutosaveBtn.setAttribute('aria-pressed', 'false');
    this.chipAutosaveBtn.addEventListener('mousedown', (e) => e.preventDefault());
    this.chipAutosaveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.shell.focusSlot(this);
      this.shell.toggleFocusedAutosave();
    });
    chip.appendChild(this.chipAutosaveBtn);
    this.chipExpandBtn = document.createElement('button');
    this.chipExpandBtn.type = 'button';
    this.chipExpandBtn.className = 'pmd-pane-chip-expand';
    this.chipExpandBtn.title = `Expand this pane to fill the workspace (${ctrlOrCmdWord()}+Shift+F). Hold Alt to minimize it instead.`;
    setIcon(this.chipExpandBtn, 'expand');
    this.chipExpandBtn.setAttribute('aria-pressed', 'false');
    this.chipExpandBtn.addEventListener('mousedown', (e) => e.preventDefault());
    this.chipExpandBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      // Alt-click minimizes (hides) the pane instead of expanding it.
      if (e.altKey) this.shell.hideSlot(this);
      else this.shell.toggleExpanded(this);
    });
    chip.appendChild(this.chipExpandBtn);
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
    // "Left" counts from where this pane is scrolled to, so scrolling
    // refreshes the readout (only while that segment is on).
    watchScrollForRemaining(this.bodyEl, () => this.refreshWordCount());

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
    // The readout itself (distinct from the Σ button above) toggles this
    // pane's shown readers between their flow and lay-speaking rate.
    this.wcEl = document.createElement('button');
    this.wcEl.type = 'button';
    this.wcEl.className = 'pmd-pane-wc';
    this.wcEl.textContent = '—';
    this.wcEl.addEventListener('mousedown', (e) => e.preventDefault());
    this.wcEl.addEventListener('click', (e) => {
      e.stopPropagation();
      const rec = this.visible;
      if (!rec || !canSwitchSpeedMode(rec.laySpeaking)) return;
      rec.laySpeaking = !rec.laySpeaking;
      setLaySpeakingForPath(rec.host.handle, rec.laySpeaking);
      this.refreshWordCount();
      refreshTimerPace(); // the "Left" readout under the ribbon timer follows it
      refreshPaceMarker(); // and so does the blue reading-position line
    });
    footer.appendChild(this.wcEl);
    // Per-slot co-editing indicator (this doc's session status + who's here).
    // Empty/hidden until the slot's visible doc joins a session.
    this.copresenceEl = document.createElement('span');
    this.copresenceEl.className = 'pmd-pane-copresence';
    this.copresenceEl.hidden = true;
    footer.appendChild(this.copresenceEl);
    // Cloud-sync badge — this slot's visible doc specifically, so it's
    // never ambiguous which pane's disk state it's showing (the old
    // single shared tray followed whichever pane was FOCUSED, which is
    // exactly what confused users with two-plus panes open).
    const diskBadgeDeps: DiskBadgeDeps = {
      getActive: () => {
        const rec = this.visible;
        return { handle: typeof rec?.host.handle === 'string' ? rec.host.handle : null, name: rec?.host.displayName ?? null };
      },
      isSuppressed: () => (this.visible?.readMode ?? false) || getTimerState().poppedOut,
      isDirty: () => this.visible?.host.dirty ?? false,
      isSessionHost: () => collabCopresenceFor(this.visible?.host.uid ?? '')?.role === 'host',
      reveal: (handle) => void getElectronHost()?.showItemInFolder?.(handle),
      dragHost: () => getElectronHost(),
      cloudRelativePath: (path) => getElectronHost()?.cloudRelativePath?.(path) ?? Promise.resolve(null),
      reloadFromDisk: (handle) => this.shell.reloadFromDisk(handle),
      keepMineAsCopy: (handle) => this.shell.keepMineAsCopyForHandle(handle),
      overwrite: (handle) => this.shell.overwriteForHandle(handle),
      openOriginal: (original) => openFileByPath(original, original.split(/[\\/]/u).pop() ?? original),
      getLiveDoc: () => this.visible?.view.state.doc ?? null,
      readFile: (path) => getElectronHost()?.readFileAtPath(path) ?? Promise.resolve(null),
    };
    this.diskBadge = createPaneDiskBadge(diskBadgeDeps, footer);
    const newBtn = document.createElement('button');
    newBtn.type = 'button';
    newBtn.className = 'pmd-pane-new';
    newBtn.title = 'New blank doc into this slot';
    newBtn.textContent = '+ New';
    newBtn.addEventListener('mousedown', (e) => e.preventDefault());
    newBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.shell.newDocIntoSlot(this.id);
    });
    footer.appendChild(newBtn);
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
  /** Alt held: the expand button becomes a minimize (hide) button. */
  setMinimizeMode(on: boolean): void {
    setIcon(this.chipExpandBtn, on ? 'minimize' : 'expand');
    this.chipExpandBtn.title = on
      ? 'Minimize this pane (the “hidden” chip in the status bar brings it back)'
      : `Expand this pane to fill the workspace (${ctrlOrCmdWord()}+Shift+F). Hold Alt to minimize it instead.`;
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
  push(record: DocRecord, index?: number): void {
    // Detach the OLD visible record first — `detachVisible` reads
    // `this.visible`, which derives from `visibleIndex`, so it must
    // run before we push the new record and shift the index.
    // Otherwise the old record's `editorEl` stays in `bodyEl` and
    // `mountVisible` appends the new one alongside it, rendering
    // both docs on top of each other.
    this.detachVisible();
    // `index` puts the record back where it sat in the stack (a reload
    // replaces a document in place); by default it goes on top.
    const at = index === undefined ? this.stack.length : Math.max(0, Math.min(index, this.stack.length));
    this.stack.splice(at, 0, record);
    record.owner = this; // keep the dispatch closure pointed at the live slot
    this.visibleIndex = at;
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
      const choice = await confirmCloseUnsaved(closing.host.displayName, {
        pathMissing: await isHandlePathMissing(closing.host.handle),
      });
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
    this.teardownClosingRecord(closing, idx);
    return true;
  }

  /** Everything a close does AFTER the decision to close is settled —
   *  timers, journal, speech designation, cross-window path claim,
   *  view/nav teardown, and stack / slot-visibility bookkeeping. Shared
   *  by the prompting close above and `closeVisibleSilently` below,
   *  which skips straight here because there's nothing left to decide
   *  — the caller has already established the content isn't being
   *  lost (a move-to-window handoff that's already landed). */
  private teardownClosingRecord(closing: DocRecord, idx: number): void {
    // One of several views of its document: only the view goes.
    const extraView = closing.group !== null && closing.group.records.length > 1;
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
    closing.view.destroy();
    closing.dragSurface.detach();
    closing.navPanel.destroy();
    this.stack.splice(idx, 1);
    if (this.stack.length === 0) {
      this.visibleIndex = -1;
      // A reload swaps the document in place and puts the new one right
      // back: the pane, the expand / hide state and the outline stay as
      // they are.
      if (this.shell.holdsLayoutFor(this)) return;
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
      return;
    }
    // Show the next-newest doc (the one that was second-from-top).
    this.visibleIndex = Math.min(idx, this.stack.length - 1);
    this.mountVisible();
    this.shell.focusSlot(this);
  }

  /** Close the visible doc with NO save/discard prompt — only for a
   *  caller that has ALREADY safely handed the content off elsewhere
   *  (move-to-window: the bytes are confirmed delivered before this
   *  ever runs), so there is nothing here for a prompt to protect.
   *  Never call this for an ordinary close — `closeVisible` is the
   *  entry point everywhere else, prompt included. No-op on an empty
   *  slot. */
  closeVisibleSilently(): void {
    const idx = this.visibleIndex;
    if (idx < 0) return;
    const closing = this.stack[idx]!;
    this.teardownClosingRecord(closing, idx);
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
    // After the append, so the restored content height is what the
    // browser clamps against.
    this.bodyEl.scrollTop = rec.savedScrollTop;
    this.navBodyEl.appendChild(rec.navEl);
    this.restoreNavScroll();
    this.chipNameEl.textContent = chipLabel(rec);
    this.refreshChip();
    this.refreshChipSaveState();
    this.refreshWordCount();
    this.refreshCopresence();
    this.diskBadge.refresh();
    // Speech-chip class lives on the pane element and reflects
    // the currently-visible record vs the speech-doc registry;
    // swapping records via the stack switcher needs to refresh.
    this.shell.refreshSpeechChips();
    // The OS window title summarizes every open slot's filename in
    // multi-pane mode — refresh it on every mount so opening a new
    // doc in a non-focused slot still updates the title bar.
    refreshWindowTitle();
  }

  /** Reveal this empty pane for the duration of a chip drag, as a
   *  labelled drop zone. CSS un-hides `.pmd-pane-dropzone` and sizes
   *  it narrow, so the occupied panes only give up a sliver rather
   *  than the layout jumping under the user's cursor mid-drag. */
  showAsDropZone(): void {
    if (this.dropHintEl) return;
    this.paneEl.appendChild(this.buildDropHint(null));
    this.paneEl.classList.add('pmd-pane-dropzone');
  }

  /** Cover an OCCUPIED pane with the same hint for the length of a drag:
   *  dropping here adds the document to this pane's stack, or swaps the two
   *  when the swap-on-drop setting is on. Unlike an empty slot the pane
   *  keeps its place in the layout, so nothing moves under the cursor. */
  showAsOccupiedTarget(swap: boolean): void {
    if (this.dropHintEl) return;
    this.paneEl.appendChild(
      this.buildDropHint(this.visible ? docDisplayName(this.visible.host.displayName) : null, swap),
    );
    this.paneEl.classList.add('pmd-pane-occupied-target');
  }

  private buildDropHint(occupantName: string | null, swap = false): HTMLElement {
    const hint = document.createElement('div');
    hint.className = 'pmd-pane-dropzone-hint';
    const num = document.createElement('span');
    num.className = 'pmd-pane-dropzone-num';
    num.textContent = this.id.replace('slot', '');
    const verb = document.createElement('span');
    verb.className = 'pmd-pane-dropzone-verb';
    verb.textContent = occupantName === null ? 'Move here' : swap ? 'Swap places' : 'Add to stack';
    hint.append(num, verb);
    if (occupantName !== null) {
      const name = document.createElement('span');
      name.className = 'pmd-pane-dropzone-name';
      name.textContent = occupantName;
      hint.appendChild(name);
    }
    this.dropHintEl = hint;
    return hint;
  }

  /** Undo `showAsDropZone` + any hover highlight. Safe on a slot that
   *  was never a drop zone. */
  clearDropZone(): void {
    this.dropHintEl?.remove();
    this.dropHintEl = null;
    this.paneEl.classList.remove('pmd-pane-dropzone', 'pmd-pane-occupied-target', 'pmd-pane-drop-target');
  }

  /** Light this pane up as the drag's pending destination. */
  setDropHighlight(on: boolean): void {
    this.paneEl.classList.toggle('pmd-pane-drop-target', on);
  }

  /** Re-render this slot's cloud-sync badge from current state — call
   *  after anything that could change whether it should be frozen
   *  (read mode) without going through `mountVisible`. */
  refreshDiskBadge(): void {
    this.diskBadge.refresh();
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
  /** Reflect whether this pane's document is the speech doc on the chip's mic. */
  setSpeechState(isSpeech: boolean): void {
    this.chipSpeech.setState(isSpeech);
  }

  /** Tint the stack button amber while the speech doc is somewhere in this
   *  stack (visible or not), so a pane whose speech doc is hidden behind
   *  another tab still says it holds it. */
  setStackHasSpeech(has: boolean): void {
    this.chipStackBtn.classList.toggle('pmd-has-speech', has);
  }

  /** Show (or clear) the same-name path hint. Driven by the shell, which
   *  sees every open doc. */
  setChipPath(path: string | null): void {
    this.chipPathEl.hidden = !path;
    this.chipPathEl.textContent = path ?? '';
    this.chipPathEl.title = path ?? '';
  }

  refreshChip(): void {
    this.shell?.refreshDuplicatePaths();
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
    // Leave the label alone while it's being renamed — this fires on
    // plenty of things that aren't the filename changing, and would
    // otherwise delete the field under the user's cursor.
    if (isInlineRenaming(this.chipNameEl)) return;
    this.chipNameEl.textContent = chipLabel(rec);
    this.shell?.refreshDuplicatePaths();
  }

  /** Recompute this slot's Save/Autosave chip buttons from its VISIBLE
   *  record — pressed state, effective/paused, and a short tooltip.
   *  Always reads `this.visible` fresh, so it's safe to call regardless
   *  of which pane is currently focused: unlike the single-doc ribbon's
   *  one shared button, each pane's chip always reflects its OWN doc's
   *  true state, not whichever pane happens to be focused. The
   *  `data-autosave-error` attribute isn't touched here — it's set /
   *  cleared directly by the autosave attempt itself (see
   *  runAutosaveForRecord) and just read back into the label. */
  refreshChipSaveState(): void {
    const rec = this.visible;
    if (!rec) return;
    const on = rec.autosaveEnabled;
    this.chipAutosaveBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    let label: string;
    if (!on) {
      label = 'Autosave is off — click to turn on';
      this.chipAutosaveBtn.dataset['autosaveEffective'] = 'false';
    } else {
      const liveLinks =
        rec.host.format === 'docx' ? docLiveLinkCounts(rec.view.state.doc) : { views: 0, copies: 0 };
      const liveLinkTotal = liveLinks.views + liveLinks.copies;
      const effective =
        (rec.host.format === 'cmir' && !!rec.host.handle) ||
        (rec.host.format === 'docx' && !!rec.host.handle && liveLinkTotal === 0);
      this.chipAutosaveBtn.dataset['autosaveEffective'] = effective ? 'true' : 'false';
      if (rec.host.format === 'cmir' && effective) {
        label = 'Autosave is on — saves to .cmir every few seconds after edits';
      } else if (rec.host.format === 'docx' && effective) {
        label = 'Autosave is on — saves to .docx every few seconds after edits.';
      } else if (rec.host.format === 'docx' && !!rec.host.handle && liveLinkTotal > 0) {
        const parts: string[] = [];
        if (liveLinks.views > 0) parts.push(liveLinks.views === 1 ? 'a live view' : `${liveLinks.views} live views`);
        if (liveLinks.copies > 0)
          parts.push(liveLinks.copies === 1 ? 'a linked copy' : `${liveLinks.copies} linked copies`);
        const what = parts.join(' and ');
        const them = liveLinkTotal === 1 ? 'it' : 'them';
        label =
          `Autosave is paused — this document has ${what}, and Word (.docx) can't hold ${them}. ` +
          `Save manually, or remove ${them}, to resume autosave.`;
      } else {
        label = 'Autosave is on, but this doc has not been saved yet. Save once to enable.';
      }
    }
    this.chipAutosaveBtn.toggleAttribute('data-autosave-error', rec.autosaveError);
    if (rec.autosaveError) {
      label += ' LAST AUTOSAVE FAILED — the latest changes are not on disk.';
    }
    this.chipAutosaveBtn.title = label;
    this.chipSaveBtn.title = `Save "${rec.host.displayName}"`;
  }

  /** Same ✓ flash a manual Save gets, scoped to THIS slot's Save chip
   *  button — called after `forRecord`'s autosave write is confirmed.
   *  The Autosave chip never flashes: it's an on/off toggle, not a
   *  per-write event, so the checkmark always lands on Save alone.
   *  Guarded on `this.visible === forRecord`: if the user has since
   *  switched this slot's stack to a different doc, the completing
   *  save belongs to a record that's no longer shown here, so there's
   *  no chip left to flash for it. */
  flashChipSaveSuccess(forRecord: DocRecord): void {
    if (this.visible !== forRecord) return;
    flashSavedGlyph(this.chipSaveBtn);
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
        useLay: rec.laySpeaking,
      });
    } else if (settings.get('liveDocWordCount')) {
      let counts: ReadAloudCounts;
      if (this.wcDocCache && this.wcDocCache.doc === rec.view.state.doc) {
        counts = this.wcDocCache.counts;
      } else {
        counts = countReadAloudSplit(rec.view.state.doc);
        this.wcDocCache = { doc: rec.view.state.doc, counts };
      }
      primary = primaryReadSegment(counts, { selection: false, selectionLabel: 'Sel', useLay: rec.laySpeaking });
    }
    // Whole-doc readout off and nothing selected: no doc walk, the
    // footer belongs to the other segments (mirroring single-pane).
    // Pipe-joined in the user's order (this pane's read mode picks
    // which), each independently optional, mirroring single-pane.
    const order = settings.get(rec.readMode ? 'wordCountOrderReadMode' : 'wordCountOrder');
    const segments = orderWordCountSegments(order, {
      doc: primary,
      container: liveContainerSegment(rec.view.state, rec.laySpeaking),
      remaining: remainingReadSegment(rec.view.state, rec.laySpeaking, rec.view),
    });
    this.wcEl.textContent = segments.join(' | ');
    this.wcEl.classList.toggle('pmd-active', rec.laySpeaking);
    this.wcEl.classList.toggle('pmd-wc-lay-capable', hasLaySpeeds());
  }

  /** Open a small dropdown over the chip listing every doc in this
   *  slot's stack. Each entry switches the visible doc; each carries
   *  a × icon that closes that entry. */
  private openStackDropdown(): void {
    closeOpenStackDropdown();
    const dropdown = document.createElement('div');
    dropdown.className = 'pmd-pane-chip-dropdown';
    const dupPaths = duplicateNamePaths(
      SLOT_IDS.flatMap((id) =>
        this.shell.slotStack(id).map((r) => ({ uid: r.host.uid, filename: r.host.displayName, handle: r.host.handle })),
      ),
    );
    const anySpeech = this.stack.some((r) => getSpeechDocResolver().isSpeechByUid(r.host.uid));
    // Names without .docx / .cmir (kept only where two rows would look alike).
    const rowNames = stackRowNames(this.stack.map((r) => displayFilename(r.host.displayName)));
    for (const [rowIndex, rec] of this.stack.entries()) {
      const row = document.createElement('div');
      row.className = 'pmd-pane-chip-dropdown-row';
      if (rec === this.visible) row.classList.add('pmd-active');
      // The speech doc is marked with the speech mic. Every row keeps a slot
      // for it while any row has one, so the names stay lined up.
      if (anySpeech) {
        const mark = document.createElement('span');
        mark.className = 'pmd-pane-chip-dropdown-mic';
        mark.setAttribute('aria-hidden', 'true');
        if (getSpeechDocResolver().isSpeechByUid(rec.host.uid)) {
          row.classList.add('pmd-speech');
          setIcon(mark, 'mic');
          mark.title = 'Speech document';
        }
        row.appendChild(mark);
      }
      const name = document.createElement('span');
      name.className = 'pmd-pane-chip-dropdown-name';
      name.textContent = (rowNames[rowIndex] ?? displayFilename(rec.host.displayName)) + viewSuffix(rec);
      // The speech doc's row is marked by its amber mic alone; its name stays
      // the normal text colour.
      name.addEventListener('click', () => {
        closeOpenStackDropdown();
        this.showRecord(rec);
      });
      row.appendChild(name);
      const dupPath = dupPaths.get(rec.host.uid);
      if (dupPath) {
        const p = document.createElement('span');
        p.className = 'pmd-pane-chip-path';
        p.textContent = dupPath;
        p.title = dupPath;
        row.appendChild(p);
      }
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
    // Drag a row through the list to reorder the stack. No handles, and a
    // deliberately stiff drag (see row-reorder.ts) so a stray press can't
    // shuffle documents. The rows are in `this.stack` order, so a row's index
    // is its record's index; the records are captured now in case the stack
    // changes while the list is open.
    const listed = [...this.stack];
    const detachReorder = attachRowReorder(dropdown, {
      rows: () => [...dropdown.querySelectorAll<HTMLElement>(':scope > .pmd-pane-chip-dropdown-row')],
      ignore: '.pmd-pane-chip-dropdown-close',
      onReorder: (from, to) => {
        const moved = listed[from];
        if (!moved) return;
        // `to` is where the row sits now among the listed records.
        const order = listed.filter((r) => r !== moved);
        order.splice(to, 0, moved);
        this.applyStackOrder(order);
      },
    });
    const rect = this.chipStackBtn.getBoundingClientRect();
    // Fixed and clamped to the window: a pane at the right edge used to push
    // the list, and every row's close button, off the screen.
    dropdown.style.position = 'fixed';
    positionFloatingMenu(dropdown, rect.left, rect.bottom + 2);
    openStackDropdownEl = dropdown;
    openStackDropdownDetach = detachReorder;
    const onDoc = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (t && dropdown.contains(t)) return;
      closeOpenStackDropdown();
      document.removeEventListener('pointerdown', onDoc);
    };
    setTimeout(() => document.addEventListener('pointerdown', onDoc), 0);
  }

  /** Put the stack in the given order (the stack dropdown's drag-to-reorder).
   *  The visible doc stays the visible doc: only its index changes. Ignored
   *  unless `order` holds exactly the records now in the stack, so a stale
   *  list can't drop or duplicate a document. */
  applyStackOrder(order: readonly DocRecord[]): void {
    if (order.length !== this.stack.length || !order.every((r) => this.stack.includes(r))) return;
    const visible = this.visible;
    this.stack = [...order];
    this.visibleIndex = visible ? this.stack.indexOf(visible) : -1;
    this.refreshChip();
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
let openStackDropdownDetach: (() => void) | null = null;
function closeOpenStackDropdown(): void {
  openStackDropdownDetach?.();
  openStackDropdownDetach = null;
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

    // The footers' "Left" readout moves under the ribbon timer (and back)
    // as the timer is shown, hidden or popped out.
    subscribeTimer(() => {
      if (!settings.get('paceGuides')) return;
      for (const id of SLOT_IDS) this.slots[id].refreshWordCount();
    });

    this.installHiddenChip();
    this.installMinimizeModifier();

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

  /** Autosave failure notice's "Save As…" action for a specific record,
   *  which may not be the currently focused pane (or even visible —
   *  stacked behind another doc in its slot). Reveals + focuses it first
   *  so `runSaveAsFlow` (focused-doc-only, like every other Save As
   *  caller) targets the right doc, then runs it. No-op if the record
   *  has since been closed — nothing left to rebind. */
  revealAndSaveAsRecord(record: DocRecord): void {
    const located = this.findRecordForView(record.view);
    if (!located) return;
    located.slot.showRecord(located.record);
    this.focusSlot(located.slot);
    void runSaveAsFlow();
  }

  /** `flashSaveSuccess`'s (index.ts) multi-pane redirect: a manual Save
   *  always focuses its target pane first (see the chip Save button and
   *  every other Save entry point), so by the time the shared save flow
   *  gets around to flashing success, "the focused pane" IS the doc that
   *  was actually saved. Delegates to that pane's own chip flash instead
   *  of the ribbon Save/autosave buttons, which are hidden in this mode. */
  flashFocusedChip(): void {
    const slot = this.focusedSlot;
    const rec = slot?.visible;
    if (!slot || !rec) return;
    slot.flashChipSaveSuccess(rec);
  }

  /** Refresh the data-attribute count on the row, used by CSS to
   *  size each pane based on how many slots are active. */
  /** The records stacked in a slot (read-only view for the stack
   *  dropdown's same-name hints). */
  slotStack(id: SlotId): readonly DocRecord[] {
    return this.slots[id].stack;
  }

  refreshLayout(): void {
    this.refreshDuplicatePaths();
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

  /** The status bar's "N hidden" chip: shown while any pane with documents is
   *  hidden; click brings it (or them all) back. */
  private hiddenChipEl: HTMLButtonElement | null = null;

  private installHiddenChip(): void {
    const bar = document.getElementById('status-bar');
    if (!bar) return;
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.id = 'hidden-slots-chip';
    chip.className = 'status-segment';
    chip.hidden = true;
    chip.addEventListener('mousedown', (e) => e.preventDefault());
    chip.addEventListener('click', () => {
      const hidden = this.hiddenSlots();
      this.revealAllSlots();
      const first = hidden[0];
      if (hidden.length === 1 && first) {
        this.focusSlot(first);
        first.visible?.view.focus();
      }
    });
    const anchor = document.getElementById('status-search-btn') ?? document.getElementById('status-file-badge');
    bar.insertBefore(chip, anchor ? anchor.nextSibling : bar.firstChild);
    this.hiddenChipEl = chip;
    this.refreshHiddenChip();
  }

  private hiddenSlots(): Slot[] {
    return SLOT_IDS.map((id) => this.slots[id]).filter((sl) => sl.stack.length > 0 && sl.paneHidden);
  }

  private refreshHiddenChip(): void {
    const chip = this.hiddenChipEl;
    if (!chip) return;
    const hidden = this.hiddenSlots();
    chip.hidden = hidden.length === 0;
    if (hidden.length === 0) return;
    chip.textContent = hidden.length === 1 ? '1 hidden' : `${hidden.length} hidden`;
    const names = hidden.map((sl) => `${sl.id.replace('slot', 'Slot ')}: ${docDisplayName(sl.visible?.host.displayName ?? 'Untitled')}`);
    chip.title = `${names.join(' · ')} — click to show ${hidden.length === 1 ? 'it' : 'them'} again`;
  }

  /** Holding Alt turns every pane's expand button into a minimize button. */
  private installMinimizeModifier(): void {
    let alt = false;
    const set = (on: boolean): void => {
      if (on === alt) return;
      alt = on;
      for (const id of SLOT_IDS) this.slots[id].setMinimizeMode(on);
    };
    window.addEventListener('keydown', (e) => set(e.altKey));
    window.addEventListener('keyup', (e) => set(e.altKey));
    window.addEventListener('blur', () => set(false));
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
    this.refreshHiddenChip();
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

  /** The drop target under this viewport point, or null: a tray tile
   *  (`win:new`, `win:<id>`, or a slot tile) first, then the pane under the
   *  pointer. `elementFromPoint` rather than per-pane rects so a pane scrolled
   *  out of the wide-scroll row, or covered by a dropdown, answers honestly. */
  slotIdAtPoint(x: number, y: number): string | null {
    const found = this.rawTargetAtPoint(x, y);
    // The slot the document is leaving is never a target: over its own pane
    // (which, in expand mode, is the whole workspace) or its own "Here" tile the
    // drag is simply not over anything, so the label keeps naming the document
    // and letting go does nothing.
    return found !== null && found === this.chipDragSource?.id ? null : found;
  }

  private rawTargetAtPoint(x: number, y: number): string | null {
    const el = document.elementFromPoint(x, y);
    if (!(el instanceof Element)) return null;
    const tile = el.closest('[data-move-target]');
    if (tile instanceof HTMLElement) {
      const t = tile.dataset['moveTarget'] ?? null;
      if (t) return t;
    }
    const pane = el.closest('.pmd-pane');
    if (!(pane instanceof HTMLElement)) return null;
    const id = pane.dataset['slot'];
    return SLOT_IDS.find((s) => s === id) ?? null;
  }

  /** The slot whose title chip is being dragged, while a drag is live. */
  private chipDragSource: Slot | null = null;

  private moveTray: MoveTray | null = null;
  private moveTraySlots: MoveTraySlot[] = [];
  private moveTrayWindows: MoveTrayWindow[] = [];

  /** What dropping on `target` would do, for the label on the dragged chip. */
  describeDropTarget(target: string): string {
    return describeMoveTarget(target, this.moveTraySlots, this.moveTrayWindows);
  }

  /** A chip drag started: dress the row for dropping. EMPTY slots come back
   *  into the layout as drop zones (an empty pane is `hidden`, so the one
   *  place you'd most want to drop a doc wouldn't otherwise be on screen),
   *  occupied panes get an add-to-stack (or swap) overlay, and the move tray offers every slot
   *  plus another or a new window. */
  beginChipDrag(source: Slot): void {
    this.chipDragSource = source;
    this.rowEl.classList.add('pmd-multi-row-dragging');
    const swapOnPaneDrop = settings.get('swapOnPaneDrop');
    this.moveTraySlots = SLOT_IDS.map((id, i) => {
      const slot = this.slots[id];
      return {
        id,
        num: i + 1,
        name: slot.visible ? docDisplayName(slot.visible.host.displayName) : null,
        source: slot === source,
        swap: swapOnPaneDrop,
      };
    });
    // In expand mode the other panes stay out of sight: revealing an empty one
    // as a drop zone would squeeze the expanded pane for a target the occupied
    // slots can't match. The tray lists every slot, so it carries the drag.
    if (this.expandedSlot === null) {
      for (const id of SLOT_IDS) {
        const slot = this.slots[id];
        if (slot === source) continue;
        if (slot.stack.length > 0) slot.showAsOccupiedTarget(swapOnPaneDrop);
        else slot.showAsDropZone();
      }
    }
    this.moveTrayWindows = [];
    const tray = showMoveTray(this.moveTraySlots, this.moveTrayWindows, getElectronHost() !== null);
    this.moveTray = tray;
    void listMoveDocTargets().then((targets) => {
      if (this.moveTray !== tray) return; // the drag already ended
      this.moveTrayWindows = targets.map((t) => ({ ...t }));
      tray.setWindows(this.moveTrayWindows);
    });
  }

  /** The drag ended (dropped, cancelled, or abandoned): undo
   *  everything `beginChipDrag` and `highlightDropSlot` changed. */
  endChipDrag(): void {
    this.chipDragSource = null;
    this.rowEl.classList.remove('pmd-multi-row-dragging');
    for (const id of SLOT_IDS) this.slots[id].clearDropZone();
    this.moveTray?.destroy();
    this.moveTray = null;
  }

  /** Mark the hovered target as the pending destination. The source
   *  slot never lights up — dropping a doc back where it started is a
   *  no-op, and pretending otherwise would promise a move. */
  highlightDropSlot(source: Slot, target: string | null): void {
    const hot = target !== null && target !== source.id ? target : null;
    for (const id of SLOT_IDS) this.slots[id].setDropHighlight(id === hot);
    this.moveTray?.setHover(hot);
  }

  /** Commit a chip drag: move `source`'s visible doc to `target`, a slot id
   *  or a window (`win:new`, `win:<id>`).
   *
   *  Dropping onto an EMPTY slot is a plain move. Dropping onto an
   *  OCCUPIED one ADDS the document to that pane's stack — the same thing
   *  `sendDocToSlotN` does — and shows it there, with the pane's earlier
   *  documents one step back behind the ▾ switcher (Ctrl-Tab). The source
   *  pane shows whatever was under the dragged document, or empties if it
   *  held only that one. With the `swapOnPaneDrop` setting on it SWAPS
   *  instead: the target's visible doc comes back and takes over
   *  `source`'s now-empty spot (the behaviour before 2026-10-27, from the
   *  2026-09-12 field report that a stack-push read as a refused drop).
   *
   *  `arranging` suppresses the empty-workspace home-screen show: when the
   *  dragged document was the window's only one, releasing it passes
   *  through an all-empty instant before the push lands, which must not be
   *  mistaken for the workspace actually emptying out. */
  dropChipOnSlot(source: Slot, slotId: string): void {
    if (slotId.startsWith('win:')) {
      const win = slotId === 'win:new' ? 'new-window' : Number(slotId.slice(4));
      if (win !== 'new-window' && !Number.isFinite(win)) return;
      this.focusSlot(source);
      void moveFocusedDocToWindow(win);
      return;
    }
    const target = SLOT_IDS.find((s) => s === slotId);
    if (!target) return;
    const targetSlot = this.slots[target];
    if (targetSlot === source) return;
    // Dragged out of an expanded pane: the document should stay on screen. The
    // expansion follows it to its new slot (and survives the source emptying,
    // which would otherwise end expand mode).
    const wasExpanded = this.expandedSlot !== null;
    this.arranging = true;
    try {
      const incoming = source.releaseVisible();
      if (!incoming) return;
      // Swap: only the target's VISIBLE doc trades places — a stack member
      // further down stays exactly where it was, now one deeper.
      const displaced = settings.get('swapOnPaneDrop') ? targetSlot.releaseVisible() : null;
      // Displaced doc into source FIRST: each push re-focuses its slot, so
      // the incoming doc's push (target, always last) wins — focus lands
      // where the user actually dropped. A plain stack drop is just that
      // last push, which shows the incoming doc on top of the stack.
      if (displaced) source.push(displaced);
      targetSlot.push(incoming);
    } finally {
      this.arranging = false;
    }
    if (wasExpanded) this.setExpandedSlot(targetSlot);
    targetSlot.visible?.view.focus();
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

  /** Move-to-window's cleanup step: close whichever pane currently
   *  shows `uid` as its VISIBLE doc, no prompt — its bytes have
   *  already been confirmed delivered elsewhere. Searches every slot,
   *  not just the focused one: the move that led here can take a
   *  while (bytes serialization, an IPC round trip, maybe a second
   *  one), and the user is free to click around during that gap, so
   *  by the time this runs the doc's own slot may no longer be
   *  focused. If `uid` isn't visible anywhere any more — closed by
   *  the user in the meantime, or pushed under something else in its
   *  own slot's stack — this deliberately does nothing rather than
   *  disrupt whatever the user is now looking at; the worst case is a
   *  harmless duplicate left behind for them to close by hand. */
  closeSilentlyByUid(uid: string): void {
    for (const id of SLOT_IDS) {
      const slot = this.slots[id];
      if (slot.visible?.host.uid === uid) {
        slot.closeVisibleSilently();
        return;
      }
    }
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
   *  unsaved doc across all panes, without closing them. Gathers every dirty
   *  record up front and prompts for all of them AT ONCE — stacked, each
   *  card naming its own doc — rather than one blocking dialog per doc in
   *  sequence, since a lone unnamed "You have unsaved changes" dialog gave
   *  no clue which of several dirty panes it was even about. A single dirty
   *  doc still gets the plain single-card dialog (no group "Cancel" bar,
   *  same visual shape as any other close prompt). Returns false if the
   *  user cancels the batch, or if any per-doc save fails — the caller
   *  aborts the quit and the workspace is left untouched. */
  async promptSaveAllForQuit(): Promise<boolean> {
    const pending: { record: DocRecord; slot: Slot }[] = [];
    for (const id of SLOT_IDS) {
      const slot = this.slots[id];
      for (const rec of slot.stack) {
        if (rec.host.dirty) pending.push({ record: rec, slot });
      }
    }
    if (pending.length === 0) return true;

    const docs = await Promise.all(
      pending.map(async ({ record }) => ({
        uid: record.host.uid,
        name: record.host.displayName,
        pathMissing: await isHandlePathMissing(record.host.handle),
      })),
    );
    let results: Map<string, CloseDialogChoice> | null;
    if (docs.length === 1) {
      const choice = await confirmCloseUnsaved(docs[0]!.name, { pathMissing: docs[0]!.pathMissing });
      results = choice === 'cancel' ? null : new Map([[docs[0]!.uid, choice]]);
    } else {
      results = await confirmCloseUnsavedBatch(docs);
    }
    if (!results) return false;

    for (const { record, slot } of pending) {
      const choice = results.get(record.host.uid);
      if (!choice) continue;
      slot.showRecord(record); // surface it so the save prompt/dialogs have context
      this.focusSlot(slot); // save commands route via the focused doc
      if (choice === 'save') {
        if (!(await runSaveFlow())) return false;
      } else if (choice === 'saveAs') {
        if (!(await runSaveAsFlow())) return false;
      } else if (choice === 'discard') {
        void clearJournalForRecord(record);
      }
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
    // The pane's disk badge freezes while read mode is active (same
    // suppression the single-doc window's badge already has) — refresh
    // so entering/leaving read mode catches it up immediately.
    this.focusedSlot?.refreshDiskBadge();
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
    // (The prompt only offers "New window" when asked to; never here.)
    if (!target || target === 'new-window') return;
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


  /** Flip the autosave state of the focused pane's visible doc.
   *  Per-pane just like read mode — toggling on one pane leaves
   *  other open docs untouched. Refreshes that pane's own chip
   *  directly (every entry point — the chip button, a keybinding,
   *  the ribbon command — lands here, so this is the one place that
   *  needs to keep the chip in sync). */
  toggleFocusedAutosave(): void {
    const slot = this.focusedSlot;
    const rec = slot?.visible;
    if (!slot || !rec) return;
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
    slot.refreshChipSaveState();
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

  /** Live view / linked-copy counts in the focused pane's doc — backs the
   *  autosave button's "paused" tooltip in multi-pane mode. `{views: 0,
   *  copies: 0}` when no pane is focused (nothing to pause). */
  getFocusedLiveLinkCounts(): { views: number; copies: number } {
    const rec = this.focusedSlot?.visible;
    if (!rec) return { views: 0, copies: 0 };
    return docLiveLinkCounts(rec.view.state.doc);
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
          if (opts?.raise) {
            const reveal = jumpRevealNeeded(
              slot.paneHidden,
              this.expandedSlot !== null && this.expandedSlot !== slot,
            );
            slot.showRecord(rec); // no-op when already visible
            // A hidden pane, or one under another pane's expansion, would take the
            // jump out of sight: bring it back, and say so.
            if (reveal === 'show-over-expanded') this.setExpandedSlot(slot);
            else if (reveal === 'unhide') this.focusSlot(slot); // focusSlot unhides
            if (reveal !== 'none') showToast(jumpRevealToast(reveal, rec.host.filename));
          }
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

  /** Snapshot of the visible doc in each slot with a real on-disk path
   *  (Electron only — a web `FileSystemFileHandle` isn't a string and
   *  can't be replayed at boot), in slot order. Used to remember this
   *  window's workspace when it closes, for the home screen's "reopen
   *  this workspace" suggestion. Fewer than 2 qualifying docs isn't a
   *  workspace worth suggesting — callers filter on length themselves. */
  getWorkspaceSnapshot(): { handle: string; filename: string; format: 'cmir' | 'docx' | null }[] {
    const docs: { handle: string; filename: string; format: 'cmir' | 'docx' | null }[] = [];
    for (const id of SLOT_IDS) {
      const rec = this.slots[id].visible;
      if (rec && typeof rec.host.handle === 'string' && rec.host.handle) {
        docs.push({ handle: rec.host.handle, filename: rec.host.displayName, format: rec.host.format });
      }
    }
    return docs;
  }

  /** Silently restore a set of docs (from `getWorkspaceSnapshot`) into
   *  slots 1..N in order, bypassing the slot picker entirely — used
   *  right after boot when the user picks a "reopen this workspace"
   *  home-screen suggestion, not from a normal Open action. Skips (and
   *  toasts about) any entry that fails to read rather than aborting
   *  the whole restore, since one moved/deleted file shouldn't block
   *  the rest of the workspace from coming back. */
  async restoreWorkspaceFromPaths(
    entries: { handle: string; filename: string; format: 'cmir' | 'docx' | null }[],
  ): Promise<void> {
    const electron = getElectronHost();
    if (!electron) return;
    for (let i = 0; i < entries.length && i < SLOT_IDS.length; i++) {
      const entry = entries[i]!;
      if (await isFileOpenInAnotherWindow(entry.handle)) {
        showToast(`"${entry.filename}" is already open in another window.`);
        continue;
      }
      let file: Awaited<ReturnType<typeof electron.readFileAtPath>>;
      try {
        file = await electron.readFileAtPath(entry.handle);
      } catch {
        file = null;
      }
      if (!file) {
        showToast(`Couldn't reopen "${entry.filename}" — file moved or deleted.`);
        continue;
      }
      await this.loadOpenedIntoSlot(
        { name: file.name, bytes: file.bytes, handle: file.handle },
        SLOT_IDS[i]!,
      );
    }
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

  /** The record with `uid` and the slot holding it, searched across every
   *  slot's full stack (a stacked, non-visible doc counts). */
  private findRecordByUid(uid: string): { slot: Slot; record: DocRecord; rec: DocRecord } | null {
    for (const id of SLOT_IDS) {
      const slot = this.slots[id];
      const rec = slot.stack.find((r) => r.host.uid === uid);
      if (rec) return { slot, record: rec, rec };
    }
    return null;
  }

  /** `getFocusedFile` for a specific doc, wherever it is — a save flow
   *  pins the doc it started from and reads it back by uid, so focus
   *  moving mid-save can't redirect the result to another pane. */
  getFileForUid(uid: string): {
    filename: string;
    handle: unknown | null;
    format: DocFormat | null;
    docId: string | null;
    uid: string;
    dirty: boolean;
  } | null {
    const found = this.findRecordByUid(uid);
    if (!found) return null;
    const h = found.rec.host;
    return { filename: h.displayName, handle: h.handle, format: h.format, docId: h.docId, uid: h.uid, dirty: h.dirty };
  }

  /** Whether the pane holding `view` has its lay-speaking readout on. False
   *  for a view that isn't one of this window's documents. */
  laySpeakingForView(view: EditorView): boolean {
    return this.findRecordForView(view)?.record.laySpeaking ?? false;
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
    // Save-As may have minted a handle for a brand-new doc, or changed
    // format — either flips the autosave-effective state this chip shows.
    slot.refreshChipSaveState();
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
      reportReloadFailure(
        `Couldn't reload "${docDisplayName(record.host.displayName)}" — the file is no longer readable at its location.`,
      );
      return;
    }
    let parsed: { doc: PMNode; threads: import('./comments-plugin.js').Thread[]; docId: string | null };
    try {
      const bytes = await maybeDecryptForOpen(file.bytes, file.name);
      parsed = file.format === 'docx' ? await openDocxOffThread(bytes) : parseNative(bytes);
    } catch (err) {
      if (err instanceof OpenCancelledError) return;
      reportReloadFailure(
        `Couldn't reload "${docDisplayName(record.host.displayName)}": ${err instanceof Error ? err.message : String(err)}`,
      );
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
    // The fresh record's outline starts at the default depth; carry over
    // which headings were open.
    const navState = record.navPanel.captureViewState();
    // Where the caret and the reading line were, so reload does not drop you
    // at the top of the document.
    const savedPosition = captureReloadPosition(record.view);
    // Closing the old record clears the speech designation; the reloaded
    // document is the same document, so it keeps it.
    const wasSpeech = getSpeechDocResolver().isSpeechByUid(record.host.uid);
    // Only this document changes: it goes back into the same place in its
    // slot's stack, and the layout (which pane is expanded, which are
    // hidden, whether this outline was closed) is left exactly as it was.
    const stackIndex = slot.stack.indexOf(record);
    const shownBefore = slot.visible;
    const paneHiddenBefore = slot.paneHidden;
    const navHiddenBefore = slot.navHidden;
    record.host.setDirty(false); // discarding is the option's stated effect: close without prompting
    this.reloadingSlot = slot;
    let fresh: DocRecord;
    try {
      await slot.closeRecord(record);
      fresh = buildDocRecord(file.name, parsed.doc, slot, {
        handle: file.handle,
        format: file.format,
        docId: parsed.docId,
        threads: parsed.threads,
      });
      slot.push(fresh, stackIndex);
      // A stacked-behind document stays behind.
      if (shownBefore && shownBefore !== record) slot.showRecord(shownBefore);
    } finally {
      this.reloadingSlot = null;
    }
    slot.paneHidden = paneHiddenBefore;
    slot.navHidden = navHiddenBefore;
    this.applyExpandedState();
    fresh.navPanel.restoreViewState(navState);
    restoreReloadPosition(fresh.view, savedPosition);
    if (wasSpeech) {
      getSpeechDocResolver().setSpeech(fresh.view);
      this.refreshSpeechChips();
    }
    this.focusSlot(slot);
    noteReloaded(file.handle);
    clearReloadFailure();
    showToast(`Reloaded “${file.name}” from disk.`);
  }

  /** A clean document follows the file when another device saves it (see
   *  disk-auto-apply.ts). Works on any record, visible or stacked behind. */
  async autoApplyDiskChange(handle: string): Promise<AutoApplyOutcome> {
    const found = this.findRecordByHandle(handle);
    if (!found) return 'skipped';
    const rec = found.record;
    return autoApplyDiskChange(handle, {
      view: rec.view,
      isCurrent: () => this.findRecordByHandle(handle)?.record === rec,
      isDirty: () => rec.host.dirty,
      isSuppressed: () => rec.readMode || getTimerState().poppedOut,
      inSession: () => collabCopresenceFor(rec.host.uid) != null,
      hasLiveLinks: () => docLiveLinkCount(rec.view.state.doc) > 0,
      // Clean, and past every in-flight save's token.
      markClean: () => rec.host.resetClean(),
      claimBaseline: () => registerDocPath(handle),
    });
  }

  /** Pill action "Keep mine as a copy" for the pane holding `handle` —
   *  same "commands route via the focused doc" pattern
   *  `promptSaveAllForQuit` already uses: surface the record, focus its
   *  slot, then run the ordinary (focus-scoped) save action. */
  async keepMineAsCopyForHandle(handle: string): Promise<void> {
    const found = this.findRecordByHandle(handle);
    if (!found) return;
    found.slot.showRecord(found.record);
    this.focusSlot(found.slot);
    await saveActiveAsConflictedCopy();
  }

  /** Pill action "Keep mine" (overwrite) for the pane holding `handle`
   *  — see `keepMineAsCopyForHandle`. */
  async overwriteForHandle(handle: string): Promise<void> {
    const found = this.findRecordByHandle(handle);
    if (!found) return;
    found.slot.showRecord(found.record);
    this.focusSlot(found.slot);
    await saveActiveForcingDisk();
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

  /** The slot whose document a reload is swapping in place, or null. While
   *  set, that slot emptying and refilling must not touch the layout. */
  private reloadingSlot: Slot | null = null;

  holdsLayoutFor(slot: Slot): boolean {
    return this.reloadingSlot === slot;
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
    this.refreshHiddenChip();
  }

  /** Handle a slot becoming empty — if it had focus, transfer to
   *  the next active slot (or clear focus). */
  handleSlotEmptied(slot: Slot): void {
    this.refreshHiddenChip();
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
   *  before loading, since the user didn't pre-choose a destination.
   *  Offers "New window" alongside the three slots (Electron only —
   *  gated by `canSpawnWindow` inside `promptForSlot`) so opening a
   *  doc while the workspace is full doesn't force replacing one of
   *  the three you already have open. */
  async onFileOpen(opened: OpenedFile): Promise<void> {
    if (await this.surfaceDuplicateIfOpen(opened)) return;
    const choice = await this.promptForSlot(opened.name, { allowNewWindow: true });
    if (!choice) return;
    if (choice === 'new-window') {
      const format = formatFromFilename(opened.name) ?? 'docx';
      try {
        await getHost().spawnWindow({
          filename: opened.name,
          bytes: opened.bytes,
          // spawnWindow is Electron-only (canSpawnWindow, checked before
          // this option is even offered); a web FileSystemFileHandle
          // can't cross to a new window.
          handle: typeof opened.handle === 'string' ? opened.handle : null,
          format,
          uid: null,
          // A doc arriving here from another window's "Move to…" (or
          // a chain of them) carries markDirty when it had unsaved
          // edits there — forward it, or a second hop through "New
          // window" silently drops the flag and the new window shows
          // "no unsaved changes" on content that was never written
          // to `handle`'s actual disk file.
          markDirty: opened.markDirty,
        });
      } catch (err) {
        console.error('Spawn window failed:', err);
        showToast(`Failed to open in a new window: ${err instanceof Error ? err.message : err}`);
      }
      return;
    }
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
    // 'new-window' is never returned here (no `allowNewWindow`), but the
    // fork's shared return type carries it.
    if (!choice || choice === 'new-window') return;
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

  /** No document in any slot — the window a reopened workspace window can
   *  fill in place instead of spawning another. */
  hasNoDocs(): boolean {
    return SLOT_IDS.every((id) => this.slots[id].stack.length === 0);
  }

  /** Whether `path` is already open in one of this window's slots. */
  async hasDocAtPath(path: string): Promise<boolean> {
    return (await this.findOpenRecordByHandle(path)) !== null;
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

  /** Show the inline "Send to slot…" picker; resolves with the chosen
   *  slot, `'new-window'` if `opts.allowNewWindow` was set and the user
   *  picked that instead, or null if the user cancels. The New Window
   *  option only renders when the host can actually spawn one
   *  (Electron) — callers that pass `allowNewWindow: true` on a host
   *  that can't just get the plain slot picker, same as before. */
  private promptForSlot(
    filename: string,
    opts: { allowNewWindow?: boolean; heading?: string } = {},
  ): Promise<SlotId | 'new-window' | null> {
    const offerNewWindow = !!opts.allowNewWindow && getHost().canSpawnWindow;
    // An empty workspace has nothing to choose between: every slot is
    // (empty), and a new window would just be another empty workspace.
    // This is the window a doc opened via "New window" boots into, so
    // asking there made every such open a two-step where the second
    // step had one real answer.
    if (SLOT_IDS.every((id) => this.slots[id].stack.length === 0)) {
      return Promise.resolve(SLOT_IDS[0]!);
    }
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
      const finish = (choice: SlotId | 'new-window' | null): void => {
        popOverlay(overlayToken);
        removeKeys();
        overlay.remove();
        restoreFocus();
        resolve(choice);
      };
      const dialog = document.createElement('div');
      dialog.className = 'pmd-route-dialog pmd-slot-picker';
      const header = document.createElement('div');
      header.className = 'pmd-route-header';
      // `heading` for callers where "Open X into…" is the wrong verb —
      // a new document isn't being opened from anywhere.
      header.textContent = opts.heading ?? `Open ${filename} into…`;
      dialog.appendChild(header);
      // A close ✕ in the top-right (same outcome as Cancel / Esc).
      const closeX = document.createElement('button');
      closeX.type = 'button';
      closeX.className = 'pmd-route-x';
      closeX.setAttribute('aria-label', 'Close');
      closeX.title = 'Close (Esc)';
      closeX.textContent = '×';
      closeX.addEventListener('click', () => finish(null));
      dialog.appendChild(closeX);
      const keyHint = (key: string): HTMLElement => {
        const kbd = document.createElement('kbd');
        kbd.className = 'pmd-route-kbd';
        kbd.textContent = key;
        return kbd;
      };
      if (offerNewWindow) {
        const newWindowBtn = document.createElement('button');
        newWindowBtn.type = 'button';
        newWindowBtn.className = 'pmd-route-btn pmd-route-btn-new-window';
        newWindowBtn.innerHTML =
          '<strong>New window</strong><br><span>Open in a fresh three-pane workspace</span>';
        newWindowBtn.appendChild(keyHint('0'));
        newWindowBtn.addEventListener('click', () => finish('new-window'));
        dialog.appendChild(newWindowBtn);
      }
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
        btn.appendChild(keyHint(String(SLOT_IDS.indexOf(id) + 1)));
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
      // Esc cancels; 1 / 2 / 3 pick the corresponding slot; 0 is New window
      // (same keys as the desktop window chooser). Skips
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
        if (offerNewWindow && e.key === '0') {
          finish('new-window');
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
      markDirty: opened.markDirty,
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

  /** Create an empty doc directly in `target`, no picker — used by a
   *  pane's own "+ New" button, which already names its slot. */
  async newDocIntoSlot(target: SlotId): Promise<void> {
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

  /** Create an empty doc in the first empty slot (falling back to the
   *  focused slot, then slot1). Used by the home screen's "New" tile,
   *  which shows only when the workspace is empty — there's no picker to
   *  run since nothing is ambiguous. */
  async newDocIntoFirstEmptySlot(): Promise<void> {
    const target =
      SLOT_IDS.find((id) => this.slots[id].stack.length === 0) ??
      this.focusedSlot?.id ??
      'slot1';
    await this.newDocIntoSlot(target);
  }

  /** Ribbon/keyboard New command's handler: shows the same "which
   *  slot, or a new window?" picker as Open (`onFileOpen`) instead of
   *  silently guessing. An empty pane is hidden from view until
   *  something's loaded into it (`applyExpandedState`'s `stack.length
   *  > 0` visibility rule), so without this picker the only "new doc"
   *  affordances a user can actually see are a pane's own "+ New"
   *  footer button — which stacks into THAT pane specifically, not an
   *  empty one — or spawning a whole separate window; there was no way
   *  to reach an empty pane that's merely hidden, not absent. */
  async newDocWithPicker(): Promise<void> {
    const choice = await this.promptForSlot('Untitled', {
      allowNewWindow: true,
      // Matches main's cross-window chooser ("New document in:"), which
      // is the step immediately before this one when more than one
      // three-pane window is open.
      heading: 'New document in…',
    });
    if (!choice) return;
    if (choice === 'new-window') {
      try {
        await getHost().spawnWindow(blankSpawnPayload());
      } catch (err) {
        console.error('Spawn window failed:', err);
        showToast(`Failed to open a new window: ${err instanceof Error ? err.message : err}`);
      }
      return;
    }
    await this.newDocIntoSlot(choice);
  }

  /** Create a fresh unsaved doc to hold a joining/resuming co-editing
   *  session: slot picker first, record after. Returns the new record's
   *  uid, or null when the user cancels the picker. The caller registers
   *  the session under this uid and refreshes plugins — the Loro binding
   *  then replaces the blank content with the session's CRDT state. */
  async createSessionDocIntoSlot(): Promise<string | null> {
    const target = await this.promptForSlot('collaboration session');
    // 'new-window' is never actually returned here — this call doesn't
    // pass `allowNewWindow` — but the shared return type carries it.
    if (!target || target === 'new-window') return null;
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
    // 'new-window' is never actually returned here — this call doesn't
    // pass `allowNewWindow` — but the shared return type carries it.
    if (!target || target === 'new-window') return;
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
    // `.docx` (Verbatim parity) by default, `.cmir` to keep any live
    // views/linked copies live (both formats autosave). The user can
    // still Save As to flip format later.
    const record = buildDocRecord(filename, doc, slot, {
      handle: null,
      format,
    });
    slot.push(record);
    // `slot.push` focused the new view. Cursor placement:
    //   - With pocket: drop into the trailing paragraph so the
    //     first ` press inserts BELOW the pocket rather than
    //     inside it. Position math: pocket node occupies
    //     [0, pocket.nodeSize); the cursor sits just inside the
    //     trailing line (one deeper when it's an analytic_unit).
    //   - Without pocket: inside the only line.
    const cursorPos = includePocket
      ? doc.firstChild!.nodeSize + seedCursorOffset(doc.lastChild!)
      : seedCursorOffset(doc.firstChild!);
    const tr = record.view.state.tr.setSelection(
      TextSelection.create(record.view.state.doc, cursorPos),
    );
    record.view.dispatch(tr);
    // Same visibility guard as newDocIntoSlot: an expand-obscured pane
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
  /** Recompute every pane's same-name path hint from all open docs in
   *  this window — stacked-behind docs count, not just the visible ones. */
  refreshDuplicatePaths(): void {
    if (!this.slots) return; // a slot refreshing its chip while the shell is still constructing
    const docs = SLOT_IDS.flatMap((id) =>
      this.slots[id].stack.map((r) => ({ uid: r.host.uid, filename: r.host.displayName, handle: r.host.handle })),
    );
    const paths = duplicateNamePaths(docs);
    for (const id of SLOT_IDS) {
      const slot = this.slots[id];
      slot.setChipPath(slot.visible ? (paths.get(slot.visible.host.uid) ?? null) : null);
    }
  }

  refreshSpeechChips(): void {
    const speechView = getSpeechDocResolver().getSpeechView();
    for (const id of SLOT_IDS) {
      const slot = this.slots[id];
      const isSpeech = !!speechView && slot.visible?.view === speechView;
      slot.paneEl.classList.toggle('pmd-pane-speech', isSpeech);
      slot.setSpeechState(isSpeech);
      slot.setStackHasSpeech(slot.stack.some((r) => getSpeechDocResolver().isSpeechByUid(r.host.uid)));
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
    makeStyledBlock(),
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

/** True when this window's workspace holds no document (or the shell
 *  isn't active). */
export function workspaceIsEmpty(): boolean {
  return !shell || shell.hasNoDocs();
}

/** Whether `path` is already open in this window's workspace. */
export async function workspaceHasPath(path: string): Promise<boolean> {
  return shell ? shell.hasDocAtPath(path) : false;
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
    /** Mount already-dirty (a cross-window move: these bytes are the
     *  source pane's live state, not necessarily what `handle` holds
     *  on disk). Defaults to clean, matching every other opener. */
    markDirty?: boolean;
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
      if (tx.docChanged && !isBenchmarkActive() && !record.group && !tx.getMeta(DISK_SYNC_META)) {
        // (A patch from the file on disk is the saved state, not an edit;
        // for a document with several views the group notes the edit once
        // per change — see startViewGroup — not each view.)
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
        // rebuild refreshes lastSeenIds.
        if (isSyncOrigin(tx)) record.navPanel.applyMaxLevelToNewHeadings();
        if (record.heavyUpdateTimer !== null) {
          cancelIdle(record.heavyUpdateTimer);
        }
        record.heavyUpdateTimer = scheduleIdle(() => {
          record.heavyUpdateTimer = null;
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
        }, 200);
      }
      // Selection-only changes refresh just this pane's word-count
      // readout so the read time reflects the selection immediately,
      // mirroring single-pane. `liveSelectionWordCount` needs it only
      // when a range is involved on either side; `liveContainerReadTime`
      // needs every selection change, cursor moves included — the
      // enclosing container follows the caret. (`liveRemainingReadTime`
      // counts from the pane's scroll position, so a caret move needs no
      // refresh for it — see `watchScrollForRemaining`.) Cheap: the
      // whole-doc count is cached per doc and the container count per
      // container.
      else if (
        !prevState.selection.eq(next.selection) &&
        ((settings.get('liveSelectionWordCount') &&
          (!prevState.selection.empty || !next.selection.empty)) ||
          settings.get('liveContainerReadTime'))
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
    useLay: () => record.laySpeaking,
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
            // Fork: each pane has its own Save / Autosave chip buttons, so
            // the pane(s) showing this document flash theirs.
            const views = anchor.record.group?.records ?? [anchor.record];
            for (const r of views) {
              r.autosaveError = false;
              r.owner.refreshChipSaveState();
              if (r.owner.visible === r) r.owner.flashChipSaveSuccess(r);
            }
            reportAutosaveSuccess();
          },
          onAutosaveFailure: (err) => {
            anchor.record.autosaveError = true;
            anchor.record.owner.refreshChipSaveState();
            reportAutosaveFailure(anchor.record.host.displayName, err);
          },
          onAutosavePaused: () => anchor.record.owner.refreshChipSaveState(),
          // One guard-line throw must not kill this record's autosave for
          // the session (same as the single-doc host).
          onAutosaveCrash: (err) => reportAutosaveFailure(anchor.record.host.displayName, err),
        },
      ),
    // New docs always start with read mode OFF. The user toggles
    // it per-pane via the ribbon command after opening.
    readMode: false,
    // The file's remembered choice (per path — see lay-speaking-store.ts),
    // else the Default read-time speed setting; toggled per-pane by clicking
    // that pane's footer readout.
    laySpeaking: isLaySpeakingForPath(opts.handle, defaultLaySpeaking()),
    readerView: false,
    zoomPct: settings.get('defaultZoomPct'),
    // Autosave is per-pane in multi-doc — same intent as read mode.
    // On by default (2026-09-07, fork); a file the user previously turned
    // autosave OFF for restores that choice across close + reopen (keyed
    // by path — see autosave-prefs-store.ts). A further view of a document
    // takes the document's setting.
    autosaveEnabled: opts.share ? opts.share.from.autosaveEnabled : isAutosaveOnForPath(opts.handle),
    autosaveError: false,
    // Fresh doc: clean (a move-to-window handoff marks itself dirty right
    // after — see `markDirty`). Flipped on first doc-changing transaction;
    // cleared on a successful save.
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
    // A cross-window move hands over unsaved bytes: mount it dirty.
    if (opts.markDirty) record.host.setDirty(true);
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
  setMultiDocAutoApply((handle) => shell!.autoApplyDiskChange(handle));
  enableMultiDocMode({
    onFileOpen: (file) => shell!.onFileOpen(file),
    onFilesOpen: (files) => shell!.onFilesOpen(files),
    showInContext: (req) => shell!.showInContext(req),
    onNewDocDefaultSlot: () => shell!.newDocIntoFirstEmptySlot(),
    // The ribbon / keyboard New command. Declared and implemented in
    // 9a24d0d but never passed here, so New in a three-pane window fell
    // through to `createNewDocLocally`'s spawn-a-window fallback for
    // four days — the exact behaviour that commit set out to replace.
    onNewDocWithPicker: () => shell!.newDocWithPicker(),
    onCloseFocusedSilently: (uid) => shell!.closeSilentlyByUid(uid),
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
    getFileForUid: (uid) => shell!.getFileForUid(uid),
    setFileForUid: (uid, f) => shell!.setFileForUid(uid, f),
    setDocIdForUid: (uid, id) => shell!.setDocIdForUid(uid, id),
    laySpeakingForView: (view) => shell!.laySpeakingForView(view),
    getFocusedLiveLinkCounts: () => shell!.getFocusedLiveLinkCounts(),
    setFocusedDocId: (id) => shell!.setFocusedDocId(id),
    findViewForDocId: (id, opts) => shell!.findViewForDocId(id, opts),
    getAllFilenames: () => shell!.getAllFilenames(),
    getFilenameForUid: (uid) => shell!.filenameForUid(uid),
    getDocIdForUid: (uid) => shell!.docIdForUid(uid),
    createSessionDoc: () => shell!.createSessionDocIntoSlot(),
    setFilenameForUid: (uid, name) => shell!.setFilenameForUid(uid, name),
    promptSaveAllForQuit: () => shell!.promptSaveAllForQuit(),
    flashFocusedChip: () => shell!.flashFocusedChip(),
    onRecoveredDoc: (entry) => shell!.onRecoveredDoc(entry),
    journalAll: () => shell!.journalAll(),
    anyDirty: () => shell!.anyDirty(),
    flushJournals: () => shell!.flushJournals(),
    reduceToFocusedForModeSwitch: () => shell!.reduceToFocusedForModeSwitch(),
    getOpenHandles: () => shell!.getAllHandles(),
    toggleAllNav: () => shell!.toggleAllNav(),
    showAllNav: () => shell!.setAllNavHidden(false),
    getWorkspaceSnapshot: () => shell!.getWorkspaceSnapshot(),
    restoreWorkspaceFromPaths: (entries) => shell!.restoreWorkspaceFromPaths(entries),
  });
}
