/**
 * Saying and showing what a format key just did, for hover select and
 * hat mode. Both run the ribbon's format commands on a span and then
 * owe the user two things: a brief mark over the text that changed,
 * and a sentence for a screen reader.
 *
 * Neither can be taken from the span alone. Under "Highlight
 * underlined text only" a highlight lands on part of what was spanned,
 * and a toggle may have taken a format off. So the report is read from
 * the document before and after (`mark-diff.ts`).
 */
import type { Node as PMNode } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';
import { countWords } from './hover-select-core.js';
import { blocksAround, changedRanges, markDiff } from './mark-diff.js';
import { inkRange } from './mode-overlay.js';
import { settings } from './settings.js';
import { FMT_HIGHLIGHT, formatCount, wordsCarrying } from './text-units.js';

export interface FormatInfo {
  /** "Underline". */
  name: string;
  /** "Underlined". */
  past: string;
  /** Which ink to draw: `underline`, `emphasis`, `highlight`, `clear`. */
  tone: string;
  /** The format's bit in `flatFormat`, or 0 for a command that is not
   *  one of the three formats (Clear). */
  bit: number;
}

/** Whether a command added its format to the span (1), took it off
 *  (-1), or left the count as it was (0). */
export function formatDirection(before: PMNode, after: PMNode, span: { from: number; to: number }, bit: number): number {
  if (bit === 0) return 0;
  const r = blocksAround(after, span.from, span.to);
  return Math.sign(formatCount(after, r.from, r.to, bit) - formatCount(before, r.from, r.to, bit));
}

const plural = (k: number): string => `${k} ${k === 1 ? 'word' : 'words'}`;

/**
 * Draw the ink for a format applied to `span` and return the sentence
 * to announce. `before` is the document before the command ran; the
 * view holds the document after. `stacked` shortens the sentence for a
 * second format on words already announced.
 */
export function reportFormat(
  view: EditorView,
  before: PMNode,
  span: { from: number; to: number },
  f: FormatInfo,
  stacked: boolean,
): { text: string; words: number; dir: number } {
  const after = view.state.doc;
  const reach = blocksAround(after, span.from, span.to);
  const changed = changedRanges(markDiff(before, after, reach.from, reach.to) ?? []);
  for (const r of changed.length > 0 ? changed : [span]) inkRange(view, r.from, r.to, f.tone);
  const dir = formatDirection(before, after, span, f.bit);
  const total = countWords(after, span.from, span.to);
  let text: string;
  if (dir < 0) {
    text = `${f.name} removed from ${plural(total)}`;
  } else if (f.bit === FMT_HIGHLIGHT && settings.get('highlightUnderlinedOnly')) {
    const got = wordsCarrying(after, span.from, span.to, f.bit).carrying;
    text = got < total ? `${f.past} ${got} of ${plural(total)}: the underlined ones` : `${f.past} ${plural(total)}`;
  } else {
    text = stacked ? f.past : `${f.past} ${plural(total)}`;
  }
  return { text, words: total, dir };
}

/**
 * The same for a format put on the acronym letters of `span`: ink on
 * each letter that changed, and a sentence counting them. Letters, not
 * words, since a phrase with letters picked for it marks other than one
 * a word.
 */
export function reportAcronymFormat(
  view: EditorView,
  before: PMNode,
  span: { from: number; to: number },
  f: FormatInfo,
): { text: string; words: number; dir: number } {
  const after = view.state.doc;
  const reach = blocksAround(after, span.from, span.to);
  const changed = changedRanges(markDiff(before, after, reach.from, reach.to) ?? []);
  let letters = 0;
  for (const r of changed) {
    inkRange(view, r.from, r.to, f.tone);
    letters += r.to - r.from;
  }
  return {
    text: `${f.past} ${letters} ${letters === 1 ? 'letter' : 'letters'}`,
    words: countWords(after, span.from, span.to),
    dir: formatDirection(before, after, span, f.bit),
  };
}

/** Why a format key did nothing to a span. */
export function refusalText(f: FormatInfo): string {
  return f.bit === FMT_HIGHLIGHT && settings.get('highlightUnderlinedOnly')
    ? 'Nothing underlined here to highlight.'
    : 'Nothing to change here.';
}
