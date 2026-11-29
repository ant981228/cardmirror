/**
 * Editor entry module.
 *
 * Mounts the ProseMirror EditorView with our schema and wires the
 * surrounding chrome: ribbon commands, open/save flows, autosave +
 * crash-recovery journaling, speech-doc routing, and the hooks the
 * multi-pane / mobile shells install to take over per-pane state.
 */

import { ensureDocxHeaderBookmark } from './quick-card-link-io.js';
import { linkToHeadingAt, sliceOfHeading } from './quick-card-link.js';
import { addPiecesToDropzone } from './dropzone-send.js';
import { EditorState, Plugin, Selection, TextSelection, type Command, type Transaction } from 'prosemirror-state';
import { serializeRangesForClipboard, serializeNodesForClipboard } from './clipboard-slice.js';
import { EditorView } from 'prosemirror-view';
import { keymap } from 'prosemirror-keymap';
import { redo, undo } from 'prosemirror-history';
import { docRedoDepth } from './doc-views.js';
import { RemoteWindow } from './remote-window.js';
import { docHostAvailable } from './doc-host-client.js';
import { editorHistory } from './history-plugin.js';
import { repeatLastActionPlugin, repeatLastAction, noteCommandRun, type RepeatKey } from './repeat-last-action.js';
import { applyNumberingExport, exportFreezesNumbering, type NumberingExportMode } from './numbering-bake.js';
import { collectCardsWithMatchingCite } from './copy-matching-cite.js';
import { baseKeymap } from 'prosemirror-commands';
import { Node as PMNode, Fragment, type Slice, type Mark } from 'prosemirror-model';
import { schema, newHeadingId } from '../schema/index.js';
import { toDocx, serializeNative, serializeNativeAsync, parseNative, parseNativeSalvage, NativeDamagedError, readDocIdFromBytes, stampDocId, setSaveHealListener } from '../index.js';
import { openDocxOffThread } from './docx-open.js';
import { transformForExport, countMarkedCards, countStarred, bakesUnreadRedOnSave } from '../export/transform-for-export.js';
import { nativeBytesToDocx } from './native-to-docx.js';
import type { Thread, Comment } from './comments-plugin.js';
import type { LocalComment } from './learn-store.js';
import { NavigationPanel, setNavCommandRunner } from './nav-panel.js';
import { setShortcutHintResolver } from './menu-shortcut-hint.js';
import { initUpdateChip } from './update-chip.js';
import { mountTimerUI } from './timer-ui.js';
import { mountTimerPace, refreshTimerPace, speechClockStarted } from './timer-pace.js';
import { mountPaceMarker, paceBarFor, refreshPaceMarker } from './pace-marker.js';
import { clearAutosavePausedNotice, noteAutosavePausedByLinks } from './autosave-links-notice.js';
import {
  mountAutoScrollTimerLink,
  startClockWithAutoScroll,
} from './auto-scroll-timer-link.js';
import { mountAutoScrollSpeedPopup } from './auto-scroll-speed-popup.js';
import { openPerfStats } from './perf-stats-ui.js';
import { initTimerAudio } from './timer-audio.js';
import {
  getTimerState as getTimerStateNow,
  pauseTimer as pauseTimerNow,
  reconcileTimerPopout,
  setTimerPoppedOut,
  setTimerVisible,
  subscribeTimer,
} from './timer-state.js';
import { cycleTimerProfile, TIMER_PROFILE_LABELS } from './timer-profile.js';
import { isBenchmarkActive, setBenchmarkActive } from './benchmark-state.js';
import { openReference } from './reference-ui.js';
import {
  getSpeechDocResolver,
  installSpeechDocResolver,
} from './speech-doc-registry.js';
import {
  sendToSpeech as runSendToSpeech,
  takeSendSlice,
  takeSendPieces,
  resolveCursorStructureRange,
  buildDeleteStructureTr,
  installIncomingSpeechSliceHandler,
} from './speech-doc-send.js';
import { promptForChoice, promptForText, promptForRouteChoice, addRouteKeyHint, alertDialog, confirmDialog, installModalKeys, armDialogFocus, setModalKeyPassThrough } from './text-prompt.js';
import { pushOverlay, popOverlay, isTopOverlay, isAnyOverlayOpen } from './overlay-stack.js';
import { notifyKeyBlocked, CLOSE_DIALOG_FIRST } from './blocked-key.js';
import { positionFloatingMenu } from './context-menu-position.js';
import { registerOpenContextMenu, clearOpenContextMenu } from './context-menu-registry.js';
import { openDocMenu } from './doc-menu-ui.js';
import { createReference } from './create-reference.js';
import { showToast } from './toast.js';
import { filePathOf } from './file-drag.js';
import { installDocHeader, type DocHeader } from './doc-header.js';
import { maybeDecryptForOpen, OpenCancelledError, UnsupportedEncryptionError } from './open-encrypted.js';
import { CLIPBOARD_BUSY_MESSAGE, writeClipboardHtml } from './clipboard-write.js';
import { buildCutInPlacePlugin, installCutInPlaceContext } from './cut-in-place.js';
import { suppressGuiSelectAll } from './editable-target.js';
import { openSelectSpeechDocModal, setSpeechDocViewsResolver } from './select-speech-doc-ui.js';
import { dropzoneStore, deriveDropzoneLabel } from './dropzone-store.js';
import { DropzoneController } from './dropzone-ui.js';
import { mountPairingPills, initPairingWiring } from './pairing/pairing-wiring.js';
import {
  setReceivedInsertNavHook, insertMostRecentReceived, RECEIVE_NEEDS_DOC_MESSAGE } from './pairing/inbox-insert.js';
import { openReceivedInbox, previewMostRecentReceived } from './pairing/receive-pill-ui.js';
import { sendViewToStarred } from './pairing/send-to-starred.js';
import { sendViewToRecipient } from './pairing/send-to-recipient.js';
import { installExternalConsent } from './external-consent-ui.js';
import { warnIfSlow } from './save-watchdog.js';
import { installExternalInsertHost } from './external-insert-host.js';
import { installExternalReplaceHost } from './external-replace-host.js';
import { installExternalInsertAfterHost } from './external-insert-after-host.js';
import { installPluginRegistry, onUserCommandsChanged, setUserCommands } from './plugin-registry.js';
import { applyCustomStyle, customStyleCommandId, type CustomStyle } from './custom-styles.js';
import { createPluginApi } from './plugin-api.js';
import { installPluginJumpHost } from './plugin-jump-host.js';
import { isPluginEnabled, reconcilePluginState } from './plugins-store.js';
import { appVersion } from './install-info.js';
import {
  decodeModeSwitchMarker,
  encodeModeSwitchMarker,
  modeSwitchDirtyMap,
  type ModeSwitchDoc,
} from './mode-switch.js';
import {
  isFileOpenInAnotherWindow,
  installWindowCoordination,
} from './window-coordination.js';
import { resolveMobileLayout } from './mobile-layout.js';
import { mobilePlugin, setMobileShellActive } from './mobile-plugin.js';
import { installCardCutterGate, cardCutterActive } from './card-cutter-gate.js';
import { installPluginCommunityGate } from './plugin-community-gate.js';
import { openCutLaunchSheet } from './card-cutter-ui.js';
import { setCutterDocIdProvider } from './card-cutter-port.js';
import {
  quickCardsStore,
  buildQuickCard,
  distinctTags,
  findDuplicate,
} from './quick-cards-store.js';
import { openQuickCardAdd } from './quick-card-add-ui.js';
import { quickCardsManageUI } from './quick-cards-manage-ui.js';
import {
  quickCardSearchUI,
  openQuickCardTagPicker,
  prewarmQuickCardFiles,
} from './quick-card-search-ui.js';
import { getFileIndexClient } from './file-search-client.js';
import {
  learnStore,
  loadLearnStore,
  localToday,
  setShowInContextHandler,
  type ShowInContextRequest,
} from './learn-store-host.js';
import { buildDescriptor, resolveDescriptor, type AnchorDescriptor } from './learn-anchor.js';
import { countSelectionImages } from './ai/explain-context.js';
import { preciseScrollIntoView } from './precise-scroll.js';
import {
  startAutoScroll,
  stopAutoScroll,
  isAutoScrolling,
  stopAutoScrollIfOtherView,
} from './auto-scroll.js';
import { printDocument, installPrintListeners, type PrintOptions } from './print-doc.js';
import {
  captureViewportAnchor,
  restoreViewportAnchor,
  type ViewportAnchor,
} from './scroll-anchor.js';
import { voicePlugin } from './voice/plugin.js';
import { VoiceController } from './voice/controller.js';
import { installHoldToDictate } from './voice/hold-key.js';
import { openVoiceCalibration } from './voice/calibrate.js';
import { setVoiceCalibrationOpener } from './voice/hooks.js';
import { openCardEditor } from './learn-create-ui.js';
import { openLearnManage } from './learn-manage-ui.js';
import { openBulkConvert, runConvertSingleFileWeb } from './bulk-convert-ui.js';
import { openBulkCompress, runCompressSingleFileWeb } from './bulk-compress-ui.js';
import { bulkCompressEnabled } from './bulk-compress-gate.js';
import { openClean, runCleanSingleFileWeb } from './clean-ui.js';
import { openDocDiff } from './doc-diff-ui.js';
import { homeScreen, type HomeScreenCallbacks } from './home-screen.js';
import { currentTakeoverTitle, isTakenOver, onTakeoverChange } from './window-takeover.js';
import { recordRecent, recordClosedDocs, removeRecent, listRecents, clearRecents, subscribeRecents, type RecentFile } from './recents-store.js';
import { recordRecentWorkspace, type RecentWorkspace } from './recent-workspaces-store.js';
import { buildMenuRecents } from './menu-recents.js';
import {
  reportWindowWorkspace,
  rolloverLastWorkspace,
  lastWorkspace,
  saveLayoutNow,
  setWindowWorkspaceName,
  installWindowCloseForget,
  type WorkspaceDoc,
  type WorkspaceSnapshot,
  type WorkspaceWindow,
} from './workspace-store.js';

/** sessionStorage marker a mode-switch reload leaves for itself.
 *  Declared up here because the three-pane boot block below runs
 *  during module evaluation and reads it before the mode-switch
 *  helpers further down would have been reached. */
const MODE_SWITCH_MARKER_KEY = 'cardmirror:mode-switch-recovery';
import { isAutosaveOnForPath, setAutosaveForPath } from './autosave-prefs-store.js';
import { isLaySpeakingForPath, setLaySpeakingForPath } from './lay-speaking-store.js';
import {
  settings,
  condenseWarningCloseFor,
  CUSTOM_OVERRIDE_TOKEN_NAMES,
  DISPLAY_SIZE_KEYS,
  DISPLAY_COLOR_KEYS,
  PARAGRAPH_SPACING_KEYS,
  type DisplaySizes,
  type DisplayTypography,
  type StyleAlignments,
  type DisplayColors,
  type FormattingPanelMode,
  ZOOM_MIN_PCT,
  ZOOM_MAX_PCT,
  CHROME_SCALE_MIN_PCT,
  CHROME_SCALE_MAX_PCT,
  migrateAutoUpdateOptOut, migrateDistinguishShadingDefault, migrateExtraFormattingDefault,
  migrateWorkspaceDefaults, effectiveDocTypeFormat } from './settings.js';
import { openSaveAs } from './save-as-ui.js';
import { recordSaveLocation, dirnameOf, joinPath } from './save-locations-store.js';
import { resolveRenameFilename, docDisplayName } from './doc-rename.js';
import { highlightColorLabel, shadingColorLabel } from './color-palette.js';
import { viewportSpellcheckPlugin } from './viewport-spellcheck.js';
import { autoApplyDiskChange, DISK_SYNC_META, type AutoApplyOutcome } from './disk-auto-apply.js';
import { commentsPlugin, commentsKey, loadThreads, getCommentsState, gcOrphanThreads, newCommentId, setCommentIdSessionResolver } from './comments-plugin.js';
import { commentClipboardPlugin } from './comment-clipboard.js';
import { commentGuardPlugin } from './comment-guard.js';
import { pillScrollClearancePlugin } from './pill-scroll-clearance.js';
import { scheduleIdle, cancelIdle, type IdleHandle } from './idle-scheduler.js';
import { CommentsColumn, addCommentToSelection, FC_PREFIX, AI_PREFIX, NOTE_PREFIX } from './comments-ui.js';
import { runAiCreateCite } from './ai/cite-creator.js';
import { runReformatAllCites } from './ai/reformat-all-cites.js';
import { runTranslate } from './translate.js';
import { runRepairText } from './ai/repair-text.js';
import { runRepairFormatting } from './ai/repair-formatting.js';
import { initAiPanels, openCrossEx, openCredibility, openAiForRanges } from './ai/ai-panel-ui.js';
import { runSendToFlow, runPullFromFlow, runCreateFlow, runStartFlowHost } from './flow-port.js';
import {
  readModePlugin,
  PMD_READ_MODE_TOGGLE,
  readModeAwareUndo,
  readModeAwareRedo,
  filterSliceForReadMode,
} from './read-mode-plugin.js';
import { markUnreadPlugin, MARK_UNREAD_TOGGLE } from './mark-unread-plugin.js';
import { makeSelfRefPlugin } from './self-transclusion-plugin.js';
import {
  enterBelowSelfRef,
  openInsertSelfRef,
  openInsertInDocCopy,
  selfRefSelectionPos,
} from './self-transclusion-commands.js';
import {
  flattenSelfRefs,
  flattenSelfRefsInSlice,
  fragmentHasSelfRef,
  isSelfRef,
} from './self-transclusion.js';
import { rememberLinkedCopy, clearLinkedCopy } from './clipboard-link-cache.js';
import { makeTransclusionDivergencePlugin, transclusionDivergenceKey } from './transclusion-divergence-plugin.js';
import {
  setCollabSessionStarter,
  setCollabSessionJoinPrompt,
  tagCollabTransaction,
  collabPluginSourceFor,
  collabPluginsFor,
  setCollabInviteJoiner,
  setCollabInviter,
  collabCopresenceFor,
  collabCloseKeepResumable,
  collabEndOrLeaveSession,
  collabCaptureSessionHandoff,
  collabLiveSessionCount,
  collabRoomIsLive,
  collabRoomClaimKey,
  notifyCollabFocusChange,
} from './collab/collab-hooks.js';
import { learnHighlightPlugin, flashcardRangeAt } from './learn-highlight-plugin.js';
import { repairHighlightPlugin } from './repair-highlight-plugin.js';
import { aiWorkingPlugin } from './ai/ai-working-plugin.js';
import { editCoordinatorPlugin, coordinatorBlocks, flashLockedLeases } from './ai/edit-coordinator.js';
import { cardCutterPreviewPlugin, cardCutterFlagPlugin } from './card-cutter-preview-plugin.js';
import { italicCaretPlugin } from './italic-caret-plugin.js';
import { absorbPlugin } from './absorb-plugin.js';
import { DocumentHost } from './document-host.js';
import { documentIo } from './document-io.js';
import { serializeWorkingCopy } from './working-copy.js';
import { containerIntegrityPlugin } from './container-integrity-plugin.js';
import { citeClassifierPlugin } from './cite-classifier-plugin.js';
import { namedStyleNormalizerPlugin } from './named-style-normalizer-plugin.js';
import { fontSizeClassPlugin } from './font-size-class-plugin.js';
import { cardNumberingPlugin, NUMBERING_REFRESH, numberingSampleGlyph, numberingDisplaySig } from './numbering-plugin.js';
import { numberingSelectionState, registerNavNumberingScope } from './numbering-commands.js';
import {
  buildSimilarSelectionPlugin,
  selectAllOfStyle,
  getSimilarSelectionState,
  type StyleSelector,
} from './similar-selection-plugin.js';
import { findReplacePlugin } from './find-replace-plugin.js';
import { repairParagraphPlugin } from './repair-paragraph-plugin.js';
import { frozenSelectionPlugin } from './frozen-selection-plugin.js';
import { pilcrowSelectionPlugin } from './pilcrow-selection-plugin.js';
import {
  transclusionSelectionGuard,
  transclusionEmptyZoneReaper,
} from './transclusion-selection-guard.js';
import { buildMacroKeymap } from './keyboard-macros.js';
import { FindReplaceBar } from './find-replace-ui.js';
import { RepairParagraphBar } from './repair-paragraph-ui.js';
import { tableEditingPlugin, columnResizingPlugin } from './table-plugins.js';
import { deleteEmptyTable } from './delete-empty-table.js';
import { buildPastePlugin } from './paste-plugin.js';
import { buildImageNodeFromBlob, insertImageNode } from './image-insert.js';
import { imageDropPlugin, allowImageDragStart } from './image-drop-plugin.js';
import { imageContextMenuPlugin } from './image-context-menu-plugin.js';
import { editorNodeViews } from './image-resize-nodeview.js';
import { setViewDocPath, getViewDocPath } from './transclusion-doc-path.js';
import { isSyncOrigin } from './sync-origin.js';
import { listSessionRecords, deleteSessionRecord, subscribeSessionRecords } from './collab/collab-store.js';
import { collabEnabled } from './collab/collab-gate.js';
import { parseJoinLinkHash } from './collab/join-link.js';
import { setRePickOpener, setOpenSourceOpener } from './transclusion-actions.js';
import { isLiteBuild } from './lite.js';
import { maybeShowWhatsNew } from './whats-new.js';
import { isTransclusionNode, fragmentHasZone, flattenZonesInSlice } from './transclusion.js';
import { showConfirm } from './confirm-dialog.js';
import { linkContextMenuPlugin } from './link-context-menu-plugin.js';
import { autolinkPlugin, autolinkEnterPlugin, linkModClickPlugin } from './autolink.js';
import { linkHoverIconPlugin } from './link-hover-icon.js';
import { isRightClickContextMenu } from './context-menu-gate.js';
import { textContextMenuPlugin } from './text-context-menu-plugin.js';
import { wordSelectionPlugin } from './word-selection-plugin.js';
import { typeOverBoundaryPlugin, crossContainerDeleteSelection, neverThrow } from './type-over-boundary.js';
import { cardHighlightPlugin, cardRangesForSelection } from './card-highlight-toggle.js';
import { buildCardMenuSections } from './card-menu-sections.js';
import { exportRangesAsDocument } from './export-ranges.js';
import { buildDocMenuSections } from './doc-menu-sections.js';
import { emojiUprightPlugin } from './emoji-upright-plugin.js';
import { readerViewPlugin, applyReaderViewToTarget } from './reader-view.js';
import { headingIdGuardPlugin } from './heading-id-guard.js';
import { smartQuotesPlugin } from './smart-quotes-plugin.js';
import { customDashPlugin } from './custom-dash-plugin.js';
import { autoCapitalizePlugin } from './auto-capitalize-plugin.js';
import { customAutocorrectPlugin } from './custom-autocorrect-plugin.js';
import { footnotePopoverPlugin } from './footnote-popover.js';
import { wordSelectionKeymap } from './word-selection-keymap.js';
import { morphModePlugin, toggleMorphMode } from './morph-mode.js';
import { highlightFrequencyPlugin } from './highlight-frequency-plugin.js';
import { editorDragSurface } from './drag-editor-surface.js';
import { dragController, rewriteHeadingIds } from './drag-controller.js';
import {
  backspaceAtTagStart,
  backspaceAtFirstBodyStart,
  deleteAtTagEnd,
  deleteAtContainerEnd,
  enterMidTag,
  enterAtTagEnd,
  enterInHeading,
  enterAtZoneStart,
} from './tag-keymap.js';
import { enterWithConfiguredStyle } from './enter-style.js';
import { keepCursorInLeadingBlockOnBlockedMerge, blockBackspaceNodeSelect, blockDeleteNodeSelect } from './boundary-cursor-keymap.js';
import { deleteWholeParagraphSelection, wholeParagraphCutPlugin } from './whole-paragraph-delete.js';
import {
  journalPredatesFile,
  journalStalenessBaseline,
  markRecoveredDraft,
  recoveredDraftJournalSavedAt,
  clearRecoveredDraftMark,
} from './journal-staleness.js';
import {
  installDiskBadge,
  createPaneDiskBadge,
  type DiskBadgeDeps,
  type PaneDiskBadgeHandle,
  noteDocRegistered,
  noteDiskChanged,
  noteKeptCopy,
  noteReloaded,
  reportReloadFailure,
  clearReloadFailure,
  reloadActiveDocFromDisk,
  setAutoApplyHandler,
  noteDocReleased,
  setDiskInfo,
  setDiskInfoListener,
  diskInfoFor,
  type DocDiskInfo,
  conflictedCopyUserName,
} from './disk-conflict.js';
import type { DiskBase } from './host/types.js';
import { blankSpawnPayload } from './host/types.js';
import { makeBlankDoc, makeStyledBlock } from './blank-doc.js';
import { opensAsBlank, blankDocumentBytes } from './empty-open.js';
import { indentParagraph, outdentParagraph } from './indent-keymap.js';
import {
  registerRibbonTooltip,
  unregisterRibbonTooltip,
  reapplyAllRibbonTooltips,
} from './ribbon-tooltips.js';
import { availableRibbonCommandIds } from './ribbon-availability.js';
import { WINDOW_PLACE_COMMANDS, isWindowPlaceCommandId } from './window-placement-commands.js';
import { setIcon } from './icons.js';
import { runSettingCommand, settingCommandLabel } from './setting-commands.js';
import {
  buildRibbonKeymap,
  commandLabelFor,
  getRibbonCommand,
  formatKeyForDisplay,
  primaryKeyFor,
  ribbonKeyStringFor,
  ribbonCommandForKey,
  setFontSize,
  compileShrinkProtections,
  RIBBON_COMMAND_LABELS,
  RIBBON_COMMAND_IDS,
  type StructuralRibbonCommandId,
  type RibbonContext,
  type AnyCommandId,
  type RibbonCommandId,
} from './ribbon-commands.js';
import { ctrlOrCmdWord, displayFilename, isMacPlatform } from './platform.js';
import { openWordCount } from './word-count-ui.js';
import { wireColorPanel } from './color-panel.js';
import { AI_DISABLED_MESSAGE } from './ai/llm.js';
import { postNotice, wireStatusNotices, type NoticeAction } from './status-notices.js';
import {
  countReadAloudWords,
  countReadAloudSplit,
  totalWords,
  formatReadTimeFor,
  formatNumber,
  type ReadAloudCounts,
} from './word-count.js';
import {
  hasLaySpeeds,
  liveContainerSegment,
  orderWordCountSegments,
  primaryReadSegment,
  remainingReadSegment,
  watchScrollForRemaining,
  canSwitchSpeedMode,
  defaultLaySpeaking,
} from './live-read-time.js';
import { getHost, getElectronHost, isWindowsHost, isSameOpenHandle, type OpenedFile, type JournalEntry } from './host/index.js';
import type { MultiPaneWindowInfo } from './host/electron-host.js';
import { showAlsoInCompareNotice } from './compare-also-open-notice.js';
import { showPresetSavedNotice, showExportUndoNotice, showSavedNotice } from './preset-saved-notice.js';
import { showMovedDocNotice } from './moved-doc-notice.js';
import { captureReloadPosition, restoreReloadPosition } from './reload-position.js';
import {
  installGlobalErrorSurface,
  fileLockedMessage,
  isFileGoneError,
  isFileChangedOnDiskError,
  isWriteBlockedError,
} from './error-surface.js';
import { wireWebEditionHeaderButtons } from './web-download.js';
import { computeSelectionChrome, type SelectionChrome } from './selection-chrome.js';
import { formatSpeechFilename } from './speech-filename.js';
import { isBackdropClick } from './backdrop-click.js';

// Install the last-resort error hooks before ANY app wiring — an exception
// during boot or in a fire-and-forget flow must never be invisible again.
installGlobalErrorSurface();

// Save-time structural tripwire reporting (structural-integrity audit,
// tier 1): a save that found an invalid doc heals it and reports here.
// Surface it (rate-limited — journal writes fire every ~1-2s while the
// producer bug is live) and keep a durable ring buffer of diagnostics
// so the still-unidentified shell producer can be caught red-handed
// from a field report instead of another corrupted file.
setSaveHealListener(({ error, healed }) => {
  console.error(`[cardmirror] invalid doc at save (healed=${healed}): ${error}`);
  try {
    const KEY = 'cm-save-heal-log';
    const log = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown[];
    log.push({ at: new Date().toISOString(), healed, error });
    localStorage.setItem(KEY, JSON.stringify(log.slice(-20)));
  } catch {
    /* diagnostics only — never let logging break a save */
  }
  // One coalescing chip entry instead of a once-a-minute toast
  // heartbeat (Issue #34 field report: unreadable, unscreenshotable,
  // and repeated for as long as the wound stayed open). The first
  // occurrence still toasts; repeats bump the ×N counter.
  postNotice({
    severity: healed ? 'warning' : 'error',
    title: healed ? 'Document repaired while saving' : 'Document damaged — repair failed',
    body: healed
      ? 'CardMirror repaired invalid document structure while saving. Please report this — it means a bug corrupted the document in memory. Reopening the document clears the condition.'
      : 'CardMirror found invalid document structure it could not repair while saving. Please report this.',
    key: `save-heal:${healed}`,
  });
});

// Web edition only: reveal + wire the "Download the desktop app" and
// GitHub buttons in the ribbon's right-hand grid (no-op under Electron).
wireWebEditionHeaderButtons();
wireStatusNotices();

// (The pre-launch join-link and session-record gate overrides lived
// here; the 2026-08-19 ungating made them redundant — the gate itself
// is open on every desktop-layout browser now.)

// Web account linking from the browser: renewal runs quietly at boot,
// and the console handle stays for support/diagnostics (the settings
// tab is the real UI). Lazy import: the collab chunk must not load
// before the gate check.
if (collabEnabled() && !getElectronHost()) {
  void (async () => {
    const [account, relay] = await Promise.all([
      import('./collab/web-account.js'),
      import('./collab/collab-relay.js'),
    ]);
    const base = () => relay.relayBaseUrl();
    if (base()) account.scheduleWebRenewal(base());
    (window as unknown as Record<string, unknown>)['__cmWebAccount'] = {
      connect: (code: string, opts?: { confirmEvict?: boolean }) =>
        account.webAccountConnect(base(), code, opts),
      disconnect: () => account.webAccountDisconnect(),
      status: () => account.webAccountStatus(),
    };
  })();
}

// Session invite links (#join=<shareCode>&pass=…): parse and CLEAR the
// fragment immediately — the share code carries the room's E2E key and
// must not linger in the address bar or history — then offer the join
// once the editor shell is up. The guest pass (when present) is what
// lets a browser with no account and no token authenticate; joiners
// with their own credentials simply don't need it.
// Gate-independent on purpose: the mobile shell's gate is CLOSED, but
// a phone user tapping an invite link still deserves the clean
// refusal below rather than a silently ignored hash.
if (!getElectronHost() && !isLiteBuild() && window.location.hash.includes('join=')) {
  const joinParts = parseJoinLinkHash(window.location.hash);
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  if (joinParts && isMobileLayout()) {
    // Deliberately unsupported (user decision 2026-08-18): co-editing
    // is a desktop-layout feature. A clean refusal beats the mobile
    // shell's script error — and beats silently ignoring the link.
    setTimeout(() => {
      void alertDialog(
        'This invite link opens a live co-editing session, which needs the ' +
          'desktop layout — open it on a computer (or a Chromebook) instead.',
      );
    }, 600);
  } else if (joinParts) {
    const offerJoin = async (): Promise<void> => {
      const view = joinParts.shareCode.startsWith('cmview');
      const go = await confirmDialog(
        view
          ? 'Watch the shared session from this link? You will see every edit live but cannot make changes.'
          : 'Join the shared session from this link? You will edit the document live with its host.',
        { okLabel: view ? 'Watch Session' : 'Join Session' },
      );
      if (!go) return;
      const m = await loadCollabUi();
      await m.joinSessionWithCode(
        multiDocActive ? makeMultiPaneSessionDeps() : collabDeps,
        joinParts.shareCode,
        { guestPass: joinParts.guestPass },
      );
    };
    // Late bindings (collabDeps etc.) resolve by the time this fires.
    const joinPoll = setInterval(() => {
      if (!document.getElementById('editor')) return;
      clearInterval(joinPoll);
      void offerJoin();
    }, 250);
  }
}

// UI tour auto-start for fresh profiles (desktop layout only — the
// mobile UI has no ribbon to tour). The module polls for the editor
// chrome itself, so first boots that land on the home screen tour on
// the first opened document instead.
if (!isMobileLayout()) {
  void import('./ui-tour.js').then((m) => {
    // Dev aid, dev server only: `VITE_CM_FORCE_UI_TOUR=1` runs the tour
    // on every launch regardless of the profile — pair it with
    // `VITE_CM_FORCE_WINDOW_KEYS_OFFER=1` to see the first-run sequence
    // (tour, then the ⌘ + arrows question) on an established profile.
    // Compiled out of production builds.
    const env = (import.meta as { env?: Record<string, unknown> }).env;
    const forceUiTourForDev = env?.DEV === true && Boolean(env.VITE_CM_FORCE_UI_TOUR);
    const tourComing = m.maybeAutoStartUiTour(forceUiTourForDev);
    // macOS desktop, once: offer ⌘ + arrows for Move Window. A profile
    // getting the tour is asked when the tour ends, not on top of it.
    void import('./window-keys-offer.js').then((w) =>
      w.scheduleWindowKeysOffer(tourComing ? m.onNextUiTourEnd : null),
    );
  });
}

// Tag the body with the host kind so CSS can gate platform-specific chrome
// (e.g. the Paste Text button appears only in the browser edition).
document.body.classList.add('pmd-host-' + getHost().kind);
// Tag in-place-save capability separately from host kind: the autosave button
// is gated on this (Electron always; a Chromium browser with the File System
// Access API; hidden on Firefox/Safari where Save can only ever Save-As).
if (getHost().supportsInPlaceSave) {
  document.body.classList.add('pmd-inplace-save');
}

const editorEl = document.getElementById('editor')!;
/** Single-doc scroll container. `#app` is `position: fixed` +
 *  `overflow-y: auto` in single-doc layout (see `style.css`) so it
 *  owns the editor's scroll. Multi-pane has its own per-pane
 *  scrollers (`.pmd-pane-body`); this reference is only meaningful
 *  for single-doc paths (initial-mount reset, etc.). */
const appEl = document.getElementById('app')!;

/** Mousedown handler: when the user clicks below the rendered
 *  content of `view.dom` but still inside the editor wrapper, drop
 *  the cursor at the doc's end and focus the view. PM's built-in
 *  click handling only fires for clicks that land inside the
 *  contenteditable surface; on a near-empty doc (a single empty
 *  paragraph) `view.dom`'s rendered height is ~20px, so clicks in
 *  the editor's empty whitespace below it do nothing — the user
 *  has to aim at the tiny rendered paragraph. This handler closes
 *  that gap. Wired once per editor surface (single-doc + each
 *  multi-pane DocRecord). Restrict to clicks OUTSIDE `view.dom`
 *  AND vertically below its bottom so we never hijack a click PM
 *  would handle naturally. */
export function attachClickBelowToEnd(
  wrapperEl: HTMLElement,
  getView: () => EditorView | null,
): void {
  wrapperEl.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const v = getView();
    if (!v) return;
    if (e.target instanceof Node && v.dom.contains(e.target)) return;
    const rect = v.dom.getBoundingClientRect();
    if (e.clientY <= rect.bottom) return;
    e.preventDefault();
    const tr = v.state.tr.setSelection(Selection.atEnd(v.state.doc));
    v.dispatch(tr.scrollIntoView());
    v.focus();
  });
}
// Wire it for the single-doc editor surface. Multi-pane wires its
// own per-record surface in `buildDocRecord`.
attachClickBelowToEnd(editorEl, () => view);
const navEl = document.getElementById('nav-panel')!;
const homeBtn = document.getElementById('home-btn') as HTMLButtonElement | null;
const openBtn = document.getElementById('open-btn') as HTMLButtonElement;
const newBtn = document.getElementById('new-btn') as HTMLButtonElement | null;
const exportBtn = document.getElementById('export-btn') as HTMLButtonElement;
const autosaveBtn = document.getElementById('autosave-btn') as HTMLButtonElement | null;
const settingsBtn = document.getElementById('settings-btn') as HTMLButtonElement;
const referenceBtn = document.getElementById('reference-btn') as HTMLButtonElement | null;
const readModeBtn = document.getElementById('read-mode-btn') as HTMLButtonElement;
const autoScrollBtn = document.getElementById('auto-scroll-btn') as HTMLButtonElement | null;
const readerViewBtn = document.getElementById('reader-view-btn') as HTMLButtonElement | null;
const navPaneToggleBtn = document.getElementById('nav-pane-toggle-btn') as HTMLButtonElement | null;
const threePaneToggleBtn = document.getElementById('three-pane-toggle-btn') as HTMLButtonElement | null;
const navPanePullTab = document.getElementById('nav-pane-pull-tab') as HTMLButtonElement | null;
const insertImageBtn = document.getElementById('insert-image-btn') as HTMLButtonElement | null;
// Speech-doc buttons. Visible in multi-doc and multi-window modes
// (CSS-gated on `body.pmd-multi-doc` / `body.pmd-multi-window`);
// the click handlers route through the shell's ctx hooks in
// multi-pane and fall back to the single-doc implementations
// otherwise.
const speechNewBtn = document.getElementById('speech-new-btn') as HTMLButtonElement | null;
const speechMarkBtn = document.getElementById('speech-mark-btn') as HTMLButtonElement | null;
const speechSendCursorBtn = document.getElementById('speech-send-cursor-btn') as HTMLButtonElement | null;
const speechSendEndBtn = document.getElementById('speech-send-end-btn') as HTMLButtonElement | null;

// Three-pane workspace ribbon toggle. Deliberately NOT routed through
// the ribbonContext/multi-pane command indirection every other button
// here uses — flipping `multiDocWorkspace` is entirely handled by the
// mode-switch `settings.subscribe` listener further down this file
// (confirm dialog, journal open docs, reload), so a direct
// settings.set() is the whole job. No live re-sync while this window
// is up: a confirmed toggle reloads the page (next boot reads the new
// value); a cancelled one reverts the setting back to what this button
// already shows, so there's nothing to correct.
if (threePaneToggleBtn) {
  const on = settings.get('multiDocWorkspace');
  threePaneToggleBtn.setAttribute('aria-pressed', String(on));
  threePaneToggleBtn.title = on
    ? 'Three-pane workspace is on for this window — click to switch to one document per window'
    : 'Turn on three-pane workspace for this window';
  threePaneToggleBtn.addEventListener('click', () => {
    settings.set('multiDocWorkspace', !settings.get('multiDocWorkspace'));
  });
}

/** Resolver for "what value should the read-mode ribbon button
 *  show as pressed?". Single-doc mode reads `settings.readMode`;
 *  multi-doc swaps in a resolver that asks the focused pane's
 *  per-DocRecord state via `setReadModeStateResolver`.
 *  Declared up here (not next to `setReadModeStateResolver`)
 *  because `applyReadMode` runs at module-init time before the
 *  bottom-of-file declarations execute — a TDZ access otherwise. */
let readModeStateForActive: () => boolean = () => settings.get('readMode');

/** Resolver for "is autosave on for the doc the ribbon should
 *  reflect?". Single-doc reads the (transient) `settings.autosaveEnabled`
 *  value; multi-doc swaps in a resolver that asks the focused
 *  pane's per-DocRecord state via `setAutosaveStateResolver`. */
let autosaveStateForActive: () => boolean = () => settings.get('autosaveEnabled');
/** Whether autosave is on for the active document (tests: this fork turns
 *  autosave on by default, so a toggle is not "turn it on"). */
export function isAutosaveOnForActive(): boolean {
  return autosaveStateForActive();
}

// Install the Electron-aware speech-doc resolver before any
// subscribers attach. On the browser this is a no-op; on Electron
// it swaps in the main-process-mirroring resolver so doc
// registrations and speech-set calls flow through IPC.
installSpeechDocResolver(getHost());

/** Custom window title override (ribbon right-click → Name This
 *  Window…/Rename Window…), takes precedence over the doc-name-derived
 *  title in `updateWindowTitle`. Persisted in the main process so it
 *  survives a renderer reload (mode-switch, a reloading settings
 *  change); fetched once at boot below, kept in sync locally by
 *  `setWindowName`. Electron-only — the browser host has no
 *  main-process home to persist this in, and no ribbon-right-click UI
 *  is wired for it there. */
let currentWindowName: string | null = null;
if (getHost().kind === 'electron') {
  void getElectronHost()
    ?.windowNameGet()
    .then((r) => {
      currentWindowName = r.name;
      try {
        setWindowWorkspaceName(r.name);
      } finally {
        // The name is known now: the title must say so even if the workspace
        // bookkeeping above failed, or the window reads "CardMirror" until the
        // name is saved again.
        updateWindowTitle();
      }
    })
    .catch((err) => console.warn('windowNameGet failed:', err));
  // A named window re-asserts its title when it comes back to the front, so a
  // title that was reset behind the renderer's back heals without a re-save.
  window.addEventListener('focus', () => {
    if (currentWindowName && document.title !== currentWindowName) document.title = currentWindowName;
  });
}

/** Set (or clear, with `null`) the custom window-name override and
 *  persist it via the Electron host, then refresh the title. */
async function setWindowName(name: string | null): Promise<void> {
  const eh = getElectronHost();
  if (!eh) return;
  currentWindowName = name;
  setWindowWorkspaceName(name);
  await eh.windowNameSet(name);
  updateWindowTitle();
}

/** Sync the speech-mark button's aria-pressed with whether the
 *  currently-active view IS the speech doc. Called from
 *  `setActiveView` (focus change) and from the speech-doc
 *  registry subscription installed below. Also drives the speech tint on
 *  the single-document window's title bar. */
function refreshSpeechMarkBtn(): void {
  const resolver = getSpeechDocResolver();
  const isSpeechDoc =
    !!view && resolver.getSpeechUid() === singleDocHost.uid;
  if (speechMarkBtn) {
    speechMarkBtn.setAttribute('aria-pressed', isSpeechDoc ? 'true' : 'false');
  }
  // The single-document window's title bar turns amber (and its mic solid)
  // when this window holds the speech doc, like a pane's does.
  docHeader?.setSpeech(isSpeechDoc);
}

/** Single-doc mark-as-speech toggle. Routes through the resolver,
 *  which (on Electron) propagates the change to main and broadcasts
 *  to every window. */
function toggleMarkSingleDocAsSpeech(): void {
  const resolver = getSpeechDocResolver();
  if (resolver.isSpeechByUid(singleDocHost.uid)) {
    resolver.setSpeechByUid(null);
  } else {
    resolver.setSpeechByUid(singleDocHost.uid);
  }
}

/** Single-doc send-to-speech. Hands off to the shared helper, which
 *  decides whether to insert locally (speech doc is in THIS renderer)
 *  or route via main (speech doc is in another window). */
function runSingleDocSendToSpeech(sourceView: EditorView, atEnd: boolean): void {
  runSendToSpeech(sourceView, atEnd);
}

/** Send-to-dropzone for any view: mirrors send-to-speech's
 *  source-resolution (explicit selection if present, else the
 *  enclosing card / analytic_unit / heading) but routes the
 *  resulting slice into the dropzone shelf instead of a speech
 *  doc. The store handles the cross-window broadcast — every
 *  nav-pane bubble updates immediately. Exported for the multi-
 *  pane shell, which calls this with its focused-slot view. */
export async function sendViewToDropzone(sourceView: EditorView): Promise<void> {
  // One shelf row per piece (each heading with its section, each loose
  // card), matching what dragging the same headings onto the shelf does.
  const pieces = takeSendPieces(sourceView);
  if (!pieces) return;
  await addPiecesToDropzone(pieces);
}

/** Add Quick Card from File: pick a header in a file (the search
 *  palette, in pick mode), name and tag it, and save a quick card that
 *  POINTS at that header. Using the card inserts whatever is under the
 *  header at that moment (quick-card-link.ts), so the block is kept and
 *  edited in its file and the card never needs updating. */
export function runAddQuickCardFromFile(): void {
  if (!getElectronHost()) {
    showToast('Adding a quick card from a file needs the desktop app.');
    return;
  }
  quickCardSearchUI.open({
    view,
    runCommand: runRibbonCommandById,
    openFilePath: openFileByPath,
    docPath: view ? getViewDocPath(view) : null,
    // Start in file search: the first thing to pick is the file.
    initialQuery: 'f ',
    pickHeader: (pick) => void finishAddQuickCardFromFile(pick),
  });
  showToast('Pick a file (Tab or Enter opens it), then the header to make a quick card from.');
}

async function finishAddQuickCardFromFile(pick: {
  path: string;
  fileName: string;
  doc: PMNode;
  from: number;
}): Promise<void> {
  const made = linkToHeadingAt(pick.doc, pick.from, pick.path, pick.fileName);
  if (!made) {
    showToast('Pick a header. A quick card from a file points at a header and what is under it.');
    return;
  }
  const result = await openQuickCardAdd({
    initialName: made.found.text,
    existingTags: distinctTags(quickCardsStore.list()),
    findConflict: (name, tags) => findDuplicate(quickCardsStore.list(), name, tags) ?? null,
    onOpenConflict: (card) => {
      void quickCardsManageUI.open({ selectId: card.id });
    },
  });
  if (!result) return;
  // A Word file has no permanent header ids: give this header one (a
  // bookmark in the file, as a linked copy from a Word file gets), so the
  // card follows the header itself instead of matching its text.
  let link = made.link;
  let bookmarkNote = '';
  if (pick.path.toLowerCase().endsWith('.docx')) {
    const anchor = await ensureDocxHeaderBookmark({
      path: pick.path,
      fileName: pick.fileName,
      from: pick.from,
      headingId: made.found.id,
      headingText: made.found.text,
    });
    if (anchor.anchored) link = { ...link, headingId: anchor.headingId };
    else {
      // No permanent id: an id from this one read would never match again.
      link = { ...link, headingId: '' };
      bookmarkNote =
        anchor.reason === 'declined'
          ? ' It will find the header by its text.'
          : ' The Word file could not be bookmarked, so it will find the header by its text.';
    }
  }
  const slice = sliceOfHeading(pick.doc, made.found);
  // The copy stored now is NOT stamped with the file's time: the palette
  // may have parsed the file a while ago, so the first use reads the
  // file itself and stamps what it finds.
  const card = buildQuickCard({
    name: result.name,
    tags: result.tags,
    contentJson: slice.toJSON(),
    plainText: slice.content.textBetween(0, slice.content.size, '\n', '\n'),
    sourceName: '',
    link,
  });
  await quickCardsStore.upsert(card);
  showToast(`Saved quick card “${card.name}”, linked to “${made.found.text}” in ${pick.fileName}.${bookmarkNote}`);
  // Made from the manager: show it there.
  if (quickCardsManageUI.isOpen()) void quickCardsManageUI.open({ selectId: card.id });
}

/** Open a document by path (for callers outside this module). */
export function openDocumentAtPath(path: string, name: string): void {
  void openFileByPath(path, name);
}

/** Text of the smallest heading enclosing the selection — the nearest
 *  preceding `block`, else `hat`, else `pocket` (the nearest preceding
 *  structural heading of any level IS the smallest enclosing one,
 *  since headings define sections by running until the next
 *  equal-or-shallower heading). Empty string if none precedes. Used to
 *  pre-fill the Add Quick Card name. */
function smallestEnclosingHeadingText(state: EditorState): string {
  const from = state.selection.from;
  let text = '';
  state.doc.nodesBetween(0, from, (node) => {
    const t = node.type.name;
    if (t === 'pocket' || t === 'hat' || t === 'block') {
      text = node.textContent.trim();
    }
    return true;
  });
  return text;
}

/** Add Quick Card: save the current selection — or the cursor's enclosing
 *  card / section when there's no selection — as a named, tagged snippet.
 *  Routes through `takeSendSlice`, mirroring the send-to commands: an explicit
 *  selection is normalized to whole structural units and re-highlighted as
 *  feedback, so a quick card is always a clean structural unit and never a
 *  half-card or stray fragment. Name pre-fills with the smallest enclosing
 *  heading; the (name, tag-set) uniqueness rule is enforced via the dialog's
 *  inline validator. */
async function runAddQuickCard(sourceView: EditorView): Promise<void> {
  const slice = takeSendSlice(sourceView);
  if (!slice) {
    showToast('Put the cursor in a card or section, or select one, to save as a quick card.');
    return;
  }
  const result = await openQuickCardAdd({
    initialName: smallestEnclosingHeadingText(sourceView.state),
    existingTags: distinctTags(quickCardsStore.list()),
    findConflict: (name, tags) => findDuplicate(quickCardsStore.list(), name, tags) ?? null,
    onOpenConflict: (card) => {
      void quickCardsManageUI.open({ selectId: card.id });
    },
  });
  if (!result) return;
  const plainText = slice.content.textBetween(0, slice.content.size, '\n', '\n');
  const card = buildQuickCard({
    name: result.name,
    tags: result.tags,
    contentJson: slice.toJSON(),
    plainText,
    sourceName: activeFile().filename ?? '',
  });
  await quickCardsStore.upsert(card);
  showToast(`Saved quick card “${card.name}”.`);
}

/** Select the cursor's enclosing structure — the current card /
 *  analytic_unit / heading + subtree — using the send commands'
 *  bounds logic but **ignoring any active selection** (it keys off
 *  the cursor only). `TextSelection.between` snaps the raw block
 *  bounds to a valid text selection spanning the whole region. */
function selectCurrentHeadingIn(sourceView: EditorView): void {
  const range = resolveCursorStructureRange(sourceView);
  if (!range) return;
  const { doc } = sourceView.state;
  sourceView.dispatch(sourceView.state.tr.setSelection(headingContentSelection(doc, range)).scrollIntoView());
  sourceView.focus();
}

/** A selection covering a structural range. Normally `TextSelection.between`
 *  (clamps endpoints to textblocks). But a range that ENDS in a block LEAF ATOM
 *  — a live view (`self_ref`) — has no textblock after it, so `between` snaps the
 *  end back BEFORE the view, dropping it from the selection ("stops at the top of
 *  the live view"). `TextSelection.create` honors the exact range, so the trailing
 *  view is included (the self-ref plugin then highlights the spanned view). */
function headingContentSelection(doc: PMNode, range: { from: number; to: number }): Selection {
  const before = doc.resolve(range.to).nodeBefore;
  if (before && before.isBlock && before.isAtom) {
    try {
      return TextSelection.create(doc, range.from, range.to);
    } catch {
      /* fall through to the clamped selection */
    }
  }
  return TextSelection.between(doc.resolve(range.from), doc.resolve(range.to));
}

/** Delete the cursor's enclosing structure (same bounds as
 *  `selectCurrentHeadingIn`, cursor-only). Removes the whole node range
 *  so nothing is left behind — notably no blank card shell, which is
 *  what a select-then-Delete over an isolating card would leave. */
function deleteCurrentHeadingIn(sourceView: EditorView): void {
  const tr = buildDeleteStructureTr(sourceView.state);
  if (!tr) return;
  sourceView.dispatch(tr);
  sourceView.focus();
}

/** Copy the cursor's enclosing structure to the clipboard (same
 *  bounds as `selectCurrentHeadingIn`, also ignoring any active
 *  selection) as both HTML and plain text, without moving the cursor
 *  or changing the selection. Mirrors the nav pane's copy-heading
 *  serialization. */
async function copyCurrentHeadingIn(sourceView: EditorView): Promise<void> {
  const range = resolveCursorStructureRange(sourceView);
  if (!range) return;
  // The shared clipboard path (live views materialize; same-doc pastes keep
  // their links) — the bare serializer here pasted dangling live views.
  const { html, text } = serializeRangesForClipboard(sourceView, [range]);
  // Shared host-first / retrying path — and every outcome surfaces
  // (see clipboard-write.ts for the silent-failure history).
  if (await writeClipboardHtml(html, text)) showToast('Copied!');
  else showToast(CLIPBOARD_BUSY_MESSAGE);
}

/** Copy every card whose cite matches the cursor's cite, or contains
 *  the selected part of one (copy-matching-cite.ts), in document order
 *  with numbering cleared. Touching no cite is a no-op with a hint. */
async function copyCardsWithMatchingCiteIn(sourceView: EditorView): Promise<void> {
  const found = collectCardsWithMatchingCite(sourceView.state.doc, sourceView.state.selection);
  if (!found) {
    showToast('Put the cursor in a cite, or select part of one, to copy the cards that share it.');
    return;
  }
  if (found.cards.length === 0) {
    showToast('No card has a matching cite.');
    return;
  }
  const { html, text } = serializeNodesForClipboard(sourceView, found.cards);
  const n = found.cards.length;
  const what = found.query.whole ? 'with this cite' : 'whose cite contains the selection';
  if (await writeClipboardHtml(html, text)) showToast(`Copied ${n} card${n === 1 ? '' : 's'} ${what}.`);
  else showToast(CLIPBOARD_BUSY_MESSAGE);
}

/** Single-doc new-speech-document. Verbatim's `NewSpeech` prompts
 *  for a round name ("1NC", "2AC vs Hogwarts") and builds a fresh
 *  speech doc titled accordingly. In multi-window mode we spawn a
 *  new window pre-loaded with that doc and ask the spawned window
 *  to self-mark as the speech doc once it mounts. If the
 *  `defaultSpeechDocFolder` setting is set, we save the doc into
 *  that folder before spawning so the new window opens with a
 *  real handle (subsequent ⌘S writes silently in place); when
 *  unset, the new window opens unsaved and the user picks a save
 *  location later via Save As. */
async function runNewSpeechDocumentSingleDoc(): Promise<void> {
  const host = getHost();
  if (!host.canSpawnWindow) {
    void alertDialog(
      'New Speech Document opens a separate window, which the web version can’t ' +
        'create. To use a speech document here, turn on the Three-pane workspace ' +
        '(Settings → General) — it shows several docs side by side in one window, ' +
        'where one can be marked as the speech doc. (Or, in a second browser tab, ' +
        'open a doc and use “Mark active doc as speech”.)',
    );
    getActiveView()?.focus(); // reclaim focus the alert stole (Windows/Linux)
    return;
  }
  // Electron disables window.prompt(); use an in-renderer modal
  // instead. Trims the result for us and returns null on cancel.
  const speechName = await promptForText({
    message: 'Which speech? (e.g. 1NC, 2AC Round 3 vs Hogwarts)',
    placeholder: '1NC',
    okLabel: 'Create',
  });
  if (speechName == null) return;
  if (!speechName) return;
  const trimmed = speechName;

  const format = settings.get('defaultSpeechDocFormat');
  const initialFilename = formatSpeechFilename(trimmed, format);
  // Pocket heading is the filename minus its extension when the
  // user has opted in; otherwise start fully blank. Off case lets
  // users title their speeches inline rather than via the chip.
  const docNode = settings.get('includeSpeechDocPocket')
    ? makeSpeechBlankDoc(initialFilename.replace(/\.(cmir|docx)$/i, ''))
    : makeBlankNewDoc();

  let docBytes: Uint8Array;
  try {
    docBytes =
      format === 'cmir'
        ? serializeNative(docNode)
        : await toDocx(docNode, { defaultFont: settings.get('bodyFont'), generator: DOCX_GENERATOR });
  } catch (err) {
    console.error('Speech-doc serialization failed:', err);
    void alertDialog(
      `Couldn't create speech document: ${err instanceof Error ? err.message : err}`,
    );
    return;
  }

  // Optional auto-save into the configured speech-doc folder.
  // Skipped silently when the setting is empty (no folder = no
  // automatic save).
  let handle: string | null = null;
  let filename = initialFilename;
  const defaultFolder = settings.get('defaultSpeechDocFolder').trim();
  const electronForSpeechSave = getElectronHost();
  if (defaultFolder && electronForSpeechSave) {
    const targetPath = joinSpeechDocPath(defaultFolder, filename);
    try {
      // A brand-new file — use the at-path writer (which also creates
      // the folder if needed); `saveExisting` refuses paths that don't
      // exist on disk. Electron-only, like the folder setting itself.
      // numberIfExists: a custom filename template can drop the
      // timestamp, which makes two docs of the same name easy. A taken
      // name becomes "name (1)" rather than clobbering the first.
      const result = await electronForSpeechSave.writeFileAtPath(
        targetPath,
        docBytes,
        // grantRead: this file becomes the window's live doc and lands
        // in recents, so it has to stay reopenable by path — the OS
        // picker grants that for a dialog pick, and this path skips it.
        { numberIfExists: true, grantRead: true },
      );
      if (result && result !== 'collision') {
        handle = result.handle;
        filename = result.name;
      } else {
        handle = targetPath;
      }
    } catch (err) {
      console.warn('Auto-save of new speech doc to default folder failed:', err);
      // Continue without a handle; the user can Save As later.
    }
  }

  const uid = newSessionDocUid();
  try {
    await host.spawnWindow({
      filename,
      bytes: docBytes,
      handle,
      format,
      uid,
      markAsSpeech: true,
    });
  } catch (err) {
    console.error('Failed to spawn new speech window:', err);
    void alertDialog(
      `Failed to open new speech window: ${err instanceof Error ? err.message : err}`,
    );
  }
}

/** Speech-doc starter: a Pocket heading carrying the user-supplied
 *  title plus a trailing empty line (in the Default text style) for the cursor to land in.
 *  Same shape as multi-pane's `makeSpeechBlankDoc`. */
function makeSpeechBlankDoc(title: string): PMNode {
  return schema.nodes['doc']!.createChecked(null, [
    schema.nodes['pocket']!.create({ id: newHeadingId() }, schema.text(title)),
    makeStyledBlock(),
  ]);
}

/** Concatenate a folder path with a filename, handling trailing
 *  separators on the folder. Forward slash works on every platform
 *  Electron supports (Windows accepts both `/` and `\` in fs paths). */
function joinSpeechDocPath(folder: string, filename: string): string {
  const trimmedFolder = folder.replace(/[/\\]+$/, '');
  return `${trimmedFolder}/${filename}`;
}
// Subscribe to the speech-doc registry so the button stays in sync
// when the designation changes outside of a focus event (e.g., the
// shell marks a fresh `newSpeech` doc as soon as it lands, or main
// broadcasts a speech change made in another window).
getSpeechDocResolver().subscribe(() => refreshSpeechMarkBtn());
const wordCountBtn = document.getElementById('word-count-btn') as HTMLButtonElement;
const commentsToggleBtn = document.getElementById('comments-toggle-btn') as HTMLButtonElement | null;
const commentsAddBtn = document.getElementById('comments-add-btn') as HTMLButtonElement | null;
const addNoteBtn = document.getElementById('add-note-btn') as HTMLButtonElement | null;
const createFlashcardBtn = document.getElementById('create-flashcard-btn') as HTMLButtonElement | null;
const manageFlashcardsBtn = document.getElementById('manage-flashcards-btn') as HTMLButtonElement | null;
const askAiBtn = document.getElementById('ask-ai-btn') as HTMLButtonElement | null;
const aiCrossExBtn = document.getElementById('ai-crossex-btn') as HTMLButtonElement | null;
const aiCredBtn = document.getElementById('ai-cred-btn') as HTMLButtonElement | null;
const commentsColumnEl = document.getElementById('comments-column') as HTMLElement | null;
const wordCountText = document.getElementById('word-count-text')!;
const cursorColorDisplay = document.getElementById('cursor-color-display') as HTMLElement;
const cursorColorText = document.getElementById('cursor-color-text')!;
const plainPasteToggleBtn = document.getElementById('plain-paste-toggle-btn') as HTMLButtonElement | null;
const fontSizeInput = document.getElementById('font-size-input') as HTMLInputElement | null;
const fontSizePickerBtn = document.getElementById('font-size-picker-btn') as HTMLButtonElement | null;
const fontSizeControlEl = fontSizeInput?.parentElement as HTMLDivElement | null;

// Mirror the paste-plugin's armed flag onto the Paste Text button: aria-pressed
// (the lit state) plus a state-aware tooltip. The common path (clipboard read
// succeeds) pastes immediately and never arms; this only lights up on the
// browser fallback when the read is denied, where the tooltip then explains that
// the next Ctrl/Cmd+V does the paste.
function updatePlainPasteIndicator(armed: boolean): void {
  if (!plainPasteToggleBtn) return;
  plainPasteToggleBtn.setAttribute('aria-pressed', armed ? 'true' : 'false');
  // Route through the tooltip controller so ribbonTooltipMode governs whether it
  // shows. Armed → drop the F2 hint (Ctrl/Cmd+V is the actionable key now).
  if (armed) {
    registerRibbonTooltip({
      el: plainPasteToggleBtn,
      label: `Plain paste armed — press ${ctrlOrCmdWord()}+V to paste as text`,
    });
  } else {
    registerRibbonTooltip({
      el: plainPasteToggleBtn,
      commandId: 'pasteAsText',
      label: 'Paste the clipboard as unformatted text',
    });
  }
}
// Update chip (install-on-confirm) — desktop only; the element stays
// hidden on web / when the packaged shell predates the chip API.
{
  const updateChipEl = document.getElementById('update-chip') as HTMLButtonElement | null;
  const chipHost = getElectronHost();
  if (updateChipEl && chipHost) initUpdateChip(updateChipEl, chipHost);
}

// Timer pop-out reconciliation — the timer always LAUNCHES popped
// in. The persisted poppedOut flag is cleared iff no pop-out window
// actually exists right now: a fresh launch clears the stale flag
// from quitting with the float open, while a mode-switch reload
// (three-pane toggle reloads this window; the float survives it)
// keeps the flag and the never-both-visible invariant intact. The
// closed-event listener is the crash-path backstop that returns the
// timer to the main windows if the float dies without writing state.
{
  const timerHost = getElectronHost();
  if (timerHost?.timerPopoutExists) {
    void timerHost.timerPopoutExists().then((exists) => reconcileTimerPopout(exists));
    timerHost.onTimerPopoutClosed?.(() => setTimerPoppedOut(false));
  } else {
    reconcileTimerPopout(false);
  }
}

const zoomOutBtn = document.getElementById('zoom-out-btn') as HTMLButtonElement;
const zoomInBtn = document.getElementById('zoom-in-btn') as HTMLButtonElement;
/** The blue title bar over the document — the one-document-per-window layout
 *  only (three-pane mode has one on every pane, built by multi-pane-shell.ts).
 *  Declared up here, not beside `ensureDocHeader`, because boot-time apply
 *  functions reach it before the per-doc state further down has initialized. */
let docHeader: DocHeader | null = null;
/** The status bar's file badge (cloud provider or "this computer") — the
 *  single-document window's copy of the badge every pane carries. Declared
 *  here for the same reason as `docHeader`. */
let singleFileBadge: PaneDiskBadgeHandle | null = null;
/** Provenance stamped into every .docx this app writes (app.xml
 *  Application / AppVersion + the cmirGenerator custom property). */
const DOCX_GENERATOR = { application: 'CardMirror', version: appVersion } as const;
const zoomPct = document.getElementById('zoom-pct')!;

// Module-level state. Declared before the settings subscriber registers
// so that `applyReadMode` can read `view` without a temporal-dead-zone
// ReferenceError on initial call.
let view: EditorView | null = null;
/** Set while this single-pane window shows a document that lives in the
 *  background document host, i.e. one opened in more than one window
 *  with New Window (remote-window.ts). Null otherwise — and then every
 *  code path is exactly what it was before views existed. */
let remoteWindow: RemoteWindow | null = null;
/** This window asked the window doing the file work to save, and has
 *  not yet heard that it did (the save pulse then shows here). */
let delegatedSavePending = false;
/** Set while this window saves on ANOTHER window's request. */
let quietSaveFlash = false;
/** Whether this window is one of SEVERAL showing its document. */
function hasSiblingWindows(): boolean {
  return !multiDocActive && remoteWindow !== null && remoteWindow.count > 1;
}
/** Whether this window leaves the document's file work (journal,
 *  autosave, saving) to another window of the same document. */
function fileWorkIsElsewhere(): boolean {
  return !multiDocActive && remoteWindow !== null && !remoteWindow.primary;
}
let currentDoc: PMNode = makeNewDocBody();

/** Multi-doc workspace gate. When true, the multi-pane shell has
 *  taken over the main shell — it manages its own EditorViews and
 *  pushes the focused pane's view into the module-level `view`
 *  variable below via `setActiveView`. The single-doc open / mount
 *  paths delegate to the shell instead. */
let multiDocActive = false;
/** When the multi-pane shell is active, this delegates file-open
 *  routing to its prompt-for-slot flow. */
let multiDocOnFileOpen: ((opened: OpenedFile) => Promise<void> | void) | null = null;
let multiDocOnFilesOpen: ((opened: OpenedFile[]) => Promise<void> | void) | null = null;
/** When the multi-pane shell is active, "Show in context" routes a
 *  flashcard's source into a slot of this window (rather than a separate
 *  window) and scrolls to the anchor. */
let multiDocShowInContext: ((req: ShowInContextRequest) => Promise<void> | void) | null = null;
/** When the multi-pane shell is active, this delegates the home
 *  screen's "New" tile to the shell — adds a blank doc to the first
 *  empty slot of THIS workspace (the home screen only shows when the
 *  workspace is empty, so there's no picker to run). */
let multiDocOnNewDocDefaultSlot: (() => Promise<void> | void) | null = null;
/** Ribbon/keyboard New command's multi-pane handler — shows the same
 *  slot-or-new-window picker as Open (`onFileOpen`), instead of always
 *  spawning a new window. A prior version of this always spawned,
 *  reasoning that clicking New while already in a workspace more
 *  plausibly meant "give me a fresh one" than "add a doc here" — but
 *  that assumption doesn't hold when the current workspace has an
 *  empty pane sitting right there: the user then has no ribbon/keyboard
 *  path to fill it and has to know about a pane's own "+ New" button
 *  (which stacks into THAT pane specifically, not necessarily an empty
 *  one) or the Home screen's tile instead. Asking mirrors Open's
 *  existing UX rather than guessing either way. See `onNewDocClicked`. */
let multiDocNewDocWithPicker: (() => Promise<void> | void) | null = null;
let multiDocCloseFocusedSilently: ((uid: string) => Promise<void> | void) | null = null;
/** When the multi-pane shell is active, this delegates the
 *  read-mode ribbon button to the shell's per-pane toggle. */
let multiDocToggleReadMode: (() => void) | null = null;
let multiDocArrangeForSpeech: ((side: 'left' | 'right', speechPct: number) => boolean) | null = null;
let multiDocToggleAutosave: (() => void) | null = null;
/** Assigned by `wireColorPanel(...)` further below. Referenced by the
 *  `togglePaintbrushHighlight` / `togglePaintbrushShading` ribbon
 *  commands so users can arm the paintbrush via a keybinding. */
let colorPanel: import('./color-panel.js').ColorPanelHandle | null = null;
/** Created lazily on the first Ctrl-F / Ctrl-H press. Reads the
 *  active view via the `getView` getter so the bar follows the
 *  currently-focused pane in multi-doc mode. */
let findReplaceBar: FindReplaceBar | null = null;
/** Resolver for "which nav panel should find-hit decorations land
 *  on?". Default: the single-doc global nav. Multi-pane shell
 *  swaps this for a focused-pane resolver via
 *  `setActiveNavPanelResolver`. */
let activeNavPanelResolver: () => NavigationPanel | null = () => navPanel;
// Receive-pill inserts fold their new headings to the active pane's depth.
setReceivedInsertNavHook(() => activeNavPanelResolver()?.applyMaxLevelToNewHeadings());
export function setActiveNavPanelResolver(
  resolver: () => NavigationPanel | null,
): void {
  activeNavPanelResolver = resolver;
}
function ensureFindReplaceBar(): FindReplaceBar {
  if (!findReplaceBar) {
    findReplaceBar = new FindReplaceBar(
      () => view,
      () => activeNavPanelResolver(),
    );
  }
  return findReplaceBar;
}
let repairParagraphBar: RepairParagraphBar | null = null;
function ensureRepairParagraphBar(): RepairParagraphBar {
  if (!repairParagraphBar) {
    repairParagraphBar = new RepairParagraphBar(() => view);
  }
  return repairParagraphBar;
}
/** Speech-doc command hooks. Installed by the multi-pane shell; in
 *  single-doc mode these stay null and the ribbon commands fall
 *  back to the single-doc implementations (multi-window speech
 *  routing via the resolver). */
let multiDocNewSpeechDocument: (() => void) | null = null;
let multiDocMarkActiveAsSpeech: (() => void) | null = null;
let multiDocSendToSpeechAtCursor: (() => void) | null = null;
let multiDocSendToSpeechAtEnd: (() => void) | null = null;
let multiDocSendToDropzone: (() => void) | null = null;
let multiDocSendToStarred: (() => void) | null = null;
let multiDocSendToRecipient: (() => void) | null = null;
/** Filename plumbing for Save-As. In single-doc mode the module's
 *  `singleDocHost.filename` is the source of truth; in multi-doc each
 *  pane owns its own filename, so the shell installs these hooks
 *  to let Save-As read the focused pane's name and propagate the
 *  user's rename back into the chip. */
let multiDocGetFocusedFilename: (() => string | null) | null = null;
let multiDocGetFocusedHost: (() => DocumentHost | null) | null = null;
let multiDocNewView: (() => Promise<void>) | null = null;
let multiDocFocusedHasLinkedViews: (() => boolean) | null = null;
let multiDocSetFocusedFilename: ((name: string) => void) | null = null;
/** All-slots filename accessor. Used by `updateWindowTitle` so the
 *  OS window title in multi-pane mode shows EVERY open slot's
 *  filename rather than just the focused one — the chip in the
 *  pane chrome already identifies the focused doc, so the title
 *  is most useful as a summary of the whole workspace. Returns
 *  filenames in slot order; empty slots map to null. */
let multiDocGetAllFilenames: (() => (string | null)[]) | null = null;
/** Resolve one doc uid → its filename (across all panes + stacks). Used by
 *  collab to name a session after its OWNER doc, not the whole-window title. */
let multiDocGetFilenameForUid: ((uid: string) => string | null) | null = null;
let multiDocGetDocIdForUid: ((uid: string) => string | null) | null = null;
// Collab join/resume in the workspace (slot-picker session docs).
let multiDocCreateSessionDoc: (() => Promise<string | null>) | null = null;
let multiDocSetFilenameForUid: ((uid: string, name: string) => void) | null = null;
/** App-quit path: the shell prompts to save every unsaved pane, returning false
 *  if the user cancels (abort the quit). null in single-doc mode. */
let multiDocPromptSaveAllForQuit: (() => Promise<boolean>) | null = null;
/** `flashSaveSuccess`'s multi-pane redirect: flash the FOCUSED pane's own
 *  Save/Autosave chip buttons instead of the shared ribbon ones, which are
 *  hidden in this mode (see body.pmd-multi-doc #export-btn in style.css).
 *  null in single-doc mode. */
let multiDocFlashFocusedChip: (() => void) | null = null;

/** Full focused-file plumbing for the Save / Save-As flow — reads
 *  the filename plus the on-disk handle and on-disk format. */
let multiDocGetFocusedFile:
  | (() => {
      filename: string;
      handle: unknown | null;
      format: 'cmir' | 'docx' | null;
      docId: string | null;
      uid: string;
      dirty?: boolean;
    } | null)
  | null = null;
let multiDocSetFocusedFile:
  | ((file: { filename: string; handle: unknown | null; format: 'cmir' | 'docx' | null }) => void)
  | null = null;
/** Live view / linked-copy counts in the focused pane's doc. Backs the
 *  autosave button's "paused" state in multi-pane mode, mirroring
 *  `activeSaveDocLiveLinkCounts()`'s role in single-doc mode. */
let multiDocGetFocusedLiveLinkCounts: (() => { views: number; copies: number }) | null = null;
/** Set the focused DocRecord's Learn docId (minted/forked lazily). */
let multiDocSetFocusedDocId: ((docId: string) => void) | null = null;
/** By-uid variants of the focused getters/setters above — what a save flow
 *  uses to commit to the doc it STARTED from rather than whichever pane is
 *  focused when the write lands. */
type DocFileInfo = {
  filename: string;
  handle: unknown | null;
  format: 'cmir' | 'docx' | null;
  docId: string | null;
  uid: string;
  dirty?: boolean;
};
let multiDocGetFileForUid: ((uid: string) => DocFileInfo | null) | null = null;
let multiDocSetFileForUid:
  | ((uid: string, file: { filename: string; handle: unknown | null; format: 'cmir' | 'docx' | null }) => void)
  | null = null;
let multiDocSetDocIdForUid: ((uid: string, docId: string) => void) | null = null;
/** Whether the pane owning `view` has lay speaking on (per-document in
 *  three-pane mode). Backs the "Left" readout under the ribbon timer. */
let multiDocLaySpeakingForView: ((view: EditorView) => boolean) | null = null;
/** Find the live view of any pane in this window (focused or not) whose
 *  DocRecord carries `docId`, else null. Backs the inbound-jump host and
 *  the plugin API's local-first jump, so a doc open in an unfocused pane
 *  jumps without the main-process broadcast hop. */
let multiDocFindViewForDocId:
  | ((docId: string, opts?: { raise?: boolean }) => EditorView | null)
  | null = null;
/** Web unload hooks: any unsaved pane, and flush pending journals now. */
let multiDocAnyDirty: (() => boolean) | null = null;
let multiDocFlushJournals: (() => void) | null = null;
/** Mode-switch hook: journal every open DocRecord across every
 *  slot's stack so the auto-recover-on-reload flow can rebuild
 *  the workspace in the new layout. Returns each doc's uid +
 *  pre-switch dirty state for the mode-switch marker. */
let multiDocJournalAll: (() => Promise<ModeSwitchDoc[]>) | null = null;
/** Web three-pane → one-per-window: close every non-focused doc (save-prompting
 *  dirty ones), keeping only the focused doc for the single-doc window. Returns
 *  false if the user cancelled a save prompt (the switch aborts). */
let multiDocReduceToFocused: (() => Promise<boolean>) | null = null;
/** Three-pane nav toggle: the global Show/Hide Navigation Pane control routes
 *  here so it acts on ALL per-slot outlines together (toggle = restore-all when
 *  any is hidden, else hide-all), and the pull-tab restores them all. */
let multiDocToggleAllNav: (() => void) | null = null;
let multiDocShowAllNav: (() => void) | null = null;
/** Web same-file guard: the file handles this window currently has open, so a
 *  peer window's cross-window duplicate-open query can compare against them
 *  (single-doc reports its one handle; multi-pane reports every pane's). */
let multiDocGetOpenHandles: (() => unknown[]) | null = null;
/** File handles open in THIS window right now, for the web same-file guard's
 *  query responder. */
function getThisWindowOpenHandles(): unknown[] {
  if (multiDocActive && multiDocGetOpenHandles) return multiDocGetOpenHandles();
  return singleDocHost.handle != null ? [singleDocHost.handle] : [];
}
/** "Recent workspaces" home-screen suggestion: the visible doc in each slot
 *  with a real on-disk path, in slot order — snapshotted right before a
 *  multi-pane window closes so it can be offered as a single "reopen this
 *  workspace" suggestion later. Electron only (see `getWorkspaceSnapshot`
 *  in multi-pane-shell.ts). */
let multiDocGetWorkspaceSnapshot:
  | (() => { handle: string; filename: string; format: 'cmir' | 'docx' | null }[])
  | null = null;
/** "Recent workspaces" restore: silently load a saved set of docs into
 *  slots 1..N, bypassing the slot picker — used right after boot when the
 *  user picks a "reopen this workspace" home-screen suggestion. */
let multiDocRestoreWorkspaceFromPaths:
  | ((entries: { handle: string; filename: string; format: 'cmir' | 'docx' | null }[]) => Promise<void>)
  | null = null;
/** Crash-recovery hook: load a recovered journal entry into the
 *  multi-pane workspace. The shell picks a slot (first empty, or
 *  prompts the user) and pushes a DocRecord built from the
 *  recovered doc + threads + handle + format. */
let multiDocOnRecoveredDoc:
  | ((entry: {
      uid: string;
      filename: string;
      handle: unknown;
      format: 'cmir' | 'docx' | null;
      docId: string | null;
      doc: import('prosemirror-model').Node;
      threads: Thread[];
      dirty: boolean;
    }) => Promise<void>)
  | null = null;

/** Multi-pane shell hooks. Called by `multi-pane-shell.ts` at boot
 *  to install the overrides that redirect the single-doc open /
 *  mountView paths into per-pane routing. */
export function enableMultiDocMode(opts: {
  onFileOpen: (opened: OpenedFile) => Promise<void> | void;
  onFilesOpen?: (opened: OpenedFile[]) => Promise<void> | void;
  showInContext?: (req: ShowInContextRequest) => Promise<void> | void;
  onNewDocDefaultSlot?: () => Promise<void> | void;
  onNewDocWithPicker?: () => Promise<void> | void;
  /** Move-to-window's cleanup step: close the doc with this uid (no
   *  matter which pane it's in by the time this runs) with no
   *  save/discard prompt, because its content has already been
   *  confirmed delivered to wherever it's going. */
  onCloseFocusedSilently?: (uid: string) => Promise<void> | void;
  toggleReadMode?: () => void;
  toggleReaderView?: () => void;
  toggleAutosave?: () => void;
  /** New Window: open another view of the focused pane's document. */
  newView?: () => Promise<void>;
  focusedHasLinkedViews?: () => boolean;
  /** Views of the document with `uid`, when it has more than one. */
  speechViewsFor?: (uid: string) => Array<{ label: string; isSpeechView: boolean; select: () => void }> | null;
  /** Zoom the focused pane's body by a percentage delta (per-pane zoom). */
  zoomFocusedBy?: (deltaPct: number) => void;
  /** Reset the focused pane's body zoom to 100%. */
  zoomFocusedReset?: () => void;
  newSpeechDocument?: () => void;
  markActiveAsSpeech?: () => void;
  sendToSpeechAtCursor?: () => void;
  sendToSpeechAtEnd?: () => void;
  sendToDropzone?: () => void;
  sendToStarred?: () => void;
  sendToRecipient?: () => void;
  getFocusedFilename?: () => string | null;
  /** The focused pane's document host, or null when no pane holds a doc. */
  getFocusedHost?: () => DocumentHost | null;
  setFocusedFilename?: (name: string) => void;
  getFocusedFile?: () => {
    filename: string;
    handle: unknown | null;
    format: 'cmir' | 'docx' | null;
    docId: string | null;
    uid: string;
    /** Unsaved edits in the focused doc (the cloud pill's Reload wording). */
    dirty?: boolean;
  } | null;
  setFocusedFile?: (file: { filename: string; handle: unknown | null; format: 'cmir' | 'docx' | null }) => void;
  /** The `getFocusedFile` / `setFocusedFile` / `setFocusedDocId` trio for a
   *  specific doc by uid. Save flows pin the doc they started from and use
   *  these to commit, so focus moving mid-save can't hand the saved file's
   *  path to another pane. The setters return false when the doc has been
   *  closed. */
  getFileForUid?: (uid: string) => DocFileInfo | null;
  setFileForUid?: (
    uid: string,
    file: { filename: string; handle: unknown | null; format: 'cmir' | 'docx' | null },
  ) => void;
  setDocIdForUid?: (uid: string, docId: string) => void;
  laySpeakingForView?: (view: EditorView) => boolean;
  /** Live view / linked-copy counts in the focused pane's doc — see
   *  `multiDocGetFocusedLiveLinkCounts`. */
  getFocusedLiveLinkCounts?: () => { views: number; copies: number };
  setFocusedDocId?: (docId: string) => void;
  anyDirty?: () => boolean;
  flushJournals?: () => void;
  /** Live view of any pane holding `docId` (focused or background), or null.
   *  `raise` surfaces a background pane so the user can see the landing
   *  spot; only `/jump` asks for it (see `findViewForDocId` below). */
  findViewForDocId?: (docId: string, opts?: { raise?: boolean }) => EditorView | null;
  getAllFilenames?: () => (string | null)[];
  /** Filename of the open doc with `uid` (across all panes + stacks), or null.
   *  Lets collab publish/label a session with its OWNER doc's name rather than
   *  the whole-window title. */
  getFilenameForUid?: (uid: string) => string | null;
  getDocIdForUid?: (uid: string) => string | null;
  /** Collab join/resume in the workspace: create a fresh unsaved doc in a
   *  user-picked slot to hold the session. Returns its uid, or null when the
   *  user cancels the slot picker. */
  createSessionDoc?: () => Promise<string | null>;
  /** Rename the open doc with `uid` wherever it lives — session title adoption
   *  targets the owner doc, which may no longer be the focused one. */
  setFilenameForUid?: (uid: string, name: string) => void;
  /** App-quit path: prompt to save every unsaved doc across all panes (without
   *  closing them). Returns false if the user cancels — the quit aborts. */
  promptSaveAllForQuit?: () => Promise<boolean>;
  /** Flash the focused pane's own Save/Autosave chip buttons instead of
   *  the shared ribbon ones. */
  flashFocusedChip?: () => void;
  onRecoveredDoc?: (entry: {
    uid: string;
    filename: string;
    handle: unknown;
    format: 'cmir' | 'docx' | null;
    docId: string | null;
    doc: import('prosemirror-model').Node;
    threads: Thread[];
    dirty: boolean;
  }) => Promise<void>;
  journalAll?: () => Promise<ModeSwitchDoc[]>;
  reduceToFocusedForModeSwitch?: () => Promise<boolean>;
  getOpenHandles?: () => unknown[];
  toggleAllNav?: () => void;
  showAllNav?: () => void;
  getWorkspaceSnapshot?: () => { handle: string; filename: string; format: 'cmir' | 'docx' | null }[];
  restoreWorkspaceFromPaths?: (
    entries: { handle: string; filename: string; format: 'cmir' | 'docx' | null }[],
  ) => Promise<void>;
  arrangeForSpeech?: (side: 'left' | 'right', speechPct: number) => boolean;
}): void {
  multiDocActive = true;
  multiDocOnFileOpen = opts.onFileOpen;
  multiDocOnFilesOpen = opts.onFilesOpen ?? null;
  multiDocShowInContext = opts.showInContext ?? null;
  multiDocOnNewDocDefaultSlot = opts.onNewDocDefaultSlot ?? null;
  multiDocNewDocWithPicker = opts.onNewDocWithPicker ?? null;
  multiDocCloseFocusedSilently = opts.onCloseFocusedSilently ?? null;
  multiDocToggleReadMode = opts.toggleReadMode ?? null;
  multiDocToggleReaderView = opts.toggleReaderView ?? null;
  multiDocToggleAutosave = opts.toggleAutosave ?? null;
  multiDocNewView = opts.newView ?? null;
  multiDocFocusedHasLinkedViews = opts.focusedHasLinkedViews ?? null;
  setSpeechDocViewsResolver(opts.speechViewsFor ?? null);
  multiDocZoomBy = opts.zoomFocusedBy ?? null;
  multiDocZoomResetHook = opts.zoomFocusedReset ?? null;
  multiDocNewSpeechDocument = opts.newSpeechDocument ?? null;
  multiDocMarkActiveAsSpeech = opts.markActiveAsSpeech ?? null;
  multiDocArrangeForSpeech = opts.arrangeForSpeech ?? null;
  multiDocSendToSpeechAtCursor = opts.sendToSpeechAtCursor ?? null;
  multiDocSendToSpeechAtEnd = opts.sendToSpeechAtEnd ?? null;
  multiDocSendToDropzone = opts.sendToDropzone ?? null;
  multiDocSendToStarred = opts.sendToStarred ?? null;
  multiDocSendToRecipient = opts.sendToRecipient ?? null;
  multiDocGetFocusedFilename = opts.getFocusedFilename ?? null;
  multiDocSetFocusedFilename = opts.setFocusedFilename ?? null;
  multiDocGetFocusedFile = opts.getFocusedFile ?? null;
  multiDocGetFocusedHost = opts.getFocusedHost ?? null;
  multiDocSetFocusedFile = opts.setFocusedFile ?? null;
  multiDocGetFileForUid = opts.getFileForUid ?? null;
  multiDocSetFileForUid = opts.setFileForUid ?? null;
  multiDocSetDocIdForUid = opts.setDocIdForUid ?? null;
  multiDocLaySpeakingForView = opts.laySpeakingForView ?? null;
  multiDocGetFocusedLiveLinkCounts = opts.getFocusedLiveLinkCounts ?? null;
  multiDocSetFocusedDocId = opts.setFocusedDocId ?? null;
  multiDocFindViewForDocId = opts.findViewForDocId ?? null;
  multiDocGetAllFilenames = opts.getAllFilenames ?? null;
  multiDocGetFilenameForUid = opts.getFilenameForUid ?? null;
  multiDocGetDocIdForUid = opts.getDocIdForUid ?? null;
  multiDocCreateSessionDoc = opts.createSessionDoc ?? null;
  multiDocSetFilenameForUid = opts.setFilenameForUid ?? null;
  multiDocPromptSaveAllForQuit = opts.promptSaveAllForQuit ?? null;
  multiDocFlashFocusedChip = opts.flashFocusedChip ?? null;
  multiDocAnyDirty = opts.anyDirty ?? null;
  multiDocFlushJournals = opts.flushJournals ?? null;
  multiDocOnRecoveredDoc = opts.onRecoveredDoc ?? null;
  multiDocJournalAll = opts.journalAll ?? null;
  multiDocReduceToFocused = opts.reduceToFocusedForModeSwitch ?? null;
  multiDocGetOpenHandles = opts.getOpenHandles ?? null;
  multiDocToggleAllNav = opts.toggleAllNav ?? null;
  multiDocShowAllNav = opts.showAllNav ?? null;
  multiDocGetWorkspaceSnapshot = opts.getWorkspaceSnapshot ?? null;
  multiDocRestoreWorkspaceFromPaths = opts.restoreWorkspaceFromPaths ?? null;
  // Hide the single-doc editor surface. The multi-pane shell
  // mounts its own DOM into #app alongside it. The comments
  // column is NOT hidden — the shell adopts it as a sibling of
  // the multi-row (a narrow fourth slot that shrinks the three
  // doc panes equally) and its visibility follows the same
  // `commentsVisible` setting as in single-pane.
  editorEl.hidden = true;
  // Hide the global single-pane nav panel; the multi-pane shell
  // renders its own per-section nav.
  navEl.hidden = true;
  document.body.classList.add('pmd-multi-doc');
  // The shared exportBtn is enabled by the multi-pane shell once
  // any pane has a view focused — for safety, enable it here too.
  exportBtn.disabled = false;
}

/** All mark names any formatting-panel button cares about — the fused
 *  selection walk answers presence for the whole set in one pass. */
const FUSED_MARK_NAMES = ['cite_mark', 'underline_mark', 'emphasis_mark'] as const;

/** One-frame coalescing for the selection-mirroring chrome (font-size chip,
 *  cursor-color readout, formatting-panel pressed states, numbering buttons)
 *  — perf audit A-01, 2026-07-11. These used to run inline on EVERY
 *  transaction, each doing its own O(selection) walk: drag-selecting
 *  dispatches a selection transaction per pointermove (~60-125/s), so
 *  growing a selection across a master file saturated the main thread
 *  recomputing four readouts. The flush reads view.state at frame time, so
 *  a burst of transactions inside one frame costs ONE fused walk; readouts
 *  land at most a frame (~16 ms) late, imperceptible for passive
 *  indicators. Settings/mount/benchmark refresh paths still call the
 *  refreshers directly (synchronously) — the gate at the dispatch site is
 *  complete because these readouts depend only on doc, selection,
 *  storedMarks, and settings. */
let selectionChromePending = false;
function scheduleSelectionChromeRefresh(): void {
  if (selectionChromePending) return;
  selectionChromePending = true;
  requestAnimationFrame(() => {
    selectionChromePending = false;
    flushSelectionChrome();
  });
}
function flushSelectionChrome(): void {
  // ONE walk answers font uniformity, mark presence, and numbering units
  // for a range selection; every empty-selection path is O(1) and computed
  // inside the consumers as before.
  const chrome =
    view && !view.state.selection.empty
      ? computeSelectionChrome(view.state, FUSED_MARK_NAMES, ptForRun)
      : null;
  refreshFontSizeDisplay(chrome);
  refreshCursorColorDisplay();
  refreshFormattingPanelButtonStates(chrome);
  syncNumberingButtons(chrome);
}

/** Used by the multi-pane shell: route the shared ribbon /
 *  chrome through the currently-focused pane's view. */
export function setActiveView(v: EditorView | null): void {
  const focusChanged = v !== view;
  if (focusChanged) {
    // A real focus change — pane switch, stack switch, home screen — not
    // the per-transaction re-run (same view). An open find bar belongs to
    // the outgoing pane: close it now, while it can still clear that
    // pane's match decorations and nav hit markers. Left open, closing it
    // from the new pane clears the NEW pane's (empty) state and the old
    // pane's highlights are stuck until find is reopened there. No
    // refocus — focus is already moving.
    findReplaceBar?.close({ refocusEditor: false });
  }
  view = v;
  // Paint-mode visuals live on a specific editor element; the brush
  // itself follows focus (the mouseup handler resolves the view at
  // stroke time), so move the armed cursor/class to the pane it now
  // applies to. Must run AFTER `view` is reassigned — the color
  // panel's viewRef reads it. No-op when nothing is armed or painted.
  if (focusChanged) colorPanel?.syncPaintbrushView();
  if (v) {
    currentDoc = v.state.doc;
  }
  // The shared collab chip follows the focused doc's session — repaint it
  // now instead of waiting for that session's next status event.
  notifyCollabFocusChange();
  // Re-sync the chrome that depends on `view` (font-size chip,
  // word-count display, paragraph integrity indicator,
  // read-mode toggle pressed-state, speech-mark button, etc.).
  // The selection-mirroring quartet coalesces to one fused walk per frame
  // — the multi-pane dispatch re-runs setActiveView per focused-pane
  // transaction, which used to pay all four walks a second time (A-01).
  scheduleSelectionChromeRefresh();
  refreshWordCount();
  refreshReadModeBtn();
  // Same for the reading view button: it speaks for the focused pane.
  // It used to be repainted only when toggled, so it stayed lit for a
  // pane that was no longer focused.
  refreshReaderViewBtn();
  refreshSpeechMarkBtn();
  refreshAutosaveBtn();
  // A real focus change away from the pane auto-scroll is running on stops
  // it — a no-op when it's running on THIS view (including the multi-pane
  // per-transaction re-run of setActiveView, which passes the same view).
  stopAutoScrollIfOtherView(v);
  refreshAutoScrollBtn();
  // Status-bar zoom % reflects the focused pane's per-pane zoom in multi-doc.
  refreshZoomStatus();
  updateWindowTitle();
}

/** Read-only accessor for the active view — exposed so other
 *  modules (multi-pane shell) can register listeners that need it. */
export function getActiveView(): EditorView | null {
  return view;
}

/** Benchmark lifecycle (Settings → Benchmark). The mutating editing test runs
 *  on the live doc, but `dispatchTransaction` checks `isBenchmarkActive()` and
 *  skips the autosave / dirty / nav-rebuild side effects, so nothing touches
 *  disk and the nav doesn't churn. `endBenchmark` reverts the whole editor state
 *  (doc + selection + undo history) from the pre-run snapshot and refreshes the
 *  chrome that was suppressed. */
export function beginBenchmark(): EditorState | null {
  const v = getActiveView();
  if (!v) return null;
  setBenchmarkActive(true);
  return v.state;
}
export function endBenchmark(snapshot: EditorState | null): void {
  const v = getActiveView();
  if (v && snapshot) v.updateState(snapshot);
  setBenchmarkActive(false);
  if (v) {
    scheduleHeavyUpdate();
    refreshFontSizeDisplay();
    refreshCursorColorDisplay();
    refreshFormattingPanelButtonStates();
    syncNumberingButtons();
  }
}

// Live context for ribbon commands that read settings at keypress
// time — active highlight / shading color for F11 / Mod-F11; condense
// behavior flags for F3 / Alt-F3 / Mod-Alt-F3.
// Collaboration sessions: everything heavy (Loro wasm, transport) lives
// in the lazily-imported collab-ui module; these seams hand it the view
// and the two state-swap capabilities it needs. Dormant unless the
// collab gate is open (see collab/collab-gate.ts).
let collabUiModule: Promise<typeof import('./collab/collab-ui.js')> | null = null;
/** Display filename for a doc uid across single-doc + multi-pane. Collab names
 *  a session after its OWNER doc via this; document.title is unusable in
 *  multi-pane (every open doc joined by " · "). Null when the uid isn't open
 *  here (e.g. its pane lives in another window). */
function resolveDocFilename(uid: string): string | null {
  if (multiDocActive && multiDocGetFilenameForUid) return multiDocGetFilenameForUid(uid);
  return uid === singleDocHost.uid ? singleDocHost.filename : null;
}

/** Persistent docId for a doc uid (null before first save) — stamped
 *  into session records so open-from-disk can match a file to its
 *  session (see checkSessionRejoinForOpenedDoc). */
function resolveDocPersistentId(uid: string): string | null {
  if (multiDocActive && multiDocGetDocIdForUid) return multiDocGetDocIdForUid(uid);
  return uid === singleDocHost.uid ? singleDocHost.docId : null;
}

function loadCollabUi(): Promise<typeof import('./collab/collab-ui.js')> {
  return (collabUiModule ??= import('./collab/collab-ui.js').then((m) => {
    // Tell collab-ui which doc is focused so its shared chip / no-deps flows
    // (copy-code, invite) act on the session the user is looking at when a
    // window holds more than one.
    m.setCollabFocusResolver(() => activeDocIdentity().sessionUid);
    // Resolve a session's OWNER doc uid → its filename, so the title published
    // to joiners (and invite labels) is that doc's name — not the whole-window
    // title, which in multi-pane is every open doc joined by " · ".
    m.setCollabDocTitleResolver((uid) => resolveDocFilename(uid));
    m.setCollabDocIdResolver((uid) => resolveDocPersistentId(uid));
    return m;
  }));
}
// Receive-pill invites: hand the share code from a `room-invite` inbox
// row to the lazy collab module. Registered unconditionally (cheap
// setter); the pill itself gates the Join button on collabEnabled().
// Deps are picked PER CLICK: the multi-pane workspace joins into a
// user-picked slot; single-pane joins in place (or spawns a window).
// The returned promise reports success so the pill only consumes the
// invite (and its share code) when the join actually landed.
setCollabInviteJoiner((code) =>
  loadCollabUi().then((m) =>
    m.joinSessionWithCode(multiDocActive ? makeMultiPaneSessionDeps() : collabDeps, code),
  ),
);
setCollabInviter((target) => {
  void loadCollabUi().then((m) => m.inviteTargetFlow(collabDeps, target));
});
// The Send pill's Start-session button — identical to running the Start
// Collaboration Session command (same confirm, same share-code copy).
// collabDeps in BOTH modes: its getOwnerUid resolves the FOCUSED doc,
// which is what starting means in three-pane too. The multi-pane deps
// are join-shaped — their uid is null until newSessionDoc() fills it,
// which start never calls — so using them here bound the session to an
// empty uid with the window-joined title ("A.docx · B.docx") in the
// confirm, orphaned from every pane footer (field find, 2026-08-12).
setCollabSessionStarter(() => {
  void loadCollabUi().then((m) => m.startSessionFlow(collabDeps));
});
// The Receive pill's Join button — same flow (and same deps choice) as
// the Join or Rejoin Collaboration Session command: multi-pane joins into a
// user-picked slot; single-pane in place.
setCollabSessionJoinPrompt(() => {
  void loadCollabUi().then((m) =>
    m.joinSessionFlow(multiDocActive ? makeMultiPaneSessionDeps() : collabDeps),
  );
});
// Per-doc comment-id allocation: a comment gets a random (collision-safe) id
// only when the doc it's created in is itself co-edited. Comment creation always
// targets the active doc, so test THAT doc's session — a non-co-edited doc open
// beside a co-edited one still gets clean sequential ids. Cheap sync check.
setCommentIdSessionResolver(() => collabPluginSourceFor(activeDocIdentity().sessionUid) != null);
const collabDeps = {
  getView: () => view,
  // Co-editing a document that is open in several views is not supported
  // yet: the session would bind to one view's editor. Enforced where
  // every start route arrives (see CollabUiDeps.startBlocked).
  startBlocked: () =>
    (multiDocActive && multiDocFocusedHasLinkedViews?.()) || hasSiblingWindows()
      ? 'This document is open in more than one view. Close the extra views to start a co-editing session.'
      : null,
  // The uid of the doc a session is being started/joined for = the focused
  // doc's uid. Captured at install so the binding attaches only to that view.
  getOwnerUid: () => activeDocIdentity().sessionUid,
  // Resolve a doc uid to its live view (single-doc main view + every pane are
  // registered here). Lets a session bind to its OWNER's view, not the focused
  // one — so each doc's presence/comments render in its own pane.
  getViewForUid: (uid: string) => getSpeechDocResolver().viewForUid(uid),
  // The blessed same-view plugin swap (same pattern as the keybinding
  // settings subscriber): a session starting/ending changes the plugin
  // stack, and buildEditorPlugins consults the collab plugin source. Pass the
  // focused doc's uid so the collab plugins are (re)attached only when the
  // focused view is the session owner.
  refreshPlugins: () => {
    if (view) {
      view.updateState(
        view.state.reconfigure({ plugins: buildEditorPlugins(activeDocIdentity().sessionUid) }),
      );
    }
  },
  // Rebuild a SPECIFIC doc's plugin stack by uid — session-end paths target
  // the owner doc's view, which may not be the focused one (multi-pane).
  refreshPluginsForUid: (uid: string) => {
    const v = getSpeechDocResolver().viewForUid(uid);
    if (v) v.updateState(v.state.reconfigure({ plugins: buildEditorPlugins(uid) }));
  },
  // Name the (unsaved) session doc: window title, filename chip, and
  // the save-as default all follow singleDocHost.filename. No handle — the
  // first save still prompts for a location, pre-filled with this name.
  setDocTitle: (title: string) => {
    // Never clobber a doc the user has SAVED — their on-disk name wins
    // over a host's mid-session rename arriving through the meta map.
    if (singleDocHost.handle) return;
    singleDocHost.filename = title;
    updateWindowTitle();
  },
  // Joining a session opens a new unsaved doc IN THIS WINDOW — never
  // via ribbonContext.newDocument(), which SPAWNS a window on desktop
  // and would strand the session binding in a window that never gets
  // it (field bug: joiner saw an unrelated new window plus an inert
  // "synced" chip here). The Loro binding replaces the empty content
  // from the session's CRDT state after the swap.
  newSessionDoc: () => replaceWithSessionDoc(),
  // Accepting an invite shouldn't overwrite the doc you're working in: on
  // desktop multi-window, if this window holds a real doc (not the disposable
  // starter), open the session in a NEW window instead. Returns true when it
  // spawned — the caller aborts the in-window join, and the spawned window
  // re-enters the join with a starter open, so it joins in place. Web /
  // single-window (or the starter already open) → false → join here.
  spawnJoinWindow: (shareCode: string): boolean => {
    const host = getHost();
    // Three-pane is ONE window: sessions join into slots (the multi-pane deps
    // below), never a spawned OS window. This gate is defense-in-depth for any
    // caller that reaches the single-pane deps while the workspace is active —
    // isPristineStarter is single-pane module state and stale garbage here
    // (field bug: spawn-to-join dead-ended in "This file is empty…").
    if (multiDocActive) return false;
    if (!host.canSpawnWindow || isPristineStarter) return false;
    void host
      .spawnWindow({
        filename: '',
        bytes: new Uint8Array(),
        handle: null,
        format: null,
        uid: null,
        joinShareCode: shareCode,
      })
      .catch((err) => {
        console.error('Spawn-to-join failed:', err);
        showToast('Could not open a new window for the session.');
      });
    return true;
  },
};

/** Deps for joining/resuming a session in the multi-pane workspace. The
 *  session doc is created in a slot the user picks, and every hook resolves
 *  through THAT doc's uid — never the focused pane, which can change mid-flow
 *  (same per-uid pattern as the mode-switch auto-resume deps). Single-use:
 *  build one per join/resume flow — the created doc's uid lives in the
 *  closure. Field bugs this replaces: the single-pane deps either aborted
 *  ("Join cancelled" after streaming the whole doc — replaceWithSessionDoc
 *  bails under multiDocActive) or spawned a second window that dead-ended in
 *  the empty-file open error (2026-07-10). */
/** `existingUid` pins the deps to an ALREADY-open doc — the
 *  open-from-disk rejoin gate resumes in place (existingDoc mode), so
 *  newSessionDoc never runs and the slot picker never appears; without
 *  the pin, getOwnerUid() would stay null and the session would bind
 *  to nothing. Ordinary flows omit it: uid is set when the slot picker
 *  creates the session doc. */
function makeMultiPaneSessionDeps(existingUid?: string) {
  let uid: string | null = existingUid ?? null;
  const viewFor = (u: string | null): EditorView | null =>
    u ? getSpeechDocResolver().viewForUid(u) : null;
  return {
    // Before the session doc exists this is only consulted by guards; the
    // focused pane's view is fine (and null is allowed — the flows create
    // their doc via newSessionDoc).
    getView: () => viewFor(uid) ?? getActiveView(),
    getOwnerUid: () => uid,
    getViewForUid: (u: string) => getSpeechDocResolver().viewForUid(u),
    refreshPlugins: () => {
      const v = viewFor(uid);
      if (v) v.updateState(v.state.reconfigure({ plugins: buildEditorPlugins(uid) }));
    },
    refreshPluginsForUid: (u: string) => {
      const v = getSpeechDocResolver().viewForUid(u);
      if (v) v.updateState(v.state.reconfigure({ plugins: buildEditorPlugins(u) }));
    },
    // Adopt the host-published title on the session doc's own record (by
    // uid — focus may have moved during the join round-trip).
    setDocTitle: (title: string) => {
      if (uid) multiDocSetFilenameForUid?.(uid, title);
    },
    // Fresh unsaved doc in a user-picked slot; the Loro binding replaces its
    // blank content with the session's CRDT state after refreshPlugins.
    newSessionDoc: async (): Promise<boolean> => {
      const created = (await multiDocCreateSessionDoc?.()) ?? null;
      if (!created) return false;
      uid = created;
      return true;
    },
    // Deliberately no spawnJoinWindow: the workspace is ONE window — sessions
    // join into slots, never new OS windows.
  };
}

const ribbonContext: RibbonContext = {
  highlightColor: () => settings.get('lastHighlightColor'),
  shadingColor: () => settings.get('lastShadingColor'),
  paragraphIntegrity: () => settings.get('paragraphIntegrity'),
  usePilcrows: () => settings.get('usePilcrows'),
  extractUndertagInQuotes: () => settings.get('extractUndertagInQuotes'),
  headingMode: () => settings.get('headingMode'),
  condenseOnPaste: () => settings.get('condenseOnPaste'),
  // Undo / redo route per FOCUSED document (the keymaps only fire on the
  // focused view, whose record uid is activeDocIdentity's): the session's
  // undo manager when a live collaboration owns undo, else history with
  // read mode's limits. Resolved lazily — the commands are defined later
  // in this module and only run at press time.
  undoCommand: () =>
    collabPluginSourceFor(activeDocIdentity().sessionUid)?.ownsUndo() ? collabUndo : readModeAwareUndo,
  redoCommand: () =>
    collabPluginSourceFor(activeDocIdentity().sessionUid)?.ownsUndo() ? collabRedoOrRepeat : redoOrRepeat,
  collabStartSession: () => {
    void loadCollabUi().then((m) => m.startSessionFlow(collabDeps));
  },
  collabJoinSession: () => {
    // Multi-pane joins into a user-picked slot; single-pane in place.
    void loadCollabUi().then((m) =>
      m.joinSessionFlow(multiDocActive ? makeMultiPaneSessionDeps() : collabDeps),
    );
  },
  collabCopyShareCode: () => {
    void loadCollabUi().then((m) => m.copyShareCodeFlow());
  },
  collabCopyInviteLink: () => {
    void loadCollabUi().then((m) => m.copyInviteLinkFlow());
  },
  collabCopyViewCode: () => {
    void loadCollabUi().then((m) => m.copyViewCodeFlow());
  },
  collabCopyViewLink: () => {
    void loadCollabUi().then((m) => m.copyViewLinkFlow());
  },
  collabInviteStarred: () => {
    void loadCollabUi().then((m) => m.inviteStarredFlow());
  },
  openDevConsole: () => {
    void getElectronHost()?.toggleDevTools();
  },
  collabEndSession: () => {
    void loadCollabUi().then((m) => m.endSessionFlow(collabDeps));
  },
  clearFormattingOnNamedStyleToggleOff: () =>
    settings.get('clearFormattingOnNamedStyleToggleOff'),
  clearRemovesHighlighting: () => settings.get('clearRemovesHighlighting'),
  effectivePtForNode: (node, parent) => effectivePtForNode(node, parent),
  normalPt: () => settings.get('displaySizes').normal,
  shrinkRestoresOmissionsToNormal: () =>
    settings.get('shrinkRestoresOmissionsToNormal'),
  shrinkProtectionPatterns: () =>
    compileShrinkProtections(
      settings.get('shrinkCustomProtections'),
      // When the user has picked Custom, feed the literal pause /
      // resume marker strings into the protection list so the
      // markers we emit are also auto-protected from shrink. The
      // six built-in delimiter shapes are already covered by the
      // static base.
      settings.get('condenseWarningDelimiter') === 'custom'
        ? settings.get('condenseWarningCustomPauseMarker')
        : '',
      settings.get('condenseWarningDelimiter') === 'custom'
        ? settings.get('condenseWarningCustomResumeMarker')
        : '',
    ),
  shrinkToPt: () => settings.get('shrinkToPt'),
  shrinkToWarnings: () => ({
    before: settings.get('shrinkToWarningBefore'),
    after: settings.get('shrinkToWarningAfter'),
  }),
  condenseWarningMarkers: () => {
    const d = settings.get('condenseWarningDelimiter');
    if (d === 'custom') {
      return {
        pause: settings.get('condenseWarningCustomPauseMarker'),
        resume: settings.get('condenseWarningCustomResumeMarker'),
      };
    }
    const close = condenseWarningCloseFor(d);
    return {
      pause: `${d}PARAGRAPH INTEGRITY PAUSES${close}`,
      resume: `${d}PARAGRAPH INTEGRITY RESUMES${close}`,
    };
  },
  runCreateReference: () => {
    if (!view) return;
    void createReference(view.state, effectivePtForNode, {
      includeHeading: settings.get('createReferenceIncludeHeading'),
      delimiter: settings.get('createReferenceDelimiter'),
      includeCite: settings.get('createReferenceIncludeCite'),
      customHeading: settings.get('createReferenceCustomHeading'),
      headingBold: settings.get('createReferenceHeadingBold'),
      headingItalic: settings.get('createReferenceHeadingItalic'),
      headingEmphasized: settings.get('createReferenceHeadingEmphasized'),
      headingUnderlined: settings.get('createReferenceHeadingUnderlined'),
      shrink: settings.get('createReferenceShrinks'),
      shrinkPt: settings.get('createReferenceShrinkPt'),
      highlightMode: settings.get('createReferenceHighlightMode'),
      useGray50: settings.get('forReferenceUseGray50'),
    }).then((result) => {
      // Every outcome gets surfaced — the silent-failure version of
      // this taught a user that the button "needs five clicks".
      if (result === 'copied') showToast('Copied!');
      else if (result === 'invalid-selection')
        showToast('Create Reference: select body text inside a single card first.');
      else showToast(CLIPBOARD_BUSY_MESSAGE);
    });
  },
  openWordCountDialog: () => {
    if (view) openWordCount(view);
  },
  toggleReaderView: () => toggleReaderViewCommand(),
  saveWorkspace: () => saveCurrentLayout(),
  showPerformanceStats: () => openPerfStats(),
  arrangeWindows: () => {
    const side = settings.get('arrangeSpeechSide');
    const speechPct = settings.get('arrangeSpeechPct');
    if (multiDocActive) {
      // Three-pane: slots, not windows.
      if (multiDocArrangeForSpeech && !multiDocArrangeForSpeech(side, speechPct)) {
        showToast('Nothing to arrange — open a document first.');
      }
      return;
    }
    void (async () => {
      const result = await getElectronHost()?.arrangeWindows({ side, speechPct });
      if (!result) {
        showToast('Arranging windows requires the desktop edition.');
        return;
      }
      if (!result.speechFound) {
        showToast('No speech doc yet — every window went to the docs side. Mark a speech doc first.');
      }
    })();
  },
  placeWindow: (req) => {
    // Always the OS window, three-pane included — slots have Mod-1/2/3.
    // A Move that has nowhere to go (Left from the left half) resolves
    // `done: false` and stays silent on purpose: that is the designed
    // no-op, not a failure worth a toast.
    void (async () => {
      const result = await getElectronHost()?.placeWindow(req);
      if (!result) showToast('Moving the window requires the desktop edition.');
    })();
  },
  reopenWorkspace: () => {
    if (!getElectronHost()) {
      showToast('Reopening a workspace requires the desktop edition.');
      return;
    }
    if (!settings.get('lastWorkspaceEnabled')) {
      showToast(LAST_WORKSPACE_OFF_MESSAGE);
      return;
    }
    const snapshot = lastWorkspace();
    if (!snapshot) {
      showToast('No saved workspace yet.');
      return;
    }
    void (async () => {
      const opened = await restoreWorkspace(snapshot);
      if (opened === 0) showToast('Every document in that workspace is already open.');
    })();
  },
  reloadFromDisk: () => {
    if (!getElectronHost()) {
      showToast('Reload From Disk requires the desktop edition.');
      return;
    }
    void reloadActiveDocFromDisk().then((ran) => {
      if (!ran) showToast('Reload From Disk isn’t available here.');
    });
  },
  printDocument: () => {
    if (!view) return;
    const host = getElectronHost();
    // Desktop: the OS print dialog via the main process. Browser: the
    // browser's own. Either way it prints the focused pane's document as
    // it looks now (read mode included).
    const title = activeFile().filename || 'CardMirror';
    const opts: PrintOptions = host
      ? host.printHtml
        ? { title, printHtml: (html) => host.printHtml!(html) }
        : { nativePrint: () => host.printWindow() }
      : {};
    void printDocument(view, opts).then((result) => {
      if (result === 'empty') showToast('Nothing to print — the document is empty (or read mode is hiding all of it).');
    });
  },
  openContainingFolder: () => {
    const host = getElectronHost();
    if (!host) {
      showToast('Open Containing Folder requires the desktop edition.');
      return;
    }
    // Focus-aware in both modes: activeFile() reads the focused pane's
    // record in multi-doc, the module-level values in single-doc. The
    // handle IS the absolute path on desktop.
    const { handle } = activeFile();
    if (typeof handle === 'string' && handle.length > 0) {
      void host.showItemInFolder(handle);
    } else {
      showToast('This document hasn\u2019t been saved to a file yet.');
    }
  },
  toggleReadMode: () => {
    if (multiDocActive && multiDocToggleReadMode) {
      // Per-pane in multi-doc mode: flip the focused pane's
      // state and apply it locally without touching the global
      // setting (so the other panes keep theirs).
      multiDocToggleReadMode();
    } else {
      settings.set('readMode', !settings.get('readMode'));
    }
    if (settings.get('jumpToDocTopOnReadModeToggle') && view) {
      const tr = view.state.tr.setSelection(Selection.atStart(view.state.doc));
      view.dispatch(tr.scrollIntoView());
    }
  },
  toggleAutoScroll: () => {
    if (isAutoScrolling()) {
      stopAutoScroll();
      return;
    }
    if (!view) return;
    const reader = settings.get('readers')[0] ?? { name: 'Reader 1', wpm: 200 };
    // With "Start and pause Auto-Scroll with the timer" on, the speech clock
    // starts first, so the run (which looks at the clock on its first frame)
    // follows the blue bar.
    const clockStarted = startClockWithAutoScroll();
    // Stopping Auto-Scroll never pauses the clock (auto-scroll-timer-link.ts).
    const started = startAutoScroll(view, reader, () => refreshAutoScrollBtn(), {
      // Follow the blue bar whenever it would show; otherwise pace by wpm.
      bar: paceBarFor,
      followClock: () => settings.get('paceGuides') && speechClockStarted(getTimerStateNow()),
      // Pace at the lay rate while the document is on the lay speaking toggle
      // (per pane in three-pane mode), like the read-time readouts do.
      useLay: () => {
        const v = view;
        if (!v) return false;
        return multiDocActive && multiDocLaySpeakingForView ? multiDocLaySpeakingForView(v) : laySpeakingOn;
      },
    });
    if (!started) {
      if (clockStarted) pauseTimerNow();
      showToast('Nothing to auto-scroll — the document fits on screen, or you\u2019re already at the end.');
    }
    refreshAutoScrollBtn();
  },
  openShortcutsReference: () => openReference(),
  toggleCommentsVisible: () => {
    if (!commentsColumn || !commentsColumnEl) return;
    const next = commentsColumnEl.hidden;
    commentsColumn.setVisible(next);
    commentsToggleBtn?.setAttribute('aria-pressed', next ? 'true' : 'false');
    commentsColumn.render();
  },
  addCommentToSelection: () => {
    if (!view || !commentsColumn) return;
    const newId = addCommentToSelection(view);
    if (!newId) return;
    if (commentsColumnEl?.hidden) {
      commentsColumn.setVisible(true);
      commentsToggleBtn?.setAttribute('aria-pressed', 'true');
    }
    commentsColumn.render();
    commentsColumn.focusReplyForThread(newId);
  },
  aiAskAboutSelection: () => {
    if (!view || !commentsColumn) return;
    if (!settings.get('aiFeaturesEnabled')) {
      showToast(AI_DISABLED_MESSAGE);
      return;
    }
    const sel = view.state.selection;
    if (sel.empty) {
      showToast('Select text or an image to ask about.');
      return;
    }
    // Vision cost is bounded: only the first few images in the selection
    // are sent. Tell the user when some are left out.
    const imgCount = countSelectionImages(view.state, sel.from, sel.to);
    if (imgCount > 5) showToast(`The AI will see the first 5 of ${imgCount} images.`);
    // AI threads live in the local annotation layer (per-user, never
    // serialized into the shared doc) — anchored by descriptor + a
    // purple highlight decoration, exactly like flashcards. No
    // comment_range mark, so the question never leaks into .docx/.cmir.
    const descriptor = buildDescriptor(view.state.doc, sel.from, sel.to);
    const docId = ensureActiveDocId();
    const threadId = crypto.randomUUID();
    // Place the purple highlight directly from the known selection before
    // the store add — the reconcile then skips the doc-walk re-anchor.
    commentsColumn.placeLocalAnnotation(threadId, sel.from, sel.to, 'ai');
    learnStore.addAiThread({
      threadId,
      docId,
      comments: [],
      anchor: descriptor,
      createdAt: new Date().toISOString(),
    });
    // Register the doc (even unsaved) so it's known to the store, and
    // stamp the id into the file now so the note re-associates on reload.
    const f = activeFile();
    learnStore.registerDoc({
      docId,
      path: typeof f.handle === 'string' ? f.handle : null,
      name: f.filename ?? 'Untitled',
      format: f.format,
    });
    void stampActiveFileDocId(docId);
    if (commentsColumnEl?.hidden) {
      commentsColumn.setVisible(true);
      commentsToggleBtn?.setAttribute('aria-pressed', 'true');
    }
    commentsColumn.activateAiThread(threadId);
  },
  addNoteToSelection: () => {
    if (!view || !commentsColumn) return;
    const sel = view.state.selection;
    if (sel.empty) {
      showToast('Select text or an image to add a note.');
      return;
    }
    // Notes live in the local annotation layer (per-user, never
    // serialized into the doc unless exported) — anchored by descriptor +
    // a green highlight decoration, exactly like AI threads. Private by
    // construction: no comment_range mark in the doc.
    const descriptor = buildDescriptor(view.state.doc, sel.from, sel.to);
    const docId = ensureActiveDocId();
    const noteId = crypto.randomUUID();
    // Set the green highlight directly from the known selection BEFORE the
    // store add, so the reconcile it triggers finds the range already
    // present and never walks the doc to re-anchor it.
    commentsColumn.placeLocalAnnotation(noteId, sel.from, sel.to, 'note');
    learnStore.addNote({
      noteId,
      docId,
      comments: [],
      anchor: descriptor,
      createdAt: new Date().toISOString(),
    });
    // Register the doc (even unsaved) + stamp its id so the note
    // re-associates on reload — same as the AI-thread / flashcard flows.
    const f = activeFile();
    learnStore.registerDoc({
      docId,
      path: typeof f.handle === 'string' ? f.handle : null,
      name: f.filename ?? 'Untitled',
      format: f.format,
    });
    void stampActiveFileDocId(docId);
    if (commentsColumnEl?.hidden) {
      commentsColumn.setVisible(true);
      commentsToggleBtn?.setAttribute('aria-pressed', 'true');
    }
    commentsColumn.activateNote(noteId);
  },
  aiCreateCite: () => {
    if (!view) return;
    runAiCreateCite(view);
  },
  reformatAllCites: () => {
    if (!view) return;
    void runReformatAllCites(view);
  },
  translate: () => {
    if (!view) return;
    runTranslate(view);
  },
  repairText: () => {
    if (!view) return;
    runRepairText(view);
  },
  repairFormatting: () => {
    if (!view) return;
    runRepairFormatting(view);
  },
  openCrossEx: () => openCrossEx(),
  openCredibility: () => openCredibility(),
  sendToFlowColumn: () => {
    if (view) void runSendToFlow(view, { mode: 'column', headingsOnly: false });
  },
  sendToFlowCell: () => {
    if (view) void runSendToFlow(view, { mode: 'cell', headingsOnly: false });
  },
  sendHeadingsToFlowColumn: () => {
    if (view) void runSendToFlow(view, { mode: 'column', headingsOnly: true });
  },
  sendHeadingsToFlowCell: () => {
    if (view) void runSendToFlow(view, { mode: 'cell', headingsOnly: true });
  },
  pullFromFlow: () => {
    if (view) void runPullFromFlow(view);
  },
  createFlow: () => {
    void runCreateFlow();
  },
  startFlowHost: () => {
    void runStartFlowHost();
  },
  toggleVoice: () => {
    void getVoiceController().toggle();
  },
  calibrateVoice: () => {
    void openVoiceCalibration(getVoiceController());
  },
  openCardCutter: () => {
    if (view) void openCutLaunchSheet(view);
  },
  addCutterContext: () => {
    if (!view || !commentsColumn) return;
    const sel = view.state.selection;
    if (sel.empty) {
      showToast('Select the text the cutter should use as context.');
      return;
    }
    // Same local-annotation plumbing as a private note (anchored by
    // descriptor, green decoration, never serialized into the doc) —
    // just carrying the cutter-section kind so the port ships the
    // anchored text as context with every cut in this file.
    const descriptor = buildDescriptor(view.state.doc, sel.from, sel.to);
    const docId = ensureActiveDocId();
    const noteId = crypto.randomUUID();
    commentsColumn.placeLocalAnnotation(noteId, sel.from, sel.to, 'note');
    learnStore.addNote({
      noteId,
      docId,
      comments: [],
      anchor: descriptor,
      createdAt: new Date().toISOString(),
      kind: 'cutter-section',
    });
    const f = activeFile();
    learnStore.registerDoc({
      docId,
      path: typeof f.handle === 'string' ? f.handle : null,
      name: f.filename ?? 'Untitled',
      format: f.format,
    });
    void stampActiveFileDocId(docId);
    if (commentsColumnEl?.hidden) {
      commentsColumn.setVisible(true);
      commentsToggleBtn?.setAttribute('aria-pressed', 'true');
    }
    commentsColumn.activateNote(noteId);
  },
  openCutterGuidance: () => {
    if (!view || !commentsColumn) return;
    const docId = ensureActiveDocId();
    let note = learnStore.cutterGuidanceNote(docId);
    if (!note) {
      // The ONE anchorless guidance note per file: root = the user's
      // "how this file works", replies = the cutter's accumulated
      // card-neutral refinements. Anchorless by design — it's about
      // the whole file, not a stretch of text.
      const noteId = crypto.randomUUID();
      learnStore.addNote({
        noteId,
        docId,
        comments: [],
        anchor: null,
        createdAt: new Date().toISOString(),
        kind: 'cutter-guidance',
      });
      const f = activeFile();
      learnStore.registerDoc({
        docId,
        path: typeof f.handle === 'string' ? f.handle : null,
        name: f.filename ?? 'Untitled',
        format: f.format,
      });
      void stampActiveFileDocId(docId);
      note = learnStore.getNote(noteId)!;
    }
    if (commentsColumnEl?.hidden) {
      commentsColumn.setVisible(true);
      commentsToggleBtn?.setAttribute('aria-pressed', 'true');
    }
    commentsColumn.activateNote(note.noteId);
  },
  cardCutterActive: () => cardCutterActive(),
  createFlashcard: () => {
    if (!view) return;
    const sel = view.state.selection;
    if (sel.empty) {
      showToast('Select text to anchor a flashcard.');
      return;
    }
    const descriptor = buildDescriptor(view.state.doc, sel.from, sel.to);
    void (async () => {
      const def = await openCardEditor({ selectedText: descriptor.quote });
      if (!def) return;
      const docId = ensureActiveDocId();
      const cardId = crypto.randomUUID();
      const today = localToday();
      learnStore.upsertCard({ id: cardId, type: def.type, front: def.front, back: def.back }, today);
      learnStore.setAnchor(cardId, docId, descriptor);
      // Register the doc (even unsaved/Untitled) so the card's file shows
      // up immediately in the Home breakdown + manage GUI.
      const f = activeFile();
      learnStore.registerDoc({
        docId,
        path: typeof f.handle === 'string' ? f.handle : null,
        name: f.filename ?? 'Untitled',
        format: f.format,
      });
      // Persist the doc id into the file now so the card re-associates on
      // reload without waiting for a manual save (no-op if the file
      // already has an id, or has no on-disk handle yet).
      void stampActiveFileDocId(docId);
      showToast('Flashcard created.');
    })();
  },
  manageFlashcards: () => {
    openLearnManage();
  },
  newDocument: () => {
    void onNewDocClicked();
  },
  openFile: () => {
    void runOpenFlow();
  },
  save: () => {
    void runSaveFlow();
  },
  saveAs: () => {
    void runSaveAsFlow();
  },
  saveSendDoc: () => {
    void runSaveSendDocFlow();
  },
  saveReadDoc: () => {
    void runSaveReadDocFlow();
  },
  saveMarkedCards: () => {
    void runSaveMarkedCardsFlow();
  },
  saveStarredDoc: () => {
    void runSaveStarredDocFlow();
  },
  toggleAutosave: () => toggleAutosaveForActive(),
  newWindow: () => {
    if (multiDocActive && multiDocNewView) {
      void multiDocNewView();
      return;
    }
    void runNewWindowSingleDoc();
  },
  newSpeechDocument: () => {
    if (multiDocNewSpeechDocument) {
      multiDocNewSpeechDocument();
      return;
    }
    void runNewSpeechDocumentSingleDoc();
  },
  markActiveAsSpeech: () => {
    if (multiDocMarkActiveAsSpeech) {
      multiDocMarkActiveAsSpeech();
      return;
    }
    toggleMarkSingleDocAsSpeech();
  },
  sendToSpeechAtCursor: () => {
    if (multiDocSendToSpeechAtCursor) {
      multiDocSendToSpeechAtCursor();
      return;
    }
    if (view) runSingleDocSendToSpeech(view, false);
  },
  sendToSpeechAtEnd: () => {
    if (multiDocSendToSpeechAtEnd) {
      multiDocSendToSpeechAtEnd();
      return;
    }
    if (view) runSingleDocSendToSpeech(view, true);
  },
  sendToDropzone: () => {
    if (multiDocSendToDropzone) {
      multiDocSendToDropzone();
      return;
    }
    if (view) void sendViewToDropzone(view);
  },
  sendToStarred: () => {
    if (multiDocSendToStarred) {
      multiDocSendToStarred();
      return;
    }
    if (view) void sendViewToStarred(view);
  },
  sendToRecipient: () => {
    if (multiDocSendToRecipient) {
      multiDocSendToRecipient();
      return;
    }
    if (view) void sendViewToRecipient(view);
  },
  insertReceivedAtCursor: () => {
    // The home screen covers the destination doc — same interdiction as
    // the receive pill's rows (the keyboard path must not silently write
    // into a document the user can't see).
    if (homeScreen.isVisible()) {
      showToast(RECEIVE_NEEDS_DOC_MESSAGE);
      return;
    }
    if (view) insertMostRecentReceived(view, false);
  },
  insertReceivedAtEnd: () => {
    if (homeScreen.isVisible()) {
      showToast(RECEIVE_NEEDS_DOC_MESSAGE);
      return;
    }
    if (view) insertMostRecentReceived(view, true);
  },
  // Look without inserting: no destination document is involved, so
  // this one works with the home screen up too.
  previewReceived: () => {
    previewMostRecentReceived(() => (homeScreen.isVisible() ? null : view));
  },
  // The Inbox window, on its Inbox or its Archive tab. No document is
  // involved, so these work with the home screen up too.
  openInbox: () => openReceivedInbox('inbox'),
  openArchive: () => openReceivedInbox('archive'),
  // Source-only operations on the focused view — no cross-doc
  // destination, so unlike send-to-* they need no multi-doc routing
  // (`view` is the focused pane's view in both modes).
  selectCurrentHeading: () => {
    if (view) selectCurrentHeadingIn(view);
  },
  deleteCurrentHeading: () => {
    if (view) deleteCurrentHeadingIn(view);
  },
  copyCurrentHeading: () => {
    if (view) void copyCurrentHeadingIn(view);
  },
  copyCardsWithMatchingCite: () => {
    if (view) void copyCardsWithMatchingCiteIn(view);
  },
  // Settings-only: the pickers persist their active color in settings and
  // the color panel redraws its indicator bars on any settings change.
  resetDefaultColors: () => {
    settings.set('lastHighlightColor', settings.get('defaultHighlightColor'));
    settings.set('lastShadingColor', settings.get('defaultShadingColor'));
    showToast('Highlight and background colors reset to their defaults.');
  },
  addQuickCard: () => {
    if (view) void runAddQuickCard(view);
  },
  addQuickCardFromFile: () => runAddQuickCardFromFile(),
  manageQuickCards: () => {
    void quickCardsManageUI.open();
  },
  openQuickCardSearch: () => openSearchPalette(),
  insertLiveZone: () => {
    // Same picker, in transclude mode: pick a file, drill to a header, insert a
    // live zone. Needs the current doc's path to build a portable source ref.
    const docPath = view ? getViewDocPath(view) : null;
    quickCardSearchUI.open({
      view,
      runCommand: runRibbonCommandById,
      openFilePath: openFileByPath,
      transcludeMode: true,
      docPath,
    });
  },
  insertSelfLiveZone: () => {
    // Live View: pick a section of THIS doc to mirror read-only.
    if (view) openInsertSelfRef(view);
  },
  insertInDocCopy: () => {
    // Linked Copy from this doc: pick a section to copy in editably.
    if (view) openInsertInDocCopy(view);
  },
  insertImage: () => {
    if (!view) return;
    openImagePicker(view);
  },
  zoomIn: () => zoomActiveBy(10),
  zoomOut: () => zoomActiveBy(-10),
  zoomReset: () => zoomActiveReset(),
  chromeScaleUp: () => setChromeScale(settings.get('chromeScalePct') + 10),
  chromeScaleDown: () => setChromeScale(settings.get('chromeScalePct') - 10),
  chromeScaleReset: () => setChromeScale(100),
  togglePaintbrushHighlight: () => {
    if (!view) return;
    colorPanel?.togglePaintbrush('highlight');
  },
  togglePaintbrushShading: () => {
    if (!view) return;
    colorPanel?.togglePaintbrush('shading');
  },
  openFind: () => {
    if (!view) return;
    ensureFindReplaceBar().open({ mode: 'find', sortMode: 'categorized' });
  },
  openRepairParagraph: () => {
    if (!view) return;
    ensureRepairParagraphBar().open();
  },
  openFindReplace: () => {
    if (!view) return;
    ensureFindReplaceBar().open({ mode: 'replace', sortMode: 'categorized' });
  },
  openFindByProximity: () => {
    if (!view) return;
    ensureFindReplaceBar().open({ mode: 'find', sortMode: 'uncategorized' });
  },
  toggleNavPane: () => {
    if (multiDocActive && multiDocToggleAllNav) multiDocToggleAllNav();
    else settings.set('navPaneVisible', !settings.get('navPaneVisible'));
  },
  setNavDepth: (level) => activeNavPanelResolver()?.setMaxLevel(level),
  alphabetizeSelectedHeadings: () => activeNavPanelResolver()?.alphabetizeSelection() ?? false,
  // ─── No-default-binding hooks ────────────────────────────────
  // Each routes through the same button's existing click handler
  // (via `.click()`) — the keybinding then follows the exact same
  // UX as a ribbon click, including dropdown positioning and any
  // selection-aware branching. Wired this way so we don't have to
  // duplicate the host-side menu construction in two places.
  lastFontColor: () => settings.get('lastFontColor'),
  openSettings: () => settingsBtn.click(),
  minimizeWindow: () => {
    void getElectronHost()?.minimizeWindow();
  },
  switchWindow: () => {
    // Three-pane workspace: one window, so the "windows" are the focused
    // slot's docs — drive its Ctrl-Tab switcher (held Ctrl commits).
    if (multiDocActive) {
      void import('./multi-pane-shell.js').then((m) => m.stepFocusedSlotDocSwitcher(1));
      return;
    }
    // Already open on the window list (focus outside the bar): step on.
    if (quickCardSearchUI.isInWindowMode()) {
      quickCardSearchUI.moveSelection(1);
      return;
    }
    if (!getElectronHost()) {
      showToast('Switching windows requires the desktop edition.');
      return;
    }
    // Open on another source → reopen on the window list (a plain open
    // while open would just toggle the bar closed).
    if (quickCardSearchUI.isOpen()) quickCardSearchUI.close();
    openSearchPalette('w ');
  },
  openJournalsFolder: () => {
    void getElectronHost()?.openJournalsFolder();
  },
  toggleMorphMode: () => {
    toggleMorphMode();
  },
  recoverPreviousVersion: () => {
    // Mode-aware opener: three-pane mounts the recovered copy into a
    // slot of THIS window (the same funnel as File -> Open, so the slot
    // picker and duplicate guards apply); single-pane spawns a window.
    const openRecovered = async (name: string, bytes: Uint8Array): Promise<void> => {
      if (multiDocActive && multiDocOnFileOpen) {
        await multiDocOnFileOpen({ name, bytes, handle: undefined });
        return;
      }
      await getElectronHost()?.spawnWindow({
        filename: name,
        bytes,
        handle: null,
        format: 'cmir',
        uid: null,
      });
    };
    void loadCollabUi().then((m) =>
      m.recoverPreviousVersionFlow(openRecovered, {
        docId: activeSavedDocId() ?? null,
        docTitle: activeFile().filename ?? 'Untitled',
        // Focused doc in both modes (setActiveView tracks the pane) —
        // powers the version rows' "N cards not in current doc" badge.
        currentDoc: getActiveView()?.state.doc ?? null,
      }),
    );
  },
  cycleTheme: () => {
    // light → dark → system → light. The settings subscription
    // re-runs applyTheme, so this is all the command needs to do.
    const order = ['light', 'dark', 'system'] as const;
    const cur = settings.get('theme');
    const next = order[(order.indexOf(cur) + 1) % order.length]!;
    settings.set('theme', next);
    showToast(`Theme: ${next}`);
  },
  cycleTimerPreset: () => {
    // Cycle the timer profile College → High School → Pomodoro (wrapping),
    // applying its saved durations. Surface the timer so the change is visible
    // and confirm via toast.
    setTimerVisible(true);
    const next = cycleTimerProfile();
    showToast(`Timer preset: ${TIMER_PROFILE_LABELS[next]}`);
  },
  toggleParagraphIntegrity: () => {
    settings.set('paragraphIntegrity', !settings.get('paragraphIntegrity'));
  },
  selectSpeechDoc: () => {
    void openSelectSpeechDocModal();
  },
  goHome: () => {
    // Open home over the current doc (return-to-doc enabled) — except a
    // multi-pane workspace with nothing open: "Return to doc" there
    // would just dismiss home back to the blank window.
    const canReturnToDoc =
      !multiDocActive ||
      (multiDocGetAllFilenames?.().some((f) => f !== null) ?? false);
    homeScreen.show({ canReturnToDoc });
  },
  openHighlightPicker: () => colorPanel?.openPicker('highlight'),
  openShadingPicker: () => colorPanel?.openPicker('shading'),
  openFontColorPicker: () => colorPanel?.openPicker('fontcolor'),
  openFontSizePicker: () => fontSizePickerBtn?.click(),
  openDocToolsMenu: () => docMenuBtn?.click(),
  openCardToolsMenu: () => cardMenuBtn?.click(),
  openTableMenu: () => tableMenuBtn?.click(),
};

// Toolbar convention (same as homeBtn below): don't let the click
// steal focus onto the button — the flows these trigger end by
// focusing the mounted doc, and a focused button would otherwise hold
// the keyboard if any async step in between dropped the ball
// (2026-07-27 focus audit).
openBtn.addEventListener('mousedown', (e) => e.preventDefault());
openBtn.addEventListener('click', () => {
  void runOpenFlow();
});
if (newBtn) {
  newBtn.addEventListener('mousedown', (e) => e.preventDefault());
  newBtn.addEventListener('click', () => {
    void onNewDocClicked();
  });
}
if (homeBtn) {
  homeBtn.addEventListener('mousedown', (e) => e.preventDefault());
  // goHome is view-less (pure UI) — call the ctx side effect
  // directly rather than via runRibbon, which gates on a live
  // `view` (null in multi-pane with no panes open). The keybinding
  // path reaches the same ctx.goHome via runViewlessRibbon.
  homeBtn.addEventListener('click', () => ribbonContext.goHome());
}


/**
 * Handle the ribbon "New document" button.
 *
 *   - Multi-doc: always spawns a new three-pane window (matching this
 *     window's mode) — a new, independent workspace, not a doc added to
 *     this one. To add a blank doc to a slot in THIS workspace, use a
 *     pane's own "+ New" button.
 *   - Single-doc + host that can spawn windows (Electron, installed PWA):
 *     spawns a new single-doc window. The current window stays put.
 *   - Single-doc, plain browser tab: replacing the current view is
 *     destructive, so ask first. Three-button confirm: Save → run Save
 *     As, on success swap to a fresh doc; Don't save → swap immediately;
 *     Cancel → bail. Esc / overlay click also cancel.
 */
async function onNewDocClicked(): Promise<void> {
  // Desktop: which WINDOW takes the new doc is main's call, through the
  // same chooser an OS-opened file goes through (`host:new-doc-target`).
  // With 2+ three-pane workspaces open, "new doc" almost always means
  // "new doc in one of these" and only the user knows which; before
  // this, New silently spawned a blank window every time.
  //   'sent'        — a window took it and is running its own slot picker.
  //   'cancel'      — user dismissed the chooser; create nothing.
  //   'new-window'  — nothing open can take it / user asked for a fresh
  //                   one. Skip the LOCAL slot picker (they already
  //                   answered that question) and spawn.
  //   'unavailable' — older preload, no chooser; use local routing.
  const electron = getElectronHost();
  if (electron) {
    const routed = await electron.pickNewDocTarget();
    if (routed === 'sent' || routed === 'cancel') return;
    if (routed === 'new-window') {
      await spawnBlankWindow();
      return;
    }
  }
  await createNewDocLocally();
}

/** Spawn a fresh window for a blank doc, surfacing a failure rather
 *  than dropping it silently. Shared by every "New → a new window"
 *  path below. */
async function spawnBlankWindow(): Promise<void> {
  try {
    await getHost().spawnWindow(blankSpawnPayload());
  } catch (err) {
    console.error('Spawn window failed:', err);
    void alertDialog(`Failed to open new window: ${err instanceof Error ? err.message : err}`);
  }
}

/** Create a new doc in THIS window, with no cross-window chooser —
 *  the routing the app used before the chooser existed, and what a
 *  window runs when the chooser hands it the request. */
async function createNewDocLocally(initialDoc?: PMNode): Promise<boolean> {
  const host = getHost();
  // Multi-pane: ask which slot (or a new window), the same picker Open
  // already shows — see `multiDocNewDocWithPicker`'s doc comment for why
  // this replaced always-spawn-a-window.
  if (multiDocActive) {
    if (multiDocNewDocWithPicker) {
      await multiDocNewDocWithPicker();
      return true;
    }
    await spawnBlankWindow();
    return true;
  }
  // Multi-window mode (single-doc + Electron): New always spawns a
  // new window. The current window stays put — including when it's
  // still showing the pristine starter, because the user clicking
  // New is an unambiguous request for a fresh doc to work in, not
  // a request to overwrite. No prompt: nothing in the current
  // window is at risk of being lost.
  if (host.canSpawnWindow) {
    await spawnBlankWindow();
    return true;
  }
  // Web edition: no other window to open into, so New replaces
  // what's here. Only prompt to save if there are actual edits to
  // lose — the pristine starter is disposable.
  if (!isPristineStarter) {
    const choice = await confirmNewDocOverwrite();
    if (choice === 'cancel') return false;
    if (choice === 'save') {
      const saved = await runSaveAsFlow();
      if (!saved) return false;
    }
  }
  // Drop the old session's journal before swapping in a new doc —
  // the user's choice (or the pristine-starter shortcut) above is
  // the authoritative signal that they're done with the previous
  // content. New doc gets a fresh uid so future journals key
  // against the new session.
  void clearCurrentJournal();
  mountView(initialDoc ?? makeNewDocBody());
  singleDocHost.filename = null;
  setCurrentDocHandle(null);
  singleDocHost.format = null;
  singleDocHost.uid = newSessionDocUid();
  singleDocHost.docId = null; // new doc → minted on first save
  markCurrentDocClean();
  syncSingleDocSpeechRegistration();
  // The fresh doc is conceptually still pristine, but the user
  // just demonstrated they're done with whatever was here before.
  // Treat as non-pristine so subsequent Opens spawn.
  markNonPristineStarter();
  updateWindowTitle();
  // The user asked for a doc to type into — put the caret there so
  // typing works with no extra click.
  view?.focus();
  return true;
}

/** Join-session doc swap: the web edition's New-in-place path, minus
 *  the spawn branch — the session binds to the CURRENT window's view.
 *  Same overwrite protection as New: real edits prompt save/discard/
 *  cancel; returns false when the user cancels (caller unwinds the
 *  join without touching the room). */
async function replaceWithSessionDoc(): Promise<boolean> {
  if (multiDocActive) return false; // sessions are single-doc-window only
  if (!isPristineStarter) {
    const choice = await confirmNewDocOverwrite();
    if (choice === 'cancel') return false;
    if (choice === 'save') {
      const saved = await runSaveAsFlow();
      if (!saved) return false;
    }
  }
  void clearCurrentJournal();
  mountView(makeNewDocBody());
  singleDocHost.filename = null;
  setCurrentDocHandle(null);
  singleDocHost.format = null;
  singleDocHost.uid = newSessionDocUid();
  singleDocHost.docId = null; // unsaved session copy → docId minted on first save
  markCurrentDocClean();
  syncSingleDocSpeechRegistration();
  markNonPristineStarter();
  updateWindowTitle();
  // Joining from the home screen (the receive pill's Join is reachable
  // there): the session doc just replaced the content — home must yield
  // to it, like every other doc-mounting path.
  homeScreen.hide();
  // Focus after hide (2026-07-27 focus audit: mountView drops focus to
  // body; the Loro binding then replaces the content, which focus
  // survives). Keyboard works in the joined session with no click.
  view?.focus();
  return true;
}

/** Three-button overlay used by the single-doc "New document" flow.
 *  Returns the user's choice; resolves with `'cancel'` on Esc or
 *  the explicit Cancel button. */
function confirmNewDocOverwrite(): Promise<'save' | 'discard' | 'cancel'> {
  return new Promise((resolve) => {
    const overlayToken = pushOverlay();
    const overlay = document.createElement('div');
    overlay.className = 'pmd-route-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'pmd-route-dialog';

    const header = document.createElement('div');
    header.className = 'pmd-route-header';
    header.textContent = 'Save your current document before creating a new one?';
    dialog.appendChild(header);

    const buttons = document.createElement('div');
    buttons.className = 'pmd-route-buttons';

    let removeKeys = (): void => {};
    const cleanup = (): void => {
      popOverlay(overlayToken);
      overlay.remove();
      removeKeys();
    };

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'pmd-route-btn';
    saveBtn.innerHTML = '<strong>Save</strong><br><span>Save the current doc, then start fresh.</span>';
    saveBtn.addEventListener('click', () => { cleanup(); resolve('save'); });
    addRouteKeyHint(saveBtn, '1');
    buttons.appendChild(saveBtn);

    const discardBtn = document.createElement('button');
    discardBtn.type = 'button';
    discardBtn.className = 'pmd-route-btn';
    discardBtn.innerHTML = "<strong>Don't save</strong><br><span>Discard changes and start fresh.</span>";
    discardBtn.addEventListener('click', () => { cleanup(); resolve('discard'); });
    addRouteKeyHint(discardBtn, '2');
    buttons.appendChild(discardBtn);

    dialog.appendChild(buttons);

    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'pmd-route-cancel';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => { cleanup(); resolve('cancel'); });
    dialog.appendChild(cancel);

    overlay.appendChild(dialog);
    // Click outside the dialog box → cancel.
    overlay.addEventListener('click', (e) => {
      if (isBackdropClick(e, overlay)) { cleanup(); resolve('cancel'); }
    });
    // Capture-phase + swallow (see installModalKeys): this dialog is
    // bound to Mod-N, so it always opens over a FOCUSED editor — a
    // bubble-phase listener let Enter reach ProseMirror's keydown and
    // insert a newline before the dialog ever saw the key.
    removeKeys = installModalKeys(dialog, overlayToken, (e) => {
      if (e.key === 'Escape') {
        cleanup();
        resolve('cancel');
        return true;
      }
      // 1 = Save, 2 = Don't save (the badges on the buttons) — same keys as the
      // "Save before closing?" dialog. Skipped when a modifier is held so
      // chords like Ctrl+1 stay available.
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
      if (e.key === '1') {
        cleanup();
        resolve('save');
        return true;
      }
      if (e.key === '2') {
        cleanup();
        resolve('discard');
        return true;
      }
      return false;
    });
    document.body.appendChild(overlay);
    armDialogFocus(dialog, 'alertdialog', 'Save your current document before creating a new one?');
  });
}
/** The Settings subtree (settings-ui + keybindings editor + benchmark
 *  harness) is the largest UI module in the app and most sessions never
 *  open it — load it on first use, mirroring recovery-ui / mobile-shell.
 *  Cached so repeat opens don't re-resolve. */
let settingsUiModule: Promise<typeof import('./settings-ui.js')> | null = null;
function loadSettingsUi(): Promise<typeof import('./settings-ui.js')> {
  return (settingsUiModule ??= import('./settings-ui.js'));
}
settingsBtn.addEventListener('click', () => {
  void loadSettingsUi().then((m) => m.openSettings());
});
/**
 * Tiny adapter to invoke a `RibbonCommandId` against the active view
 * with the live context. Used by every menu item and ribbon button so
 * a single user-defined keybinding fires the exact same code path
 * as clicking the UI — and so binding/unbinding a command never leaves
 * the UI orphaned.
 */
export function runRibbon(id: AnyCommandId): void {
  if (!view) return;
  recordCommandRun(id, getRibbonCommand(id, ribbonContext))(view.state, view.dispatch.bind(view), view);
}

/** Run a ribbon command against a different editor, then focus it: the macro
 *  editor's toolbar uses this so a style or emphasis button does exactly what
 *  its shortcut does in a document. */
export function runRibbonOnView(target: EditorView, id: AnyCommandId): void {
  getRibbonCommand(id, ribbonContext)(target.state, target.dispatch.bind(target), target);
  target.focus();
}

/** Wrap a ribbon command so Word-style Repeat (repeat-last-action.ts)
 *  remembers it by id when it changed the document. Async commands that
 *  change the doc later (dialogs) are not recorded — the check runs when
 *  the command returns. */
function recordCommandRun(id: string, cmd: Command): Command {
  return (state, dispatch, v) => {
    if (!dispatch || !v) return cmd(state, dispatch, v);
    const before = v.state.doc;
    noteCommandRun(id, 'begin');
    let ran: boolean;
    try {
      ran = cmd(state, dispatch, v);
    } finally {
      noteCommandRun(id, 'end', v, v.state.doc !== before);
    }
    return ran;
  };
}

/**
 * Open the OS file picker (single image) and insert the chosen
 * file at `targetView`'s current cursor. Same code path the paste-
 * plugin uses for clipboard image paste, sourced from an
 * `<input type="file">` instead of `event.clipboardData`. The
 * input element is detached after use; reusing a static one would
 * complicate the "pick the same file twice" case.
 */
function openImagePicker(targetView: EditorView): void {
  const picker = document.createElement('input');
  picker.type = 'file';
  picker.accept = 'image/*';
  picker.style.display = 'none';
  picker.addEventListener('change', () => {
    const file = picker.files?.[0];
    picker.remove();
    if (!file) return;
    void (async () => {
      const node = await buildImageNodeFromBlob(file);
      if (!node) {
        void alertDialog(`Couldn't read "${file.name}" as an image.`);
        return;
      }
      const inserted = insertImageNode(targetView, node);
      if (!inserted) {
        void alertDialog(
          'The cursor isn\'t in a position that accepts inline content. Click into a card body, paragraph, or heading first.',
        );
      }
    })();
  });
  document.body.appendChild(picker);
  picker.click();
}

if (referenceBtn) {
  // Call `openReference` directly (like `settingsBtn` → `openSettings`)
  // rather than dispatching through `runRibbon`, which early-bails
  // when `view` is null. The shortcuts dialog has no view
  // dependency, so it should still open in multi-doc mode when no
  // pane currently has a doc.
  referenceBtn.addEventListener('click', () => openReference());
}

if (insertImageBtn) {
  insertImageBtn.addEventListener('mousedown', (e) => e.preventDefault());
  insertImageBtn.addEventListener('click', () => runRibbon('insertImage'));
}

const docMenuBtn = document.getElementById('doc-menu-btn') as HTMLButtonElement | null;
if (docMenuBtn) {
  docMenuBtn.addEventListener('mousedown', (e) => e.preventDefault());
  docMenuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    // The rows come from `buildDocMenuSections`, shared with the outline's
    // right-click "Doc" submenu. Each one that touches body text is
    // selection-sensitive (selection if non-empty, doc-wide otherwise).
    openDocMenu(docMenuBtn, view, buildDocMenuSections({ run: (id) => runRibbon(id) }));
  });
}

// Table dropdown — same openDocMenu shape as Doc / Card, lives in
// the format-menu panel. Sections alphabetical by title.
const tableMenuBtn = document.getElementById('table-menu-btn') as HTMLButtonElement | null;
if (tableMenuBtn) {
  tableMenuBtn.addEventListener('mousedown', (e) => e.preventDefault());
  tableMenuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openDocMenu(tableMenuBtn, view, [
      {
        title: 'Table',
        items: [
          { label: 'Insert Table (3×3)', commandId: 'insertTable', run: () => runRibbon('insertTable') },
          { label: 'Insert Row Above', commandId: 'addRowBefore', run: () => runRibbon('addRowBefore') },
          { label: 'Insert Row Below', commandId: 'addRowAfter', run: () => runRibbon('addRowAfter') },
          { label: 'Insert Column Left', commandId: 'addColumnBefore', run: () => runRibbon('addColumnBefore') },
          { label: 'Insert Column Right', commandId: 'addColumnAfter', run: () => runRibbon('addColumnAfter') },
          { label: 'Delete Row', commandId: 'deleteTableRow', run: () => runRibbon('deleteTableRow') },
          { label: 'Delete Column', commandId: 'deleteTableColumn', run: () => runRibbon('deleteTableColumn') },
          { label: 'Merge Cells', commandId: 'mergeTableCells', run: () => runRibbon('mergeTableCells') },
          { label: 'Split Cell', commandId: 'splitTableCell', run: () => runRibbon('splitTableCell') },
          { label: 'Delete Table', commandId: 'deleteTable', run: () => runRibbon('deleteTable') },
        ],
      },
    ]);
  });
}

// Inline formatting toggles — same runRibbon dispatch as Mod-B/Mod-I,
// so a binding override or future shadow-selection change applies
// uniformly. Press state isn't reflected on these buttons — they're
// not in the formatting-panel active-state loop
// (`refreshFormattingPanelButtonStates`).
for (const [btnId, cmd] of [
  ['bold-btn', 'toggleBold'],
  ['italic-btn', 'toggleItalic'],
  ['plain-underline-btn', 'applyUnderline'],
] as const) {
  const btn = document.getElementById(btnId);
  if (!btn) continue;
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  btn.addEventListener('click', () => runRibbon(cmd));
}
const superscriptBtn = document.getElementById('superscript-btn') as HTMLButtonElement | null;
if (superscriptBtn) {
  superscriptBtn.addEventListener('mousedown', (e) => e.preventDefault());
  superscriptBtn.addEventListener('click', () => runRibbon('toggleSuperscript'));
}
const subscriptBtn = document.getElementById('subscript-btn') as HTMLButtonElement | null;
if (subscriptBtn) {
  subscriptBtn.addEventListener('mousedown', (e) => e.preventDefault());
  subscriptBtn.addEventListener('click', () => runRibbon('toggleSubscript'));
}
const strikethroughBtn = document.getElementById('strikethrough-btn') as HTMLButtonElement | null;
if (strikethroughBtn) {
  strikethroughBtn.addEventListener('mousedown', (e) => e.preventDefault());
  strikethroughBtn.addEventListener('click', () => runRibbon('toggleStrikethrough'));
}

const cardMenuBtn = document.getElementById('card-menu-btn') as HTMLButtonElement | null;
if (cardMenuBtn) {
  cardMenuBtn.addEventListener('mousedown', (e) => e.preventDefault());
  cardMenuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    // The rows come from `buildCardMenuSections`, shared with the outline's
    // right-click "Card" submenu. All route through `getRibbonCommand`, so a
    // user-bound key fires the same code path as clicking the menu.
    openDocMenu(
      cardMenuBtn,
      view,
      buildCardMenuSections({
        state: () => view?.state ?? null,
        ranges: (st) => cardRangesForSelection(st),
        run: (id) => runRibbon(id),
        ai: (kind, ranges) => openAiForRanges(kind, ranges),
        aiEnabled: () => settings.get('aiFeaturesEnabled'),
        exportRanges: (ranges) => {
          if (view) void exportRangesAsDocument(view.state.doc, ranges);
        },
      }),
    );
  });
}
readModeBtn.addEventListener('click', () => runRibbon('toggleReadMode'));
autoScrollBtn?.addEventListener('click', () => runRibbon('toggleAutoScroll'));
wordCountBtn.addEventListener('click', () => runRibbon('wordCountSelection'));
// The readout itself (distinct from the Σ button above) toggles every
// shown reader between their flow and lay-speaking rate. Always wired
// (not gated on hasLaySpeeds()): the bar's own edit-time refresh keeps
// the `pmd-wc-lay-capable` class current, so CSS alone controls whether
// the click affordance is visible.
wordCountText.addEventListener('click', () => {
  if (canSwitchSpeedMode(laySpeakingOn)) toggleLaySpeaking();
});

/** Push the current `navPaneVisible` setting into a body class so
 *  the CSS rules at the top of style.css can hide/show the nav
 *  pane (single-doc panel + multi-doc rail) + the left-edge pull-
 *  tab. Called on boot and on every setting change. */
function applyNavPaneVisible(visible: boolean): void {
  document.body.classList.toggle('pmd-nav-hidden', !visible);
  docHeader?.setNavShown(visible);
}
// The reading-view button took the nav toggle's permanent ribbon slot
// (2026-08-31); Show/Hide Navigation Pane stays available as a
// command (command bar, custom ribbon buttons, bindable hotkey).
if (readerViewBtn) {
  readerViewBtn.addEventListener('mousedown', (e) => e.preventDefault());
  readerViewBtn.addEventListener('click', () => runRibbon('toggleReaderView'));
}
if (navPanePullTab) {
  // Pull-tab is only ever shown when the nav pane is hidden;
  // clicking it always re-shows.
  navPanePullTab.addEventListener('click', () => {
    if (multiDocActive && multiDocShowAllNav) multiDocShowAllNav();
    else settings.set('navPaneVisible', true);
  });
}
applyNavPaneVisible(settings.get('navPaneVisible'));

/** Apply the `formatNavPaneByType` setting. When off, adds the
 *  `pmd-nav-flat` class to `<html>`; CSS rules in `style.css`
 *  flatten the per-level font weights / sizes and the analytic-blue
 *  label color so only indentation conveys hierarchy. */
function applyFormatNavPaneByType(on: boolean): void {
  document.documentElement.classList.toggle('pmd-nav-flat', !on);
}
applyFormatNavPaneByType(settings.get('formatNavPaneByType'));

/** Apply the `navFontScalePct` setting: the nav-entry font sizes in
 *  `style.css` multiply by `--pmd-nav-font-scale`. */
function applyNavFontScale(pct: number): void {
  document.documentElement.style.setProperty('--pmd-nav-font-scale', String(pct / 100));
}
applyNavFontScale(settings.get('navFontScalePct'));

// Speech-doc buttons — shown in multi-doc / multi-window modes
// (CSS-gated; hidden otherwise). All four route through the ctx
// commands. The new-speech button uses ribbonContext directly
// because it works without a view; the other three guard on `view`
// to match the keymap dispatch path.
if (speechNewBtn) {
  speechNewBtn.addEventListener('mousedown', (e) => e.preventDefault());
  speechNewBtn.addEventListener('click', () => ribbonContext.newSpeechDocument());
}
if (speechMarkBtn) {
  speechMarkBtn.addEventListener('mousedown', (e) => e.preventDefault());
  speechMarkBtn.addEventListener('click', () => runRibbon('markActiveAsSpeech'));
}
if (speechSendCursorBtn) {
  speechSendCursorBtn.addEventListener('mousedown', (e) => e.preventDefault());
  speechSendCursorBtn.addEventListener('click', () => runRibbon('sendToSpeechAtCursor'));
}
if (speechSendEndBtn) {
  speechSendEndBtn.addEventListener('mousedown', (e) => e.preventDefault());
  speechSendEndBtn.addEventListener('click', () => runRibbon('sendToSpeechAtEnd'));
}

// Quick Cards ribbon cluster: Add, Search, Tag Picker, Manage.
// `mousedown` preventDefault on all four keeps the editor selection
// intact (Add needs it; harmless for the rest).
const qcSearchBtn = document.getElementById('qc-search-btn') as HTMLButtonElement | null;
const qcTagPickerBtn = document.getElementById('qc-tagpicker-btn') as HTMLButtonElement | null;
const qcManageBtn = document.getElementById('qc-manage-btn') as HTMLButtonElement | null;
const qcAddBtn = document.getElementById('qc-add-btn') as HTMLButtonElement | null;
for (const btn of [qcSearchBtn, qcTagPickerBtn, qcManageBtn, qcAddBtn]) {
  btn?.addEventListener('mousedown', (e) => e.preventDefault());
}
qcAddBtn?.addEventListener('click', () => runRibbon('addQuickCard'));
// Search is view-less — call ctx directly so it opens even with no doc.
qcSearchBtn?.addEventListener('click', () => ribbonContext.openQuickCardSearch());
// Status-bar twin of the search button — same view-less entry point.
const statusSearchBtn = document.getElementById('status-search-btn') as HTMLButtonElement | null;
statusSearchBtn?.addEventListener('mousedown', (e) => e.preventDefault());
statusSearchBtn?.addEventListener('click', () => ribbonContext.openQuickCardSearch());
qcTagPickerBtn?.addEventListener('click', () => {
  if (qcTagPickerBtn) openQuickCardTagPicker(qcTagPickerBtn);
});
qcManageBtn?.addEventListener('click', () => void quickCardsManageUI.open());

// Comments column. The CommentsColumn instance owns the side-panel
// DOM; we re-render it via `view.dispatchTransaction` overrides
// further down so doc edits, plugin meta, and selection changes all
// keep the panel in sync. setVisible flips the `hidden` attr +
// stores the setting + dispatches a `set-visible` meta to the plugin.
export const commentsColumn = commentsColumnEl
  ? new CommentsColumn(commentsColumnEl, () => view ?? null, () => activeAnnotationDocId())
  : null;
/** The DOM element for the comments column — exposed so the
 *  multi-pane shell can adopt it as a sibling of the multi-row.
 *  Returns null when the host build doesn't include the column
 *  (the element is conditionally present in `index.html`). */
export function getCommentsColumnEl(): HTMLElement | null {
  return commentsColumnEl;
}
/** Per-pane `dispatchTransaction` in the multi-pane shell calls
 *  this with each transaction to mirror the single-pane comment
 *  column updates: render-schedule on doc/plugin changes and
 *  active-thread tracking on selection changes. No-op when the
 *  column doesn't exist or when the transaction's view isn't the
 *  current active one — background-stack edits in non-focused
 *  panes shouldn't paint over the focused doc's column. */
export function notifyCommentsForActiveTransaction(
  v: EditorView,
  prevState: EditorState,
  next: EditorState,
  docChanged: boolean,
): void {
  if (!commentsColumn) return;
  if (view !== v) return;
  const prevCommentsState = commentsKey.getState(prevState);
  if (docChanged || commentsKey.getState(next) !== prevCommentsState) {
    commentsColumn.scheduleRender();
  }
  if (prevState.selection !== next.selection || docChanged) {
    const id = threadIdAtCursor(next);
    commentsColumn.setActiveThread(id);
  }
}
if (commentsToggleBtn && commentsColumn) {
  commentsToggleBtn.addEventListener('click', () => {
    const next = commentsColumnEl?.hidden ?? true;
    commentsColumn.setVisible(next);
    commentsToggleBtn.setAttribute('aria-pressed', next ? 'true' : 'false');
    commentsColumn.render();
  });
}
if (commentsAddBtn && commentsColumn) {
  commentsAddBtn.addEventListener('mousedown', (e) => e.preventDefault());
  commentsAddBtn.addEventListener('click', () => {
    if (!view) return;
    const newId = addCommentToSelection(view);
    if (!newId) return;
    // Auto-reveal the column so the user can see and fill in the
    // new thread right away.
    if (commentsColumnEl?.hidden) {
      commentsColumn.setVisible(true);
      commentsToggleBtn?.setAttribute('aria-pressed', 'true');
    }
    commentsColumn.render();
    commentsColumn.focusReplyForThread(newId);
  });
}
// Create-flashcard + Ask-AI buttons (bottom row of the comments
// panel). Both act on the selection, so preventDefault on mousedown
// keeps the editor focused + the selection live; the click runs the
// same bindable command the keyboard does. The Ask-AI button is shown
// only while AI features are enabled (see `applyAskAiButtonVisibility`).
if (createFlashcardBtn) {
  createFlashcardBtn.addEventListener('mousedown', (e) => e.preventDefault());
  createFlashcardBtn.addEventListener('click', () => runRibbonCommandById('createFlashcard'));
}
if (manageFlashcardsBtn) {
  manageFlashcardsBtn.addEventListener('mousedown', (e) => e.preventDefault());
  manageFlashcardsBtn.addEventListener('click', () => runRibbonCommandById('manageFlashcards'));
}
// Red due-today dot on the Manage Flashcards button: shown when any
// flashcard is due across the whole library AND the setting is on.
// Recompute on store changes (cards added / reviewed), on the setting
// toggle (handled by the settings subscriber below), and when the app
// regains focus (catches a midnight day-rollover while it sat idle).
function refreshFlashcardDueDot(): void {
  if (!manageFlashcardsBtn) return;
  const show =
    settings.get('flashcardDueDot') &&
    learnStore.dueCount({ kind: 'all' }, localToday()) > 0;
  manageFlashcardsBtn.classList.toggle('pmd-ribbon-due-dot', show);
}
learnStore.subscribe(refreshFlashcardDueDot);
// Web edition only: the desktop app's main process owns quit/close (its own
// save prompt and journal handling via pagehide). In a browser tab nothing
// stood between "close tab" and losing everything since the last 3 s quiet
// gap (audit 18): ask before unloading with unsaved edits, and when the page
// is hidden or unloading, fire any pending journal write immediately instead
// of waiting out the debounce.
if (!getElectronHost()) {
  const anyDirty = (): boolean =>
    multiDocActive ? (multiDocAnyDirty?.() ?? false) : singleDocHost.dirty;
  const flushJournals = (): void => {
    if (multiDocActive) {
      multiDocFlushJournals?.();
      return;
    }
    singleDocHost.journal.flush();
  };
  window.addEventListener('beforeunload', (e) => {
    if (!anyDirty()) return;
    e.preventDefault();
    // Legacy browsers read the return value; modern ones show their own text.
    e.returnValue = '';
  });
  window.addEventListener('pagehide', flushJournals);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushJournals();
  });
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refreshFlashcardDueDot();
});
refreshFlashcardDueDot();

/** Rebuild the user-configured custom ribbon buttons from settings. Each runs
 *  a chosen command with a chosen icon; entries whose command is no longer
 *  available are skipped, and the whole panel is hidden when nothing valid is
 *  configured. Called at boot, whenever `ribbonCustomButtons` changes, and on
 *  plugin registration changes (a button bound to a plugin command appears
 *  once its plugin loads — async after boot — and vanishes on uninstall). */
function renderCustomRibbonButtons(): void {
  const panel = document.getElementById('custom-ribbon-panel');
  if (!panel) return;
  // Release tooltips for the buttons we're about to discard, then rebuild.
  for (const old of panel.querySelectorAll('button')) unregisterRibbonTooltip(old);
  panel.replaceChildren();
  const available = new Set(availableRibbonCommandIds());
  let shown = 0;
  for (const cfg of settings.get('ribbonCustomButtons')) {
    const cmd = cfg.command;
    // A custom button binds a ribbon command (static or plugin) OR a setting
    // command (toggle:/cycle:). Resolve a label from whichever it is; skip
    // when it's neither available nor a known setting command (obsolete /
    // gated-off / its plugin not loaded).
    const settingLabel = settingCommandLabel(cmd);
    const ribbonLabel = !settingLabel && available.has(cmd) ? commandLabelFor(cmd) : undefined;
    const label = settingLabel ?? ribbonLabel;
    if (!label) continue;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ribbon-doc-ops-btn';
    setIcon(btn, cfg.icon);
    btn.setAttribute('aria-label', label);
    // Keep the editor selection alive across the click (selection commands).
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      if (!runSettingCommand(cmd)) runRibbonCommandById(cmd);
    });
    // Ribbon commands use the managed tooltip (label + live shortcut); setting
    // commands aren't in that registry, so give them a plain title. Plugin
    // commands aren't in RIBBON_COMMAND_LABELS, so hand the tooltip its label.
    if (settingLabel) btn.title = settingLabel;
    else registerRibbonTooltip({ el: btn, commandId: cmd, label: ribbonLabel });
    panel.appendChild(btn);
    shown++;
  }
  panel.hidden = shown === 0;
}
renderCustomRibbonButtons();

// Custom styles (Settings → Editing): each user-defined style is a command
// (`custom-style.<id>`, label "Style: <name>") in the plugin command pool, so
// the palette, Keyboard shortcuts and custom ribbon buttons all see it. A
// change to the set rebuilds every open view's keymap (views bake theirs at
// construction) and the custom ribbon buttons.
let lastCustomStyles: CustomStyle[] | null = null;
function syncCustomStyleCommands(): void {
  const styles = settings.get('customStyles');
  lastCustomStyles = styles;
  const removed = setUserCommands(
    styles.map((st) => ({
      id: customStyleCommandId(st.id),
      label: `Style: ${st.name}`,
      keywords: ['custom style', 'character style', st.name],
      run: () => {
        const v = getActiveView();
        if (v) applyCustomStyle(v, st);
      },
    })),
  );
  if (removed.length === 0) return;
  // A deleted style's key binding and ribbon button go with it.
  const overrides = settings.get('ribbonKeyOverrides');
  const kept: typeof overrides = {};
  let dropped = 0;
  for (const [cmdId, key] of Object.entries(overrides)) {
    if (removed.includes(cmdId)) {
      dropped++;
      continue;
    }
    if (key !== undefined) kept[cmdId] = key;
  }
  if (dropped > 0) settings.set('ribbonKeyOverrides', kept);
  const buttons = settings.get('ribbonCustomButtons');
  const keptButtons = buttons.filter((b) => !removed.includes(b.command));
  if (keptButtons.length !== buttons.length) settings.set('ribbonCustomButtons', keptButtons);
}
onUserCommandsChanged(() => {
  for (const { uid, view: v } of getSpeechDocResolver().allViews()) {
    try {
      v.updateState(v.state.reconfigure({ plugins: buildEditorPlugins(uid) }));
    } catch (err) {
      console.warn('[custom-styles] keymap rebuild failed for a view:', err);
    }
  }
  renderCustomRibbonButtons();
});
syncCustomStyleCommands();
if (askAiBtn) {
  askAiBtn.addEventListener('mousedown', (e) => e.preventDefault());
  askAiBtn.addEventListener('click', () => runRibbonCommandById('aiAskAboutSelection'));
}
for (const [btn, cmd] of [
  [aiCrossExBtn, 'aiCrossEx'],
  [aiCredBtn, 'aiCredibility'],
] as const) {
  if (!btn) continue;
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  btn.addEventListener('click', () => runRibbonCommandById(cmd));
}
initAiPanels({ getView: () => view, getDocKey: () => ensureActiveDocId() });
if (addNoteBtn) {
  addNoteBtn.addEventListener('mousedown', (e) => e.preventDefault());
  addNoteBtn.addEventListener('click', () => runRibbonCommandById('addNoteToSelection'));
}

/** Show the Ask-AI ribbon button only when AI features are enabled. */
function applyAskAiButtonVisibility(enabled: boolean): void {
  if (askAiBtn) askAiBtn.hidden = !enabled;
  if (aiCrossExBtn) aiCrossExBtn.hidden = !enabled;
  if (aiCredBtn) aiCredBtn.hidden = !enabled;
}
applyAskAiButtonVisibility(settings.get('aiFeaturesEnabled'));

/** Find the column-card id of the annotation at the current cursor
 *  position — a comment thread, an AI thread, or a flashcard — so the
 *  comments column can focus its card. Returns null when the cursor
 *  isn't inside one.
 *
 *  Comments anchor via a `comment_range` mark (and serialize); we check
 *  the inherited marks at $from / $to plus the text node immediately
 *  before / after the cursor, so a cursor parked at the very start of a
 *  marked range still resolves. AI threads and flashcards are local-only
 *  and anchor via highlight-plugin decorations instead of a mark, so a
 *  mark lookup misses them — fall back to the resolved highlight ranges
 *  and return the column's prefixed id (`ai:` / `fc:`). Comment marks win
 *  over a highlight range when text carries both. */
export function threadIdAtCursor(state: EditorState): string | null {
  const sel = state.selection;
  const harvest = (markSources: readonly (readonly Mark[])[]): string | null => {
    for (const marks of markSources) {
      for (const m of marks) {
        if (m.type.name === 'comment_range') {
          const id = String(m.attrs['threadId'] ?? '');
          if (id) return id;
        }
      }
    }
    return null;
  };
  const commentId = harvest([
    sel.$from.marks(),
    sel.$to.marks(),
    sel.$from.nodeAfter?.marks ?? [],
    sel.$to.nodeBefore?.marks ?? [],
  ]);
  if (commentId) return commentId;
  // Local annotation layer (AI threads / flashcards) — anchored by
  // decoration, not a mark. Either selection endpoint inside a range
  // focuses it, mirroring the comment harvest checking $from and $to.
  const range = flashcardRangeAt(state, sel.from) ?? flashcardRangeAt(state, sel.to);
  if (range) {
    const prefix = range.kind === 'ai' ? AI_PREFIX : range.kind === 'note' ? NOTE_PREFIX : FC_PREFIX;
    return prefix + range.cardId;
  }
  return null;
}

zoomOutBtn.addEventListener('click', () => zoomActiveBy(-10));
zoomInBtn.addEventListener('click', () => zoomActiveBy(10));

// Gesture zoom — trackpad pinch and Ctrl+mouse-wheel. Chromium delivers a
// trackpad pinch as a `wheel` event with `ctrlKey` set (identical shape to
// a real Ctrl+wheel), so one handler covers both. We must preventDefault on
// the gesture or Chromium also fires its own native page-zoom on top of
// ours (double zoom). Deltas are accumulated so a continuous pinch (many
// tiny deltas) and a single wheel notch (one large delta) both feel right,
// stepping `zoomPct` by 10% per threshold. Non-passive so preventDefault
// takes effect; capture so we win before any inner scroll handler.
let gestureZoomAccum = 0;
const GESTURE_ZOOM_THRESHOLD = 40; // delta units per 10% step
window.addEventListener(
  'wheel',
  (e: WheelEvent) => {
    if (!e.ctrlKey || !settings.get('gestureZoom')) return;
    e.preventDefault();
    gestureZoomAccum += e.deltaY;
    let steps = 0;
    while (gestureZoomAccum <= -GESTURE_ZOOM_THRESHOLD) {
      steps += 1; // deltaY < 0 → zoom in
      gestureZoomAccum += GESTURE_ZOOM_THRESHOLD;
    }
    while (gestureZoomAccum >= GESTURE_ZOOM_THRESHOLD) {
      steps -= 1; // deltaY > 0 → zoom out
      gestureZoomAccum -= GESTURE_ZOOM_THRESHOLD;
    }
    if (steps !== 0) zoomActiveBy(steps * 10);
  },
  { capture: true, passive: false },
);

// Formatting panel — Verbatim-style ribbon buttons that dispatch the
// same commands as the F4–F7 / Mod-F7 keymap. Display mode and visual
// preview are both driven by settings (formattingPanelMode and
// formattingPanelPreview).
type FormattingPanelId =
  | StructuralRibbonCommandId
  | 'applyCite'
  | 'applyUnderline'
  | 'applyEmphasis'
  | 'clearToNormal';
const FORMATTING_PANEL_BUTTONS: Record<FormattingPanelId, string> = {
  setPocket: 'style-pocket-btn',
  setHat: 'style-hat-btn',
  setBlock: 'style-block-btn',
  setTag: 'style-tag-btn',
  setAnalytic: 'style-analytic-btn',
  setUndertag: 'style-undertag-btn',
  applyCite: 'cite-btn',
  applyUnderline: 'underline-btn',
  applyEmphasis: 'emphasis-btn',
  clearToNormal: 'normal-btn',
};
/** Symbol-compact shortcut form for the formatting panel's tiny corner
 *  badge — same modifier glyphs `formatKeyForDisplay` uses on macOS
 *  (⌘/⌃/⇧/⌥), applied on EVERY platform here (unlike `formatKeyForDisplay`,
 *  which spells out "Ctrl+"/"Shift+"/"Alt+" on Windows/Linux) and with no
 *  '+' separator, so a two-key combo like Mod-F7 renders as "⌃F7" instead
 *  of "Ctrl+F7" — the badge has no room for the longer form without
 *  running over the button's own label. Every other display of a
 *  shortcut (tooltips, Settings, the main label in 'shortcuts'/'both'
 *  mode) still goes through the real `formatKeyForDisplay`. */
function compactKeyForBadge(key: string): string {
  if (!key) return '';
  if (key === '~') return isMacPlatform() ? '⇧`' : 'Shift+`';
  return key
    .replace(/Mod-/g, isMacPlatform() ? '⌘' : '⌃')
    .replace(/Ctrl-/g, '⌃')
    .replace(/Shift-/g, '⇧')
    .replace(/Alt-/g, '⌥')
    .replace(/-/g, '');
}
const FORMATTING_PANEL_SHORT_LABEL: Record<FormattingPanelId, string> = {
  setPocket: 'Pocket',
  setHat: 'Hat',
  setBlock: 'Block',
  setTag: 'Tag',
  setAnalytic: 'Analytic',
  setUndertag: 'Undertag',
  applyCite: 'Cite',
  applyUnderline: 'Underline',
  applyEmphasis: 'Emphasis',
  clearToNormal: 'Clear',
};
// Right-clicking a style button selects every instance of that style in
// the document as a shadow selection (same display + bulk-operation
// machinery as Select Similar Formatting). Structural buttons match
// their block type's content runs; character buttons match the text runs
// carrying their mark(s). Clear (normal) has nothing to "select all of".
const FORMATTING_PANEL_SELECT_ALL: Partial<Record<FormattingPanelId, StyleSelector>> = {
  setPocket: { kind: 'block', nodeType: 'pocket' },
  setHat: { kind: 'block', nodeType: 'hat' },
  setBlock: { kind: 'block', nodeType: 'block' },
  setTag: { kind: 'block', nodeType: 'tag' },
  setAnalytic: { kind: 'block', nodeType: 'analytic' },
  setUndertag: { kind: 'block', nodeType: 'undertag' },
  applyCite: { kind: 'mark', markTypes: ['cite_mark'] },
  // Only the named "Underline" character style (a body mark) — NOT
  // `underline_direct`, the raw underline used inside structural blocks
  // (tag / analytic / pocket / hat / block / undertag). Those carry
  // direct underline, not the underline style, so "select all underline"
  // shouldn't sweep them up.
  applyUnderline: { kind: 'mark', markTypes: ['underline_mark'] },
  applyEmphasis: { kind: 'mark', markTypes: ['emphasis_mark'] },
};
// Which style is "active" at the cursor for each style button — drives
// the toggled-on (aria-pressed) indicator. Structural buttons match the
// cursor's enclosing textblock type; character buttons match its marks.
// Underline matches only the named `underline_mark` (a body style), NOT
// `underline_direct` — the raw underline structural blocks (tags /
// analytics / …) use isn't an instance of the underline style, same as
// the select-all rule. Clear has no on-state.
const FORMATTING_PANEL_ACTIVE_BLOCK: Partial<Record<FormattingPanelId, string>> = {
  setPocket: 'pocket',
  setHat: 'hat',
  setBlock: 'block',
  setTag: 'tag',
  setAnalytic: 'analytic',
  setUndertag: 'undertag',
};
const FORMATTING_PANEL_ACTIVE_MARKS: Partial<Record<FormattingPanelId, readonly string[]>> = {
  applyCite: ['cite_mark'],
  applyUnderline: ['underline_mark'],
  applyEmphasis: ['emphasis_mark'],
};
const formattingPanelEl = document.getElementById('formatting-panel') as HTMLElement | null;
const citePanelEl = document.getElementById('cite-panel') as HTMLElement | null;
const paragraphIntegrityBtn = document.getElementById('paragraph-integrity-btn') as HTMLButtonElement | null;
const formattingPanelBtnRefs: { id: FormattingPanelId; btn: HTMLButtonElement; labelEl: Text; keyEl: HTMLSpanElement }[] = [];
for (const [id, btnId] of Object.entries(FORMATTING_PANEL_BUTTONS) as [FormattingPanelId, string][]) {
  const btn = document.getElementById(btnId) as HTMLButtonElement | null;
  if (!btn) continue;
  const label = RIBBON_COMMAND_LABELS[id];
  btn.setAttribute('aria-label', label);
  // Persistent children: a text node for the main label/shortcut display
  // (applyFormattingPanel below only ever edits its `.data`, never
  // replaces the button's children) plus a small corner badge showing
  // the F-key so it's visible without hovering, even in the default
  // 'labels' mode — requested 2026-09-12. `textContent = ''` first
  // clears the button's original static HTML text ("Pocket", "Block", …).
  btn.textContent = '';
  const labelEl = document.createTextNode(label);
  btn.appendChild(labelEl);
  const keyEl = document.createElement('span');
  keyEl.className = 'formatting-panel-key';
  keyEl.setAttribute('aria-hidden', 'true');
  btn.appendChild(keyEl);
  btn.addEventListener('mousedown', (e) => {
    // Don't steal focus from the editor — the command needs to act on
    // the paragraph that holds the live cursor.
    e.preventDefault();
  });
  btn.addEventListener('click', () => {
    if (!view) return;
    const cmd = getRibbonCommand(id, ribbonContext);
    cmd(view.state, view.dispatch.bind(view));
    view.focus();
  });
  const selectAll = FORMATTING_PANEL_SELECT_ALL[id];
  if (selectAll) {
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (!isRightClickContextMenu(e)) return;
      if (!view) return;
      // Scoped when there's a live selection OR a sticky scope from a
      // prior right-click — both bound the search to a region.
      const scoped =
        !view.state.selection.empty || !!getSimilarSelectionState(view.state).scope;
      const ok = selectAllOfStyle(selectAll)(view.state, view.dispatch.bind(view));
      if (!ok) {
        showToast(
          `No ${FORMATTING_PANEL_SHORT_LABEL[id]} instances ${
            scoped ? 'in the selection' : 'in this document'
          }.`,
        );
      }
      view.focus();
    });
  }
  formattingPanelBtnRefs.push({ id, btn, labelEl, keyEl });
  registerRibbonTooltip({ el: btn, commandId: id });
}

function applyFormattingPanel(
  mode: FormattingPanelMode,
  preview: boolean,
  showCharacterStyles: boolean,
): void {
  if (!formattingPanelEl) return;
  // "Hide" mode scopes to the F4–F12 button array only: the
  // structural-style sub-panel + the cite-panel sub-panel. The
  // color panel (font color / size / highlight / shading) and the
  // doc-ops panel (paragraph integrity toggle) are unaffected —
  // they don't host F-key bindings and have their own visibility
  // controls.
  formattingPanelEl.classList.toggle('hidden', mode === 'hidden');
  formattingPanelEl.classList.toggle('style-preview', preview);
  if (citePanelEl) {
    // Cite panel hidden when the whole formatting panel is hidden,
    // OR when the "Show character styles" setting is off.
    citePanelEl.classList.toggle('hidden', mode === 'hidden' || !showCharacterStyles);
    citePanelEl.classList.toggle('style-preview', preview);
  }
  for (const { id, labelEl, keyEl } of formattingPanelBtnRefs) {
    const rawKey = primaryKeyFor(id, settings.get('ribbonKeyOverrides'));
    const keyDisplay = formatKeyForDisplay(rawKey);
    const shortLabel = FORMATTING_PANEL_SHORT_LABEL[id];
    // ' · ' matches the separator used in the status-bar read-time
    // display, so the visual rhythm is consistent across the chrome.
    labelEl.data =
      mode === 'shortcuts'
        ? (keyDisplay || shortLabel)
        : mode === 'both' && keyDisplay
        ? `${shortLabel} · ${keyDisplay}`
        : shortLabel;
    // The small corner badge only earns its place in 'labels' mode —
    // 'shortcuts' mode already IS the key, and 'both' already shows it
    // inline; either way a second copy in the corner would be redundant.
    // Uses the SYMBOL-compact form (compactKeyForBadge), not `keyDisplay` —
    // the button's column width is sized to fit its label ("Analytic",
    // "Undertag"), with no slack for a spelled-out "Ctrl+F7" corner badge
    // without it running over the label's own letters.
    keyEl.textContent = mode === 'labels' ? compactKeyForBadge(rawKey) : '';
    // Title is managed by the ribbon-tooltip controller (registered
    // for these buttons above) — `reapplyAllRibbonTooltips()` runs
    // from the settings subscriber whenever the relevant inputs
    // (ribbonTooltipMode, ribbonKeyOverrides) change.
  }
}

// Body-text zoom is PER-EDITOR and transient (not a setting): single-pane keeps
// the window's live zoom here; multi-pane keeps it per pane on the DocRecord and
// routes through the hooks below. Only `defaultZoomPct` (what an editor opens at)
// persists + syncs. Chrome scale stays a synced global (see setChromeScale).
let liveZoomPct = 100;
let multiDocZoomBy: ((deltaPct: number) => void) | null = null;
let multiDocZoomResetHook: (() => void) | null = null;
/** Resolves the zoom the status bar should show — single-doc the window's live
 *  zoom, multi-pane the focused pane's (installed via setZoomStateResolver). */
let zoomStateForActive: () => number = () => liveZoomPct;

export function clampZoom(pct: number): number {
  return Math.max(ZOOM_MIN_PCT, Math.min(ZOOM_MAX_PCT, Math.round(pct / 10) * 10));
}

/** Single-pane: set the window's live body zoom (transient). */
function setZoom(pct: number): void {
  liveZoomPct = clampZoom(pct);
  applyZoom(liveZoomPct);
}

/** The window's live body zoom (single-pane). Exported for the mobile shell. */
export function getLiveZoomPct(): number {
  return liveZoomPct;
}

/** Set the window's live body zoom without the desktop step-10 rounding (the
 *  mobile zoom slider/pinch use step 5). Clamped to the body-zoom bounds. */
export function setLiveZoomPct(pct: number): void {
  liveZoomPct = Math.max(ZOOM_MIN_PCT, Math.min(ZOOM_MAX_PCT, Math.round(pct)));
  applyZoom(liveZoomPct);
}

function applyZoom(pct: number): void {
  document.documentElement.style.setProperty('--editor-zoom', String(pct / 100));
  updateZoomStatus(pct);
}

/** Status-bar % label only — shared by the single-pane applyZoom and the
 *  multi-pane per-pane path. (There is no reset-to-100% button any more —
 *  the status bar keeps just − / % / +; the Reset Zoom command is still
 *  there for a keybinding, the command bar and the View menu.) */
function updateZoomStatus(pct: number): void {
  zoomPct.textContent = `${pct}%`;
}

/** Apply body zoom to a SPECIFIC editor surface — multi-pane uses this per pane
 *  so panes don't share the window-level `--editor-zoom` var. */
export function applyZoomToTarget(editorEl: HTMLElement, pct: number): void {
  editorEl.style.zoom = String(pct / 100);
}

/** Replace the resolver behind the status-bar zoom readout. The multi-pane shell
 *  installs a focused-pane resolver at boot. */
export function setZoomStateResolver(resolver: () => number): void {
  zoomStateForActive = resolver;
  updateZoomStatus(zoomStateForActive());
}

/** Re-read the active zoom into the status bar (the shell calls this on pane
 *  focus change). */
export function refreshZoomStatus(): void {
  updateZoomStatus(zoomStateForActive());
}

// ─── Word-style zoom gesture ───────────────────────────────────────
// Zoom used to write the CSS `zoom` value on every 10% step, so a
// continuous ctrl+wheel / key-repeat reflowed the whole editor once per
// step (choppy). Instead the TARGET % shows immediately (badge + status)
// while the actual reflow is deferred: steps within a short window
// coalesce, and the real zoom applies ONCE when the input settles — then
// the viewport is re-anchored (a scaled document otherwise slides under a
// fixed scrollTop). "Show the % you'll land at, then land."

// The anchor view is always `view`: single-doc the editor, multi-pane the
// focused pane's view (the shell keeps `view` pointed there via
// setActiveView), so its nearest scroller is the right one in both modes.

// 120ms covers the default key-repeat interval (~90ms on macOS), so a HELD
// zoom key coalesces into one gesture instead of committing per repeat; the
// badge shows the target instantly, so the extra latency stays imperceptible.
const ZOOM_COMMIT_DELAY_MS = 120;
// How long a committed gesture's anchor stays reusable. Must outlive the
// restore's refine window (up to 6 rAFs ≈ 100ms): a zoom step that lands
// while the previous restore is still refining must NOT capture a fresh
// anchor — it would snapshot a transient, half-corrected layout (the
// rapid-zoom viewport jump). Reusing the burst's original anchor instead
// pins one doc position to one screen Y across the whole burst, so drift
// can't accumulate either. Rapid +/- CLICKS (~150-300ms apart) are the
// case that never coalesces, so the hold is what protects them.
const ZOOM_ANCHOR_HOLD_MS = 250;
let zoomTarget: number | null = null; // pending target during a gesture
let zoomAnchor: ViewportAnchor | null = null; // captured at burst start, held across commits
let zoomAnchorReleaseTimer: number | null = null;
let zoomCommitTimer: number | null = null;
let zoomBadgeEl: HTMLElement | null = null;
let zoomBadgeHideTimer: number | null = null;

function showZoomBadge(pct: number): void {
  if (!zoomBadgeEl) {
    zoomBadgeEl = document.createElement('div');
    zoomBadgeEl.className = 'pmd-zoom-badge';
    zoomBadgeEl.setAttribute('aria-hidden', 'true');
    document.body.appendChild(zoomBadgeEl);
  }
  zoomBadgeEl.textContent = `${pct}%`;
  zoomBadgeEl.classList.add('visible');
  if (zoomBadgeHideTimer !== null) window.clearTimeout(zoomBadgeHideTimer);
}

function hideZoomBadgeSoon(): void {
  if (zoomBadgeHideTimer !== null) window.clearTimeout(zoomBadgeHideTimer);
  zoomBadgeHideTimer = window.setTimeout(() => {
    zoomBadgeEl?.classList.remove('visible');
    zoomBadgeHideTimer = null;
  }, 550);
}

/** Drop the held burst anchor once the burst has gone quiet. Re-armed on
 *  every commit, cancelled when a new step keeps the burst alive. */
function releaseZoomAnchorSoon(): void {
  if (zoomAnchorReleaseTimer !== null) window.clearTimeout(zoomAnchorReleaseTimer);
  zoomAnchorReleaseTimer = window.setTimeout(() => {
    zoomAnchorReleaseTimer = null;
    zoomAnchor = null;
  }, ZOOM_ANCHOR_HOLD_MS);
}

/** Apply the pending zoom target once, then pin the viewport back. The
 *  anchor is HELD (not cleared) so steps landing while the restore still
 *  refines continue the same burst against the same baseline. */
function commitZoomGesture(): void {
  zoomCommitTimer = null;
  const target = zoomTarget;
  zoomTarget = null;
  if (target === null) return;
  if (multiDocActive && multiDocZoomBy) {
    multiDocZoomBy(target - zoomStateForActive());
  } else {
    setZoom(target);
  }
  if (zoomAnchor) restoreViewportAnchor(zoomAnchor);
  releaseZoomAnchorSoon();
  hideZoomBadgeSoon();
}

/** Preview a zoom target: update the % readout now, defer the reflow. */
function zoomPreviewTo(pct: number): void {
  const target = clampZoom(pct);
  // A held anchor only carries across the burst within ONE view — a pane
  // focus change mid-burst must re-anchor against the new pane.
  if (zoomAnchor && zoomAnchor.view !== view) zoomAnchor = null;
  if (zoomTarget === null && !zoomAnchor) {
    // Burst start — anchor to the current (committed, settled) layout.
    // A held anchor from a just-committed step is deliberately reused
    // instead: capturing here mid-refine would pin a transient layout.
    zoomAnchor = view ? captureViewportAnchor(view) : null;
  }
  // The burst is alive again — don't let the hold expire under it.
  if (zoomAnchorReleaseTimer !== null) {
    window.clearTimeout(zoomAnchorReleaseTimer);
    zoomAnchorReleaseTimer = null;
  }
  zoomTarget = target;
  updateZoomStatus(target);
  showZoomBadge(target);
  if (zoomCommitTimer !== null) window.clearTimeout(zoomCommitTimer);
  zoomCommitTimer = window.setTimeout(commitZoomGesture, ZOOM_COMMIT_DELAY_MS);
}

/** Zoom the ACTIVE editor by a delta (single-pane the window, multi-pane
 *  the focused pane) — accumulates onto any pending gesture target. */
function zoomActiveBy(deltaPct: number): void {
  zoomPreviewTo((zoomTarget ?? zoomStateForActive()) + deltaPct);
}

function zoomActiveReset(): void {
  // Reset is a single deliberate action — apply immediately (still badged
  // and anchored), cancelling any pending gesture.
  if (zoomCommitTimer !== null) {
    window.clearTimeout(zoomCommitTimer);
    zoomCommitTimer = null;
  }
  zoomTarget = null;
  // Mid-burst reset (rapid +/- then Reset): the previous commit's restore
  // may still be refining, so a FRESH capture here would pin a transient
  // layout — the exact trap the burst hold exists to avoid. Reuse the
  // held anchor when it belongs to this view; capture fresh only when
  // the gesture machinery is idle.
  if (zoomAnchor && zoomAnchor.view !== view) zoomAnchor = null;
  const anchor = zoomAnchor ?? (view ? captureViewportAnchor(view) : null);
  zoomAnchor = anchor;
  if (multiDocActive && multiDocZoomResetHook) {
    multiDocZoomResetHook();
  } else {
    setZoom(100);
  }
  showZoomBadge(100);
  hideZoomBadgeSoon();
  if (anchor) restoreViewportAnchor(anchor);
  releaseZoomAnchorSoon();
}

/** Chrome scale — the whole-page zoom analog of `setZoom`. Wired
 *  to Chromium's per-frame `webFrame.setZoomFactor` on Electron,
 *  so the chord behaves exactly the way the browser's built-in
 *  Ctrl-+ does (chrome + doc reflow uniformly). No-op on the web
 *  edition; the user has the browser's own zoom for that. */
function setChromeScale(pct: number): void {
  const clamped = Math.max(
    CHROME_SCALE_MIN_PCT,
    Math.min(CHROME_SCALE_MAX_PCT, Math.round(pct / 10) * 10),
  );
  settings.set('chromeScalePct', clamped);
}

function applyChromeScale(pct: number): void {
  const host = getElectronHost();
  if (!host) return;
  try {
    host.setZoomFactor(pct / 100);
  } catch (err) {
    console.warn('setZoomFactor failed:', err);
  }
}

/**
 * Push displaySizes into CSS custom properties on `#editor`. CSS rules
 * for each named style use `font-size: var(--pmd-size-<name>)`, so
 * updating these variables retypes the whole editor.
 */
function applyDisplaySizes(sizes: DisplaySizes): void {
  // Set on documentElement so the multi-pane shell's editors (which
  // aren't descendants of #editor) inherit the same custom props.
  // The single-doc #editor still inherits from documentElement, so
  // single-doc behavior is unchanged.
  for (const key of DISPLAY_SIZE_KEYS) {
    document.documentElement.style.setProperty(`--pmd-size-${key}`, `${sizes[key]}pt`);
    editorEl.style.setProperty(`--pmd-size-${key}`, `${sizes[key]}pt`);
  }
}

/**
 * Push typography flags onto `#editor` as classes (predicated CSS) and
 * as a CSS custom property for the box thickness. Each boolean either
 * adds or removes a class; CSS rules selector-gated on those classes
 * apply the corresponding decoration.
 */
/** Push the per-style alignment overrides as CSS custom properties on
 *  `#editor` + `:root` (the vars are only SET for non-default states;
 *  each style's CSS falls back to `start`). A paragraph's own
 *  alignment attr renders as an inline style and keeps winning. */
function applyStyleAlignments(a: StyleAlignments): void {
  const vars: Record<keyof StyleAlignments, string> = {
    tag: '--pmd-align-tag',
    paragraph: '--pmd-align-paragraph',
    cardBody: '--pmd-align-card-body',
    analyticBody: '--pmd-align-analytic-body',
    analytic: '--pmd-align-analytic',
    undertag: '--pmd-align-undertag',
    citeParagraph: '--pmd-align-cite',
  };
  for (const key of Object.keys(vars) as (keyof StyleAlignments)[]) {
    const value = a[key];
    for (const el of [editorEl, document.documentElement]) {
      if (value === 'default') el.style.removeProperty(vars[key]);
      else el.style.setProperty(vars[key], value);
    }
  }
}

/** Card content-visibility intrinsic-width sync state. Declared HERE
 *  (not next to its functions further down) because the boot-time
 *  `applyMaxTextWidth(...)` module-level call reaches
 *  `scheduleSyncCardIntrinsicWidth` during module evaluation — `let`
 *  declarations after that call site would still be in their temporal
 *  dead zone and throw (field error 2026-07-15). */
let lastCardIntrinsicWidth = -1;
let cardIntrinsicWidthRaf: number | null = null;
let cardIntrinsicWidthInstalled = false;

/** Cap + center the ProseMirror content column (accessibility "max
 *  text width"). 0 = off → the var is removed and layout is exactly
 *  the pre-feature CSS. Changing the cap changes the width cards lay
 *  out into, so the content-visibility intrinsic-width re-measures. */
function applyMaxTextWidth(px: number, align: 'center' | 'left' | 'right'): void {
  // margin-inline pair per column position; 'auto' (center) is also the
  // CSS fallback, inert while the cap is off.
  const margin = align === 'left' ? '0 auto' : align === 'right' ? 'auto 0' : 'auto';
  for (const el of [editorEl, document.documentElement]) {
    if (px > 0) {
      el.style.setProperty('--pmd-max-text-width', `${px}px`);
      el.style.setProperty('--pmd-max-text-margin', margin);
    } else {
      el.style.removeProperty('--pmd-max-text-width');
      el.style.removeProperty('--pmd-max-text-margin');
    }
  }
  scheduleSyncCardIntrinsicWidth();
}

function applyDisplayTypography(t: DisplayTypography): void {
  editorEl.classList.toggle('pmd-cite-underlined', t.citeUnderlined);
  editorEl.classList.toggle('pmd-underline-bold', t.underlineBold);
  // Predicate class for the NON-default state; base CSS keeps double.
  editorEl.classList.toggle('pmd-hat-underline-single', !t.hatUnderlineDouble);
  editorEl.classList.toggle('pmd-emphasis-bold', t.emphasisBold);
  editorEl.classList.toggle('pmd-emphasis-italic', t.emphasisItalic);
  editorEl.classList.toggle('pmd-emphasis-box', t.emphasisBox);
  editorEl.classList.toggle('pmd-undertag-italic', t.undertagItalic);
  editorEl.classList.toggle('pmd-undertag-bold', t.undertagBold);
  editorEl.style.setProperty('--pmd-emphasis-box-size', `${t.emphasisBoxSize}pt`);
  document.documentElement.style.setProperty('--pmd-emphasis-box-size', `${t.emphasisBoxSize}pt`);
  editorEl.style.setProperty('--pmd-pocket-box-size', `${t.pocketBoxSize}pt`);
  document.documentElement.style.setProperty('--pmd-pocket-box-size', `${t.pocketBoxSize}pt`);
  // 0 = the font's automatic thickness (the CSS keyword, not 0pt).
  const underlineSize = t.underlineSize > 0 ? `${t.underlineSize}pt` : 'auto';
  editorEl.style.setProperty('--pmd-underline-size', underlineSize);
  document.documentElement.style.setProperty('--pmd-underline-size', underlineSize);
  // Predicate class for the NON-default state; base CSS keeps the box.
  editorEl.classList.toggle('pmd-pocket-box-off', !t.pocketBox);
  document.documentElement.classList.toggle('pmd-pocket-box-off', !t.pocketBox);
  // Mirror the undertag/cite/emphasis flags to documentElement so the
  // ribbon's formatting-panel preview (which lives outside #editor)
  // can react to the same settings.
  document.documentElement.classList.toggle('pmd-undertag-italic', t.undertagItalic);
  document.documentElement.classList.toggle('pmd-undertag-bold', t.undertagBold);
  document.documentElement.classList.toggle('pmd-cite-underlined', t.citeUnderlined);
  document.documentElement.classList.toggle('pmd-underline-bold', t.underlineBold);
  document.documentElement.classList.toggle('pmd-hat-underline-single', !t.hatUnderlineDouble);
  document.documentElement.classList.toggle('pmd-emphasis-bold', t.emphasisBold);
  document.documentElement.classList.toggle('pmd-emphasis-italic', t.emphasisItalic);
  document.documentElement.classList.toggle('pmd-emphasis-box', t.emphasisBox);
  document.documentElement.style.setProperty('--pmd-emphasis-box-size', `${t.emphasisBoxSize}pt`);
}

/** Appearance → "Underlines follow font color": a root predicate class the
 *  stylesheet reads (`:root.pmd-underline-follows-color`, style.css) to
 *  re-declare the underline on colored runs inside underline / emphasis /
 *  underlined-cite spans and inside hat / block headings, so the line
 *  paints in the run's own color. Root-level so every pane and the ribbon
 *  preview see it. */
function applyUnderlineFollowsFontColor(on: boolean): void {
  document.documentElement.classList.toggle('pmd-underline-follows-color', on);
}

/** Resolve the user's theme preference + the "apply theme to
 *  document" toggle into `data-theme` / `data-theme-doc`
 *  attributes on the document root. Light is the absence of a
 *  `data-theme` attribute (CSS defaults handle it). Dark mode
 *  toggles every `--pmd-c-*` token via the
 *  `:root[data-theme="dark"]` rule in style.css.
 *
 *  The document surface's own light/dark state (`docTheme`) is
 *  resolved independently of the chrome: `'light'` and `'dark'` force
 *  it regardless of chrome theme; `'followApp'` mirrors the chrome's
 *  resolved value. Reflected as `data-theme-doc="dark"` (or absent)
 *  on the root, independent of `data-theme` — so a light chrome can
 *  carry a dark document and vice versa. CSS keys legibility overrides
 *  (font-color luminance bands, etc.) off `data-theme-doc` alone. */
function applyTheme(
  pref: 'light' | 'dark' | 'system',
  docPref: 'followApp' | 'light' | 'dark',
): void {
  const systemIsDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const effective: 'light' | 'dark' = pref === 'system' ? (systemIsDark ? 'dark' : 'light') : pref;
  if (effective === 'dark') {
    document.documentElement.setAttribute('data-theme', 'dark');
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  const docEffective: 'light' | 'dark' = docPref === 'followApp' ? effective : docPref;
  if (docEffective === 'dark') {
    document.documentElement.setAttribute('data-theme-doc', 'dark');
  } else {
    document.documentElement.removeAttribute('data-theme-doc');
  }
}

/** Listen for OS-level prefers-color-scheme changes so 'system'
 *  mode tracks them live. Set up once at boot. */
const systemDarkMedia = window.matchMedia('(prefers-color-scheme: dark)');
installPrintListeners(() => view);
systemDarkMedia.addEventListener('change', () => {
  // Only 'system' chrome theme tracks OS changes; a doc theme of
  // 'followApp' only moves when the chrome's effective value does, so
  // it needs no separate condition here.
  if (settings.get('theme') === 'system') {
    applyTheme(settings.get('theme'), settings.get('docTheme'));
  }
});

/** Apply the `reduceMotion` setting onto the document root as
 *  `data-motion`. CSS rules in `style.css` consume the attribute
 *  and gate animations / transitions. Three states:
 *    - 'auto'  → no attribute; the CSS uses the
 *               `prefers-reduced-motion` media query to follow the
 *               OS preference.
 *    - 'on'    → `data-motion="reduce"`; CSS unconditionally
 *               flattens animations and transitions.
 *    - 'off'   → `data-motion="normal"`; CSS keeps full motion
 *               even when the OS asks for reduced. */
function applyReduceMotion(pref: 'auto' | 'on' | 'off'): void {
  if (pref === 'on') {
    document.documentElement.setAttribute('data-motion', 'reduce');
  } else if (pref === 'off') {
    document.documentElement.setAttribute('data-motion', 'normal');
  } else {
    document.documentElement.removeAttribute('data-motion');
  }
}

/** Color-vision preset: `data-cvd="friendly"` gates the Okabe-Ito
 *  token blocks in style.css. Orthogonal to `data-theme` (composes
 *  with dark); hand-set Color overrides land as inline styles on
 *  documentElement and still beat the preset. */
function applyColorVision(on: boolean): void {
  if (on) document.documentElement.setAttribute('data-cvd', 'friendly');
  else document.documentElement.removeAttribute('data-cvd');
}

/** Annotation underline shapes: `data-annotation-shapes` gates the
 *  per-kind underlines in style.css (comment dotted, flashcard solid,
 *  AI dashed, note double; off = tint only). Orthogonal to the
 *  color-vision preset. */
function applyAnnotationShapes(on: boolean): void {
  if (on) document.documentElement.setAttribute('data-annotation-shapes', 'on');
  else document.documentElement.removeAttribute('data-annotation-shapes');
}

/** Background-color cue: `data-shading-cue="dots"` gates the faint
 *  dot grid on `span[data-shading]` in style.css, which mixes the
 *  dot color from the span's own `--sh` fill. */
function applyDistinguishShading(on: boolean): void {
  if (on) document.documentElement.setAttribute('data-shading-cue', 'dots');
  else document.documentElement.removeAttribute('data-shading-cue');
}

/** Timer panel placement: html class consumed by style.css — 'far-left'
 *  moves #timer-panel before the ribbon's left section via flex order. */
function applyTimerPosition(pos: 'beside' | 'far-left'): void {
  document.documentElement.classList.toggle('pmd-timer-far-left', pos === 'far-left');
}

/** Nav-pane analytic italics: an html class (same pattern as
 *  `pmd-nav-flat`) that italicizes analytic nav entries so they don't
 *  rely on the color cue — which dark mode and the flat nav both
 *  remove entirely. */
function applyNavAnalyticItalics(on: boolean): void {
  document.documentElement.classList.toggle('pmd-nav-analytic-italic', on);
}

/** Accessibility: cite-marked text at normal weight (display-only;
 *  export weight is untouched). On documentElement so the ribbon's
 *  style preview follows the same class. */
function applyUnboldCites(on: boolean): void {
  document.documentElement.classList.toggle('pmd-cite-unbold', on);
}

/** Steady text cursor: a body class that hides the native blinking
 *  caret; the italic-caret plugin then draws a steady caret in its
 *  place (CSS consumes the class). */
function applyCursorBlink(disabled: boolean): void {
  document.body.classList.toggle('pmd-steady-cursor', disabled);
}

/** Flip the app's icon set by setting `data-icons` on the document
 *  root; `icons.css` masks the modern SVGs under `"modern"` and
 *  falls back to the original emoji glyphs under `"classic"`. */
function applyIconSet(set: 'modern' | 'classic'): void {
  document.documentElement.dataset['icons'] = set;
}

function applyDisplayColors(c: DisplayColors): void {
  // Write to `--pmd-user-color-*`, NOT `--pmd-color-*`. style.css
  // resolves the effective `--pmd-color-*` from this user value plus
  // the theme layer (light → user color; dark chrome → built-in light
  // blue/green; dark document → user color unless apply-to-doc is on).
  // Writing `--pmd-color-*` directly would pin it past the theme and
  // make the dark-mode values dead. See the `--pmd-color-analytic`
  // cascade in style.css.
  for (const key of DISPLAY_COLOR_KEYS) {
    document.documentElement.style.setProperty(`--pmd-user-color-${key}`, c[key]);
  }
}

/** Apply the user's per-token color overrides as inline styles
 *  on documentElement. Inline style has the highest specificity,
 *  so an entry in `customColorOverrides` wins over the :root
 *  defaults AND over any future preset that sets the same
 *  variable via a body class. Tokens missing from the overrides
 *  blob get `removeProperty` so the cascade fallback kicks back
 *  in (cleanly restoring whichever preset / default applies). */
function applyCustomColorOverrides(
  overrides: Record<string, string>,
  knownTokens: readonly string[],
): void {
  const docEl = document.documentElement;
  for (const token of knownTokens) {
    if (Object.prototype.hasOwnProperty.call(overrides, token)) {
      docEl.style.setProperty('--' + token, overrides[token]!);
    } else {
      docEl.style.removeProperty('--' + token);
    }
  }
}

/** Apply the highlight + shading display-override settings.
 *  Toggles two body classes that the CSS rules in style.css gate
 *  on, and pushes the LAST slot's color into a CSS variable as
 *  the catch-all for source colors not in the ranked top-(N-1).
 *  With slots.length === 1, the entire override collapses to
 *  that single color (no ranking needed). The
 *  highlight-frequency plugin handles the per-color top-N-1
 *  rules via a dynamic stylesheet — see
 *  src/editor/highlight-frequency-plugin.ts. */
function applyHighlightShadingOverride(
  highlightOn: boolean,
  highlightSlots: string[],
  shadingOn: boolean,
  shadingSlots: string[],
): void {
  document.body.classList.toggle('pmd-override-highlight', highlightOn);
  document.body.classList.toggle('pmd-override-shading', shadingOn);
  // Catch-all variables: read by the static CSS rule. Last slot
  // doubles as the "everything not in top-(N-1)" bucket.
  document.documentElement.style.setProperty(
    '--pmd-c-override-highlight',
    highlightSlots[highlightSlots.length - 1] ?? '#ffff00',
  );
  document.documentElement.style.setProperty(
    '--pmd-c-override-shading',
    shadingSlots[shadingSlots.length - 1] ?? '#d2d2d2',
  );
}

/** CSS generic font categories — always available, picked by the
 *  browser per system. Don't quote these; quotes would turn them into
 *  literal font names that don't exist. */
const GENERIC_FONT_KEYWORDS = new Set([
  'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui',
]);

function applyBodyFont(font: string): void {
  // Set font-family as an inline style directly. Quoted form for named
  // fonts (handles spaces and avoids ambiguity with CSS keywords);
  // unquoted form for generic categories. Inline style on #editor wins
  // over the stylesheet rule and inherits to all descendants.
  const head = GENERIC_FONT_KEYWORDS.has(font) ? font : `"${font}"`;
  const value = `${head}, 'Helvetica Neue', sans-serif`;
  editorEl.style.fontFamily = value;
  // Mirror to a CSS custom property on documentElement so the multi-
  // pane shell's editor surfaces (not descendants of #editor) can pick
  // up the body font via `font-family: var(--pmd-body-font)`.
  document.documentElement.style.setProperty('--pmd-body-font', value);
}

/** Apply the user's "Interface font" preference. Sets
 *  `--pmd-ui-font` on documentElement to the chosen family with a
 *  sans-serif fallback; an empty string clears the inline override
 *  so the stylesheet's `:root { --pmd-ui-font: <system stack> }`
 *  default kicks back in. */
function applyUiFont(font: string): void {
  const trimmed = font.trim();
  if (!trimmed) {
    document.documentElement.style.removeProperty('--pmd-ui-font');
    return;
  }
  const head = GENERIC_FONT_KEYWORDS.has(trimmed) ? trimmed : `"${trimmed}"`;
  document.documentElement.style.setProperty(
    '--pmd-ui-font',
    `${head}, sans-serif`,
  );
}

function applyLineHeight(_multiplier: number): void {
  // Sets each of the six per-paragraph-type line-height variables
  // from its corresponding setting, so every knob in the Settings
  // dialog flows through to the editor surface. Set on BOTH #editor
  // (single-doc) and documentElement (so the multi-pane shell's
  // editors inherit them).
  const s = settings.all();
  const pairs: [string, string][] = [
    ['--pmd-line-height', String(s.lineHeight)],
    ['--pmd-line-height-cite', String(s.lineHeightCite)],
    ['--pmd-line-height-tag', String(s.lineHeightTag)],
    ['--pmd-line-height-analytic', String(s.lineHeightAnalytic)],
    ['--pmd-line-height-heading', String(s.lineHeightHeading)],
    ['--pmd-line-height-undertag', String(s.lineHeightUndertag)],
  ];
  for (const [k, v] of pairs) {
    editorEl.style.setProperty(k, v);
    document.documentElement.style.setProperty(k, v);
  }
}

/** Push each per-style paragraph-spacing knob to its CSS variable
 *  (`--pmd-para-<style>-before` / `-after`, in pt). The `.pmd-*` margin
 *  rules read these, so the override flows straight to the editor and the
 *  multi-pane shell. */
function applyParagraphSpacing(): void {
  const s = settings.get('displayParagraphSpacing');
  for (const key of PARAGRAPH_SPACING_KEYS) {
    // 'pocketBefore' → '--pmd-para-pocket-before'
    const cssName = `--pmd-para-${key.replace(/(Before|After)$/, (m) => `-${m.toLowerCase()}`)}`;
    const value = `${s[key]}pt`;
    editorEl.style.setProperty(cssName, value);
    document.documentElement.style.setProperty(cssName, value);
  }
}

// Track the last applied ribbon-key override map so the settings
// subscriber can detect changes by reference and reconfigure the
// view's plugin stack only when bindings actually moved. We start
// with whatever the store has at boot — first subscriber call won't
// see a diff and won't reconfigure (the freshly-built view already
// has the current bindings baked in).
let lastRibbonOverrides = settings.get('ribbonKeyOverrides');
let lastKeyboardMacros = settings.get('keyboardMacros');
// Read-mode state is applied at boot (below) and on doc mount; the
// subscriber only re-applies it when it ACTUALLY changes. Tracked
// because `applyReadMode` dispatches a transaction that makes the
// read-mode plugin re-walk the doc to rebuild its hiding decorations —
// O(doc), so re-running it on every unrelated settings change would
// make every settings change lag on big docs.
let lastReadMode = settings.get('readMode');
let lastReadModeBorders = settings.get('hideEmphasisBordersInReadMode');
let lastReadModeParaIntegrity = settings.get('readModeParagraphIntegrity');
let lastReadModeKeepCite = settings.get('readModeKeepEntireCite');
let lastReadModeBoldCites = settings.get('readModeBoldCites');
let lastReadModeShowUndertags = settings.get('readModeShowUndertags');
let lastReadModeShowBackground = settings.get('readModeShowBackground');
let lastMarkUnread = settings.get('markUnreadAfterMarker');
let lastNumberingDisplay = numberingDisplaySig();

/** Show/hide the chrome's optional clusters per their (default-off) settings:
 *  the dropzone pill and the Quick Cards button stack. Called from the settings
 *  subscriber AND once at boot — `settings.subscribe` does NOT fire on
 *  registration, so without the boot call the default-hidden state wouldn't take
 *  effect until the setting was next changed. */
function applyPillVisibility(): void {
  document.documentElement.classList.toggle(
    'pmd-dropzone-pill-hidden',
    !settings.get('showDropzonePill'),
  );
  document.documentElement.classList.toggle(
    'pmd-quickcards-hidden',
    !settings.get('showQuickCardButtons'),
  );
  // The general word-processor buttons (undo / redo, bold / italic /
  // underline / strikethrough / super- / subscript, Table, image, and the
  // numbering cluster) show by default and hide when this setting is off. The
  // class carries `!important` so it wins over the shrink waterfall.
  const extraFormatting = settings.get('showExtraFormattingButtons');
  document.documentElement.classList.toggle('pmd-extra-format-hidden', !extraFormatting);
  // The numbering cluster also has its own switch; it only shows with both on.
  document.documentElement.classList.toggle(
    'pmd-numbering-hidden',
    !extraFormatting || !settings.get('showNumberingButtons'),
  );
  // The bottom scroll runway is gated on the WHOLE tray, not just the dropzone:
  // the send/receive pills (shown when pairing is enabled) occupy the same
  // bottom-left band, so the last line must clear them too. Applies in both
  // single-pane (#editor) and multi-pane (the anchored pane) — see the
  // `html.pmd-pill-tray-active … padding-bottom` rules in style.css.
  document.documentElement.classList.toggle(
    'pmd-pill-tray-active',
    settings.get('showDropzonePill') || settings.get('pairingEnabled'),
  );
}

// Apply read-mode visual state and editing lockdown whenever the
// setting changes (and once now to handle the persisted value).
settings.subscribe((s) => {
  applyTheme(s.theme, s.docTheme);
  applyIconSet(s.iconSet);
  applyReduceMotion(s.reduceMotion);
  applyColorVision(s.colorVisionFriendly);
  applyAnnotationShapes(s.annotationShapes);
  applyDistinguishShading(s.distinguishShading);
  applyNavAnalyticItalics(s.navAnalyticItalics);
  applyUnboldCites(s.unboldCites);
  applyTimerPosition(s.timerPosition);
  applyCursorBlink(s.disableCursorBlink);
  // Multi-doc owns read mode per-pane: `settings.readMode` stays false
  // there even while a pane is reading, so routing a display-preference
  // change through `applyReadMode(s.readMode)` would dispatch
  // toggle-OFF into the focused pane's view — stripping its hide
  // decorations while the pane element keeps `pmd-read-mode`, i.e. read
  // mode showing every word of every card. The shell's own subscriber
  // re-stamps these classes per pane instead.
  singleFileBadge?.refresh(); // read mode on/off freezes / releases it
  if (
    !multiDocActive &&
    (s.readMode !== lastReadMode ||
      s.hideEmphasisBordersInReadMode !== lastReadModeBorders ||
      s.readModeParagraphIntegrity !== lastReadModeParaIntegrity ||
      s.readModeKeepEntireCite !== lastReadModeKeepCite ||
      s.readModeBoldCites !== lastReadModeBoldCites ||
      s.readModeShowUndertags !== lastReadModeShowUndertags ||
      s.readModeShowBackground !== lastReadModeShowBackground)
  ) {
    lastReadMode = s.readMode;
    lastReadModeBorders = s.hideEmphasisBordersInReadMode;
    lastReadModeParaIntegrity = s.readModeParagraphIntegrity;
    lastReadModeKeepCite = s.readModeKeepEntireCite;
    lastReadModeBoldCites = s.readModeBoldCites;
    lastReadModeShowUndertags = s.readModeShowUndertags;
    lastReadModeShowBackground = s.readModeShowBackground;
    // (applyReadMode re-sends the toggle, which rebuilds the plugin's
    // decoration set — how a keep-entire-cite flip reaches the text.)
    applyReadMode(s.readMode);
  }
  // Nudge the mark-unread plugin to rebuild when its toggle flips (diff-gated
  // because the rebuild is O(doc); the plugin re-reads the setting itself).
  if (s.markUnreadAfterMarker !== lastMarkUnread) {
    lastMarkUnread = s.markUnreadAfterMarker;
    if (view) view.dispatch(view.state.tr.setMeta(MARK_UNREAD_TOGGLE, true));
  }
  // Card-numbering display changed (on/off, format, or indent): rebuild the
  // numbering decorations. The on/off gate is read live in the plugin's
  // decorations prop; format/indent bake into the set, so force a rebuild.
  const numberingSig = numberingDisplaySig();
  if (numberingSig !== lastNumberingDisplay) {
    lastNumberingDisplay = numberingSig;
    if (view) view.dispatch(view.state.tr.setMeta(NUMBERING_REFRESH, true));
  }
  applyNavPaneVisible(s.navPaneVisible);
  applyFormatNavPaneByType(s.formatNavPaneByType);
  applyNavFontScale(s.navFontScalePct);
  // Body zoom is NOT re-applied on settings change — it's per-editor and
  // transient, and `defaultZoomPct` only governs what NEW editors open at,
  // never re-zooms an already-open one. Chrome scale stays a synced global.
  applyChromeScale(s.chromeScalePct);
  applyDisplaySizes(s.displaySizes);
  applyDisplayTypography(s.displayTypography);
  applyUnderlineFollowsFontColor(s.underlineFollowsFontColor);
  applyStyleAlignments(s.styleAlignments);
  applyMaxTextWidth(s.maxTextWidthPx, s.maxTextWidthAlign);
  applyDisplayColors(s.displayColors);
  applyHighlightShadingOverride(
    s.overrideHighlightColor,
    s.overrideHighlightSlots,
    s.overrideShadingColor,
    s.overrideShadingSlots,
  );
  applyCustomColorOverrides(
    s.customColorOverrides,
    CUSTOM_OVERRIDE_TOKEN_NAMES,
  );
  applyBodyFont(s.bodyFont);
  applyUiFont(s.uiFont);
  applyAskAiButtonVisibility(s.aiFeaturesEnabled);
  refreshFlashcardDueDot(); // the due-dot setting may have toggled
  renderCustomRibbonButtons(); // the custom-button config may have changed
  reapplyAllRibbonTooltips();
  pushNativeMenuBindings();
  applyPillVisibility();
  // Reposition the pill when it's toggled on (toggling doesn't resize
  // #app, so the ResizeObserver won't fire). rAF lets the display change
  // apply first. The editor's scroll runway is pure CSS (the editable's
  // padding-bottom, gated on the pill-hidden class), so it self-tracks.
  requestAnimationFrame(positionDropzone);
  applyLineHeight(s.lineHeight);
  applyParagraphSpacing();
  applyFormattingPanel(s.formattingPanelMode, s.formattingPanelPreview, s.showCharacterStyles);
  // Button states must re-sync when the panel is re-shown (the hidden mode
  // skips their computation entirely — see refreshFormattingPanelButtonStates).
  refreshFormattingPanelButtonStates();
  syncParagraphIntegrityBtn();
  syncNumberingButtons();
  // A settings change never edits the document, so the whole-doc word
  // count can't have changed — reuse the cached count (re-formatting the
  // read-time strings with the current readers) instead of re-walking the
  // whole doc on every toggle. `selectionOnly` is the "doc unchanged,
  // reuse the cache" path (it still counts a live selection, which is
  // O(range) and cheap).
  refreshWordCount({ selectionOnly: true });
  // Last workspace turned on mid-session: report this window's doc now
  // (the report hook is memoized and would otherwise wait for a change).
  if (s.lastWorkspaceEnabled !== lastWorkspaceEnabledSeen) {
    lastWorkspaceEnabledSeen = s.lastWorkspaceEnabled;
    lastReportedWorkspaceKey = '';
    reportSingleDocWorkspace();
  }
  refreshFontSizeDisplay();
  refreshCursorColorDisplay();
  if (s.customStyles !== lastCustomStyles) syncCustomStyleCommands();
  if (
    s.ribbonKeyOverrides !== lastRibbonOverrides ||
    s.keyboardMacros !== lastKeyboardMacros
  ) {
    lastRibbonOverrides = s.ribbonKeyOverrides;
    lastKeyboardMacros = s.keyboardMacros;
    if (view) {
      // Focused doc's uid so a reconfigure keeps the collab binding only when
      // the focused view is the session owner (multi-pane fusion guard).
      view.updateState(
        view.state.reconfigure({ plugins: buildEditorPlugins(activeDocIdentity().sessionUid) }),
      );
    }
  }
  // Editor spellcheck is handled by the viewport-spellcheck plugin,
  // which subscribes to `editorSpellcheck` itself — nothing to do here.
  // Nav-rail drag, zoom, display-size changes — anything that can
  // move the editor's available width — re-sync the card-intrinsic
  // CSS variable so skipped (content-visibility) cards stay the
  // right width.
  notifyEditorLayoutChanged();
});

/** ResizeObserver-driven progressive ribbon hiding. Watches the
 *  ribbon's intrinsic content width (`scrollWidth`) against its
 *  available width (`clientWidth`); when content overflows, hides
 *  the next panel in the priority list (least-essential first).
 *  When the ribbon grows, optimistically un-hides one panel and
 *  checks for overflow; if it fits, leaves it visible; otherwise
 *  hides it again. Converges in O(panel count) iterations.
 *
 *  Measured, not media-queried: panels hide only when they
 *  LITERALLY don't fit, at any chrome scale / OS font size /
 *  visible-panel-mix combination. */
function initRibbonResizer(): void {
  const ribbon = document.getElementById('ribbon');
  if (!ribbon) return;
  // Hide order from "least essential" to "most essential".
  // Each entry is the set of element IDs to hide/show together.
  // Adding a new group? Just append to this list.
  const panelIds: string[][] = [
    ['comments-ops-panel'],      // (0) Comments / note / flashcard / AI
                                 //     buttons — hidden FIRST, before
                                 //     the character styles below.
    ['cite-panel'],              // (a) Character styles
    ['formatting-panel'],        // (b) Structural styles
    ['numbering-panel'],         // (c) Card numbering cluster — hide THIRD
    ['custom-ribbon-panel'],     // (d) User custom buttons
    ['undo-redo-stack',          // (d) Extra formatting group: undo / redo,
     'text-marks-panel',         //     bold / italic / underline / strike /
     'format-menu-panel'],       //     sup / sub, then Table / image.
    ['doc-ops-panel'],           // (e) Paragraph integrity
    ['color-panel'],             // (g) Highlight / shading / font color
                                 //     / font-size input + picker.
    ['open-btn', 'new-btn',      // (i) File ops: open, new, save,
     'export-btn', 'autosave-btn'], //     autosave-toggle.
    ['view-ops-panel'],          // (j) Read mode + nav-pane toggle.
    ['settings-btn',             // (k) Settings + keyboard-shortcuts
     'reference-btn'],           //     reference. Genuinely last —
                                 //     reaching them requires user
                                 //     intent and they don't compete
                                 //     for ribbon real estate during
                                 //     normal editing.
  ];
  let hideCount = 0;
  function setVisible(idx: number, visible: boolean): void {
    for (const id of panelIds[idx]!) {
      const el = document.getElementById(id);
      if (el) el.style.display = visible ? '' : 'none';
    }
  }
  // Reserve a small buffer between the rightmost visible panel
  // (in `.ribbon-left`) and the pinned-right elements (in
  // `.ribbon-right`, e.g. timer toggle). Without the buffer the
  // rightmost panel button can sit flush against the timer button
  // just before the next panel hides. The buffer matches the
  // column-gap inside a panel — same spacing intra-panel buttons
  // get from each other — so the visual rhythm reads as the same
  // unit on both sides.
  //
  // Can't piggyback on `scrollWidth > clientWidth + 1` for this:
  // `.ribbon-center` is `flex: 1 1 auto`, so when the ribbon
  // isn't actually overflowing, the center grows to fill remaining
  // space and `scrollWidth === clientWidth`. Subtracting a buffer
  // from `clientWidth` in that predicate would fire the overflow
  // trigger unconditionally and hide every panel. Instead, measure
  // the actual visual gap between `.ribbon-left`'s right edge and
  // `.ribbon-right`'s left edge, minus any visible center content
  // (doc-name chip) — that's the real free space and shrinks
  // monotonically as panels are added back.
  function measureIntraPanelGap(): number {
    for (const id of ['cite-panel', 'formatting-panel', 'color-panel']) {
      const el = document.getElementById(id);
      if (!el) continue;
      const cs = getComputedStyle(el);
      const raw = cs.columnGap === 'normal' ? cs.gap : cs.columnGap;
      const n = parseFloat(raw);
      if (Number.isFinite(n) && n > 0) return n;
    }
    return 4;
  }
  const overflowBuffer = measureIntraPanelGap();
  const leftSection = ribbon.querySelector<HTMLElement>('.ribbon-left');
  const rightSection = ribbon.querySelector<HTMLElement>('.ribbon-right');
  const centerSection = ribbon.querySelector<HTMLElement>('.ribbon-center');
  const isOverflowing = (): boolean => {
    if (!leftSection || !rightSection) {
      // Structure not present (shouldn't happen, but defensive):
      // fall back to the old true-overflow check.
      return ribbon.scrollWidth > ribbon.clientWidth + 1;
    }
    const leftRight = leftSection.getBoundingClientRect().right;
    const rightLeft = rightSection.getBoundingClientRect().left;
    let centerWidth = 0;
    if (centerSection) {
      for (const child of Array.from(centerSection.children)) {
        centerWidth += (child as HTMLElement).getBoundingClientRect().width;
      }
    }
    // The timer panel sits in the gap between the two sections, so it
    // takes room from it (when it's shown there rather than far right) —
    // its margins too: counting them as free space let a margin wider than
    // the buffer hide a real overflow, pushing the right-hand buttons off
    // the window with nothing hidden.
    const timerEl = document.getElementById('timer-panel');
    if (timerEl && timerEl.offsetWidth > 0) {
      const r = timerEl.getBoundingClientRect();
      if (r.left >= leftRight - 1 && r.right <= rightLeft + 1) {
        const cs = getComputedStyle(timerEl);
        centerWidth +=
          r.width + (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.marginRight) || 0);
      }
    }
    if (rightLeft - leftRight - centerWidth < overflowBuffer) return true;
    // Backstop: whatever the gap arithmetic says, content wider than the
    // ribbon is overflowing (e.g. the timer far left, outside the gap).
    return ribbon.scrollWidth > ribbon.clientWidth + 1;
  };
  let reflowing = false;
  function reflow(): void {
    if (reflowing) return;
    reflowing = true;
    try {
      // Hide more panels until the ribbon fits.
      while (hideCount < panelIds.length && isOverflowing()) {
        setVisible(hideCount, false);
        hideCount++;
      }
      // Try to bring panels back when there's room.
      while (hideCount > 0) {
        setVisible(hideCount - 1, true);
        if (isOverflowing()) {
          setVisible(hideCount - 1, false);
          break;
        }
        hideCount--;
      }
    } finally {
      reflowing = false;
    }
  }
  const observer = new ResizeObserver(reflow);
  observer.observe(ribbon);
  // ALSO observe the elements whose visibility can change while
  // the ribbon's own width stays constant (window-driven). When
  // the user toggles the timer panel or the doc-name chip, the
  // ribbon's `scrollWidth` jumps but `clientWidth` doesn't, so a
  // ribbon-only observer never fires. Observing these specific
  // elements catches the show / hide → 0 ↔ N transition and
  // re-runs the cascade.
  for (const id of ['timer-panel', 'custom-ribbon-panel', 'numbering-panel', 'format-menu-panel', 'text-marks-panel', 'undo-redo-stack']) {
    const el = document.getElementById(id);
    if (el) observer.observe(el);
  }
  reflow();
}
initRibbonResizer();

// --------------------------------- Ribbon right-click: name this window

/** Local context-menu plumbing for the ribbon's "name this window"
 *  right-click menu — mirrors the pattern nav-panel.ts uses for its own
 *  heading context menu: a private item type + open/close state here,
 *  built on the shared `positionFloatingMenu` / `registerOpenContextMenu`
 *  / `clearOpenContextMenu` primitives rather than a new abstraction. */
interface RibbonContextMenuItem {
  label: string;
  action: () => void;
  disabled?: boolean;
  title?: string;
}
let openRibbonContextMenuEl: HTMLElement | null = null;

function closeRibbonContextMenu(): void {
  if (openRibbonContextMenuEl) {
    openRibbonContextMenuEl.remove();
    openRibbonContextMenuEl = null;
    window.removeEventListener('mousedown', maybeCloseRibbonContextMenu, { capture: true });
    window.removeEventListener('keydown', maybeCloseRibbonContextMenu, { capture: true });
  }
  clearOpenContextMenu(closeRibbonContextMenu);
}

function maybeCloseRibbonContextMenu(e: MouseEvent | KeyboardEvent): void {
  if (e instanceof KeyboardEvent) {
    if (e.key === 'Escape') closeRibbonContextMenu();
    return;
  }
  if (!openRibbonContextMenuEl) return;
  if (!openRibbonContextMenuEl.contains(e.target as Node)) {
    closeRibbonContextMenu();
  }
}

async function renameWindowPrompt(): Promise<void> {
  const result = await promptForText({
    message: currentWindowName ? 'Rename this window' : 'Name this window',
    initial: currentWindowName ?? '',
    placeholder: 'e.g. Research, Speech Doc',
    okLabel: currentWindowName ? 'Rename' : 'Name',
  });
  if (result === null) return;
  const trimmed = result.trim();
  await setWindowName(trimmed || null);
}

/** Save Current Layout (ribbon right-click menu, and the Save Workspace command):
 *  remember every window that is open now, so the Home screen lists it, always,
 *  under Last workspace. Saving again replaces it. */
function saveCurrentLayout(): void {
  if (!getElectronHost()) {
    showToast('Saving a layout requires the desktop edition.');
    return;
  }
  if (!settings.get('lastWorkspaceEnabled')) {
    showToast(LAST_WORKSPACE_OFF_MESSAGE);
    return;
  }
  const saved = saveLayoutNow();
  if (!saved) {
    showToast('Nothing to save — no saved documents are open.');
    return;
  }
  const w = saved.windows.length;
  const d = saved.docs.length;
  showToast(`Layout saved: ${w} ${w === 1 ? 'window' : 'windows'}, ${d} ${d === 1 ? 'document' : 'documents'}.`, {
    detail: 'It stays on the Home screen under Last workspace.',
  });
}

function openRibbonContextMenu(x: number, y: number): void {
  closeRibbonContextMenu();

  const saveLayoutItem: RibbonContextMenuItem = {
    label: 'Save Current Layout',
    title: 'Keep every open window and its documents on the Home screen, under Last workspace',
    action: () => saveCurrentLayout(),
  };
  const items: RibbonContextMenuItem[] = currentWindowName
    ? [
        { label: 'Rename Window…', action: () => { void renameWindowPrompt(); } },
        { label: 'Clear Window Name', action: () => { void setWindowName(null); } },
        saveLayoutItem,
      ]
    : [{ label: 'Name This Window…', action: () => { void renameWindowPrompt(); } }, saveLayoutItem];

  const menu = document.createElement('div');
  menu.className = 'pmd-nav-context-menu';
  for (const item of items) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pmd-nav-context-item';
    btn.textContent = item.label;
    if (item.title) btn.title = item.title;
    if (item.disabled) {
      btn.disabled = true;
    } else {
      btn.addEventListener('click', () => {
        item.action();
        closeRibbonContextMenu();
      });
    }
    menu.appendChild(btn);
  }

  document.body.appendChild(menu);
  positionFloatingMenu(menu, x, y);

  openRibbonContextMenuEl = menu;
  registerOpenContextMenu(closeRibbonContextMenu);
  setTimeout(() => {
    window.addEventListener('mousedown', maybeCloseRibbonContextMenu, { capture: true });
    window.addEventListener('keydown', maybeCloseRibbonContextMenu, { capture: true });
  });
}

/** Wires the ribbon's right-click → name/rename-window menu. Electron
 *  only — window naming persists via IPC to the main process (see
 *  `setWindowName`), which the browser host has nothing equivalent to.
 *  Skips opening when the click already landed on a more specific
 *  contextmenu handler (e.g. a formatting-panel button's "select all of
 *  style" menu) that called `preventDefault` itself. */
function initRibbonRenameMenu(): void {
  if (getHost().kind !== 'electron') return;
  const ribbon = document.getElementById('ribbon');
  if (!ribbon) return;
  ribbon.addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented) return;
    e.preventDefault();
    openRibbonContextMenu(e.clientX, e.clientY);
  });
}
initRibbonRenameMenu();

applyTheme(settings.get('theme'), settings.get('docTheme'));
applyIconSet(settings.get('iconSet'));
applyReduceMotion(settings.get('reduceMotion'));
applyColorVision(settings.get('colorVisionFriendly'));
applyAnnotationShapes(settings.get('annotationShapes'));
applyDistinguishShading(settings.get('distinguishShading'));
applyNavAnalyticItalics(settings.get('navAnalyticItalics'));
applyUnboldCites(settings.get('unboldCites'));
applyTimerPosition(settings.get('timerPosition'));
applyPillVisibility(); // default-off dropzone pill + quick-card cluster, at boot
// Build the timer panel + button bindings. Visibility is gated
// on `timerVisible` (transient per-window setting); the panel
// stays hidden in the DOM until the user toggles ⏱ in the
// ribbon.
mountTimerUI();
const paceTarget = (): { view: EditorView; useLay: boolean } | null => {
  const speech = getSpeechDocResolver().getSpeechView();
  const target = speech ?? view;
  if (!target) return null;
  // Three-pane keeps the lay toggle per document (the pane footer's readout),
  // so ask the pane that owns this view; the single-doc flag is only ever
  // flipped in one-document windows.
  const useLay =
    multiDocActive && multiDocLaySpeakingForView ? multiDocLaySpeakingForView(target) : laySpeakingOn;
  return { view: target, useLay };
};
mountTimerPace(paceTarget);
mountPaceMarker(paceTarget);
mountAutoScrollTimerLink();
mountAutoScrollSpeedPopup();
// The bottom bar's "Left" readout moves under the ribbon timer (and back)
// as the timer is shown, hidden or popped out.
subscribeTimer(() => {
  if (settings.get('paceGuides')) refreshWordCount({ selectionOnly: true });
});
// Audible timer alerts — this window competes for the shared audio-
// owner lock (the pop-out wins while it exists). No-op while the
// setting is off.
initTimerAudio();
// Undo / redo ribbon stack (part of the extra formatting group; visibility
// via html.pmd-extra-format-hidden in applyPillVisibility). Operates on
// the focused pane's view; mousedown is swallowed so the click keeps
// the editor's selection and focus.
for (const [btnId, cmd] of [
  ['undo-btn', undo],
  ['redo-btn', redo],
] as const) {
  const btn = document.getElementById(btnId);
  if (!btn) continue;
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  btn.addEventListener('click', () => {
    if (!view) return;
    cmd(view.state, view.dispatch.bind(view));
    view.focus();
  });
}

const timerToggleBtn = document.getElementById('timer-toggle-btn') as HTMLButtonElement | null;
if (timerToggleBtn) {
  function refreshTimerToggle(): void {
    const on = getTimerStateNow().visible;
    timerToggleBtn!.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  refreshTimerToggle();
  // Subscribe to TIMER state, not settings — visibility is part
  // of the shared timer state so it broadcasts across windows.
  subscribeTimer(refreshTimerToggle);
  timerToggleBtn.addEventListener('click', () => {
    setTimerVisible(!getTimerStateNow().visible);
  });
}

// Register every top-level ribbon button with the tooltip
// controller. Formatting / cite panel buttons were already
// registered earlier (in the formattingPanelBtnRefs loop). For
// buttons whose tooltip is state-aware (autosave shows different
// text when on / off), the corresponding state-update callback
// re-pokes the controller below so the new text flows through
// the current ribbonTooltipMode.
{
  const byId = (id: string): HTMLElement | null => document.getElementById(id);
  const button = (
    id: string,
    commandId: Parameters<typeof registerRibbonTooltip>[0]['commandId'],
    label?: string,
  ): void => {
    const el = byId(id);
    if (el) registerRibbonTooltip({ el, commandId, label });
  };
  button('open-btn', 'openFile');
  button('new-btn', 'newDocument');
  button('home-btn', 'goHome', 'Home');
  button('export-btn', 'save');
  button('settings-btn', 'openSettings');
  button('reference-btn', 'openShortcutsReference');
  button('read-mode-btn', 'toggleReadMode');
  button('auto-scroll-btn', 'toggleAutoScroll');
  button('reader-view-btn', 'toggleReaderView');
  button('nav-pane-toggle-btn', 'toggleNavPane');
  button('comments-toggle-btn', 'toggleCommentsVisible');
  button('add-comment-btn', 'addCommentToSelection');
  button('create-flashcard-btn', 'createFlashcard', 'Create flashcard from selection');
  button('manage-flashcards-btn', 'manageFlashcards', 'Manage flashcards');
  button('ask-ai-btn', 'aiAskAboutSelection', 'Ask AI about selection');
  button('highlight-btn', 'applyHighlight');
  button('highlight-picker-btn', 'openHighlightPicker', 'Highlight color');
  button('shading-btn', 'applyShading');
  button('shading-picker-btn', 'openShadingPicker', 'Background color');
  button('fontcolor-btn', 'applyFontColor');
  button('fontcolor-picker-btn', 'openFontColorPicker', 'Font color');
  button('font-size-picker-btn', 'openFontSizePicker', 'Font size');
  button('doc-menu-btn', 'openDocToolsMenu', 'Document utilities');
  button('card-menu-btn', 'openCardToolsMenu', 'Card utilities');
  button('table-menu-btn', 'openTableMenu', 'Table operations');
  button('image-btn', 'insertImage');
  button('undo-btn', 'undo');
  button('redo-btn', 'redo');
  button('bold-btn', 'toggleBold');
  button('italic-btn', 'toggleItalic');
  button('plain-underline-btn', 'applyUnderline');
  button('superscript-btn', 'toggleSuperscript');
  button('subscript-btn', 'toggleSubscript');
  button('strikethrough-btn', 'toggleStrikethrough');
  button('paragraph-integrity-btn', 'toggleParagraphIntegrity');
  button('num-role-btn', 'toggleNumberRole');
  button('num-sub-role-btn', 'toggleSubRole');
  button('num-restart-btn', 'toggleNumRestart');
  const numVisEl = byId('num-visibility-btn');
  if (numVisEl) registerRibbonTooltip({ el: numVisEl, label: 'Show or hide card numbering' });
  button(
    'plain-paste-toggle-btn',
    'pasteAsText',
    'Paste the clipboard as unformatted text',
  );
  button('new-speech-btn', 'newSpeechDocument');
  button('mark-active-as-speech-btn', 'markActiveAsSpeech');
  button('send-to-speech-cursor-btn', 'sendToSpeechAtCursor');
  button('send-to-speech-end-btn', 'sendToSpeechAtEnd');
  // Targets without a ribbon-command id — pass a label only.
  // Title appears in `tooltip` and `both` modes; absent in
  // `shortcut` (no shortcut to show) and `none`.
  const timerEl = byId('timer-toggle-btn');
  if (timerEl) registerRibbonTooltip({ el: timerEl, label: 'Show / hide the timer panel' });
  // Autosave is state-aware — start from whatever the HTML
  // initial-paint title is; the state-update site below
  // re-registers with the live state-derived text.
  const autosaveEl = byId('autosave-btn');
  if (autosaveEl) registerRibbonTooltip({ el: autosaveEl, label: autosaveEl.title || 'Autosave' });
}

applyReadMode(settings.get('readMode'));
// Open this window's editor at the configured default zoom (transient from here
// — the user can zoom this window independently of others, and it resets to the
// default on reload).
liveZoomPct = clampZoom(settings.get('defaultZoomPct'));
applyZoom(liveZoomPct);
applyChromeScale(settings.get('chromeScalePct'));
applyDisplaySizes(settings.get('displaySizes'));
applyDisplayTypography(settings.get('displayTypography'));
applyUnderlineFollowsFontColor(settings.get('underlineFollowsFontColor'));
applyStyleAlignments(settings.get('styleAlignments'));
applyMaxTextWidth(settings.get('maxTextWidthPx'), settings.get('maxTextWidthAlign'));
applyDisplayColors(settings.get('displayColors'));
applyHighlightShadingOverride(
  settings.get('overrideHighlightColor'),
  settings.get('overrideHighlightSlots'),
  settings.get('overrideShadingColor'),
  settings.get('overrideShadingSlots'),
);
applyCustomColorOverrides(
  settings.get('customColorOverrides'),
  CUSTOM_OVERRIDE_TOKEN_NAMES,
);
applyBodyFont(settings.get('bodyFont'));
applyUiFont(settings.get('uiFont'));
applyLineHeight(settings.get('lineHeight'));
applyParagraphSpacing();
applyFormattingPanel(
  settings.get('formattingPanelMode'),
  settings.get('formattingPanelPreview'),
  settings.get('showCharacterStyles'),
);

// Modal screens (Compare, Convert, Learn, Quick Cards…) swallow keys that
// aren't theirs; the Search Everything chord is exempt so the palette opens
// over any of them.
setModalKeyPassThrough((e) => {
  if (!e.ctrlKey && !e.metaKey && !e.altKey) return false;
  return (
    ribbonCommandForKey(ribbonKeyStringFor(e), settings.get('ribbonKeyOverrides')) ===
    'openQuickCardSearch'
  );
});

// Claim browser shortcuts for every ribbon binding. F3 (Find), F5
// (Reload), F7 (Caret Browse), F11 (Fullscreen), Mod-U (View Source),
// and others normally trigger browser UI. We listen in the BUBBLE
// phase (no `{ capture: true }`) so the editor's PM keymap on
// `view.dom` gets first crack at the event — PM bails out via
// `eventBelongsToView` if `event.defaultPrevented` is already set,
// so a capture-phase preventDefault would silently disable our own
// keymap. By the time this handler fires:
//   - If PM matched a binding it already called preventDefault, and
//     we skip (avoids double-firing the command).
//   - If PM didn't match (binding absent OR editor unfocused), we
//     preventDefault to block the browser's built-in action and, if
//     the editor exists, dispatch the matching ribbon command
//     manually.
// We look up the key string against the ribbon registry up-front and
// only preventDefault when it's actually bound — so plain typing,
// Mod-Z, and other PM/browser defaults that we don't claim pass
// through untouched.
// Some keys are un-preventable in some browsers (F11 in Firefox; F5 /
// F12 in some Chromium builds) — a browser limitation the Electron
// build sidesteps entirely.
window.addEventListener('keydown', (e) => {
  if (e.defaultPrevented) return;
  // Cheap early bail for typing: no modifier and not an F-key means
  // it can't be one of ours.
  if (!e.ctrlKey && !e.metaKey && !e.altKey && !/^F\d+$/.test(e.key)) return;
  const keyString = ribbonKeyStringFor(e);
  const cmdId = ribbonCommandForKey(
    keyString,
    settings.get('ribbonKeyOverrides'),
  );
  if (!cmdId) return;
  // A chord typed into a NATIVE text field (find bar, font-size box,
  // tag filter, a dialog input) must not dispatch view commands into
  // the document behind it (2026-07-27 focus audit: Cmd-B while
  // typing in the font-size input bolded the background doc). The
  // ProseMirror editor is contenteditable, not a native field, so
  // editor chords are unaffected; viewless file commands stay
  // available from fields — they act on the app, not the widget. No
  // preventDefault on the skip: the field keeps its native behavior.
  const targetTag = e.target instanceof HTMLElement ? e.target.tagName : '';
  const inNativeField =
    targetTag === 'INPUT' || targetTag === 'TEXTAREA' || targetTag === 'SELECT';
  if (inNativeField && !VIEWLESS_RIBBON_COMMANDS.has(cmdId)) return;
  e.preventDefault();
  // Window placement acts on the OS window, so it needs no document —
  // a bound key works from the home screen and an empty three-pane
  // workspace too. (Native fields were excluded just above, so ⌘←/→
  // in the find bar still move that field's own cursor.)
  if (isWindowPlaceCommandId(cmdId)) {
    ribbonContext.placeWindow(WINDOW_PLACE_COMMANDS[cmdId].request);
    return;
  }
  // A dialog has the user's attention: a document command must not run on
  // the document behind it (Ctrl+B used to bold it, Ctrl+F opened Find
  // there). File-level and Search Everything keys stay available. Say why
  // nothing happened instead of going quiet.
  if (isAnyOverlayOpen() && !VIEWLESS_RIBBON_COMMANDS.has(cmdId)) {
    notifyKeyBlocked(CLOSE_DIALOG_FIRST);
    return;
  }
  // File-level commands (newDocument / openFile / saveAs) and the
  // shortcuts-dialog opener don't need a live view — invoke the
  // ctx side effect directly so the shortcut works even when no
  // pane has a doc open. Other commands still require a view
  // because they read state / dispatch transactions.
  if (VIEWLESS_RIBBON_COMMANDS.has(cmdId)) {
    runViewlessRibbon(cmdId);
    return;
  }
  if (!view) return;
  const cmd = getRibbonCommand(cmdId, ribbonContext);
  cmd(view.state, view.dispatch.bind(view), view);
});

// Mod+A with nothing editable focused (e.g. just alt-tabbed back, no click yet)
// would otherwise select the entire GUI. Capture phase so it runs before the
// editor; a no-op when focus is in the editor or any input, where the native /
// ProseMirror select-all still applies.
document.addEventListener('keydown', suppressGuiSelectAll, true);

/** Ribbon commands whose side effect doesn't read the doc / dispatch
 *  a transaction. Listed here so the global keydown handler can
 *  invoke them without a live view — single-doc startup is
 *  view-ful by the time this fires, but multi-doc with no panes
 *  open hits this path. */
const VIEWLESS_RIBBON_COMMANDS = new Set<AnyCommandId>([
  'newDocument',
  // Search Everything opens on every screen — home, an empty three-pane
  // workspace, a dialog's own text field — and offers a new document for
  // any card picked where there's no open one to insert into.
  'openQuickCardSearch',
  // Settings-only; no doc needed.
  'resetDefaultColors',
  'openFile',
  'saveAs',
  'openShortcutsReference',
  // `newSpeechDocument` creates a fresh doc and routes it through a
  // slot — no source view required. The other three speech
  // commands DO need an active doc (a source for send, or the
  // focused doc for mark) so they stay gated on `view`.
  'newSpeechDocument',
  // Zoom modifies a persisted setting + a CSS variable on
  // documentElement — no doc dispatch required, so it works even
  // when multi-doc has zero panes open.
  'zoomIn',
  'zoomOut',
  'zoomReset',
  // Toggling the nav-pane visibility only flips a transient
  // setting + body class; works without an active doc.
  'toggleNavPane',
  // Home screen overlay — pure UI, no doc needed. Must be view-
  // less so it works in multi-pane with zero panes open.
  'goHome',
  // Quick-card search palette — opens browse-only without a doc, so
  // its Mod-Shift-Space binding must work view-less too.
  'openQuickCardSearch',
  'insertLiveZone',
  'insertSelfLiveZone',
  'insertInDocCopy',
  // Opens the Quick Cards manager overlay — no active doc required.
  'manageQuickCards',
  // Multi-pane workspace commands — fire on the shell, not a
  // doc. View-less so they work even when no slot has a doc.
  'focusSlot1',
  'focusSlot2',
  'focusSlot3',
  'sendDocToSlot1',
  'sendDocToSlot2',
  'sendDocToSlot3',
  'toggleSlotExpand',
  'hideSlot',
  'revealAllSlots',
  'cycleDocNext',
  'cycleDocPrev',
  'closeDocOrWindow',
  // Opens the palette on the window list (or the slot doc switcher) —
  // works from the home screen, and from inside the open palette.
  'switchWindow',
  // Voice toggle flips a session, not a doc — works with no pane focused.
  'toggleVoice',
  'calibrateVoice',
  // Pre-warming the Flow host spawns a process; no doc required.
  'startFlowHost',
  // Collaboration-session lifecycle operates on the app shell (state
  // swap, dialogs, clipboard) — the flows themselves fetch the view.
  'collabStartSession',
  'collabJoinSession',
  'collabCopyShareCode',
  'collabCopyInviteLink',
  'collabInviteStarred',
  'collabEndSession',
  'openDevConsole',
  'showPerformanceStats',
]);

function runViewlessRibbon(id: AnyCommandId): void {
  switch (id) {
    case 'newDocument': ribbonContext.newDocument(); return;
    case 'openFile': ribbonContext.openFile(); return;
    case 'save': ribbonContext.save(); return;
    case 'saveAs': ribbonContext.saveAs(); return;
    case 'toggleAutosave': ribbonContext.toggleAutosave(); return;
    case 'newWindow': ribbonContext.newWindow(); return;
    case 'openShortcutsReference': ribbonContext.openShortcutsReference(); return;
    case 'newSpeechDocument': ribbonContext.newSpeechDocument(); return;
    case 'zoomIn': ribbonContext.zoomIn(); return;
    case 'zoomOut': ribbonContext.zoomOut(); return;
    case 'zoomReset': ribbonContext.zoomReset(); return;
    case 'resetDefaultColors': ribbonContext.resetDefaultColors(); return;
    case 'toggleNavPane': ribbonContext.toggleNavPane(); return;
    case 'goHome': ribbonContext.goHome(); return;
    case 'openQuickCardSearch': ribbonContext.openQuickCardSearch(); return;
    case 'insertLiveZone': ribbonContext.insertLiveZone(); return;
    case 'insertSelfLiveZone': ribbonContext.insertSelfLiveZone(); return;
    case 'insertInDocCopy': ribbonContext.insertInDocCopy(); return;
    case 'manageQuickCards': ribbonContext.manageQuickCards(); return;
    case 'toggleVoice': ribbonContext.toggleVoice(); return;
    case 'calibrateVoice': ribbonContext.calibrateVoice(); return;
    case 'startFlowHost': ribbonContext.startFlowHost(); return;
    case 'collabStartSession': ribbonContext.collabStartSession(); return;
    case 'collabJoinSession': ribbonContext.collabJoinSession(); return;
    case 'collabCopyShareCode': ribbonContext.collabCopyShareCode(); return;
    case 'collabCopyInviteLink': ribbonContext.collabCopyInviteLink(); return;
    case 'collabInviteStarred': ribbonContext.collabInviteStarred(); return;
    case 'openDevConsole': ribbonContext.openDevConsole(); return;
    case 'showPerformanceStats': ribbonContext.showPerformanceStats(); return;
    case 'collabEndSession': ribbonContext.collabEndSession(); return;
    // Multi-pane workspace navigation. Each dispatches into the
    // shell via dynamic import — keeps single-doc bundles free
    // of the shell's deps. All no-op in single-doc mode (the
    // shell module-level state is null until the user enables
    // multi-doc).
    case 'focusSlot1': void runMultiPane('focusSlot', 0); return;
    case 'focusSlot2': void runMultiPane('focusSlot', 1); return;
    case 'focusSlot3': void runMultiPane('focusSlot', 2); return;
    case 'sendDocToSlot1': void runMultiPane('sendDocToSlot', 0); return;
    case 'sendDocToSlot2': void runMultiPane('sendDocToSlot', 1); return;
    case 'sendDocToSlot3': void runMultiPane('sendDocToSlot', 2); return;
    case 'toggleSlotExpand': void runMultiPane('toggleSlotExpand', 0); return;
    case 'hideSlot': void runMultiPane('hideSlot', 0); return;
    case 'revealAllSlots': void runMultiPane('revealAllSlots', 0); return;
    case 'cycleDocNext': void runMultiPaneCycle(1); return;
    case 'switchWindow': ribbonContext.switchWindow(); return;
    case 'cycleDocPrev': void runMultiPaneCycle(-1); return;
    case 'closeDocOrWindow':
      void (async () => {
        const { tryCloseVisibleInFocusedSlot } = await import(
          './multi-pane-shell.js'
        );
        const consumed = await tryCloseVisibleInFocusedSlot();
        if (!consumed) await handleUserCloseRequest();
      })();
      return;
  }
}

/** Dispatch a ribbon command by id, the way the keyboard does:
 *  view-less commands run regardless of focus; the rest go through
 *  `runRibbon` (which no-ops when there's no active view). Used by the
 *  search palette's command source. */
function runRibbonCommandOnState(id: AnyCommandId, state: EditorState): EditorState | null {
  let next: EditorState | null = null;
  getRibbonCommand(id, ribbonContext)(state, (tr) => {
    next = state.apply(tr);
  });
  return next;
}

/** The transaction a ribbon command would dispatch on `state`, or null. The
 *  nav pane's context menu runs Shrink through it over a heading's range. */
function ribbonCommandTransaction(id: AnyCommandId, state: EditorState): Transaction | null {
  let out: Transaction | null = null;
  getRibbonCommand(id, ribbonContext)(state, (tr) => {
    out = tr;
  });
  return out;
}
setNavCommandRunner(ribbonCommandTransaction, (id) => runRibbon(id));
// Doc / Card menu rows show their current key (follows rebinds in Settings).
setShortcutHintResolver((id) => {
  const key = primaryKeyFor(id, settings.get('ribbonKeyOverrides'));
  return key ? formatKeyForDisplay(key) || null : null;
});

function runRibbonCommandById(id: AnyCommandId): void {
  if (VIEWLESS_RIBBON_COMMANDS.has(id)) {
    runViewlessRibbon(id);
    return;
  }
  runRibbon(id);
}

/** Dispatch a multi-pane action by name. Single-doc returns
 *  silently. Encapsulated as a helper so the case bodies in
 *  `runViewlessRibbon` above stay tidy. */
async function runMultiPane(
  action: 'focusSlot' | 'sendDocToSlot' | 'toggleSlotExpand' | 'hideSlot' | 'revealAllSlots',
  slotIdx: 0 | 1 | 2,
): Promise<void> {
  const m = await import('./multi-pane-shell.js');
  switch (action) {
    case 'focusSlot':
      m.focusSlotByIndex(slotIdx);
      return;
    case 'sendDocToSlot':
      m.sendVisibleToSlotByIndex(slotIdx);
      return;
    case 'toggleSlotExpand':
      m.toggleFocusedSlotExpand();
      return;
    case 'hideSlot':
      m.hideFocusedSlot();
      return;
    case 'revealAllSlots':
      m.revealAllSlots();
      return;
  }
}

/** Open Search Everything (centered on the window); browse-only when
 *  there's no active view.
 *  `initialQuery` opens it with a prefix already typed (`w ` = Switch Window). */
function openSearchPalette(initialQuery?: string): void {
  // Opened over the home screen, or over another screen layered on the
  // editor (Compare, Convert, Learn…): the document behind is not one the
  // user is looking at, so a picked card must not land in it. Offer no view,
  // and a card opens as a new document instead (see openSliceInNewDocument).
  const noVisibleDoc = homeScreen.isVisible() || isAnyOverlayOpen() || !view;
  quickCardSearchUI.open({
    view: noVisibleDoc ? null : view,
    runCommand: runRibbonCommandById,
    runCommandOnState: runRibbonCommandOnState,
    openFilePath: openFileByPath,
    // Enables per-header Mod+Enter "transclude" while browsing a file normally.
    docPath: !noVisibleDoc && view ? getViewDocPath(view) : null,
    initialQuery,
    openSliceAsNewDoc: openSliceInNewDocument,
  });
}

/** Search Everything's card pick with no document to insert into: the card
 *  becomes a new, unsaved document. Desktop and installed web app open it in
 *  a new window (like New document does there, and without disturbing
 *  whatever is on screen); a plain browser tab replaces the current document
 *  after the usual unsaved-changes prompt. */
async function openSliceInNewDocument(slice: Slice): Promise<void> {
  const content = rewriteHeadingIds(flattenZonesInSlice(slice)).content;
  let doc: PMNode;
  try {
    doc = schema.topNodeType.createChecked(null, content.append(Fragment.from(schema.nodes['paragraph']!.create())));
  } catch {
    showToast('Couldn’t open that card in a new document.');
    return;
  }
  const bytes = serializeNative(doc);
  // Three-pane: a slot of THIS window, through the same funnel as Open (the
  // slot picker applies), so the card lands beside the work already open.
  if (multiDocActive && multiDocOnFileOpen) {
    await multiDocOnFileOpen({ name: 'Untitled.cmir', bytes, handle: undefined });
    homeScreen.hide();
    return;
  }
  if (getHost().canSpawnWindow) {
    await getHost().spawnWindow({
      filename: 'Untitled.cmir',
      bytes,
      handle: null,
      format: 'cmir',
      uid: null,
      markDirty: true,
    });
    return;
  }
  if (await createNewDocLocally(doc)) {
    homeScreen.hide();
    view?.focus();
  }
}

/** Cycle the focused slot's visible doc forward (+1) / back (-1). Bound by the
 *  rebindable `cycleDocNext` / `cycleDocPrev` commands (unbound by default).
 *  No-op outside multi-pane mode. */
async function runMultiPaneCycle(direction: 1 | -1): Promise<void> {
  const m = await import('./multi-pane-shell.js');
  m.cycleFocusedSlotDoc(direction);
}

// Wire the color panel (split buttons + swatch pickers). Pass a ref
// object so the panel reads the live view through `view.view` even
// when the EditorView gets re-mounted (e.g. on docx import).
colorPanel = wireColorPanel({ get view() { return view; } });

// Paragraph Integrity toggle — clicking flips the setting; the
// settings subscriber below mirrors the live value into the
// aria-pressed attribute so the CSS reflects state.
if (paragraphIntegrityBtn) {
  paragraphIntegrityBtn.addEventListener('mousedown', (e) => e.preventDefault());
  paragraphIntegrityBtn.addEventListener('click', () => {
    settings.set('paragraphIntegrity', !settings.get('paragraphIntegrity'));
  });
}
function syncParagraphIntegrityBtn(): void {
  if (!paragraphIntegrityBtn) return;
  const on = settings.get('paragraphIntegrity');
  paragraphIntegrityBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
}
syncParagraphIntegrityBtn();

// Numbering ribbon cluster: number / substructure / restart run the shared
// ribbon commands (skeleton edits); the fourth button toggles the numbers'
// visibility (`showCardNumbering`). `syncNumberingButtons` keeps the 1./a) faces
// matching the configured format and every button's pressed state matching the
// selection / setting — it's called from the same per-transaction + settings
// hooks as the formatting-panel and paragraph-integrity indicators.
const numRoleBtn = document.getElementById('num-role-btn') as HTMLButtonElement | null;
const numSubRoleBtn = document.getElementById('num-sub-role-btn') as HTMLButtonElement | null;
const numRestartBtn = document.getElementById('num-restart-btn') as HTMLButtonElement | null;
const numVisibilityBtn = document.getElementById('num-visibility-btn') as HTMLButtonElement | null;
// A nav-pane multi-selection of tag/analytic rows scopes the number/sub
// toggles to THOSE cards, as if they were selected in the editor. Routed
// through the active-panel resolver so it follows the focused pane in
// multi-pane mode; single selections return null (the editor caret wins).
registerNavNumberingScope(
  () => activeNavPanelResolver()?.selectedNumberingScope() ?? null,
);
for (const [btn, cmd] of [
  [numRoleBtn, 'toggleNumberRole'],
  [numSubRoleBtn, 'toggleSubRole'],
  [numRestartBtn, 'toggleNumRestart'],
] as const) {
  if (!btn) continue;
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  btn.addEventListener('click', () => runRibbon(cmd));
}
if (numVisibilityBtn) {
  numVisibilityBtn.addEventListener('mousedown', (e) => e.preventDefault());
  numVisibilityBtn.addEventListener('click', () => {
    settings.set('showCardNumbering', !settings.get('showCardNumbering'));
  });
}
/** Last-written numbering button DOM state — these ran per transaction, so
 *  skip the textContent/attribute writes when nothing changed (A-01). */
const numBtnWritten = new Map<HTMLElement, string>();
function writeBtn(el: HTMLElement | null, face: string | null, pressed: boolean): void {
  if (!el) return;
  const key = `${face ?? ''}|${pressed}`;
  if (numBtnWritten.get(el) === key) return;
  numBtnWritten.set(el, key);
  if (face !== null) el.textContent = face;
  el.setAttribute('aria-pressed', pressed ? 'true' : 'false');
}
function syncNumberingButtons(chrome?: SelectionChrome | null): void {
  const faceNumber = numberingSampleGlyph('number');
  const faceSub = numberingSampleGlyph('sub');
  const visOn = settings.get('showCardNumbering');
  // Role / restart reflect the current selection's numbering state.
  if (!view) {
    writeBtn(numRoleBtn, faceNumber, false);
    writeBtn(numSubRoleBtn, faceSub, false);
    writeBtn(numRestartBtn, null, false);
    writeBtn(numVisibilityBtn, null, visOn);
    return;
  }
  const st = numberingSelectionState(
    view.state,
    chrome && !view.state.selection.empty ? chrome.units : undefined,
  );
  writeBtn(numRoleBtn, faceNumber, st.number);
  writeBtn(numSubRoleBtn, faceSub, st.sub);
  writeBtn(numRestartBtn, null, st.restart);
  writeBtn(numVisibilityBtn, null, visOn);
}
syncNumberingButtons();

// Paste Text button — routes through `runRibbon('pasteAsText')`, the same path
// as the F2 keymap: read the clipboard and paste it unformatted (Electron via
// host IPC; browser via the async Clipboard API, gated on this click as the
// user gesture). If a browser read is denied it falls back to arming the paste-
// plugin's flag, and `onArmedChange` mirrors that onto `aria-pressed` so the
// button lights up as the cue to press Ctrl/Cmd+V.
if (plainPasteToggleBtn) {
  plainPasteToggleBtn.addEventListener('mousedown', (e) => e.preventDefault());
  plainPasteToggleBtn.addEventListener('click', () => runRibbon('pasteAsText'));
  // Title is owned by the ribbon-tooltip controller (registered with the
  // `pasteAsText` command id above); it appends the keybinding in `both` /
  // `shortcut` modes. The HTML title is the initial-paint fallback.
}

// ---- Font-size input + dropdown ----

const FONT_SIZE_PRESETS = [4, 6, 8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 22, 24, 26, 28, 32, 36, 48, 72];

function commitFontSizeInput(): void {
  if (!fontSizeInput || !view) return;
  const raw = fontSizeInput.value.trim();
  if (raw === '' || raw === '—') {
    // No-op revert: re-sync from current cursor state.
    refreshFontSizeDisplay();
    return;
  }
  const pt = parseFloat(raw);
  if (!Number.isFinite(pt) || pt <= 0) {
    refreshFontSizeDisplay();
    return;
  }
  // Clamp to OOXML's sane range (1–409pt; 818 half-points is Word's cap).
  const clamped = Math.max(1, Math.min(409, pt));
  setFontSize(clamped, effectivePtForNode)(view.state, view.dispatch.bind(view));
  view.focus();
}

if (fontSizeInput) {
  fontSizeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitFontSizeInput();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      refreshFontSizeDisplay();
      fontSizeInput.blur();
    }
  });
  fontSizeInput.addEventListener('blur', () => {
    commitFontSizeInput();
  });
  // Focus highlights the current value so typing replaces it.
  fontSizeInput.addEventListener('focus', () => {
    fontSizeInput.select();
  });
}

let openFontSizePickerEl: HTMLElement | null = null;
function closeFontSizePicker(): void {
  if (!openFontSizePickerEl) return;
  openFontSizePickerEl.remove();
  openFontSizePickerEl = null;
  fontSizePickerBtn?.setAttribute('aria-expanded', 'false');
}

function openFontSizePicker(): void {
  if (!fontSizePickerBtn) return;
  if (openFontSizePickerEl) {
    closeFontSizePicker();
    return;
  }
  const picker = document.createElement('div');
  picker.className = 'pmd-font-size-picker';
  for (const pt of FONT_SIZE_PRESETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = String(pt);
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      if (view) setFontSize(pt, effectivePtForNode)(view.state, view.dispatch.bind(view));
      closeFontSizePicker();
      view?.focus();
    });
    picker.appendChild(btn);
  }
  document.body.appendChild(picker);
  const rect = fontSizePickerBtn.getBoundingClientRect();
  picker.style.top = `${rect.bottom + 2}px`;
  picker.style.left = `${rect.right - picker.offsetWidth}px`;
  openFontSizePickerEl = picker;
  fontSizePickerBtn.setAttribute('aria-expanded', 'true');

  const onDocPointerDown = (e: PointerEvent) => {
    if (!openFontSizePickerEl) return;
    const t = e.target as Node | null;
    if (t && (openFontSizePickerEl.contains(t) || fontSizePickerBtn.contains(t))) return;
    closeFontSizePicker();
    document.removeEventListener('pointerdown', onDocPointerDown);
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      closeFontSizePicker();
      document.removeEventListener('pointerdown', onDocPointerDown);
      document.removeEventListener('keydown', onKey);
    }
  };
  document.addEventListener('pointerdown', onDocPointerDown);
  document.addEventListener('keydown', onKey);
}

if (fontSizePickerBtn) {
  fontSizePickerBtn.addEventListener('mousedown', (e) => e.preventDefault());
  fontSizePickerBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openFontSizePicker();
  });
}

/** Update the status-bar cursor-color readout. It reports the ACTUAL
 *  stored colors on the run at the cursor, NOT the rendered colors.
 *  Two audiences: (a) the display overrides hide the stored colors, so
 *  the readout reveals what's encoded while an override is on; (b) the
 *  standalone `showCursorColorNames` accessibility toggle — highlight
 *  hues carry meaning in shared files, and this exposes that meaning
 *  as text for users who can't reliably tell the hues apart.
 *  Multi-pane: `view` is the focused pane's view (setActiveView), and
 *  the pane dispatch re-runs setActiveView per focused-pane
 *  transaction, so the readout tracks the caret there too. */
function refreshCursorColorDisplay(): void {
  const namesOn = settings.get('showCursorColorNames');
  const highlightOn = settings.get('overrideHighlightColor') || namesOn;
  const shadingOn = settings.get('overrideShadingColor') || namesOn;
  if (!highlightOn && !shadingOn) {
    cursorColorDisplay.hidden = true;
    return;
  }
  cursorColorDisplay.hidden = false;
  if (!view) {
    cursorColorText.textContent = '—';
    return;
  }
  const sel = view.state.selection;
  const marks = sel.$head.marks();
  let highlightName = '';
  let shadingHex = '';
  for (const m of marks) {
    if (m.type.name === 'highlight') {
      highlightName = String(m.attrs['color'] ?? '');
    } else if (m.type.name === 'shading') {
      shadingHex = String(m.attrs['color'] ?? '');
    }
  }
  const parts: string[] = [];
  if (highlightOn) {
    parts.push(
      `Hl: ${highlightName ? highlightColorLabel(highlightName) : 'none'}`,
    );
  }
  if (shadingOn) {
    parts.push(
      `Sh: ${shadingHex ? shadingColorLabel(shadingHex) : 'none'}`,
    );
  }
  cursorColorText.textContent = parts.join(' · ');
}

/** Is `markName` active across the current selection? Empty selection:
 *  the stored marks (if any) else the marks at the cursor. Range: the
 *  mark is present somewhere in the range. Mirrors prosemirror's standard
 *  `markActive`. */
function isMarkActiveInSelection(state: EditorState, markName: string): boolean {
  const type = state.schema.marks[markName];
  if (!type) return false;
  const sel = state.selection;
  if (sel.empty) {
    return !!type.isInSet(state.storedMarks || sel.$head.marks());
  }
  return state.doc.rangeHasMark(sel.from, sel.to, type);
}

/** Reflect the cursor's current style on the ribbon: each structural /
 *  character style button shows its toggled-on (aria-pressed) state when
 *  the cursor sits on text carrying that style. Cheap — reads the
 *  cursor's block type + marks (O(1)); safe to call on every transaction. */
function refreshFormattingPanelButtonStates(chrome?: SelectionChrome | null): void {
  if (!view) return;
  // Panel hidden → the buttons aren't visible; skip the mark computation.
  // The settings subscriber re-syncs states explicitly when the mode
  // changes back, so nothing shows stale on re-show.
  if (settings.get('formattingPanelMode') === 'hidden') return;
  const state = view.state;
  const $from = state.selection.$from;
  // Clicking between blocks lands a gap cursor (or a node selection) whose
  // parent is a non-textblock with no marks. The visible caret hasn't
  // moved into new text, so leave the indicator on the last real run's
  // style instead of blanking every button.
  if (!$from.parent.isTextblock) return;
  const blockType = $from.parent.type.name;
  const useChrome = chrome && !state.selection.empty ? chrome : null;
  for (const { id, btn } of formattingPanelBtnRefs) {
    let active = false;
    const wantBlock = FORMATTING_PANEL_ACTIVE_BLOCK[id];
    if (wantBlock) {
      active = blockType === wantBlock;
    } else {
      const wantMarks = FORMATTING_PANEL_ACTIVE_MARKS[id];
      if (wantMarks) {
        active = useChrome
          ? wantMarks.some((m) => useChrome.markActive[m])
          : wantMarks.some((m) => isMarkActiveInSelection(state, m));
      }
    }
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
}

function refreshFontSizeDisplay(chrome?: SelectionChrome | null): void {
  if (!fontSizeInput || !fontSizeControlEl) return;
  // Don't clobber the user's in-progress edit — only sync the input
  // value when it isn't focused.
  if (document.activeElement === fontSizeInput) return;
  if (!view) {
    fontSizeInput.value = '—';
    fontSizeControlEl.classList.remove('pmd-font-size-direct');
    return;
  }
  const info =
    chrome && !view.state.selection.empty
      ? chrome.font
      : effectiveFontSizeForDisplay(view.state);
  fontSizeInput.value = info.pt == null ? '—' : formatPt(info.pt);
  // Red when every contributing run derives its size from an explicit
  // `font_size` mark; black when bare or driven by a named-style mark.
  fontSizeControlEl.classList.toggle(
    'pmd-font-size-direct',
    info.pt != null && info.direct,
  );
}

function formatPt(pt: number): string {
  // Drop the trailing ".0" for whole numbers; otherwise show one decimal.
  return Number.isInteger(pt) ? `${pt}` : pt.toFixed(1);
}

interface FontSizeInfo {
  /** Effective size in pt, or `null` when the selection spans mixed sizes. */
  pt: number | null;
  /** True iff every contributing run derives its size from an explicit
   *  `font_size` mark. False when any run is bare or named-style-derived. */
  direct: boolean;
}

/**
 * Effective font-size (in pt) for a paragraph that has no run-level
 * size cues. Reads from the live `displaySizes` setting so all
 * downstream consumers reflect user-customized per-style sizes.
 */
function paragraphDefaultPt(parentName: string): number {
  const sizes = settings.get('displaySizes');
  switch (parentName) {
    case 'pocket': return sizes.pocket;
    case 'hat': return sizes.hat;
    case 'block': return sizes.block;
    case 'tag': return sizes.tag;
    case 'analytic': return sizes.analytic;
    case 'undertag': return sizes.undertag;
    default: return sizes.normal;
  }
}

/**
 * Effective font-size for a single text run, with the same precedence
 * the chip / increment buttons / display logic all use:
 *   1. `font_size` mark on the run → that value (and `direct: true`).
 *   2. Named-style mark on the run (cite_mark, underline_mark, etc.)
 *      → the corresponding per-style size from displaySizes.
 *   3. Otherwise → the parent paragraph's natural size.
 */
function ptForRun(text: PMNode, parent: PMNode): { pt: number; direct: boolean } {
  const fs = text.marks.find((m) => m.type.name === 'font_size');
  if (fs) {
    return { pt: Number(fs.attrs['halfPoints'] ?? 22) / 2, direct: true };
  }
  const sizes = settings.get('displaySizes');
  for (const m of text.marks) {
    switch (m.type.name) {
      case 'cite_mark': return { pt: sizes.cite, direct: false };
      case 'underline_mark': return { pt: sizes.underline, direct: false };
      case 'emphasis_mark': return { pt: sizes.emphasis, direct: false };
      case 'undertag_mark': return { pt: sizes.undertag, direct: false };
      case 'analytic_mark': return { pt: sizes.analytic, direct: false };
    }
  }
  return { pt: paragraphDefaultPt(parent.type.name), direct: false };
}

/**
 * Resolver used by `adjustFontSize` to pick a per-run starting size
 * when the run has no explicit `font_size` mark. `node === null`
 * means "no adjacent text" — fall through to the parent default.
 */
export function effectivePtForNode(node: PMNode | null, parent: PMNode): number {
  if (node && node.isText) return ptForRun(node, parent).pt;
  return paragraphDefaultPt(parent.type.name);
}

function effectiveFontSizeForDisplay(state: EditorState): FontSizeInfo {
  const sel = state.selection;
  if (sel.empty) {
    const $pos = sel.$from;
    const parent = $pos.parent;
    if (!parent.isTextblock) return { pt: null, direct: false };
    // PM's effective marks at the cursor: storedMarks (if set) override
    // the marks at the cursor position. Otherwise `$pos.marks()`
    // resolves correctly for both the mid-run case (returns the
    // containing text node's marks) and the boundary case (returns the
    // left-neighbor's marks, matching the "next typed char extends
    // left" semantics). A `parent.child(idx-1)` lookup would confuse
    // the two cases — for a cursor INSIDE an 11pt run that follows an
    // 8pt run it returns the 8pt run as the "before" node, so the
    // chip would report 8pt even though the cursor isn't there.
    const marks = state.storedMarks ?? $pos.marks();
    const fs = marks.find((m) => m.type.name === 'font_size');
    if (fs) return { pt: Number(fs.attrs['halfPoints'] ?? 22) / 2, direct: true };
    const sizes = settings.get('displaySizes');
    for (const m of marks) {
      switch (m.type.name) {
        case 'cite_mark': return { pt: sizes.cite, direct: false };
        case 'underline_mark': return { pt: sizes.underline, direct: false };
        case 'emphasis_mark': return { pt: sizes.emphasis, direct: false };
        case 'undertag_mark': return { pt: sizes.undertag, direct: false };
        case 'analytic_mark': return { pt: sizes.analytic, direct: false };
      }
    }
    return { pt: paragraphDefaultPt(parent.type.name), direct: false };
  }

  // Non-empty: one implementation — the fused selection walk (asked for
  // zero marks here; direct fallback callers only need the font answer).
  return computeSelectionChrome(state, [], ptForRun).font;
}

/** Cached whole-doc read-aloud word count. Recomputed only when the
 *  doc changes (the O(doc) walk); reused when the selection collapses
 *  back to a cursor so a selection change never re-walks the whole doc
 *  just to restore the whole-doc readout. */
let lastWholeDocWords: ReadAloudCounts | null = null;

/** Per-doc lay-speaking toggle for the single-doc status bar. Remembered
 *  per file path (`lay-speaking-store.ts`) and restored when that file is
 *  opened. Flipped by
 *  clicking the readout itself (`word-count-text`); switches every
 *  reader shown from their flow rate (`wpm`/`tagWpm`) to their lay rate
 *  (`layWpm`), or "—" for a reader with no lay rate configured. */
let laySpeakingOn = defaultLaySpeaking();

function toggleLaySpeaking(): void {
  laySpeakingOn = !laySpeakingOn;
  setLaySpeakingForPath(activeFile().handle, laySpeakingOn);
  refreshWordCount();
  refreshTimerPace();
  refreshPaceMarker();
}

function refreshWordCount(opts?: { selectionOnly?: boolean }): void {
  // In multi-doc mode the shared status-bar word counter is hidden
  // (each pane shows its own in its footer). Skip the O(doc-size)
  // walk entirely — it's pure waste; the result lands in an
  // element that's `display: none`.
  if (multiDocActive) return;
  if (!view) {
    wordCountText.textContent = '—';
    return;
  }
  const sel = view.state.selection;
  // Selection-aware readout is opt-in (`liveSelectionWordCount`). When
  // off, the bar always shows the whole-doc count regardless of any
  // selection — the Word Count button covers selection counts on demand.
  const hasSelection = settings.get('liveSelectionWordCount') && !sel.empty;
  let primary: string | null = null;
  if (hasSelection) {
    // Selection read time: count only the selected range (O(range)).
    // Leaves the cached whole-doc count untouched.
    primary = primaryReadSegment(countReadAloudSplit(view.state.doc, sel.from, sel.to), {
      selection: true,
      selectionLabel: 'Selection',
      useLay: laySpeakingOn,
    });
  } else if (settings.get('liveDocWordCount')) {
    let counts: ReadAloudCounts;
    if (opts?.selectionOnly && lastWholeDocWords !== null) {
      // Selection just collapsed to a cursor on a selection-only
      // transaction: the whole-doc count can't have changed, so reuse the
      // cache instead of re-walking the doc on every cursor move.
      counts = lastWholeDocWords;
    } else {
      counts = countReadAloudSplit(view.state.doc);
      lastWholeDocWords = counts;
    }
    primary = primaryReadSegment(counts, { selection: false, selectionLabel: 'Selection', useLay: laySpeakingOn });
  } else {
    // Whole-doc readout off and nothing selected: no O(doc) walk at all —
    // the bar belongs to whichever of the other segments are on. Drop the
    // cache too: edits made while the readout is off never recount, and
    // the settings subscription's selection-only refresh would otherwise
    // resurface a stale number the moment it is turned back on.
    lastWholeDocWords = null;
  }

  // Segments are pipe-joined in the user's order — one order while
  // editing, another in read mode — and each is independently optional,
  // so the join filters rather than nesting conditionals (container off
  // with remaining on reads "Doc: … | Left: …").
  const order = settings.get(settings.get('readMode') ? 'wordCountOrderReadMode' : 'wordCountOrder');
  const segments = orderWordCountSegments(order, {
    doc: primary,
    container: liveContainerSegment(view.state, laySpeakingOn),
    remaining: remainingReadSegment(view.state, laySpeakingOn, view),
  });
  wordCountText.textContent = segments.join(' | ');
  wordCountText.classList.toggle('pmd-active', laySpeakingOn);
  wordCountText.classList.toggle('pmd-wc-lay-capable', hasLaySpeeds());
}

// "Left" counts from where the document is scrolled to, not the caret, so a
// scroll refreshes it (only while that segment is on; throttled).
watchScrollForRemaining(appEl, () => refreshWordCount({ selectionOnly: true }));

/**
 * Single-doc read-mode application. Read mode is conceptually
 * per-doc — in multi-doc mode each pane owns its own read-mode
 * state via the shell — and the single-doc surface just happens
 * to have exactly one doc, so the `settings.readMode` setting
 * drives this one editor's read-mode flag.
 */
/** Reading view is per-doc SESSION state (never a setting): module
 *  flag in single-doc; the multi-pane shell keeps a per-record flag
 *  and installs a focused-doc resolver for the ribbon button. */
let readerViewOn = false;
let multiDocToggleReaderView: (() => void) | null = null;
let readerViewStateForActive: () => boolean = () => readerViewOn;

export function setMultiDocToggleReaderView(fn: (() => void) | null): void {
  multiDocToggleReaderView = fn;
}

export function setReaderViewStateResolver(resolver: () => boolean): void {
  readerViewStateForActive = resolver;
  refreshReaderViewBtn();
}

export function refreshReaderViewBtn(): void {
  readerViewBtn?.classList.toggle('pmd-active', readerViewStateForActive());
}

function toggleReaderViewCommand(): void {
  if (multiDocActive && multiDocToggleReaderView) {
    multiDocToggleReaderView();
  } else if (view) {
    readerViewOn = !readerViewOn;
    applyReaderViewToTarget(editorEl, view, readerViewOn);
  }
  refreshReaderViewBtn();
}

function applyReadMode(on: boolean): void {
  // Read mode collapses most of the document; capture what's at the top of
  // the viewport so we can pin it back afterward (§ scroll-anchor) — UNLESS
  // the user prefers the toggle to jump to the doc top, which the
  // `toggleReadMode` command handles and our restore would otherwise fight.
  const anchor =
    view && !settings.get('jumpToDocTopOnReadModeToggle')
      ? captureViewportAnchor(view, { readMode: true })
      : null;
  editorEl.classList.toggle('pmd-read-mode', on);
  editorEl.classList.toggle(
    'pmd-rm-no-emphasis-borders',
    on && settings.get('hideEmphasisBordersInReadMode'),
  );
  editorEl.classList.toggle(
    'pmd-rm-para-integrity',
    on && settings.get('readModeParagraphIntegrity'),
  );
  editorEl.classList.toggle('pmd-rm-show-undertags', on && settings.get('readModeShowUndertags'));
  if (!multiDocActive) refreshReadModeBtn();
  if (view) {
    // Read mode keeps the editor EDITABLE so the caret stays placeable
    // (for dropping a reading-position marker); edits are blocked by the
    // read-mode plugin's filterTransaction instead.
    view.setProps({ editable: () => true });
    // Send the new state to the read-mode plugin so it (re)builds
    // its text-hiding decoration set. The meta value IS the
    // desired on/off state — the plugin stores it as its own
    // local state rather than re-reading the global setting,
    // which is what lets multi-doc keep read mode per-pane.
    view.dispatch(view.state.tr.setMeta(PMD_READ_MODE_TOGGLE, on));
  }
  if (anchor) restoreViewportAnchor(anchor);
}

/**
 * Apply read-mode visuals + editability + plugin re-render to a
 * SPECIFIC editor surface — same logic as `applyReadMode` above,
 * just parameterised on the host element and view so the multi-pane
 * shell can call it per pane without going through the
 * `settings.readMode` global.
 */
export function applyReadModeToTarget(
  hostEl: HTMLElement,
  targetView: EditorView,
  on: boolean,
  hideEmphasisBorders: boolean,
  readParagraphIntegrity: boolean,
  showUndertags: boolean,
): void {
  const anchor = settings.get('jumpToDocTopOnReadModeToggle')
    ? null
    : captureViewportAnchor(targetView, { readMode: true });
  hostEl.classList.toggle('pmd-read-mode', on);
  hostEl.classList.toggle('pmd-rm-no-emphasis-borders', on && hideEmphasisBorders);
  hostEl.classList.toggle('pmd-rm-para-integrity', on && readParagraphIntegrity);
  hostEl.classList.toggle('pmd-rm-show-undertags', on && showUndertags);
  // Stay editable so the caret is placeable; edits are blocked by the
  // read-mode plugin's filterTransaction.
  targetView.setProps({ editable: () => true });
  targetView.dispatch(targetView.state.tr.setMeta(PMD_READ_MODE_TOGGLE, on));
  if (anchor) restoreViewportAnchor(anchor);
}

/**
 * Replace the resolver used by `refreshReadModeBtn`. In single-doc
 * the default (read `settings.readMode`) is fine; the multi-pane
 * shell calls this at boot to install a focused-pane resolver.
 */
export function setReadModeStateResolver(resolver: () => boolean): void {
  readModeStateForActive = resolver;
  // Resolver change implies the source-of-truth changed (e.g., the
  // multi-pane shell just installed its focused-pane resolver) —
  // refresh the button so it reflects the new answer.
  refreshReadModeBtn();
}

/**
 * Replace the resolver used by `refreshAutosaveBtn`. Mirrors
 * `setReadModeStateResolver` — single-doc reads the (transient)
 * setting; multi-pane installs a focused-DocRecord resolver so the
 * autosave toggle reflects per-pane state. */
export function setAutosaveStateResolver(resolver: () => boolean): void {
  autosaveStateForActive = resolver;
  refreshAutosaveBtn();
}

function refreshReadModeBtn(): void {
  readModeBtn.classList.toggle('pmd-active', readModeStateForActive());
}

/** Update the auto-scroll button's pressed state. Unlike read mode /
 *  autosave there's no per-pane setting behind it — it's just "is
 *  auto-scroll running right now" — so this reads the controller
 *  directly rather than going through a resolver. */
function refreshAutoScrollBtn(): void {
  autoScrollBtn?.classList.toggle('pmd-active', isAutoScrolling());
  refreshPaceMarker();
}

const navPanel = new NavigationPanel(navEl, {
  useLay: () => laySpeakingOn,
});

/** The single-doc NavigationPanel instance — the mobile shell drives
 *  its destination mode ("Send to…") and hosts it in the drawer. */
export function getNavPanel(): NavigationPanel {
  return navPanel;
}

/** The welcome doc's "Beyond the basics" section: more of what CardMirror can do
 *  (the original's features and this fork's), a plain note that this app is a
 *  fork, and where to read more. Its own function so upstream syncs of the rest
 *  of the welcome doc stay easy. */
function beyondTheBasicsSection(): PMNode[] {
  const n = schema.nodes;
  const paraText = (text: string) => n['paragraph']!.create(null, schema.text(text));
  const blank = () => n['paragraph']!.create(null);
  const link = (label: string, href: string) =>
    schema.text(label, [schema.marks['link']!.create({ href })]);
  const fork = 'https://github.com/BlueCheeseburger/cardmirror/blob/main/';
  const original = 'https://github.com/ant981228/cardmirror';
  return [
    n['hat']!.create({ id: newHeadingId() }, schema.text('Beyond the basics')),
    paraText('When you are comfortable with editing, there is a lot more to try:'),
    blank(),
    paraText(
      '• The command bar (Mod-Shift-Space) searches commands, settings, files and your Quick Cards from one box.',
    ),
    paraText('• Recover Previous Version: get back an earlier save of a document.'),
    paraText(
      '• A pace guide under the timer (On time, Too slow, Too fast) and a blue bar beside the document that shows where you should be reading by the clock.',
    ),
    paraText('• Paced auto-scroll, a hands-free teleprompter at your reading speed.'),
    paraText('• Compare and merge two documents, from the Home screen.'),
    blank(),
    n['paragraph']!.create(null, [
      schema.text('This copy of CardMirror is a fork of the original, '),
      link('ant981228/cardmirror', original),
      schema.text(
        '. The last three items above, and more (like independent windows), were added by the fork, BlueCheeseburger/cardmirror. Everything the fork adds, and how to turn it on or off, is in ',
      ),
      link('FORK_FEATURES.md', `${fork}FORK_FEATURES.md`),
      schema.text(' on the fork\'s GitHub page (github.com/BlueCheeseburger/cardmirror). The full guide is '),
      link('the manual', `${fork}MANUAL.md`),
      schema.text(', and the '),
      link('README', `${fork}README.md`),
      schema.text(' is the short version.'),
    ]),
  ];
}

function makeStarterDoc(): PMNode {
  const n = schema.nodes;
  const m = schema.marks;
  // Shorthand factories. Marks-on-text uses ProseMirror's array-of-
  // marks form; nodes get an `id` only where the schema requires
  // one for stable heading IDs (per ARCHITECTURE.md §4).
  const t = (text: string, marks?: ReturnType<(typeof m)[string]['create']>[]) =>
    marks && marks.length ? schema.text(text, marks) : schema.text(text);
  const para = (...children: PMNode[]) => n['paragraph']!.create(null, children);
  const paraText = (text: string) => n['paragraph']!.create(null, schema.text(text));
  /** Indented body paragraph (0.5" = 720 dxa). Used for the F-key
   *  shortcut list so it visually reads as a sub-block under the
   *  surrounding prose. */
  const paraIndented = (text: string) =>
    n['paragraph']!.create({ indent: 720 }, schema.text(text));
  /** Empty paragraph spacer — gives a blank line between content
   *  blocks so the onboarding doc reads less wall-of-text. */
  const blank = () => n['paragraph']!.create(null);

  return n['doc']!.createChecked(null, [
    n['pocket']!.create({ id: newHeadingId() }, schema.text('Welcome to CardMirror')),
    paraText(
      'CardMirror is an editor for debate evidence that reads and writes the same Word .docx files as Verbatim. The boxed heading above is a Pocket — Verbatim\'s name for a top-level section. Everything below is live: type in it, edit it, and try the shortcuts as you go.',
    ),
    blank(),
    paraText(
      'This guide writes "Mod" for your main modifier key: Ctrl on Windows and Linux, ⌘ on macOS.',
    ),
    blank(),

    // Section 1: Try it
    n['hat']!.create({ id: newHeadingId() }, schema.text('1. Open your own files')),
    paraText(
      'Click 📂 in the ribbon to open a real Verbatim file. CardMirror renders its styles and structure faithfully; Save As (💾, or Mod-Shift-S) writes back a Verbatim-native .docx.',
    ),
    blank(),
    paraText(
      'CardMirror keeps crash-recovery journals of unsaved work, but save early anyway — a real .docx on disk is what Verbatim and your teammates can open.',
    ),
    blank(),

    // Section 2: Structural styles
    n['hat']!.create({ id: newHeadingId() }, schema.text('2. Structural styles')),
    paraText(
      'CardMirror uses Verbatim\'s four heading levels — Pocket, Hat, Block, Tag — plus Analytics and Undertags. Each has a function key (rebindable in Settings → Keyboard shortcuts):',
    ),
    blank(),
    paraIndented('F4 = Pocket'),
    paraIndented('F5 = Hat'),
    paraIndented('F6 = Block'),
    paraIndented('F7 = Tag'),
    paraIndented('Mod-F7 = Analytic'),
    paraIndented('Mod-F8 = Undertag'),
    blank(),
    paraText(
      'Put the cursor in a paragraph and press the key to convert it; a selection converts every paragraph it touches. F12 clears back to plain text.',
    ),
    blank(),

    n['block']!.create({ id: newHeadingId() }, schema.text('Blocks group related cards under a Hat')),
    paraText(
      'Loose paragraphs like this one can sit anywhere. A paragraph typed right after a card is absorbed into it as body text; start a heading to break out.',
    ),

    n['card']!.create(null, [
      n['tag']!.create({ id: newHeadingId() }, schema.text('Cards are the unit of evidence — the Tag goes on top')),
      n['undertag']!.create(null, schema.text('Undertags (Mod-F8) annotate the tag — qualifiers or sub-claims.')),
      n['cite_paragraph']!.create(null, [
        t('John '),
        t('Smith 24', [m['cite_mark']!.create()]),
        t(', Professor of Climate Science at Yale University, "Title of the Source," '),
        t('Publication Name', [m['italic']!.create()]),
        t(', 9/23/2024, '),
        t('https://example.com', [m['link']!.create({ href: 'https://example.com' })]),
      ]),
      n['card_body']!.create(null, [
        t('The body holds the evidence text. '),
        t('F9 underlines', [m['underline_mark']!.create()]),
        t(', '),
        t('F10 emphasizes', [m['emphasis_mark']!.create()]),
        t(', and '),
        t('F11 highlights', [m['highlight']!.create({ color: 'yellow' })]),
        t(' (F9 and F11 toggle; F10 is apply-only, and Mod-F10 removes it). Mod-8 shrinks the un-underlined text for reading. The cite mark (F8) is on "Smith 24" above.',
        ),
      ]),
    ]),
    blank(),

    n['analytic_unit']!.create(null, [
      n['analytic']!.create(
        { id: newHeadingId() },
        schema.text('Analytics (Mod-F7) hold standalone analysis — claims with no card behind them.'),
      ),
      n['card_body']!.create(
        null,
        schema.text(
          'Like a card, an analytic absorbs the paragraphs below it as one block.',
        ),
      ),
    ]),
    blank(),

    // Section 3: Moving things around
    n['hat']!.create({ id: newHeadingId() }, schema.text('3. Moving things around')),
    paraText(
      'The nav pane on the left is your outline. Click an entry to jump to it; double-click to fold its sub-tree. The 1 · 2 · 3 · 4 buttons set how deep the outline goes.',
    ),
    blank(),
    paraText(
      'Drag a nav entry to reorder — it carries the whole heading and its contents. Mod-click and Shift-click extend the selection; hold Ctrl (Alt on macOS) while dragging to copy instead of move.',
    ),
    blank(),
    paraText(
      'To drag a card straight from the page, hold Mod-Shift-Alt and drag it. Drops are schema-aware: invalid targets don\'t light up.',
    ),
    blank(),

    // Section 4: Read mode
    n['hat']!.create({ id: newHeadingId() }, schema.text('4. Read mode')),
    paraText(
      'Click 👁️ to read at the podium. Everything but Tags, Cites, Analytics, and highlighted text hides, and typing is locked out so a stray key can\'t edit the doc. Click 👁️ again or press Esc to exit.',
    ),
    blank(),
    paraText(
      'The status bar shows live read-time estimates for your top two readers. Set their names and words-per-minute in ⚙ → General → "Readers for read-time estimates".',
    ),
    blank(),

    // Section 5: Three-pane workspace
    n['hat']!.create({ id: newHeadingId() }, schema.text('5. Three-pane workspace')),
    paraText(
      'Turn on ⚙ → General → "Three-pane workspace" for three side-by-side slots, each with its own outline, footer, and back/forward history (toggling reloads the editor). Mod-1 / Mod-2 / Mod-3 focus them.',
    ),
    blank(),
    paraText(
      'Drag a card or heading from one slot to another to copy it across — the source keeps its copy. Comments are off while multi-doc is on.',
    ),
    blank(),

    // Section 6: Learn
    n['hat']!.create({ id: newHeadingId() }, schema.text('6. Study your evidence')),
    paraText(
      'CardMirror can turn evidence into spaced-repetition flashcards. They live only on your machine — they never travel with a .docx you share. Select some text and use Create Flashcard to anchor a question-and-answer or cloze card to it; anchored cards show up in the comments column beside the text they came from.',
    ),
    blank(),
    paraText(
      'The Home screen\'s Learn section runs your due reviews. With AI features on, CardMirror can draft cards for you too.',
    ),
    blank(),

    // Section 7: Collaboration
    n['hat']!.create({ id: newHeadingId() }, schema.text('7. Share and co-edit')),
    paraText(
      'In the desktop app, CardMirror machines can send cards to each other and co-edit documents live — both end-to-end encrypted. Turn on Enable collaboration in ⚙ → Collaboration to get your pairing code and the Send / Receive pills, then swap codes with teammates to send cards straight to their machines.',
    ),
    blank(),
    paraText(
      'For live co-editing, click the Send pill and press the invite button on a recipient — or run Start Collaboration Session from the command bar and share the code it copies. Up to 30 people type in one document with live cursors, and everyone keeps their copy when the session ends.',
    ),
    blank(),
    paraText(
      'On the official relay these features require a linked paid Debate Decoded membership (⚙ → Collaboration).',
    ),
    blank(),

    // Beyond the basics: a few more features, and where to read more.
    ...beyondTheBasicsSection(),
  ]);
}

/** Build a doc with no content beyond a single empty paragraph.
 *  Used when the user has turned the onboarding starter off — new
 *  docs and newly spawned windows mount this instead of the
 *  welcome guide. */
function makeBlankNewDoc(): PMNode {
  // Shared with the three-pane shell's New — one definition so the two
  // modes' blank docs cannot drift.
  return makeBlankDoc();
}

/** Mobile-view onboarding doc — the desktop starter is all ribbon
 *  buttons, F-keys, and Mod-chords, none of which exist in the touch UI.
 *  This one introduces the actual mobile affordances (the ☰ outline, the
 *  ⋮ menu, the Read/Move/Repair mode bar). */
function makeMobileStarterDoc(): PMNode {
  const n = schema.nodes;
  const paraText = (text: string) => n['paragraph']!.create(null, schema.text(text));
  const paraIndented = (text: string) =>
    n['paragraph']!.create({ indent: 720 }, schema.text(text));
  const blank = () => n['paragraph']!.create(null);

  return n['doc']!.createChecked(null, [
    n['pocket']!.create({ id: newHeadingId() }, schema.text('Welcome to CardMirror')),
    paraText(
      'This is the mobile view — a quick way to read, navigate, and lightly edit your debate files. It opens and saves the same Word .docx files as Verbatim and the CardMirror desktop app.',
    ),
    blank(),

    n['hat']!.create({ id: newHeadingId() }, schema.text('1. Open a file')),
    paraText(
      'Tap ⋮ (top-right) to open a Verbatim or CardMirror file, or start a new one. The mobile view is built for reading and light edits, not building a document from scratch — to write a new doc, switch to the desktop layout from the same ⋮ menu ("Use desktop layout"). Saving writes back the same Word format either way.',
    ),
    blank(),

    n['hat']!.create({ id: newHeadingId() }, schema.text('2. Find your way around')),
    paraText(
      'Tap ☰ (top-left) for the outline — every Pocket, Hat, Block, and Tag in the document. Tap an entry to jump straight to it.',
    ),
    blank(),

    n['hat']!.create({ id: newHeadingId() }, schema.text('3. The mode bar')),
    paraText('The bar along the bottom sets what a tap does:'),
    paraIndented('◉ Read — study the document; tap text to drop a reading marker.'),
    paraIndented('✥ Move — tap a card or heading to pick it up and drop it somewhere new.'),
    paraIndented('✦ Repair — tap a card to clean up its formatting.'),
    blank(),

    n['hat']!.create({ id: newHeadingId() }, schema.text('4. Cutting and full editing live on the desktop')),
    paraText(
      'The mobile view is built for reading, navigating, and quick fixes. For cutting cards, structural edits, and the full keyboard workflow, open the same file in the CardMirror desktop app — it is the same document.',
    ),
  ]);
}

/** Whether this session is using the mobile (touch) layout. Mirrors the
 *  boot-time `BOOT_MOBILE` decision, recomputed here because
 *  `makeNewDocBody` runs before that constant is initialized. */
function isMobileLayout(): boolean {
  return resolveMobileLayout(settings.get('mobileLayout'), {
    hostKind: getHost().kind,
    coarsePointer:
      typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches,
    viewportWidth: window.innerWidth,
  });
}

/** Pick between the onboarding starter and a blank doc based on
 *  the `showOnboardingStarter` setting. Single entry point for
 *  "what does a fresh doc look like?" so the initial mount and the
 *  New flow stay in lockstep. The starter is layout-specific so the
 *  guidance matches the UI the user is actually looking at. */
function makeNewDocBody(): PMNode {
  if (!settings.get('showOnboardingStarter')) return makeBlankNewDoc();
  return isMobileLayout() ? makeMobileStarterDoc() : makeStarterDoc();
}

/**
 * Build the editor's plugin list. Extracted so that `mountView` and
 * the live keybinding-override subscriber both produce the same set —
 * the only delta when overrides change is the ribbon keymap plugin,
 * but PM doesn't let you splice a single plugin, so the whole list is
 * rebuilt and the view is `reconfigure`d in place.
 *
 * Exported so the multi-pane shell can build per-pane EditorViews
 * using the exact same plugin stack as the single-doc shell.
 */
// `targetUid` = the DocRecord.uid of the view these plugins are being built for.
// The active collab session's binding plugins attach ONLY when this is the
// session-owning doc; every other pane (and the null/omitted case) stays
// independent, so opening a second doc during a session can't fuse it onto the
// session's shared LoroDoc. See CollabPluginSource.ownerUid.
// Cut in place (shared documents): whole units cut in a session are
// marked, not deleted; the paste moves them. Resolves the session and the
// document identity lazily through the speech-doc registry.
installCutInPlaceContext({
  isSessionDoc: (view) => collabPluginSourceFor(getSpeechDocResolver().uidForView(view)) != null,
  docKey: (view) => getSpeechDocResolver().uidForView(view),
  viewForDocKey: (key) => getSpeechDocResolver().viewForUid(key),
  hasSeenNotice: () => settings.get('hasSeenCutInPlaceNotice'),
  markNoticeSeen: () => settings.set('hasSeenCutInPlaceNotice', true),
  writeClipboard: writeClipboardHtml,
  clipboardBusyMessage: CLIPBOARD_BUSY_MESSAGE,
});

export function buildEditorPlugins(
  targetUid?: string | null,
  /** `history: false` builds a VIEW's list for a document with several
   *  views: its undo history lives with the document (doc-views.ts). */
  opts?: { history?: boolean },
): Plugin[] {
  const plugins: Plugin[] = [
    // First so its `editable` / read-mode tap-marker props win on the
    // mobile shell; a no-op everywhere else (the active flag is set
    // once at boot, before any view mounts).
    mobilePlugin,
    // Word-style Repeat's recorder — ahead of every keymap and the paste
    // plugin so its hooks see typing, Backspace/Delete and paste first
    // (they record and return false). Inert unless `repeatWithModY`.
    repeatLastActionPlugin(),
    // Autolink's Enter hook must run before the Enter keymaps below claim
    // the key; its space hook sits after the autocorrect rules (see the
    // push further down).
    autolinkEnterPlugin(),
    // Cut in place — ahead of the undo keymap (Cmd-Z while a cut is
    // pending clears the mark, not the last edit) and of the paste
    // plugin (our own payload pasted in the same document is a MOVE).
    buildCutInPlacePlugin(),
    // A live collaboration session owns undo: the CRDT undo manager
    // reverts only this peer's edits, which prosemirror-history cannot
    // guarantee once remote transactions interleave. Outside a session,
    // the plain history stack as always.
    // The undo / redo KEYS are the rebindable `undo` / `redo` ribbon
    // commands (Settings → Keyboard shortcuts), dispatched through the
    // ribbon keymap further down and routed per focused document by
    // ribbonContext.undoCommand / redoCommand. Only the history plugin
    // itself is conditional here: a live collaboration session owns undo
    // (the CRDT undo manager reverts only this peer's edits, which
    // prosemirror-history cannot guarantee once remote transactions
    // interleave); outside a session, the plain history stack as always.
    ...(opts?.history === false || collabPluginSourceFor(targetUid)?.ownsUndo() ? [] : [editorHistory()]),
    // Tag/analytic boundary editing rules (ARCHITECTURE.md §14.3).
    // These run before baseKeymap so they get first crack at
    // Backspace / Delete / Enter when the cursor is in a tag.
    keymap({
      Backspace: (state, dispatch, view) =>
        // First: a selection PM's own delete cannot fit (head-tail
        // cross-container shape) gets the merge-up rebuild instead of
        // an uncaught TransformError (field crash 2026-08-29).
        crossContainerDeleteSelection(state, dispatch, view) ||
        // A selection covering whole paragraphs takes them out, break
        // included — no empty paragraph left behind (whole-paragraph-delete.ts).
        deleteWholeParagraphSelection(state, dispatch, view) ||
        // A table with nothing left in it (one empty cell) goes away.
        deleteEmptyTable(state, dispatch) ||
        backspaceAtTagStart(state, dispatch, view) ||
        backspaceAtFirstBodyStart(state, dispatch, view) ||
        neverThrow(keepCursorInLeadingBlockOnBlockedMerge)(state, dispatch, view) ||
        // Last: never let baseKeymap's selectNodeBackward node-select a
        // whole card / body at a card-adjacent boundary. neverThrow: PM
        // join shapes that cannot fit must no-op, not crash the key.
        neverThrow(blockBackspaceNodeSelect)(state, dispatch, view),
      Delete: (state, dispatch, view) =>
        crossContainerDeleteSelection(state, dispatch, view) ||
        deleteWholeParagraphSelection(state, dispatch, view) ||
        deleteEmptyTable(state, dispatch) ||
        deleteAtTagEnd(state, dispatch, view) ||
        deleteAtContainerEnd(state, dispatch, view) ||
        neverThrow(keepCursorInLeadingBlockOnBlockedMerge)(state, dispatch, view) ||
        // Mirror of the Backspace guard: never forward-node-select a card/body.
        neverThrow(blockDeleteNodeSelect)(state, dispatch, view),
      Enter: (state, dispatch, view) =>
        // Live-view bottom edge first: inside the read-only mirror the
        // handlers below would claim the key and have their splits
        // filtered (a dead key), so the escape-below-the-window path
        // must win before any of them run.
        enterBelowSelfRef(state, dispatch) ||
        // "New paragraph on Enter" settings: returns false (untouched
        // pipeline) unless the cursor is at the end of a structural
        // block whose enterAfter* setting picks a style.
        enterWithConfiguredStyle(state, dispatch, view) ||
        enterAtTagEnd(state, dispatch, view) ||
        enterAtZoneStart(state, dispatch, view) ||
        enterMidTag(state, dispatch, view) ||
        neverThrow(enterInHeading)(state, dispatch, view),
    }),
    // Ribbon commands — structural style hotkeys (F4–F7 / Mod-F7)
    // plus inline mark toggles (Mod-B / Mod-I) and the color-aware
    // toggles (F11 / Mod-F11). User overrides come from settings; the
    // `ribbonKeyOverrides` subscriber below reconfigures the state
    // when they change so new bindings take effect without a reload.
    // User keyboard macros run BEFORE the ribbon keymap so a macro key
    // wins over a command bound to the same key (the macro is the user's
    // explicit, more-specific intent). Reconfigured by the
    // `keyboardMacros` subscriber below when the list changes.
    // Sensel Morph control-surface interpreter (prototype). Must sit
    // above every keymap: while armed it rate-divides jog-wheel arrow
    // ticks and, when a selection is active, claims the overlay's
    // pad-grid letters as formatting stamps before macros/ribbon/base
    // see them. Inert until armed (toggleMorphMode command).
    morphModePlugin({
      buildCommand: (id) => getRibbonCommand(id, ribbonContext),
      zoomBy: (deltaPct) => {
        if (multiDocZoomBy) multiDocZoomBy(deltaPct);
        else setZoom(liveZoomPct + deltaPct);
      },
    }),
    keymap(buildMacroKeymap(settings.get('keyboardMacros'))),
    keymap(
      buildRibbonKeymap(settings.get('ribbonKeyOverrides'), ribbonContext, recordCommandRun),
    ),
    // Word-style nav: Ctrl+Left/Right (units), Ctrl+Up/Down
    // (paragraphs, asymmetric Ctrl+Up), PageUp/PageDown
    // (headings, asymmetric PageUp). Shift+ variants extend. See
    // `word-selection-keymap.ts`. Sits ABOVE baseKeymap so its
    // Ctrl+Arrow / PageUp/Down bindings take precedence over
    // anything baseKeymap defines (and the browser default).
    wordSelectionKeymap,
    // Every base command wrapped in neverThrow: ProseMirror's
    // join/split machinery still has cross-container fit shapes it
    // cannot close, and a TransformError escaping a keystroke ate the
    // input and spammed the console (field log 2026-08-29; fuzzer
    // reproduces cursor-join shapes). A logged no-op is the honest
    // outcome — the edit had no legal result.
    keymap(Object.fromEntries(Object.entries(baseKeymap).map(([k, c]) => [k, neverThrow(c)]))),
    // After the keymaps on purpose: read mode's `handleKeyDown` swallows
    // bare keys nobody claimed, so a ribbon/macro binding on a bare key
    // (Send to Speech's backtick) keeps working while reading.
    readModePlugin,
    markUnreadPlugin,
    commentsPlugin,
    // Copied comments carry their threads through the clipboard
    // (comment-clipboard.ts) — restore on paste, both shells.
    commentClipboardPlugin(),
    // A comment's range can only grow by typing inside it: any OTHER
    // mechanism that lands a copy of a commented span (drag copies,
    // dropzone, sends, future paths) gets a duplicate thread or — if
    // the thread is unknown here — the mark stripped (comment-guard.ts).
    commentGuardPlugin(),
    // Typing at the doc's end auto-scrolls the caret clear of the
    // pill tray (pill-scroll-clearance.ts) — both shells.
    pillScrollClearancePlugin(),
    learnHighlightPlugin,
    repairHighlightPlugin,
    aiWorkingPlugin,
    // Sits next to the AI-working highlight: holds the leases AI ops claim
    // over the regions they're editing, remaps them through every
    // transaction, and blocks user edits inside an active lease.
    editCoordinatorPlugin,
    cardCutterPreviewPlugin,
    cardCutterFlagPlugin,
    italicCaretPlugin,
    transclusionSelectionGuard,
    transclusionEmptyZoneReaper,
    // Cross-file live-zone divergence indicator: reads sources at quiet moments
    // and badges any zone whose source has moved on. Read-only, desktop-only.
    makeTransclusionDivergencePlugin(),
    // Intra-doc live windows (self_ref): re-render each window read-only when the
    // section it mirrors changes, via a node decoration. No sync/copy — the
    // window is a by-reference view resolved live from the source.
    makeSelfRefPlugin(),
    frozenSelectionPlugin,
    pilcrowSelectionPlugin,
    // Cut on a whole-paragraph selection drops the emptied paragraph too.
    wholeParagraphCutPlugin,
    // Backstop for schema-invalid containers a paste fitter can leave
    // behind (Issue #34) — REGISTERED BEFORE absorb: PM restarts the
    // appendTransaction loop after each appended tr, so healing first
    // means absorb never walks a wounded doc.
    containerIntegrityPlugin,
    absorbPlugin,
    citeClassifierPlugin,
    namedStyleNormalizerPlugin,
    fontSizeClassPlugin,
    cardNumberingPlugin,
    buildSimilarSelectionPlugin(effectivePtForNode),
    findReplacePlugin(),
    repairParagraphPlugin(),
    // Shared singletons — fresh columnResizing() instances lose the
    // table nodeView across reconfigure; see table-plugins.ts.
    tableEditingPlugin,
    columnResizingPlugin,
    // Tab / Shift-Tab indent — registered AFTER tableEditing so it
    // never fires while the cursor is inside a cell (cell Tab nav
    // takes precedence). Outside tables, Tab on a paragraph-spanning
    // selection indents; on a collapsed cursor inserts '\t'.
    keymap({ Tab: indentParagraph, 'Shift-Tab': outdentParagraph }),
    buildPastePlugin({
      condenseOnPaste: () => settings.get('condenseOnPaste'),
      paragraphIntegrity: () => settings.get('paragraphIntegrity'),
      usePilcrows: () => settings.get('usePilcrows'),
      headingMode: () => settings.get('headingMode'),
      smartPasteConversion: () => settings.get('smartPasteConversion'),
      onArmedChange: (armed) => updatePlainPasteIndicator(armed),
    }),
    imageContextMenuPlugin,
    imageDropPlugin,
    linkContextMenuPlugin,
    linkModClickPlugin,
    linkHoverIconPlugin,
    // Word-style mouse-selection state machine: owns single-,
    // double-, and triple-click + drag + shift+click. Lets PM
    // place the caret on single-click (preventDefault on the
    // mousedown elsewhere) and lets PM run its default triple-
    // click textblock select; the plugin just records the
    // anchor + granularity so subsequent drag and shift+click
    // extend by the right unit.
    wordSelectionPlugin,
    typeOverBoundaryPlugin,
    // Backstop for the heading-id uniqueness invariant: repairs
    // fit-synthesized null ids and replace-split duplicate ids on the
    // offending LOCAL transaction (see heading-id-guard.ts).
    headingIdGuardPlugin,
    // Reading view: per-doc paginated columns; carries the marker-only
    // transaction lock + relayout hook (see reader-view.ts).
    readerViewPlugin,
    highlightFrequencyPlugin,
    // Remembers what Unhighlight Card removed so Rehighlight Card can put it
    // back while the unhighlight is still undoable (card-highlight-toggle.ts).
    cardHighlightPlugin(),
    // Emoji stay upright inside italic text instead of being skewed by the
    // browser's synthesized italic (emoji-upright-plugin.ts).
    emojiUprightPlugin(),
    // Swallow the browser's `dragstart` on the editor's content-
    // editable so the user can't initiate a text-move drag from a
    // selection. (Text drag-and-drop never worked reliably, so it's
    // unconditionally off.) Doesn't affect the card / heading pickup-
    // modifier drag — that system uses pointerdown directly and
    // `preventDefault`s, so `dragstart` never fires for those gestures.
    new Plugin({
      props: {
        handleDOMEvents: {
          dragstart: (view, event) => {
            // Images are the one exception (fork): dragging one moves it,
            // through ProseMirror's own node drag (Ctrl / Alt on macOS copies).
            if (allowImageDragStart(view, event)) return false;
            // Text drag-and-drop is unconditionally off (it never worked
            // reliably). Live Views aren't natively draggable either — they move
            // via the pickup-chord / nav-pane drag like cards — so nothing else
            // on the editable surface should start a native drag.
            event.preventDefault();
            return true;
          },
        },
        // Clipboard content is always self-contained: a live view materializes to
        // plain cards here, and a linked copy flattens on paste — so a cross-doc /
        // external paste gets working content, never a dangling link. To ALSO keep
        // the link on a SAME-doc paste (matching drag), stash the un-flattened
        // slice keyed by this view; the paste handler restores it when the paste
        // lands back in the same doc. Cache only when there's actually a link to
        // preserve; a link-less copy clears it.
        //
        // While the source view is in read mode, ALSO filter the flattened
        // content down to what read mode actually shows (highlights, cites,
        // headings) — otherwise the still-present-but-hidden text read mode
        // only CSS-hides would ride along on copy (the doc model keeps it;
        // read mode never deletes anything). The signature used to match a
        // same-doc paste-back is taken from this same filtered result, so
        // link restoration still recognizes its own copy; the restored
        // original (on a match) is the full, unfiltered doc content, same
        // as an unfiltered copy — read mode is a display lens, not something
        // a same-doc link-restore should re-apply.
        transformCopied(slice, view) {
          const flattened = flattenSelfRefsInSlice(slice, view.state.doc, newHeadingId);
          const rm = readModePlugin.getState(view.state);
          const clipboard = rm?.on
            ? filterSliceForReadMode(flattened, {
                doc: view.state.doc,
                from: view.state.selection.from,
                to: view.state.selection.to,
              })
            : flattened;
          if (fragmentHasSelfRef(slice.content) || fragmentHasZone(slice.content)) {
            rememberLinkedCopy(slice, view, clipboard);
          } else {
            clearLinkedCopy();
          }
          return clipboard;
        },
      },
    }),
  ];
  // Smart quotes — curls typed quotes when the `smartQuotes` setting is on
  // (inert otherwise; the plugin checks the setting per keystroke).
  plugins.push(smartQuotesPlugin());
  // Custom dash autoformat — converts a typed `---` when the customDash settings
  // are on (inert otherwise; the plugin checks per keystroke).
  plugins.push(customDashPlugin());
  // Custom autocorrections — user-defined replace-as-you-type entries, with
  // the auto-capitalize decorator composing over expansions. ORDER MATTERS
  // across the autocorrect family: char-triggered rules (smart quotes,
  // custom dash) run before commit-triggered ones (this, then standalone
  // auto-capitalization) — first match wins per keystroke.
  plugins.push(customAutocorrectPlugin());
  // Auto-capitalization in tags/analytics — sentence starts + standalone `i`,
  // gated on `autoCapitalizeSentences` (inert otherwise).
  plugins.push(autoCapitalizePlugin());
  // After the autocorrect rules, so a claimed space (a custom autocorrect
  // firing) takes precedence; the link lands on the next chance.
  plugins.push(autolinkPlugin());
  plugins.push(footnotePopoverPlugin());
  // Editor spellcheck — viewport-scoped custom checker, gated internally
  // on the `editorSpellcheck` setting (does nothing when off).
  plugins.push(viewportSpellcheckPlugin());
  // Fallback Cut/Copy/Paste context menu. MUST register after the
  // image, link, and spellcheck menus — it claims every right-click
  // that reaches it, and handleDOMEvents run in registration order.
  plugins.push(textContextMenuPlugin);
  // Voice control (SPEC-voice.md §12 item 3): plugin state (mode, pen,
  // utterance atomicity). Desktop-only at runtime; the plugin itself is
  // inert without a session. The session toggle is bound through the
  // rebindable ribbon command (`toggleVoice`), not a fixed keymap here.
  plugins.push(voicePlugin());
  // A live collaboration session appends its binding plugins (sync,
  // undo manager, later cursors). Appended last: they carry no keymaps,
  // and every earlier filter/appendTransaction must see their output.
  // Scope the session binding to its ONE owning doc's view (collabPluginsFor
  // returns [] for any non-owner / null uid). Without this, every pane built
  // while a session is active binds to the session's shared LoroDoc and gets
  // overwritten with the session doc (multi-pane document fusion).
  plugins.push(...collabPluginsFor(targetUid));
  return plugins;
}

// Route undo/redo to the FOCUSED doc's session (if it owns undo). These keymaps
// only fire on the focused view, whose record uid is activeDocIdentity's.
const collabUndo: Command = (state, dispatch, viewArg) =>
  collabPluginSourceFor(activeDocIdentity().sessionUid)?.undo(state, dispatch, viewArg) ?? false;
const collabRedo: Command = (state, dispatch, viewArg) =>
  collabPluginSourceFor(activeDocIdentity().sessionUid)?.redo(state, dispatch, viewArg) ?? false;

// ─── Redo, else Word-style Repeat (setting `repeatWithModY`) ──────────
// Redo always wins while there is something to redo; with the stack
// empty and the setting on, the `redo` command (Mod-Y and Mod-Shift-Z
// by default, rebindable) re-runs the last editing action at the
// selection (see repeat-last-action.ts).
// Read mode: a no-op that still claims the key (nothing may edit).
/** Feed one more press of `key` through the app's own key handlers
 *  (tag-boundary rules, enter styles, indent, table cells, node-select
 *  guards); false if none claimed it. */
function replayKeyDown(v: EditorView, key: RepeatKey): boolean {
  const shift = key === 'Shift-Tab';
  const name = shift ? 'Tab' : key;
  const event = new KeyboardEvent('keydown', { key: name, code: name, shiftKey: shift, bubbles: true, cancelable: true });
  return v.someProp('handleKeyDown', (f) => f(v, event)) === true;
}
const runRepeat = (v: EditorView | undefined): boolean =>
  !!v && repeatLastAction(v, (id) => runRibbonCommandById(id as AnyCommandId), replayKeyDown);
const redoOrRepeat: Command = (state, dispatch, viewArg) => {
  if (!settings.get('repeatWithModY') || docRedoDepth(state) > 0) return readModeAwareRedo(state, dispatch, viewArg);
  if (readModePlugin.getState(state)?.on) return true;
  return runRepeat(viewArg);
};
const collabRedoOrRepeat: Command = (state, dispatch, viewArg) => {
  const src = collabPluginSourceFor(activeDocIdentity().sessionUid);
  if (!settings.get('repeatWithModY') || !src || src.canRedo()) return collabRedo(state, dispatch, viewArg);
  if (readModePlugin.getState(state)?.on) return true;
  return runRepeat(viewArg);
};

let voiceController: VoiceController | null = null;
function getVoiceController(): VoiceController {
  voiceController ??= new VoiceController({
    getView: getActiveView,
    ribbonCtx: ribbonContext,
    // The editor's own undo path — the CRDT undo manager inside a live
    // session, plain history otherwise — so a spoken `undo` ≡ Mod-Z.
    undo: () => {
      const v = getActiveView();
      if (!v) return false;
      const cmd = collabPluginSourceFor(activeDocIdentity().sessionUid)?.ownsUndo() ? collabUndo : readModeAwareUndo;
      return cmd(v.state, v.dispatch.bind(v), v);
    },
    onCalibrate: () => void openVoiceCalibration(getVoiceController()),
  });
  return voiceController;
}
setVoiceCalibrationOpener(() => void openVoiceCalibration(getVoiceController()));
// Hold-to-dictate: the chord is a setting; the listener is global so a
// pedal or key works whatever has focus while a session is on.
installHoldToDictate({
  getKey: () => settings.get('voiceDictateKey'),
  getMode: () => (settings.get('voiceDictateToggle') ? 'toggle' : 'hold'),
  isDictating: () => getVoiceController().isDictating(),
  isActive: () => getVoiceController().isActive,
  begin: () => getVoiceController().beginDictation(),
  end: () => getVoiceController().endDictation(),
});

function mountView(doc: PMNode, threads: Thread[] = [], prebuilt?: EditorState): void {
  // Whatever this window showed before, it no longer follows it.
  remoteWindow?.leave();
  remoteWindow = null;
  if (view) {
    editorDragSurface.detach();
    view.destroy();
  }
  const state = prebuilt ?? EditorState.create({
    doc,
    schema,
    // Single-doc/mobile main view: its uid is the session-owner identity when a
    // session is active on this window (matches getOwnerUid = singleDocHost.uid).
    plugins: buildEditorPlugins(singleDocHost.uid),
  });
  view = new EditorView(editorEl, {
    state,
    nodeViews: editorNodeViews,
    // NO `editable` prop: read mode is enforced by the read-mode
    // plugin's filterTransaction, with the view kept editable so the
    // caret is placeable and Space/Enter reading markers work — the
    // design documented in read-mode-plugin.ts and what multi-pane
    // panes already do. The old `editable: () => !readMode` here
    // predated that design (2026-05-09 vs 2026-06-08) and quietly
    // diverged single-pane: contenteditable=false also makes PM's
    // view.focus() a DOM no-op (2026-07-27 focus audit).
    // Browser's built-in spellcheck stays OFF — `editorSpellcheck` is
    // served by the custom viewport checker (viewport-spellcheck.ts),
    // which also catches imported text and renders under Wayland.
    attributes: { spellcheck: 'false' },
    dispatchTransaction(this: EditorView, tx) {
      // Only the current, fully-mounted view processes transactions. PM
      // invokes this as `dispatchTransaction.call(theView, tx)`, so `this`
      // is the view the transaction was dispatched to. During a re-mount
      // the module-level `view` still points at the PREVIOUS (just
      // destroyed) view while the replacement is under construction — and
      // a plugin that dispatches from its own `view()` setup (the
      // highlight-frequency mount scan is one) fires right then. Reading
      // the stale `view` would apply that fresh-doc transaction to the old
      // view's state and throw "Applying a mismatched transaction" (the
      // home-screen New/Open failure). The same guard also drops a late
      // dispatch from a torn-down view (a pending timer/rAF) so it can't
      // write into its replacement. Until `view` is assigned to this
      // instance, drop the transaction — matching the historical
      // first-mount behavior where `view` was null and the dispatch no-op'd.
      if (this !== view) return;
      // Stamp collab metas (sync-origin on the Loro binding's remote
      // transactions) BEFORE apply so every filterTransaction sees them.
      // No-op when no session is active.
      tagCollabTransaction(tx);
      // A user edit inside a region an AI op has leased is rejected and the
      // locked region flashes. AI writes carry a bypass tag, so they pass.
      if (coordinatorBlocks(view.state, tx)) {
        flashLockedLeases(view, tx);
        return;
      }
      // A document shown in several windows: its changes go to the
      // document (which shows them here at once and reconciles); what
      // comes back arrives through this same function, already stamped.
      if (remoteWindow?.concerns(tx)) {
        remoteWindow.dispatch(tx);
        return;
      }
      const prevState = view.state;
      const prevCommentsState = commentsKey.getState(prevState);
      const prevDivergedSet = transclusionDivergenceKey.getState(prevState)?.diverged;
      const next = view.state.apply(tx);
      view.updateState(next);
      // The divergence set updates via a meta transaction (no doc change), so the
      // docChanged-gated nav rebuild below wouldn't pick it up. Rebuild the nav
      // when the set's identity changes (new Set only on a real change) so the
      // "source updated" dots appear/clear. Doc edits keep the same Set ref, so
      // this doesn't double up with the docChanged rebuild.
      if (transclusionDivergenceKey.getState(next)?.diverged !== prevDivergedSet) {
        scheduleHeavyUpdate();
      }
      if (tx.docChanged) {
        // Suppress persistence while the benchmark drives temporary edits — they
        // are reverted from a snapshot, must never reach disk, and shouldn't
        // mark the doc dirty (see beginBenchmark/endBenchmark).
        if (!isBenchmarkActive()) {
          currentDoc = next.doc;
          markNonPristineStarter();
          // A patch from the file on disk (disk-auto-apply.ts) IS the saved
          // state: not an edit, so no dirty flag and no autosave write-back.
          if (!tx.getMeta(DISK_SYNC_META)) {
            markCurrentDocDirty();
            // Re-arm the autosave debounce. No-ops when the setting
            // is off, so the call is cheap to fire unconditionally.
            notifyEditForAutosave();
          }
        }
        // The cached whole-doc word count is now stale. Null it so a
        // selection collapse before the debounced recount re-walks the
        // doc rather than showing a stale total (the debounced
        // scheduleHeavyUpdate repopulates it on the next idle flush).
        lastWholeDocWords = null;
      }
      // Selection-mirroring chrome: only when something it displays could
      // have changed (doc, selection, storedMarks — settings changes have
      // their own refresh path), coalesced to one fused walk per frame.
      // Meta-only ticks (spellcheck, comments GC, collab leases) skip it.
      if (
        tx.docChanged ||
        !prevState.selection.eq(next.selection) ||
        prevState.storedMarks !== next.storedMarks
      ) {
        scheduleSelectionChromeRefresh();
      }
      // Doc-walking work (nav rebuild, word count, comments column
      // refresh, comments-plugin orphan GC) is all O(doc) and the
      // dominant per-keystroke cost on big docs. Debounce it, and run
      // it only when the doc actually changed: skipping selection-only
      // transactions avoids rebuilding the nav's `<li>`s on every
      // cursor move and keeps a plain nav click from re-rendering the
      // outline mid-double-click.
      if (tx.docChanged && !isBenchmarkActive()) {
        needsCommentsGC = true;
        scheduleHeavyUpdate();
        // Keep the nav pane's cached heading positions in lockstep with the doc
        // so the caret-tracking below compares against current positions, not
        // the pre-edit ones the debounced rebuild hasn't refreshed yet —
        // otherwise the highlight flickers to the next heading while you type
        // on the line just above it.
        navPanel.remapPositions(tx.mapping);
        // A drag in flight follows the edit (a partner's, mid-session).
        dragController.mapThrough(view, tx.mapping);
        // Headings that ARRIVE via sync (a joined session's initial fill,
        // a partner's additions mid-session) fold to the pane's current
        // depth instead of landing fully expanded. Synchronous, before
        // the debounced rebuild — the hook diffs against lastSeenIds,
        // which any intervening render would refresh (see its JSDoc).
        if (isSyncOrigin(tx)) navPanel.applyMaxLevelToNewHeadings();
      }
      // Selection-only changes refresh just the word-count readout so
      // the read time reflects the selection immediately instead of
      // waiting for the next edit. `liveSelectionWordCount` only needs
      // it when a range is involved on either side (plain cursor moves
      // can't change a selection count); `liveContainerReadTime` needs
      // every selection change, cursor moves included — the enclosing
      // container follows the caret. (`liveRemainingReadTime` counts from
      // the scroll position, so a caret move needs no refresh for it: a
      // scroll it causes refreshes through `watchScrollForRemaining`.)
      // Both reuse the cached whole-doc count (no doc walk); the container
      // count is itself cached per container.
      else if (
        !prevState.selection.eq(next.selection) &&
        ((settings.get('liveSelectionWordCount') &&
          (!prevState.selection.empty || !next.selection.empty)) ||
          settings.get('liveContainerReadTime'))
      ) {
        refreshWordCount({ selectionOnly: true });
      }
      // Comments column refresh on doc / plugin-state change is
      // debounced via the column's own scheduleRender (matches the
      // 200ms heavy-update cadence).
      if (commentsColumn && (tx.docChanged || commentsKey.getState(next) !== prevCommentsState)) {
        commentsColumn.scheduleRender();
      }
      // Cursor → active-thread tracking. `threadIdAtCursor` reads
      // the cursor's marks (O(1)); `setActiveThread` with the default
      // 'cursor' flavor schedules a debounced render instead of
      // running one synchronously.
      if (commentsColumn && (prevState.selection !== next.selection || tx.docChanged)) {
        const id = threadIdAtCursor(next);
        commentsColumn.setActiveThread(id);
      }
      // Caret-tracking for the nav pane: highlight the heading whose
      // section contains the cursor. Gate on selection-position
      // change (cheap) so a transaction that only mutated content
      // away from the cursor doesn't pay the find-heading walk.
      // `prevState.selection.from !== next.selection.from` rather
      // than `prevState.selection !== next.selection` because a
      // selection object can be a new instance (after doc map) for
      // the same effective caret position; we only care about the
      // position itself.
      // Also refire when the live-view node-selection changes even if `from`
      // held steady (a cursor just before a live view and a NodeSelection on it
      // share a position) so the window's nav highlight tracks it.
      const nextSelfRef = selfRefSelectionPos(next);
      if (
        prevState.selection.from !== next.selection.from ||
        selfRefSelectionPos(prevState) !== nextSelfRef
      ) {
        navPanel.setCaretHeading(next.selection.from, nextSelfRef);
      }
    },
  });
  // Hydrate comments plugin state from the import. A separate
  // transaction (with addToHistory: false inside `loadThreads`)
  // keeps load out of the undo stack.
  if (threads.length > 0) {
    view.dispatch(loadThreads(view.state, threads));
  }
  currentDoc = doc;
  navPanel.attach(view);
  // Sync visible state with the persisted setting on every mount.
  const startVisible = settings.get('commentsVisible');
  if (commentsColumnEl) commentsColumnEl.hidden = !startVisible;
  if (commentsToggleBtn) {
    commentsToggleBtn.setAttribute('aria-pressed', startVisible ? 'true' : 'false');
  }
  if (commentsColumn) commentsColumn.render();
  // Editor drop surface — renders drop indicators in the editor when
  // a nav-pane drag is active, and exposes a hit-test the nav drag
  // handler queries during pointermove.
  editorDragSurface.attach(view, editorEl);
  // Publish editor width as `--pmd-card-intrinsic-width` so cards
  // and heading containers (which have `content-visibility: auto`)
  // can use it as their intrinsic-width when skipped off-screen.
  // Window-resize + explicit triggers (nav drag fires through the
  // settings subscriber). Deliberately NOT a ResizeObserver — see
  // the doc comment on `syncCardIntrinsicWidth` for why.
  setupCardIntrinsicWidthSync();
  exportBtn.disabled = false;
  // Initial paint: do the heavy update synchronously so the user sees
  // the right thing immediately on doc load.
  navPanel.update(doc);
  refreshWordCount();
  refreshFontSizeDisplay();
  refreshFormattingPanelButtonStates();
  syncNumberingButtons();
  // Push the current `settings.readMode` value through the full
  // apply path now that `view` exists — `applyReadMode` ran at
  // module init time before this view was constructed (so its
  // `view.setProps` / plugin dispatch were skipped) and the
  // plugin's local state defaults to OFF. Re-applying here lands
  // both the editable flag AND the plugin's text-hiding
  // decoration set in their correct on/off state for the
  // persisted setting.
  applyReadMode(settings.get('readMode'));
  // Reset scroll on both the nav pane and the editor so a
  // freshly-mounted doc starts at the top. Single-doc's scroll
  // container is `#app` (`position: fixed` + `overflow-y: auto`);
  // multi-pane has per-pane `.pmd-pane-body` scrollers that the
  // shell already resets on its own. Without this, opening one
  // doc and then another lands you at whatever scroll position
  // the previous doc was last in.
  navPanel.scrollToTop();
  appEl.scrollTop = 0;
  // Re-resolve this doc's flashcard highlights once the caller has set
  // the doc identity (adoptDocId runs synchronously right after
  // mountView returns, so defer a frame). No-op when the column is
  // closed (lazy per SPEC §4.2).
  requestAnimationFrame(() => commentsColumn?.refreshFlashcardAnchors());
}

/** Publish `#editor`'s current width as `--pmd-card-intrinsic-width`
 *  so cards and heading containers (which use
 *  `content-visibility: auto`) render their skipped-placeholder box
 *  at the editor's real width rather than a fixed pixel fallback.
 *
 *  Driven by explicit triggers — initial mount, window resize, and
 *  the settings subscriber (which fires on nav-rail drags via the
 *  `navWidth` setting). NOT a ResizeObserver: the variable write
 *  triggers a layout pass on every card, and observer-driven
 *  updates produced a hard feedback loop where the editor's
 *  measured width crept up each iteration after the user clicked
 *  into the editor. Explicit triggers can't re-fire from our own
 *  mutations. */
// (State for these lives up next to applyMaxTextWidth — a boot-time
// applyMaxTextWidth call reaches scheduleSyncCardIntrinsicWidth, and
// `let` state declared down here would still be in its temporal dead
// zone at that point.)

function syncCardIntrinsicWidth(): void {
  if (!editorEl || editorEl.hidden) return;
  // Measure the actual ProseMirror element's content area (clientWidth
  // minus its computed horizontal padding) when the view is mounted —
  // that's the box cards lay out into, so it's the right value for the
  // `contain-intrinsic-width` fallback. `editorEl.offsetWidth` would
  // include scrollbar gutter and ignore PM's inner padding, which
  // overshoots a card's actual width.
  let width = 0;
  if (view) {
    const pmEl = view.dom as HTMLElement;
    const cs = getComputedStyle(pmEl);
    const padL = parseFloat(cs.paddingLeft) || 0;
    const padR = parseFloat(cs.paddingRight) || 0;
    width = Math.round(pmEl.clientWidth - padL - padR);
  } else {
    width = Math.round(editorEl.clientWidth);
  }
  if (width <= 0) return;
  if (width === lastCardIntrinsicWidth) return;
  lastCardIntrinsicWidth = width;
  editorEl.style.setProperty('--pmd-card-intrinsic-width', `${width}px`);
}

/** Coalesce sync triggers landing in the same tick into a single
 *  rAF read, so we measure once after layout settles. */
function scheduleSyncCardIntrinsicWidth(): void {
  if (cardIntrinsicWidthRaf !== null) return;
  cardIntrinsicWidthRaf = requestAnimationFrame(() => {
    cardIntrinsicWidthRaf = null;
    syncCardIntrinsicWidth();
  });
}

function setupCardIntrinsicWidthSync(): void {
  if (cardIntrinsicWidthInstalled) {
    scheduleSyncCardIntrinsicWidth();
    return;
  }
  cardIntrinsicWidthInstalled = true;
  window.addEventListener('resize', scheduleSyncCardIntrinsicWidth);
  scheduleSyncCardIntrinsicWidth();
}

/** Exposed for the global settings subscriber — fires on nav drag
 *  (navWidth change), zoom change, etc. that move the editor's
 *  available width without raising a window resize event. */
export function notifyEditorLayoutChanged(): void {
  if (!cardIntrinsicWidthInstalled) return;
  scheduleSyncCardIntrinsicWidth();
}

let pendingHeavyUpdate: IdleHandle | null = null;
const HEAVY_UPDATE_DELAY_MS = 200;

/** Set when a doc-changing transaction has fired since the last
 *  `scheduleHeavyUpdate` flush. Drives the comments-plugin orphan
 *  GC walk — O(doc), so it runs once per idle period and only when
 *  the doc actually moved, never per keystroke. */
let needsCommentsGC = false;

function scheduleHeavyUpdate(): void {
  if (pendingHeavyUpdate !== null) cancelIdle(pendingHeavyUpdate);
  // Schedule via requestIdleCallback (setTimeout fallback) so the
  // nav / word-count / GC burst runs only when the browser has frame
  // budget to spare — a fixed timer would fire regardless of whether
  // the browser is busy and collide with paint frames.
  pendingHeavyUpdate = scheduleIdle(() => {
    pendingHeavyUpdate = null;
    if (!view) return;
    navPanel.update(view.state.doc);
    // Re-apply the caret highlight now that `update()` has rebuilt
    // `liEntries` with fresh positions. The synchronous `setCaretHeading`
    // in `dispatchTransaction` ran against stale positions (it fires
    // before this debounced rebuild) — fine for small edits, but a
    // structural change like a drag-move leaves the wrong heading
    // highlighted until the next caret movement. Re-running here against
    // the rebuilt positions corrects it. Positional resync, not a caret
    // move → an explicit nav multi-select survives (the numbering
    // toggles edit the selected cards, which lands here).
    navPanel.setCaretHeading(view.state.selection.from, selfRefSelectionPos(view.state), {
      preserveMultiSelect: true,
    });
    refreshWordCount();
    if (needsCommentsGC) {
      needsCommentsGC = false;
      gcOrphanThreads(view);
    }
  }, HEAVY_UPDATE_DELAY_MS);
}

/** Journal-carried on-disk baselines for docs about to mount from a
 *  journal (recovery sidebar, startup recovery, mode-switch respawn),
 *  keyed by path. The path registration that follows the mount hands
 *  them to main, which adopts one only when the file still matches it
 *  (see apps/desktop/src/doc-writes.ts `claimBaseline`) — so a
 *  recovered document is not "unknown" and its first save does not
 *  needlessly keep both. */
const pendingJournaledBases = new Map<string, DiskBase>();
export function rememberJournaledBase(handle: unknown, base: DiskBase | undefined): void {
  if (typeof handle === 'string' && handle && base) pendingJournaledBases.set(handle, base);
}
function takeJournaledBase(handle: string): DiskBase | null {
  const b = pendingJournaledBases.get(handle) ?? null;
  pendingJournaledBases.delete(handle);
  return b;
}

/** Register `handle` with main — cross-window ownership AND the
 *  changed-on-disk baseline — and reflect how the baseline was obtained
 *  (plus the cloud provider) in the badge. Shared by both layouts;
 *  always re-claims, so a Reload from disk re-registers to adopt the
 *  fresh read. */
export async function registerDocPath(handle: string, opts: { inherit?: boolean } = {}): Promise<void> {
  const electron = getElectronHost();
  if (!electron) return;
  try {
    const res = await electron.openPathRegister(handle, {
      journaledBase: takeJournaledBase(handle),
      ...(opts.inherit ? { inherit: true } : {}),
    });
    if (res) noteDocRegistered(handle, res.claim, res.provider);
    // The file was open under Compare documents in another window, and the
    // window you are in now has taken the claim: say so, with a way there.
    if (res?.compareWindowId !== undefined) {
      showAlsoInCompareNotice(handle, res.compareWindowId, electron.focusWindow?.bind(electron), showToast);
    }
  } catch (err) {
    console.warn('Path registration failed:', err);
  }
}
export function releaseDocPath(handle: string): void {
  const electron = getElectronHost();
  if (!electron) return;
  void electron.openPathRelease(handle);
  noteDocReleased(handle);
}

/** The single-doc session's document host (document-host.ts): ONE
 *  long-lived object, re-pointed at whichever document is open. It holds
 *  what used to be the module-level `currentDoc*` values —
 *
 *    - `filename`: the file's name, so Save As can default to it; set
 *      on import, updated on Save / Save As;
 *    - `handle`: where Save writes silently (absent → Save falls through
 *      to Save As); change it through `setCurrentDocHandle`;
 *    - `format`: whether Save goes through `toDocx` or the native
 *      serializer; null for a doc never saved;
 *    - `uid`: the session id keying the crash-recovery journal,
 *      regenerated whenever a fresh doc replaces the current one (New,
 *      Open, recovery from a different journal);
 *    - `docId`: the Learn layer's stable id — read from the file on
 *      open, minted on first save or forked on Save As; null for a
 *      never-saved doc (its annotations key to `uid` until
 *      `ensureActiveDocId` rekeys them);
 *
 *  — plus the unsaved-changes flag and the journal + autosave debounces,
 *  shared with the three-pane shell's per-record hosts. */
const singleDocHost: DocumentHost = new DocumentHost(
  { uid: newSessionDocUid(), filename: null, handle: null, format: null, docId: null },
  {
    io: documentIo,
    view: () => view ?? null,
    autosaveEnabled: () => settings.get('autosaveEnabled'),
    keepBoth: (originalHandle, bytes, uid) =>
      keepBothForActiveFile(
        { handle: originalHandle, filename: singleDocHost.filename, format: singleDocHost.format ?? 'cmir' },
        bytes,
        uid,
      ),
    adoptFile: (uid, filename, handle, format) => commitSaveResultFor(uid, filename, handle, format),
    onAutosaved: () => {
      announceSavedToSiblingWindows();
      flashSaveSuccess();
      reportAutosaveSuccess();
    },
    onAutosaveFailure: (err) => reportAutosaveFailure(singleDocHost.displayName, err),
    onAutosavePaused: () => refreshAutosaveBtn(),
    // An attempt handles its own write errors, but a throw from its
    // guard lines used to reject the chain — after which every later
    // run silently skipped and autosave was dead for the session while
    // its button stayed lit. Those go here instead.
    onAutosaveCrash: (err) =>
      reportAutosaveFailure(singleDocHost.displayName, err, {
        promptConflict: () => void runSaveFlow(),
      }),
  },
);
/** Set the single-doc file handle (on open, when the host hands one
 *  out, and on Save As). Goes through here so the cross-window
 *  duplicate-open guard stays in sync (Electron only): the old
 *  path-claim is released and the new one registered with main, so
 *  opening the same file in a different window can detect + focus this
 *  window instead. */
function setCurrentDocHandle(next: unknown | null): void {
  const prev = singleDocHost.handle;
  singleDocHost.handle = next;
  // Keep the transclusion refresh resolver's view→docPath map current.
  if (view) setViewDocPath(view, typeof next === 'string' ? next : null);
  if (prev === next) return;
  if (typeof prev === 'string' && prev) releaseDocPath(prev);
  if (typeof next === 'string' && next) void registerDocPath(next);
  reportSingleDocWorkspace();
}

/** The active doc's persistent docId + session uid — mode-aware. In
 *  multi-pane this is the focused pane's record; in single-doc the
 *  single-doc host's. */
function activeDocIdentity(): { docId: string | null; sessionUid: string } {
  if (multiDocActive && multiDocGetFocusedFile) {
    const f = multiDocGetFocusedFile();
    if (f) return { docId: f.docId, sessionUid: f.uid };
  }
  return { docId: singleDocHost.docId, sessionUid: singleDocHost.uid };
}

/** The uid of the doc a save would act on right now. A save flow pins this
 *  at its start and compares it again before it serializes (which reads
 *  the focused view) and before it commits, so focus moving to another
 *  pane mid-save can never write one doc's bytes to another doc's file or
 *  hand a doc's new path to the wrong pane. */
function focusedDocUid(): string {
  return activeDocIdentity().sessionUid;
}

/** `activeDocIdentity` for a pinned doc. Null when that doc is gone. */
function docIdentityForUid(uid: string): { docId: string | null; sessionUid: string } | null {
  if (multiDocActive && multiDocGetFileForUid) {
    const f = multiDocGetFileForUid(uid);
    return f ? { docId: f.docId, sessionUid: f.uid } : null;
  }
  return uid === singleDocHost.uid ? { docId: singleDocHost.docId, sessionUid: singleDocHost.uid } : null;
}

/** `activeFile` for a pinned doc. Null when that doc is gone. */
function fileForUid(
  uid: string,
): { filename: string | null; handle: unknown | null; format: 'cmir' | 'docx' | null } | null {
  if (multiDocActive && multiDocGetFileForUid) {
    const f = multiDocGetFileForUid(uid);
    return f ? { filename: f.filename, handle: f.handle, format: f.format } : null;
  }
  return uid === singleDocHost.uid
    ? { filename: singleDocHost.filename, handle: singleDocHost.handle, format: singleDocHost.format }
    : null;
}

/** Find the live view for a doc open anywhere in THIS window — any pane
 *  in multi-pane, the single view in single-doc — regardless of focus.
 *  Returns null when no open doc has that id.
 *
 *  `raise` is what separates `/jump` from every other route that resolves
 *  a pane: raising surfaces a background record so the user can see where
 *  the jump landed, which is the user's own request, whereas `/replace`
 *  and `/insert-after` both promise not to disturb what is on screen. It defaults off so a new caller is quiet unless it says
 *  otherwise. Single-doc has nothing to raise and ignores it. */
function findViewForDocId(docId: string, opts?: { raise?: boolean }): EditorView | null {
  if (multiDocActive && multiDocFindViewForDocId) return multiDocFindViewForDocId(docId, opts);
  return singleDocHost.docId === docId ? getActiveView() : null;
}

/** Write the active doc's persistent docId back into its record
 *  (focused pane in multi-pane, module global in single-doc). */
function setActiveDocId(docId: string): void {
  if (multiDocActive && multiDocSetFocusedDocId) {
    multiDocSetFocusedDocId(docId);
    return;
  }
  singleDocHost.docId = docId;
}

/** `setActiveDocId` for a pinned doc (see `focusedDocUid`). */
function setDocIdForUid(uid: string, docId: string): void {
  if (multiDocActive && multiDocSetDocIdForUid) {
    multiDocSetDocIdForUid(uid, docId);
    return;
  }
  if (uid === singleDocHost.uid) singleDocHost.docId = docId;
}

/** A save found, before it serialized, that focus had moved to another
 *  doc. Nothing has been written; say so rather than saving the wrong
 *  document. Always reads as a failed save. */
function abortSaveForFocusChange(): false {
  void alertDialog(
    'Save cancelled: you switched to another document while it was starting. Nothing was written. Switch back and save again.',
  );
  return false;
}

/** The docId to ground new annotations against right now — the persistent
 *  docId once saved, else the session uid (rekeyed onto the real docId at
 *  first save). Used by Create Flashcard / Ask AI. */
function activeAnnotationDocId(): string {
  const { docId, sessionUid } = activeDocIdentity();
  return docId ?? sessionUid;
}

/** Return the active doc's stable id, minting one (and rekeying any
 *  pre-save annotations off the session uid) on first save / first
 *  flashcard of a never-saved doc. Works in both layouts. */
function ensureActiveDocId(): string {
  const { docId, sessionUid } = activeDocIdentity();
  if (docId) return docId;
  const id = crypto.randomUUID();
  learnStore.rekeyDoc(sessionUid, id);
  setActiveDocId(id);
  return id;
}

/** The persistent docId to embed on a save — never the session uid (a
 *  never-saved doc writes no identity). */
function activeSavedDocId(): string | undefined {
  return activeDocIdentity().docId ?? undefined;
}

/** Stamp `docId` straight into the active file on disk — minimal +
 *  lossless (adds the `.docx` custom property / `.cmir` field without
 *  re-rendering the body), so a flashcard created in a file CardMirror
 *  didn't author survives a reload without a manual save. No-op on the
 *  web edition, for never-saved docs (no handle), or when the file
 *  already carries an id (it was adopted on open). Best-effort:
 *  failures just leave the id in memory (a later save persists it).
 *  Reads from disk, so unsaved in-editor edits are untouched. */
async function stampActiveFileDocId(docId: string): Promise<void> {
  const electron = getElectronHost();
  if (!electron) return;
  const f = activeFile();
  if (typeof f.handle !== 'string' || !f.handle) return;
  try {
    const read = await electron.readFileAtPath(f.handle);
    if (!read) return;
    if (await readDocIdFromBytes(read.bytes, read.format)) return; // already has one
    const stamped = await stampDocId(read.bytes, read.format, docId);
    await getHost().saveExisting(f.handle, stamped);
  } catch (err) {
    console.warn('Failed to stamp docId into file:', err);
  }
}

/** Adopt the docId read from an opened file (null ⇒ minted on next save)
 *  and register the doc so the Learn "By file" view + open-in-context can
 *  find it. */
function adoptDocId(docId: string | null, name: string, handle: unknown, format: 'cmir' | 'docx' | null): void {
  singleDocHost.docId = docId;
  if (docId) {
    learnStore.registerDoc({ docId, path: typeof handle === 'string' ? handle : null, name, format });
  }
  void checkSessionRejoinForOpenedDoc(docId);
}

/** RoomIds currently mid-prompt — a re-open while the dialog is up
 *  must not stack a second one. */
const rejoinPromptsInFlight = new Set<string>();

/** Open-from-disk rejoin gate. A file whose docId matches a resumable
 *  session record must not be edited outside its session while the
 *  session lives — silent divergence: two copies under one name, no
 *  merge between them. Exactly two doors, per the settled design:
 *  REJOIN (bind the session into this just-opened doc — clean from
 *  disk, so nothing local is lost) or LEAVE (discard this window's
 *  session record and continue with the file, divergence accepted
 *  explicitly). Esc/cancel counts as Rejoin — the non-destructive
 *  door; there is deliberately no "just edit locally" option. */
export async function checkSessionRejoinForOpenedDoc(
  docId: string | null,
  openedUid?: string,
): Promise<void> {
  if (!docId) return;
  let records: Awaited<ReturnType<typeof listSessionRecords>>;
  try {
    records = await listSessionRecords();
  } catch {
    return; // storage unavailable — nothing to offer
  }
  const record = records.find((r) => (r.docId ?? null) === docId);
  if (!record || rejoinPromptsInFlight.has(record.roomId)) return;
  // Session already live in this window → its copy is already open;
  // don't prompt, just say so.
  const loaded = await collabUiModule;
  if (loaded?.roomLiveInWindow(record.roomId)) {
    showToast('This document\u2019s co-editing session is already open in this window.');
    return;
  }
  rejoinPromptsInFlight.add(record.roomId);
  try {
    const choice = await promptForRouteChoice<'rejoin' | 'leave'>({
      message: 'This document has a co-editing session',
      detail:
        'It was saved from a live session. Editing it outside the session would ' +
        'split it into two diverging copies with the same name.',
      choices: [
        {
          value: 'rejoin',
          label: 'Rejoin session',
          description: 'Reconnect — this document becomes the live session copy.',
        },
        {
          value: 'leave',
          label: 'Leave session',
          description: 'Forget the session here and keep this file as an independent copy.',
        },
      ],
      cancelLabel: 'Rejoin session',
    });
    if (choice === 'leave') {
      await deleteSessionRecord(record.roomId);
      showToast('Left the session \u2014 this copy is now independent.');
      return;
    }
    // 'rejoin' or Esc/cancel: bind the session into the doc just opened.
    const m = await loadCollabUi();
    // Multi-pane: pin the deps to the pane the file was opened into —
    // existingDoc resume never runs the slot picker, so the uid must
    // come from the open, not from a doc-creation that won't happen.
    const deps = multiDocActive ? makeMultiPaneSessionDeps(openedUid) : collabDeps;
    await m.resumeSessionFlow(deps, record.roomId, { existingDoc: true });
  } finally {
    rejoinPromptsInFlight.delete(record.roomId);
  }
}

/** True while this window is still showing the untouched
 *  onboarding starter doc. False after any user action that makes
 *  the doc "real" — edit, Open, New, Save, recovery. In windows
 *  mode (single-doc + Electron), Open and New replace the doc
 *  in-place when this is true (so first launch doesn't strand a
 *  redundant starter window) and spawn fresh windows when this
 *  is false. Multi-pane mode ignores the flag. */
let isPristineStarter = true;

/** Mark the current window as having had a substantive user
 *  action (edit / Open / New / Save / Recover). Once non-pristine,
 *  subsequent Opens / News spawn new windows on hosts that
 *  support it. */
function markNonPristineStarter(): void {
  isPristineStarter = false;
}

function markCurrentDocDirty(): void {
  singleDocHost.noteEdit();
}

// ── Several windows of one document (single-pane New Window) ─────────
// See remote-window.ts. The document moves to the background document
// host when its second window opens and stays there until the last one
// closes. The windows are numbered in the order they opened; the first
// does the file work and the others ask it to.

/** `Name:2` while the document is open in several windows (Word's
 *  convention); the bare name otherwise. */
function withViewNumber(name: string): string {
  return hasSiblingWindows() && remoteWindow!.number > 0 ? `${name}:${remoteWindow!.number}` : name;
}

type SiblingNote =
  | { t: 'please-save' }
  /** The window closing held the speech-document pin: the lowest-
   *  numbered window left takes it. */
  | { t: 'take-speech' }
  /** The cloud badge's state, from the window doing the file work. */
  | { t: 'disk'; handle: string; info: DocDiskInfo | null }
  /** A "changed on disk" decision made in a window that does not do
   *  the file work. */
  | { t: 'disk-choice'; choice: 'theirs' | 'mine' | 'both' }
  | { t: 'saved'; version: number; filename: string | null; handle: unknown | null; format: 'cmir' | 'docx' | null; docId: string | null };

function remoteWindowDeps(): Parameters<typeof RemoteWindow.handOff>[1] {
  let wasPrimary = true;
  return {
    schema,
    state: () => view!.state,
    apply: (tr) => view!.dispatch(tr),
    setState: (state) => view!.updateState(state),
    viewPlugins: () => buildEditorPlugins(singleDocHost.uid, { history: false }),
    onViews: () => {
      const rw = remoteWindow;
      if (rw && rw.primary && !wasPrimary) {
        // The window that did the file work closed: this one takes over
        // the path claim, the journal and autosave.
        const handle = singleDocHost.handle;
        if (typeof handle === 'string' && handle) void registerDocPath(handle, { inherit: true });
        lastReportedWorkspaceKey = '';
        reportSingleDocWorkspace();
        if (singleDocHost.dirty) notifyEditForAutosave();
      }
      if (rw) wasPrimary = rw.primary;
      // A window that just joined needs the badge's current state.
      lastDiskInfoSent = null;
      sendDiskInfoToSiblingWindows();
      updateWindowTitle();
    },
    onHistory: () => scheduleSelectionChromeRefresh(),
    onNote: (raw, from) => {
      const note = raw as SiblingNote;
      if (note.t === 'please-save') {
        if (!remoteWindow?.primary) return;
        // The pulse belongs to the window where Save was pressed.
        quietSaveFlash = true;
        void runSaveFlow().finally(() => {
          quietSaveFlash = false;
        });
      } else if (note.t === 'disk') {
        if (!remoteWindow?.primary) setDiskInfo(note.handle, note.info);
      } else if (note.t === 'disk-choice') {
        const handle = singleDocHost.handle;
        if (!remoteWindow?.primary || typeof handle !== 'string' || !handle) return;
        void (async () => {
          if (note.choice === 'theirs') await reloadActiveFromDisk(handle);
          else if (note.choice === 'mine') await saveActiveForcingDisk();
          else await saveActiveAsConflictedCopy();
          announceSavedToSiblingWindows();
        })();
      } else if (note.t === 'take-speech') {
        if (remoteWindow?.lowestAfter(from)) getSpeechDocResolver().setSpeechByUid(singleDocHost.uid);
      } else if (note.t === 'saved') {
        // A save landed through another window: follow its result.
        singleDocHost.filename = note.filename;
        if (remoteWindow?.primary) {
          // Save As done in another window gave the document a new
          // file: this window does the file work, so it takes the path.
          setCurrentDocHandle(note.handle);
        } else {
          singleDocHost.handle = note.handle;
          if (view) setViewDocPath(view, typeof note.handle === 'string' ? note.handle : null);
        }
        if (delegatedSavePending) {
          delegatedSavePending = false;
          flashSaveSuccess();
        }
        singleDocHost.format = note.format;
        singleDocHost.docId = note.docId;
        const rw = remoteWindow;
        // Clean only if this window shows exactly what was written.
        if (rw && rw.settled && rw.version === note.version) {
          singleDocHost.setDirty(false);
          // This window keeps the crash journal; what it guarded is on disk.
          if (rw.primary) void clearCurrentJournal().catch(() => {});
        }
        updateWindowTitle();
      }
    },
    onLost: (reason) => {
      // Stand alone again with what this window shows. The shared undo
      // history lived in the host and is gone with the link.
      remoteWindow = null;
      if (view) view.updateState(view.state.reconfigure({ plugins: buildEditorPlugins(singleDocHost.uid) }));
      updateWindowTitle();
      showToast(`${reason} This window keeps its copy; undo history starts over.`);
    },
  };
}

/** `hasSiblingWindows`, checked with the host first: the answer decides
 *  whether closing asks about unsaved changes, and during a quit the
 *  other window may have closed a moment ago. */
async function hasSiblingWindowsNow(): Promise<boolean> {
  if (multiDocActive || !remoteWindow) return false;
  return (await remoteWindow.freshCount()) > 1;
}

/** The window doing the file work holds the cloud badge's state; the
 *  document's other windows show the same badge from what it sends. */
let lastDiskInfoSent: string | null = null;
function sendDiskInfoToSiblingWindows(): void {
  const rw = remoteWindow;
  if (!rw || multiDocActive || !rw.primary || rw.count < 2) return;
  const handle = singleDocHost.handle;
  if (typeof handle !== 'string' || !handle) return;
  const note = { t: 'disk', handle, info: diskInfoFor(handle) } satisfies SiblingNote;
  const key = JSON.stringify(note);
  if (key === lastDiskInfoSent) return;
  lastDiskInfoSent = key;
  rw.note(note);
}

/** Tell the document's other windows a save landed (they keep the name,
 *  location and clean state in step). */
function announceSavedToSiblingWindows(): void {
  const rw = remoteWindow;
  if (!rw || multiDocActive || singleDocHost.dirty) return;
  rw.note({
    t: 'saved',
    version: rw.version,
    filename: singleDocHost.filename,
    handle: typeof singleDocHost.handle === 'string' ? singleDocHost.handle : null,
    format: singleDocHost.format,
    docId: singleDocHost.docId,
  } satisfies SiblingNote);
}

/** This window stops being a view (it is closing or showing something
 *  else). If it did the file work, the next window takes that over: the
 *  path claim is released here so the other can take it. */
async function leaveSiblingWindows(): Promise<void> {
  const rw = remoteWindow;
  if (!rw) return;
  await rw.whenSettled();
  const wasPrimary = rw.primary;
  if (getSpeechDocResolver().isSpeechByUid(singleDocHost.uid)) rw.note({ t: 'take-speech' } satisfies SiblingNote);
  await rw.leaveConfirmed();
  remoteWindow = null;
  if (wasPrimary) {
    singleDocHost.journal.cancel();
    singleDocHost.autosave.cancel();
    // The journal belongs to this window's session id; the window that
    // takes over writes its own.
    await clearCurrentJournal().catch(() => {});
    // The path is NOT released here: the window taking over inherits
    // the claim together with its on-disk baseline, and needs this
    // window to still hold it at that moment. Main drops whatever is
    // left when the window closes; the delayed release covers a window
    // that stays open (Close Document), and is a no-op once the other
    // window owns the path.
    const handle = singleDocHost.handle;
    singleDocHost.handle = null;
    if (typeof handle === 'string' && handle) window.setTimeout(() => releaseDocPath(handle), 3000);
  }
}

/** New Window in single-pane: a second OS window showing this document. */
async function runNewWindowSingleDoc(): Promise<void> {
  const host = getElectronHost();
  if (!host || !docHostAvailable()) {
    showToast('New Window needs the desktop app, or the three-pane workspace (Settings → Workspace).');
    return;
  }
  if (!view) return;
  if (collabPluginSourceFor(singleDocHost.uid) != null) {
    showToast('New Window is not available for a document in a co-editing session yet.');
    return;
  }
  if (!remoteWindow) {
    const rw = await RemoteWindow.handOff(singleDocHost.uid, remoteWindowDeps());
    if (!rw) {
      showToast('Could not open another window for this document.');
      return;
    }
    remoteWindow = rw;
  }
  await host.spawnWindow({
    filename: singleDocHost.filename ?? '',
    bytes: new Uint8Array(0),
    handle: typeof singleDocHost.handle === 'string' ? singleDocHost.handle : null,
    format: singleDocHost.format,
    uid: null,
    linkDoc: remoteWindow.doc,
    linkDocId: singleDocHost.docId,
    markDirty: singleDocHost.dirty,
  });
}

/** Boot of a window opened by New Window: show the document the host
 *  holds. */
async function mountLinkedWindow(payload: NonNullable<Awaited<ReturnType<ReturnType<typeof getHost>['getInitialDoc']>>>): Promise<void> {
  // The session id of THIS window (speech-doc routing, its own journal
  // if it ever does the file work); the document is named by `linkDoc`.
  const uid = newSessionDocUid();
  const deps = remoteWindowDeps();
  const rw = await RemoteWindow.join(payload.linkDoc!, deps, (state) => {
    singleDocHost.uid = uid;
    mountView(state.doc, [], state);
  });
  if (!rw) {
    mountView(makeBlankNewDoc());
    void alertDialog('That document is no longer open in another window.');
    return;
  }
  remoteWindow = rw;
  singleDocHost.filename = payload.filename || null;
  // Not `setCurrentDocHandle`: the path is claimed by the window doing
  // the file work.
  singleDocHost.handle = payload.handle;
  if (view) setViewDocPath(view, typeof payload.handle === 'string' ? payload.handle : null);
  singleDocHost.format = payload.format;
  singleDocHost.docId = payload.linkDocId ?? null;
  singleDocHost.setDirty(payload.markDirty === true);
  syncSingleDocSpeechRegistration();
  view?.focus();
  markNonPristineStarter();
  updateWindowTitle();
}
function markCurrentDocClean(): void {
  singleDocHost.resetClean();
}

/** Generate a fresh session-scoped doc UID. Used by the single-doc
 *  edit path; multi-doc DocRecords have their own newDocUid pool.
 *  Keeping the namespaces separate avoids accidental collisions
 *  even though both keys are local-scope. */
function newSessionDocUid(): string {
  return `single-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
}

/** Tracks the uid currently registered with the speech-doc resolver
 *  on behalf of this renderer's single view. `null` when no doc is
 *  mounted yet. Used by `syncSingleDocSpeechRegistration` to know
 *  what to unregister before re-registering. */
let registeredSingleDocUid: string | null = null;

/** Reconcile the speech-doc resolver with the current `view` +
 *  `singleDocHost.uid`. Call after any `mountView(...)` followed by a
 *  `singleDocHost.uid = ...` reassignment. Idempotent: registering the
 *  same uid/view pair is a no-op; switching uids unregisters the
 *  old before registering the new. In Electron mode this also
 *  drives the main-process registry via IPC. The `onSliceLanded`
 *  hook fires when an incoming speech-doc slice lands in this
 *  view — refreshes nav-panel collapse state for newly arrived
 *  headings using the configured `maxLevel`. */
function syncSingleDocSpeechRegistration(): void {
  if (!view) return;
  const resolver = getSpeechDocResolver();
  if (
    registeredSingleDocUid !== null &&
    registeredSingleDocUid !== singleDocHost.uid
  ) {
    resolver.unregisterView(registeredSingleDocUid);
  }
  resolver.registerView(singleDocHost.uid, view, {
    onSliceLanded: () => navPanel.applyMaxLevelToNewHeadings(),
  });
  registeredSingleDocUid = singleDocHost.uid;
}

/** Filename-to-format inference. Used when opening files and when
 *  defaulting the Save-As dialog's format radio. */
function formatFromFilename(name: string | null | undefined): 'cmir' | 'docx' | null {
  if (!name) return null;
  const lower = name.toLowerCase();
  if (lower.endsWith('.cmir')) return 'cmir';
  if (lower.endsWith('.docx')) return 'docx';
  return null;
}

/** Choose the PARSER for already-loaded doc bytes by sniffing them, not by the
 *  doc's `format` field. A `.docx` is a zip — its bytes start with `PK`
 *  (0x50 0x4b); native cmir is gzipped or raw JSON and never does. The `format`
 *  field is the SAVE format, NOT a reliable parser hint: in-memory and journal
 *  serializations are ALWAYS native cmir even for docx-saved docs, so a
 *  mode-switch respawn or an opened `.cmir-journal` carries cmir bytes stamped
 *  `format: 'docx'`. Sniffing the bytes is authoritative; trusting `format` here
 *  sends those cmir bytes to the Word importer, which throws "not a zip file". */
function bytesLookLikeDocx(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

/** Combined open-file filter — accepts both formats by default so
 *  the user can pick either. The native option is listed first so
 *  it's the default filter selection (most apps default to "all
 *  recognized" or the first filter; users can swap to "Word only"
 *  if they want to narrow). */
const OPEN_FILE_FILTERS = [
  { name: 'CardMirror, Word, or recovery journal', extensions: ['cmir', 'cmir-journal', 'docx'] },
  { name: 'CardMirror native (.cmir)', extensions: ['cmir'] },
  { name: 'CardMirror recovery journal (.cmir-journal)', extensions: ['cmir-journal'] },
  { name: 'Microsoft Word (.docx)', extensions: ['docx'] },
];

/** Resolve an opened file to the doc payload to mount. A `.cmir-journal` is a
 *  JSON envelope wrapping the real doc bytes (the same bytes a `.cmir` holds)
 *  plus an explicit format; decode it and open the wrapped doc as a RECOVERED,
 *  unsaved copy — `handle = null` (so Save can't silently overwrite the original
 *  `.cmir`, which may be newer or live on another machine) and `recovered: true`
 *  (so it mounts dirty and prompts before closing). Non-journal files pass
 *  through with their format inferred from the extension. Returns `'corrupt'`
 *  for an unreadable journal envelope. */
async function resolveOpenedFile(
  opened: OpenedFile,
): Promise<
  | {
      name: string;
      bytes: Uint8Array;
      handle: unknown;
      format: 'cmir' | 'docx';
      recovered: boolean;
      markDirty?: boolean;
    }
  | 'corrupt'
> {
  if (opened.name.toLowerCase().endsWith('.cmir-journal')) {
    try {
      const env = JSON.parse(new TextDecoder().decode(opened.bytes)) as {
        bytesB64?: unknown;
        format?: unknown;
        filename?: unknown;
      };
      if (typeof env.bytesB64 !== 'string') return 'corrupt';
      const bin = atob(env.bytesB64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const format: 'cmir' | 'docx' =
        env.format === 'docx'
          ? 'docx'
          : env.format === 'cmir'
            ? 'cmir'
            : formatFromFilename(typeof env.filename === 'string' ? env.filename : null) ?? 'cmir';
      let name =
        typeof env.filename === 'string' && env.filename
          ? env.filename
          : opened.name.replace(/\.cmir-journal$/i, '');
      // Carry the format's extension on the name so every downstream path (incl.
      // multi-pane, which re-derives format from the name) agrees on the format.
      if (formatFromFilename(name) !== format) name = `${name}.${format}`;
      return { name, bytes, handle: null, format, recovered: true, markDirty: opened.markDirty };
    } catch {
      return 'corrupt';
    }
  }
  const format = formatFromFilename(opened.name) ?? 'docx';
  // A GENUINELY empty file — stat size 0, e.g. Explorer's "New >
  // Microsoft Word Document" — opens as a blank document bound to its
  // path, like Word does: substitute canonical blank bytes here so every
  // downstream open path (parse, mount, multi-pane routing, spawn-window)
  // works unmodified. Cloud placeholders never take this branch (the host
  // only flags stat-0 files; a not-yet-downloaded placeholder stats at
  // its real size and keeps the "hasn't finished downloading" error).
  const bytes = opensAsBlank(opened)
    ? await blankDocumentBytes(format, makeBlankNewDoc(), {
        defaultFont: settings.get('bodyFont'),
      })
    : opened.bytes;
  return {
    name: opened.name,
    bytes,
    // Keep the handle as-is: an Electron path string OR a web FileSystemFile-
    // Handle object (so Save can write in place). Only string paths reach the
    // path-keyed stores downstream (they guard with `typeof === 'string'`).
    handle: opened.handle ?? null,
    format,
    recovered: false,
    markDirty: opened.markDirty,
  };
}

/** Save-As filter — only the chosen format's extension. Built per
 *  save call so the dialog drops to a single option matching the
 *  format radio the user picked. */
function saveFiltersForFormat(format: 'cmir' | 'docx'): { name: string; extensions: string[] }[] {
  if (format === 'cmir') {
    return [{ name: 'CardMirror native (.cmir)', extensions: ['cmir'] }];
  }
  return [{ name: 'Microsoft Word (.docx)', extensions: ['docx'] }];
}

/** The "open a doc" flow. Asks the host for a file, detects format
 *  from the extension, and routes: multi-doc mode hands off to the
 *  multi-pane shell (which shows the "send to slot N" picker);
 *  single-doc mode mounts it as the current view. */
async function runOpenFlow(): Promise<void> {
  const host = getHost();
  // Multi-select (a setting, off by default) only where every pick has
  // somewhere to go: the three-pane workspace (one slot for the batch)
  // or window mode (one window each). A web single-doc window can hold
  // one doc, so it keeps the single picker.
  const multi =
    settings.get('openMultipleFiles') && host.openFiles && (multiDocActive || host.canSpawnWindow);
  let opened: OpenedFile[];
  try {
    if (multi) {
      opened = await host.openFiles!({ filters: OPEN_FILE_FILTERS });
    } else {
      const one = await host.openFile({ filters: OPEN_FILE_FILTERS });
      opened = one ? [one] : [];
    }
  } catch (err) {
    console.error('Open failed:', err);
    void alertDialog(`Failed to open: ${err instanceof Error ? err.message : err}`);
    return;
  }
  if (opened.length === 0) return;
  if (opened.length > 1 && multiDocActive && multiDocOnFilesOpen) {
    await routeOpenedFilesToSlot(opened);
    return;
  }
  // Single-doc: the first file mounts here if this window is still a
  // pristine starter; the rest (and the first, otherwise) spawn windows.
  for (const file of opened) await routeOpenedFile(file);
}

/** While a full-window tool (Compare documents) is up over this window it is
 *  not a place to open documents: skip the slot picker and the in-place mount
 *  and open each in a window of its own. Returns true when it took the files
 *  (the caller is done), false when nothing is up or the host can't spawn
 *  windows (the caller carries on as usual). */
async function openInNewWindowWhileTakenOver(
  files: Array<{ name: string; bytes: Uint8Array; handle?: unknown; format?: 'cmir' | 'docx' | null }>,
): Promise<boolean> {
  const host = getHost();
  if (!isTakenOver() || !host.canSpawnWindow) return false;
  for (const f of files) {
    try {
      await host.spawnWindow({
        filename: f.name,
        bytes: f.bytes,
        handle:
          typeof f.handle === 'string' || (f.handle != null && typeof f.handle === 'object')
            ? (f.handle as string | FileSystemFileHandle)
            : null,
        format: f.format ?? formatFromFilename(f.name),
        uid: null,
      });
    } catch (err) {
      console.error('Spawn window failed:', err);
      void alertDialog(`Failed to open in new window: ${err instanceof Error ? err.message : err}`);
    }
  }
  return true;
}

/** Several files from one Open dialog in the three-pane workspace: run
 *  the same journal decode and cross-window guard as `routeOpenedFile`
 *  on each, then hand the survivors to the shell, which asks for one
 *  slot for the whole batch. */
async function routeOpenedFilesToSlot(opened: OpenedFile[]): Promise<void> {
  const files: OpenedFile[] = [];
  for (const file of opened) {
    const src = await resolveOpenedFile(file);
    if (src === 'corrupt') {
      showToast(`"${file.name}" is corrupt or could not be read.`);
      continue;
    }
    if (src.handle != null && (await isFileOpenInAnotherWindow(src.handle))) {
      showToast(`"${src.name}" is already open in another window.`);
      continue;
    }
    files.push({ name: src.name, bytes: src.bytes, handle: src.handle });
  }
  if (files.length === 0) return;
  if (await openInNewWindowWhileTakenOver(files)) return;
  try {
    await multiDocOnFilesOpen!(files);
  } catch (err) {
    console.error('Multi-doc open failed:', err);
    void alertDialog(`Failed to open: ${err instanceof Error ? err.message : err}`);
  }
}

/** Route an already-obtained opened file: cross-window duplicate guard,
 *  then multi-pane slot picker / spawn-a-new-window (unless this window
 *  is still a pristine starter) / mount-in-place. Shared by the Open
 *  dialog and the command-palette file search, so file search opens in
 *  a new window / the slot picker rather than replacing the current doc. */
async function routeOpenedFile(opened: OpenedFile): Promise<void> {
  // Decode a .cmir-journal into its wrapped doc (recovered, unsaved); a plain
  // .cmir/.docx passes through unchanged.
  const src = await resolveOpenedFile(opened);
  if (src === 'corrupt') {
    void alertDialog('That .cmir-journal file is corrupt or could not be read.');
    return;
  }
  // Cross-window duplicate-open guard: if any other window already has this
  // file open, refuse (Electron focuses that window; web just toasts). Runs
  // BEFORE the multi-doc / spawn-window / mount branches so the same check
  // applies whether this window is single-doc or multi-pane and whether we're
  // about to mount here or spawn a fresh window. Handle-keyed — never-saved
  // docs (handle == null, incl. a recovered journal) have no identity yet so
  // they're not deduped.
  if (src.handle != null && (await isFileOpenInAnotherWindow(src.handle))) {
    showToast(`"${src.name}" is already open in another window.`);
    return;
  }
  if (await openInNewWindowWhileTakenOver([src])) return;
  if (multiDocActive && multiDocOnFileOpen) {
    // Multi-pane shell runs its own within-window duplicate-open
    // guard (checks every slot's stack) before showing the slot
    // picker.
    try {
      await multiDocOnFileOpen({
        name: src.name,
        bytes: src.bytes,
        handle: src.handle,
        markDirty: src.markDirty,
      });
    } catch (err) {
      if (err instanceof NativeDamagedError) {
        await offerDamagedSalvage(src.name, src.bytes);
        return;
      }
      console.error('Multi-doc open failed:', err);
      void alertDialog(`Failed to open: ${err instanceof Error ? err.message : err}`);
    }
    return;
  }
  // Single-doc within-window duplicate-open guard: if the file is
  // already the current doc, refuse and toast.
  if (src.handle != null && (await isSameOpenHandle(singleDocHost.handle, src.handle))) {
    showToast(`"${src.name}" is already open.`);
    return;
  }
  const format = src.format;
  // Windows mode (single-doc + Electron + we have a non-pristine
  // doc in the current window): spawn a new window for the
  // opened file instead of replacing what's here.
  const host = getHost();
  if (host.canSpawnWindow && !isPristineStarter) {
    try {
      await host.spawnWindow({
        filename: src.name,
        bytes: src.bytes,
        // Electron: a path string. Web PWA: the FileSystemFileHandle rides
        // along (IndexedDB hand-off = structured clone), so the new window
        // can save in place.
        handle: typeof src.handle === 'string' || (src.handle != null && typeof src.handle === 'object') ? (src.handle as string | FileSystemFileHandle) : null,
        format,
        uid: null,
      });
    } catch (err) {
      console.error('Spawn window failed:', err);
      void alertDialog(`Failed to open in new window: ${err instanceof Error ? err.message : err}`);
    }
    return;
  }
  // Password-protected .docx arrives as a compound file, not a zip;
  // decrypt to real .docx bytes (or pass through) before parsing.
  let openBytes: Uint8Array;
  try {
    openBytes = await maybeDecryptForOpen(src.bytes, src.name);
  } catch (err) {
    if (err instanceof OpenCancelledError) return;
    void alertDialog(err instanceof Error ? err.message : String(err));
    return;
  }
  try {
    let docNode: PMNode;
    let docThreads: Thread[] | undefined;
    let docId: string | null = null;
    if (!bytesLookLikeDocx(openBytes)) {
      const parsed = parseNative(openBytes);
      docNode = parsed.doc;
      docThreads = parsed.threads.length > 0 ? parsed.threads : undefined;
      docId = parsed.docId;
    } else {
      const result = await openDocxOffThread(openBytes);
      docNode = result.doc;
      docThreads = result.threads;
      docId = result.docId;
    }
    mountOpenedSingleDoc({
      docNode,
      docThreads,
      docId,
      name: src.name,
      handle: src.handle ?? null,
      format,
      dirty: src.recovered === true,
      recordAsRecent: !src.recovered,
    });
  } catch (err) {
    if (err instanceof NativeDamagedError) {
      await offerDamagedSalvage(src.name, openBytes);
      return;
    }
    console.error('Failed to load doc:', err);
    void alertDialog(`Failed to load: ${err instanceof Error ? err.message : err}`);
  }
}

/** The single-doc mount tail shared by a normal open and a salvage
 *  open (which passes handle: null so the first save forces Save As,
 *  preserving the damaged original on disk). */
function mountOpenedSingleDoc(args: {
  docNode: PMNode;
  docThreads: Thread[] | undefined;
  docId: string | null;
  name: string;
  handle: unknown;
  format: 'cmir' | 'docx';
  dirty: boolean;
  recordAsRecent: boolean;
}): void {
  // Opening replaces the current doc; clear its journal and
  // mint a fresh uid for the new session.
  void clearCurrentJournal();
  mountView(args.docNode, args.docThreads);
  singleDocHost.filename = args.name;
  setCurrentDocHandle(args.handle ?? null);
  singleDocHost.format = args.format;
  // Restore this file's remembered autosave toggle (off if unknown).
  settings.set('autosaveEnabled', isAutosaveOnForPath(args.handle));
  laySpeakingOn = isLaySpeakingForPath(args.handle, defaultLaySpeaking());
  singleDocHost.uid = newSessionDocUid();
  adoptDocId(args.docId, args.name, args.handle ?? null, args.format);
  // A recovered journal / salvaged copy mounts dirty (no on-disk file
  // to be in sync with), so closing prompts to save; a normal open is
  // clean.
  if (args.dirty) markCurrentDocDirty();
  else markCurrentDocClean();
  syncSingleDocSpeechRegistration();
  markNonPristineStarter();
  updateWindowTitle();
  // A recovered/salvaged doc has no path yet — don't record an
  // unreopenable (handle-null) recent; Save records it once written.
  if (args.recordAsRecent) {
    recordRecent({
      handle: typeof args.handle === 'string' ? args.handle : null,
      filename: args.name,
      format: args.format,
    });
  }
  homeScreen.hide();
  console.log(`Loaded ${args.name}: ${countSummary(args.docNode)}`);
}

/** Damaged-file salvage offer (structural-integrity audit follow-on):
 *  when a .cmir fails the load check even after the heals, offer to
 *  open a repaired COPY with the minimal invalid subtrees removed.
 *  Consent-first with a concrete loss list; the copy mounts with no
 *  file handle so the first save forces Save As and the damaged
 *  original stays byte-intact for forensics; the drop report joins
 *  the local diagnostics log. */
export async function offerDamagedSalvage(name: string, bytes: Uint8Array): Promise<void> {
  let salvaged: ReturnType<typeof parseNativeSalvage>;
  try {
    salvaged = parseNativeSalvage(bytes);
  } catch (err) {
    // Even salvage can't produce a valid doc — the plain refusal.
    void alertDialog(`Failed to load: ${err instanceof Error ? err.message : err}`);
    return;
  }
  // Step 1: plain compact offer — the loss details live in the
  // follow-up confirmation (field feedback 2026-07-27: a paragraph of
  // warning inside a full-width route button "sucks"; a lone action
  // belongs in a small button beside Cancel).
  const repair = await confirmDialog(
    'You can open a repaired copy instead. The original file is left untouched.',
    { title: `“${name}” is damaged and can’t be opened as-is.`, okLabel: 'Repair' },
  );
  if (!repair) return;

  // Step 2: the concrete-loss confirmation. Skipped when nothing needs
  // removing — there is no loss to warn about.
  if (salvaged.dropped.length > 0) {
    const previews = salvaged.dropped
      .slice(0, 8)
      .map((d) => `• ${d.type}${d.textPreview ? `: “${d.textPreview}”` : ' (no visible text)'}`);
    const more = salvaged.dropped.length - previews.length;
    const confirmed = await confirmDialog(
      previews.join('\n') +
        (more > 0 ? `\n…and ${more} more` : '') +
        '\n\nSaving the repaired copy will ask where to save it, instead of overwriting the original file.',
      {
        title: `Repairing removes ${salvaged.dropped.length} damaged element${salvaged.dropped.length === 1 ? '' : 's'}:`,
        okLabel: 'Open repaired copy',
      },
    );
    if (!confirmed) return;
  }
  try {
    const log = JSON.parse(localStorage.getItem('cm-save-heal-log') ?? '[]') as unknown[];
    log.push({ at: new Date().toISOString(), salvageOpen: name, dropped: salvaged.dropped });
    localStorage.setItem('cm-save-heal-log', JSON.stringify(log.slice(-20)));
  } catch {
    /* diagnostics only */
  }
  const repairedName = name.replace(/\.cmir$/i, '') + ' (repaired)';
  const threads = salvaged.threads.length > 0 ? salvaged.threads : undefined;
  if (multiDocActive && multiDocOnRecoveredDoc) {
    try {
      await multiDocOnRecoveredDoc({
        uid: newSessionDocUid(),
        filename: repairedName,
        handle: null,
        format: 'cmir',
        docId: salvaged.docId,
        doc: salvaged.doc,
        threads: salvaged.threads,
        dirty: true,
      });
    } catch (err) {
      void alertDialog(`Failed to open repaired copy: ${err instanceof Error ? err.message : err}`);
    }
    return;
  }
  mountOpenedSingleDoc({
    docNode: salvaged.doc,
    docThreads: threads,
    docId: salvaged.docId,
    name: repairedName,
    handle: null,
    format: 'cmir',
    dirty: true,
    recordAsRecent: false,
  });
  // The what-will-be-removed decision already happened in the consent
  // dialog above; this completion files as a durable notice so the
  // count stays findable after the toast fades.
  postNotice({
    severity: 'info',
    title: 'Opened a repaired copy',
    body:
      salvaged.dropped.length === 0
        ? 'Opened a repaired copy.'
        : `Opened a repaired copy — ${salvaged.dropped.length} damaged element${salvaged.dropped.length === 1 ? '' : 's'} removed.`,
  });
}

// ─── Home screen wiring ────────────────────────────────────────────
// The home screen is an overlay shown on launch (no file), when the
// last doc is closed, or via the Home button. Its actions load
// in-place (this window) rather than spawning a new window.

/** Parse + mount an opened file's bytes into THIS window, set the
 *  doc-state vars, record it in recents, and hide the home screen.
 *  Shared by the home screen's Open / Open-recent paths. */
async function loadFileInPlace(file: {
  filename: string;
  bytes: Uint8Array;
  // Electron path string OR a web FileSystemFileHandle object — flows to
  // `setCurrentDocHandle` so in-place Save works in both editions.
  handle: unknown;
  format: 'cmir' | 'docx';
  /** A recovered (.cmir-journal) doc: mount dirty, don't record a recent. */
  recovered?: boolean;
}): Promise<void> {
  // Decrypt a password-protected .docx (a compound file, not a zip)
  // before parsing; passes through for a normal file. Throws
  // OpenCancelledError / UnsupportedEncryptionError, handled by the
  // callers' catch.
  const openBytes = await maybeDecryptForOpen(file.bytes, file.filename);
  let docNode: PMNode;
  let docThreads: Thread[] | undefined;
  let docId: string | null = null;
  if (!bytesLookLikeDocx(openBytes)) {
    const parsed = parseNative(openBytes);
    docNode = parsed.doc;
    docThreads = parsed.threads.length > 0 ? parsed.threads : undefined;
    docId = parsed.docId;
  } else {
    const result = await openDocxOffThread(openBytes);
    docNode = result.doc;
    docThreads = result.threads;
    docId = result.docId;
  }
  void clearCurrentJournal();
  mountView(docNode, docThreads);
  singleDocHost.filename = file.filename;
  setCurrentDocHandle(file.handle);
  singleDocHost.format = file.format;
  // Restore this file's remembered autosave toggle (off if unknown).
  settings.set('autosaveEnabled', isAutosaveOnForPath(file.handle));
  laySpeakingOn = isLaySpeakingForPath(file.handle, defaultLaySpeaking());
  singleDocHost.uid = newSessionDocUid();
  adoptDocId(docId, file.filename, file.handle, file.format);
  if (file.recovered) markCurrentDocDirty();
  else markCurrentDocClean();
  syncSingleDocSpeechRegistration();
  markNonPristineStarter();
  updateWindowTitle();
  if (typeof file.handle === 'string' && file.handle) {
    const electron = getElectronHost();
    if (electron) void electron.openPathRegister(file.handle);
  }
  if (!file.recovered) {
    recordRecent({ handle: typeof file.handle === 'string' ? file.handle : null, filename: file.filename, format: file.format });
  }
  homeScreen.hide();
  // Focus AFTER hide (home hides the editor tree via ancestor CSS; a
  // focus() into display:none silently no-ops). 2026-07-27 focus
  // audit: no in-place open ever focused the new view — mountView
  // destroys the previously-focused view, dropping focus to body, so
  // keyboard chords went dead until a click landed on a text line.
  // Covers every caller: home Open tile, Cmd-O, recents, drag-drop.
  view?.focus();
}

/** sessionStorage key carrying a "reopen this workspace" click's target
 *  doc paths across the mode-switch reload — read once at boot in the
 *  `BOOT_MULTI_DOC_WORKSPACE` block, then cleared. */
const WORKSPACE_RESTORE_KEY = 'cardmirror:workspace-restore';

/** Home screen's "reopen this workspace" suggestion. Already-multi-pane:
 *  restore straight into the running shell. Single-doc boot: nothing is
 *  open behind a blank home screen, so switch into three-pane mode (same
 *  confirm + reload path as the ribbon toggle, but with the confirm
 *  skipped — the click IS the confirmation) and stash the target paths
 *  for the post-reload boot block to pick up. */
function reopenWorkspaceFromHome(ws: RecentWorkspace): void {
  if (multiDocActive) {
    homeScreen.hide();
    void multiDocRestoreWorkspaceFromPaths?.(ws.docs);
    return;
  }
  try {
    sessionStorage.setItem(WORKSPACE_RESTORE_KEY, JSON.stringify(ws.docs));
  } catch (err) {
    console.warn('Could not stash workspace-restore payload:', err);
    return;
  }
  modeSwitchSkipConfirm = true;
  settings.set('multiDocWorkspace', true);
}

/** Resume a saved session from the home screen's Sessions list — and from
 *  File → Rejoin Recent Session, which mirrors it. */
async function resumeSessionFromHome(roomId: string): Promise<void> {
  // Duplicate guards BEFORE any spawn, so a redundant click never mints
  // a stray window. This-window: the synchronous live-room probe.
  // Other-window: the session's claim in the duplicate-open registry —
  // probing it also focuses the owning window.
  if (collabRoomIsLive(roomId)) {
    homeScreen.hide(); // the live doc is somewhere in this window
    showToast('That session is already open in this window.');
    return;
  }
  let liveElsewhere = false;
  try {
    liveElsewhere =
      (await getElectronHost()?.openPathCheck(collabRoomClaimKey(roomId)))?.takenByOther ??
      false;
  } catch {
    /* openPath API absent (old preload / web) — skip the cross-window guard */
  }
  if (liveElsewhere) {
    showToast('That session is already open in another CardMirror window.');
    return;
  }
  homeScreen.hide();
  // Single-pane with a real doc behind the home screen: resume in a NEW
  // window (the session doc would otherwise evict this one) — the spawned
  // window opens a blank starter and runs the full resume, mirroring the
  // spawn-to-join flow.
  if (!multiDocActive && !isPristineStarter && getHost().canSpawnWindow) {
    void getHost()
      .spawnWindow({
        filename: '',
        bytes: new Uint8Array(),
        handle: null,
        format: null,
        uid: null,
        resumeRoomId: roomId,
      })
      .catch((err) => {
        console.error('Spawn-to-resume failed:', err);
        showToast('Could not open a new window for the session.');
      });
    return;
  }
  // Multi-pane resumes into a user-picked slot (the home screen is
  // reachable there via the Home button); a pristine single-pane
  // starter resumes in place.
  void loadCollabUi().then((m) =>
    m.resumeSessionFlow(multiDocActive ? makeMultiPaneSessionDeps() : collabDeps, roomId),
  );
}

const homeCallbacks: HomeScreenCallbacks = {
  // Single-doc: load in-place in this window. Multi-pane: hide
  // home and route through the shell flows, which present the
  // slot-routing UI over the now-visible workspace.
  newDoc: () => {
    if (multiDocActive) {
      homeScreen.hide();
      void multiDocOnNewDocDefaultSlot?.();
      return;
    }
    mountFreshBlankDoc();
    homeScreen.hide();
    // Focus AFTER hide: the home overlay hides the editor tree via an
    // ancestor CSS class, and focus() into a display:none subtree is a
    // silent no-op (2026-07-27 focus audit — this path never focused,
    // so a home-created doc ignored typing/styling until a click
    // landed on a text line).
    view?.focus();
  },
  open: () => {
    if (multiDocActive) {
      // runOpenFlow's multi-pane branch picks a file then routes
      // it through multiDocOnFileOpen (the slot picker).
      homeScreen.hide();
      void runOpenFlow();
      return;
    }
    void (async () => {
      const opened = await pickAndLoadInPlace();
      if (opened) homeScreen.hide();
    })();
  },
  openRecent: (recent: RecentFile) => {
    void openRecentInPlace(recent);
  },
  // Reopen-by-path is desktop-only (the web edition can't persist
  // file handles), so the home screen omits the section without it.
  ...(getElectronHost()
    ? {
        reopenWorkspaceWindows: (wins: WorkspaceWindow[]): void => {
          void (async () => {
            // One after another, so the first can claim this window while it
            // is empty and the rest each get a window of their own.
            for (const win of wins) await restoreWorkspaceWindow(win);
          })();
        },
        reopenRecentWorkspace: (ws: RecentWorkspace): void => {
          reopenWorkspaceFromHome(ws);
        },
      }
    : {}),
  resumeSession: (roomId: string) => {
    void resumeSessionFromHome(roomId);
  },
  manageQuickCards: () => {
    void quickCardsManageUI.open();
  },
  compareDocuments: () => {
    openDocDiff();
  },
  openSettings: () => {
    void loadSettingsUi().then((m) => m.openSettings());
  },
  mountUpdateChip: (el) => {
    const chipHost = getElectronHost();
    if (chipHost) initUpdateChip(el, chipHost);
  },
  // Clean: Electron gets the folder-recursive modal; web cleans one file at a time.
  clean:
    getHost().kind === 'electron'
      ? () => openClean()
      : () => void runCleanSingleFileWeb(),
  // Bulk convert: folder modal on Electron; single-file Convert on web.
  bulkConvert:
    getHost().kind === 'electron'
      ? () => openBulkConvert()
      : () => void runConvertSingleFileWeb(),
  // Bulk compress: a retired early-alpha migration tool, dormant behind a
  // console gate (localStorage['pmd-compress']='1'). When closed the
  // callback is undefined, so the Home screen hides the Compress tile and
  // reflows Quick Cards + the number shortcuts into its place.
  bulkCompress: !bulkCompressEnabled()
    ? undefined
    : getHost().kind === 'electron'
      ? () => openBulkCompress()
      : () => void runCompressSingleFileWeb(),
};

/** Mount a fresh blank starter doc in this window, resetting the
 *  single-doc state vars. Shared by the home screen's New action
 *  and the close-doc-to-home path. Does NOT mark non-pristine —
 *  this is a clean blank, eligible to be replaced silently. */
function mountFreshBlankDoc(): void {
  void clearCurrentJournal();
  mountView(makeNewDocBody());
  singleDocHost.filename = null;
  setCurrentDocHandle(null);
  singleDocHost.format = null;
  singleDocHost.uid = newSessionDocUid();
  singleDocHost.docId = null; // new doc → minted on first save
  markCurrentDocClean();
  syncSingleDocSpeechRegistration();
  updateWindowTitle();
}

/** Close the current doc back to the home screen rather than
 *  closing the window. Confirms unsaved changes first (same
 *  prompt as the window-close flow). From home itself (no doc
 *  open) this is a no-op — the OS close button / quit path owns
 *  actually closing the window. */
async function handleCloseDocToHome(): Promise<void> {
  try {
    await handleCloseDocToHomeInner();
  } catch (err) {
    // Fail safe: a crash mid-flow reads as "didn't close" with a reason —
    // not a Home click that silently does nothing. The doc stays open.
    console.error('Close-to-home crashed:', err);
    void alertDialog(
      `Couldn't close this document: ${err instanceof Error ? err.message : err}`,
    );
  }
}

async function handleCloseDocToHomeInner(): Promise<void> {
  if (homeScreen.isVisible()) return;
  const finish = (): void => {
    mountFreshBlankDoc();
    homeScreen.show();
  };
  // A co-edited doc gets the session-aware close first (keep resumable vs
  // end/leave), naming the doc.
  const co = await resolveCoEditedClose(singleDocHost.uid, singleDocHost.filename ?? '');
  if (co === 'cancel') return;
  if (co === 'keep') {
    // Session kept resumable — its record holds the content, so drop the
    // recovery journal and return home without the file save prompt.
    await clearCurrentJournal().catch(() => {});
    finish();
    return;
  }
  // co === 'run-normal': not co-edited, or the session was ended/left.
  if (await hasSiblingWindowsNow()) {
    await leaveSiblingWindows();
    finish();
    return;
  }
  if (!singleDocHost.dirty) {
    finish();
    return;
  }
  const choice = await confirmCloseUnsaved(singleDocHost.filename ?? undefined);
  switch (choice) {
    case 'save': {
      if (await runSaveFlow()) finish();
      return;
    }
    case 'saveAs': {
      if (await runSaveAsFlow()) finish();
      return;
    }
    case 'discard': {
      await clearCurrentJournal().catch(() => {});
      finish();
      return;
    }
    case 'cancel':
      return;
  }
}

/** File-picker open that always loads in-place (never spawns a
 *  window) — used by the home screen. Returns true on success. */
async function pickAndLoadInPlace(): Promise<boolean> {
  let opened: OpenedFile | null;
  try {
    opened = await getHost().openFile({ filters: OPEN_FILE_FILTERS });
  } catch (err) {
    void alertDialog(`Failed to open: ${err instanceof Error ? err.message : err}`);
    return false;
  }
  if (!opened) return false;
  const src = await resolveOpenedFile(opened);
  if (src === 'corrupt') {
    void alertDialog('That .cmir-journal file is corrupt or could not be read.');
    return false;
  }
  if (src.handle != null && (await isFileOpenInAnotherWindow(src.handle))) {
    showToast(`"${src.name}" is already open in another window.`);
    return false;
  }
  try {
    await loadFileInPlace({
      filename: src.name,
      bytes: src.bytes,
      handle: src.handle,
      format: src.format,
      recovered: src.recovered,
    });
    return true;
  } catch (err) {
    if (err instanceof OpenCancelledError) return false; // user dismissed the password box
    if (err instanceof NativeDamagedError) {
      await offerDamagedSalvage(src.name, src.bytes);
      return false; // the ORIGINAL open failed; salvage mounts its own copy
    }
    void alertDialog(
      err instanceof UnsupportedEncryptionError
        ? err.message
        : `Failed to load: ${err instanceof Error ? err.message : err}`,
    );
    return false;
  }
}

/** Open a `.cmir` by absolute path (the command palette's file search).
 *  Reads the file, then routes through the shared open logic — so it
 *  spawns a NEW window (single-doc) or shows the slot picker
 *  (multi-pane) rather than overwriting the current window's doc.
 *  Exported for the per-pane cloud badge's "open the original" action
 *  (`kept-copy` state) — already multi-pane-aware as-is via
 *  `routeOpenedFile`, so no change needed for that caller. */
export async function openFileByPath(path: string, name: string): Promise<void> {
  const electron = getElectronHost();
  if (!electron) return;
  let file: Awaited<ReturnType<typeof electron.readFileAtPath>>;
  try {
    file = await electron.readFileAtPath(path);
  } catch {
    file = null;
  }
  if (!file) {
    showToast(`Couldn't open "${name}" — file moved or deleted.`);
    return;
  }
  await routeOpenedFile({
    name: file.name,
    bytes: file.bytes,
    handle: file.handle,
    ...(file.emptyOnDisk === true ? { emptyOnDisk: true } : {}),
  });
}

/** Resolve `descriptor` against the active view's doc and select +
 *  scroll to it. Best-effort: toasts (using `name`) when the text can no
 *  longer be located, falls back to a caret when the range isn't a valid
 *  text selection, and tolerates a not-yet-laid-out position. Call inside
 *  a rAF after a mount so the DOM is measurable by preciseScrollIntoView. */
function focusDescriptorInActiveView(descriptor: AnchorDescriptor, name: string): void {
  const v = getActiveView();
  if (!v) return;
  const r = resolveDescriptor(v.state.doc, descriptor);
  if (!r) {
    showToast(`Opened "${name}", but couldn't locate the card's text — it may have changed.`);
    return;
  }
  // Select the anchored text when possible (highlights it); fall back to
  // a caret at its start if the range isn't a valid text selection.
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

/** "Show in context" from a flashcard review. Routes the card's source to
 *  a focused view of its anchored text:
 *   1. This window already shows the source → close the review (it covers
 *      the doc) and focus in place.
 *   2. Another window has it open → focus that window and message it to
 *      scroll to the anchor; the review stays up.
 *   3. Not open anywhere → spawn a new window carrying the anchor (which
 *      it focuses on mount); the review stays up.
 *   4. No window-spawning host (web) → close the review and open in place.
 *  `closeSession` dismisses the review overlay; called only in 1 / 4. */
async function showFlashcardSource(
  req: ShowInContextRequest,
  closeSession: () => void,
): Promise<void> {
  const host = getHost();
  const electron = getElectronHost();

  // Multi-pane: the workspace is this one window, so route the source
  // into a slot here (never a separate window). The review + home both
  // cover the whole workspace, so close them to reveal the focused pane.
  if (multiDocActive && multiDocShowInContext) {
    closeSession();
    homeScreen.hide();
    await multiDocShowInContext(req);
    return;
  }

  // 1 / 4 — opens in THIS window: close the review AND the home screen
  // (both overlay the doc) so the focused text is actually visible, then
  // focus on the next frame.
  const openInThisWindow = async (reopen: boolean): Promise<void> => {
    closeSession();
    homeScreen.hide();
    if (reopen) await openFileByPath(req.path, req.name);
    requestAnimationFrame(() => focusDescriptorInActiveView(req.descriptor, req.name));
  };

  if (!electron || !host.canSpawnWindow) {
    // Web: no separate windows — replace the doc here (unless it's
    // already current) and focus.
    const isCurrent = typeof singleDocHost.handle === 'string' && singleDocHost.handle === req.path;
    await openInThisWindow(!isCurrent);
    return;
  }

  // 1 — the source IS this window's current doc: don't spawn a duplicate;
  // close the review and focus the already-open doc in place.
  if (typeof singleDocHost.handle === 'string' && singleDocHost.handle === req.path) {
    await openInThisWindow(false);
    return;
  }

  // 2 — open in another window: focus it + have it scroll to the anchor.
  const { delivered } = await electron.focusAnchorInWindow(req.path, req.descriptor);
  if (delivered) return;

  // 3 — not open anywhere: spawn a new window that focuses the anchor.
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
  const format = formatFromFilename(file.name) ?? 'docx';
  await host.spawnWindow({
    filename: file.name,
    bytes: file.bytes,
    handle: typeof file.handle === 'string' ? file.handle : null,
    format,
    uid: null,
    focusAnchor: req.descriptor,
    ...(file.emptyOnDisk === true ? { emptyOnDisk: true } : {}),
  });
}
setShowInContextHandler((req, closeSession) => void showFlashcardSource(req, closeSession));
// Receive a cross-window "scroll to this anchor" request — this window
// owns the path another window's "Show in context" targeted. Wired for
// every window (single-doc or multi-pane), unlike the OS-open listener.
getElectronHost()?.onFocusAnchor(({ descriptor }) => {
  requestAnimationFrame(() =>
    focusDescriptorInActiveView(descriptor, singleDocHost.filename || 'document'),
  );
});

/** Subscribe to main's `host:external-open` forward (an OS "Open
 *  with… CardMirror" routed to this existing multi-pane window). Opens
 *  the path through the standard routing, so it lands in this window's
 *  slot picker rather than a blank new window. */
function installExternalOpenListener(): void {
  const electron = getElectronHost();
  if (!electron) return;
  // Several files can arrive together (main asked which window once for the
  // lot). Each still gets its own pane chooser, one after another: queue them
  // so the choosers don't stack on top of each other.
  let externalOpenChain: Promise<void> = Promise.resolve();
  electron.onExternalOpen(({ path }) => {
    externalOpenChain = externalOpenChain
      .then(() => openFileByPath(path, path.replace(/^.*[\\/]/, '')))
      .catch((err) => console.error('External open failed:', err));
  });
  // New Document routed here by main's window chooser. Goes straight to
  // the LOCAL path — re-entering onNewDocClicked would ask main which
  // window to use all over again, from the window that was just picked.
  electron.onNewDoc(() => {
    void createNewDocLocally();
  });
  // A doc moved here from another window's pane-chip "Move to…" menu.
  // `routeOpenedFile` is the exact same funnel an OS open uses — slot
  // picker, duplicate-open guard, recents — the only difference is the
  // bytes came from another live window instead of disk.
  electron.onReceiveDoc?.(({ filename, bytes, handle, markDirty, from }) => {
    void routeOpenedFile({ name: filename, bytes, handle, markDirty });
    // This window just came to the front on its own; offer the way back.
    showMovedDocNotice(filename, from, electron.focusWindow?.bind(electron), (m) => showToast(m));
  });
}

/** Drag-and-drop file opening (desktop). Dropping a .cmir / .cmir-journal /
 *  .docx anywhere in the window opens it through the normal pipeline
 *  (`openFileByPath` → dedup, unsaved-changes prompt, recovery-journal
 *  handling all apply). Other file types fall through untouched. No-op on the
 *  web edition, which has no filesystem paths to open. */
function installDragToOpen(): void {
  const electron = getElectronHost();
  if (!electron) return;
  const SUPPORTED = /\.(cmir|cmir-journal|docx)$/i;
  // Permit the drop (and suppress Electron's default navigate-to-the-file) only
  // while an OS file is being dragged — internal card drags carry no 'Files'
  // type, so drag-and-drop card moves are left completely untouched.
  document.addEventListener(
    'dragover',
    (e) => {
      if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
    },
    true,
  );
  // Capture phase + stopPropagation so a drop on the editor is handled here
  // instead of by ProseMirror. Only supported doc files are intercepted; an
  // unsupported file (e.g. an image the editor may handle) falls through.
  document.addEventListener(
    'drop',
    (e) => {
      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) return;
      const file = Array.from(files).find((f) => SUPPORTED.test(f.name));
      if (!file) return;
      e.preventDefault();
      e.stopPropagation();
      const path = electron.getPathForFile(file);
      if (!path) {
        showToast(`Couldn't open “${file.name}” — try dragging it from a folder.`);
        return;
      }
      void openFileByPath(path, file.name);
    },
    true,
  );
}

/** A window spawned for an OS open carries an initial doc. Single-doc
 *  boot mounts it in place; multi-pane boot can't (the workspace owns
 *  layout), so route it through the slot picker instead of leaving the
 *  window blank. Returns true if a payload was consumed. */
async function routeInitialDocIntoWorkspace(): Promise<boolean> {
  const host = getHost();
  // Check for a spawn payload regardless of this window's own canSpawnWindow — a
  // web window spawned into a plain browser tab isn't standalone but still
  // carries a doc. `getInitialDoc` returns null cheaply when there's none.
  let payload: Awaited<ReturnType<typeof host.getInitialDoc>>;
  try {
    payload = await host.getInitialDoc();
  } catch (err) {
    console.warn('getInitialDoc failed:', err);
    payload = null;
  }
  if (!payload) return false;
  // A spawn-to-join payload landing in a window that booted into the
  // multi-pane workspace: run the join here through the slot-picker deps.
  // Without this the empty-bytes payload fell through to the file-open
  // path and dead-ended in "This file is empty or hasn't finished
  // downloading…" (field bug, 2026-07-10). Multi-pane windows no longer
  // spawn join windows themselves, so this only catches stale payloads
  // and races around a mode toggle — but it catches them correctly.
  if (payload.joinShareCode) {
    const m = await loadCollabUi();
    await m.joinSessionWithCode(makeMultiPaneSessionDeps(), payload.joinShareCode);
    return true;
  }
  // Same for a spawn-to-resume payload: run the resume through the
  // slot-picker deps rather than dead-ending the empty-bytes payload.
  if (payload.resumeRoomId) {
    const m = await loadCollabUi();
    await m.resumeSessionFlow(makeMultiPaneSessionDeps(), payload.resumeRoomId);
    return true;
  }
  // A reopened workspace window (home screen's Last workspace): reopen its
  // documents by path into their slots, and give the window its old name.
  if (payload.restoreWorkspaceDocs && payload.restoreWorkspaceDocs.length > 0) {
    if (payload.windowName) await setWindowName(payload.windowName);
    const { restoreWorkspaceIntoSlots } = await import('./multi-pane-shell.js');
    await restoreWorkspaceIntoSlots(payload.restoreWorkspaceDocs);
    return true;
  }
  if (payload.blank) {
    // Explicit "spawn a blank doc" request ("New document → New
    // window"). Multi-pane has no fallback for a payload-less spawn —
    // unlike single-doc it never auto-mounts a starter — so without this
    // branch a blank spawn fell all the way through to "blank multi-pane
    // launch → home screen" below, same as a genuine first launch (field
    // report, 2026-09-18). Straight into the default slot, no picker:
    // this window has nothing else in it yet.
    await multiDocOnNewDocDefaultSlot?.();
    return true;
  }
  await routeOpenedFile({
    name: payload.filename,
    bytes: payload.bytes,
    handle: payload.handle ?? null,
    ...(payload.emptyOnDisk === true ? { emptyOnDisk: true } : {}),
    // A move-to-window spawn (payload.uid null, markDirty true): these
    // bytes are the source pane's live unsaved state, not what
    // `handle` holds on disk. Everything else on this path — OS
    // opens, recents, mode-switch respawns of a saved doc — leaves
    // markDirty unset, so this is a no-op for them.
    ...(payload.markDirty === true ? { markDirty: true } : {}),
  });
  return true;
}

/** Last workspace tuple this window published, so the report hook can
 *  sit on the (hot) window-title path without hammering localStorage
 *  on every keystroke-driven dirty-marker refresh. */
const LAST_WORKSPACE_OFF_MESSAGE = 'Turn on "Remember my last workspace" (Settings → General → Workspace) first.';
let lastReportedWorkspaceKey = '';
let lastWorkspaceEnabledSeen = settings.get('lastWorkspaceEnabled');

// A window that closes on its own — not the app quitting — is gone
// from the next session's offer; a quit, or a kill, leaves its docs in
// place. Main answers the quit question synchronously (`pagehide`
// cannot await). Desktop only: the web edition records nothing.
{
  const closingHost = getElectronHost();
  if (closingHost) installWindowCloseForget(() => closingHost.isAppQuitting());
}

/** Publish this single-doc window's open doc to the workspace store.
 *  No-op in three-pane mode, where the shell reports all three slots
 *  itself. Called from `updateWindowTitle` (every doc-identity change
 *  funnels through it) and from `setCurrentDocHandle`. */
function reportSingleDocWorkspace(): void {
  if (multiDocActive) return;
  // An extra window of a document is not part of the workspace to
  // remember: the window doing the file work reports it, once.
  if (fileWorkIsElsewhere()) return;
  const path = typeof singleDocHost.handle === 'string' ? singleDocHost.handle : null;
  const key = `${path ?? ''}|${singleDocHost.filename ?? ''}|${singleDocHost.format ?? ''}`;
  if (key === lastReportedWorkspaceKey) return;
  lastReportedWorkspaceKey = key;
  reportWindowWorkspace('windows', [
    { path, filename: singleDocHost.filename, format: singleDocHost.format },
  ]);
}

/** Read a file for a reopen-by-path flow (recents, workspace restore).
 *  Returns null when the file is gone. A genuinely-empty file (stat
 *  size 0) is substituted with blank-document bytes, the same way the
 *  Open dialog's `resolveOpenedFile` does — these paths bypass it. */
async function readFileForReopen(
  path: string,
): Promise<Awaited<ReturnType<NonNullable<ReturnType<typeof getElectronHost>>['readFileAtPath']>>> {
  const electron = getElectronHost();
  if (!electron) return null;
  let file: Awaited<ReturnType<typeof electron.readFileAtPath>>;
  try {
    file = await electron.readFileAtPath(path);
  } catch {
    return null;
  }
  if (!file) return null;
  if (opensAsBlank(file)) {
    file = {
      ...file,
      bytes: await blankDocumentBytes(file.format, makeBlankNewDoc(), {
        defaultFont: settings.get('bodyFont'),
      }),
    };
  }
  return file;
}

/** Reopen the whole saved workspace: every window in it, in order. The
 *  Reopen Last Workspace command uses this; the home screen reopens one
 *  window at a time (`restoreWorkspaceWindow`). Resolves with how many
 *  documents actually opened. */
async function restoreWorkspace(snapshot: WorkspaceSnapshot): Promise<number> {
  let opened = 0;
  for (const win of snapshot.windows) opened += await restoreWorkspaceWindow(win);
  return opened;
}

/** Reopen one window of a saved workspace.
 *  Three-pane: the window's documents go back to the slots they sat in,
 *  in THIS window while it is empty, otherwise in a new window of their
 *  own (carrying the name the window had), so a window stays a window.
 *  Single-doc: a window holds one document, so each of the window's
 *  documents opens the way every other desktop flow does — the first in
 *  THIS window while it still holds the pristine starter, the rest in
 *  windows of their own. Documents already open (here or in another
 *  window) are skipped rather than duplicated. Resolves with how many
 *  documents actually opened. */
async function restoreWorkspaceWindow(win: WorkspaceWindow): Promise<number> {
  const electron = getElectronHost();
  if (!electron) {
    showToast('Reopening a workspace requires the desktop edition.');
    return 0;
  }
  if (win.docs.length === 0) return 0;
  homeScreen.hide();
  if (!multiDocActive) return restoreDocsAsWindows(electron, win.docs, win.name);

  const shellModule = await import('./multi-pane-shell.js');
  // Slot assignments only mean something for a window saved in three-pane
  // mode; one saved in single-doc mode fills the slots in order instead.
  const docs = win.docs.map((d) => ({
    path: d.path,
    filename: d.filename,
    slot: win.mode === 'panes' ? d.slot : null,
  }));
  if (shellModule.workspaceIsEmpty() || !electron.canSpawnWindow) {
    const opened = await shellModule.restoreWorkspaceIntoSlots(docs);
    // Name this window after the one it replaces, unless it already has a name.
    if (opened > 0 && win.name && !currentWindowName) await setWindowName(win.name);
    return opened;
  }
  // This window is in use: bring the saved window back as its own.
  const fresh: typeof docs = [];
  for (const d of docs) {
    if (await shellModule.workspaceHasPath(d.path)) continue;
    let takenByOther = false;
    try {
      takenByOther = (await electron.openPathCheck(d.path)).takenByOther;
    } catch {
      /* old preload — let the new window decide */
    }
    if (!takenByOther) fresh.push(d);
  }
  if (fresh.length === 0) return 0;
  await electron.spawnWindow({
    filename: '',
    bytes: new Uint8Array(0),
    handle: null,
    format: null,
    uid: null,
    restoreWorkspaceDocs: fresh,
    windowName: win.name,
  });
  return fresh.length;
}

/** Single-doc restore: mount the first document in THIS window when it
 *  still holds the pristine starter, and spawn a window for each of the
 *  rest — the one-doc-per-window convention. */
async function restoreDocsAsWindows(
  electron: NonNullable<ReturnType<typeof getElectronHost>>,
  wanted: WorkspaceDoc[],
  windowName: string | null = null,
): Promise<number> {
  let opened = 0;
  let missing = 0;
  let inPlaceAvailable = isPristineStarter;
  for (const doc of wanted) {
    if (singleDocHost.handle != null && (await isSameOpenHandle(singleDocHost.handle, doc.path))) {
      continue;
    }
    let takenByOther = false;
    try {
      takenByOther = (await electron.openPathCheck(doc.path)).takenByOther;
    } catch {
      /* old preload — fall through and let the open proceed */
    }
    if (takenByOther) continue;
    const file = await readFileForReopen(doc.path);
    if (!file) {
      missing += 1;
      continue;
    }
    try {
      if (inPlaceAvailable) {
        inPlaceAvailable = false;
        await loadFileInPlace({
          filename: file.name,
          bytes: file.bytes,
          handle: file.handle,
          format: file.format,
        });
        // The window keeps the name it had, unless it already has one.
        if (windowName && !currentWindowName) await setWindowName(windowName);
      } else if (electron.canSpawnWindow) {
        await electron.spawnWindow({
          filename: file.name,
          bytes: file.bytes,
          handle: file.handle,
          format: file.format,
          uid: null,
          windowName,
        });
      } else {
        break; // nowhere left to put the rest
      }
      opened += 1;
    } catch (err) {
      if (err instanceof OpenCancelledError) continue; // password box dismissed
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

/** Reopen a recent file in-place via its stored path handle.
 *  Prunes the entry if the file is gone / unreadable. */
async function openRecentInPlace(recent: RecentFile): Promise<void> {
  const electron = getElectronHost();
  if (!electron || recent.handle == null) return;
  let file = await electron.readFileAtPath(recent.handle);
  if (!file) {
    // Field report: this used to just toast "file moved or deleted" and
    // silently drop the Recents entry — no way to actually get at the
    // file after it moved, even though the user can probably find it in
    // two clicks in Finder. Offer to browse for it instead, same as the
    // "Bind new filepath…" idea used elsewhere for a doc whose save
    // target went missing — except there's no in-memory doc to save
    // here, so this browses and OPENS the relocated file directly.
    const choice = await promptForRouteChoice<'locate' | 'remove'>({
      message: `"${recent.filename}" couldn't be found`,
      detail:
        "Its saved location can't be found — it may have been moved, renamed, or deleted.",
      choices: [
        {
          value: 'locate',
          label: 'Locate…',
          description: 'Browse for where this file lives now.',
        },
        {
          value: 'remove',
          label: 'Remove from Recents',
          description: "Just forget this entry — the file itself isn't touched.",
        },
      ],
    });
    if (choice === 'remove') {
      removeRecent(recent.handle);
      return;
    }
    if (choice !== 'locate') return; // dismissed (Esc / overlay click) — leave it as-is
    let located: OpenedFile | null;
    try {
      located = await electron.openFile({ filters: OPEN_FILE_FILTERS });
    } catch (err) {
      void alertDialog(`Failed to open: ${err instanceof Error ? err.message : err}`);
      return;
    }
    if (!located) return; // user cancelled the picker
    if (typeof located.handle !== 'string') {
      // Shouldn't happen — Electron's own openFile always returns a string
      // path — but `OpenedFile.handle` is typed `unknown` since it's shared
      // with the web host, which doesn't guarantee one.
      void alertDialog('Failed to open: no file path was returned.');
      return;
    }
    removeRecent(recent.handle); // the old path is dead either way; opening below re-records the new one
    file = {
      name: located.name,
      bytes: located.bytes,
      handle: located.handle,
      format: formatFromFilename(located.name) ?? 'docx',
      emptyOnDisk: located.emptyOnDisk,
    };
  }
  // Genuinely-empty file (stat size 0): open blank instead of erroring —
  // same substitution resolveOpenedFile does for the Open-dialog path;
  // this path bypasses it, so substitute once here for all three exits.
  if (opensAsBlank(file)) {
    file = {
      ...file,
      bytes: await blankDocumentBytes(file.format, makeBlankNewDoc(), {
        defaultFont: settings.get('bodyFont'),
      }),
    };
  }
  const { takenByOther } = await electron.openPathCheck(file.handle);
  if (takenByOther) {
    showToast(`"${file.name}" is already open in another window.`);
    homeScreen.hide();
    return;
  }
  // Multi-pane: hide home and route through the shell's slot
  // picker (same as Open). Single-doc: load in-place here.
  if (multiDocActive && multiDocOnFileOpen) {
    homeScreen.hide();
    try {
      await multiDocOnFileOpen({
        name: file.name,
        bytes: file.bytes,
        handle: file.handle,
      });
    } catch (err) {
      void alertDialog(`Failed to open: ${err instanceof Error ? err.message : err}`);
    }
    return;
  }
  // Single-pane with a real doc behind the home screen (Home button):
  // don't evict it — open the recent in a NEW window, matching the
  // one-doc-per-window convention everywhere else on desktop. The
  // pristine starter (home at launch) still loads in place below.
  if (!isPristineStarter && electron.canSpawnWindow) {
    // Already open in THIS window? (openPathCheck above treats own claims
    // as free, so without this a recent pointing at the doc behind the
    // home screen would mint a duplicate window.) Hiding home lands the
    // user on the doc they asked for.
    if (singleDocHost.handle != null && (await isSameOpenHandle(singleDocHost.handle, file.handle))) {
      homeScreen.hide();
      return;
    }
    homeScreen.hide();
    try {
      await electron.spawnWindow({
        filename: file.name,
        bytes: file.bytes,
        handle: file.handle,
        format: file.format,
        uid: null,
      });
    } catch (err) {
      void alertDialog(`Failed to open new window: ${err instanceof Error ? err.message : err}`);
    }
    return;
  }
  try {
    await loadFileInPlace({
      filename: file.name,
      bytes: file.bytes,
      handle: file.handle,
      format: file.format,
    });
  } catch (err) {
    if (err instanceof OpenCancelledError) return; // user dismissed the password box
    if (err instanceof NativeDamagedError) {
      await offerDamagedSalvage(file.name, file.bytes);
      return;
    }
    void alertDialog(
      err instanceof UnsupportedEncryptionError
        ? err.message
        : `Failed to load: ${err instanceof Error ? err.message : err}`,
    );
  }
}

/** Strip the known extensions off a filename so the Save-As dialog
 *  can re-attach the right one based on the chosen format. */
function basenameWithoutExt(name: string): string {
  for (const ext of ['.cmir', '.docx']) {
    if (name.toLowerCase().endsWith(ext)) return name.slice(0, -ext.length);
  }
  return name;
}

/** Read the active file's filename + handle + format. In multi-doc
 *  mode this is the focused pane's record; in single-doc it's the
 *  module-level `currentDoc*` values. */
function activeFile(): { filename: string | null; handle: unknown | null; format: 'cmir' | 'docx' | null } {
  if (multiDocActive && multiDocGetFocusedFile) {
    const f = multiDocGetFocusedFile();
    if (f) return { filename: f.filename, handle: f.handle, format: f.format };
    // No focused document (focused slot empty, or none focused after a
    // close): say so. The single-doc variables below are never cleared
    // in three-pane mode and still name whatever last went through a
    // single-pane path — the pre-mode-switch doc — so falling back to
    // them made the cloud pill (and Save) act on a document nobody was
    // looking at.
    return { filename: null, handle: null, format: null };
  }
  return { filename: singleDocHost.filename, handle: singleDocHost.handle, format: singleDocHost.format };
}

/** The active document's host — the focused pane's in three-pane, the
 *  single-doc host otherwise. Null in three-pane with no document
 *  focused. */
function activeDocumentHost(): DocumentHost | null {
  if (multiDocActive) return multiDocGetFocusedHost?.() ?? null;
  return singleDocHost;
}

/** Fork: point the doc at a (possibly new) name / path / format — Save As
 *  and rename share it. `uid` is the doc the change belongs to (omitted:
 *  the focused doc), so a focus change mid-write cannot move the new path
 *  onto another pane. */
function adoptFileIdentity(
  filename: string,
  handle: unknown | null,
  format: 'cmir' | 'docx',
  uid?: string,
): void {
  commitSaveResultFor(uid ?? activeDocIdentity().sessionUid, filename, handle, format);
}


/** Commit a save result to the doc with session uid `uid` — captured by
 *  the caller BEFORE its awaits. Save As serializes, shows a dialog and
 *  writes (seconds on a big doc or a cloud folder) while the user can
 *  click another pane; committing to "the focused doc" at that point gave
 *  pane B pane A's new file, and B's next save overwrote it. In single-doc
 *  mode a uid that no longer matches means the doc was swapped out; the
 *  write already happened, so only the identity update is skipped. */
export function commitSaveResultFor(uid: string, filename: string, handle: unknown | null, format: 'cmir' | 'docx'): void {
  if (multiDocActive) {
    if (multiDocSetFileForUid) multiDocSetFileForUid(uid, { filename, handle, format });
    else multiDocSetFocusedFile?.({ filename, handle, format });
  } else if (uid === singleDocHost.uid) {
    singleDocHost.filename = filename;
    if (fileWorkIsElsewhere()) {
      // The path claim belongs to the window doing the file work; it
      // takes this one when the "saved" note reaches it.
      singleDocHost.handle = handle;
      if (view) setViewDocPath(view, typeof handle === 'string' ? handle : null);
    } else {
      setCurrentDocHandle(handle);
    }
    singleDocHost.format = format;
  } else {
    console.warn('[save] result for a doc no longer mounted; identity not updated');
  }
  // A (re)named doc that owns a live session republishes its title to
  // the room — a session started on an untitled doc gets its name the
  // moment the host saves, and joiners adopt it via the meta watcher.
  // `?.` on the module promise: never force-loads collab for a plain save.
  void collabUiModule?.then((m) => m.republishSessionTitle(uid ?? activeDocIdentity().sessionUid));
  updateWindowTitle();
  recordRecent({
    handle: typeof handle === 'string' ? handle : null,
    filename,
    format,
  });
}

/** Create the blue title bar on the first `updateWindowTitle`, once the layout
 *  is known (see `docHeader`, declared with the DOM constants above). */
function ensureDocHeader(): void {
  if (docHeader || multiDocActive) return;
  const container = document.getElementById('doc-header');
  if (!container) return;
  docHeader = installDocHeader(container, {
    renameSeed: () => {
      const name = activeFile().filename;
      return name ? docDisplayName(name) : null;
    },
    onRename: (typed) => {
      void renameFocusedDoc(typed).then(() => updateWindowTitle());
    },
    onRenameEnd: () => updateWindowTitle(),
    onSave: () => runRibbon('save'),
    onToggleAutosave: () => toggleAutosaveCommand(),
    onToggleNav: () => runRibbon('toggleNavPane'),
    onClose: () => void handleCloseDocToHome(),
    onToggleSpeech: () => toggleMarkSingleDocAsSpeech(),
    getPath: () => filePathOf(activeFile().handle),
    getDragHost: () => getElectronHost(),
  });
  container.hidden = false;
  docHeader.setNavShown(!document.body.classList.contains('pmd-nav-hidden'));
  refreshSpeechMarkBtn();
  refreshAutosaveBtn();
}

/** Why a rename attempt didn't happen, in the user's terms. Keyed by
 *  main's `RenameFailure` plus the renderer-side refusals. */
const RENAME_FAILURE_MESSAGES: Record<string, string> = {
  empty: 'A document needs a name.',
  separator: 'A document name can’t contain “/” or “\\”. Use Save As to move it.',
  reserved: 'That name is reserved by the filesystem.',
  'illegal-char': 'That name contains characters the filesystem won’t allow.',
  exists: 'A file with that name already exists in this folder.',
  'format-change':
    'Renaming can’t change a document’s format — use Save As to convert between .cmir and .docx.',
  unsupported: 'This build can’t rename files. Use Save As instead.',
  invalid: 'That name can’t be used.',
};

/** Rename the focused doc — on disk as well as in the chrome.
 *
 *  Renaming only ever changes the name: the file stays in its folder
 *  and keeps its format (see `resolveRenameFilename`). A doc that has
 *  never been saved has no file to move, so it just takes the new label
 *  and carries it into its eventual Save As.
 *
 *  Returns whether the name actually changed, so a caller can leave the
 *  label alone when nothing happened. */
export async function renameFocusedDoc(typed: string): Promise<boolean> {
  const file = activeFile();
  // The rename awaits the filesystem; the new name must land on the doc
  // that was renamed even if focus has moved by the time it finishes.
  const pinUid = focusedDocUid();
  const current = file.filename ?? '';
  const resolved = resolveRenameFilename(current, typed);
  if (!resolved.ok) {
    // 'unchanged' and 'empty' are both "the user didn't ask for
    // anything" — back out quietly rather than scolding them.
    if (resolved.reason === 'format-change') {
      void alertDialog(RENAME_FAILURE_MESSAGES['format-change']!);
    }
    return false;
  }
  const { filename } = resolved;
  const handle = file.handle;
  // Never saved: nothing on disk to move, so the new name is simply
  // what this doc is called from here on.
  if (typeof handle !== 'string' || !handle) {
    adoptFileIdentity(filename, handle ?? null, file.format ?? settings.get('defaultSaveFormat'));
    return true;
  }
  const electron = getElectronHost();
  if (!electron) {
    void alertDialog(RENAME_FAILURE_MESSAGES['unsupported']!);
    return false;
  }
  const result = await electron.renameFile(handle, filename);
  if (!result.ok) {
    const reason = RENAME_FAILURE_MESSAGES[result.reason];
    void alertDialog(
      reason ?? `Couldn’t rename this document: ${result.message ?? result.reason}`,
    );
    return false;
  }
  // The file moved: drop the stale recents entry before adopting the
  // new identity (which records the new path), or the list would offer
  // a path that no longer exists.
  removeRecent(handle);
  adoptFileIdentity(filename, result.path, file.format ?? 'cmir', pinUid);
  showToast(`Renamed to ${displayFilename(filename)}`);
  return true;
}

function commitSaveResult(
  filename: string,
  handle: unknown | null,
  format: 'cmir' | 'docx',
  uid?: string,
): void {
  adoptFileIdentity(filename, handle, format, uid);
  // A committed save (e.g. Save-As of a recovered draft) writes the content
  // to a real file, so it's no longer a stale-recovery-overwrite candidate.
  clearRecoveredDraftMark(uid ?? activeDocIdentity().sessionUid);
  // Format/handle may have changed (e.g., Save-As from unsaved →
  // .cmir-with-handle), which flips the autosave button between
  // inert and effective states. A new handle also moots any earlier
  // autosave failure (the stale-path rescue lands here via Save As).
  reportAutosaveSuccess();
  refreshAutosaveBtn();
}

/** Public refresh hook. Multi-pane callers invoke this whenever a
 *  slot's visible doc changes (open, close, save-as rename) so the
 *  OS title — which summarizes every open slot — stays in sync
 *  even when the change doesn't move focus. */
export function refreshWindowTitle(): void {
  updateWindowTitle();
}

function pushSingleDocInfo(): void {
  const electronHost = getElectronHost();
  if (!electronHost || multiDocActive) return;
  // Only push for the single-doc layout's main view. Multi-pane
  // pushes per-record from its own filename-change hooks.
  if (registeredSingleDocUid === null) return;
  // The numbered name while the document has several windows, so Select
  // Speech Document can tell them apart.
  void electronHost.docInfoUpdate(
    registeredSingleDocUid,
    singleDocHost.filename ? withViewNumber(singleDocHost.filename) : singleDocHost.filename,
  );
}

/** Last path pushed to main for the macOS title-bar proxy icon.
 *  `undefined` = never pushed (fresh renderer, incl. crash reload). */
let lastRepresentedFile: string | null | undefined;

/** Point the window's title-bar proxy icon at the focused doc's
 *  on-disk file so it can be dragged into other apps (macOS; main
 *  no-ops elsewhere). Deduped — this rides the hot title path. */
function syncRepresentedFile(handle: unknown): void {
  const electronHost = getElectronHost();
  if (!electronHost) return;
  const path = typeof handle === 'string' && handle ? handle : null;
  if (path === lastRepresentedFile) return;
  lastRepresentedFile = path;
  void electronHost.setRepresentedFile(path);
}

/** Sync the active filename into the OS title bar (`document.title`)
 *  AND the in-app filename chip — the chip is the user-facing source
 *  of truth where the OS title isn't visible (frameless Electron
 *  windows, tiling WMs, hidden title-bar themes). Cheap; called on
 *  open / save / multi-doc focus change. Title format: single-doc
 *  `${filename} — CardMirror` ('CardMirror' if untitled); multi-pane
 *  joins every non-empty slot's name — the per-pane chip already
 *  identifies the focused doc, so the title serves as a workspace
 *  summary. */
function updateWindowTitle(): void {
  const focused = activeFile();
  // The side effects below must never keep the title from being set: a throw in
  // one of them used to leave the OS title stale.
  try {
    pushSingleDocInfo();
    reportSingleDocWorkspace();
    syncRepresentedFile(focused.handle);
  } catch (err) {
    console.warn('updateWindowTitle side effect failed:', err);
  }
  if (currentWindowName) {
    document.title = currentWindowName;
    if (multiDocActive && multiDocGetAllFilenames) {
      void getElectronHost()?.reportWindowDocs(
        multiDocGetAllFilenames().filter((n): n is string => !!n).map(displayFilename),
      );
    }
  } else if (currentTakeoverTitle()) {
    // Something full-window (Compare documents) is open over the document.
    document.title = `${currentTakeoverTitle()} — CardMirror`;
  } else if (multiDocActive && multiDocGetAllFilenames) {
    const names = multiDocGetAllFilenames()
      .filter((n): n is string => !!n)
      .map(displayFilename);
    document.title = names.length > 0
      ? `${names.join(' · ')} — CardMirror`
      : 'CardMirror';
    void getElectronHost()?.reportWindowDocs(names);
  } else {
    // An unsaved document is "Untitled", as in the blue bar and in
    // three-pane mode; plain "CardMirror" is the Home screen.
    document.title = focused.filename
      ? `${withViewNumber(displayFilename(focused.filename))} — CardMirror`
      : homeScreen.isVisible()
        ? 'CardMirror'
        : `${withViewNumber('Untitled')} — CardMirror`;
  }
  // The blue title bar (single-document window). The name reads without its
  // extension; a rename in progress keeps its field.
  ensureDocHeader();
  docHeader?.setName(withViewNumber(focused.filename ? docDisplayName(focused.filename) : 'Untitled'));
  docHeader?.setSaveTitle(focused.filename ? `Save "${displayFilename(focused.filename)}"` : 'Save');
  // Disk-change pushes are wired in every layout (a window that opens
  // straight into the three-pane workspace needs them for its panes'
  // badges too). The status-bar badge follows the active document in
  // single-doc mode only: multi-pane mode has its own per-pane badge
  // (embedded in each pane's footer by multi-pane-shell.ts), so a
  // background pane's disk state is never ambiguous about which document
  // it belongs to.
  ensureDiskBadge();
  if (!multiDocActive) {
    ensureSingleFileBadge();
    singleFileBadge?.refresh();
  }
}

// The title follows a Compare documents dialog opening and closing, and main
// is told so the "which window?" chooser can leave the window out.
// An unsaved document's title depends on whether Home is up, and Home hides
// after the title was last set (New document), so follow it too.
homeScreen.onVisibilityChange(() => updateWindowTitle());

onTakeoverChange(() => {
  updateWindowTitle();
  void getElectronHost()?.setWindowTakenOver(isTakenOver());
});

/** 1–2 letter initials from a display name, for a baked-in comment's
 *  margin badge. */
function initialsForName(name: string): string {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return ((parts[0]![0] ?? '') + (parts[parts.length - 1]![0] ?? '')).toUpperCase();
  }
  return (parts[0]?.slice(0, 2) ?? '').toUpperCase();
}

/** Bake private LearnStore threads (notes and/or AI threads) into an
 *  export doc as real `comment_range` marks + comment threads — the
 *  opt-in "include notes / AI comments on export" path. Each entity's
 *  anchor is resolved against `doc`; entities whose text didn't survive
 *  the export transform, or that have no turns, are skipped. Returns the
 *  marked-up doc plus the converted threads for the serializer. */
function bakePrivateThreadsIntoDoc(
  doc: PMNode,
  opts: { includeNotes: boolean; includeAiThreads: boolean },
): { doc: PMNode; threads: Thread[] } {
  const docId = activeDocIdentity().docId;
  if (!docId) return { doc, threads: [] };
  const markType = schema.marks['comment_range'];
  if (!markType) return { doc, threads: [] };
  const sources: { anchor: AnchorDescriptor | null; comments: LocalComment[] }[] = [];
  if (opts.includeAiThreads) sources.push(...learnStore.aiThreadsForDoc(docId));
  if (opts.includeNotes) sources.push(...learnStore.notesForDoc(docId));
  if (sources.length === 0) return { doc, threads: [] };
  let state = EditorState.create({ doc, schema });
  const threads: Thread[] = [];
  for (const src of sources) {
    if (!src.anchor || src.comments.length === 0) continue;
    const r = resolveDescriptor(state.doc, src.anchor);
    if (!r) continue; // text didn't survive the transform / unresolvable
    const rootId = newCommentId();
    const comments: Comment[] = src.comments.map((c, i) => ({
      id: i === 0 ? rootId : newCommentId(),
      author: c.author || 'You',
      initials: initialsForName(c.author),
      date: c.at,
      text: c.text,
      kind: c.ai ? 'ai' : 'human',
      parentId: i === 0 ? null : rootId,
    }));
    threads.push({ id: rootId, comments });
    state = state.apply(
      state.tr.addMark(r.from, r.to, markType.create({ threadId: rootId })),
    );
  }
  return { doc: state.doc, threads };
}

/** Serialize the active doc into bytes in the given format. Shared
 *  by the Save and Save-As flows. The `opts` arg controls export-
 *  time filtering (read mode, drop analytics / undertags / comments)
 *  and the opt-in baking of private notes / AI threads into comments. */
async function serializeForSave(
  format: 'cmir' | 'docx',
  opts: {
    includeComments: boolean;
    includeAnalytics: boolean;
    includeUndertags: boolean;
    readMode: boolean;
    /** Bake private notes into the file as real comments (opt-in). */
    includeNotes?: boolean;
    /** Bake AI threads into the file as real comments (opt-in). */
    includeAiThreads?: boolean;
    /** Keep only the cards that contain a reading marker, flat. */
    markedCardsOnly?: boolean;
    /** Keep only what's starred in the outline (and what's under it). */
    starredOnly?: boolean;
    /** Card numbers: keep the live skeleton, freeze as heading text, or
     *  remove. Omitted → freeze when the export drops numbered content
     *  (analytics / read mode / marked cards), else keep. */
    numbering?: NumberingExportMode;
    /** The save is a Send Doc, Read Doc or Marked Doc: a copy made for
     *  someone else. Only these carry the unread red (to Word). */
    presetCopy?: boolean;
  },
  /** Stable doc identity to embed (`.cmir` field / `.docx` docProps).
   *  Omitted for derived/lossy exports, which stay clean (no identity). */
  docId?: string,
): Promise<Uint8Array> {
  const liveDoc = view ? view.state.doc : currentDoc;
  // Card numbers are settled FIRST, on the full document, so the strips
  // below cannot renumber what survives: frozen as heading text or removed,
  // per the preset's setting or the Custom save's choice; a caller that
  // states no mode gets the rule (freeze when the export drops numbered
  // content). A full save keeps the live skeleton (numbering-bake.ts).
  const numbering: NumberingExportMode = opts.numbering ?? (exportFreezesNumbering(opts) ? 'freeze' : 'keep');
  const docToExport = applyNumberingExport(liveDoc, numbering);
  let exportDocNode = transformForExport(docToExport, {
    includeComments: opts.includeComments,
    includeAnalytics: opts.includeAnalytics,
    includeUndertags: opts.includeUndertags,
    readMode: opts.readMode,
    markedCardsOnly: opts.markedCardsOnly ?? false,
    starredOnly: opts.starredOnly ?? false,
    // Only a Send Doc / Read Doc / Marked Doc saved to Word (see
    // bakesUnreadRedOnSave).
    markUnreadAfterMarker: bakesUnreadRedOnSave(
      format,
      opts.presetCopy === true,
      settings.get('markUnreadAfterMarker'),
    ),
  });
  if (view) gcOrphanThreads(view);
  const baseThreads =
    opts.includeComments && view
      ? Array.from(getCommentsState(view.state).threads.values())
      : [];
  // Opt-in: convert the private annotation layer (notes / AI threads)
  // into real comments baked onto the export doc. Never touches the
  // working doc — this is a snapshot.
  const extraThreads: Thread[] = [];
  if (opts.includeNotes || opts.includeAiThreads) {
    const baked = bakePrivateThreadsIntoDoc(exportDocNode, {
      includeNotes: !!opts.includeNotes,
      includeAiThreads: !!opts.includeAiThreads,
    });
    exportDocNode = baked.doc;
    extraThreads.push(...baked.threads);
  }
  const allThreads = [...baseThreads, ...extraThreads];
  const threadsOpt = allThreads.length > 0 ? { threads: allThreads } : {};
  if (format === 'cmir') {
    // Async gzip: the DEFLATE runs off the main thread, so autosave's
    // debounced firing doesn't stall typing (manual saves get the same
    // benefit for free). Output bytes are identical to the sync path.
    // `.cmir` keeps intra-doc windows (self_ref) as live references — the
    // source is in the same file, so the file stays self-contained.
    return serializeNativeAsync(exportDocNode, { ...threadsOpt, ...(docId ? { docId } : {}) });
  }
  // Word has no live-window concept: materialize each self_ref window to real
  // cards (resolved from the source, ids re-stamped) before export.
  const docxNode = flattenSelfRefs(exportDocNode, newHeadingId);
  return toDocx(docxNode, {
    ...threadsOpt,
    ...(docId ? { docId } : {}),
    defaultFont: settings.get('bodyFont'),
    generator: DOCX_GENERATOR,
  });
}

/**
 * Run the Save As flow. Returns `true` when the user committed to a
 * save (and the bytes hit disk / downloaded), `false` when they
 * cancelled the dialog or the OS file picker.
 */
/** Live views + linked copies in the doc a save would serialize — the same
 *  doc `serializeForSave` exports (`view` when present, else `currentDoc`).
 *  A matched node isn't descended into: whatever it contains is part of the
 *  view/copy being flattened, not a separately-droppable link. */
function activeSaveDocLiveLinkCounts(): { views: number; copies: number } {
  const doc = view ? view.state.doc : currentDoc;
  const counts = { views: 0, copies: 0 };
  if (!doc) return counts;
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

/** Live view / linked-copy counts for whichever doc autosave would gate
 *  on right now — the focused multi-pane record, or (single-doc) the
 *  same doc `activeSaveDocLiveLinkCounts()` reads. Used by the autosave
 *  button to show a "paused" state distinct from "effective". */
function activeLiveLinkCounts(): { views: number; copies: number } {
  if (multiDocActive && multiDocGetFocusedLiveLinkCounts) {
    return multiDocGetFocusedLiveLinkCounts();
  }
  return activeSaveDocLiveLinkCounts();
}

/** Warn before a `.docx` write that would flatten live views / linked copies.
 *  Word can't store live links, so saving to `.docx` drops them (the content
 *  stays, the link doesn't) — a silent, one-way loss if the doc is later
 *  reopened from that `.docx`. Every INTERACTIVE `.docx`-writing path asks:
 *  Save, Save As, and the close/quit prompts in both layouts all route
 *  through `runSaveFlow` / `runSaveAsFlow`. Autosave can't pop this dialog
 *  on a timer, so it doesn't call this — it runs the same
 *  `activeSaveDocLiveLinkCounts()` check itself and only proceeds when the
 *  count is zero (provably nothing to warn about), skipping that tick
 *  otherwise rather than ever flattening without consent. Returns true to
 *  proceed, false to cancel. `.cmir` saves never ask (live windows stay
 *  live in that format). */
async function confirmDocxDropsLiveLinks(): Promise<boolean> {
  const { views, copies } = activeSaveDocLiveLinkCounts();
  const total = views + copies;
  if (total === 0) return true;
  const parts: string[] = [];
  if (views > 0) parts.push(views === 1 ? 'a live view' : `${views} live views`);
  if (copies > 0) parts.push(copies === 1 ? 'a linked copy' : `${copies} linked copies`);
  const what = parts.join(' and ');
  const them = total === 1 ? 'it' : 'them';
  return showConfirm({
    title: 'Saving to Word drops live links',
    message:
      `This document contains ${what}. Word (.docx) files can't hold live links, ` +
      `so saving to .docx flattens ${them} to plain cards — the content stays, but the ` +
      `link to the source is dropped and won't come back when you reopen the .docx. ` +
      `Save as CardMirror (.cmir) instead to keep ${them} live.`,
    confirmLabel: 'Save to Word anyway',
    cancelLabel: 'Cancel',
  });
}

/** Hardened Save-As entry: the flow must NEVER reject — callers range from
 *  fire-and-forget buttons (`void runSaveAsFlow()`) to close/quit handlers
 *  where an escaped rejection silently aborts the close (field bug
 *  2026-07-12: "click Save As → nothing happens"). A crash anywhere in the
 *  flow now surfaces as an explicit dialog and reads as a failed save. */
export async function runSaveAsFlow(): Promise<boolean> {
  // Save As runs in whichever window asked (its dialog shows there);
  // the window doing the file work then takes the new path over.
  try {
    await remoteWindow?.whenSettled();
    const ok = await runSaveAsFlowInner();
    if (ok) announceSavedToSiblingWindows();
    return ok;
  } catch (err) {
    console.error('Save As flow crashed:', err);
    void alertDialog(
      `Save As failed unexpectedly: ${err instanceof Error ? err.message : err}`,
    );
    return false;
  }
}

/** Write `bytes` into a remembered folder as `filename`, skipping the
 *  OS picker. Resolves the same `{name, handle}` `host.saveAs` does, or
 *  null when the write fails.
 *
 *  The picker's own overwrite prompt is gone on this path, so a name
 *  that is already taken is never replaced: the file is saved as
 *  "name (1)", "name (2)" … beside it. Silently clobbering a teammate's
 *  file because a folder was one click away is exactly the failure
 *  this shortcut must not introduce. */
async function saveIntoDirectory(
  dir: string,
  filename: string,
  bytes: Uint8Array,
  selfPath?: string,
): Promise<{ name: string; handle: string } | null> {
  const electron = getElectronHost();
  if (!electron?.writeFileAtPath) {
    void alertDialog('This build can’t save straight to a folder — use Save As instead.');
    return null;
  }
  const target = joinPath(dir, filename);
  try {
    // grantRead: this becomes the window's live doc and goes into
    // recents, so main has to keep it reopenable by path — the grant
    // the OS save dialog hands out, which this shortcut skips.
    // numberIfExists: a taken name is saved as "name (1)", "(2)" …
    // rather than replacing the file that is there.
    if (selfPath && selfPath === target) {
      // Saving the document onto its own file is a re-save, not a clash.
      await electron.writeFileAtPath(target, bytes, { grantRead: true, selfPath });
      return { name: filename, handle: target };
    }
    const written = await electron.writeFileAtPath(target, bytes, {
      numberIfExists: true,
      grantRead: true,
    });
    if (written && written !== 'collision') return { name: written.name, handle: written.handle };
    return { name: filename, handle: target };
  } catch (err) {
    void alertDialog(
      `Couldn’t save into ${dir}: ${err instanceof Error ? err.message : err}`,
    );
    return null;
  }
}

async function runSaveAsFlowInner(): Promise<boolean> {
  const file = activeFile();
  // The doc this Save As is for. The serialize below reads the FOCUSED
  // view and the commit used to land on the FOCUSED record, so a focus
  // change during the dialog or the OS picker saved one doc's bytes and
  // then gave the path to another doc — whose next save overwrote the file.
  const pinUid = focusedDocUid();
  // The doc's identity, fixed now: the flashcard bookkeeping after the
  // save forks from it, whatever is focused when the awaits return.
  const { docId: srcDocId, sessionUid } = activeDocIdentity();
  const suggestedName = basenameWithoutExt(file.filename ?? 'untitled');
  // Existing on-disk handle wins (preserves the file's current
  // format on Save As); otherwise honor the user's preferred
  // default for new docs.
  const defaultFormat: 'cmir' | 'docx' = file.format ?? settings.get('defaultSaveFormat');
  const choice = await openSaveAs({
    initialFilename: suggestedName,
    defaultFormat,
    // Only the desktop host can write to a bare directory path, which
    // is what a remembered location is.
    allowSaveLocations: !!getElectronHost()?.writeFileAtPath,
    markedCardCount: countMarkedCards(view ? view.state.doc : currentDoc),
    starredCount: countStarred(view ? view.state.doc : currentDoc),
  });
  if (!choice) return false;
  // Writing to .docx flattens live views / linked copies — confirm first.
  if (choice.format === 'docx' && !(await confirmDocxDropsLiveLinks())) return false;
  if (focusedDocUid() !== pinUid) return abortSaveForFocusChange();
  // A full-fidelity save (everything included, not read-mode) IS the
  // working document written to disk, so the doc adopts the new
  // name / handle / format. Anything that drops content — the Send
  // Doc / Read Doc presets, or a Save Custom with boxes unchecked —
  // produces a separate, lossy export: the working document keeps
  // its own identity (otherwise it would think it's named e.g.
  // SEND_X and the duplicate-open guard would block reopening that
  // export), its dirty state, and its recovery journal.
  // Baking the private layer (notes / AI threads) into the file is a
  // one-way snapshot, so it's a derived export too — the working doc
  // keeps its own identity AND its private layer (otherwise reopening
  // would double-load the notes as both comments and re-anchored notes).
  const isFullSave =
    choice.includeComments &&
    choice.includeAnalytics &&
    choice.includeUndertags &&
    !choice.readMode &&
    !choice.includeNotes &&
    !choice.includeAiThreads &&
    !choice.markedCardsOnly &&
    !choice.starredOnly &&
    choice.numbering === 'keep';
  // A full Save As is a distinct logical doc → fork a new docId (the
  // original file keeps its own). Derived/lossy exports get no docId
  // (clean copies). Works in both layouts via the focused-doc identity.
  const forkDocId = isFullSave ? crypto.randomUUID() : undefined;
  const serialize = (): Promise<Uint8Array> =>
    serializeForSave(
      choice.format,
      {
        includeComments: choice.includeComments,
        includeAnalytics: choice.includeAnalytics,
        includeUndertags: choice.includeUndertags,
        readMode: choice.readMode,
        includeNotes: choice.includeNotes,
        includeAiThreads: choice.includeAiThreads,
        markedCardsOnly: choice.markedCardsOnly,
        starredOnly: choice.starredOnly ?? false,
        numbering: choice.numbering,
        presetCopy: choice.presetCopy !== null,
      },
      forkDocId,
    );
  const filters = saveFiltersForFormat(choice.format);
  // A remembered folder (fork) writes straight there; everything else goes
  // through the OS picker. Both produce the same {name, handle}.
  const sourcePath = typeof file.handle === 'string' && file.handle ? file.handle : undefined;
  const destinationDir = choice.destinationDir;
  const writeToFolder = destinationDir
    ? (bytes: Uint8Array) => saveIntoDirectory(destinationDir, choice.filename, bytes, sourcePath)
    : undefined;
  // Remember where a save landed so it is offered next time (the list
  // fills from OS-picker saves too).
  const rememberLocation = (handle: unknown): void => {
    if (typeof handle === 'string' && handle) recordSaveLocation(dirnameOf(handle));
  };
  const failed = (err: unknown): false => {
    console.error('Save failed:', err);
    const lockedMsg = fileLockedMessage(err);
    void alertDialog(`Save failed: ${lockedMsg ?? (err instanceof Error ? err.message : err)}`);
    return false;
  };

  if (!isFullSave) {
    // Derived export: a separate file made FROM the document. The
    // document's identity, dirty state and journal are untouched, so
    // this is not the document host's business.
    try {
      // Same pre-write watchdog as the in-place save: a hung serialize
      // here suppressed even the OS file picker (field case 2026-08-29).
      const bytes = await warnIfSlow(serialize(), choice.filename);
      const result = writeToFolder
        ? await writeToFolder(bytes)
        : await getHost().saveAs(choice.filename, bytes, {
            filters,
            // Open the dialog next to the doc's current path (or, after a
            // rename/move broke it, the nearest surviving parent folder).
            ...(sourcePath ? { nearPath: sourcePath } : {}),
          });
      if (!result) return false;
      rememberLocation(result.handle);
      // Says where the file went, with a button to open its folder.
      const exportElectron = getElectronHost();
      showSavedNotice(result.name, result.handle, exportElectron?.showItemInFolder?.bind(exportElectron));
      // Still surface the new file in recents so it's reachable.
      recordRecent({
        handle: typeof result.handle === 'string' ? result.handle : null,
        filename: result.name,
        format: choice.format,
      });
      flashSaveSuccess();
      markNonPristineStarter();
      return true;
    } catch (err) {
      return failed(err);
    }
  }

  // Full save: the document moves to the new file. The file work is the
  // document's (DocumentHost.saveAsNewFile); the bookkeeping that
  // follows it — the flashcard layer's ids — is done here.
  const docHost = activeDocumentHost();
  if (!docHost) return false;
  // Did this doc have a real on-disk original? (file.handle is the
  // PRE-save handle.) A never-saved doc has no original to preserve,
  // so its annotations MOVE to the new file rather than copy —
  // otherwise an in-doc flashcard's minted docId would linger as a
  // phantom "Untitled" group.
  const hadOnDiskOriginal = file.handle != null;
  const outcome = await docHost.saveAsNewFile({
    suggestedName: choice.filename,
    format: choice.format,
    filters,
    serialize,
    ...(writeToFolder ? { writeTo: writeToFolder } : {}),
  });
  if (outcome.kind === 'cancelled') return false;
  if (outcome.kind === 'failed') return failed(outcome.error);
  rememberLocation(outcome.handle);
  try {
    if (forkDocId) {
      if (srcDocId && hadOnDiskOriginal) {
        // Real file → fork: the original keeps its cards; the copy
        // follows the new file.
        learnStore.copyDocAnnotations(srcDocId, forkDocId);
      } else if (srcDocId) {
        // Never-saved doc whose docId was minted by an in-doc
        // flashcard: move it, don't copy.
        learnStore.rekeyDoc(srcDocId, forkDocId);
      } else {
        // Never-saved + never-minted: annotations are still under the
        // session uid.
        learnStore.rekeyDoc(sessionUid, forkDocId);
      }
      setDocIdForUid(sessionUid, forkDocId);
      learnStore.registerDoc({
        docId: forkDocId,
        path: typeof outcome.handle === 'string' ? outcome.handle : null,
        name: outcome.name,
        format: choice.format,
      });
    }
    flashSaveSuccess();
    markNonPristineStarter();
    // Save As says where the file went, with a button to open its folder.
    const savedElectron = getElectronHost();
    showSavedNotice(outcome.name, outcome.handle, savedElectron?.showItemInFolder?.bind(savedElectron));
    return true;
  } catch (err) {
    return failed(err);
  }
}

/** One silent preset export — the keyboard-bindable automation of a Save-As
 *  preset (Send Doc, Read Doc). The destination comes from the type's own
 *  settings: `destinationKey` chooses between the source file's own folder
 *  (`sameFolder`) and a fixed folder (`folderKey`); the format follows
 *  `formatKey` (`default` = `defaultSaveFormat`; the Save As dialog is
 *  untouched); the prefix honors `prefixPresetSaveFilenames` (same as the
 *  preset).
 *
 *  Falls back to the OS Save-As dialog when the silent destination can't be
 *  resolved — a never-saved doc in same-folder mode, an unset fixed folder, a
 *  name collision with the source file, or a non-Electron host.
 *
 *  Like the preset, this is a lossy export: the working document keeps its
 *  own identity, dirty state, and recovery journal. Returns `true` when bytes
 *  hit disk, `false` on cancel / error. */
interface SilentExportSpec {
  /** For the failure alert ("Send doc save failed: …"). */
  label: string;
  formatKey: 'sendDocFormat' | 'readDocFormat' | 'starredDocFormat';
  prefixKey: 'sendDocPrefix' | 'readDocPrefix' | 'starredDocPrefix';
  destinationKey: 'sendDocDestination' | 'readDocDestination' | 'starredDocDestination';
  folderKey: 'sendDocFolder' | 'readDocFolder' | 'starredDocFolder';
  /** The preset's own export options (save-as-ui.ts). */
  exportOptions: {
    includeComments: boolean;
    includeAnalytics: boolean;
    includeUndertags: boolean;
    readMode: boolean;
    starredOnly?: boolean;
    numbering: NumberingExportMode;
  };
}
async function runSilentExportFlow(spec: SilentExportSpec): Promise<boolean> {
  const file = activeFile();
  const format: 'cmir' | 'docx' = effectiveDocTypeFormat(spec.formatKey);
  const base = basenameWithoutExt(file.filename ?? 'untitled');
  const filename =
    (settings.get('prefixPresetSaveFilenames') ? settings.get(spec.prefixKey) : '') +
    `${base}.${format}`;

  // Resolve the silent destination. Fixed-folder mode needs a configured path;
  // same-folder mode needs an on-disk source. Either missing → the dialog
  // fallback below. `sourceHandle` is ALWAYS passed to the IPC so the desktop
  // numbers a taken name ("name (1)") instead of overwriting, in BOTH modes —
  // including when a custom/empty prefix would land the export on the source's
  // exact path, so the original document is never replaced.
  const sourceHandle =
    typeof file.handle === 'string' && file.handle ? file.handle : null;
  const fixedFolderMode = settings.get(spec.destinationKey) === 'fixedFolder';
  const folder = fixedFolderMode ? settings.get(spec.folderKey) || null : null;
  const destResolvable = fixedFolderMode ? folder !== null : sourceHandle !== null;

  try {
    // Lossy export → no docId embedded (stays a clean copy).
    const bytes = await serializeForSave(format, { ...spec.exportOptions, presetCopy: true });

    const electron = getElectronHost();
    let result: { name: string; handle?: unknown } | null = null;
    // The write made a brand-new file (what the notice's Undo may trash).
    let created = false;
    if (electron && destResolvable) {
      const silent = await electron.saveSendDoc(
        { folder, siblingHandle: sourceHandle, filename },
        bytes,
      );
      if (silent !== 'collision' && silent !== null) created = silent.created === true;
      if (silent === 'collision') {
        // Defensive: main numbers a taken name now ("name (1)") and no longer
        // answers 'collision'; an older shell might, so ask where instead.
        result = await getHost().saveAs(filename, bytes, {
          filters: saveFiltersForFormat(format),
          ...(sourceHandle ? { nearPath: sourceHandle } : {}),
        });
      } else {
        result = silent;
      }
    } else {
      // Never-saved doc (same-folder mode), unset fixed folder, or a
      // non-Electron host: no location is set for this kind of save, so the OS
      // dialog asks where.
      result = await getHost().saveAs(filename, bytes, {
        filters: saveFiltersForFormat(format),
        ...(sourceHandle ? { nearPath: sourceHandle } : {}),
      });
    }
    if (!result) return false;
    // Surface the export in recents so it's reachable, but never touch
    // the working doc's identity / dirty state (it's a derived copy).
    const savedHandle = typeof result.handle === 'string' ? result.handle : null;
    recordRecent({
      handle: savedHandle,
      filename: result.name,
      format,
    });
    flashSaveSuccess();
    markNonPristineStarter();
    if (settings.get('exportSaveUndo') && created && savedHandle && electron?.trashExport) {
      // With the Undo setting on, the notice carries an Undo that moves the new
      // file to the trash and takes it back out of Recent.
      const trash = electron.trashExport.bind(electron);
      showExportUndoNotice({
        label: spec.label,
        fileName: result.name,
        handle: savedHandle,
        undo: async () => {
          const ok = await trash(savedHandle).catch(() => false);
          if (ok) removeRecent(savedHandle);
          return ok;
        },
      });
    } else {
      showPresetSavedNotice(spec.label, result.name, result.handle, electron?.showItemInFolder?.bind(electron));
    }
    return true;
  } catch (err) {
    console.error(`${spec.label} save failed:`, err);
    void alertDialog(`${spec.label} save failed: ${err instanceof Error ? err.message : err}`);
    return false;
  }
}

/**
 * Save a Send Doc silently — the keyboard-bindable automation of the
 * Save-As dialog's "Send Doc" preset. A send doc drops comments,
 * analytics, and undertags (full, non-read-mode export). Settings:
 * `sendDocDestination` / `sendDocFolder` / `sendDocFormat` / `SEND_` prefix.
 */
export async function runSaveSendDocFlow(): Promise<boolean> {
  return runSilentExportFlow({
    label: 'Send doc',
    formatKey: 'sendDocFormat',
    prefixKey: 'sendDocPrefix',
    destinationKey: 'sendDocDestination',
    folderKey: 'sendDocFolder',
    // Send Doc filtering — drop comments / analytics / undertags; card
    // numbers frozen or removed per the setting.
    exportOptions: {
      includeComments: false,
      includeAnalytics: false,
      includeUndertags: false,
      readMode: false,
      numbering: settings.get('sendDocNumbering'),
    },
  });
}

/**
 * Save a Read Doc silently — the automation of the Save-As dialog's "Read
 * Doc" preset (the read-mode view: what is read aloud, with comments,
 * analytics, and undertags stripped). Added for symmetry with Save Send
 * Doc; unbound by default. Settings: `readDocDestination` /
 * `readDocFolder` / `readDocFormat` / `READ_` prefix.
 */
export async function runSaveReadDocFlow(): Promise<boolean> {
  return runSilentExportFlow({
    label: 'Read doc',
    formatKey: 'readDocFormat',
    prefixKey: 'readDocPrefix',
    destinationKey: 'readDocDestination',
    folderKey: 'readDocFolder',
    exportOptions: {
      includeComments: false,
      includeAnalytics: false,
      includeUndertags: false,
      readMode: true,
      // Read mode keeps every heading, so nothing renumbers: live numbering.
      numbering: 'keep',
    },
  });
}

/**
 * Save a Starred Doc silently — the automation of the Save-As dialog's "Starred
 * Doc" preset: every card, analytic, pocket, hat and block you starred in the
 * outline (a starred heading brings everything under it), plus the pocket / hat
 * / block headings above each, and nothing else. Unbound by default. Settings:
 * `starredDocDestination` / `starredDocFolder` / `starredDocFormat` /
 * `starredDocNumbering` / `STARRED_` prefix. No-ops with a toast when nothing is
 * starred.
 */
export async function runSaveStarredDocFlow(): Promise<boolean> {
  const docToExport = view ? view.state.doc : currentDoc;
  if (countStarred(docToExport) === 0) {
    showToast('Nothing starred to save.');
    return false;
  }
  return runSilentExportFlow({
    label: 'Starred doc',
    formatKey: 'starredDocFormat',
    prefixKey: 'starredDocPrefix',
    destinationKey: 'starredDocDestination',
    folderKey: 'starredDocFolder',
    exportOptions: {
      includeComments: false,
      includeAnalytics: true,
      includeUndertags: true,
      readMode: false,
      starredOnly: true,
      numbering: settings.get('starredDocNumbering'),
    },
  });
}

/**
 * Save Marked Cards silently — the keyboard-bindable automation of the Save-As
 * dialog's "Marked Cards" preset. Extracts only the cards containing a reading
 * marker (flat — no headings, no analytics). Destination comes from settings:
 * `markedCardsDestination` chooses the source file's folder (`sameFolder`) or a
 * fixed folder (`markedCardsFolder`); the format follows `markedDocFormat`
 * (`default` = `defaultSaveFormat`);
 * the `MARKED_` prefix honors `prefixPresetSaveFilenames`. Same dialog fallbacks
 * and derived-export semantics (working doc untouched) as Save Send Doc. No-ops
 * with a toast when nothing is marked. Returns `true` when bytes hit disk.
 */
export async function runSaveMarkedCardsFlow(): Promise<boolean> {
  const docToExport = view ? view.state.doc : currentDoc;
  if (countMarkedCards(docToExport) === 0) {
    showToast('No marked cards to save.');
    return false;
  }
  const file = activeFile();
  const format: 'cmir' | 'docx' = effectiveDocTypeFormat('markedDocFormat');
  const base = basenameWithoutExt(file.filename ?? 'untitled');
  const filename =
    (settings.get('prefixPresetSaveFilenames') ? settings.get('markedDocPrefix') : '') +
    `${base}.${format}`;

  // The desktop numbers a taken name ("name (1)") instead of overwriting, so the
  // original is never replaced in either destination mode.
  const sourceHandle =
    typeof file.handle === 'string' && file.handle ? file.handle : null;
  const fixedFolderMode = settings.get('markedCardsDestination') === 'fixedFolder';
  const folder = fixedFolderMode ? settings.get('markedCardsFolder') || null : null;
  const destResolvable = fixedFolderMode ? folder !== null : sourceHandle !== null;

  try {
    const bytes = await serializeForSave(format, {
      includeComments: false,
      includeAnalytics: false,
      includeUndertags: true,
      readMode: false,
      markedCardsOnly: true,
      numbering: settings.get('markedDocNumbering'),
      presetCopy: true,
    });

    const electron = getElectronHost();
    let result: { name: string; handle?: unknown } | null = null;
    if (electron && destResolvable) {
      // Reuse the Send Doc silent-write IPC — it writes bytes to a
      // folder/sibling + filename, agnostic to what the bytes are.
      const silent = await electron.saveSendDoc(
        { folder, siblingHandle: sourceHandle, filename },
        bytes,
      );
      if (silent === 'collision') {
        result = await getHost().saveAs(filename, bytes, {
          filters: saveFiltersForFormat(format),
          ...(sourceHandle ? { nearPath: sourceHandle } : {}),
        });
      } else {
        result = silent;
      }
    } else {
      result = await getHost().saveAs(filename, bytes, {
        filters: saveFiltersForFormat(format),
        ...(sourceHandle ? { nearPath: sourceHandle } : {}),
      });
    }
    if (!result) return false;
    recordRecent({
      handle: typeof result.handle === 'string' ? result.handle : null,
      filename: result.name,
      format,
    });
    flashSaveSuccess();
    markNonPristineStarter();
    showPresetSavedNotice('Marked doc', result.name, result.handle, electron?.showItemInFolder?.bind(electron));
    return true;
  } catch (err) {
    console.error('Marked cards save failed:', err);
    void alertDialog(`Marked cards save failed: ${err instanceof Error ? err.message : err}`);
    return false;
  }
}

/**
 * Run the "silent" Save flow — writes back to the existing on-disk
 * file in its existing format, no dialog. Falls through to Save-As
 * when we have no handle (brand-new doc, host without in-place save
 * support, etc.). Returns the same boolean as Save-As.
 */
/** Hardened Save entry — same never-reject contract as runSaveAsFlow. */
// ─── In-flight save state ──────────────────────────────────────────
// Amber pulse on the save button from click until the save settles —
// the click acknowledgement the hung-write field case exposed as
// missing (nothing visible happened for the watchdog's first 10s).
// Applied only after a short delay so fast saves go straight to the
// ✓ flash without an amber flicker. Depth-counted: the close flows
// also route through runSaveFlow.
const SAVING_STATE_DELAY_MS = 250;
let savingDepth = 0;
let savingStateTimer: number | null = null;
function setSaveInProgress(on: boolean): void {
  if (on) {
    savingDepth++;
    if (savingDepth > 1) return;
    savingStateTimer = window.setTimeout(() => {
      savingStateTimer = null;
      exportBtn.classList.add('pmd-save-saving');
      docHeader?.setSaving(true);
    }, SAVING_STATE_DELAY_MS);
  } else {
    savingDepth = Math.max(0, savingDepth - 1);
    if (savingDepth > 0) return;
    if (savingStateTimer !== null) {
      window.clearTimeout(savingStateTimer);
      savingStateTimer = null;
    }
    exportBtn.classList.remove('pmd-save-saving');
    docHeader?.setSaving(false);
  }
}


export async function runSaveFlow(): Promise<boolean> {
  if (fileWorkIsElsewhere()) {
    // Never saved: there is no file to write in place, so this is a
    // Save As, and its dialog belongs in THIS window.
    if (!singleDocHost.handle || !singleDocHost.format) return runSaveAsFlow();
    delegatedSavePending = true;
    remoteWindow!.note({ t: 'please-save' });
    return true;
  }
  setSaveInProgress(true);
  try {
    // Everything typed here must be in the document before it is written.
    await remoteWindow?.whenSettled();
    const ok = await runSaveFlowInner();
    if (ok) announceSavedToSiblingWindows();
    return ok;
  } catch (err) {
    console.error('Save flow crashed:', err);
    void alertDialog(`Save failed unexpectedly: ${err instanceof Error ? err.message : err}`);
    return false;
  } finally {
    setSaveInProgress(false);
  }
}

/** The changed-on-disk decision, shared by manual save and the
 *  autosave conflict path. A compact promptForChoice rather than the
 *  route-style dialog: this is a small pick-one, not a Save/Don't
 *  Save-family confirmation (user call, 2026-08-17). */
// ─── Disk conflicts: keep both, badge, reload ───────────────────────
// (Design brief 2026-09-06.) A save refused because the file changed on
// disk — or because this window holds no baseline for it — never
// destroys the on-disk version: the in-memory document is written as a
// conflicted copy beside the original, the window switches to the copy,
// and the status-bar chip says so. No dialog at save time; the badge's
// click is where the user decides anything.

/** Write `bytes` as a conflicted copy beside `file.handle`, switch the
 *  active document to the copy, announce it. False when the copy could
 *  not be written (then the caller reports a failed save). */
export async function keepBothForActiveFile(
  file: { handle: string; filename: string | null; format: 'cmir' | 'docx' },
  bytes: Uint8Array,
  /** The doc being saved — the switch to the copy lands on it, not on
   *  whatever is focused when the copy finishes writing. */
  uid?: string,
): Promise<boolean> {
  const electron = getElectronHost();
  if (!electron) return false;
  try {
    const copy = await electron.saveConflictedCopy(file.handle, bytes, conflictedCopyUserName());
    // Mark the copy BEFORE the identity switch registers it, so the
    // registration keeps the kept-copy state.
    noteKeptCopy(copy.handle, file.handle);
    commitSaveResult(copy.name, copy.handle, file.format, uid);
    // No chip or toast: the pill's "Conflicted copy" state is the announcement.
    return true;
  } catch (err) {
    console.error('Conflicted-copy save failed:', err);
    void alertDialog(`Couldn't save a conflicted copy: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/** Serialize the active document the way Save does (its working file:
 *  everything in it — see working-copy.ts). */
async function serializeActiveForSave(format: 'cmir' | 'docx', docId: string | null): Promise<Uint8Array> {
  if (!view) throw new Error('No document is open.');
  return serializeWorkingCopy(view, format, docId, documentIo.docxOptions);
}


/** A live multi-pane window this doc could move to (right-click a
 *  pane's title chip → "Move to…"). Desktop only. */
export type MoveDocWindowCandidate = MultiPaneWindowInfo;

/** Other windows the focused doc could move to. Empty on a host that
 *  doesn't support it (web, or an older preload) — the caller then
 *  offers only "New Window". Never throws: a failed query just means
 *  no cross-window candidates today. */
export async function listMoveDocTargets(): Promise<MoveDocWindowCandidate[]> {
  const electron = getElectronHost();
  if (!electron?.listMultiPaneWindows) return [];
  try {
    return await electron.listMultiPaneWindows();
  } catch (err) {
    console.warn('listMultiPaneWindows failed:', err);
    return [];
  }
}

/** Move the FOCUSED pane's doc to another window — an existing one
 *  (`target` a window id) or a fresh one (`target: 'new-window'`).
 *
 *  Serializes the doc's CURRENT bytes, live edits included, at full
 *  fidelity (same options as an ordinary Save) — this hands off a
 *  live document, not an export. The handoff is confirmed delivered
 *  BEFORE this pane's own copy is closed, so a destination that
 *  vanished between the right-click and the pick (window closed,
 *  spawn failed) leaves the source untouched rather than losing the
 *  document. Returns whether the move completed.
 *
 *  Refuses a doc in a live collaboration session: its content lives
 *  in the Loro binding tied to THIS EditorView, not just in its
 *  bytes, so handing off bytes alone would silently fork the session
 *  rather than move it. Leaving the session first (Settings, or the
 *  session's own controls) makes it plain .cmir/.docx and movable. */
export async function moveFocusedDocToWindow(
  target: number | 'new-window',
): Promise<boolean> {
  const electron = getElectronHost();
  if (!electron) return false;
  const { docId, sessionUid } = activeDocIdentity();
  if (collabCopresenceFor(sessionUid) != null) {
    void alertDialog(
      'Can’t move a document that’s in a live collaboration session — leave the session first.',
    );
    return false;
  }
  // Open in several views (New Window): moving one would leave the others
  // behind holding the same document, so it would then be open twice.
  if (multiDocActive && multiDocFocusedHasLinkedViews?.()) {
    void alertDialog(
      'This document is open in more than one view. Close its other views first, then move it.',
    );
    return false;
  }
  const file = activeFile();
  if (!file.filename) return false; // nothing focused to move
  const format = file.format ?? settings.get('defaultSaveFormat');
  let bytes: Uint8Array;
  try {
    bytes = await serializeActiveForSave(format, docId);
  } catch (err) {
    void alertDialog(
      `Couldn’t prepare this document to move: ${err instanceof Error ? err.message : err}`,
    );
    return false;
  }
  // The move preserves live edits, not just the bytes-vs-disk
  // relationship: if this pane had unsaved changes, the destination
  // must open dirty too, or the "no unsaved changes" indicator would
  // lie — those edits still exist nowhere on `handle`'s actual disk
  // content.
  const dirty = multiDocGetFocusedFile?.()?.dirty ?? false;
  const payload = {
    filename: file.filename,
    bytes,
    handle: typeof file.handle === 'string' ? file.handle : null,
    markDirty: dirty,
  };
  if (target === 'new-window') {
    try {
      await electron.spawnWindow({ ...payload, format, uid: null });
    } catch (err) {
      console.error('Move to new window failed:', err);
      void alertDialog(
        `Couldn’t open a new window: ${err instanceof Error ? err.message : err}`,
      );
      return false;
    }
  } else {
    if (!electron.moveDocToWindow) {
      void alertDialog('This build can’t move documents between windows.');
      return false;
    }
    let result: { ok: true } | { ok: false; reason: string };
    try {
      result = await electron.moveDocToWindow(target, payload);
    } catch (err) {
      console.error('Move to window failed:', err);
      void alertDialog(
        `Couldn’t move this document: ${err instanceof Error ? err.message : err}`,
      );
      return false;
    }
    if (!result.ok) {
      void alertDialog(
        result.reason === 'window-gone'
          ? 'That window closed — pick another destination.'
          : 'Couldn’t move this document.',
      );
      return false;
    }
  }
  // Delivered (or the new window is spawned and owns the path claim
  // via its own boot — see routeInitialDocIntoWorkspace) — only now
  // is it safe to drop this pane's own copy. By uid, not "whatever's
  // focused": the moving-doc's own pane may no longer be focused by
  // now (the user is free to click around during the awaits above).
  if (multiDocActive && multiDocCloseFocusedSilently) {
    await multiDocCloseFocusedSilently(sessionUid);
  }
  return true;
}

/** Badge action: "Keep mine as a copy" without a prior refused save. */
export async function saveActiveAsConflictedCopy(): Promise<void> {
  const file = activeFile();
  if (typeof file.handle !== 'string' || !file.handle || !file.format) return;
  const docHost = activeDocumentHost();
  if (!docHost) return;
  if (!(await docHost.saveAsConflictedCopy({ docId: ensureActiveDocId() }))) return;
  flashSaveSuccess();
  reportAutosaveSuccess();
}

/** Badge action: the double-confirmed Overwrite. Exported for the
 *  multi-pane per-pane cloud badge — see `saveActiveAsConflictedCopy`. */
export async function saveActiveForcingDisk(): Promise<void> {
  const file = activeFile();
  if (typeof file.handle !== 'string' || !file.handle || !file.format) return;
  const docHost = activeDocumentHost();
  if (!docHost) return;
  const outcome = await docHost.saveInPlace({ docId: ensureActiveDocId(), force: true });
  if (outcome.kind === 'failed') {
    const err = outcome.error;
    void alertDialog(`Save failed: ${fileLockedMessage(err) ?? (err instanceof Error ? err.message : String(err))}`);
    return;
  }
  // The write hung and the user took the watchdog's Save As offer.
  if (outcome.kind === 'wants-save-as') {
    void runSaveAsFlow();
    return;
  }
  if (outcome.kind !== 'saved') return;
  flashSaveSuccess();
  reportAutosaveSuccess();
}

/** Pill action "Keep their changes": replace the in-memory document
 *  with the file on disk, discarding unsaved edits (the option's own
 *  caption says so; no separate confirmation — design call). */
let multiDocReloadFromDisk: ((handle: string) => Promise<void>) | null = null;
export function setMultiDocReloadFromDisk(fn: ((handle: string) => Promise<void>) | null): void {
  multiDocReloadFromDisk = fn;
}
async function reloadActiveFromDisk(handle: string): Promise<void> {
  if (multiDocActive) {
    await multiDocReloadFromDisk?.(handle);
    return;
  }
  const electron = getElectronHost();
  if (!electron) return;
  const file = await electron.readFileAtPath(handle);
  if (!file) {
    reportReloadFailure(
      `Couldn't reload "${docDisplayName(singleDocHost.filename ?? 'This document')}" — the file is no longer readable at its location.`,
    );
    return;
  }
  try {
    const openBytes = await maybeDecryptForOpen(file.bytes, file.name);
    let docNode: PMNode;
    let docThreads: Thread[] | undefined;
    let docId: string | null;
    if (!bytesLookLikeDocx(openBytes)) {
      const parsed = parseNative(openBytes);
      docNode = parsed.doc;
      docThreads = parsed.threads.length > 0 ? parsed.threads : undefined;
      docId = parsed.docId;
    } else {
      const result = await openDocxOffThread(openBytes);
      docNode = result.doc;
      docThreads = result.threads;
      docId = result.docId;
    }
    if (remoteWindow && view) {
      // The document is shown in several windows: replace its CONTENT
      // (every window follows) rather than remount this one window,
      // which would cut it off from the others. One undoable step.
      const v = view;
      v.dispatch(v.state.tr.replaceWith(0, v.state.doc.content.size, docNode.content));
      if (!v.state.doc.eq(docNode)) {
        showToast('Couldn\'t reload — part of the document is locked right now. Try again in a moment.');
        return;
      }
      v.dispatch(loadThreads(v.state, docThreads ?? []));
      await remoteWindow?.whenSettled();
      singleDocHost.setDirty(false);
      await clearCurrentJournal().catch(() => {});
      await registerDocPath(file.handle);
      noteReloaded(file.handle);
      announceSavedToSiblingWindows();
      return;
    }
    // The mount builds a fresh outline at the default depth; keep which
    // headings were open instead of folding them all back.
    const navState = navPanel.captureViewState();
    // Where the caret and the reading line were, so reload does not drop you
    // at the top of the document.
    const savedPosition = view ? captureReloadPosition(view) : null;
    // The mount gives the document a fresh uid; the speech designation
    // belongs to the document, so carry it over.
    const wasSpeech = getSpeechDocResolver().isSpeechByUid(singleDocHost.uid);
    mountOpenedSingleDoc({
      docNode,
      docThreads,
      docId,
      name: file.name,
      handle: file.handle,
      format: file.format,
      dirty: false,
      recordAsRecent: false,
    });
    navPanel.restoreViewState(navState);
    if (savedPosition && view) restoreReloadPosition(view, savedPosition);
    if (wasSpeech) getSpeechDocResolver().setSpeechByUid(singleDocHost.uid);
    // Same handle as before, so the mount did not re-register: claim the
    // fresh read as the baseline explicitly.
    await registerDocPath(file.handle);
    noteReloaded(file.handle);
    clearReloadFailure();
    showToast(`Reloaded “${file.name}” from disk.`);
  } catch (err) {
    if (err instanceof OpenCancelledError) return;
    reportReloadFailure(`Couldn't reload: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Three-pane layout's half of the auto-apply handler (see below). */
let multiDocAutoApply: ((handle: string) => Promise<AutoApplyOutcome>) | null = null;
export function setMultiDocAutoApply(fn: ((handle: string) => Promise<AutoApplyOutcome>) | null): void {
  multiDocAutoApply = fn;
}
/** Registered with the disk-conflict tracker: a clean document follows the
 *  file when another device saves it. See disk-auto-apply.ts. */
function autoApplyForHandle(handle: string): Promise<AutoApplyOutcome> {
  if (multiDocActive) return multiDocAutoApply ? multiDocAutoApply(handle) : Promise.resolve('skipped');
  if (!view || handle !== singleDocHost.handle) return Promise.resolve('skipped');
  const target = view;
  return autoApplyDiskChange(handle, {
    view: target,
    isCurrent: () => view === target && singleDocHost.handle === handle,
    isDirty: () => singleDocHost.dirty,
    isSuppressed: () => readModeStateForActive() || getTimerStateNow().poppedOut,
    inSession: () => collabCopresenceFor(activeDocIdentity().sessionUid) != null,
    hasLiveLinks: () => {
      const { views, copies } = activeSaveDocLiveLinkCounts();
      return views + copies > 0;
    },
    markClean: markCurrentDocClean,
    claimBaseline: () => registerDocPath(handle),
  });
}

let diskBadgeInstalled = false;
let diskBadgeDeps: DiskBadgeDeps | null = null;

/** The status-bar file badge (single-doc mode), created the first time a
 *  single-doc window needs it. */
function ensureSingleFileBadge(): void {
  if (singleFileBadge || !diskBadgeDeps) return;
  const slot = document.getElementById('status-file-badge');
  if (slot) singleFileBadge = createPaneDiskBadge(diskBadgeDeps, slot);
}

/** Create the file badge in the status bar and wire main's disk-changed pushes.
 *  Idempotent. Waits for the left tray to exist: it is created at boot for
 *  every layout except mobile, which has no pills at all. */
function ensureDiskBadge(): void {
  if (diskBadgeInstalled) return;
  if (!document.querySelector('.pmd-pill-tray')) return;
  diskBadgeInstalled = true;
  const deps: DiskBadgeDeps = {
    getActive: () => {
      const f = activeFile();
      return { handle: typeof f.handle === 'string' ? f.handle : null, name: f.filename };
    },
    isSuppressed: () => readModeStateForActive() || getTimerStateNow().poppedOut,
    isDirty: () => (multiDocActive ? (multiDocGetFocusedFile?.()?.dirty ?? false) : singleDocHost.dirty),
    isSessionHost: () => collabCopresenceFor(activeDocIdentity().sessionUid)?.role === 'host',
    reveal: (handle) => void getElectronHost()?.showItemInFolder?.(handle),
    dragHost: () => getElectronHost(),
    cloudRelativePath: (path) => getElectronHost()?.cloudRelativePath?.(path) ?? Promise.resolve(null),
    // In a window that leaves the file work to another window of the
    // same document, the choice is made here and carried out there.
    reloadFromDisk: async (handle) => {
      if (fileWorkIsElsewhere()) return void remoteWindow!.note({ t: 'disk-choice', choice: 'theirs' } satisfies SiblingNote);
      await reloadActiveFromDisk(handle);
    },
    keepMineAsCopy: async () => {
      if (fileWorkIsElsewhere()) return void remoteWindow!.note({ t: 'disk-choice', choice: 'both' } satisfies SiblingNote);
      await saveActiveAsConflictedCopy();
      announceSavedToSiblingWindows();
    },
    overwrite: async () => {
      if (fileWorkIsElsewhere()) return void remoteWindow!.note({ t: 'disk-choice', choice: 'mine' } satisfies SiblingNote);
      await saveActiveForcingDisk();
      announceSavedToSiblingWindows();
    },
    openOriginal: (original) => openFileByPath(original, original.split(/[\\/]/u).pop() ?? original),
    getLiveDoc: () => getActiveView()?.state.doc ?? null,
    readFile: (path) => getElectronHost()?.readFileAtPath(path) ?? Promise.resolve(null),
  };
  // Headless: the deps serve Reload From Disk; what the window SHOWS is the
  // same footer badge a pane carries, in the status bar (no corner tray).
  installDiskBadge(deps, { headless: true });
  diskBadgeDeps = deps;
  setAutoApplyHandler(autoApplyForHandle);
  getElectronHost()?.onDiskChanged(({ path }) => noteDiskChanged(path));
  setDiskInfoListener(sendDiskInfoToSiblingWindows);
  subscribeTimer(() => singleFileBadge?.refresh());
}

async function runSaveFlowInner(): Promise<boolean> {
  const file = activeFile();
  // The doc this save is for (see `focusedDocUid`): `file.handle` is its
  // path, but the serialize reads the focused view, so both must still be
  // the same doc when the bytes are produced.
  const pinUid = focusedDocUid();
  if (!file.handle || !file.format || !getHost().supportsInPlaceSave) {
    return runSaveAsFlow();
  }
  // Request write access (browser: the readwrite permission prompt) NOW, while
  // this Save's user-activation is fresh and BEFORE the potentially slow
  // serialize — so the prompt only appears on real save intent, in context.
  // Denied → fall back to Save-As. No-op `true` on Electron.
  if (!(await getHost().ensureWritable(file.handle))) {
    return runSaveAsFlow();
  }
  // Recovered-draft guard: a doc opened from the recovery sidebar may be about
  // to overwrite a file that's NEWER than the journal it came from (a stale
  // journal from an older session). The changed-on-disk guard can't catch this
  // — the file was never read this session — so run the same stale-overwrite
  // confirmation as the sidebar's Save, on the first in-place save. Cleared
  // once the doc is written.
  const activeUid = pinUid;
  const recoveredSavedAt = recoveredDraftJournalSavedAt(activeUid);
  if (recoveredSavedAt) {
    const disk = await getHost().statFile(file.handle).catch(() => null);
    if (disk && journalPredatesFile(recoveredSavedAt, disk.mtimeMs)) {
      const choice = await promptStaleRecoveryOverwrite(
        file.filename ?? 'this file',
        recoveredSavedAt,
        disk.mtimeMs,
      );
      // Save-As keeps both versions; its success clears the mark via
      // commitSaveResult.
      if (choice === 'saveAs') return runSaveAsFlow();
      if (choice !== 'overwrite') return false;
    }
  }
  // Saving in place to a .docx flattens live views / linked copies — confirm
  // first. This also covers the close/quit save prompts, which route here.
  if (file.format === 'docx' && !(await confirmDocxDropsLiveLinks())) return false;
  // Everything above can await (a permission prompt, a confirm dialog).
  // If focus moved, the focused view is another doc and serializing it
  // into `file.handle` would overwrite this doc's file with its content.
  if (focusedDocUid() !== pinUid) return abortSaveForFocusChange();
  // The file work is the document's (DocumentHost.saveInPlace); what to
  // show and where to go next is decided here.
  const docHost = activeDocumentHost();
  if (!docHost) return false;
  // Ensure a stable docId (minting + rekeying pre-save annotations on
  // first save), keyed to the focused doc in either layout.
  const docId = ensureActiveDocId();
  const outcome = await docHost.saveInPlace({ docId });
  if (outcome.kind === 'wants-save-as') return runSaveAsFlow();
  // Changed on disk and the conflicted copy failed too — already announced.
  if (outcome.kind === 'copy-failed') return false;
  if (outcome.kind === 'saved') {
    if (docId) {
      // The active file may now be the conflicted copy — register that.
      const saved = fileForUid(pinUid) ?? file;
      learnStore.registerDoc({
        docId,
        path: typeof saved.handle === 'string' ? saved.handle : null,
        name: saved.filename ?? 'Untitled',
        format: saved.format ?? file.format,
      });
    }
    flashSaveSuccess();
    markNonPristineStarter();
    reportAutosaveSuccess();
    return true;
  }
  {
    const err = outcome.error;
    console.error('Save failed:', err);
    // The file's LOCATION refused the write (web host, after its own
    // refresh-and-retry): Chromium can deterministically reject swap-file
    // writes on cloud-backed ChromeOS mounts — Dropbox and Google Drive are
    // provider filesystems in the Files app, not local folders. A blind
    // retry cannot succeed there; Save-As to a local folder is the exit,
    // and this dialog's button click supplies the fresh user gesture the
    // Save-As picker needs.
    if (isWriteBlockedError(err)) {
      const choice = await promptForRouteChoice<'saveAs' | 'retry'>({
        message:
          `"${file.filename ?? 'This document'}" couldn't be saved in place — ` +
          `its folder refused the write. On Chromebooks this happens in ` +
          `cloud-synced folders (Google Drive, Dropbox): they can block ` +
          `direct saves from web apps. Your work is still open and safe.`,
        choices: [
          {
            value: 'saveAs',
            label: 'Save As\u2026',
            description:
              'Pick a new location \u2014 a local folder (My Files / Downloads) always works.',
          },
          {
            value: 'retry',
            label: 'Try Again',
            description: 'Retry writing to the same file.',
          },
        ],
      });
      if (choice === 'saveAs') return runSaveAsFlow();
      if (choice === 'retry') return runSaveFlowInner();
      return false;
    }
    // The file's folder was renamed/moved/deleted out from under us (field
    // bug 2026-07-11: a shared Dropbox folder rename left every open doc
    // with a stale path — saves ENOENT'd with no way forward, and the
    // close flow dead-ended). Offer Save As so the work has an exit.
    if (isFileGoneError(err)) {
      const rescue = await confirmDialog(
        `"${file.filename ?? 'This document'}" couldn't be saved because its ` +
          `file no longer exists at the saved location — the folder may have ` +
          `been renamed, moved, or deleted (for example by a cloud-sync ` +
          `change). Choose a new location to keep your work.`,
        { title: 'File location not found', okLabel: 'Save As…' },
      );
      return rescue ? runSaveAsFlow() : false;
    }
    const lockedMsg = fileLockedMessage(err);
    void alertDialog(`Save failed: ${lockedMsg ?? (err instanceof Error ? err.message : err)}`);
    return false;
  }
}

// Floppy = Save. Falls through to the Save-As dialog automatically
// when no handle exists or the host can't do silent in-place saves,
// so the first save of a new doc still prompts for a location and
// format.
exportBtn.addEventListener('click', () => {
  void runSaveFlow();
});

// ─── Save visual feedback ──────────────────────────────────────────
// On every successful save (manual or autosave) we briefly swap the
// save button's glyph for a check mark, and do the same for the
// autosave toggle when it's on. Subtle reassurance that the bytes
// actually hit disk; doesn't block anything.

const FLASH_DURATION_MS = 1400;
/** Per-element pending revert timers. Re-entrant — a save that
 *  fires while a previous flash is still on screen extends the
 *  flash rather than restoring the original glyph mid-animation. */
const flashTimers = new WeakMap<HTMLElement, number>();
/** Original inner markup of a flashing button, captured before the ✓
 *  overwrite and restored when the flash ends (preserves the icon
 *  `<span>`, not just text). */
const flashOrigHtml = new WeakMap<HTMLElement, string>();

export function flashSavedGlyph(el: HTMLElement): void {
  const existing = flashTimers.get(el);
  if (existing !== undefined) {
    window.clearTimeout(existing);
  } else {
    // Preserve the full inner markup, not just text — these buttons
    // hold an icon `<span>`, which a text-only restore would wipe out
    // (the glyph would never come back after the ✓ flash).
    flashOrigHtml.set(el, el.innerHTML);
  }
  el.textContent = '✓';
  // A success flash supersedes the in-flight amber immediately (the
  // depth-counted clear runs a beat later, in runSaveFlow's finally).
  el.classList.remove('pmd-save-saving');
  el.classList.add('pmd-save-flash');
  const id = window.setTimeout(() => {
    flashTimers.delete(el);
    el.innerHTML = flashOrigHtml.get(el) ?? '';
    flashOrigHtml.delete(el);
    el.classList.remove('pmd-save-flash');
  }, FLASH_DURATION_MS);
  flashTimers.set(el, id);
}

/** Flash the save button. Both manual saves and autosaves call this —
 *  the checkmark always lands on Save, never on the Autosave toggle
 *  (that button reflects an on/off setting, not a per-write event; a
 *  flash on it read as "autosave itself just changed" rather than
 *  "your doc was written"). In multi-pane mode the shared ribbon
 *  buttons are hidden, so this redirects to whichever pane is
 *  currently focused — every Save entry point in that mode focuses
 *  its target pane before getting here, so "focused" reliably means
 *  "the doc that was just saved." */
export function flashSaveSuccess(): void {
  if (quietSaveFlash) return;
  if (multiDocActive && multiDocFlashFocusedChip) {
    multiDocFlashFocusedChip();
    return;
  }
  flashSavedGlyph(exportBtn);
  if (docHeader) flashSavedGlyph(docHeader.saveButton);
}

// ─── Autosave + crash-recovery journal ────────────────────────────
// Autosave: debounced ~5s after the last doc-changing edit. Fires for
// `.cmir` and `.docx` files with an existing on-disk handle and a host
// that supports in-place saves. `.docx`'s zip step (`Docx.toBuffer`)
// runs off the main thread (see its doc comment) so per-edit autosaves
// no longer stutter typing on large debate files the way a synchronous
// zip rebuild would have. `.docx` autosave additionally only fires when
// the doc has zero live views / linked copies (`activeSaveDocLiveLinkCounts`)
// — Word can't represent those, and autosave can't pop the interactive
// "this will flatten them" confirmation the way manual Save does, so a
// doc that still has any just skips that tick rather than ever silently
// dropping content.
//
// Journaling: debounced ~3s after the last doc-changing edit.
// Always fires (regardless of autosave) when the host supports it.
// Writes a recoverable cmir snapshot under the doc's UID; cleared
// on successful save / explicit close. Drives the recovery modal
// on startup.

/** Called from every view's `dispatchTransaction` when `tx.docChanged`
 *  is true. Re-arms both the autosave debounce (when the setting is
 *  on) and the journal debounce (always, when supported). Cheap to
 *  fire unconditionally — each branch no-ops when its trigger
 *  condition isn't met. */
export function notifyEditForAutosave(): void {
  // Another window of this document does its file work.
  if (fileWorkIsElsewhere()) return;
  scheduleJournalWrite();
  if (!settings.get('autosaveEnabled')) return;
  singleDocHost.autosave.schedule();
}

/** Schedule a debounced journal write for the SINGLE-DOC session.
 *  Multi-doc records run their own per-pane journal scheduling
 *  through the shell, since each DocRecord has its own uid +
 *  filename + handle. */
function scheduleJournalWrite(): void {
  if (!getHost().journalsSupported) return;
  if (multiDocActive) return;
  singleDocHost.journal.schedule();
}

/** Returns false when the write FAILED (logged); true when it landed or
 *  there was nothing to do (see DocumentHost.writeJournalNow). */
function runJournalWrite(): Promise<boolean> {
  return singleDocHost.writeJournalNow();
}

/** Clear the journal for the current single-doc session — called
 *  after a successful save and on New / Open (which replace the
 *  doc). Best-effort; logs failures silently. */
function clearCurrentJournal(): Promise<void> {
  return singleDocHost.clearJournal();
}

// ─── Autosave button wiring ────────────────────────────────────────

/** Whether the most recent autosave attempt (either layout) failed.
 *  Gates the one-per-streak toast and drives the button's error
 *  styling + tooltip suffix. Cleared by any successful save. */
let autosaveFailureActive = false;

/** Surface an autosave failure. Autosave used to fail silently
 *  (console.warn only) — with a stale file path that meant the user
 *  believed their doc was saved while every write was bouncing (field
 *  bug 2026-07-11, folder renamed under a shared Dropbox). One toast
 *  per failure streak (not per retry), plus a persistent error state
 *  on the autosave button until a save lands. */
export function reportAutosaveFailure(
  filename: string,
  err: unknown,
  opts?: {
    /** Provided by call sites whose manual-save flow targets THIS doc
     *  (single-doc; multi-pane records may not be focused, so they
     *  stay pause+notice). A changed-on-disk conflict prompts the
     *  shared disk-conflict decision immediately — the divergence
     *  only widens while it waits (audit §3C). */
    promptConflict?: () => void;
    /** Runs Save As targeting the SPECIFIC doc that failed (not
     *  necessarily whatever's currently focused — a multi-pane caller's
     *  version brings its own record's pane into focus first). Attached
     *  to the notice's "Save As…" button on the two failure kinds whose
     *  message already tells the user to do exactly that, so they don't
     *  have to go find the right doc and the Save As command by hand. */
    saveAs?: () => void;
  },
): void {
  console.warn('Autosave failed:', err);
  autosaveBtn?.setAttribute('data-autosave-error', 'true');
  if (autosaveFailureActive) return;
  autosaveFailureActive = true;
  refreshAutosaveBtn();
  if (isFileChangedOnDiskError(err) && opts?.promptConflict) {
    // The save flow re-serializes and shows promptDiskConflict; a
    // cancel leaves autosave paused with the notice below standing.
    opts.promptConflict();
  }
  // Save As is only offered where the message already tells the user to
  // use it: file-gone and write-blocked. "Changed on disk" already pops
  // promptConflict above; the generic fallback's cause is unclear enough
  // that Save As isn't necessarily the right fix.
  const offerSaveAs = isFileGoneError(err) || isWriteBlockedError(err);
  postAutosaveNotice(
    isFileGoneError(err)
      ? `Autosave failed — "${filename}" no longer exists at its saved location. Use Save As to pick a new one.`
      : isFileChangedOnDiskError(err)
        ? `Autosave paused — "${filename}" changed on disk (edited by another program or device?). Use Save to review before overwriting.`
        : isWriteBlockedError(err)
          ? `Autosave failed — "${filename}"'s folder refused the write (cloud-synced folder?). Use Save As to move it to a local folder like My Files/Downloads.`
          : `Autosave failed for "${filename}" — your latest changes are not saved.`,
    offerSaveAs && opts?.saveAs ? { label: 'Save As…', onClick: opts.saveAs } : undefined,
  );
}

/** Autosave failures are data-loss-adjacent: toast for immediacy plus
 *  a durable chip entry (coalesced per file) the user can re-read. */
function postAutosaveNotice(body: string, action?: NoticeAction): void {
  postNotice({ severity: 'error', title: 'Autosave problem', body, key: 'autosave', action });
}

/** Any successful save (manual, Save As, or autosave, either layout)
 *  ends the failure streak and clears the button's error state. */
export function reportAutosaveSuccess(): void {
  if (!autosaveFailureActive && !autosaveBtn?.hasAttribute('data-autosave-error')) return;
  autosaveFailureActive = false;
  autosaveBtn?.removeAttribute('data-autosave-error');
  refreshAutosaveBtn();
}

/** Update the autosave button's pressed state + tooltip based on
 *  the current setting and the active file's format. The button
 *  stays pressed regardless of whether autosave is actually firing
 *  (the user's preference is sovereign), but `data-autosave-effective`
 *  and the tooltip both distinguish "on and effective" from "on but
 *  currently inert" — a brand-new never-saved doc, OR a `.docx` with a
 *  live view / linked copy present right now (Word can't hold those,
 *  so `runAutosaveAttempt` / `runAutosaveForRecord` skip that tick —
 *  this reports it as inert too, rather than falsely showing
 *  "effective" while ticks are silently being skipped). The two inert
 *  cases share the CSS state (both mean "not currently writing to
 *  disk") but get distinct tooltip text so the reason is clear. */
export function refreshAutosaveBtn(): void {
  if (!autosaveBtn) return;
  const on = autosaveStateForActive();
  autosaveBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
  let label: string;
  if (!on) {
    label = 'Autosave is off — click to turn on';
    autosaveBtn.dataset['autosaveEffective'] = 'false';
  } else {
    const file = activeFile();
    const liveLinks = file.format === 'docx' ? activeLiveLinkCounts() : { views: 0, copies: 0 };
    const liveLinkTotal = liveLinks.views + liveLinks.copies;
    const effective =
      (file.format === 'cmir' && !!file.handle) ||
      (file.format === 'docx' && !!file.handle && liveLinkTotal === 0);
    autosaveBtn.dataset['autosaveEffective'] = effective ? 'true' : 'false';
    if (file.format === 'cmir' && effective) {
      label = 'Autosave is on — saves to .cmir every few seconds after edits';
    } else if (file.format === 'docx' && effective) {
      label = 'Autosave is on — saves to .docx every few seconds after edits.';
    } else if (file.format === 'docx' && !!file.handle && liveLinkTotal > 0) {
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
  if (autosaveFailureActive) {
    label += ' LAST AUTOSAVE FAILED — the latest changes are not on disk.';
  }
  // Route through the tooltip controller so the current
  // ribbonTooltipMode (none / tooltip / shortcut / both) governs
  // whether this state-aware text actually appears.
  registerRibbonTooltip({ el: autosaveBtn, label });
  // The window's blue title bar carries the same toggle (single-document layout).
  docHeader?.setAutosave({
    pressed: on,
    effective: autosaveBtn.dataset['autosaveEffective'] === 'true',
    error: autosaveBtn.hasAttribute('data-autosave-error'),
    label,
  });
}

/** Flip autosave for the active document (the ribbon button and the title
 *  bar's). Three-pane mode flips the focused pane's; one document per window
 *  flips the window's. */
function toggleAutosaveCommand(): void {
  if (multiDocActive && multiDocToggleAutosave) {
    multiDocToggleAutosave();
    return;
  }
  settings.set('autosaveEnabled', !settings.get('autosaveEnabled'));
}

/** Flip autosave for the active document — the ribbon button and the
 *  Toggle Autosave command both land here. */
function toggleAutosaveForActive(): void {
  if (multiDocActive && multiDocToggleAutosave) {
    multiDocToggleAutosave();
    return;
  }
  const next = !settings.get('autosaveEnabled');
  settings.set('autosaveEnabled', next);
  // Remember the choice per-file so it survives close + reopen.
  setAutosaveForPath(activeFile().handle, next);
  // Turning autosave ON: secure write permission now, while this click's
  // activation is fresh — autosave fires on a timer with no gesture to prompt
  // from, so it relies on the grant being in place already.
  if (next) void getHost().ensureWritable(activeFile().handle);
}

if (autosaveBtn) {
  autosaveBtn.addEventListener('mousedown', (e) => e.preventDefault());
  autosaveBtn.addEventListener('click', () => {
    // Same path as the Toggle Autosave command. The button used to flip
    // the setting on its own, without recording the per-file choice, so
    // autosave turned on here was forgotten on reopen and layout switch.
    toggleAutosaveForActive();
  });
  // Initial state + live updates as the setting / focused doc changes.
  refreshAutosaveBtn();
  settings.subscribe(() => refreshAutosaveBtn());
}

// ─── Native menu wiring (Electron only) ────────────────────────────
// When running inside the Electron shell, the menu bar's File items
// fire IPC messages that we route through the same ribbon-command
// handlers as keyboard shortcuts and ribbon buttons. Single point of
// truth: ribbonContext.

/** Type-narrow a string to RibbonCommandId. Used by the menu-
 *  command IPC handler so the fallback `runRibbon(...)` branch is
 *  type-safe. */
const RIBBON_COMMAND_ID_SET = new Set<string>(RIBBON_COMMAND_IDS);
function isRibbonCommandId(s: string): s is RibbonCommandId {
  return RIBBON_COMMAND_ID_SET.has(s);
}

/** Menu-bound ribbon commands whose current keybinding the native
 *  menu shows as an accelerator hint. Keep in sync with the menu
 *  template in `apps/desktop/src/main.ts`. */
const NATIVE_MENU_COMMANDS: RibbonCommandId[] = [
  // File
  'openFile',
  'newDocument',
  'save',
  'saveAs',
  'printDocument',
  'toggleAutosave',
  'newWindow',
  'closeDocOrWindow',
  // Speech
  'newSpeechDocument',
  'markActiveAsSpeech',
  'sendToSpeechAtCursor',
  'sendToSpeechAtEnd',
  'selectSpeechDoc',
  // View
  'chromeScaleReset',
  'chromeScaleUp',
  'chromeScaleDown',
  // Window
  'minimizeWindow',
  // Help
  'openSettings',
  'openShortcutsReference',
];

/** Snapshot the current keybinding for each menu-bound command
 *  and ship it to main so the native menu's accelerator labels
 *  stay in sync with user rebinds. No-op outside Electron. */
function pushNativeMenuBindings(): void {
  const electronHost = getElectronHost();
  if (!electronHost) return;
  const overrides = settings.get('ribbonKeyOverrides');
  const bindings: Record<string, string | null> = {};
  for (const id of NATIVE_MENU_COMMANDS) {
    const key = primaryKeyFor(id, overrides);
    bindings[id] = key || null;
  }
  void electronHost.setMenuBindings(bindings);
}
{
  const electronHost = getElectronHost();
  if (electronHost) {
    // File → Open Recent / Rejoin Recent Session mirror the home screen's
    // Recent and Sessions lists: push a compact payload now and on every
    // change of either store; main rebuilds the two submenus from it.
    const pushNativeMenuRecents = (): void => {
      void (async () => {
        const records = collabEnabled() ? await listSessionRecords().catch(() => []) : null;
        await electronHost.setMenuRecents(buildMenuRecents(listRecents(), records));
      })().catch(() => {});
    };
    pushNativeMenuRecents();
    subscribeRecents(pushNativeMenuRecents);
    subscribeSessionRecords(pushNativeMenuRecents);
    electronHost.onMenuOpenRecent((pick) => {
      if (pick.kind === 'file') {
        // Same path as a home-screen Recent click: in-place on a pristine
        // starter, a new window over a real doc, the slot picker in
        // three-pane; a vanished file is pruned with a toast.
        const recent = listRecents().find((r) => r.handle === pick.id);
        if (recent) void openRecentInPlace(recent);
        else showToast('That file is no longer in the recent list');
        return;
      }
      void resumeSessionFromHome(pick.id);
    });
    electronHost.onMenuCommand((command) => {
      switch (command) {
        case 'newDocument':
          ribbonContext.newDocument();
          break;
        case 'openFile':
          ribbonContext.openFile();
          break;
        case 'save':
          ribbonContext.save();
          break;
        case 'saveAs':
          ribbonContext.saveAs();
          break;
        case 'closeDocOrWindow':
          // Multi-pane: close the focused slot's visible doc. In
          // single-doc, "close the doc" returns to the home screen
          // (the window stays open); the OS close button / quit
          // path is what actually closes the window. When already
          // on home, handleCloseDocToHome is a no-op — fall through
          // to the real window close so Ctrl+W from home still
          // quits.
          void (async () => {
            const { tryCloseVisibleInFocusedSlot } = await import(
              './multi-pane-shell.js'
            );
            const consumed = await tryCloseVisibleInFocusedSlot();
            if (consumed) return;
            if (!multiDocActive && !homeScreen.isVisible()) {
              await handleCloseDocToHome();
            } else {
              await handleUserCloseRequest();
            }
          })();
          break;
        case 'clearRecents':
          // File → Open Recent → Clear Menu (the home screen's list too —
          // they are one store).
          clearRecents();
          break;
        default:
          // Fallback for the Speech / View / Help / Toggle Autosave
          // entries. All of them are valid ribbon command ids; route
          // each through runRibbon so menu and keyboard paths use a
          // single implementation. Unknown commands are silently
          // ignored (no menu item should send something we don't
          // recognize).
          if (isRibbonCommandId(command)) {
            runRibbon(command);
          }
      }
    });
    // User clicked the OS close button. If the doc is clean,
    // close immediately. If dirty, prompt for save / save-as /
    // cancel / discard.
    electronHost.onCloseRequest(() => {
      void handleUserCloseRequest();
    });
  }
}

/** Renderer-side handler for `host:close-request` (the user
 *  clicked the window's close button). Clean docs close
 *  immediately; dirty docs surface a 4-option prompt and act on
 *  the user's choice. Cancel leaves the window open. */
async function handleUserCloseRequest(): Promise<void> {
  const electronHost = getElectronHost();
  if (!electronHost) return;
  try {
    await handleUserCloseRequestInner(electronHost);
  } catch (err) {
    // Fail SAFE. Every path through the close flow must end in closeSelf()
    // or cancelClose(); an escaped throw ran NEITHER — a pending macOS quit
    // would wait forever on this window's verdict. Cancel the close: the
    // window stays open, nothing is lost, and the user sees why.
    console.error('Close-request handling crashed:', err);
    void alertDialog(
      `Couldn't close this window cleanly: ${err instanceof Error ? err.message : err}\n\n` +
        'The window stays open and your document is untouched. Save manually, then try again.',
    );
    try {
      await electronHost.cancelClose?.();
    } catch {
      /* best-effort — cancelClose is itself a bridge call */
    }
  }
}

async function handleUserCloseRequestInner(
  electronHost: NonNullable<ReturnType<typeof getElectronHost>>,
): Promise<void> {
  // Multi-pane: `singleDocHost.dirty` only tracks the single-doc view, so the quit
  // must ask the SHELL to prompt for every unsaved pane before closing —
  // otherwise closing the window silently discards their work. (Sessions persist
  // automatically on quit, so no per-doc session dialog.) A cancel / failed save
  // aborts the quit via `cancelClose` so a later ordinary close still leaves the
  // app in the dock on macOS.
  if (multiDocActive) {
    const ok = multiDocPromptSaveAllForQuit ? await multiDocPromptSaveAllForQuit() : true;
    if (ok) {
      // Remember this window's open docs as a "recent workspace" for the
      // home screen's reopen-together suggestion, before anything closes.
      // Snapshot only includes docs with a real on-disk path (Electron),
      // and recordRecentWorkspace itself no-ops below 2 docs.
      if (multiDocGetWorkspaceSnapshot) {
        try {
          const closing = multiDocGetWorkspaceSnapshot();
          // Every doc goes to the top of Recent, so a window holding a
          // single doc (which makes no workspace entry) is still listed.
          recordClosedDocs(closing);
          recordRecentWorkspace(closing);
        } catch (err) {
          console.warn('Recording recent workspace failed:', err);
        }
      }
      // Explicitly flush every live session's record before the window dies —
      // "sessions persist on quit" otherwise rides only the fire-and-forget
      // pagehide write, which a fast teardown can cut off mid-write (audit
      // find, 2026-07-10). Best-effort: a flush failure must not block the
      // quit the user just confirmed.
      try {
        await collabCaptureSessionHandoff();
      } catch (err) {
        console.warn('Session flush on quit failed:', err);
      }
      await electronHost.closeSelf();
    } else await electronHost.cancelClose?.();
    return;
  }
  // Single-doc: a co-edited doc gets the session-aware close (keep resumable vs
  // end/leave), naming the doc.
  {
    const co = await resolveCoEditedClose(singleDocHost.uid, singleDocHost.filename ?? '');
    if (co === 'cancel') {
      // Backed out of the session-aware close — clear any pending app-quit
      // intent so a later ordinary window close doesn't terminate the app on
      // macOS (matches the Cancel path in the dirty-save switch below).
      await electronHost.cancelClose?.();
      return;
    }
    if (co === 'keep') {
      // Closing the doc (session kept resumable) completes a pending quit.
      rememberClosingDoc();
      await electronHost.closeSelf();
      return;
    }
    // 'run-normal' → fall through to the dirty/save flow below.
  }
  // Not the document's last window: closing it closes a VIEW. Nothing
  // is lost, so nothing is asked.
  if (await hasSiblingWindowsNow()) {
    await leaveSiblingWindows();
    await electronHost.closeSelf();
    return;
  }
  if (!singleDocHost.dirty) {
    rememberClosingDoc();
    await electronHost.closeSelf();
    return;
  }
  const choice = await confirmCloseUnsaved(singleDocHost.filename ?? undefined, {
    pathMissing: await isHandlePathMissing(singleDocHost.handle),
  });
  switch (choice) {
    case 'save': {
      const ok = await runSaveFlow();
      if (ok) {
        rememberClosingDoc();
        await electronHost.closeSelf();
      }
      // Save failed — the window stays open, so a quit that was
      // waiting on this confirmation is off. Let main know.
      else await electronHost.cancelClose?.();
      return;
    }
    case 'saveAs': {
      const ok = await runSaveAsFlow();
      if (ok) {
        rememberClosingDoc();
        await electronHost.closeSelf();
      }
      else await electronHost.cancelClose?.();
      return;
    }
    case 'discard': {
      // User wants the work gone. Drop the journal so it doesn't
      // surface as a recovery option on the next launch, then
      // close.
      await clearCurrentJournal().catch(() => {
        /* best-effort */
      });
      await electronHost.closeSelf();
      return;
    }
    case 'cancel':
      // Window stays open — cancel any pending app quit so a later
      // ordinary close doesn't terminate the app on macOS.
      await electronHost.cancelClose?.();
      return;
  }
}

/** A single-doc window is closing with a saved file: list it first in
 *  Recent, so closing the window never loses it from the home screen. */
function rememberClosingDoc(): void {
  recordClosedDocs([
    { handle: singleDocHost.handle, filename: singleDocHost.filename, format: singleDocHost.format },
  ]);
}

/** Stats `handle` (an Electron absolute-path string; anything else — a web
 *  `FileSystemFileHandle`, or a never-saved doc's null — resolves to "not
 *  missing," since there's no saved location to have gone stale) and
 *  reports whether it's gone. Shared by the single-doc and multi-pane
 *  close/quit prompts so both can proactively point at Save As instead of
 *  letting the user discover a moved/deleted file only after Save fails. */
export async function isHandlePathMissing(handle: unknown): Promise<boolean> {
  if (typeof handle !== 'string' || !handle) return false;
  return (await getHost().statFile(handle)) === null;
}

/** Extra context for `confirmCloseUnsaved`/`confirmCloseUnsavedBatch` when
 *  the doc's saved location no longer resolves (moved/renamed/deleted since
 *  it was opened) — detected up front via a stat check so the dialog can
 *  say so and point straight at Save As, instead of the user picking plain
 *  Save and discovering the failure only after a round trip. */
export interface CloseUnsavedOpts {
  pathMissing?: boolean;
}

/** Four-button overlay for "user wants to close a dirty doc."
 *  Same DOM shape as `confirmNewDocOverwrite` but with separate
 *  Save and Save-As actions (in-place save vs pick-location) plus
 *  an explicit Discard. Esc / overlay-click cancel. Exported for
 *  multi-pane's per-pane close handler.
 *
 *  `docName`, when given, is named in the header — removes ambiguity
 *  about which document a save prompt refers to (multi-pane close). */
export function confirmCloseUnsaved(
  docName?: string,
  opts?: CloseUnsavedOpts,
): Promise<'save' | 'saveAs' | 'discard' | 'cancel'> {
  return new Promise((resolve) => {
    const overlayToken = pushOverlay();
    const overlay = document.createElement('div');
    overlay.className = 'pmd-route-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'pmd-route-dialog';

    const headerText = docName
      ? `"${docName}" has unsaved changes. Save before closing?`
      : 'You have unsaved changes. Save before closing?';
    const header = document.createElement('div');
    header.className = 'pmd-route-header';
    header.textContent = headerText;
    dialog.appendChild(header);

    if (opts?.pathMissing) {
      const warn = document.createElement('div');
      warn.className = 'pmd-route-warning';
      warn.textContent =
        "Its saved location can't be found — it may have been moved, renamed, or deleted. " +
        'Bind it to a new file to save your changes.';
      dialog.appendChild(warn);
    }

    const buttons = document.createElement('div');
    buttons.className = 'pmd-route-buttons';

    let removeKeys = (): void => {};
    const cleanup = (): void => {
      popOverlay(overlayToken);
      overlay.remove();
      removeKeys();
    };

    if (!opts?.pathMissing) {
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'pmd-route-btn';
      saveBtn.innerHTML =
        '<strong>Save</strong><br><span>Write to the existing file, then close.</span>';
      saveBtn.addEventListener('click', () => {
        cleanup();
        resolve('save');
      });
      addRouteKeyHint(saveBtn, '1');
      buttons.appendChild(saveBtn);
    }

    const saveAsBtn = document.createElement('button');
    saveAsBtn.type = 'button';
    saveAsBtn.className = 'pmd-route-btn';
    saveAsBtn.innerHTML = opts?.pathMissing
      ? '<strong>Bind new filepath…</strong><br><span>Pick where this file lives now, then save and close.</span>'
      : '<strong>Save As…</strong><br><span>Pick a location, then close.</span>';
    saveAsBtn.addEventListener('click', () => {
      cleanup();
      resolve('saveAs');
    });
    addRouteKeyHint(saveAsBtn, opts?.pathMissing ? '1' : '2');
    buttons.appendChild(saveAsBtn);

    const discardBtn = document.createElement('button');
    discardBtn.type = 'button';
    discardBtn.className = 'pmd-route-btn';
    discardBtn.innerHTML =
      "<strong>Don't save</strong><br><span>Discard changes and close. Recovery journal is dropped.</span>";
    discardBtn.addEventListener('click', () => {
      cleanup();
      resolve('discard');
    });
    addRouteKeyHint(discardBtn, opts?.pathMissing ? '2' : '3');
    buttons.appendChild(discardBtn);

    dialog.appendChild(buttons);

    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'pmd-route-cancel';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => {
      cleanup();
      resolve('cancel');
    });
    dialog.appendChild(cancel);

    overlay.appendChild(dialog);
    overlay.addEventListener('click', (e) => {
      if (isBackdropClick(e, overlay)) {
        cleanup();
        resolve('cancel');
      }
    });
    // Capture-phase + swallow (see installModalKeys). This is the
    // Mod-W dialog — it opens over a focused editor on essentially
    // every close, and with a bubble-phase listener Enter reached
    // ProseMirror first and silently inserted a newline into the very
    // doc the user was about to Save or Discard.
    removeKeys = installModalKeys(dialog, overlayToken, (e) => {
      if (e.key === 'Escape') {
        cleanup();
        resolve('cancel');
        return true;
      }
      // Number keys mirror button order so the dialog is fully
      // keyboard-navigable: 1=Save, 2=Save As, 3=Don't save — except
      // when the Save button is omitted (pathMissing), where the
      // remaining two buttons shift up to 1=Save As, 2=Don't save.
      // Esc still cancels. Skips when a modifier is held so we
      // don't intercept chords (e.g., Ctrl+1 stays available for
      // its slot-focus meaning, even if a save prompt is open).
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
      if (!opts?.pathMissing && e.key === '1') {
        cleanup();
        resolve('save');
        return true;
      }
      if (e.key === (opts?.pathMissing ? '1' : '2')) {
        cleanup();
        resolve('saveAs');
        return true;
      }
      if (e.key === (opts?.pathMissing ? '2' : '3')) {
        cleanup();
        resolve('discard');
        return true;
      }
      return false;
    });
    document.body.appendChild(overlay);
    armDialogFocus(dialog, 'alertdialog', headerText);
  });
}

/** One entry in `confirmCloseUnsavedBatch`'s doc list. */
export interface PendingCloseDoc {
  uid: string;
  name: string;
  pathMissing: boolean;
}

export type CloseDialogChoice = 'save' | 'saveAs' | 'discard';

/** Multi-doc version of `confirmCloseUnsaved` for the app-quit path: one
 *  card per dirty doc, all visible AT ONCE (stacked vertically in a single
 *  overlay) instead of one blocking dialog after another. The old
 *  sequential prompts gave no clue which of several dirty docs a lone
 *  "You have unsaved changes" dialog was even about, since only one was
 *  ever on screen; naming each card fixes that, and showing them together
 *  means the user isn't stuck deciding on doc 1 before even seeing that
 *  docs 2 and 3 also need an answer.
 *
 *  Resolves once EVERY card has been answered, with a Map from uid to that
 *  doc's choice — or null if the user cancels the whole batch (a single
 *  "Cancel" for the group, not per-card: this mirrors the old sequential
 *  prompts' all-or-nothing abort, since a partial save-some/quit-anyway
 *  isn't a choice the user asked for). */
export function confirmCloseUnsavedBatch(
  docs: PendingCloseDoc[],
): Promise<Map<string, CloseDialogChoice> | null> {
  return new Promise((resolve) => {
    const overlayToken = pushOverlay();
    const overlay = document.createElement('div');
    overlay.className = 'pmd-route-overlay';
    const wrap = document.createElement('div');
    wrap.className = 'pmd-multi-close-stack';

    const results = new Map<string, CloseDialogChoice>();
    let settled = false;
    let removeKeys = (): void => {};
    const cleanup = (): void => {
      if (settled) return;
      settled = true;
      popOverlay(overlayToken);
      overlay.remove();
      removeKeys();
    };
    const cancelAll = (): void => {
      cleanup();
      resolve(null);
    };

    for (const doc of docs) {
      const card = document.createElement('div');
      card.className = 'pmd-route-dialog pmd-multi-close-card';

      const header = document.createElement('div');
      header.className = 'pmd-route-header';
      header.textContent = `"${doc.name}" has unsaved changes. Save before closing?`;
      card.appendChild(header);

      if (doc.pathMissing) {
        const warn = document.createElement('div');
        warn.className = 'pmd-route-warning';
        warn.textContent =
          "Its saved location can't be found — it may have been moved, renamed, or deleted. " +
          'Bind it to a new file to save your changes.';
        card.appendChild(warn);
      }

      const buttons = document.createElement('div');
      buttons.className = 'pmd-route-buttons';

      const settle = (choice: CloseDialogChoice): void => {
        results.set(doc.uid, choice);
        card.remove();
        // Count against the doc list, not `wrap.children.length` — the
        // cancel bar lives in `wrap` too, so the child count never
        // reaches 0 even once every card is gone.
        if (results.size === docs.length) {
          settled = true;
          popOverlay(overlayToken);
          overlay.remove();
          removeKeys();
          resolve(results);
        }
      };

      if (!doc.pathMissing) {
        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'pmd-route-btn';
        saveBtn.innerHTML = '<strong>Save</strong><br><span>Write to the existing file.</span>';
        saveBtn.addEventListener('click', () => settle('save'));
        buttons.appendChild(saveBtn);
      }

      const saveAsBtn = document.createElement('button');
      saveAsBtn.type = 'button';
      saveAsBtn.className = 'pmd-route-btn';
      saveAsBtn.innerHTML = doc.pathMissing
        ? '<strong>Bind new filepath…</strong><br><span>Pick where this file lives now, then save.</span>'
        : '<strong>Save As…</strong><br><span>Pick a location, then save.</span>';
      saveAsBtn.addEventListener('click', () => settle('saveAs'));
      buttons.appendChild(saveAsBtn);

      const discardBtn = document.createElement('button');
      discardBtn.type = 'button';
      discardBtn.className = 'pmd-route-btn';
      discardBtn.innerHTML = "<strong>Don't save</strong><br><span>Discard its changes.</span>";
      discardBtn.addEventListener('click', () => settle('discard'));
      buttons.appendChild(discardBtn);

      card.appendChild(buttons);
      wrap.appendChild(card);
    }

    overlay.appendChild(wrap);

    const cancelBar = document.createElement('div');
    cancelBar.className = 'pmd-multi-close-cancel-bar';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'pmd-route-cancel';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', cancelAll);
    cancelBar.appendChild(cancel);
    wrap.appendChild(cancelBar);

    removeKeys = installModalKeys(overlay, overlayToken, (e) => {
      if (e.key === 'Escape') {
        cancelAll();
        return true;
      }
      return false;
    });

    document.body.appendChild(overlay);
    armDialogFocus(overlay, 'alertdialog', `You have unsaved changes in ${docs.length} documents`);
  });
}

/** Session-aware close confirm for a co-edited doc. "Close" keeps the session
 *  resumable — the record stays and unsynced edits sync when the user rejoins
 *  from the home-screen Sessions list; "End/Leave" clears it. Naming the doc
 *  removes ambiguity about which one is closing (multi-pane). */
function confirmCloseCoEditedDoc(
  docName: string,
  info: { role: 'host' | 'participant' | 'spectator'; unsynced: number },
): Promise<'keep' | 'end' | 'cancel'> {
  const name = docName ? `"${docName}"` : 'this document';
  const leaveLabel =
    info.role === 'host' ? 'End session' : info.role === 'spectator' ? 'Stop watching' : 'Leave session';
  const syncing =
    info.unsynced > 0
      ? ` ${info.unsynced} change${info.unsynced === 1 ? '' : 's'} still syncing will sync when you rejoin.`
      : '';
  return promptForRouteChoice<'keep' | 'end'>({
    message: `Close ${name}?`,
    choices: [
      {
        value: 'keep',
        label: 'Close',
        description:
          info.role === 'spectator'
            ? 'Keep watching later — rejoin from the Sessions list.'
            : `Keep the session — rejoin from the Sessions list to keep editing.${syncing}`,
      },
      {
        value: 'end',
        label: leaveLabel,
        description:
          info.role === 'host'
            ? 'End the session for everyone.'
            : info.role === 'spectator'
              ? 'Stop watching; this copy stays as it is and becomes editable.'
              : 'Leave the session; your copy stays as it is.',
      },
    ],
  }).then((c) => c ?? 'cancel');
}

/** For a doc that MAY be co-edited, run the session-aware close confirm and the
 *  chosen collab action. Returns:
 *   - `'cancel'`     → abort the close (leave the doc open)
 *   - `'keep'`       → session kept resumable; the caller should close WITHOUT
 *                      a file save prompt (the session record holds the content)
 *   - `'run-normal'` → not co-edited, OR the session was ended/left; the caller
 *                      runs its usual dirty → save/discard close flow
 *  Exported for the multi-pane shell's per-pane close handler. */
export async function resolveCoEditedClose(
  uid: string,
  docName: string,
): Promise<'cancel' | 'keep' | 'run-normal'> {
  const cp = collabCopresenceFor(uid);
  if (!cp) return 'run-normal';
  const choice = await confirmCloseCoEditedDoc(docName, { role: cp.role, unsynced: cp.queued });
  if (choice === 'cancel') return 'cancel';
  if (choice === 'keep') {
    // False = the resumable record couldn't be verified on disk — it would
    // have been the doc's only copy (the close path drops the journal), so
    // the close must abort. The session was left live.
    if (!(await collabCloseKeepResumable(uid))) {
      showToast(
        "Couldn't save the session for resuming — the document stays open. " +
          'Check disk space and try again.',
      );
      return 'cancel';
    }
    return 'keep';
  }
  // False = a host End couldn't tombstone the room (relay unreachable); it
  // already toasted, and the session stays live — abort the close so the
  // user isn't left thinking the session ended.
  if (!(await collabEndOrLeaveSession(uid))) return 'cancel';
  // The session is gone — rebuild the doc's plugin stack NOW. The caller
  // continues into the dirty-save prompt, and a Cancel there keeps the doc
  // open; without this it kept dead session plugins (audit find, 2026-07-10).
  {
    const v = getSpeechDocResolver().viewForUid(uid);
    if (v) v.updateState(v.state.reconfigure({ plugins: buildEditorPlugins(uid) }));
  }
  return 'run-normal';
}

function countSummary(doc: PMNode): string {
  const counts: Record<string, number> = {};
  doc.descendants((node) => {
    counts[node.type.name] = (counts[node.type.name] ?? 0) + 1;
  });
  return Object.entries(counts)
    .filter(([, v]) => v > 0)
    .sort(([, a], [, b]) => b - a)
    .map(([k, v]) => `${k}=${v}`)
    .join(' ');
}

// Boot: if multi-doc workspace is enabled, hand off to the multi-pane
// shell. Otherwise mount the starter doc in the single-doc shell.
// Crash recovery runs after the editor is up (so the recovery modal
// has somewhere to mount over).
//
// Mobile shell (web edition, small touch screens — SPEC-mobile-view.md):
// resolved FIRST and once per load. It rides the single-doc machinery
// (same mountView, open/save flows, recovery), so it forces the
// multi-pane branch off for this session WITHOUT writing the synced
// `multiDocWorkspace` setting — toggling back to desktop restores the
// workspace untouched.
const BOOT_MOBILE_ENV = {
  hostKind: getHost().kind,
  coarsePointer:
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches,
  viewportWidth: window.innerWidth,
};
const BOOT_MOBILE = resolveMobileLayout(settings.get('mobileLayout'), BOOT_MOBILE_ENV);
if (BOOT_MOBILE_ENV.hostKind === 'browser') {
  console.log(
    `[cardmirror] mobile: setting=${settings.get('mobileLayout')} width=${BOOT_MOBILE_ENV.viewportWidth} coarse=${BOOT_MOBILE_ENV.coarsePointer} → ${BOOT_MOBILE ? 'mobile' : 'desktop'} layout`,
  );
}
if (BOOT_MOBILE) setMobileShellActive(true);
const BOOT_MULTI_DOC_WORKSPACE = !BOOT_MOBILE && settings.get('multiDocWorkspace');
// Multi-window mode shows the speech-stack ribbon cluster (mark-as-speech + the
// two send buttons). On desktop that's single-doc + a host that can spawn
// windows (Electron). On the web a single-doc tab can send to the speech doc in
// ANOTHER same-origin tab (cross-tab transport, see speech-doc-send.ts), so
// surface it there too — but not on the mobile shell, which has no such flow.
if (
  !BOOT_MULTI_DOC_WORKSPACE &&
  (getHost().canSpawnWindow || (getHost().kind === 'browser' && !BOOT_MOBILE))
) {
  document.body.classList.add('pmd-multi-window');
}
// Install the cross-window send-to-speech receiver. No-op when not
// on Electron; safe to install in both single-doc and (will-be)
// multi-pane paths since the resolver filters by uid.
installIncomingSpeechSliceHandler();
// Persistent web cross-window coordination: tracks live peer windows and
// answers same-file queries (is this file already open here?). No-op on
// Electron (coordinates through main) and where BroadcastChannel is
// unavailable.
installWindowCoordination({
  getOpenHandles: getThisWindowOpenHandles,
});
// Load the persistent, cross-window Quick Cards library + subscribe to
// changes. Done at boot (not on first UI mount) so the add command and
// search palette work the instant they're invoked, in either layout.
void quickCardsStore.init();
// Pre-warm the search palette's file cache during idle, before it's ever
// opened, so the first search's `.docx` parse is already cached and never
// janks a keystroke. No-op off Electron / without a file-search root.
prewarmQuickCardFiles();

// Single cross-window dropzone pill, anchored to the editor's
// bottom-left corner (NOT the nav pane — dragging onto a nav-bottom
// pill scrolled the outline). `positionDropzone` tracks the editor
// element's rect, so it follows nav-width changes, the status bar, and
// (multi-pane) the leftmost pane.
const dropzoneController = new DropzoneController();
// No dropzone on mobile: there is no grab-and-drag from the editor
// surface there at all (a drag is indistinguishable from a scroll on
// touch) — structural moves are Move-mode buttons + nav-pane drags.
if (!BOOT_MOBILE) {
  // All three bottom-left pills share one fixed tray (a flex row) so the
  // send / receive pills sit to the RIGHT of the dropzone; each pill's
  // popup rises from the tray's left edge above the whole row (see "Pill
  // popups" in style.css). The tray is the element `positionDropzone`
  // anchors.
  const pillTray = document.createElement('div');
  pillTray.className = 'pmd-pill-tray';
  document.body.appendChild(pillTray);
  dropzoneController.mount({
    parent: pillTray,
    getFocusedView: () => getActiveView(),
  });
  // Cross-machine card sharing: Send + Receive pills + config wiring.
  // No-ops gracefully off Electron (web edition). The view resolver
  // reports NO view while the home screen is up: card INSERTS target
  // the focused doc, which home is covering — the pill toasts instead
  // of writing into a document the user can't see.
  const { receivePillEl } = mountPairingPills(
    pillTray,
    () => (homeScreen.isVisible() ? null : getActiveView()),
  );
  initPairingWiring();
  // The receive pill lives in the HOME SCREEN'S own dock while home is
  // visible — collab invites join a NEW doc, so seeing/accepting them
  // must not require one open, and the pill's home position should be
  // the hub's layout, not wherever the editor layer underneath anchored
  // the tray. Re-parenting moves the live node (listeners ride along);
  // the send pill + dropzone stay tray-only, covered by the overlay.
  if (receivePillEl) {
    const placeReceivePill = (homeVisible: boolean): void => {
      const dock = homeScreen.pillDock();
      if (homeVisible && dock) dock.appendChild(receivePillEl);
      else if (receivePillEl.parentElement !== pillTray) pillTray.appendChild(receivePillEl);
    };
    homeScreen.onVisibilityChange(placeReceivePill);
    placeReceivePill(homeScreen.isVisible());
  }
}

// Fast Debate Paste integration — subscribe to `external:insert-text`
// IPC dispatched by the main-process bridge so its `POST /insert`
// can drive an insertion against the focused window's live editor.
// Builds the inserted body nodes directly (no F2 routing), so the
// historical stray-tag bug the spec calls out can't happen here.
installExternalInsertHost({
  getFocusedView: () => getActiveView(),
  getFocusedDocTitle: () => activeFile().filename,
  // Doc-targeted inserts (GET /docs → insert with target): the pane
  // registry resolves a uid to its live view in this window, three-
  // pane aware, focused or not.
  resolveViewForUid: (uid) => getSpeechDocResolver().viewForUid(uid),
  // The doc a heading-role insert is minting provenance tokens against.
  // Focused path mints the docId if the doc has never been saved (same
  // step `/extract` takes on its first emit) — the caller's token has to
  // survive the save. A targeted pane's id is read, not minted: stamping
  // an id onto a doc the user isn't looking at belongs to that pane's own
  // first save, so an unsaved one simply reports no identity and the
  // insert answers without `sources`.
  getDocIdentity: (uid) => {
    if (uid) {
      const docId = resolveDocPersistentId(uid);
      return docId ? { docId, docTitle: resolveDocFilename(uid) || 'Untitled' } : null;
    }
    return { docId: ensureActiveDocId(), docTitle: activeFile().filename || 'Untitled' };
  },
});
// Inbound /jump handler — core-owned surface (spec 6): the fast-paste
// bridge advertises schema 2 unconditionally, so a window must always
// answer `external:jump`, regardless of the `pluginsEnabled` switch.
// No-ops when the preload bridge is absent (web / old shells).
installPluginJumpHost({
  // Passed by REFERENCE, not wrapped: the jump host asks to raise a
  // background pane, and a wrapper is one edit away from un-raising it
  // silently. `findViewForDocId: (docId) => findViewForDocId(docId)`
  // typechecks here - a one-parameter arrow is assignable - so dropping
  // `opts` compiles clean, lints clean, and lands the caret in a detached
  // editor with nothing on screen. A reference can neither drop nor invent
  // an argument. Do not tidy this back into an arrow. The two quiet
  // hosts below keep their argument-dropping wrappers deliberately.
  findViewForDocId,
});
// Inbound /replace handler - the same per-window token resolution the
// jump host does, but silent: it mutates the addressed range and never
// focuses, raises or scrolls anything (a flowing app calls it on every
// settled keystroke). No-ops when the preload bridge is absent.
installExternalReplaceHost({
  findViewForDocId: (docId) => findViewForDocId(docId),
});
// Inbound /insert-after handler - same silent, per-window token
// resolution as the replace host, but it adds a line rather than
// rewriting one, and answers with a token for the line it created.
installExternalInsertAfterHost({
  findViewForDocId: (docId) => findViewForDocId(docId),
});
// External-app consent: mirror the toggle + per-app decisions to main
// (which enforces them on /insert and /jump), run the first-contact
// consent prompt, and explain rejected unidentified callers. Not gated
// by `pluginsEnabled` — the bridge is not the plugin system.
installExternalConsent();
// Plugin system boot: install the window registry, then load the
// user-enabled plugins. Gated on the `pluginsEnabled` setting and on
// a plugin-capable desktop host (no-op on web / old shells).
async function initPlugins(): Promise<void> {
  if (!settings.get('pluginsEnabled')) return;
  const host = getElectronHost();
  if (!host?.pluginList || !host.pluginLoad) return; // desktop only
  // A registration lands AFTER every open view already built its keymap
  // (this whole function runs async post-boot), so a plugin's defaultKey
  // would be dead in the editor until an unrelated reconfigure. Rebuild
  // every open view's plugin set on each successful registration — same
  // reconfigure the ribbonKeyOverrides subscriber uses, per-uid so collab
  // bindings stay only on their session-owning doc.
  const rebuildKeymapsForPluginCommands = (): void => {
    for (const { uid, view: v } of getSpeechDocResolver().allViews()) {
      try {
        v.updateState(v.state.reconfigure({ plugins: buildEditorPlugins(uid) }));
      } catch (err) {
        console.warn('[plugins] keymap rebuild failed for a view:', err);
      }
    }
    // Custom ribbon buttons can bind plugin commands: one bound to a command
    // of the just-registered plugin materializes now (boot rendered before
    // the async plugin load), and an uninstalled plugin's button vanishes.
    renderCustomRibbonButtons();
  };
  // Readable before registration, unlike api.appVersion.
  window.__cardmirrorAppVersion = appVersion;
  installPluginRegistry((pluginId) =>
    createPluginApi(pluginId, {
      appVersion,
      getView: () => getActiveView(),
      // Passed by reference for the same reason as the jump host above: the
      // only consumer is `jumpToSource`, which raises a background pane, and
      // a wrapper that dropped `opts` would un-raise it with no error
      // anywhere.
      findViewForDocId,
      getDocIdentity: () => {
        const a = activeDocIdentity();
        return { docId: a.docId, docTitle: activeFile().filename || 'Untitled' };
      },
      ensureDocId: () => {
        try {
          // Same three-step path the Learn flows use: mint the id, register
          // the doc (even unsaved) with the store, and stamp it into the file
          // so a plugin's extracted tokens re-associate on reload.
          const docId = ensureActiveDocId();
          const f = activeFile();
          learnStore.registerDoc({
            docId,
            path: typeof f.handle === 'string' ? f.handle : null,
            name: f.filename ?? 'Untitled',
            format: f.format,
          });
          void stampActiveFileDocId(docId);
          return docId;
        } catch {
          return null;
        }
      },
    }),
    { onCommandsChanged: rebuildKeymapsForPluginCommands },
  );
  let installed: { id: string; name: string; incompatible?: string }[];
  try {
    installed = (await host.pluginList()) as { id: string; name: string; incompatible?: string }[];
  } catch (err) {
    console.warn('[plugins] could not list installed plugins:', err);
    showToast('Plugins failed to load.');
    return;
  }
  // Drop leftovers (enabled flags, storage bags, key overrides) from
  // plugins whose install DIRECTORY is gone — the one unambiguous
  // "really uninstalled" signal; a mere load failure prunes nothing.
  reconcilePluginState(new Set(installed.map((p) => p.id)));
  for (const p of installed) {
    if (!isPluginEnabled(p.id)) continue;
    // Listed-but-incompatible (needs a newer CardMirror): main refuses to
    // serve its bundle anyway; skipping here avoids a spurious failure toast.
    if (p.incompatible) continue;
    // A rejecting IPC call must not skip the remaining plugins (or escape
    // the un-awaited initPlugins() as an unhandled rejection).
    const r = await host.pluginLoad(p.id).catch((err: unknown) => ({
      ok: false as const,
      error: err instanceof Error ? err.message : String(err),
    }));
    if (!r.ok) {
      console.warn(`[plugins] ${p.id} failed to load:`, r.error);
      showToast(`Plugin ${p.name} failed to load.`);
    }
  }
}
void initPlugins();
// Console gate for community (non-allowlisted) plugin installs. Installs
// `__plugins('community-on')` and re-arms main's unlock flag from the
// stored setting each boot; enforcement lives in main's installer.
installPluginCommunityGate();
// Read-scope plumbing (scoped host.readFileAtPath, PR #25 review):
// mirror the File-search folders into main at boot + on change, and
// hand main the pre-existing recents ONCE so they stay reopenable —
// the import channel closes itself after the first journal write.
{
  const eh = getElectronHost();
  if (eh) {
    let lastRoots = settings.get('fileSearchRoots');
    void eh.syncLibraryRoots(lastRoots);
    // Write scope: the speech-doc auto-save folder is the one place the
    // renderer writes by path without a dialog, so main must know it.
    const writeFolders = (): string[] => {
      const f = settings.get('defaultSpeechDocFolder').trim();
      return f ? [f] : [];
    };
    let lastWriteFolders = writeFolders().join('\n');
    void eh.syncWriteFolders(writeFolders());
    settings.subscribe(() => {
      const roots = settings.get('fileSearchRoots');
      if (roots !== lastRoots) {
        lastRoots = roots;
        void eh.syncLibraryRoots(roots);
        // Tell the index service too, so a folder added in Settings is
        // scanned now (and a removed one pruned) instead of waiting for
        // the next palette open.
        void getFileIndexClient().then((client) => client?.configure(roots).catch(() => {}));
      }
      const wf = writeFolders();
      if (wf.join('\n') !== lastWriteFolders) {
        lastWriteFolders = wf.join('\n');
        void eh.syncWriteFolders(wf);
      }
    });
    void eh.grantLegacyRecents(
      listRecents()
        .map((r) => r.handle)
        .filter((h): h is string => typeof h === 'string' && h.length > 0),
    );
  }
}
// Experimental, console-gated AI card cutter. Installs the
// `__cardcutter('on')` console entry point; does nothing visible
// until enabled.
installCardCutterGate();
// The port can't import index.ts (cycle) — inject the annotation docId
// so cutter-context notes (file guidance + designated sections) resolve
// for the active doc when the cutter assembles its context block.
setCutterDocIdProvider(() => activeAnnotationDocId());
// Start-on-launch: pre-warm the Verbatim Flow PowerShell host so the
// first Send to Flow doesn't pay the cold start. No-ops off Windows and
// when the setting is off; silent (no toast) on this automatic path.
if (settings.get('flowHostOnLaunch') && isWindowsHost()) {
  void runStartFlowHost(true);
}
requestAnimationFrame(positionDropzone);
window.addEventListener('resize', positionDropzone);
{
  const appEl = document.getElementById('app');
  if (appEl && typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => positionDropzone()).observe(appEl);
  }
}

/** Anchor the dropzone pill to the bottom-left of the editor area —
 *  `#app` in single-doc, the leftmost visible pane body in multi-pane
 *  — from the target's live rect (so it tracks nav-width changes, the
 *  status bar, and layout). Inline left/bottom; CSS provides a sane
 *  fallback before the first run. */
function positionDropzone(): void {
  // Anchors the whole pill tray (dropzone + send + receive). Kept the name
  // for its existing call sites (rAF / resize / ResizeObserver hooks).
  const root = document.querySelector<HTMLElement>('.pmd-pill-tray');
  if (!root) return;
  const target = document.body.classList.contains('pmd-multi-doc')
    ? document.querySelector<HTMLElement>('.pmd-pane:not([hidden]) .pmd-pane-body')
    : document.getElementById('app');
  // Tag the multi-pane anchor pane (the leftmost visible one — the only pane the
  // tray sits over) so CSS can give just that pane a bottom runway, mirroring the
  // single-doc `padding-bottom`. Other panes have no pill over them and stay
  // flush. The class is moved off any pane that's no longer the anchor.
  const anchorPane = document.body.classList.contains('pmd-multi-doc')
    ? (target?.closest('.pmd-pane') ?? null)
    : null;
  document.querySelectorAll('.pmd-pane-pill-anchored').forEach((stale) => {
    if (stale !== anchorPane) stale.classList.remove('pmd-pane-pill-anchored');
  });
  anchorPane?.classList.add('pmd-pane-pill-anchored');
  const r = target?.getBoundingClientRect();
  if (!r || r.width === 0 || r.height === 0) {
    // Can't measure the anchor yet — booting into multi-doc with every
    // pane still `[hidden]` (no doc loaded), or a 0×0 layout pass. Drop
    // any inline position left over from the OTHER layout so the
    // mode-aware CSS fallback takes over instead of a stale value. (The
    // boot pass runs in single-pane context and inlines a `bottom`
    // measured against `#app`; without this it would strand the pill in
    // the multi-pane footer's band until an unrelated reflow re-ran us.)
    root.style.removeProperty('left');
    root.style.removeProperty('bottom');
    root.style.removeProperty('--pmd-pill-popup-max');
    return;
  }
  root.style.left = `${Math.max(4, Math.round(r.left + 8))}px`;
  root.style.bottom = `${Math.max(4, Math.round(window.innerHeight - r.bottom + 8))}px`;
  // Cap every pill popup (they are left-anchored on the tray) so its right
  // edge keeps the same 8px margin as the left instead of growing toward
  // the window edge — read by `.pmd-pill-popup` (style.css).
  root.style.setProperty('--pmd-pill-popup-max', `${Math.max(160, Math.round(r.width - 16))}px`);
  positionRightTray();
  // The scroll runway (so the last content clears the tray) is pure CSS: a
  // `padding-bottom` on the editable, gated on the pill-hidden class. Single-doc
  // pads `#editor .ProseMirror`; multi-pane pads only the anchored pane's editor
  // (tagged `.pmd-pane-pill-anchored` above) — no measurement needed here.
}
/** The cloud pill's tray (bottom-RIGHT, disk-conflict.ts) — anchored to
 *  the editor's bottom-right the way `positionDropzone` anchors the left
 *  tray, but measured against the SCROLLER's client box so the pill
 *  clears the vertical scrollbar at whatever width the OS draws it
 *  (field report 2026-09-06: the pill sat on top of the scrollbar). A
 *  fixed `right` from the window edge can't know that width. Overlay
 *  scrollbars (macOS default) report zero, so a 16px inset leaves room
 *  for the transient thumb. Single-doc: the scroller enclosing #editor;
 *  multi-pane: the rightmost visible pane's body. */
function positionRightTray(): void {
  const tray = document.querySelector<HTMLElement>('.pmd-pill-tray-right');
  if (!tray) return;
  let scroller: HTMLElement | null = null;
  if (document.body.classList.contains('pmd-multi-doc')) {
    const bodies = document.querySelectorAll<HTMLElement>('.pmd-pane:not([hidden]) .pmd-pane-body');
    scroller = bodies[bodies.length - 1] ?? null;
    // Tag the pane the pill sits over (the rightmost visible one) so CSS
    // can give just that pane's editor a bottom runway while the pill is
    // showing — the mirror of `pmd-pane-pill-anchored` for the left tray.
    const anchorPane = scroller?.closest('.pmd-pane') ?? null;
    document.querySelectorAll('.pmd-pane-cloud-pill-anchored').forEach((stale) => {
      if (stale !== anchorPane) stale.classList.remove('pmd-pane-cloud-pill-anchored');
    });
    anchorPane?.classList.add('pmd-pane-cloud-pill-anchored');
  } else {
    let el: HTMLElement | null = document.getElementById('editor');
    while (el && el !== document.body) {
      const oy = getComputedStyle(el).overflowY;
      if (oy === 'auto' || oy === 'scroll') {
        scroller = el;
        break;
      }
      el = el.parentElement;
    }
    scroller ??= document.getElementById('app');
  }
  const r = scroller?.getBoundingClientRect();
  if (!scroller || !r || r.width === 0 || r.height === 0) {
    tray.style.removeProperty('right');
    tray.style.removeProperty('bottom');
    return;
  }
  const scrollbar = Math.max(0, Math.round(r.width - scroller.clientWidth));
  const inset = scrollbar > 0 ? scrollbar + 8 : 16;
  tray.style.right = `${Math.max(4, Math.round(window.innerWidth - r.right + inset))}px`;
  tray.style.bottom = `${Math.max(4, Math.round(window.innerHeight - r.bottom + 8))}px`;
}

// Load the per-user Learn annotation store (flashcards / schedules /
// anchors) so review counts + the comments column have it available.
void loadLearnStore();

// Drag-and-drop file opening works in both single-doc and multi-pane modes.
installDragToOpen();

/** How often a window in the foreground asks main whether an automatic
 *  update check is due. Main enforces the real gap (15 minutes), so this
 *  only bounds how late a check can run once it becomes due. */
const UPDATE_TICK_MS = 60 * 1000;

/** Automatic update checks, desktop only, started once per window in
 *  BOTH layouts (the three-pane boot used to run none at all):
 *  - the first window of a session checks at launch;
 *  - every window, while it has focus, asks main to check once a minute
 *    and again whenever it regains focus (a laptop that slept through
 *    its timers). Main runs a check only when the last one is old enough.
 *  The setting and the tournament pause are re-read on every call, so
 *  turning checks off or pausing them stops the next one. Everything is
 *  silent unless an update is found (the status-bar chip owns it). */
function startUpdateChecks(): void {
  const electron = getElectronHost();
  if (!electron) return;
  const allowed = (): boolean =>
    settings.get('checkForUpdatesOnLaunch') &&
    settings.get('updateChecksPausedUntil') <= Date.now(); // tournament pause
  const tick = (): void => {
    if (!document.hasFocus() || !allowed()) return;
    electron.triggerAutoUpdateCheck({ onlyIfDue: true }).catch((err) => {
      console.warn('Foreground update check failed:', err);
    });
  };
  // Boot is busy; let the editor come up before the first network call.
  window.setTimeout(() => {
    void (async () => {
      let isFirst = false;
      try {
        isFirst = await electron.isFirstWindow();
      } catch {
        // Not knowing leaves the launch check to the foreground tick.
      }
      // Update checks became opt-OUT (2026-07-27): flip an older install's
      // stored `false` default exactly once, with a one-time notice pointing
      // at the toggle. First window only — every window holds its own copy
      // of the setting, so running it in each would toast in each. Runs
      // before the launch check so the flipped setting takes effect now.
      if (isFirst) {
        migrateAutoUpdateOptOut(() => {
          showToast(
            'CardMirror now checks for updates automatically. You can turn this off — or pause it for a tournament — in Settings → General → About this install.',
          );
        });
      }
      // After an update, show that version's release notes once. First
      // window only (the marker is shared, but one dialog is enough); the
      // Lite build has no network, so it never asks.
      if (isFirst && !isLiteBuild()) {
        void maybeShowWhatsNew({
          version: appVersion,
          openExternal: (url) => {
            void electron.openExternal(url).catch((err) => console.warn('openExternal failed:', err));
          },
        }).catch((err) => console.warn("What's new popup failed:", err));
      }
      if (isFirst && allowed()) {
        try {
          await electron.triggerAutoUpdateCheck();
        } catch (err) {
          // Silent — the user didn't ask for feedback.
          console.warn('Auto-launch update check failed:', err);
        }
      }
    })();
  }, 4000);
  window.setInterval(tick, UPDATE_TICK_MS);
  window.addEventListener('focus', tick);
}
startUpdateChecks();

// Web only: disable the reload keyboard shortcut (Mod+R / F5), matching the
// desktop build (which removes the reload accelerator in the main process). An
// accidental reload would discard the in-memory session. Programmatic reloads
// (the mode switch) are unaffected, and an intentional reload is still available
// from the browser / app menu. Capture phase so we win before anything else;
// reliable in the installed PWA (a plain tab's browser chrome may still honor
// its own reload).
if (getHost().kind === 'browser') {
  window.addEventListener(
    'keydown',
    (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if ((mod && (e.key === 'r' || e.key === 'R')) || e.key === 'F5') {
        e.preventDefault();
      }
    },
    { capture: true },
  );
}

if (BOOT_MULTI_DOC_WORKSPACE) {
  void (async () => {
    // Independent workspace: each three-pane window boots on its own —
    // no singleton check. Several can coexist; "New" spawns another one
    // of these rather than adding to an existing workspace.
    const m = await import('./multi-pane-shell.js');
    m.mountMultiPaneShell();
    // The dropzone pill anchors to the leftmost VISIBLE pane body, but
    // panes boot `[hidden]` until a doc loads — so the anchor doesn't
    // exist yet and a single reposition pass would early-return. The
    // `#app` ResizeObserver wired at boot is also dead here (`#app` is
    // `display:none` in multi-doc). Watch the live pane row instead:
    //   - ResizeObserver: layout / zoom / window changes.
    //   - MutationObserver on `hidden`: a pane un-hiding as its first
    //     doc mounts changes which pane is the anchor without resizing
    //     the row, so ResizeObserver alone misses it.
    requestAnimationFrame(positionDropzone);
    const row = document.querySelector<HTMLElement>('.pmd-multi-row');
    if (row) {
      if (typeof ResizeObserver !== 'undefined') {
        new ResizeObserver(() => positionDropzone()).observe(row);
      }
      new MutationObserver(() => positionDropzone()).observe(row, {
        attributes: true,
        attributeFilter: ['hidden'],
        subtree: true,
      });
    }
    // Home screen in multi-pane: mounted here; its actions route
    // through the shell's slot picker rather than loading in-place.
    // Auto-shown whenever the workspace is EMPTY (blank launch below,
    // and the shell re-shows it when the last doc closes) — an empty
    // workspace would otherwise land on a bare window with no
    // affordances. Any doc entering a slot hides it.
    homeScreen.mount(document.body, homeCallbacks);
    // Tell main this window can take OS-opened files into its slot
    // picker (so "Open with…" reuses it instead of spawning a blank
    // window), and wire the forward channel.
    void getElectronHost()?.registerMultipane(true);
    installExternalOpenListener();
    // Roll the previous session's open set into the offerable
    // snapshot BEFORE anything mounts (the roll-over empties the live
    // map, so a doc reported first would be swept back out), then
    // re-report whatever this window ends up holding. Nothing is
    // reopened here: launch always lands on the home screen, where the
    // Last workspace checklist is the single place that decides what
    // comes back. Never on a mode-switch reload: that is not a session
    // boundary (the windows it closed already forgot their entries, so
    // a roll-over here would wipe the standing offer).
    if (sessionStorage.getItem(MODE_SWITCH_MARKER_KEY) === null) rolloverLastWorkspace();
    // If this window was spawned for an OS open (cold launch), route
    // its initial doc through the slot picker instead of booting
    // blank. Skip recovery when we did — a spawned-for-a-file window
    // isn't the place to surface unrelated drafts (matches single-doc).
    const routedInitialDoc = await routeInitialDocIntoWorkspace();
    m.reportShellWorkspace();
    if (!routedInitialDoc) {
      // A "reopen this workspace" home-screen click stashes its target
      // paths here (see reopenWorkspaceFromHome) right before switching
      // into three-pane mode and reloading. Consume it once, silently —
      // clicking the suggestion already WAS the user's confirmation, so
      // this shouldn't also land on a blank home screen first.
      let pendingWorkspace: { handle: string; filename: string; format: 'cmir' | 'docx' | null }[] | null = null;
      try {
        const raw = sessionStorage.getItem(WORKSPACE_RESTORE_KEY);
        if (raw) pendingWorkspace = JSON.parse(raw);
      } catch {
        pendingWorkspace = null;
      }
      sessionStorage.removeItem(WORKSPACE_RESTORE_KEY);
      if (pendingWorkspace && pendingWorkspace.length > 0 && multiDocRestoreWorkspaceFromPaths) {
        await multiDocRestoreWorkspaceFromPaths(pendingWorkspace);
      } else {
        // Blank multi-pane launch → land on the home screen, matching
        // single-pane. Shown BEFORE recovery (same order as single-pane):
        // the recovery sidebar overlays it, and a mode-switch reload's
        // auto-reopened docs hide it via the slot-populated hook.
        homeScreen.show();
        await runStartupRecovery();
      }
    }
  })();
} else {
  // Home screen is a single-doc-mode feature (multi-pane has its
  // own workspace layout). Mount it before boot so the overlay is
  // ready when initSingleDocBoot decides whether to show it.
  homeScreen.mount(document.body, homeCallbacks);
  // Single-pane windows don't take OS-opened files in place — main
  // keeps spawning a fresh window per file. Report the mode so a
  // stale multi-pane registration (from before a mode-toggle reload)
  // is cleared.
  void getElectronHost()?.registerMultipane(false);
  // Mobile shell mounts its chrome over the single-doc machinery
  // (dynamic import — the shell imports back into this module, the
  // same cycle-break the multi-pane shell uses).
  if (BOOT_MOBILE) {
    void import('./mobile-shell.js').then((m) => m.mountMobileShell());
  }
  void initSingleDocBoot();
}

/** Single-doc boot. On hosts that support window spawning, check
 *  for a pending initial-doc payload first (this window may have
 *  been spawned by another window's Open / New click). If yes,
 *  mount the payload and skip the recovery sidebar (spawned
 *  windows aren't the right place to surface unrelated journal
 *  drafts — that belongs to the first window of the session).
 *  If no payload, mount the starter and run normal recovery. */
async function initSingleDocBoot(): Promise<void> {
  const host = getHost();
  // Firstness is settled before anything else so the workspace
  // roll-over below runs even on the OS-open path (which returns
  // early with a spawn payload). Otherwise a launch that started by
  // double-clicking a file in Finder would never roll the previous
  // session over, and the next roll-over would fold two sessions'
  // docs together. The main-process answer is a pure comparison —
  // asking early costs nothing and never changes.
  let isFirst = true;
  try {
    isFirst = await host.isFirstWindow();
  } catch (err) {
    console.warn('isFirstWindow failed; defaulting to true:', err);
  }
  // Only the first window rolls the previous session's set over, and
  // it does so before its own doc is reported (the roll-over empties
  // the live map). Later windows just keep reporting. The roll-over
  // only MINTS the snapshot — nothing is reopened at launch; the home
  // screen's Last workspace checklist is the single place that decides
  // what comes back. Never on a mode-switch reload: not a session
  // boundary, and the windows the switch closed already forgot their
  // entries, so a roll-over here would wipe the standing offer.
  if (isFirst && sessionStorage.getItem(MODE_SWITCH_MARKER_KEY) === null) rolloverLastWorkspace();
  // A spawned window carries an initial-doc payload. Check regardless of THIS
  // window's own `canSpawnWindow`: a web window spawned into a plain browser tab
  // isn't itself standalone, but must still mount the doc it was opened with.
  // `getInitialDoc` returns null cheaply when there's no pending payload.
  let payload: Awaited<ReturnType<typeof host.getInitialDoc>> = null;
  try {
    payload = await host.getInitialDoc();
  } catch (err) {
    console.warn('getInitialDoc failed:', err);
  }
  if (payload) {
    if (payload.joinShareCode) {
      await mountJoinedSession(payload.joinShareCode);
      return;
    }
    if (payload.resumeRoomId) {
      await mountResumedSession(payload.resumeRoomId);
      return;
    }
    if (payload.blank || payload.restoreWorkspaceDocs) {
      // (`restoreWorkspaceDocs` is a three-pane window's reopen; landing
      // here means the layout changed between the click and this boot, so
      // the placeholder payload can only become a blank document.)
      // Explicit "spawn a blank doc" request ("New document → New
      // window") — mount it directly and skip the home screen, same as
      // any other spawn payload. Unlike a plain `null` payload, this
      // isn't ambiguous with a genuine first launch (see `blank`'s doc
      // comment in host/types.ts).
      mountFreshBlankDoc();
      view?.focus();
      return;
    }
    await mountFromSpawnPayload(payload);
    return;
  }
  // No spawn payload — either this is the first window of an app
  // session or it's a blank window spawned later (e.g., the user
  // clicked "New document" while two other windows were already
  // open). Mount the starter doc in either case, but ONLY surface
  // the recovery sidebar on the first window: spawned-blank
  // windows would otherwise offer to recover the docs the user
  // already has open in OTHER windows of the same session, which
  // is both confusing and useless.
  mountView(currentDoc);
  syncSingleDocSpeechRegistration();
  // A window spawned by "New document" exists to be typed into — focus
  // the editor so typing works with no extra click. Gated on the home
  // overlay: when it's covering the editor (fresh launches that land on
  // Home), keystrokes belong to it, not to the doc underneath.
  if (!homeScreen.isVisible()) view?.focus();
  // A mode-switch reload must run recovery in THIS window no matter
  // what: it's the switch's surviving window, but frequently NOT the
  // app session's first window — every single→multi switch closes
  // all the other windows, often including the original first, and
  // firstness never transfers. Gating the mode-switch reopen on
  // isFirstWindow alone would restore nothing after multi→single.
  const modeSwitchPending =
    sessionStorage.getItem(MODE_SWITCH_MARKER_KEY) !== null;
  if (modeSwitchPending) {
    console.log(`[cardmirror] modeswitch: single-pane boot, isFirst=${isFirst}`);
  }
  if (isFirst) {
    // Re-report after the roll-over emptied the live map, so this
    // window is represented again straight away.
    lastReportedWorkspaceKey = '';
    reportSingleDocWorkspace();
  }
  if (isFirst || modeSwitchPending) {
    // Launched with no file → show the home screen over the
    // (blank) starter doc. Recovery still runs underneath; if the
    // user recovers a draft it mounts + hides home via
    // runStartupRecovery's mount path. We show home first so a
    // no-recovery launch lands on the hub rather than a blank doc.
    homeScreen.show();
    await runStartupRecovery();
  }
  if (isFirst) {
    // "Distinguish background color from highlighting" became ON by
    // default (2026-09-21): flip an older install's stored `false` once.
    migrateDistinguishShadingDefault();
    migrateExtraFormattingDefault();
    migrateWorkspaceDefaults();
  }
  // Automatic update checks start from `startUpdateChecks` (module level),
  // which covers both layouts and every window.
}

/** A window spawned to accept a collaboration invite: mount a fresh pristine
 *  starter, then run the FULL join here so the session + Loro binding install
 *  together in this window (join's `newSessionDoc` swaps the starter for the
 *  session doc; pristine → no save prompt, and `spawnJoinWindow` returns false
 *  so there's no second spawn). */
async function mountJoinedSession(shareCode: string): Promise<void> {
  mountView(currentDoc);
  syncSingleDocSpeechRegistration();
  try {
    await loadCollabUi().then((m) => m.joinSessionWithCode(collabDeps, shareCode));
  } catch (err) {
    console.error('Join in spawned window failed:', err);
  }
}

/** A window spawned to resume a persisted session (home-screen Sessions list
 *  clicked while a real doc was open): mount a fresh pristine starter, then
 *  run the full resume here — the pristine starter means resumeSessionFlow's
 *  newSessionDoc swaps it in without a save prompt, and the session + binding
 *  land together in this window (mirrors mountJoinedSession). */
async function mountResumedSession(roomId: string): Promise<void> {
  mountView(currentDoc);
  syncSingleDocSpeechRegistration();
  try {
    await loadCollabUi().then((m) => m.resumeSessionFlow(collabDeps, roomId));
  } catch (err) {
    console.error('Resume in spawned window failed:', err);
  }
}

/** Mount a SpawnWindowPayload into this freshly-spawned window.
 *  Parses the bytes (cmir → parseNative, docx → fromDocxFull, off-thread),
 *  mounts the result, and sets the doc-state module vars. */
async function mountFromSpawnPayload(
  payload: Awaited<ReturnType<ReturnType<typeof getHost>['getInitialDoc']>>,
): Promise<void> {
  if (!payload) return;
  if (payload.linkDoc) {
    await mountLinkedWindow(payload);
    return;
  }
  // Genuinely-empty file (stat size 0 — main's OS-open path flags it):
  // mount as a blank document instead of erroring in parseNative. Same
  // substitution as resolveOpenedFile, which this path bypasses.
  if (opensAsBlank({ name: payload.filename, bytes: payload.bytes, emptyOnDisk: payload.emptyOnDisk })) {
    payload = {
      ...payload,
      bytes: await blankDocumentBytes(
        payload.format ?? formatFromFilename(payload.filename) ?? 'docx',
        makeBlankNewDoc(),
        { defaultFont: settings.get('bodyFont') },
      ),
    };
  }
  // Initial-doc / file-association opens land here without passing
  // through routeOpenedFile, so a password-protected file must be
  // handled at this parse point too.
  let openBytes: Uint8Array;
  try {
    openBytes = await maybeDecryptForOpen(payload.bytes, payload.filename);
  } catch (err) {
    if (err instanceof OpenCancelledError) return;
    void alertDialog(err instanceof Error ? err.message : String(err));
    return;
  }
  try {
    let docNode: PMNode;
    let docThreads: Thread[] | undefined;
    let docId: string | null;
    const format = payload.format ?? formatFromFilename(payload.filename) ?? 'docx';
    if (!bytesLookLikeDocx(openBytes)) {
      const parsed = parseNative(openBytes);
      docNode = parsed.doc;
      docThreads = parsed.threads.length > 0 ? parsed.threads : undefined;
      docId = parsed.docId;
    } else {
      const result = await openDocxOffThread(openBytes);
      docNode = result.doc;
      docThreads = result.threads;
      docId = result.docId;
    }
    mountView(docNode, docThreads);
    singleDocHost.filename = payload.filename;
    rememberJournaledBase(payload.handle, (payload as { diskBase?: DiskBase }).diskBase);
    setCurrentDocHandle(payload.handle);
    singleDocHost.format = format;
    // Restore this file's remembered autosave toggle, as an ordinary open
    // does: a document arriving from another window or layout used to
    // come up with autosave off whatever the user had chosen for it.
    settings.set('autosaveEnabled', isAutosaveOnForPath(payload.handle));
    singleDocHost.uid = payload.uid ?? newSessionDocUid();
    // A mode-switch respawn of a recovered, not-yet-saved draft re-marks it
    // here so the stale-overwrite guard + autosave hold-off survive the move
    // into this window.
    if (payload.uid && payload.recoveredFromSavedAt) {
      markRecoveredDraft(payload.uid, payload.recoveredFromSavedAt);
    }
    adoptDocId(docId, payload.filename, payload.handle, format);
    // Newly spawned window starts clean — even though it has
    // pre-loaded content from the originating window, it hasn't
    // been edited in THIS window's session. Exception: a mode-
    // switch respawn of a doc with unsaved changes — the payload
    // bytes hold edits that exist nowhere on disk, so the close
    // prompt must keep firing.
    if (payload.markDirty) markCurrentDocDirty();
    else markCurrentDocClean();
    syncSingleDocSpeechRegistration();
    if (payload.markAsSpeech) {
      // New Speech Document flow: the spawning window built the
      // doc + flagged us as the destination, so we self-mark now
      // that our view is registered with the resolver. Main will
      // broadcast `speech:changed` to every window, including the
      // originator, so the per-window banner + ribbon button
      // reflect the new state.
      getSpeechDocResolver().setSpeechByUid(singleDocHost.uid);
      // Position the cursor inside the empty paragraph below the
      // Pocket header (when the speech doc was created WITH a
      // header) so the user can start typing / receiving sends
      // immediately. Without a header — `includeSpeechDocPocket`
      // off — the doc is just one paragraph and the default
      // selection lands inside it, no adjustment needed.
      if (view && docNode.firstChild?.type.name === 'pocket' && docNode.childCount > 1) {
        const pocketSize = docNode.firstChild.nodeSize;
        const cursorPos = pocketSize + 1;
        view.dispatch(
          view.state.tr.setSelection(
            TextSelection.create(view.state.doc, cursorPos),
          ),
        );
      }
    }
    // "Show in context": focus the card's anchored text once the new
    // doc's DOM has laid out (preciseScrollIntoView measures it).
    if (payload.focusAnchor) {
      const anchor = payload.focusAnchor;
      requestAnimationFrame(() => focusDescriptorInActiveView(anchor, payload.filename));
    }
    // A spawned window with real content exists to be worked in —
    // focus the editor so keyboard chords work with no extra click
    // (2026-07-27 focus audit; spawned-blank windows already do this
    // in the boot path). Home is never up in a spawned window, and
    // the focusAnchor rAF above wins afterwards when present.
    view?.focus();
    markNonPristineStarter();
    updateWindowTitle();
    console.log(`Spawned with ${payload.filename}: ${countSummary(docNode)}`);
  } catch (err) {
    if (err instanceof NativeDamagedError) {
      // Mount the starter FIRST so the window isn't broken if the
      // user declines; a confirmed salvage then replaces it. This
      // path covers spawned windows AND file-association opens
      // (double-clicking a .cmir), so the offer must live here too.
      mountView(currentDoc);
      await offerDamagedSalvage(payload.filename, openBytes);
      return;
    }
    console.error('Failed to mount spawned doc:', err);
    void alertDialog(`Failed to load: ${err instanceof Error ? err.message : err}`);
    // Fall back to the starter so the window isn't broken.
    mountView(currentDoc);
  }
}

// ─── Mode-switch handler ──────────────────────────────────────────
// When the user toggles `multiDocWorkspace`, prompt to reload. On
// confirm: journal every open doc with a "mode-switch" marker,
// reload the page, and let the startup-recovery flow silently
// reopen them in the new layout. On cancel: revert the setting.
let modeSwitchInFlight = false;
/** Set right before a flow triggers a mode switch that IS ALREADY the
 *  user's explicit confirmation (e.g. "reopen this workspace" on the home
 *  screen) — bypasses the normal switch-modes confirm dialog for exactly
 *  the next switch, then resets. */
let modeSwitchSkipConfirm = false;
settings.subscribe((s, meta) => {
  if (modeSwitchInFlight) return;
  // The mobile shell forces single-doc rendering without writing the
  // synced `multiDocWorkspace` setting, so the boot constant can
  // disagree with the stored value here by design — never a switch.
  if (BOOT_MOBILE) return;
  // A `multiDocWorkspace` toggle in ANOTHER window reaches us through
  // the cross-window storage-event sync. Only the window the user
  // actually toggled in may drive the switch (close the other windows
  // and reload) — if every window ran it, each would try to be the
  // surviving host and close all the others, leaving nothing open. We
  // still absorb the new value; the initiating window will close us.
  if (meta.remote) return;
  if (s.multiDocWorkspace === BOOT_MULTI_DOC_WORKSPACE) return;
  void handleModeSwitch(s.multiDocWorkspace);
});

async function handleModeSwitch(newValue: boolean): Promise<void> {
  try {
    await handleModeSwitchInner(newValue);
  } catch (err) {
    // A throw anywhere outside the inner journaling try (the confirm dialog,
    // the live-session-count bridge, the marker write) used to leave
    // modeSwitchInFlight stuck true — every later toggle a silent no-op for
    // the session — with the setting flipped but no switch performed. Fail
    // safe: revert the setting (subscriber skips: flag still set, value
    // matches boot) and unstick the guard.
    console.error('Mode switch crashed:', err);
    void alertDialog(
      `Couldn't switch modes: ${err instanceof Error ? err.message : err}\n\nStaying in the current layout.`,
    );
    settings.set('multiDocWorkspace', BOOT_MULTI_DOC_WORKSPACE);
    modeSwitchInFlight = false;
  }
}

async function handleModeSwitchInner(newValue: boolean): Promise<void> {
  modeSwitchInFlight = true;
  const skipConfirm = modeSwitchSkipConfirm;
  modeSwitchSkipConfirm = false;
  const electron = !!getElectronHost();
  let message: string;
  if (newValue) {
    message = 'Every open document in this window will move into a pane of your new three-pane workspace. Other open windows are unaffected.';
  } else {
    message = electron
      ? 'The editor will reload and your open documents will each reopen in their own window.'
      : 'This window keeps the current document. Your other open documents will be closed — you’ll be prompted to save any with unsaved changes — and stay available in Recent Files.';
  }
  // Co-edited docs don't survive the reload as live sessions (they close and
  // stay resumable) — say so before the user commits.
  const liveSessions = collabLiveSessionCount();
  if (liveSessions > 0) {
    message +=
      liveSessions === 1
        ? ' Your co-editing session will close — reopen it from the Sessions list on the home screen (your unsynced changes are saved).'
        : ` Your ${liveSessions} co-editing sessions will close — reopen them from the Sessions list on the home screen (your unsynced changes are saved).`;
  }
  // In-DOM confirm (two equal buttons), NOT window.confirm: Electron's
  // native confirm on Windows/Linux never hands keyboard focus back to the
  // renderer — the editor was untypeable until a reload (field bug,
  // 2026-07-03; audit find, 2026-07-10). And not the big route-choice cards
  // either: those are for genuine multi-option decisions, not a yes/no
  // (field feedback, 2026-07-11).
  const confirmed = skipConfirm
    ? true
    : await confirmDialog(message, {
        title: newValue
          ? 'Switch to three-pane workspace?'
          : 'Switch to one-document-per-window mode?',
        okLabel: 'Switch',
      });
  if (!confirmed) {
    // Revert. The `modeSwitchInFlight` guard prevents the
    // subscriber from re-running and looping.
    settings.set('multiDocWorkspace', BOOT_MULTI_DOC_WORKSPACE);
    modeSwitchInFlight = false;
    return;
  }
  try {
    // Each window's mode switch is entirely local — no other window is
    // journaled or closed. Entering three-pane just reloads THIS window
    // into its own new workspace with its own doc(s); other windows (of
    // either mode) are untouched and keep running independently.
    if (!newValue && multiDocActive && multiDocReduceToFocused) {
      // Web → one-per-window: the browser can't reopen the other docs in their
      // own windows, so close them here (prompting to save unsaved ones) and
      // keep the focused doc, which the reload reopens in the single-doc window.
      // Close Settings first so each doc's save/discard prompt appears over the
      // workspace (with its pane focused), not over the Settings pane the toggle
      // was flipped in. Settings is lazy-loaded: if the module was never
      // fetched, the dialog can't be open — don't fetch it just to close it.
      if (settingsUiModule) (await settingsUiModule).closeSettings();
      const reduced = await multiDocReduceToFocused();
      if (!reduced) {
        // User cancelled a save prompt — abort the switch; stay in three-pane.
        settings.set('multiDocWorkspace', BOOT_MULTI_DOC_WORKSPACE);
        modeSwitchInFlight = false;
        return;
      }
    }
    // Journal the docs the new layout should reopen. Co-edited docs are
    // flushed + excluded by the helper: they CLOSE across the toggle and
    // stay resumable from the home-screen Sessions list. This replaces the
    // old auto-resume hand-off, which bound the session over the doc AFTER
    // it reopened editable (silently discarding edits made in the reload
    // gap) and only ever restored this window's sessions anyway.
    const reopenDocs = await journalForModeSwitchExcludingSessions();
    // The marker carries exactly which journals belong to this switch (plus
    // each doc's pre-switch dirty state) — this window's non-session docs.
    // The post-reload recovery reopens those and ONLY those — without the
    // list it would sweep in every journal in the store, resurfacing stale
    // entries from earlier sessions on every toggle.
    sessionStorage.setItem(
      MODE_SWITCH_MARKER_KEY,
      encodeModeSwitchMarker(reopenDocs),
    );
    console.log(
      `[cardmirror] modeswitch: journaled ${reopenDocs.length} doc(s), switching to ${newValue ? 'multi' : 'single'}-pane`,
    );
  } catch (err) {
    console.error('Mode-switch journaling failed:', err);
    void alertDialog(
      `Couldn't save open documents before switching modes: ${err instanceof Error ? err.message : err}\n\nReverting.`,
    );
    settings.set('multiDocWorkspace', BOOT_MULTI_DOC_WORKSPACE);
    modeSwitchInFlight = false;
    return;
  }
  window.location.reload();
}

/** Mode-switch journaling with the co-editing contract applied: FLUSH every
 *  live session's record (so it stays resumable from the home-screen Sessions
 *  list), journal every open doc, then drop the co-edited docs' journals and
 *  exclude them from the returned reopen list — co-edited docs CLOSE across
 *  the switch rather than reopening as static copies beside their live
 *  session records. No-op wrapper on web (no sessions there). */
async function journalForModeSwitchExcludingSessions(): Promise<ModeSwitchDoc[]> {
  let sessionUids = new Set<string>();
  try {
    const flushed = await collabCaptureSessionHandoff();
    sessionUids = new Set(flushed.map((h) => h.uid));
  } catch (err) {
    console.warn('Mode-switch session flush failed:', err);
  }
  const docs = await journalAllForModeSwitch();
  if (sessionUids.size === 0) return docs;
  // Delete the journals we just wrote for the co-edited docs so they don't
  // resurface as crash-recovery drafts on a later normal launch. (Their
  // content lives on in the just-flushed session records.)
  const host = getHost();
  await Promise.all(
    docs
      .filter((d) => sessionUids.has(d.uid))
      .map((d) => host.deleteJournal(d.uid).catch(() => {})),
  );
  console.log(
    `[cardmirror] modeswitch: left ${sessionUids.size} co-editing session(s) resumable`,
  );
  return docs.filter((d) => !sessionUids.has(d.uid));
}

/** Journal every currently-open doc so the post-reload recovery
 *  flow can restore them in the new layout, and return each doc's
 *  uid + pre-switch dirty state for the mode-switch marker.
 *  Cancels the single-doc debounce timer so a pending edit-driven
 *  write doesn't fire alongside the explicit one. */
async function journalAllForModeSwitch(): Promise<ModeSwitchDoc[]> {
  if (multiDocActive && multiDocJournalAll) {
    return await multiDocJournalAll();
  }
  // Untouched onboarding starter — nothing real is open in this
  // window. Journaling it would reopen a redundant Untitled doc
  // in the new layout.
  if (isPristineStarter && !singleDocHost.dirty) return [];
  singleDocHost.journal.cancel();
  // A failed journal must abort the switch (the caller's catch reverts
  // and tells the user) instead of reloading as if the doc were safe.
  if (!(await runJournalWrite())) {
    throw new Error(`the recovery copy of "${singleDocHost.displayName}" could not be written`);
  }
  return [{ uid: singleDocHost.uid, dirty: singleDocHost.dirty }];
}

/** Startup recovery — read any unsaved journals from the previous
 *  session and surface the recovery sidebar if there are any. The
 *  sidebar lets the user open each draft into the editor for
 *  inspection before deciding whether to keep it (save) or
 *  discard it. Drafts left undecided when the sidebar closes
 *  remain in the journal store for the next launch. */
async function runStartupRecovery(): Promise<void> {
  try {
    await runStartupRecoveryInner();
  } catch (err) {
    // Journals survive on disk — a recovery crash defers the offer to the
    // next launch rather than losing anything. Say so instead of dying mute
    // (an escaped throw here used to vanish into the boot IIFE).
    console.error('Startup recovery failed:', err);
    showToast(
      'Startup recovery hit an error — your drafts are safe and will be offered on the next launch.',
    );
  }
}

async function runStartupRecoveryInner(): Promise<void> {
  // No recovery offers on mobile — the sidebar is a desktop surface
  // (it would fight the mobile chrome), and the view-first shell is
  // the wrong place to adjudicate drafts. Journals stay put and
  // surface on the next desktop-layout launch.
  if (BOOT_MOBILE) {
    console.log('[cardmirror] mobile: skipping startup recovery (journals deferred to desktop)');
    return;
  }
  const host = getHost();
  if (!host.journalsSupported) return;
  let entries: JournalEntry[];
  try {
    entries = await host.readJournals();
  } catch (err) {
    console.warn('Failed to read recovery journals:', err);
    return;
  }
  // Mode-switch reload: the user toggled `multiDocWorkspace` and we
  // journaled the open docs before reloading. Auto-open exactly the
  // journals the switch wrote — and only those — silently in the
  // new layout, no recovery sidebar. Journals NOT in the switch's
  // list (crash leftovers from earlier sessions) stay put for the
  // next normal launch's sidebar.
  const markerDocs = decodeModeSwitchMarker(
    sessionStorage.getItem(MODE_SWITCH_MARKER_KEY),
  );
  if (markerDocs !== null) {
    sessionStorage.removeItem(MODE_SWITCH_MARKER_KEY);
    const dirtyByUid = modeSwitchDirtyMap(markerDocs);
    const matched = entries.filter((e) => dirtyByUid.has(e.uid));
    console.log(
      `[cardmirror] modeswitch: recovery — ${entries.length} journal(s) on disk, ` +
        `${markerDocs.length} in marker, ${matched.length} matched`,
    );
    await autoRecoverAll(matched, dirtyByUid);
    // Co-edited docs were NOT journaled into this switch (they close
    // keep-resumable) — nothing to auto-resume here. The user reopens them
    // from the home-screen Sessions list, which slot-picks like a join.
    return;
  }
  if (entries.length === 0) return;
  const { openRecoverySidebar } = await import('./recovery-ui.js');
  await openRecoverySidebar(entries, {
    onSave: async (entry) => {
      return saveRecoveryEntry(entry);
    },
    onOpen: async (entry) => {
      // Remember this is a recovered draft so its FIRST normal Ctrl-S runs the
      // same stale-overwrite guard as the sidebar's Save (the open-then-save
      // path has no on-disk baseline to catch it otherwise), and so autosave
      // holds off until that guarded save lands. The baseline is the entry's
      // recovered-from provenance when it has one — a draft recovered, edited,
      // and re-crashed keeps its original timestamp.
      markRecoveredDraft(entry.uid, journalStalenessBaseline(entry));
      rememberJournaledBase(entry.handle, entry.diskBase);
      // Multi-doc opens into a slot; single-doc replaces the
      // current view.
      if (multiDocActive && multiDocOnRecoveredDoc) {
        try {
          const parsed = parseNative(entry.bytes);
          await multiDocOnRecoveredDoc({
            uid: entry.uid,
            filename: entry.filename,
            handle: entry.handle,
            format: entry.format,
            docId: parsed.docId,
            doc: parsed.doc,
            threads: parsed.threads,
            // Sidebar recovery = crash recovery: the journal holds
            // content that never reached disk.
            dirty: true,
          });
        } catch (err) {
          console.warn(`Failed to parse recovery journal for ${entry.uid}:`, err);
        }
        return;
      }
      await applyRecovery(entry);
    },
    onDiscard: async (entry) => {
      try {
        await host.deleteJournal(entry.uid);
      } catch (err) {
        console.warn('Failed to discard journal:', err);
      }
    },
  });
}


/** Persist a recovery journal entry to disk without opening it in
 *  the editor. Used by the recovery sidebar's Save action so the
 *  user can finalize a draft directly from the sidebar.
 *
 *  In-place when `entry.handle` exists and we can save silently;
 *  otherwise opens the same Save-As modal the regular save path
 *  uses, defaulting to the entry's original filename / format.
 *  Deletes the journal entry on success so it doesn't reappear in
 *  the recovery list next launch. Returns whether the user
 *  committed to a save. */
/** Second confirmation before a recovery Save overwrites a file that's newer
 *  than the draft. Safe choice (Keep the file) is the default — Enter, Esc,
 *  and Cancel all resolve to keeping the file; only an explicit pick of the
 *  destructive option overwrites. `saveAs` keeps both: the newer file stays
 *  as-is and the draft goes to a location the user picks. */
async function promptStaleRecoveryOverwrite(
  name: string,
  journalSavedAtIso: string,
  fileMtimeMs: number,
): Promise<'keep' | 'saveAs' | 'overwrite'> {
  const fmt = (ms: number): string =>
    new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const displayName = name || 'this file';
  const choice = await promptForRouteChoice<'keep' | 'saveAs' | 'overwrite'>({
    message: `“${displayName}” on disk is newer than this recovered draft.`,
    choices: [
      {
        value: 'keep',
        label: 'Keep the file on disk',
        description: `Leaves the newer file (changed ${fmt(fileMtimeMs)}) as-is.`,
      },
      {
        value: 'saveAs',
        label: 'Save the draft elsewhere…',
        description: 'Keeps both: the newer file stays as-is and this draft saves to a new location.',
      },
      {
        value: 'overwrite',
        label: 'Replace it with the older draft',
        description: `Overwrites the newer file with this draft (from ${fmt(
          Date.parse(journalSavedAtIso),
        )}). The newer changes are lost and this can’t be undone.`,
      },
    ],
    cancelLabel: 'Cancel',
  });
  return choice ?? 'keep';
}

async function saveRecoveryEntry(entry: JournalEntry): Promise<boolean> {
  const host = getHost();
  // In-place save when we have a path-string handle (Electron) and the host
  // supports silent writes — re-serialize the journal's cmir bytes through
  // PM to either cmir-out (cheap) or docx-out (toDocx). A browser
  // FileSystemFileHandle survives the journal round-trip but carries no
  // write grant in this flow, so the web edition routes to the Save-As
  // modal below instead.
  if (typeof entry.handle === 'string' && entry.handle && entry.format && host.supportsInPlaceSave) {
    // Stale-journal guard: if the file on disk is newer than this journal,
    // it was edited (and saved) in a session AFTER the crash that left this
    // journal behind. Writing the journal would overwrite that newer work,
    // so require an explicit confirmation first. (A real recovery journal is
    // newer than the last save, so it never trips this.) "Save elsewhere"
    // keeps both versions via the Save-As modal below. The baseline is the
    // recovered-from provenance when the journal has one — re-journaling
    // stamps savedAt = now, which must not launder the check.
    let inPlace = true;
    const baseSavedAt = journalStalenessBaseline(entry);
    const disk = await host.statFile(entry.handle).catch(() => null);
    if (disk && journalPredatesFile(baseSavedAt, disk.mtimeMs)) {
      const choice = await promptStaleRecoveryOverwrite(entry.filename, baseSavedAt, disk.mtimeMs);
      if (choice === 'keep') return false;
      if (choice === 'saveAs') inPlace = false;
    }
    if (inPlace) {
      try {
        const bytes = await reserializeJournalAs(entry, entry.format);
        // Nothing has this file mounted, so this window holds no
        // baseline for it: claim the journal's (main adopts it only if
        // the file still matches), save, release.
        const electron = getElectronHost();
        if (electron) {
          await electron.openPathRegister(entry.handle, { journaledBase: entry.diskBase ?? null }).catch(() => null);
        }
        try {
          await host.saveExisting(entry.handle, bytes);
        } catch (err) {
          if (!isFileChangedOnDiskError(err) || !electron) throw err;
          // The file moved since the journal: keep both. Nothing is mounted
          // here, so no pill can show it — a plain toast names the copy.
          const copy = await electron.saveConflictedCopy(entry.handle, bytes, conflictedCopyUserName());
          showToast(`"${entry.filename}" changed on disk since that draft — saved it as "${copy.name}" beside it.`);
        } finally {
          if (electron) void electron.openPathRelease(entry.handle);
        }
        await host.deleteJournal(entry.uid).catch(() => {
          /* best-effort */
        });
        return true;
      } catch (err) {
        // Original file renamed/moved/deleted since the crash — or its
        // location refuses writes (blocked cloud mount) → fall through to
        // the Save-As modal below so the draft still has an exit
        // (saveExisting no longer recreates files at stale paths).
        if (!isFileGoneError(err) && !isWriteBlockedError(err)) {
          console.error('Recovery save failed:', err);
          const lockedMsg = fileLockedMessage(err);
          void alertDialog(`Save failed: ${lockedMsg ?? (err instanceof Error ? err.message : err)}`);
          return false;
        }
      }
    }
  }
  // No handle, or host can't save in place — open the Save-As
  // modal pre-filled with the entry's name + format. Anything the
  // user picks here writes a fresh file.
  const choice = await openSaveAs({
    initialFilename: entry.filename || 'Untitled',
    defaultFormat: entry.format ?? 'cmir',
  });
  if (!choice) return false;
  try {
    const bytes = await reserializeJournalAs(entry, choice.format);
    const filters =
      choice.format === 'cmir'
        ? [{ name: 'CardMirror native (.cmir)', extensions: ['cmir'] }]
        : [{ name: 'Microsoft Word (.docx)', extensions: ['docx'] }];
    const result = await host.saveAs(choice.filename, bytes, {
      filters,
      // Land the dialog near the draft's original location (or its
      // nearest surviving parent, when the gone-file fallback routed
      // us here after a rename/move).
      ...(typeof entry.handle === 'string' && entry.handle ? { nearPath: entry.handle } : {}),
    });
    if (!result) return false;
    await host.deleteJournal(entry.uid).catch(() => {
      /* best-effort */
    });
    return true;
  } catch (err) {
    console.error('Recovery Save As failed:', err);
    void alertDialog(`Save As failed: ${err instanceof Error ? err.message : err}`);
    return false;
  }
}

/** Convert a journal entry's stored cmir bytes into the requested
 *  on-disk format. cmir → cmir is a passthrough (the journal
 *  already stores cmir); cmir → docx runs the shared export pipeline
 *  (native-to-docx.ts: live views flattened, unread red never baked —
 *  this is the user's working file). */
async function reserializeJournalAs(
  entry: JournalEntry,
  format: 'cmir' | 'docx',
): Promise<Uint8Array> {
  if (format === 'cmir') {
    // Defensive copy — entry.bytes may be a Buffer post-IPC.
    return entry.bytes instanceof Uint8Array
      ? entry.bytes
      : new Uint8Array(entry.bytes as ArrayBufferLike);
  }
  return nativeBytesToDocx(entry.bytes, {
    bodyFont: settings.get('bodyFont'),
    markUnreadAfterMarker: settings.get('markUnreadAfterMarker'),
    generator: DOCX_GENERATOR,
  });
}

/** Silently open every journal entry as part of a mode-switch
 *  reload — the user already confirmed; no sidebar, no per-entry
 *  decisions. Multi-doc routes each through the shell's slot
 *  router; single-doc on Electron mounts the most-recently-saved
 *  entry here and spawns a new window for each remaining entry
 *  (so a mode switch from panes → windows actually distributes
 *  the open docs across windows). Single-doc on the web edition
 *  mounts the most recent and leaves the rest as journals (they'll
 *  show up in the recovery sidebar on the next non-mode-switch
 *  launch). */
async function autoRecoverAll(
  entries: JournalEntry[],
  dirtyByUid?: ReadonlyMap<string, boolean>,
): Promise<void> {
  const host = getHost();
  // No dirty info (plain crash recovery) → treat everything as
  // dirty: the journal IS the unsaved content.
  const wasDirty = (uid: string): boolean => dirtyByUid?.get(uid) ?? true;
  // Mode-switch docs that were clean before the switch already
  // match their on-disk files — once reopened, their journals are
  // redundant. Dropping them keeps the store's journals-mean-
  // unsaved-work invariant: leftovers would resurface as bogus
  // recovery offers AND as stale extra docs on the next switch.
  const dropIfClean = async (uid: string): Promise<void> => {
    if (wasDirty(uid)) return;
    try {
      await host.deleteJournal(uid);
    } catch {
      /* best-effort */
    }
  };
  if (multiDocActive && multiDocOnRecoveredDoc) {
    for (const entry of entries) {
      try {
        // A recovered-draft mark rides the journal across the mode-switch
        // reload (the in-memory registry died with the old window) — without
        // this, toggling the workspace would strip the stale-overwrite guard
        // and unblock autosave for a draft that never had its guarded save.
        if (entry.recoveredFromSavedAt) {
          markRecoveredDraft(entry.uid, entry.recoveredFromSavedAt);
        }
        rememberJournaledBase(entry.handle, entry.diskBase);
        const parsed = parseNative(entry.bytes);
        await multiDocOnRecoveredDoc({
          uid: entry.uid,
          filename: entry.filename,
          handle: entry.handle,
          format: entry.format,
          docId: parsed.docId,
          doc: parsed.doc,
          threads: parsed.threads,
          dirty: wasDirty(entry.uid),
        });
        await dropIfClean(entry.uid);
        console.log(`[cardmirror] modeswitch: reopened "${entry.filename}" in a pane`);
      } catch (err) {
        console.warn(`Failed to auto-recover ${entry.uid}:`, err);
        showToast(`Couldn't reopen "${entry.filename}" — it may still be available from Recents.`);
      }
    }
    return;
  }
  // Single-doc: most-recent goes into THIS window; rest spawn new
  // windows on hosts that support it, else linger as journals.
  const sorted = [...entries].sort((a, b) =>
    (b.savedAt ?? '').localeCompare(a.savedAt ?? ''),
  );
  const winner = sorted[0];
  if (!winner) return;
  try {
    // Same mark carry-over as the pane path above.
    if (winner.recoveredFromSavedAt) {
      markRecoveredDraft(winner.uid, winner.recoveredFromSavedAt);
    }
    await applyRecovery(winner, { markDirty: wasDirty(winner.uid) });
    await dropIfClean(winner.uid);
    console.log(`[cardmirror] modeswitch: reopened "${winner.filename}" in this window`);
  } catch (err) {
    // One unreadable journal must not strand the rest — the spawn loop
    // below still reopens the other docs. The journal stays on disk.
    console.warn(`Failed to auto-recover ${winner.uid}:`, err);
    showToast(`Couldn't reopen "${winner.filename}" — it may still be available from Recents.`);
  }
  if (!host.canSpawnWindow) return;
  for (const entry of sorted.slice(1)) {
    try {
      await host.spawnWindow({
        filename: entry.filename,
        bytes: entry.bytes,
        // spawnWindow handoff carries a path string (Electron); a web handle
        // can't cross to a new window, so it coerces to null. (Web multi->single
        // never reaches here — reduceToFocused leaves only the focused doc.)
        handle: typeof entry.handle === 'string' ? entry.handle : null,
        format: entry.format,
        // Reuse the original uid so the spawned window's
        // journal continues to track the same logical doc.
        uid: entry.uid,
        markDirty: wasDirty(entry.uid),
        // The recovered-draft mark rides along so the stale-overwrite
        // guard survives the move to the new window.
        ...(entry.recoveredFromSavedAt
          ? { recoveredFromSavedAt: entry.recoveredFromSavedAt }
          : {}),
        ...(entry.diskBase ? { diskBase: entry.diskBase } : {}),
      });
      await dropIfClean(entry.uid);
      console.log(`[cardmirror] modeswitch: spawned a window for "${entry.filename}"`);
    } catch (err) {
      console.warn(`Failed to spawn window for recovered ${entry.uid}:`, err);
      showToast(`Couldn't reopen "${entry.filename}" — it may still be available from Recents.`);
    }
  }
}

/** Load a recovered journal entry into the single-doc editor (the
 *  recovered doc replaces the current one). Multi-doc routing
 *  happens inline in `runStartupRecovery` via the shell hook.
 *  `markDirty: false` is the mode-switch reopen of a doc that was
 *  clean before the switch — it mounts clean (its on-disk file
 *  already matches); everything else mounts dirty. */
async function applyRecovery(
  entry: JournalEntry,
  opts?: { markDirty?: boolean },
): Promise<void> {
  let parsed: ReturnType<typeof parseNative>;
  try {
    parsed = parseNative(entry.bytes);
  } catch (err) {
    console.warn(`Failed to parse recovery journal for ${entry.uid}:`, err);
    return;
  }
  mountView(parsed.doc, parsed.threads.length > 0 ? parsed.threads : undefined);
  singleDocHost.filename = entry.filename;
  // The journal's on-disk baseline rides into the path registration so
  // main can tell whether the file moved while the app was down.
  rememberJournaledBase(entry.handle, entry.diskBase);
  setCurrentDocHandle(entry.handle);
  singleDocHost.format = entry.format;
  // Restore the file's remembered autosave toggle (see the spawn path).
  // A recovered, not-yet-saved draft still cannot autosave until its
  // first manual save (autosaveBlockedForRecoveredDraft).
  settings.set('autosaveEnabled', isAutosaveOnForPath(entry.handle));
  // Reuse the original uid so a re-crash overwrites the same
  // journal slot (rather than accumulating new ones).
  singleDocHost.uid = entry.uid;
  // Restore the Learn doc id from the recovered bytes so flashcards
  // re-associate (and a never-saved doc's cards stay keyed to the
  // reused uid above). adoptDocId registers it when present.
  adoptDocId(parsed.docId, entry.filename, entry.handle, entry.format);
  // Crash recovery restores content that wasn't successfully saved
  // on the previous session, so it mounts dirty. A mode-switch
  // reopen of a pre-switch-clean doc mounts clean instead.
  if (opts?.markDirty === false) markCurrentDocClean();
  else markCurrentDocDirty();
  syncSingleDocSpeechRegistration();
  markNonPristineStarter();
  updateWindowTitle();
  // Recovering a draft into the editor dismisses the home overlay.
  homeScreen.hide();
}

// Wire a live zone's "Re-pick source" (from its glyph menu) to reopen the picker
// in re-pick mode for that zone — same deps as the insertLiveZone command, which
// live in this module.
setRePickOpener((targetView, pos, identity) => {
  quickCardSearchUI.open({
    view: targetView,
    runCommand: runRibbonCommandById,
    openFilePath: openFileByPath,
    transcludeMode: true,
    docPath: getViewDocPath(targetView),
    rePickTarget: { pos, identity },
  });
});

// Wire a live zone's "Open source file" to resolve its linked .cmir (safely, in
// the main process) and open it in the app.
setOpenSourceOpener((targetView, pos) => {
  const node = targetView.state.doc.nodeAt(pos);
  if (!node || node.type.name !== 'transclusion_ref') return;
  const sourceRef = String(node.attrs['source_ref'] ?? '');
  if (!sourceRef) {
    showToast('This live zone has no linked source.');
    return;
  }
  const electron = getElectronHost();
  const docPath = getViewDocPath(targetView);
  if (!electron || !docPath) {
    showToast('Save this document first, then open the source.');
    return;
  }
  const base = node.attrs['source_ref_base'] === 'root' ? 'root' : 'doc';
  const roots = (settings.get('fileSearchRoots') as string[] | undefined) ?? [];
  const sourceAbs = String(node.attrs['source_abs'] ?? '');
  void electron.resolveCmirPath(docPath, sourceRef, base, roots, sourceAbs).then((abs) => {
    if (!abs) {
      showToast('Source file not found.');
      return;
    }
    void openFileByPath(abs, abs.split(/[\\/]/).pop() ?? 'source.cmir');
  });
});
