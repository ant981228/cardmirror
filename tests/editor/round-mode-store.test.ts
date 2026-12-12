/**
 * Round Mode ledger (round-store.ts) and report (round-report.ts):
 *  - a round starts once, counts its records, and ends by clearing its
 *    log while keeping only its start and end times
 *  - the chain check passes on an untouched log and fails on a log that
 *    was cut, edited or reordered
 *  - records keyed `once` are written once
 *  - the report names people by contact when their machine id matches,
 *    puts past rounds last, and prints the raw records for checking
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_ROUND_STATE,
  ROUND_EXCERPT_MAX,
  formatElapsed,
  isRoundOp,
  onceKeys,
  parseRoundState,
  reduceRound,
  roundExcerpt,
  verifyRoundLog,
  type RoundOp,
  type RoundState,
} from '../../src/editor/round-mode/round-store.js';
import { renderRoundReport } from '../../src/editor/round-mode/round-report.js';

const sha = (t: string): string => createHash('sha256').update(t, 'utf8').digest('hex');
const info = { version: '9.9.9', edition: 'desktop', platform: 'test' };

async function play(ops: RoundOp[]): Promise<{ state: RoundState; log: string[] }> {
  let state: RoundState = EMPTY_ROUND_STATE;
  let log: string[] = [];
  for (const op of ops) {
    const once = onceKeys(log);
    const e = await reduceRound(state, op, sha, (k) => once.has(k));
    if (e.log === 'new') log = [];
    log.push(...e.append);
    if (e.log === 'clear') log = [];
    state = e.state;
  }
  return { state, log };
}
const start: RoundOp = { op: 'start', at: 1000, id: 'abc', info };
const edit = (at: number, n: number): RoundOp => ({ op: 'append', at, entry: { k: 'edit', ins: n } });

describe('round ledger', () => {
  it('starts once and remembers when', async () => {
    const { state, log } = await play([start, { op: 'start', at: 5000, id: 'zzz', info }]);
    expect(state.active).toMatchObject({ id: 'abc', startedAt: 1000, count: 1 });
    expect(log).toHaveLength(1);
    expect(JSON.parse(log[0]!)).toMatchObject({ n: 1, t: 1000, k: 'start', version: '9.9.9' });
  });

  it('records nothing while off', async () => {
    const { state, log } = await play([edit(1, 1)]);
    expect(state.active).toBeNull();
    expect(log).toEqual([]);
  });

  it('ending clears the log and keeps only the start and end times', async () => {
    const { state, log } = await play([start, edit(2000, 3), { op: 'stop', at: 9000 }]);
    expect(state.active).toBeNull();
    expect(log).toEqual([]);
    expect(state.past).toEqual([{ startedAt: 1000, endedAt: 9000 }]);
    const cleared = await reduceRound(state, { op: 'clear-past' }, sha);
    expect(cleared.state.past).toEqual([]);
  });

  it('the chain check passes untouched and fails when cut, edited or reordered', async () => {
    const { state, log } = await play([start, edit(2000, 1), edit(3000, 2), edit(4000, 3)]);
    const active = state.active!;
    expect(await verifyRoundLog(active, log, sha)).toEqual({ ok: true });
    expect((await verifyRoundLog(active, log.slice(0, 3), sha)).ok).toBe(false);
    expect((await verifyRoundLog(active, [], sha)).problem).toMatch(/0 of 4/);
    const edited = [...log];
    edited[2] = edited[2]!.replace('"ins":2', '"ins":9');
    expect((await verifyRoundLog(active, edited, sha)).ok).toBe(false);
    const swapped = [log[0]!, log[2]!, log[1]!, log[3]!];
    expect((await verifyRoundLog(active, swapped, sha)).ok).toBe(false);
  });

  it('a once-keyed record is written a single time', async () => {
    const got: RoundOp = { op: 'append', at: 2000, entry: { k: 'card-in', label: 'x' }, once: 'in:1' };
    const { state, log } = await play([start, got, got, { ...got, once: 'in:2' }]);
    expect(log).toHaveLength(3);
    expect(state.active!.count).toBe(3);
    expect(await verifyRoundLog(state.active!, log, sha)).toEqual({ ok: true });
  });

  it('accepts only well-formed operations and survives a bad state file', () => {
    expect(isRoundOp(start)).toBe(true);
    expect(isRoundOp({ op: 'stop', at: 1 })).toBe(true);
    expect(isRoundOp({ op: 'append', at: 1, entry: { k: 'x' } })).toBe(true);
    for (const bad of [null, {}, { op: 'start', at: 1 }, { op: 'append', at: 'now', entry: {} }, { op: 'append', at: 1 }]) {
      expect(isRoundOp(bad)).toBe(false);
    }
    expect(parseRoundState('{nope')).toEqual({ v: 1, active: null, past: [] });
    expect(parseRoundState(JSON.stringify({ active: { id: 1 }, past: [{ startedAt: 1 }, { startedAt: 1, endedAt: 2 }] }))).toEqual({
      v: 1,
      active: null,
      past: [{ startedAt: 1, endedAt: 2 }],
    });
  });

  it('caps excerpts and words elapsed time', () => {
    expect(roundExcerpt('a  b\n c')).toBe('a b c');
    const long = roundExcerpt('x'.repeat(500));
    expect(long).toHaveLength(ROUND_EXCERPT_MAX);
    expect(long.endsWith('…')).toBe(true);
    expect(formatElapsed(20_000)).toBe('less than a minute');
    expect(formatElapsed(72 * 60_000)).toBe('1 h 12 min');
    expect(formatElapsed(26 * 3600_000)).toBe('1 d 2 h 0 min');
  });
});

describe('round report', () => {
  it('names contacts, lists files, prints the records, and puts past rounds last', async () => {
    const by = [
      { peer: '11', name: 'Alex', rid: 'RID-A' },
      { peer: '22', name: 'Sam', rid: '' },
    ];
    const { state, log } = await play([
      start,
      { op: 'append', at: 2000, entry: { k: 'session-open', title: 'Aff file', file: 'aff.cmir', role: 'participant' } },
      { op: 'append', at: 3000, entry: { k: 'declare', title: 'Aff file', peer: '11', rid: 'RID-A', name: 'Alex' } },
      { op: 'append', at: 4000, entry: { k: 'edit', title: 'Aff file', file: 'aff.cmir', by, where: 'Warming bad', ins: 12, del: 0, insText: 'new evidence', delText: '' } },
      { op: 'append', at: 5000, entry: { k: 'card-in', name: 'Jo', code: 'cmk1.JO', label: 'Econ card', type: 'card' } },
      { op: 'append', at: 6000, entry: { k: 'card-out', label: 'Reply', type: 'card', to: [{ name: 'Pat', code: 'cmk1.PAT' }] } },
    ]);
    const active = state.active!;
    const text = renderRoundReport({
      active,
      lines: log,
      verdict: await verifyRoundLog(active, log, sha),
      past: [{ startedAt: 10, endedAt: 20 }],
      now: 600_000,
      app: info,
      contactForRid: (rid) => (rid === 'RID-A' ? { name: 'Alex Kim', code: 'cmk1.ALEX' } : null),
      contactForCode: (code) => (code === 'cmk1.JO' ? { name: 'Jo Lee', code } : null),
    });
    expect(text).toContain('your contact "Alex Kim", personal code cmk1.ALEX (machine id RID-A)');
    expect(text).toContain('"Sam" — declared no machine id (session id 22)');
    expect(text).toContain('- aff.cmir');
    expect(text).toContain('Added:   new evidence');
    expect(text).toContain('under “Warming bad”');
    expect(text).toContain('from "Jo" — your contact "Jo Lee", personal code cmk1.JO');
    expect(text).toContain('personal code cmk1.PAT (not in this device\'s contacts)');
    expect(text).toContain('Log check: PASSED');
    for (const line of log) expect(text).toContain(line);
    expect(text.indexOf('Past rounds on this device')).toBeGreaterThan(text.indexOf('Verification'));
    expect(text.indexOf('Verification')).toBeGreaterThan(text.indexOf('Timeline'));
  });

  it('says so when the log fails its check', async () => {
    const { state, log } = await play([start, edit(2000, 1)]);
    const active = state.active!;
    const text = renderRoundReport({
      active,
      lines: log.slice(0, 1),
      verdict: await verifyRoundLog(active, log.slice(0, 1), sha),
      past: [],
      now: 5000,
      app: info,
      contactForRid: () => null,
      contactForCode: () => null,
    });
    expect(text).toContain('Log check: FAILED. 1 of 2 records are present');
  });
});
