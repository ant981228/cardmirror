/**
 * Quick cards from a file.
 *
 * An ordinary quick card holds its own copy of some content. A quick
 * card FROM A FILE holds a pointer instead: "the header *X* in the file
 * *F*". Inserting it reads the file and inserts whatever is under that
 * header at that moment — the same thing the search palette does when
 * you dive into a file and pick a header, but remembered under a name
 * and tags. So a block can be kept and edited in an ordinary document,
 * and its quick card never needs updating.
 *
 * Finding the header: by its id (stable in `.cmir`); failing that, by
 * its text and kind, then by its text alone. A raw Word file gets new
 * ids on every read, so `.docx` links are always found by text.
 *
 * What is inserted is the header WITH its section (a tag with its whole
 * card), exactly as the palette's in-file insert takes it.
 *
 * SPEED, WITHOUT EVER BEING STALE. Reading and parsing a large file on
 * every insert would be slow, so the card keeps the copy it last read
 * together with the file's last-edited time and size at that read. On
 * insert the file is only asked for its time and size (cheap):
 *
 *   - unchanged → the stored copy is the file's content; use it;
 *   - changed in any way → read the file, take the header's section
 *     from it, store that as the new copy, and insert THAT.
 *
 * The copy is never used on trust alone. Two guards make "unchanged"
 * mean unchanged: size is compared as well as time, and a copy read
 * within two seconds of the file's own last edit is not trusted at all
 * (a second edit inside the same clock tick would carry the same
 * timestamp — the classic racy-timestamp case), so it is re-read.
 *
 * When the file or the header cannot be found, the card's last copy is
 * used and the caller is told why, so an insert in the middle of a
 * round still lands something — and is told it may be out of date.
 */

import type { Node as PMNode } from 'prosemirror-model';
import { Slice } from 'prosemirror-model';
import { collectHeadings, computeHeadingRange } from './headings.js';
import { flattenSelfRefsInSlice } from './self-transclusion.js';
import { newHeadingId } from '../schema/index.js';
import { checkedSliceFromJSON } from '../schema/slice-check.js';
import type { QuickCard, QuickCardLink } from './quick-cards-store.js';

/** Where a header is in a parsed file. */
export interface FoundHeading {
  id: string;
  text: string;
  type: string;
  /** The header with its section. */
  from: number;
  to: number;
}

/** The header a link points at, in `doc` — by id, else by text and
 *  kind, else by text. Null when the file no longer has it. */
export function findLinkedHeading(doc: PMNode, link: Pick<QuickCardLink, 'headingId' | 'headingText' | 'headingType'>): FoundHeading | null {
  const headings = collectHeadings(doc, { skipCite: true });
  const wanted = link.headingText.trim();
  const entry =
    (link.headingId ? headings.find((h) => h.id === link.headingId) : undefined) ??
    headings.find((h) => h.type === link.headingType && h.text.trim() === wanted) ??
    headings.find((h) => h.text.trim() === wanted);
  if (!entry) return null;
  const range = computeHeadingRange(doc, entry);
  if (!range) return null;
  return { id: entry.id ?? '', text: entry.text.trim(), type: entry.type, from: range.from, to: range.to };
}

/** The slice a found header inserts as (live views inside it are
 *  materialized: they are references into THAT file). */
export function sliceOfHeading(doc: PMNode, found: Pick<FoundHeading, 'from' | 'to'>): Slice {
  return flattenSelfRefsInSlice(doc.slice(found.from, found.to), doc, newHeadingId);
}

/** Make a link to the header whose section starts at `from` in `doc`
 *  (the palette's in-file row). Null when there is no header there. */
export function linkToHeadingAt(doc: PMNode, from: number, path: string, fileName: string): { link: QuickCardLink; found: FoundHeading } | null {
  const headings = collectHeadings(doc, { skipCite: true });
  for (const entry of headings) {
    const range = computeHeadingRange(doc, entry);
    if (!range || range.from !== from) continue;
    const found: FoundHeading = { id: entry.id ?? '', text: entry.text.trim(), type: entry.type, from: range.from, to: range.to };
    return { link: { path, fileName, headingId: found.id, headingText: found.text, headingType: found.type }, found };
  }
  return null;
}

export type LinkProblem = 'no-file-access' | 'file-missing' | 'unreadable' | 'heading-missing';

export function linkProblemMessage(problem: LinkProblem, link: QuickCardLink): string {
  switch (problem) {
    case 'no-file-access':
      return 'Quick cards from a file need the desktop app to read the file.';
    case 'file-missing':
      return `“${link.fileName}” is no longer at its location.`;
    case 'unreadable':
      return `“${link.fileName}” could not be read.`;
    case 'heading-missing':
      return `“${link.headingText}” is no longer in “${link.fileName}”.`;
  }
}

/** How a linked card's content was obtained. */
export interface ResolvedQuickCard {
  /** What to insert. Null only when there is nothing at all (no file
   *  and no usable saved copy). */
  slice: Slice | null;
  /** True when it came from the file just now. */
  live: boolean;
  /** Why it did not, when `live` is false for a linked card. */
  problem: LinkProblem | null;
  /** The header as found, when the file was read. */
  found: FoundHeading | null;
  /** The card with its stored copy brought up to date, when the file
   *  was read: the caller saves it, so the next insert can use the
   *  copy if the file has not changed again. */
  refreshed: QuickCard | null;
}

/** A file's last-edited time and size. */
export interface FileStamp {
  mtimeMs: number;
  size: number;
}

/** A read made within this long of the file's own last edit is not
 *  trusted as a cache (see the module comment). */
export const RACY_WINDOW_MS = 2000;

/** Whether the card's stored copy is exactly what the file holds now,
 *  judged from the file's current time and size alone. */
export function storedCopyIsCurrent(link: QuickCardLink, now: FileStamp): boolean {
  const then = link.fileStamp;
  if (!then) return false;
  if (then.mtimeMs !== now.mtimeMs || then.size !== now.size) return false;
  // Read too soon after the edit it saw: a later edit could share the
  // timestamp. Not trusted.
  return then.readAt - then.mtimeMs >= RACY_WINDOW_MS;
}

export interface LinkFileReader {
  /** The file's last-edited time and size, or null when it is not there. */
  stat(path: string): Promise<FileStamp | null>;
  /** The file's bytes, or null when it is not there. */
  read(path: string): Promise<{ bytes: Uint8Array; format: 'cmir' | 'docx' } | null>;
  parse(bytes: Uint8Array, format: 'cmir' | 'docx'): Promise<PMNode>;
}

function savedCopy(card: QuickCard): Slice | null {
  try {
    return checkedSliceFromJSON(card.contentJson);
  } catch {
    return null;
  }
}

/** The content a quick card inserts. An ordinary card: its own content.
 *  A card from a file: the header's section as the file has it NOW —
 *  from the stored copy when the file has not changed since that copy
 *  was read, otherwise from the file (see the module comment) — falling
 *  back to the last copy, with the reason, when the file or header
 *  cannot be found. `reader` is null where files cannot be read (the
 *  web). */
export async function resolveQuickCard(
  card: QuickCard,
  reader: LinkFileReader | null,
  clock: () => number = Date.now,
): Promise<ResolvedQuickCard> {
  const none = { found: null, refreshed: null };
  if (!card.link) return { slice: savedCopy(card), live: false, problem: null, ...none };
  const link = card.link;
  const fallback = (problem: LinkProblem): ResolvedQuickCard => ({ slice: savedCopy(card), live: false, problem, ...none });
  if (!reader) return fallback('no-file-access');
  let stamp: FileStamp | null;
  try {
    stamp = await reader.stat(link.path);
  } catch {
    return fallback('file-missing');
  }
  if (!stamp) return fallback('file-missing');
  if (storedCopyIsCurrent(link, stamp)) {
    const copy = savedCopy(card);
    // A copy that cannot be rebuilt is not a cache: read the file.
    if (copy) return { slice: copy, live: true, problem: null, ...none };
  }
  let file: Awaited<ReturnType<LinkFileReader['read']>>;
  try {
    file = await reader.read(link.path);
  } catch {
    return fallback('file-missing');
  }
  if (!file) return fallback('file-missing');
  const readAt = clock();
  let doc: PMNode;
  try {
    doc = await reader.parse(file.bytes, file.format);
  } catch {
    return fallback('unreadable');
  }
  const found = findLinkedHeading(doc, link);
  if (!found) return fallback('heading-missing');
  const slice = sliceOfHeading(doc, found);
  // The file may have been edited between the stat and the read: stamp
  // the copy with the EARLIER state, so a difference shows next time.
  const refreshed: QuickCard = {
    ...card,
    contentJson: slice.toJSON(),
    textLower: slice.content.textBetween(0, slice.content.size, '\n', '\n').toLowerCase(),
    link: {
      ...link,
      // Follow the header: its id (stable from now on) and its current text.
      headingId: found.id || link.headingId,
      headingText: found.text || link.headingText,
      headingType: found.type,
      fileStamp: { mtimeMs: stamp.mtimeMs, size: stamp.size, readAt },
    },
  };
  return { slice, live: true, problem: null, found, refreshed };
}
