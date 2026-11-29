/**
 * Shared thematic grouping of `RibbonCommandId`s — single source of
 * truth for both the Keyboard Shortcuts reference modal
 * (`reference-ui.ts`) and the Settings → Keybindings editor
 * (`keybindings-editor.ts`), so users see the same taxonomy in both.
 *
 * Every `RibbonCommandId` must appear in exactly one group; the
 * module-load assertion at the bottom enforces this.
 */

import { RIBBON_COMMAND_IDS, type RibbonCommandId } from './ribbon-commands.js';
import { WINDOW_PLACE_COMMAND_IDS } from './window-placement-commands.js';

export interface RibbonGroup {
  title: string;
  commands: RibbonCommandId[];
}

export const RIBBON_GROUPS: RibbonGroup[] = [
  {
    title: 'File',
    commands: ['newDocument', 'newWindow', 'openFile', 'save', 'saveAs', 'saveSendDoc', 'saveReadDoc', 'saveMarkedCards', 'saveStarredDoc', 'printDocument', 'toggleAutosave', 'openContainingFolder', 'reloadFromDisk', 'saveWorkspace', 'reopenWorkspace', 'goHome'],
  },
  {
    title: 'Speech',
    commands: [
      'newSpeechDocument',
      'markActiveAsSpeech',
      'sendToSpeechAtCursor',
      'sendToSpeechAtEnd',
      'selectSpeechDoc', 'arrangeWindows',
    ],
  },
  {
    title: 'Dropzone / Send and Receive Cards',
    commands: [
      'sendToDropzone',
      'sendToStarred',
      'sendToRecipient',
      'insertReceivedAtCursor',
      'insertReceivedAtEnd', 'previewReceived', 'openInbox', 'openArchive',
    ],
  },
  {
    title: 'Collaboration',
    commands: [
      'collabStartSession',
      'collabJoinSession',
      'collabCopyShareCode',
      'collabCopyInviteLink',
      'collabCopyViewCode',
      'collabCopyViewLink',
      'collabInviteStarred',
      'collabEndSession',
      'recoverPreviousVersion',
    ],
  },
  {
    title: 'Quick Cards',
    commands: ['addQuickCard', 'addQuickCardFromFile', 'manageQuickCards'],
  },
  {
    title: 'Structural styles',
    commands: ['setPocket', 'setHat', 'setBlock', 'setTag', 'setAnalytic', 'setUndertag'],
  },
  {
    title: 'Numbering',
    commands: ['toggleNumberRole', 'toggleSubRole', 'toggleNumRestart'],
  },
  {
    title: 'Character styles',
    commands: [
      'applyCite',
      'applyUnderline',
      'toggleUnderlineTyping',
      'applyEmphasis',
      'applyEmphasisAndShading',
      'emphasizeAcronym',
      'removeEmphasis',
      'applyHighlight',
      'applyHighlightWhite',
      'highlightAcronym',
      'underlineAcronym',
      'applyShading',
      'applyFontColor',
    ],
  },
  {
    title: 'Inline formatting',
    commands: [
      'toggleBold',
      'toggleItalic',
      'toggleStrikethrough',
      'toggleSuperscript',
      'toggleSubscript',
      'adjustFontSizeUp',
      'adjustFontSizeDown',
      'toggleLink',
    ],
  },
  {
    title: 'Condense',
    commands: [
      'condenseDefault',
      'condenseNoIntegrity',
      'condenseNoIntegrityWithPilcrows',
      'condenseWithWarning',
      'condenseAndShrink',
      'shrinkToSize',
      'uncondense',
      'toggleCase',
      'toggleParagraphIntegrity',
    ],
  },
  {
    title: 'Editing utilities',
    commands: [
      'undo',
      'redo',
      'pasteAsText',
      'pasteCondensed',
      'clearToNormal',
      'shrink',
      'smartShrink',
      'shrinkAll',
      'regrow',
      'copyPreviousCite',
      'extractCard',
      'convertCardsToReadMode',
      'createReference',
      'extractUndertag',
      'insertImage',
      'insertFootnote',
      'insertLiveZone',
      'insertSelfLiveZone',
      'insertInDocCopy',
      'refreshLiveZone',
      'refreshAllLiveZones',
      'checkLiveZoneSources',
      'detachLiveZone',
      'selectCurrentHeading',
      'deleteCurrentHeading',
      'copyCurrentHeading',
      'copyCardsWithMatchingCite',
      'moveContainerUp',
      'moveContainerDown',
      'flipQuoteDirection',
    ],
  },
  {
    title: 'Highlight tools',
    commands: [
      'standardizeHighlight',
      'standardizeShading',
      'standardizeHighlightExcept',
      'standardizeShadingExcept',
      'highlightToShading',
      'shadingToHighlight',
      'lockHighlighting',
      'unhighlightCard',
      'rehighlightCard',
      'togglePaintbrushHighlight',
      'togglePaintbrushShading',
    ],
  },
  {
    title: 'Color pickers & menus',
    commands: [
      'openHighlightPicker',
      'openShadingPicker',
      'openFontColorPicker',
      'openFontSizePicker',
      'resetDefaultColors',
      'openDocToolsMenu',
      'openCardToolsMenu',
      'openTableMenu',
    ],
  },
  {
    title: 'Find',
    commands: ['openFind', 'openFindReplace', 'openFindByProximity'],
  },
  {
    // The command palette searches everything — cards, dropzone,
    // commands, settings, and files — so it lives in its own group
    // rather than under Quick Cards.
    title: 'Search',
    commands: ['openQuickCardSearch', 'refreshFileSearchIndex'],
  },
  {
    title: 'View',
    commands: [
      'toggleReadMode',
      'toggleAutoScroll',
      'toggleReaderView',
      'toggleNavPane',
      'setNavDepth1',
      'setNavDepth2',
      'setNavDepth3',
      'setNavDepth4',

      'alphabetizeSelectedHeadings',


      'aiCitePromptDefault',


      'aiCitePromptPreset1',


      'aiCitePromptPreset2',


      'aiCitePromptPreset3',


      'aiCitePromptPreset4',


      'aiCitePromptPreset5',


      'aiCitePromptPreset6',


      'aiCitePromptPreset7',


      'aiCitePromptPreset8',


      'aiCitePromptPreset9',


      'aiCitePromptPreset10',
      'toggleMorphMode',
      'wordCountSelection',
      'openSettings',
      'cycleTheme',
      'openShortcutsReference',
      'startUiTour',
    ],
  },
  {
    // The OS window itself: minimize, switch, and the Move / Snap set
    // (no ribbon buttons, no default keys — palette, keybindings
    // editor, custom buttons and voice reach them).
    title: 'Window',
    commands: ['minimizeWindow', 'switchWindow', ...WINDOW_PLACE_COMMAND_IDS],
  },
  {
    title: 'Timer',
    commands: [
      'timerToggleVisible',
      'timerStartPause',
      'timerPreset1',
      'timerPreset2',
      'timerPreset3',
      'timerStartAffPrep',
      'timerStartNegPrep',
      'timerReset',
      'cycleTimerPreset',
    ],
  },
  {
    title: 'Zoom & scale',
    commands: [
      'zoomIn',
      'zoomOut',
      'zoomReset',
      'chromeScaleUp',
      'chromeScaleDown',
      'chromeScaleReset',
    ],
  },
  {
    title: 'Diagnostics',
    commands: ['openDevConsole', 'openJournalsFolder', 'showPerformanceStats'],
  },
  {
    title: 'Comments',
    commands: ['toggleCommentsVisible', 'addCommentToSelection', 'addNoteToSelection'],
  },
  {
    title: 'Multi-pane workspace',
    commands: [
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
    ],
  },
  {
    title: 'AI',
    commands: [
      'aiAskAboutSelection',
      'aiCreateCite',
      'reformatAllCites',
      'translate',
      'repairText',
      'repairFormatting',
      'aiCrossEx',
      'aiCredibility',
    ],
  },
  {
    title: 'Flow',
    commands: [
      'sendToFlowColumn',
      'sendToFlowCell',
      'sendHeadingsToFlowColumn',
      'sendHeadingsToFlowCell',
      'pullFromFlow',
      'createFlow',
      'startFlowHost',
    ],
  },
  {
    title: 'Voice',
    commands: ['toggleVoice', 'calibrateVoice'],
  },
  {
    title: 'Card cutter',
    commands: ['openCardCutter', 'addCutterContext', 'openCutterGuidance'],
  },
  {
    title: 'Reading',
    commands: ['toggleReadingMarker', 'markCards'],
  },
  {
    title: 'Learn',
    commands: ['createFlashcard', 'manageFlashcards'],
  },
  {
    title: 'Select',
    commands: ['selectSimilar'],
  },
  {
    title: 'Navigate',
    commands: [
      'nextPocket',
      'prevPocket',
      'nextHat',
      'prevHat',
      'nextBlock',
      'prevBlock',
      'nextTag',
      'prevTag',
    ],
  },
  {
    title: 'Cleanup',
    commands: [
      'convertAnalyticsToTags',
      'convertCitedAnalyticsToTags',
      'fixFormattingGaps',
      'repairParagraphIntegrity',
      'removeHyperlinks',
      'linkUrls',
    ],
  },
  {
    title: 'Table',
    commands: [
      'insertTable',
      'addRowBefore',
      'addRowAfter',
      'addColumnBefore',
      'addColumnAfter',
      'deleteTableRow',
      'deleteTableColumn',
      'mergeTableCells',
      'splitTableCell',
      'deleteTable',
    ],
  },
];

// Drift guard: throws at module load when a registry command is
// uncategorized, duplicated, or unknown — fail loud instead of
// silently dropping rows from the cheat sheet and rebinding editor.
(function assertGroupsCoverRegistry(): void {
  const placed = new Set<string>();
  const duplicates: string[] = [];
  for (const group of RIBBON_GROUPS) {
    for (const id of group.commands) {
      if (placed.has(id)) duplicates.push(id);
      placed.add(id);
    }
  }
  const missing = RIBBON_COMMAND_IDS.filter((id) => !placed.has(id));
  const extra = [...placed].filter(
    (id) => !(RIBBON_COMMAND_IDS as readonly string[]).includes(id),
  );
  const problems: string[] = [];
  if (missing.length > 0) {
    problems.push(`missing from RIBBON_GROUPS: ${missing.join(', ')}`);
  }
  if (extra.length > 0) {
    problems.push(`in RIBBON_GROUPS but not in RIBBON_COMMAND_IDS: ${extra.join(', ')}`);
  }
  if (duplicates.length > 0) {
    problems.push(`appear in multiple groups: ${duplicates.join(', ')}`);
  }
  if (problems.length > 0) {
    throw new Error(
      `ribbon-groups RIBBON_GROUPS / RIBBON_COMMAND_IDS mismatch:\n  - ${problems.join('\n  - ')}`,
    );
  }
})();
