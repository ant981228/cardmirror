/**
 * Read-aloud word counting.
 *
 * The "read-aloud" predicate, split into the two speeds a reader
 * actually has (2026-07-29):
 *   - `other` — the structural read:
 *       · All text inside a `tag` paragraph, except words un-bolded
 *         there (`bold_off`): those aren't spoken
 *       · All text inside an `analytic` paragraph
 *       · All text inside a `pocket`, `hat` or `block` heading (the
 *         speaker says the titles; added 2026-10-19)
 *       · Text carrying the `cite_mark` mark (typically inside
 *         `cite_paragraph`)
 *       (Highlighted text inside a cite counts as `body`,
 *        not `other` — see readAloudBucket.)
 *   - `body` — the highlighted read:
 *       · Text in body-level paragraphs (`card_body` / `paragraph` /
 *         `undertag`) iff carrying the `highlight` mark (shading or not)
 *
 * Shading (the D2D2D2 / C0C0C0 grey "protected highlight" from Lock
 * Highlighting, Highlight to Background and Create Reference) is a
 * background only: grey text with NO highlight over it is not read. A real
 * highlight over shaded text DOES count (lock a card to grey, then highlight
 * what you will read), so the highlight alone decides.
 *
 * A word is counted once even when a formatting change falls inside it
 * (an underline ending mid-word, a highlight colour changing, a word half
 * cite-styled): the pieces are separate text runs, but when both are read
 * aloud they are one spoken word. It is counted in the first piece's
 * bucket. A piece that is not read aloud breaks the join, so partial-word
 * highlighting (`*U*nited *S*tates`) still counts each highlighted
 * fragment; so do block boundaries and hard breaks.
 *
 * Readers (settings `ReaderConfig`) carry a required `wpm` and an
 * optional `tagWpm`: with `tagWpm` set, `body` words read at `wpm` and
 * `other` words at `tagWpm`; left blank, `wpm` covers everything —
 * which reproduces the old single-rate arithmetic exactly.
 */

import type { Node as PMNode } from 'prosemirror-model';
import { isBlankHighlightColor } from '../schema/marks.js';

/** Read-aloud words split by which speed they're read at. */
export interface ReadAloudCounts {
  /** Highlighted body-paragraph words — read at `wpm`. */
  body: number;
  /** Tag + analytic + cite words — read at `tagWpm` when set. */
  other: number;
}

/** The reader shape the time math needs (a subset of settings'
 *  ReaderConfig). `tagWpm` absent/invalid → `wpm` covers everything.
 *  `layWpm` is the optional flat lay-speaking rate, used only when a
 *  caller explicitly asks for the lay time (see `readTimeSeconds`). */
export interface ReaderRates {
  wpm: number;
  tagWpm?: number;
  layWpm?: number;
  /** Lay rate for tags/analytics/cites; absent → `layWpm` covers all. */
  layTagWpm?: number;
}

/**
 * Count read-aloud words in [from, to), split into body vs
 * tag/analytic/cite. When `from`/`to` are omitted, counts the whole doc.
 */
export function countReadAloudSplit(doc: PMNode, from?: number, to?: number): ReadAloudCounts {
  if (from === undefined && to === undefined) return countWholeDoc(doc);
  return countRange(doc, from ?? 0, to ?? doc.content.size);
}

/** Per-top-level-child counts. PM nodes are immutable and an edit
 *  reuses every untouched child, so a whole-doc recount after a
 *  keystroke re-walks only the edited child (~40ms -> <1ms on a
 *  25M-character file). */
const childCounts = new WeakMap<PMNode, ReadAloudCounts>();

function countWholeDoc(doc: PMNode): ReadAloudCounts {
  // A textblock's children are text runs whose bucket depends on this
  // node, so count it directly (also covers callers passing one child).
  if (doc.inlineContent) return countRange(doc, 0, doc.content.size);
  const counts: ReadAloudCounts = { body: 0, other: 0 };
  doc.forEach((child) => {
    let c = childCounts.get(child);
    if (!c) {
      c = countRange(child, 0, child.content.size);
      childCounts.set(child, c);
    }
    counts.body += c.body;
    counts.other += c.other;
  });
  return counts;
}

function countRange(doc: PMNode, lo: number, hi: number): ReadAloudCounts {
  const counts: ReadAloudCounts = { body: 0, other: 0 };
  if (lo >= hi) return counts;
  // A formatting change inside a word splits it across two text runs;
  // when both pieces are read aloud it is still one word. Track whether
  // the previous run was counted and whether it ended mid-word. An
  // unread run in between clears that, so in "*U*nited *S*tates" (only
  // U and S highlighted) U and S still count as two words.
  let prevCounted = false;
  let prevEndsMidWord = false;
  doc.nodesBetween(lo, hi, (node, pos, parent) => {
    if (!node.isText) {
      prevCounted = false; // new block, hard break, etc.: words never join across it
      return true;
    }
    if (!parent) return false;
    const bucket = readAloudBucket(node, parent);
    if (!bucket) {
      prevCounted = false; // an unread piece breaks any word join
      return false;
    }
    const text = node.text ?? '';
    // Slice the text to the [lo, hi] window.
    const start = Math.max(0, lo - pos);
    const end = Math.min(text.length, hi - pos);
    if (end <= start) return false;
    const slice = text.slice(start, end);
    const words = countWords(slice);
    // Continuing the previous run's word: that word is already counted there.
    const continuesWord = prevCounted && prevEndsMidWord && !/^\s/.test(slice);
    counts[bucket] += continuesWord && words > 0 ? words - 1 : words;
    prevCounted = words > 0;
    prevEndsMidWord = !/\s$/.test(slice);
    return false;
  });
  return counts;
}

/** Total read-aloud words in [from, to) — the display number. */
export function countReadAloudWords(doc: PMNode, from?: number, to?: number): number {
  return totalWords(countReadAloudSplit(doc, from, to));
}

export function totalWords(counts: ReadAloudCounts): number {
  return counts.body + counts.other;
}

/** Count structural cards intersecting [from, to). When the range is
 * omitted, count every card in the document. */
export function countCards(doc: PMNode, from?: number, to?: number): number {
  const lo = from ?? 0;
  const hi = to ?? doc.content.size;
  if (lo >= hi) return 0;
  let cards = 0;
  doc.nodesBetween(lo, hi, (node) => {
    if (node.type.name !== 'card') return true;
    cards++;
    return false;
  });
  return cards;
}

function readAloudBucket(node: PMNode, parent: PMNode): 'body' | 'other' | null {
  const parentType = parent.type.name;
  // A tagline is read in bold: a stretch the author un-bolded inside it ("and
  // existential" in a tag whose other words are bold) is left out of the
  // delivery, so it isn't timed.
  if (parentType === 'tag' && node.marks.some((m) => m.type.name === 'bold_off')) return null;
  // Headings are read aloud too (the speaker says the pocket, hat and block
  // titles), at the structural read speed like tags.
  if (
    parentType === 'tag' ||
    parentType === 'analytic' ||
    parentType === 'pocket' ||
    parentType === 'hat' ||
    parentType === 'block'
  ) {
    return 'other';
  }
  if (parentType === 'cite_paragraph') {
    // Highlighted text in a cite reads at BODY speed —
    // it's evidence the reader delivers in full, and read mode shows
    // it (underline/emphasis exclude cite_mark in the schema, so such
    // runs can never carry the cite style). Cite-styled runs stay at
    // tag speed; unmarked filler isn't read at all.
    const hasHighlight = node.marks.some(
      (m) => m.type.name === 'highlight' && !isBlankHighlightColor(m.attrs['color']),
    );
    if (hasHighlight) return 'body';
    return node.marks.some((m) => m.type.name === 'cite_mark') ? 'other' : null;
  }
  if (node.marks.some((m) => m.type.name === 'cite_mark')) return 'other';
  if (parentType === 'card_body' || parentType === 'paragraph' || parentType === 'undertag') {
    const hasHighlight = node.marks.some(
      (m) => m.type.name === 'highlight' && !isBlankHighlightColor(m.attrs['color']),
    );
    return hasHighlight ? 'body' : null;
  }
  return null;
}

function countWords(s: string): number {
  const trimmed = s.trim();
  if (trimmed.length === 0) return 0;
  return trimmed.split(/\s+/).length;
}

/** Seconds a reader needs for the split counts: body at `wpm`, the
 *  structural read at `tagWpm` when set (blank → everything at `wpm`).
 *  Null when no usable rate exists.
 *
 *  With `useLay` true, this ignores `wpm`/`tagWpm` entirely and uses the
 *  lay rates instead: `layWpm` for the body and `layTagWpm` for the
 *  structural read (blank → `layWpm` covers everything). Null when the reader has no usable `layWpm` — callers
 *  must NOT fall back to the flow rate in lay mode, or an unconfigured
 *  reader would silently keep showing their flow time while everyone
 *  else's numbers move, reading as a bug rather than "not set up yet". */
export function readTimeSeconds(
  counts: ReadAloudCounts,
  reader: ReaderRates,
  useLay = false,
): number | null {
  if (useLay) {
    if (!Number.isFinite(reader.layWpm) || (reader.layWpm as number) <= 0) return null;
    const lay = reader.layWpm as number;
    const layOther =
      reader.layTagWpm != null && Number.isFinite(reader.layTagWpm) && reader.layTagWpm > 0
        ? reader.layTagWpm
        : lay;
    return (counts.body / lay + counts.other / layOther) * 60;
  }
  if (!Number.isFinite(reader.wpm) || reader.wpm <= 0) return null;
  const otherRate =
    reader.tagWpm != null && Number.isFinite(reader.tagWpm) && reader.tagWpm > 0
      ? reader.tagWpm
      : reader.wpm;
  return (counts.body / reader.wpm + counts.other / otherRate) * 60;
}

/** Format a reader's time over split counts as "M:SS" — or their lay
 *  time when `useLay` is true (see `readTimeSeconds`). */
export function formatReadTimeFor(counts: ReadAloudCounts, reader: ReaderRates, useLay = false): string {
  const seconds = readTimeSeconds(counts, reader, useLay);
  return seconds === null ? '—' : formatSeconds(seconds);
}

/** Format reading time as "M:SS" given a word count and a single WPM
 *  rate — for callers that only have a total (no body/structure split). */
export function formatReadTime(words: number, wpm: number): string {
  if (wpm <= 0) return '—';
  return formatSeconds((words / wpm) * 60);
}

function formatSeconds(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Format a number with thousands separators ("1,024"). */
export function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}
