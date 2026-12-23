/**
 * Word-unit lookups on a document, for code that asks many times per
 * second (a pointer hovering over text) or without a view (tests,
 * stepping a span's end by words).
 *
 * The unit model is `word-break.ts`'s: maximal runs of word
 * characters, of punctuation and of spaces, with every tab its own
 * unit. `unitAt` answers what `word-selection-plugin.ts` answers for a
 * click, and the two are held equal by a test.
 *
 * Speed comes from two caches. A textblock's text is flattened once
 * per node (nodes are immutable, so the cache never goes stale), and
 * character classes come from a table for ASCII and a small map for
 * everything else, so no regular expression runs per character.
 */
import type { Node as PMNode } from 'prosemirror-model';
import { classifyChar, type CharClass } from './word-break.js';

/** Stands for one position of an inline leaf (an image, a break). It
 *  classifies as punctuation, so a leaf always ends a run. */
const LEAF = '\0';

const CLASSES: readonly CharClass[] = ['word', 'space', 'tab', 'punct'];
const WORD = 0;
const SPACE = 1;
const TAB = 2;

const ASCII = new Uint8Array(128);
for (let c = 0; c < 128; c++) {
  ASCII[c] = CLASSES.indexOf(classifyChar(String.fromCharCode(c)));
}
const beyondAscii = new Map<number, number>();

function classCode(text: string, i: number): number {
  const c = text.charCodeAt(i);
  if (c < 128) return ASCII[c]!;
  let k = beyondAscii.get(c);
  if (k === undefined) {
    k = CLASSES.indexOf(classifyChar(text[i]!));
    beyondAscii.set(c, k);
  }
  return k;
}

const flatCache = new WeakMap<PMNode, string>();

/** A textblock's content as one string, one character per document
 *  position. */
export function flatText(block: PMNode): string {
  let s = flatCache.get(block);
  if (s !== undefined) return s;
  s = '';
  block.forEach((child) => {
    s += child.isText ? (child.text ?? '') : LEAF.repeat(child.nodeSize);
  });
  flatCache.set(block, s);
  return s;
}

export interface Unit {
  from: number;
  to: number;
  cls: CharClass;
}

/** The unit at a document position, or null outside a textblock with
 *  content. A position sits between two characters; the one to its
 *  right decides, except at the end of the block. `absorb` extends a
 *  word or punctuation unit over the spaces that follow it, as a
 *  double-click does. */
export function unitAt(doc: PMNode, pos: number, absorb = false): Unit | null {
  if (pos < 0 || pos > doc.content.size) return null;
  const $pos = doc.resolve(pos);
  const block = $pos.parent;
  if (!block.isTextblock) return null;
  const text = flatText(block);
  const size = text.length;
  if (size === 0) return null;
  const start = $pos.start();
  let idx = pos - start;
  if (idx >= size) idx = size - 1;
  if (idx < 0) idx = 0;
  const k = classCode(text, idx);
  if (k === TAB) return { from: start + idx, to: start + idx + 1, cls: 'tab' };
  let lo = idx;
  let hi = idx + 1;
  while (lo > 0 && classCode(text, lo - 1) === k) lo--;
  while (hi < size && classCode(text, hi) === k) hi++;
  if (absorb && k !== SPACE) {
    while (hi < size && classCode(text, hi) === SPACE) hi++;
  }
  return { from: start + lo, to: start + hi, cls: CLASSES[k]! };
}

/** The unit a pointer resting at `pos` is aiming at. A pointer over
 *  the gap between two words means one of the words, never the gap:
 *  the word whose edge the position sits on, or the following one from
 *  inside a longer gap. Null where there is no text. */
export function pointedUnit(doc: PMNode, pos: number): Unit | null {
  const u = unitAt(doc, pos);
  if (!u || (u.cls !== 'space' && u.cls !== 'tab')) return u;
  const $pos = doc.resolve(pos);
  const start = $pos.start();
  const end = start + $pos.parent.content.size;
  if (pos <= u.from && u.from > start) return unitAt(doc, u.from - 1);
  if (u.to < end) return unitAt(doc, u.to);
  if (u.from > start) return unitAt(doc, u.from - 1);
  return u;
}

/** Whether a position touches an inline leaf other than text. A span
 *  never starts there: the leaf takes a node selection of its own. */
export function besideAtom(doc: PMNode, pos: number): boolean {
  if (pos < 0 || pos > doc.content.size) return false;
  const $pos = doc.resolve(pos);
  const atom = (n: PMNode | null | undefined): boolean => !!n && n.isAtom && !n.isText;
  return atom($pos.nodeAfter) || atom($pos.nodeBefore);
}

/** One textblock of a stepping range: where its content starts and its
 *  flattened text. */
export interface TextBlock {
  start: number;
  text: string;
}

/** The range a stepped span may not leave: the card around `pos`, or
 *  the textblock itself outside a card (an analytic, a heading). */
export function stepBounds(doc: PMNode, pos: number): { from: number; to: number } | null {
  if (pos < 0 || pos > doc.content.size) return null;
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock) return null;
  for (let d = $pos.depth - 1; d > 0; d--) {
    if ($pos.node(d).type.name === 'card') return { from: $pos.start(d), to: $pos.end(d) };
  }
  return { from: $pos.start(), to: $pos.end() };
}

/** The textblocks inside `[from, to]`, in order. Table cells are left
 *  out, so a stepped end passes over a table. */
export function textBlocksIn(doc: PMNode, from: number, to: number): TextBlock[] {
  const out: TextBlock[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === 'table') return false;
    if (!node.isTextblock) return true;
    out.push({ start: pos + 1, text: flatText(node) });
    return false;
  });
  return out;
}

function locate(blocks: readonly TextBlock[], pos: number): { bi: number; off: number } | null {
  for (let bi = 0; bi < blocks.length; bi++) {
    const b = blocks[bi]!;
    if (pos >= b.start && pos <= b.start + b.text.length) return { bi, off: pos - b.start };
  }
  // Between blocks (a table was skipped, or a block boundary): the
  // nearest block after it, else the last one.
  for (let bi = 0; bi < blocks.length; bi++) {
    if (blocks[bi]!.start > pos) return { bi, off: 0 };
  }
  const last = blocks.length - 1;
  return last >= 0 ? { bi: last, off: blocks[last]!.text.length } : null;
}

const isWordAt = (text: string, i: number): boolean => classCode(text, i) === WORD;

/** The nearest end of a word after `pos`: the end of the word `pos` is
 *  inside, else of the next one. Null when no word follows. */
export function nextWordEnd(blocks: readonly TextBlock[], pos: number): number | null {
  const at = locate(blocks, pos);
  if (!at) return null;
  let { bi, off } = at;
  for (; bi < blocks.length; bi++, off = 0) {
    const { start, text } = blocks[bi]!;
    while (off < text.length && !isWordAt(text, off)) off++;
    if (off >= text.length) continue;
    while (off < text.length && isWordAt(text, off)) off++;
    return start + off;
  }
  return null;
}

/** The nearest start of a word before `pos`. */
export function prevWordStart(blocks: readonly TextBlock[], pos: number): number | null {
  const at = locate(blocks, pos);
  if (!at) return null;
  let { bi, off } = at;
  for (; bi >= 0; bi--, off = bi >= 0 ? blocks[bi]!.text.length : 0) {
    const { start, text } = blocks[bi]!;
    while (off > 0 && !isWordAt(text, off - 1)) off--;
    if (off <= 0) continue;
    while (off > 0 && isWordAt(text, off - 1)) off--;
    return start + off;
  }
  return null;
}

/** The nearest end of a word strictly before `pos`: from the end of a
 *  word, the end of the word before it. */
export function prevWordEnd(blocks: readonly TextBlock[], pos: number): number | null {
  const at = locate(blocks, pos);
  if (!at) return null;
  let { bi, off } = at;
  {
    const { text } = blocks[bi]!;
    while (off > 0 && isWordAt(text, off - 1)) off--;
  }
  for (; bi >= 0; bi--, off = bi >= 0 ? blocks[bi]!.text.length : 0) {
    const { start, text } = blocks[bi]!;
    while (off > 0 && !isWordAt(text, off - 1)) off--;
    if (off > 0) return start + off;
  }
  return null;
}

/** The nearest start of a word strictly after `pos`. */
export function nextWordStart(blocks: readonly TextBlock[], pos: number): number | null {
  const at = locate(blocks, pos);
  if (!at) return null;
  let { bi, off } = at;
  {
    const { text } = blocks[bi]!;
    while (off < text.length && isWordAt(text, off)) off++;
  }
  for (; bi < blocks.length; bi++, off = 0) {
    const { start, text } = blocks[bi]!;
    while (off < text.length && !isWordAt(text, off)) off++;
    if (off < text.length) return start + off;
  }
  return null;
}

/** One character on from `pos`, into the next block from the end of
 *  one. Null at the end of the range. */
export function nextCharPos(blocks: readonly TextBlock[], pos: number): number | null {
  const at = locate(blocks, pos);
  if (!at) return null;
  const b = blocks[at.bi]!;
  if (at.off < b.text.length) return b.start + at.off + 1;
  const next = blocks[at.bi + 1];
  return next ? next.start : null;
}

/** One character back from `pos`. */
export function prevCharPos(blocks: readonly TextBlock[], pos: number): number | null {
  const at = locate(blocks, pos);
  if (!at) return null;
  const b = blocks[at.bi]!;
  if (at.off > 0) return b.start + at.off - 1;
  const prev = blocks[at.bi - 1];
  return prev ? prev.start + prev.text.length : null;
}

/** Every word in the blocks, in reading order. */
export function wordsIn(blocks: readonly TextBlock[]): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (const { start, text } of blocks) {
    let i = 0;
    while (i < text.length) {
      if (!isWordAt(text, i)) {
        i++;
        continue;
      }
      const from = i;
      while (i < text.length && isWordAt(text, i)) i++;
      out.push({ from: start + from, to: start + i });
    }
  }
  return out;
}
