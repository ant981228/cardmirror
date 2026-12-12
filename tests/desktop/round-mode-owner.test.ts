/**
 * The main-process owner of the Round Mode ledger (round-mode-owner.ts):
 * the round survives a restart with its start time, a restart during a
 * round is recorded, ending deletes the log file, and records written
 * just before a crash are adopted rather than failing the chain.
 */
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRoundModeOwner, ROUND_LOG_FILE, ROUND_STATE_FILE } from '../../apps/desktop/src/round-mode-owner.js';
import { parseRoundState, splitLog, verifyRoundLog } from '../../src/editor/round-mode/round-store.js';

const sha = (t: string): string => createHash('sha256').update(t, 'utf8').digest('hex');
const info = { version: '9.9.9', edition: 'desktop', platform: 'test' };
let dir = '';
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'cm-round-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});
const exists = (f: string): Promise<boolean> => stat(path.join(dir, f)).then(() => true, () => false);

describe('round mode owner', () => {
  it('keeps the round and its start time through a restart, and records the restart', async () => {
    let t = 1000;
    const a = createRoundModeOwner({ dir, info, now: () => t });
    await a.apply({ op: 'start', at: 1000, id: 'r1', info });
    await a.apply({ op: 'append', at: 2000, entry: { k: 'edit', ins: 4 } });

    t = 9000;
    const seen: string[] = [];
    const b = createRoundModeOwner({ dir, info, now: () => t, onChanged: (j) => seen.push(j) });
    const state = parseRoundState(await b.read());
    expect(state.active).toMatchObject({ id: 'r1', startedAt: 1000, count: 3 });
    const lines = splitLog(await b.readLog());
    expect(lines.map((l) => (JSON.parse(l) as { k: string }).k)).toEqual(['start', 'edit', 'launch']);
    expect(await verifyRoundLog(state.active!, lines, sha)).toEqual({ ok: true });
    expect(seen).toHaveLength(1);
  });

  it('ending deletes the log file and keeps the times', async () => {
    const o = createRoundModeOwner({ dir, info });
    await o.apply({ op: 'start', at: 1000, id: 'r1', info });
    expect(await exists(ROUND_LOG_FILE)).toBe(true);
    const state = parseRoundState(await o.apply({ op: 'stop', at: 5000 }));
    expect(state).toEqual({ v: 1, active: null, past: [{ startedAt: 1000, endedAt: 5000 }] });
    expect(await exists(ROUND_LOG_FILE)).toBe(false);
    expect(await o.readLog()).toBe('');
    expect(parseRoundState(await readFile(path.join(dir, ROUND_STATE_FILE), 'utf8')).past).toHaveLength(1);
  });

  it('writes a once-keyed record a single time, across restarts', async () => {
    const a = createRoundModeOwner({ dir, info });
    await a.apply({ op: 'start', at: 1000, id: 'r1', info });
    const got = { op: 'append', at: 2000, entry: { k: 'card-in' }, once: 'in:7' };
    await a.apply(got);
    await a.apply(got);
    const b = createRoundModeOwner({ dir, info });
    await b.apply(got);
    const kinds = splitLog(await b.readLog()).map((l) => (JSON.parse(l) as { k: string }).k);
    expect(kinds.filter((k) => k === 'card-in')).toHaveLength(1);
  });

  it('adopts a record written just before a crash', async () => {
    const a = createRoundModeOwner({ dir, info });
    await a.apply({ op: 'start', at: 1000, id: 'r1', info });
    // A record that reached the log but not the state.
    await appendFile(path.join(dir, ROUND_LOG_FILE), `${JSON.stringify({ n: 2, t: 1500, k: 'edit' })}\n`);
    const b = createRoundModeOwner({ dir, info });
    const state = parseRoundState(await b.read());
    const lines = splitLog(await b.readLog());
    expect(lines).toHaveLength(3); // start, the orphan, this launch
    expect(await verifyRoundLog(state.active!, lines, sha)).toEqual({ ok: true });
  });

  it('a missing log shows as incomplete, not as a clean round', async () => {
    const a = createRoundModeOwner({ dir, info });
    await a.apply({ op: 'start', at: 1000, id: 'r1', info });
    await a.apply({ op: 'append', at: 2000, entry: { k: 'edit' } });
    await rm(path.join(dir, ROUND_LOG_FILE));
    const b = createRoundModeOwner({ dir, info });
    const state = parseRoundState(await b.read());
    expect(state.active).not.toBeNull();
    const verdict = await verifyRoundLog(state.active!, splitLog(await b.readLog()), sha);
    expect(verdict.ok).toBe(false);
  });

  it('rejects a malformed operation', async () => {
    const o = createRoundModeOwner({ dir, info });
    await expect(o.apply({ op: 'start' })).rejects.toThrow(/malformed/);
  });
});
