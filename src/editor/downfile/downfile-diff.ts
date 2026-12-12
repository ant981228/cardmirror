/**
 * Downfile comparison: what a canon file ("from") has that your copy
 * ("to") does not, and the other way round, by structure rather than
 * by line.
 *
 * Both documents are read as the sequence of their top-level nodes:
 * heading lines (pocket / hat / block), cards, analytics, and loose
 * paragraphs or tables. Empty paragraphs are skipped. Items are paired
 *   1. by permanent id (a `.cmir` copy of the canon keeps its ids);
 *   2. by tag and cite text (a `.docx` has no permanent ids);
 *   3. by cite and body text (a retagged card);
 *   4. by whole text.
 * Equal keys pair in document order, so duplicates line up first with
 * first. Nothing is paired on a guess: an item with no exact key match
 * is simply unpaired.
 *
 * From the pairing:
 *   - `added`    a run of canon items with no partner;
 *   - `removed`  a run of your items with no partner ("only in your
 *                copy" — never part of any accept-all);
 *   - `changed`  a pair whose words differ;
 *   - `format`   a pair with the same words and different formatting;
 *   - `moved`    a run of pairs out of order relative to the longest
 *                run of pairs that are in the same order in both.
 * A pair can be both moved and changed; those are two changes.
 *
 * This is a two-way compare with no memory of an earlier sync, by
 * design: it cannot tell "the canon added this" from "you deleted
 * it", and a change left alone shows again next time.
 */

import type { Node as PMNode } from 'prosemirror-model';

export type DiffItemKind = 'pocket' | 'hat' | 'block' | 'card' | 'analytic' | 'loose';

export interface DiffItem {
  /** Index among the document's top-level children. */
  child: number;
  /** Position before the node, and after it. */
  pos: number;
  end: number;
  kind: DiffItemKind;
  /** Outline depth: pocket 1, hat 2, block 3, everything else 4. */
  level: number;
  id: string | null;
  /** The heading or tag line, as written (for labels). */
  title: string;
  titleKey: string;
  citeKey: string;
  bodyKey: string;
  /** Every word in the item. */
  textKey: string;
  /** A fingerprint of the item's formatting. */
  format: string;
}

export type DownfileChangeKind = 'added' | 'removed' | 'changed' | 'format' | 'moved';

export interface DownfileChange {
  kind: DownfileChangeKind;
  /** Stable across recomputes while the content it describes is the same. */
  key: string;
  /** Canon items involved (indexes into `from`), in order. */
  from: number[];
  /** Your items involved (indexes into `to`), in order. */
  to: number[];
  /** For `added` and `moved`: the item of YOURS to place the content
   *  after; -1 for the start of the document. */
  after: number;
  /** A short label: the first item's title. */
  label: string;
  /** How many items the change covers. */
  count: number;
}

export interface DownfileDiff {
  from: DiffItem[];
  to: DiffItem[];
  /** For each canon item, its partner's index in `to`, or -1. */
  partnerOfFrom: number[];
  /** For each of your items, its partner's index in `from`, or -1. */
  partnerOfTo: number[];
  changes: DownfileChange[];
}

const LEVEL: Record<string, number> = { pocket: 1, hat: 2, block: 3 };
const FORMAT_MARKS = new Set([
  'underline_mark',
  'underline_direct',
  'emphasis_mark',
  'cite_mark',
  'highlight',
  'shading',
  'font_size',
  'font_color',
  'bold',
  'italic',
  'strike',
]);

/** Words only: one space between them, curly quotes folded, case kept. */
export function normalizeText(text: string): string {
  return text
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function hash(text: string): string {
  // FNV-1a over UTF-16 units, as two 32-bit halves: enough to tell
  // items apart, cheap enough to run over a tournament canon.
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ (c + i), 0x85ebca6b);
  }
  return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}${text.length.toString(36)}`;
}

function formatFingerprint(node: PMNode): string {
  const parts: string[] = [];
  node.descendants((child) => {
    if (!child.isText) return true;
    const marks = child.marks
      .filter((m) => FORMAT_MARKS.has(m.type.name))
      .map((m) => {
        const attrs = m.attrs as Record<string, unknown>;
        const keys = Object.keys(attrs);
        return keys.length ? `${m.type.name}:${keys.map((k) => String(attrs[k])).join(',')}` : m.type.name;
      })
      .sort()
      .join('+');
    // Whitespace is not formatting worth reporting.
    const len = (child.text ?? '').replace(/\s+/g, '').length;
    if (len) parts.push(`${marks}#${len}`);
    return true;
  });
  // Adjacent runs with the same marks are one run however they were split.
  const merged: string[] = [];
  for (const p of parts) {
    const [marks, len] = p.split('#') as [string, string];
    const last = merged[merged.length - 1];
    if (last && last.startsWith(`${marks}#`)) merged[merged.length - 1] = `${marks}#${Number(last.split('#')[1]) + Number(len)}`;
    else merged.push(p);
  }
  return hash(merged.join('|'));
}

function firstId(node: PMNode): string | null {
  const own = (node.attrs as { id?: unknown }).id;
  if (typeof own === 'string' && own) return own;
  const first = node.firstChild;
  const inner = first ? (first.attrs as { id?: unknown }).id : null;
  return typeof inner === 'string' && inner ? inner : null;
}

/** The document's items, in order. Empty paragraphs are not items. */
export function extractItems(doc: PMNode): DiffItem[] {
  const out: DiffItem[] = [];
  let pos = 0;
  for (let i = 0; i < doc.childCount; i++) {
    const node = doc.child(i);
    const start = pos;
    pos += node.nodeSize;
    const name = node.type.name;
    const kind: DiffItemKind =
      name === 'pocket' || name === 'hat' || name === 'block'
        ? name
        : name === 'card'
          ? 'card'
          : name === 'analytic_unit'
            ? 'analytic'
            : 'loose';
    let title = '';
    let cite = '';
    let body = '';
    if (kind === 'card' || kind === 'analytic') {
      node.forEach((child, _o, index) => {
        const text = child.textContent;
        if (index === 0) title = text;
        else if (child.type.name === 'cite_paragraph') cite += ` ${text}`;
        else body += ` ${text}`;
      });
    } else if (kind === 'loose') {
      body = node.textContent;
    } else {
      title = node.textContent;
    }
    const titleKey = normalizeText(title);
    const citeKey = normalizeText(cite);
    const bodyKey = normalizeText(body);
    if (kind === 'loose' && !bodyKey && name === 'paragraph') continue;
    out.push({
      child: i,
      pos: start,
      end: pos,
      kind,
      level: LEVEL[name] ?? 4,
      id: kind === 'loose' ? null : firstId(node),
      title: kind === 'loose' ? bodyKey.slice(0, 80) : title.trim(),
      titleKey,
      citeKey,
      bodyKey,
      textKey: hash(`${titleKey}\n${citeKey}\n${bodyKey}`),
      format: formatFingerprint(node),
    });
  }
  return out;
}

/** Pair items whose `key` is equal, first with first, among those not
 *  yet paired. An empty key pairs nothing. */
function pairBy(
  from: DiffItem[],
  to: DiffItem[],
  partnerOfFrom: number[],
  partnerOfTo: number[],
  key: (it: DiffItem) => string,
): void {
  const waiting = new Map<string, number[]>();
  to.forEach((it, i) => {
    if (partnerOfTo[i] !== -1) return;
    const k = key(it);
    if (!k) return;
    const list = waiting.get(k);
    if (list) list.push(i);
    else waiting.set(k, [i]);
  });
  from.forEach((it, i) => {
    if (partnerOfFrom[i] !== -1) return;
    const k = key(it);
    if (!k) return;
    const list = waiting.get(k);
    const j = list?.shift();
    if (j === undefined) return;
    partnerOfFrom[i] = j;
    partnerOfTo[j] = i;
  });
}

/** Indexes into `seq` of one longest strictly increasing subsequence. */
function longestIncreasing(seq: number[]): Set<number> {
  const tails: number[] = [];
  const prev: number[] = new Array<number>(seq.length).fill(-1);
  for (let i = 0; i < seq.length; i++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (seq[tails[mid]!]! < seq[i]!) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1]!;
    tails[lo] = i;
  }
  const keep = new Set<number>();
  let k = tails.length ? tails[tails.length - 1]! : -1;
  while (k >= 0) {
    keep.add(k);
    k = prev[k]!;
  }
  return keep;
}

export function diffItems(from: DiffItem[], to: DiffItem[]): DownfileDiff {
  const partnerOfFrom = new Array<number>(from.length).fill(-1);
  const partnerOfTo = new Array<number>(to.length).fill(-1);
  pairBy(from, to, partnerOfFrom, partnerOfTo, (it) => (it.id ? `id:${it.id}` : ''));
  pairBy(from, to, partnerOfFrom, partnerOfTo, (it) =>
    it.kind !== 'loose' && it.titleKey ? `${it.kind}|${it.titleKey}|${it.citeKey}` : '',
  );
  pairBy(from, to, partnerOfFrom, partnerOfTo, (it) =>
    (it.kind === 'card' || it.kind === 'analytic') && it.bodyKey ? `${it.kind}|${it.citeKey}|${it.bodyKey}` : '',
  );
  pairBy(from, to, partnerOfFrom, partnerOfTo, (it) => (it.titleKey || it.bodyKey ? `${it.kind}|${it.textKey}` : ''));

  // Pairs in canon order; those on the longest in-order run are in place.
  const paired: number[] = [];
  from.forEach((_it, i) => {
    if (partnerOfFrom[i] !== -1) paired.push(i);
  });
  const inOrder = longestIncreasing(paired.map((i) => partnerOfFrom[i]!));
  const inPlace = new Set<number>();
  paired.forEach((i, at) => {
    if (inOrder.has(at)) inPlace.add(i);
  });

  /** Your item to place canon content after: the partner of the
   *  nearest earlier canon item that has one and is not in `skip`. */
  const anchorBefore = (fromIndex: number, skip: ReadonlySet<number>): number => {
    for (let i = fromIndex - 1; i >= 0; i--) {
      const p = partnerOfFrom[i]!;
      if (p !== -1 && !skip.has(i)) return p;
    }
    return -1;
  };
  const label = (it: DiffItem): string => it.title || it.bodyKey.slice(0, 80) || '(untitled)';
  const changes: DownfileChange[] = [];

  for (let i = 0; i < from.length; i++) {
    const p = partnerOfFrom[i]!;
    if (p === -1) {
      // A run of canon items you don't have.
      const run = [i];
      while (i + 1 < from.length && partnerOfFrom[i + 1] === -1) run.push(++i);
      changes.push({
        kind: 'added',
        key: `added:${run.map((r) => from[r]!.id ?? from[r]!.textKey).join(',')}`,
        from: run,
        to: [],
        after: anchorBefore(run[0]!, new Set()),
        label: label(from[run[0]!]!),
        count: run.length,
      });
      continue;
    }
    if (!inPlace.has(i)) {
      // A run of pairs that sit somewhere else in your copy, still
      // together and in the same order.
      const run = [i];
      while (
        i + 1 < from.length &&
        partnerOfFrom[i + 1] !== -1 &&
        !inPlace.has(i + 1) &&
        partnerOfFrom[i + 1] === partnerOfFrom[i]! + 1
      ) {
        run.push(++i);
      }
      const skip = new Set(run);
      changes.push({
        kind: 'moved',
        key: `moved:${run.map((r) => from[r]!.id ?? from[r]!.textKey).join(',')}`,
        from: run,
        to: run.map((r) => partnerOfFrom[r]!),
        after: anchorBefore(run[0]!, skip),
        label: label(from[run[0]!]!),
        count: run.length,
      });
    }
  }
  for (let i = 0; i < from.length; i++) {
    const p = partnerOfFrom[i]!;
    if (p === -1) continue;
    const a = from[i]!;
    const b = to[p]!;
    if (a.textKey !== b.textKey) {
      changes.push({ kind: 'changed', key: `changed:${a.id ?? ''}:${a.textKey}:${b.textKey}`, from: [i], to: [p], after: -1, label: label(a), count: 1 });
    } else if (a.format !== b.format) {
      changes.push({ kind: 'format', key: `format:${a.id ?? ''}:${a.textKey}:${a.format}:${b.format}`, from: [i], to: [p], after: -1, label: label(a), count: 1 });
    }
  }
  for (let j = 0; j < to.length; j++) {
    if (partnerOfTo[j] !== -1) continue;
    const run = [j];
    while (j + 1 < to.length && partnerOfTo[j + 1] === -1) run.push(++j);
    changes.push({
      kind: 'removed',
      key: `removed:${run.map((r) => to[r]!.id ?? to[r]!.textKey).join(',')}`,
      from: [],
      to: run,
      after: -1,
      label: label(to[run[0]!]!),
      count: run.length,
    });
  }
  return { from, to, partnerOfFrom, partnerOfTo, changes };
}

export function diffDocs(fromDoc: PMNode, toDoc: PMNode, fromItems?: DiffItem[]): DownfileDiff {
  return diffItems(fromItems ?? extractItems(fromDoc), extractItems(toDoc));
}

// ── Word-level difference inside a changed pair ──────────────────────

interface Word {
  text: string;
  from: number;
  to: number;
}

/** The words of the node at `pos`, each with its document range. */
export function wordsOf(doc: PMNode, pos: number, end: number): Word[] {
  const words: Word[] = [];
  let cur: Word | null = null;
  const close = (): void => {
    if (cur) words.push(cur);
    cur = null;
  };
  doc.nodesBetween(pos, end, (node, at) => {
    if (node.isText) {
      const text = node.text ?? '';
      for (let i = 0; i < text.length; i++) {
        const ch = text[i]!;
        if (/\s/.test(ch)) {
          close();
          continue;
        }
        const p = at + i;
        if (cur && cur.to === p) {
          cur.text += ch;
          cur.to = p + 1;
        } else {
          close();
          cur = { text: ch, from: p, to: p + 1 };
        }
      }
      return false;
    }
    // A block or leaf boundary ends a word.
    if (node.isTextblock || node.isLeaf) close();
    return true;
  });
  close();
  return words;
}

export interface WordDiff {
  /** Ranges in the canon: words your copy lacks. */
  onlyFrom: { from: number; to: number }[];
  /** Ranges in your copy: words the canon lacks. */
  onlyTo: { from: number; to: number }[];
}

const WORD_DIFF_CELLS = 4_000_000;

/** Which words differ between two paired items. When the pair is too
 *  large to compare word by word, both are reported whole. */
export function wordDiff(a: Word[], b: Word[]): WordDiff {
  const fold = (w: Word): string => normalizeText(w.text);
  let start = 0;
  while (start < a.length && start < b.length && fold(a[start]!) === fold(b[start]!)) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && fold(a[endA - 1]!) === fold(b[endB - 1]!)) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  const span = (ws: Word[], lo: number, hi: number): { from: number; to: number }[] =>
    hi > lo ? [{ from: ws[lo]!.from, to: ws[hi - 1]!.to }] : [];
  if (n === 0 || m === 0 || n * m > WORD_DIFF_CELLS) {
    return { onlyFrom: span(a, start, endA), onlyTo: span(b, start, endB) };
  }
  // Longest common subsequence over the differing middle.
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    const wa = fold(a[start + i]!);
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] =
        wa === fold(b[start + j]!)
          ? table[(i + 1) * width + j + 1]! + 1
          : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const onlyFrom: { from: number; to: number }[] = [];
  const onlyTo: { from: number; to: number }[] = [];
  const push = (list: { from: number; to: number }[], w: Word, prev: Word | undefined): void => {
    const last = list[list.length - 1];
    // Neighbouring words join into one range, across the space between.
    if (last && prev && last.to === prev.to) last.to = w.to;
    else list.push({ from: w.from, to: w.to });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (fold(a[start + i]!) === fold(b[start + j]!)) {
      i++;
      j++;
    } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) {
      push(onlyFrom, a[start + i]!, a[start + i - 1]);
      i++;
    } else {
      push(onlyTo, b[start + j]!, b[start + j - 1]);
      j++;
    }
  }
  for (; i < n; i++) push(onlyFrom, a[start + i]!, a[start + i - 1]);
  for (; j < m; j++) push(onlyTo, b[start + j]!, b[start + j - 1]);
  return { onlyFrom, onlyTo };
}
