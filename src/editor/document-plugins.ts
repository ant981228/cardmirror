/**
 * The DOCUMENT's plugins — the subset of the editor's plugin list that
 * a document needs when it lives apart from every window that shows it.
 *
 * `buildEditorPlugins` (index.ts) is one long list, most of it about a
 * window: keymaps, input rules, decorations, menus, the find bar. It
 * cannot be loaded without a page. This module is the part that is
 * about the document and nothing else, importable with no DOM:
 *
 *   - the undo history;
 *   - comment-thread state, and the guard that keeps thread ids unique;
 *   - AI edit locks;
 *   - every plugin that CORRECTS the document after a change: live-view
 *     derivation, the structural normalizers, the table fixer, the
 *     heading-id guard, the whole-paragraph cut, the empty-zone reaper.
 *
 * A document host in a background process runs exactly this list. The
 * windows showing the document run the full list (minus history) behind
 * a guard that refuses their own corrections, so every correction is
 * made once, here. The rule for what belongs: if a plugin's
 * `appendTransaction` can change the document, it is here; if it only
 * moves a selection or draws something, it stays with the window.
 *
 * Order matches `buildEditorPlugins` for the plugins both lists share
 * (ProseMirror restarts the append loop after each appended
 * transaction, so order decides which correction sees which).
 * tests/editor/document-plugins.test.ts checks the two lists agree.
 */

import type { Plugin } from 'prosemirror-state';
import { editorHistory } from './history-plugin.js';
import { commentsPlugin } from './comments-plugin.js';
import { commentClipboardPlugin } from './comment-clipboard.js';
import { commentGuardPlugin } from './comment-guard.js';
import { editCoordinatorPlugin } from './ai/edit-coordinator.js';
import { transclusionEmptyZoneReaper } from './transclusion-selection-guard.js';
import { makeSelfRefPlugin } from './self-transclusion-plugin.js';
import { wholeParagraphCutPlugin } from './whole-paragraph-delete.js';
import { containerIntegrityPlugin } from './container-integrity-plugin.js';
import { absorbPlugin } from './absorb-plugin.js';
import { citeClassifierPlugin } from './cite-classifier-plugin.js';
import { namedStyleNormalizerPlugin } from './named-style-normalizer-plugin.js';
import { tableEditingPlugin } from './table-plugins.js';
import { headingIdGuardPlugin } from './heading-id-guard.js';

export function buildDocumentPlugins(): Plugin[] {
  return [
    editorHistory(),
    commentsPlugin,
    // For its append step only: it adds a pasted comment's thread once
    // the pasted span is in the document. The threads reach this
    // process with the forwarded paste (comment-clipboard.ts,
    // `queueThreadAdds`).
    commentClipboardPlugin(),
    commentGuardPlugin(),
    editCoordinatorPlugin,
    transclusionEmptyZoneReaper,
    makeSelfRefPlugin(),
    wholeParagraphCutPlugin,
    containerIntegrityPlugin,
    absorbPlugin,
    citeClassifierPlugin,
    namedStyleNormalizerPlugin,
    tableEditingPlugin,
    headingIdGuardPlugin,
  ];
}

/** Names of the plugins a window must NOT let correct the document on
 *  its own — documentation for the guard, and the list the agreement
 *  test checks against `buildEditorPlugins`. */
export const DOCUMENT_CORRECTING_PLUGINS: readonly Plugin[] = [
  transclusionEmptyZoneReaper,
  wholeParagraphCutPlugin,
  containerIntegrityPlugin,
  absorbPlugin,
  citeClassifierPlugin,
  namedStyleNormalizerPlugin,
  tableEditingPlugin,
  headingIdGuardPlugin,
];
