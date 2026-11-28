/**
 * Serialize a document as its own WORKING FILE — what Save and autosave
 * write: everything in it, nothing filtered. (Exports made for someone
 * else — Send Doc, Read Doc, marked cards, frozen numbering — are a
 * different path, in the Save As flow.)
 */

import type { EditorState, Transaction } from 'prosemirror-state';
import { serializeNativeAsync, toDocx } from '../index.js';
import { newHeadingId } from '../schema/index.js';
import { gcOrphanThreads, getCommentsState } from './comments-plugin.js';
import { flattenSelfRefs } from './self-transclusion.js';

export interface WorkingCopyDocxOptions {
  /** The body font written as the docx default. */
  defaultFont: string;
  generator: { application: string; version: string };
}

export async function serializeWorkingCopy(
  view: { state: EditorState; dispatch: (tr: Transaction) => void },
  format: 'cmir' | 'docx',
  /** Stable doc identity to embed (`.cmir` field / `.docx` docProps);
   *  null writes none. */
  docId: string | null,
  docx: () => WorkingCopyDocxOptions,
): Promise<Uint8Array> {
  // Comment threads whose anchor is gone are dropped (parked, so an
  // undo that restores the anchor brings them back) before they can be
  // written into the file.
  gcOrphanThreads(view);
  const state = view.state;
  const threads = Array.from(getCommentsState(state).threads.values());
  const threadsOpt = threads.length > 0 ? { threads } : {};
  const idOpt = docId ? { docId } : {};
  if (format === 'cmir') {
    // Async gzip: the DEFLATE runs off the main thread, so a background
    // save doesn't stall typing. `.cmir` keeps intra-doc windows
    // (self_ref) as live references — the source is in the same file.
    return serializeNativeAsync(state.doc, { ...threadsOpt, ...idOpt });
  }
  // Word has no live-window concept: materialize each self_ref window
  // to real cards (resolved from the source, ids re-stamped).
  return toDocx(flattenSelfRefs(state.doc, newHeadingId), {
    ...threadsOpt,
    ...idOpt,
    ...docx(),
  });
}
