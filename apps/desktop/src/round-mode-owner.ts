/**
 * Round Mode OWNER — the main-process side of the Round Mode ledger
 * (src/editor/round-mode/round-store.ts).
 *
 * Holds the one canonical state (`round-mode.json`) and the round's log
 * (`round-mode-log.jsonl`, one chained record per line), applies the
 * operations windows send, and tells the caller after each change so it
 * can broadcast the state to every window. Operations run one at a
 * time. A record is appended to the log before the state that counts it
 * is written, so a crash between the two leaves a record the state has
 * not counted yet; loading adopts such records rather than failing the
 * chain over a crash.
 *
 * Nothing in the app deletes the log except ending the round.
 *
 * Bundled by esbuild (imports the shared ledger from src/editor, outside
 * the desktop tsconfig's rootDir); main.ts requires the bundle.
 */
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import {
  genesisSeed,
  isRoundOp,
  onceKeys,
  parseRoundState,
  reduceRound,
  splitLog,
  type RoundAppInfo,
  type RoundOp,
  type RoundState,
} from '../../../src/editor/round-mode/round-store.js';

export const ROUND_STATE_FILE = 'round-mode.json';
export const ROUND_LOG_FILE = 'round-mode-log.jsonl';

export interface RoundModeOwnerOptions {
  /** The app's data directory (`app.getPath('userData')`). */
  dir: string;
  /** This build, noted when the app starts during a round. */
  info: RoundAppInfo;
  /** Called with the canonical state after every change. */
  onChanged?: (json: string) => void;
  /** Clock (tests). */
  now?: () => number;
}

export interface RoundModeOwner {
  /** The canonical state (loads the files on first use). */
  read(): Promise<string>;
  /** Apply one operation; resolves with the resulting state. Rejects a
   *  malformed operation without touching anything. */
  apply(op: unknown): Promise<string>;
  /** The round's log, one record per line ('' when no round is on). */
  readLog(): Promise<string>;
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

function isEnoent(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

export function createRoundModeOwner(opts: RoundModeOwnerOptions): RoundModeOwner {
  const stateFile = path.join(opts.dir, ROUND_STATE_FILE);
  const logFile = path.join(opts.dir, ROUND_LOG_FILE);
  const now = opts.now ?? (() => Date.now());

  let state: RoundState = parseRoundState(null);
  let once = new Set<string>();
  let loading: Promise<void> | null = null;
  let tail: Promise<unknown> = Promise.resolve();

  async function readLogText(): Promise<string> {
    try {
      return await fs.readFile(logFile, 'utf8');
    } catch (err) {
      if (!isEnoent(err)) console.warn('round-mode: could not read the log:', err);
      return '';
    }
  }

  async function writeState(): Promise<void> {
    await fs.mkdir(opts.dir, { recursive: true });
    const tmp = `${stateFile}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(state));
    await fs.rename(tmp, stateFile);
  }

  async function run(op: RoundOp): Promise<void> {
    const effect = await reduceRound(state, op, sha256, (key) => once.has(key));
    if (effect.state === state) return;
    await fs.mkdir(opts.dir, { recursive: true });
    if (effect.log === 'new') {
      await fs.writeFile(logFile, '');
      once = new Set();
    }
    if (effect.append.length) await fs.appendFile(logFile, effect.append.map((l) => `${l}\n`).join(''));
    if (effect.log === 'clear') {
      await fs.rm(logFile, { force: true });
      once = new Set();
    }
    if (op.op === 'append' && op.once !== undefined) once.add(op.once);
    state = effect.state;
    await writeState();
    opts.onChanged?.(JSON.stringify(state));
  }

  async function load(): Promise<void> {
    try {
      state = parseRoundState(await fs.readFile(stateFile, 'utf8'));
    } catch (err) {
      if (!isEnoent(err)) console.warn('round-mode: could not read the state:', err);
    }
    if (!state.active) return;
    const lines = splitLog(await readLogText());
    once = onceKeys(lines);
    if (lines.length > state.active.count) {
      // Records written just before a crash, not yet counted: adopt them.
      let head = sha256(genesisSeed(state.active.id, state.active.startedAt));
      for (const line of lines) head = sha256(`${head}\n${line}`);
      state = { ...state, active: { ...state.active, count: lines.length, head } };
      await writeState();
    }
    await run({ op: 'append', at: now(), entry: { k: 'launch', ...opts.info } });
  }
  const ensureLoaded = (): Promise<void> => (loading ??= load().catch((err) => console.warn('round-mode: load failed:', err)));

  const queue = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = tail.catch(() => {}).then(fn);
    tail = next;
    return next;
  };

  return {
    read: () =>
      queue(async () => {
        await ensureLoaded();
        return JSON.stringify(state);
      }),
    apply: (op) =>
      queue(async () => {
        if (!isRoundOp(op)) throw new Error('round-mode: malformed operation');
        await ensureLoaded();
        await run(op);
        return JSON.stringify(state);
      }),
    readLog: () =>
      queue(async () => {
        await ensureLoaded();
        return state.active ? readLogText() : '';
      }),
  };
}
