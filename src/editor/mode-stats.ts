/**
 * A tally of how hover select and hat mode are being used in this
 * session: spans formatted, keys and wheel notches spent on them, and
 * formats undone straight away. It exists so the modes can be judged
 * on a user's own work (keys per span on the F row against the home
 * row, say) instead of on impressions.
 *
 * The tally is kept only while the "Keep a tally" setting is on, lives
 * in memory, is never written anywhere and is gone when the window
 * closes.
 */
import type { Transaction } from 'prosemirror-state';
import { settings } from './settings.js';

export type StatMode = 'hover' | 'hat';

export interface ModeTally {
  spans: number;
  words: number;
  keys: number;
  notches: number;
  /** Spans whose end was moved after formatting. */
  nudges: number;
  /** Formats undone within `QUICK_UNDO_MS` of being applied. */
  quickUndos: number;
}

/** An undo this soon after a format counts as the format having
 *  missed. */
export const QUICK_UNDO_MS = 2000;

const blank = (): ModeTally => ({ spans: 0, words: 0, keys: 0, notches: 0, nudges: 0, quickUndos: 0 });
const tallies: Record<StatMode, ModeTally> = { hover: blank(), hat: blank() };
let lastCommit: { mode: StatMode; at: number } | null = null;
const seen = new WeakSet<Transaction>();

const on = (): boolean => settings.get('dragFreeTally');

export function tallyKey(mode: StatMode): void {
  if (on()) tallies[mode].keys++;
}

export function tallyNotches(mode: StatMode, n: number): void {
  if (on()) tallies[mode].notches += Math.abs(n);
}

export function tallySpan(mode: StatMode, words: number, now: number): void {
  if (!on()) return;
  tallies[mode].spans++;
  tallies[mode].words += words;
  lastCommit = { mode, at: now };
}

export function tallyNudge(mode: StatMode, now: number): void {
  if (!on()) return;
  tallies[mode].nudges++;
  lastCommit = { mode, at: now };
}

/** Called for every transaction the editor applies: an undo straight
 *  after a format is counted against the mode that made it. */
export function tallyTransaction(tr: Transaction, now: number): void {
  if (!lastCommit || seen.has(tr)) return;
  seen.add(tr);
  const h = tr.getMeta('history$') as { redo?: boolean } | undefined;
  if (!h || h.redo) return;
  if (now - lastCommit.at <= QUICK_UNDO_MS) tallies[lastCommit.mode].quickUndos++;
  lastCommit = null;
}

export function resetTally(): void {
  tallies.hover = blank();
  tallies.hat = blank();
  lastCommit = null;
}

export function tallyOf(mode: StatMode): Readonly<ModeTally> {
  return tallies[mode];
}

const per = (a: number, b: number): string => (b === 0 ? '—' : (a / b).toFixed(1));

/** The tally as rows for display: a label and one value per mode. */
export function tallyRows(): { label: string; hover: string; hat: string }[] {
  const h = tallies.hover;
  const t = tallies.hat;
  return [
    { label: 'Spans formatted', hover: String(h.spans), hat: String(t.spans) },
    { label: 'Words per span', hover: per(h.words, h.spans), hat: per(t.words, t.spans) },
    { label: 'Keys per span', hover: per(h.keys, h.spans), hat: per(t.keys, t.spans) },
    { label: 'Wheel notches per span', hover: per(h.notches, h.spans), hat: per(t.notches, t.spans) },
    { label: 'Ends moved after formatting', hover: String(h.nudges), hat: '—' },
    { label: 'Undone within 2 seconds', hover: String(h.quickUndos), hat: String(t.quickUndos) },
  ];
}
