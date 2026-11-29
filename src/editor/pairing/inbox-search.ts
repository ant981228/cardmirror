/**
 * Searching and filtering received messages (the Inbox's search bar).
 *
 * Matching uses the same folding as the Find bar and the outline's
 * search (`normalizeForMatch`): case does not matter, curly and
 * straight quotes match each other, every dash matches a hyphen, and
 * `...` matches the ellipsis character.
 *
 * A message matches if the query appears in any of these, and it is
 * RANKED by the best place it appears:
 *
 *   1. its subject;
 *   2. its sender;
 *   3. its content — and within content, a heading first (a tag, a
 *      block title, the card's name), then a cite, then the body;
 *   4. the user's own tags and note on it.
 *
 * Inside one rank, newer messages come first. Inbox and Archive are
 * searched together; the caller shows the inbox's results first.
 *
 * Pure: no DOM, no store. The sender's display text is passed in
 * because resolving it depends on the user's contacts.
 */

import type { Node as PMNode } from 'prosemirror-model';
import { normalizeForMatch } from '../word-break.js';
import { TYPE_TO_LEVEL } from '../headings.js';
import { docFromSliceJson } from '../card-preview-modal.js';
import { parseRoomInvite } from './room-invite.js';
import { inviteRowLabel } from './receive-row.js';
import type { InboxItem } from './inbox-store.js';

/** Where a message matched, best first. */
export type MatchRank = 'subject' | 'sender' | 'heading' | 'cite' | 'body' | 'yours';
const RANK_ORDER: readonly MatchRank[] = ['subject', 'sender', 'heading', 'cite', 'body', 'yours'];

export interface InboxSearchHit {
  item: InboxItem;
  rank: MatchRank;
  /** The text around the match, for ranks where the row would not
   *  otherwise show why it matched (content, your tags and note). */
  snippet: { before: string; match: string; after: string } | null;
}

/** The search key for `text` (see the module comment). */
export function searchKey(text: string): string {
  return normalizeForMatch(text.toLowerCase()).text;
}

/** A card's content, split by how much a match there should count. */
export interface ContentText {
  headings: string[];
  cites: string[];
  body: string[];
}

/** A card's content never changes once received, so it is read once. */
const contentCache = new WeakMap<object, ContentText>();
const EMPTY_CONTENT: ContentText = { headings: [], cites: [], body: [] };

function contentOf(item: InboxItem): ContentText {
  const invite = parseRoomInvite(item);
  if (invite) return { headings: [inviteRowLabel(invite)], cites: [], body: [] };
  return sliceContentText(item.sliceJson);
}

/** The text of a stored slice (a received card, a quick card), split
 *  into headings, cites and body. Cached per slice object: stored
 *  content is replaced, never edited in place. */
export function sliceContentText(sliceJson: unknown): ContentText {
  const key = sliceJson;
  if (key && typeof key === 'object') {
    const cached = contentCache.get(key);
    if (cached) return cached;
  }
  let doc: PMNode;
  try {
    doc = docFromSliceJson(sliceJson);
  } catch {
    return EMPTY_CONTENT; // unreadable: it can still match by its name
  }
  const out: ContentText = { headings: [], cites: [], body: [] };
  doc.descendants((node) => {
    if (!node.isTextblock) return true;
    const text = node.textContent;
    if (!text.trim()) return false;
    const type = node.type.name;
    if (type in TYPE_TO_LEVEL) out.headings.push(text);
    else if (type === 'cite_paragraph') out.cites.push(text);
    else {
      out.body.push(text);
      // Cite-styled text inside an ordinary paragraph counts as a cite.
      let run = '';
      node.forEach((child) => {
        if (child.isText && child.marks.some((m) => m.type.name === 'cite_mark')) run += child.text ?? '';
        else if (run) {
          out.cites.push(run);
          run = '';
        }
      });
      if (run) out.cites.push(run);
    }
    return false;
  });
  if (key && typeof key === 'object') contentCache.set(key, out);
  return out;
}

const SNIPPET_BEFORE = 28;
const SNIPPET_AFTER = 60;

/** The first of `texts` containing `query` (a search key), with the
 *  text around the match cut out of the ORIGINAL string. */
export function findIn(texts: readonly string[], query: string): InboxSearchHit['snippet'] | undefined {
  for (const text of texts) {
    const lower = text.toLowerCase();
    const { text: key, map } = normalizeForMatch(lower);
    const at = key.indexOf(query);
    if (at < 0) continue;
    // Lower-casing changed the length (rare): offsets cannot be carried
    // back, so show the start of the text instead of a wrong slice.
    if (lower.length !== text.length) return { before: '', match: '', after: text.slice(0, SNIPPET_AFTER) };
    const from = map[at] ?? 0;
    const to = map[at + query.length] ?? text.length;
    const start = Math.max(0, from - SNIPPET_BEFORE);
    const end = Math.min(text.length, to + SNIPPET_AFTER);
    return {
      before: (start > 0 ? '…' : '') + text.slice(start, from),
      match: text.slice(from, to),
      after: text.slice(to, end) + (end < text.length ? '…' : ''),
    };
  }
  return undefined;
}

/** Messages matching `rawQuery`, best match first (see the module
 *  comment). An empty query matches nothing: the caller shows its
 *  ordinary lists instead. */
export function searchInbox(
  items: readonly InboxItem[],
  rawQuery: string,
  senderOf: (item: InboxItem) => string,
): InboxSearchHit[] {
  const query = searchKey(rawQuery.trim());
  if (!query) return [];
  const hits: InboxSearchHit[] = [];
  for (const item of items) {
    const content = contentOf(item);
    // The card's name is its first heading in all but name; it counts
    // as one whether or not the heading text survived as-is.
    const fields: Array<[MatchRank, string[], boolean]> = [
      ['subject', [item.subject ?? ''], false],
      ['sender', [senderOf(item)], false],
      ['heading', [item.label, ...content.headings], false],
      ['cite', content.cites, true],
      ['body', content.body, true],
      ['yours', [...(item.tags ?? []), item.note ?? ''], true],
    ];
    for (const [rank, texts, showSnippet] of fields) {
      const found = findIn(texts, query);
      if (found === undefined) continue;
      hits.push({ item, rank, snippet: showSnippet ? found : null });
      break;
    }
  }
  return hits.sort(
    (a, b) =>
      RANK_ORDER.indexOf(a.rank) - RANK_ORDER.indexOf(b.rank) || b.item.receivedAt - a.item.receivedAt,
  );
}

// ── Filters ───────────────────────────────────────────────────────────

/** How recent a message must be. */
export type RecencyFilter = 'any' | 'today' | 'week' | 'month';
export const RECENCY_LABEL: Record<RecencyFilter, string> = {
  any: 'Any time',
  today: 'Today',
  week: 'Last 7 days',
  month: 'Last 30 days',
};

export interface InboxFilter {
  /** Sender codes to keep; empty = everyone. */
  senders: string[];
  recency: RecencyFilter;
  /** Tags to keep (a message needs at least one of them); empty = any. */
  tags: string[];
}
export const NO_FILTER: InboxFilter = { senders: [], recency: 'any', tags: [] };

export function filterIsActive(filter: InboxFilter): boolean {
  return filter.senders.length > 0 || filter.recency !== 'any' || filter.tags.length > 0;
}

/** How many of the three kinds of filter are set. */
export function filterCount(filter: InboxFilter): number {
  return (filter.senders.length > 0 ? 1 : 0) + (filter.recency !== 'any' ? 1 : 0) + (filter.tags.length > 0 ? 1 : 0);
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function applyInboxFilter(items: readonly InboxItem[], filter: InboxFilter, now: number = Date.now()): InboxItem[] {
  if (!filterIsActive(filter)) return [...items];
  let since = 0;
  if (filter.recency === 'today') {
    const d = new Date(now);
    since = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  } else if (filter.recency === 'week') since = now - 7 * DAY_MS;
  else if (filter.recency === 'month') since = now - 30 * DAY_MS;
  const tagKeys = new Set(filter.tags.map((t) => t.toLowerCase()));
  return items.filter((item) => {
    if (filter.senders.length > 0 && !filter.senders.includes(item.senderCode)) return false;
    if (item.receivedAt < since) return false;
    if (tagKeys.size > 0 && !(item.tags ?? []).some((t) => tagKeys.has(t.toLowerCase()))) return false;
    return true;
  });
}
