/**
 * Hat mode, the parts with no DOM in them: which letters are hats,
 * which words a window labels, and how typed letters mark the inside
 * of one word. The mode itself (`hat-mode-ui.ts`) is thin over these.
 *
 * A hat is a one-letter label on a word. A window is a run of words in
 * one card, at most one per hat letter, so every word in it is one
 * key away. Hats are handed out in reading order from an ordering
 * string, and the assignment is a function of the window's start
 * alone, so hats hold still for as long as the window does.
 */
import type { TextBlock } from './text-units.js';

/** The letters that can be hats: the ones the four fingers of the
 *  left hand and the index finger of the right reach, less Q. The rest
 *  are the mode's own keys: K, L and ; apply formats, I and O move the
 *  labels, P returns them to the last format, and Q drops what is
 *  picked, as Esc does, without the reach. Easiest keys first: the
 *  five home positions, the two home-row stretches, then the row above
 *  and the row below. */
const HOME_ROW_FIRST = 'asdfjghwerutyzxcvmnb';
const ALPHABETICAL = [...HOME_ROW_FIRST].sort().join('');

export type HatOrder = 'homerow' | 'alphabetical';

/** The hat letters, in the order they are handed out, less the ones
 *  the user has bound to a command as a bare key, which have to keep
 *  running that command. */
export function hatAlphabet(order: HatOrder, taken: ReadonlySet<string> = new Set()): string[] {
  const base = order === 'alphabetical' ? ALPHABETICAL : HOME_ROW_FIRST;
  return [...base].filter((c) => !taken.has(c));
}

export interface Word {
  from: number;
  to: number;
}

export interface Hat extends Word {
  letter: string;
}

/** The fewest words a window is cut back to for the sake of ending on
 *  a sentence end. */
export const MIN_TRIMMED_WINDOW = 12;

/** Closing punctuation, any closing quotes or brackets, then a space or
 *  the end of the gap. What follows (an opening quote, say) does not
 *  matter. */
const SENTENCE_END = /[.!?…]["'”’)\]]*(?:\s|$)/;

/** Whether a sentence ends between word `i` and the next: closing
 *  punctuation in the gap, or the end of a paragraph. */
export function sentenceEndsAfter(blocks: readonly TextBlock[], words: readonly Word[], i: number): boolean {
  const w = words[i];
  const next = words[i + 1];
  if (!w) return false;
  if (!next) return true;
  const block = blocks.find((b) => w.from >= b.start && w.to <= b.start + b.text.length);
  if (!block) return false;
  const nextInBlock = next.from >= block.start && next.to <= block.start + block.text.length;
  if (!nextInBlock) return true;
  const gap = block.text.slice(w.to - block.start, next.from - block.start);
  return SENTENCE_END.test(gap);
}

/** How many words the window starting at word `start` holds. */
export function windowCount(
  blocks: readonly TextBlock[],
  words: readonly Word[],
  start: number,
  alphabetSize: number,
  sentenceTrim: boolean,
): number {
  if (start < 0 || start >= words.length || alphabetSize <= 0) return 0;
  const count = Math.min(alphabetSize, words.length - start);
  if (sentenceTrim && start + count < words.length) {
    for (let n = count; n >= MIN_TRIMMED_WINDOW; n--) {
      if (sentenceEndsAfter(blocks, words, start + n - 1)) return n;
    }
  }
  return count;
}

/**
 * The hats of a window that starts at word `start`.
 *
 * The window holds one word per hat letter. With `sentenceTrim` it is
 * cut back to the last sentence end inside it when that leaves at
 * least `MIN_TRIMMED_WINDOW` words: a window that ends where a
 * sentence does has fewer spans straddling its edge.
 */
export function assignHats(
  blocks: readonly TextBlock[],
  words: readonly Word[],
  start: number,
  alphabet: readonly string[],
  sentenceTrim: boolean,
): Hat[] {
  const count = windowCount(blocks, words, start, alphabet.length, sentenceTrim);
  const out: Hat[] = [];
  for (let i = 0; i < count; i++) {
    const w = words[start + i]!;
    out.push({ letter: alphabet[i]!, from: w.from, to: w.to });
  }
  return out;
}

/** The index of the word at or after a document position. */
export function wordIndexAt(words: readonly Word[], pos: number): number {
  let lo = 0;
  let hi = words.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid]!.to <= pos) lo = mid + 1;
    else hi = mid;
  }
  return Math.min(lo, Math.max(0, words.length - 1));
}

/** Where a window move lands, as the index of the new first word, or
 *  null when the move would leave the card. `prev` undoes `next`: it
 *  lands on the window whose own `next` is the one being left, so a
 *  step forward and a step back end where they began. */
export function moveWindow(
  blocks: readonly TextBlock[],
  words: readonly Word[],
  start: number,
  windowSize: number,
  move: 'next' | 'prev' | 'nextParagraph' | 'prevParagraph' | 'home',
  alphabetSize: number,
  sentenceTrim = false,
): number | null {
  if (words.length === 0) return null;
  const blockOf = (i: number): number => blocks.findIndex((b) => words[i]!.from >= b.start && words[i]!.to <= b.start + b.text.length);
  switch (move) {
    case 'home':
      return start === 0 ? null : 0;
    case 'next': {
      const next = start + Math.max(1, windowSize);
      return next < words.length ? next : null;
    }
    case 'prev': {
      if (start === 0) return null;
      const floor = Math.max(0, start - Math.max(1, alphabetSize));
      // The longest window that ends exactly where this one starts.
      for (let s = floor; s < start; s++) {
        if (s + windowCount(blocks, words, s, alphabetSize, sentenceTrim) === start) return s;
      }
      return floor;
    }
    case 'nextParagraph': {
      const b = blockOf(start);
      for (let i = start + 1; i < words.length; i++) if (blockOf(i) !== b) return i;
      return null;
    }
    case 'prevParagraph': {
      const b = blockOf(start);
      // From inside a paragraph, its own start; from its start, the
      // start of the one before.
      let first = start;
      while (first > 0 && blockOf(first - 1) === b) first--;
      if (first < start) return first;
      if (first === 0) return null;
      const pb = blockOf(first - 1);
      let p = first - 1;
      while (p > 0 && blockOf(p - 1) === pb) p--;
      return p;
    }
  }
}

// ─── Inside a word ────────────────────────────────────────────────

export interface LetterState {
  /** One entry per key press that marked something: the letter
   *  indices it added. Backspace undoes the last entry. */
  history: number[][];
  /** Set when the letter just typed occurs more than once among the
   *  unmarked letters: the candidate indices, numbered from 1 for the
   *  digits shown over them. A digit moves the mark; any other key
   *  accepts the one taken. */
  tie: { candidates: number[]; range: boolean } | null;
}

export const NO_LETTERS: LetterState = { history: [], tie: null };

/** Every marked index, sorted. */
export function markedIndices(s: LetterState): number[] {
  return [...new Set(s.history.flat())].sort((a, b) => a - b);
}

/** The marked letters as contiguous runs of indices. */
export function markedRuns(s: LetterState): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (const i of markedIndices(s)) {
    const last = out[out.length - 1];
    if (last && last.to === i) last.to = i + 1;
    else out.push({ from: i, to: i + 1 });
  }
  return out;
}

const fold = (c: string): string => c.toLowerCase();

function lastMark(s: LetterState): number | null {
  const h = s.history[s.history.length - 1];
  if (!h || h.length === 0) return null;
  return h[h.length - 1]!;
}

/**
 * The state after one key in the letters phase.
 *
 * - A letter marks its leftmost unmarked occurrence, ignoring case.
 *   Typing a word's letters in order therefore marks a prefix without
 *   ever asking which occurrence was meant.
 * - With Shift, a letter marks everything from the last mark through
 *   that letter: `p`, then Shift-`f`, marks `prolif` in
 *   `proliferation`.
 * - When the letter just typed had more than one unmarked occurrence,
 *   a digit moves the mark to that occurrence (counted from the
 *   left). Any other key leaves the leftmost.
 *
 * Returns null when the key marks nothing: a letter the word does not
 * have, a digit with no tie and no such character, a digit past the
 * candidates.
 */
export function markLetter(word: string, s: LetterState, key: string, shift: boolean): LetterState | null {
  if (key.length !== 1) return null;
  const marked = new Set(markedIndices(s));
  if (s.tie && /^[1-9]$/.test(key)) {
    const pick = s.tie.candidates[Number(key) - 1];
    if (pick === undefined) return null;
    const history = s.history.slice(0, -1);
    if (s.tie.range) {
      const before = new Set(history.flat());
      const anchor = lastMark({ history, tie: null });
      if (anchor === null) return null;
      const added: number[] = [];
      for (let i = Math.min(anchor, pick); i <= Math.max(anchor, pick); i++) if (!before.has(i)) added.push(i);
      // The run ends on the picked letter, so the next Shift range
      // continues from it.
      added.sort((a, b) => (pick >= anchor ? a - b : b - a));
      return { history: [...history, added], tie: s.tie };
    }
    return { history: [...history, [pick]], tie: s.tie };
  }
  const want = fold(key);
  const occurrences: number[] = [];
  for (let i = 0; i < word.length; i++) if (fold(word[i]!) === want && !marked.has(i)) occurrences.push(i);
  if (occurrences.length === 0) return null;
  const anchor = lastMark(s);
  if (shift && anchor !== null) {
    // Forward from the last mark when the letter occurs there; else
    // back toward the start.
    const after = occurrences.filter((i) => i > anchor);
    const candidates = after.length > 0 ? after : occurrences.filter((i) => i < anchor).reverse();
    const end = candidates[0];
    if (end === undefined) return null;
    const added: number[] = [];
    for (let i = Math.min(anchor, end); i <= Math.max(anchor, end); i++) if (!marked.has(i)) added.push(i);
    added.sort((a, b) => (end >= anchor ? a - b : b - a));
    return { history: [...s.history, added], tie: candidates.length > 1 ? { candidates, range: true } : null };
  }
  return {
    history: [...s.history, [occurrences[0]!]],
    tie: occurrences.length > 1 ? { candidates: occurrences, range: false } : null,
  };
}

/** Undo the last mark. */
export function unmarkLast(s: LetterState): LetterState {
  return { history: s.history.slice(0, -1), tie: null };
}
