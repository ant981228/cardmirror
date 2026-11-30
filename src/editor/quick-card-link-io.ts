/**
 * Quick cards from a file, against the real disk: the reader the
 * resolver (quick-card-link.ts) uses, and the one call the rest of the
 * app makes to get a card's content — which also saves the card's
 * refreshed copy whenever the file had to be read.
 */

import { getElectronHost } from './host/index.js';
import { parseNative } from '../native/index.js';
import { fromDocx } from '../import/index.js';
import { quickCardsStore, type QuickCard } from './quick-cards-store.js';
import type { Node as PMNode } from 'prosemirror-model';
import { settings } from './settings.js';
import { chooseSourceRef, resolveHeadingIdAt } from './transclusion.js';
import { ensureHeadingAnchor } from '../anchor-docx.js';
import { confirmDialog } from './text-prompt.js';
import { RACY_WINDOW_MS, resolveQuickCard, type LinkFileReader, type ResolvedQuickCard } from './quick-card-link.js';

/** The desktop app's file reader; null where files cannot be read. */
export function quickCardFileReader(): LinkFileReader | null {
  const electron = getElectronHost();
  if (!electron) return null;
  return {
    stat: async (path) => {
      const st = await electron.statFile(path);
      return st ? { mtimeMs: st.mtimeMs, size: st.size } : null;
    },
    read: async (path) => {
      const file = await electron.readFileAtPath(path);
      if (!file) return null;
      const format = file.format ?? (path.toLowerCase().endsWith('.docx') ? 'docx' : 'cmir');
      return { bytes: file.bytes, format };
    },
    parse: async (bytes, format) => (format === 'docx' ? fromDocx(bytes) : parseNative(bytes).doc),
  };
}

/** A quick card's content as it should be inserted or shown right now.
 *  For a card from a file this checks the file first (see
 *  quick-card-link.ts), and when the file had changed, the card's
 *  stored copy is brought up to date in the library before returning. */
export async function currentQuickCardContent(card: QuickCard): Promise<ResolvedQuickCard> {
  const out = await resolveQuickCard(card, quickCardFileReader());
  const fresh = out.refreshed;
  if (fresh?.link && card.link) {
    // Save only when something changed: the content, the header it
    // follows, the file's time or size, or the stamp becoming one that
    // can be trusted. (A read that is "too soon after the edit" repeats
    // on every use until it is not; saving an identical card each time
    // would make every open window redraw for nothing.)
    const was = card.link.fileStamp;
    const now = fresh.link.fileStamp!;
    const trusted = (st: typeof was): boolean => !!st && st.readAt - st.mtimeMs >= RACY_WINDOW_MS;
    const changed =
      JSON.stringify(fresh.contentJson) !== JSON.stringify(card.contentJson) ||
      fresh.link.headingId !== card.link.headingId ||
      fresh.link.headingText !== card.link.headingText ||
      fresh.link.headingType !== card.link.headingType ||
      !was ||
      was.mtimeMs !== now.mtimeMs ||
      was.size !== now.size ||
      trusted(was) !== trusted(now);
    // Keep the card's place in "recently updated": this is the file
    // changing, not the user editing the card.
    if (changed) await quickCardsStore.upsert({ ...fresh, updatedAt: card.updatedAt });
  }
  return out;
}

// ── Word files: a bookmark at the header ──────────────────────────────

export type DocxAnchorResult =
  /** The header is bookmarked in the file: `headingId` is permanent. */
  | { anchored: true; headingId: string; wrote: boolean }
  /** No bookmark: the card will find the header by its text. */
  | { anchored: false; reason: 'declined' | 'unwritable' | 'untrackable' | 'unreadable' };

/**
 * Give a Word file's header a permanent id, the way a linked copy from a
 * Word file does: a small `pmd-heading` bookmark at that header. A raw
 * Word file has no stable header ids (each read invents new ones), so
 * without it a card could only find its header by TEXT — which breaks
 * when the header is renamed and is ambiguous when two headers read the
 * same. With the bookmark the card follows the header itself.
 *
 * `.cmir` files already carry permanent ids and are never touched.
 *
 * Writing the bookmark changes the user's file, so it asks first (the
 * same question the linked-copy flow asks). If the header is already
 * bookmarked nothing is written and nothing is asked.
 *
 * @param from      where the header's section starts in the palette's
 *                  parse of the file (positions are the same in every
 *                  parse of the same bytes; ids are not).
 * @param headingId the id the palette's parse gave the header — the id
 *                  the bookmark is written with.
 */
export async function ensureDocxHeaderBookmark(opts: {
  path: string;
  fileName: string;
  from: number;
  headingId: string;
  headingText: string;
}): Promise<DocxAnchorResult> {
  const electron = getElectronHost();
  if (!electron) return { anchored: false, reason: 'unwritable' };
  const roots = (settings.get('fileSearchRoots') as string[] | undefined) ?? [];
  // The write goes through the same guarded path as a linked copy's
  // (main resolves and validates the target itself); the file is named
  // relative to a search root, or to itself.
  const ref = chooseSourceRef(opts.path, opts.path, roots);
  if (!ref) return { anchored: false, reason: 'unwritable' };
  const file = await electron.readCmirFile(opts.path, ref.ref, ref.base, roots, opts.path).catch(() => null);
  if (!file) return { anchored: false, reason: 'unreadable' };
  // Re-read WITH provenance: which paragraph of the Word file is the header.
  const prov = new Map<string, number>();
  let freshDoc: PMNode;
  try {
    freshDoc = await fromDocx(file.bytes, prov);
  } catch {
    return { anchored: false, reason: 'unreadable' };
  }
  const freshId = resolveHeadingIdAt(freshDoc, opts.from);
  const srcPara = freshId ? prov.get(freshId) : undefined;
  if (srcPara == null) return { anchored: false, reason: 'untrackable' };
  const anchor = await ensureHeadingAnchor(file.bytes, srcPara, opts.headingId, opts.headingText);
  if (!anchor.ok) return { anchored: false, reason: 'untrackable' };
  if (!anchor.added) return { anchored: true, headingId: anchor.headingId, wrote: false };
  // confirmDialog, not showConfirm: this is asked from Manage Quick Cards
  // (Add from file…), and showConfirm's backdrop sits BELOW that window,
  // so the question was hidden behind it.
  const consented = await confirmDialog(
    'This writes a small bookmark at the header in the Word file, so the quick card keeps following ' +
      'that header even if it is renamed or another header has the same text. Nothing else in the file changes.\n\n' +
      'Without it, the quick card finds the header by its text.',
    { title: `Add a bookmark to “${opts.fileName}”?`, okLabel: 'Add bookmark', cancelLabel: 'Use text instead' },
  );
  if (!consented) return { anchored: false, reason: 'declined' };
  for (;;) {
    const written = await electron.writeSourceAnchor(opts.path, ref.ref, ref.base, roots, opts.path, anchor.bytes);
    if (written.ok) return { anchored: true, headingId: anchor.headingId, wrote: true };
    const retry = await confirmDialog(
      'Couldn’t write to the Word file — it may be read-only or open in Word. Close it there and retry?',
      { okLabel: 'Retry', cancelLabel: 'Use text instead' },
    );
    if (!retry) return { anchored: false, reason: 'unwritable' };
  }
}
