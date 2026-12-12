/**
 * Local cite model IPC: the one-time download, and the model server the
 * cite tools talk to.
 *
 * The renderer never sees an address or a port. It asks for a chat
 * completion; main makes sure the pieces are on disk, starts llama.cpp's
 * server on a free loopback port the first time (a few seconds to load
 * the model), forwards the request, and stops the server again after it
 * has sat idle — a loaded model holds about 2.5 GB of memory, which is
 * not worth keeping for someone who reformatted one cite an hour ago.
 *
 * Where things live under userData:
 *   text-models/            the base model — shared, see runtime.ts
 *   cite-adapter/<version>/ the cite fine-tune
 *   cite-engine/<build>/    llama.cpp, unpacked
 * Older adapter versions and engine builds are swept once the current
 * one is complete.
 */
import { app, ipcMain } from 'electron';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { localLlmChat, type LocalLlmChatResult } from '../local-llm.js';
import {
  ADAPTER,
  ADAPTER_VERSION,
  BASE_MODEL,
  ENGINE_BUILD,
  downloadPinned,
  engineAsset,
  findServerBinary,
  pinnedPresent,
  serverArgs,
  startFailure,
  sha256File,
  type PinnedFile,
} from './runtime.js';

/** Stop the server after this long without a request. */
const IDLE_STOP_MS = 10 * 60_000;
/** Loading 2 GB from a cold disk on a slow machine. */
const START_TIMEOUT_MS = 120_000;

// CARDMIRROR_TEXT_MODELS_DIR / CARDMIRROR_CITE_DIR relocate the folders
// (dev, diagnosis). CARDMIRROR_CITE_ADAPTER_FILE installs the adapter
// from a local file instead of the network — still checksum-verified —
// for testing a build before its adapter is published.
function textModelsDir(): string {
  return process.env.CARDMIRROR_TEXT_MODELS_DIR || path.join(app.getPath('userData'), 'text-models');
}
function citeRoot(): string {
  return process.env.CARDMIRROR_CITE_DIR || app.getPath('userData');
}
function adapterRoot(): string {
  return path.join(citeRoot(), 'cite-adapter');
}
function adapterDir(): string {
  return path.join(adapterRoot(), ADAPTER_VERSION);
}
function engineRoot(): string {
  return path.join(citeRoot(), 'cite-engine');
}
function engineDir(): string {
  return path.join(engineRoot(), ENGINE_BUILD);
}

function enginePresent(): boolean {
  return findServerBinary(engineDir()) !== null;
}
function ready(): boolean {
  return enginePresent() && pinnedPresent(adapterDir(), ADAPTER) && pinnedPresent(textModelsDir(), BASE_MODEL);
}
function pendingDownloadMB(): number {
  const engine = hostEngine();
  const bytes =
    (enginePresent() || !engine ? 0 : engine.bytes) +
    (pinnedPresent(adapterDir(), ADAPTER) ? 0 : ADAPTER.bytes) +
    (pinnedPresent(textModelsDir(), BASE_MODEL) ? 0 : BASE_MODEL.bytes);
  return Math.round(bytes / 1e6);
}

// ─── Download ─────────────────────────────────────────────────────

type Part = 'engine' | 'adapter' | 'model';
let downloadInFlight = false;

function progressTo(sender: Electron.WebContents, part: Part) {
  return (p: { receivedBytes: number; totalBytes: number; verifying?: boolean }): void => {
    if (sender.isDestroyed()) return;
    sender.send('cite-model:download-progress', {
      part,
      pct: Math.min(100, Math.floor((p.receivedBytes / p.totalBytes) * 100)),
      receivedMB: Math.round(p.receivedBytes / 1e6),
      totalMB: Math.round(p.totalBytes / 1e6),
      verifying: !!p.verifying,
    });
  };
}

/** bsdtar (macOS, Linux, Windows 10+) reads both .tar.gz and .zip. */
async function extractArchive(archive: string, dir: string): Promise<void> {
  await new Promise<void>((resolve, reject) =>
    execFile('tar', ['-xf', archive, '-C', dir], (err) => (err ? reject(err) : resolve())),
  );
}

function sweepExcept(root: string, keep: string): void {
  try {
    for (const entry of fs.readdirSync(root)) {
      if (entry !== keep) fs.rmSync(path.join(root, entry), { recursive: true, force: true });
    }
  } catch {
    /* nothing to sweep */
  }
}

/** Archive to a staging folder, verified, unpacked, and moved into
 *  place only when the server binary is really there. */
async function downloadEngine(sender: Electron.WebContents, asset: PinnedFile): Promise<void> {
  const root = engineRoot();
  const stage = path.join(root, `${ENGINE_BUILD}.extract`);
  fs.mkdirSync(root, { recursive: true });
  try {
    await downloadPinned(root, asset, progressTo(sender, 'engine'));
    fs.rmSync(stage, { recursive: true, force: true });
    fs.mkdirSync(stage, { recursive: true });
    await extractArchive(path.join(root, asset.file), stage);
    if (!findServerBinary(stage)) throw new Error('The model engine archive did not contain the server.');
    fs.rmSync(engineDir(), { recursive: true, force: true });
    fs.renameSync(stage, engineDir());
  } finally {
    fs.rmSync(path.join(root, asset.file), { force: true });
    fs.rmSync(stage, { recursive: true, force: true });
  }
  sweepExcept(root, ENGINE_BUILD);
}

async function installAdapter(sender: Electron.WebContents): Promise<void> {
  const local = process.env.CARDMIRROR_CITE_ADAPTER_FILE;
  if (local) {
    if ((await sha256File(local)) !== ADAPTER.sha256) {
      throw new Error('CARDMIRROR_CITE_ADAPTER_FILE does not match the pinned adapter.');
    }
    fs.mkdirSync(adapterDir(), { recursive: true });
    fs.copyFileSync(local, path.join(adapterDir(), ADAPTER.file));
  } else {
    await downloadPinned(adapterDir(), ADAPTER, progressTo(sender, 'adapter'));
  }
  sweepExcept(adapterRoot(), ADAPTER_VERSION);
}

/** Smallest first, so a wrong platform or an unreachable host fails in
 *  seconds and not after 2 GB. */
async function download(sender: Electron.WebContents): Promise<{ ok: boolean; error?: string }> {
  if (ready()) return { ok: true };
  if (downloadInFlight) return { ok: false, error: 'A download is already in progress.' };
  const engine = hostEngine();
  if (!engine) return { ok: false, error: 'The local cite model is not available for this kind of computer.' };
  downloadInFlight = true;
  try {
    if (!pinnedPresent(adapterDir(), ADAPTER)) await installAdapter(sender);
    if (!enginePresent()) await downloadEngine(sender, engine);
    await downloadPinned(textModelsDir(), BASE_MODEL, progressTo(sender, 'model'));
    return ready() ? { ok: true } : { ok: false, error: 'The download finished but the files are incomplete.' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    downloadInFlight = false;
  }
}

// ─── Server ───────────────────────────────────────────────────────

interface Running {
  child: ChildProcess;
  port: number;
}
let running: Running | null = null;
let starting: Promise<Running> | null = null;
let idleTimer: NodeJS.Timeout | null = null;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => (port ? resolve(port) : reject(new Error('no free port'))));
    });
  });
}

export function stopCiteModelServer(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  const r = running;
  running = null;
  starting = null;
  if (r) {
    console.log('cite-model: server stopped');
    r.child.kill();
  }
}

function touchIdle(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(stopCiteModelServer, IDLE_STOP_MS);
  idleTimer.unref?.();
}

/** The engine for the machine, not for this process: an Intel build of
 *  the app running under translation on an ARM machine (the only
 *  Windows build there is, on Windows on ARM) still gets the native ARM
 *  engine, which is several times faster than a translated one and does
 *  not depend on the translator's instruction-set coverage. */
function hostEngine(): PinnedFile | null {
  return engineAsset(process.platform, hostArch());
}

function hostArch(): string {
  return app.runningUnderARM64Translation ? 'arm64' : process.arch;
}

/** The engine cannot run until something is installed; trying again
 *  without the GPU would fail the same way. */
class MissingRuntimeError extends Error {}

/** Set once a start with the GPU failed and a CPU-only start worked,
 *  so later starts this session skip the failing attempt. */
let cpuOnly = false;

async function start(): Promise<Running> {
  if (cpuOnly) return startWith(false);
  try {
    return await startWith(true);
  } catch (err) {
    // Stopped (quit, delete) while loading: not a driver problem.
    if (!starting) throw err;
    if (err instanceof MissingRuntimeError) throw err;
    console.error(`cite-model: start with GPU failed, retrying on CPU (${err instanceof Error ? err.message : err})`);
    const r = await startWith(false);
    cpuOnly = true;
    return r;
  }
}

async function startWith(gpu: boolean): Promise<Running> {
  const bin = findServerBinary(engineDir());
  if (!bin) throw new Error('The model engine is missing.');
  const port = await freePort();
  const args = serverArgs({
    model: path.join(textModelsDir(), BASE_MODEL.file),
    adapter: path.join(adapterDir(), ADAPTER.file),
    port,
    gpu,
  });
  const t0 = Date.now();
  // cwd beside the binary: on Windows its DLLs resolve from there.
  const child = spawn(bin, args, { cwd: path.dirname(bin), stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let tail = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    tail = (tail + chunk.toString('utf8')).slice(-2000);
  });
  const me: Running = { child, port };
  let exited = false;
  let exitCode: number | null = null;
  child.once('exit', (code) => {
    exited = true;
    exitCode = code;
    if (running === me) {
      console.error(`cite-model: server exited (code ${code})`);
      running = null;
    }
  });
  child.once('error', () => {
    exited = true;
  });

  // /health answers 503 while the model loads and 200 once it can serve.
  for (;;) {
    if (exited) {
      const why = startFailure(exitCode, tail, process.platform, hostArch());
      throw why.missingRuntime ? new MissingRuntimeError(why.message) : new Error(why.message);
    }
    if (Date.now() - t0 > START_TIMEOUT_MS) {
      child.kill();
      throw new Error('The model took too long to load.');
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) break;
    } catch {
      /* not listening yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  console.log(`cite-model: server ready on port ${port} in ${Date.now() - t0} ms${gpu ? '' : ' (CPU only)'}`);
  return me;
}

async function ensureServer(): Promise<Running> {
  if (running) return running;
  if (!starting) {
    const attempt = start().then(
      (r) => {
        if (starting === attempt) {
          running = r;
          starting = null;
        } else {
          // Stopped (quit, delete) while it was loading.
          r.child.kill();
        }
        return r;
      },
      (err) => {
        if (starting === attempt) starting = null;
        throw err;
      },
    );
    starting = attempt;
  }
  return starting;
}

export type CiteModelChatResult =
  | LocalLlmChatResult
  | { ok: false; error: 'not-installed' | 'start-failed'; message: string };

async function chat(payload: unknown): Promise<CiteModelChatResult> {
  const p = (payload ?? {}) as { body?: unknown; timeoutMs?: unknown };
  if (typeof p.body !== 'string') return { ok: false, error: 'bad-request', message: 'Malformed request.' };
  if (!ready()) return { ok: false, error: 'not-installed', message: '' };
  let server: Running;
  try {
    server = await ensureServer();
  } catch (err) {
    return { ok: false, error: 'start-failed', message: err instanceof Error ? err.message : String(err) };
  }
  touchIdle();
  const result = await localLlmChat({
    url: `http://127.0.0.1:${server.port}/v1/chat/completions`,
    body: p.body,
    timeoutMs: p.timeoutMs,
  });
  touchIdle();
  return result;
}

export function registerCiteModelIpc(): void {
  ipcMain.handle('host:cite-model-info', async () => ({
    supported: hostEngine() !== null,
    present: ready(),
    downloading: downloadInFlight,
    sizeMB: pendingDownloadMB(),
  }));

  ipcMain.handle('host:cite-model-download', async (event) => download(event.sender));

  ipcMain.handle('host:cite-model-delete', async () => {
    if (downloadInFlight) return { ok: false, error: 'A download is in progress.' };
    try {
      stopCiteModelServer();
      fs.rmSync(adapterRoot(), { recursive: true, force: true });
      fs.rmSync(engineRoot(), { recursive: true, force: true });
      fs.rmSync(path.join(textModelsDir(), BASE_MODEL.file), { force: true });
      fs.rmSync(path.join(textModelsDir(), `${BASE_MODEL.file}.part`), { force: true });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('host:cite-model-unload', async () => {
    const wasLoaded = running !== null || starting !== null;
    stopCiteModelServer();
    return { wasLoaded };
  });

  ipcMain.handle('host:cite-model-chat', async (_event, payload: unknown) => chat(payload));

  // A child process outlives a parent that exits without killing it.
  app.on('will-quit', stopCiteModelServer);
  process.on('exit', stopCiteModelServer);
}
