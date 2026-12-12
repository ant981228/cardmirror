/**
 * Whether this window is a Downfile window: a normal single-document
 * editor for the user's copy, with the canon file shown read-only
 * beside it (downfile-window.ts). The main process puts the flag on
 * the URL so it can be read before anything else boots; it never
 * changes for the life of the window.
 */

import { showToast } from '../toast.js';

export const IS_DOWNFILE_WINDOW: boolean =
  typeof location !== 'undefined' && location.hash.replace(/^#/, '') === 'downfile';

/** In a Downfile window, say why `what` is unavailable and return true. */
export function refuseInDownfile(what: string): boolean {
  if (!IS_DOWNFILE_WINDOW) return false;
  showToast(`${what} isn't available in a Downfile window. Use a regular CardMirror window.`);
  return true;
}
