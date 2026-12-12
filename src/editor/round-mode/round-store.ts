/**
 * Round Mode ledger: the pure core shared by the desktop owner (main
 * process), the web owner (a tab under a Web Lock) and the report.
 *
 * Round Mode is a period, started and ended by the user, during which
 * the app blocks AI features such as Ask AI and Repair Text (ai/llm.ts
 * holds the gate) and keeps a local log of outside contributions: edits by other
 * people in co-editing sessions open on this device, and cards sent and
 * received. Nothing here is ever uploaded.
 *
 * The state is small and lives apart from the settings store, so a
 * settings import, reset or sync cannot end a round. The log is a list
 * of JSON lines, one per record. Each record is chained to the one
 * before it: head(n) = sha256(head(n-1) + "\n" + line(n)), starting
 * from a value derived from the round's id and start time. The state
 * keeps the count and the latest head, so a log that was cut short or
 * edited no longer matches. That makes tampering evident; it does not
 * make it impossible, since both live on the user's machine.
 */

export interface RoundPast {
  startedAt: number;
  endedAt: number;
}

export interface RoundActive {
  id: string;
  startedAt: number;
  /** Records written so far. */
  count: number;
  /** Chain head after the latest record. */
  head: string;
}

export interface RoundState {
  v: 1;
  active: RoundActive | null;
  /** Finished rounds, oldest first: start and end times only. */
  past: RoundPast[];
}

/** Where the app is running, noted at the start of a round and on each launch. */
export interface RoundAppInfo {
  version: string;
  edition: string;
  platform: string;
}

export type RoundOp =
  | { op: 'start'; at: number; id: string; info: RoundAppInfo }
  | { op: 'stop'; at: number }
  | {
      op: 'append';
      at: number;
      entry: Record<string, unknown>;
      /** Write at most one record with this key per round (several
       *  windows see the same received card). */
      once?: string;
    }
  | { op: 'clear-past' };

export type Sha256 = (text: string) => Promise<string> | string;

/** Finished rounds kept in the record. */
export const ROUND_PAST_MAX = 1000;
/** Longest excerpt of inserted or deleted text kept per record. */
export const ROUND_EXCERPT_MAX = 200;

export const EMPTY_ROUND_STATE: RoundState = { v: 1, active: null, past: [] };

export function parseRoundState(json: string | null | undefined): RoundState {
  if (!json) return { v: 1, active: null, past: [] };
  try {
    const raw = JSON.parse(json) as Partial<RoundState> | null;
    if (!raw || typeof raw !== 'object') return { v: 1, active: null, past: [] };
    const a = raw.active as Partial<RoundActive> | null | undefined;
    const active =
      a &&
      typeof a.id === 'string' &&
      typeof a.startedAt === 'number' &&
      typeof a.count === 'number' &&
      typeof a.head === 'string'
        ? { id: a.id, startedAt: a.startedAt, count: a.count, head: a.head }
        : null;
    const past = Array.isArray(raw.past)
      ? raw.past.filter(
          (p): p is RoundPast =>
            !!p && typeof p.startedAt === 'number' && typeof p.endedAt === 'number',
        )
      : [];
    return { v: 1, active, past };
  } catch {
    return { v: 1, active: null, past: [] };
  }
}

export function isRoundOp(x: unknown): x is RoundOp {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, unknown>;
  if (o['op'] === 'clear-past') return true;
  if (typeof o['at'] !== 'number' || !Number.isFinite(o['at'])) return false;
  if (o['op'] === 'stop') return true;
  if (o['op'] === 'start') {
    return typeof o['id'] === 'string' && !!o['id'] && !!o['info'] && typeof o['info'] === 'object';
  }
  if (o['op'] === 'append') {
    return (
      !!o['entry'] &&
      typeof o['entry'] === 'object' &&
      (o['once'] === undefined || typeof o['once'] === 'string')
    );
  }
  return false;
}

export function genesisSeed(id: string, startedAt: number): string {
  return `cardmirror-round:${id}:${startedAt}`;
}

export interface RoundEffect {
  state: RoundState;
  /** Lines to add to the log, in order. */
  append: string[];
  /** 'new': empty the log before appending (a round began). 'clear':
   *  delete it (the round ended). */
  log: 'keep' | 'new' | 'clear';
}

/** Apply one operation. `hasOnce` answers whether this round's log
 *  already holds a record with the given once-key. */
export async function reduceRound(
  state: RoundState,
  op: RoundOp,
  sha256: Sha256,
  hasOnce: (key: string) => boolean = () => false,
): Promise<RoundEffect> {
  const keep: RoundEffect = { state, append: [], log: 'keep' };
  if (op.op === 'clear-past') return { state: { ...state, past: [] }, append: [], log: 'keep' };
  if (op.op === 'start') {
    if (state.active) return keep;
    const head0 = await sha256(genesisSeed(op.id, op.at));
    const line = JSON.stringify({ n: 1, t: op.at, k: 'start', ...op.info });
    const head = await sha256(`${head0}\n${line}`);
    return {
      state: { ...state, active: { id: op.id, startedAt: op.at, count: 1, head } },
      append: [line],
      log: 'new',
    };
  }
  if (!state.active) return keep;
  if (op.op === 'stop') {
    const past = [...state.past, { startedAt: state.active.startedAt, endedAt: op.at }].slice(-ROUND_PAST_MAX);
    return { state: { v: 1, active: null, past }, append: [], log: 'clear' };
  }
  if (op.once !== undefined && hasOnce(op.once)) return keep;
  const n = state.active.count + 1;
  const line = JSON.stringify({
    n,
    t: op.at,
    ...op.entry,
    ...(op.once !== undefined ? { once: op.once } : {}),
  });
  const head = await sha256(`${state.active.head}\n${line}`);
  return { state: { ...state, active: { ...state.active, count: n, head } }, append: [line], log: 'keep' };
}

export interface RoundVerdict {
  ok: boolean;
  /** Why not, in plain words. */
  problem?: string;
}

/** Recompute the chain over `lines` and compare it with the state. */
export async function verifyRoundLog(
  active: RoundActive,
  lines: readonly string[],
  sha256: Sha256,
): Promise<RoundVerdict> {
  let head = await sha256(genesisSeed(active.id, active.startedAt));
  for (let i = 0; i < lines.length; i++) {
    let n: unknown;
    try {
      n = (JSON.parse(lines[i]!) as { n?: unknown }).n;
    } catch {
      return { ok: false, problem: `Record ${i + 1} cannot be read.` };
    }
    if (n !== i + 1) return { ok: false, problem: `Record ${i + 1} is out of sequence.` };
    head = await sha256(`${head}\n${lines[i]}`);
  }
  if (lines.length !== active.count) {
    return {
      ok: false,
      problem: `${lines.length} of ${active.count} records are present; the log is incomplete.`,
    };
  }
  if (head !== active.head) return { ok: false, problem: 'The records do not match the chain; the log was altered.' };
  return { ok: true };
}

/** The once-keys present in a log. */
export function onceKeys(lines: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const line of lines) {
    if (!line.includes('"once"')) continue;
    try {
      const once = (JSON.parse(line) as { once?: unknown }).once;
      if (typeof once === 'string') out.add(once);
    } catch {
      /* an unreadable line fails verification; nothing to index */
    }
  }
  return out;
}

export function splitLog(text: string | null | undefined): string[] {
  return (text ?? '').split('\n').filter((l) => l.length > 0);
}

/** Cap a stretch of text for the log: single-spaced, at most
 *  ROUND_EXCERPT_MAX characters, with an ellipsis when cut. */
export function roundExcerpt(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > ROUND_EXCERPT_MAX ? `${flat.slice(0, ROUND_EXCERPT_MAX - 1)}…` : flat;
}

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 60000));
  const d = Math.floor(total / 1440);
  const h = Math.floor((total % 1440) / 60);
  const m = total % 60;
  if (d > 0) return `${d} d ${h} h ${m} min`;
  if (h > 0) return `${h} h ${m} min`;
  return total < 1 ? 'less than a minute' : `${m} min`;
}
