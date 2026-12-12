/**
 * Round Mode in this window: a mirror of the ledger's state (the owner
 * is the main process on desktop, a tab under a Web Lock on the web;
 * see round-store.ts) plus the calls that change it.
 *
 * `roundModeActive()` is synchronous because the AI gate asks on every
 * request. It answers from the last state this window was told about;
 * `loadRoundMode()` runs once at boot and the host pushes every change.
 */

import { getHost, getElectronHost } from '../host/index.js';
import { appVersion } from '../install-info.js';
import { isLiteBuild } from '../lite.js';
import {
  parseRoundState,
  splitLog,
  verifyRoundLog,
  type RoundAppInfo,
  type RoundOp,
  type RoundState,
  type RoundVerdict,
} from './round-store.js';
import { sha256Hex } from './round-hash.js';

let state: RoundState = parseRoundState(null);
let loadPromise: Promise<void> | null = null;
const listeners = new Set<() => void>();

function adopt(json: string): void {
  const next = parseRoundState(json);
  const changed = JSON.stringify(next) !== JSON.stringify(state);
  state = next;
  if (changed) for (const fn of [...listeners]) fn();
}

/** Whether Round Mode exists in this build at all (not in Lite). */
export function roundModeAvailable(): boolean {
  return !isLiteBuild();
}

export function roundModeActive(): boolean {
  return state.active !== null;
}

export function roundModeState(): RoundState {
  return state;
}

export function subscribeRoundMode(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function roundAppInfo(): RoundAppInfo {
  return {
    version: appVersion,
    edition: getElectronHost() ? 'desktop' : 'web',
    platform: typeof navigator !== 'undefined' ? navigator.platform || 'unknown' : 'unknown',
  };
}

/** Read the state once and follow changes. Safe to call repeatedly. */
export function loadRoundMode(): Promise<void> {
  if (!roundModeAvailable()) return Promise.resolve();
  return (loadPromise ??= (async () => {
    const host = getHost();
    try {
      host.onRoundModeChanged?.((json) => adopt(json));
      const json = await host.readRoundMode?.();
      if (typeof json === 'string') adopt(json);
    } catch (err) {
      console.warn('Round Mode: could not load its state:', err);
    }
  })());
}

/** Operations leave this window one at a time, in the order they were
 *  made: records must reach the owner in sequence. */
let sending: Promise<unknown> = Promise.resolve();
function send(op: RoundOp): Promise<void> {
  const next = sending
    .catch(() => {})
    .then(async () => {
      const host = getHost();
      if (!host.applyRoundOp) return;
      adopt(await host.applyRoundOp(op));
    });
  sending = next;
  return next;
}

function newRoundId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function startRoundMode(): Promise<void> {
  return send({ op: 'start', at: Date.now(), id: newRoundId(), info: roundAppInfo() });
}

export function stopRoundMode(): Promise<void> {
  return send({ op: 'stop', at: Date.now() });
}

export function clearPastRounds(): Promise<void> {
  return send({ op: 'clear-past' });
}

/** Add a record to the round's log. Does nothing while Round Mode is
 *  off. `once` writes at most one record with that key per round. */
export function logRoundEntry(entry: Record<string, unknown> & { k: string }, once?: string): void {
  if (!state.active) return;
  void send({ op: 'append', at: Date.now(), entry, ...(once !== undefined ? { once } : {}) }).catch((err) =>
    console.warn('Round Mode: a record was not written:', err),
  );
}

/** The current round's records and whether they pass the chain check. */
export async function readRoundLog(): Promise<{ lines: string[]; verdict: RoundVerdict }> {
  const host = getHost();
  // Let this window's own records land, then re-read the state: the
  // count and head must be the owner's latest.
  await sending.catch(() => {});
  const json = await host.readRoundMode?.();
  if (typeof json === 'string') adopt(json);
  const lines = splitLog(await host.readRoundLog?.());
  if (!state.active) return { lines: [], verdict: { ok: false, problem: 'Round Mode is off.' } };
  return { lines, verdict: await verifyRoundLog(state.active, lines, sha256Hex) };
}

/** Tests: forget everything this module remembers. */
export function __resetRoundModeForTests(): void {
  state = parseRoundState(null);
  loadPromise = null;
  sending = Promise.resolve();
  listeners.clear();
}
