/**
 * Local cite model runtime: the per-platform engine pins, finding the
 * server in an unpacked archive, the server command line, and the
 * resumable, checksum-verified download (the final filename only ever
 * holds a file that matched its pin).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ADAPTER,
  BASE_MODEL,
  ENGINE_BUILD,
  downloadPinned,
  engineAsset,
  findServerBinary,
  pinnedPresent,
  serverArgs,
  startFailure,
  WINDOWS_DLL_NOT_FOUND,
  type PinnedFile,
} from '../../apps/desktop/src/cite-model/runtime.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cite-model-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const DATA = Buffer.from('0123456789'.repeat(50));
const pin = (over: Partial<PinnedFile> = {}): PinnedFile => ({
  file: 'model.bin',
  url: 'https://example.test/model.bin',
  sha256: crypto.createHash('sha256').update(DATA).digest('hex'),
  bytes: DATA.length,
  ...over,
});
/** A server that honours Range unless told not to. */
function server(opts: { ignoreRange?: boolean; data?: Buffer } = {}) {
  const data = opts.data ?? DATA;
  return vi.fn((_url: string, init?: RequestInit) => {
    const range = (init?.headers as Record<string, string> | undefined)?.Range;
    const from = range && !opts.ignoreRange ? Number(/bytes=(\d+)-/.exec(range)![1]) : 0;
    if (from >= data.length && range && !opts.ignoreRange) return Promise.resolve(new Response(null, { status: 416 }));
    return Promise.resolve(new Response(new Uint8Array(data.subarray(from)), { status: from > 0 ? 206 : 200 }));
  });
}

describe('pins', () => {
  it('every pinned download is https with a full SHA-256 and a size', () => {
    const engines = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64', 'win32-arm64'].map((k) => {
      const [platform, arch] = k.split('-') as [string, string];
      return engineAsset(platform, arch)!;
    });
    for (const p of [BASE_MODEL, ADAPTER, ...engines]) {
      expect(p.url.startsWith('https://')).toBe(true);
      expect(p.url.endsWith(`/${p.file}`)).toBe(true);
      expect(p.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(p.bytes).toBeGreaterThan(1_000_000);
    }
    expect(new Set(engines.map((e) => e.sha256)).size).toBe(engines.length);
    for (const e of engines) expect(e.url).toContain(`/${ENGINE_BUILD}/llama-${ENGINE_BUILD}-bin-`);
  });

  it('the model files are not published on the app repository', () => {
    // Its release list is read newest-first by the updater and the web
    // app's download button, which expect installers there.
    for (const p of [BASE_MODEL, ADAPTER]) {
      expect(p.url).toMatch(/^https:\/\/github\.com\/ant981228\/[^/]+\/releases\/download\//);
      expect(p.url).not.toContain('/ant981228/cardmirror/');
    }
  });

  it('has no engine for a platform upstream does not build', () => {
    expect(engineAsset('freebsd', 'x64')).toBeNull();
    expect(engineAsset('linux', 'ia32')).toBeNull();
  });
});

describe('findServerBinary + serverArgs', () => {
  it('finds the server under a versioned top folder or at the root', () => {
    const nested = path.join(dir, 'a', `llama-${ENGINE_BUILD}`);
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(nested, 'llama-server'), '');
    expect(findServerBinary(path.join(dir, 'a'), 'darwin')).toBe(path.join(nested, 'llama-server'));
    const flat = path.join(dir, 'b');
    fs.mkdirSync(flat);
    fs.writeFileSync(path.join(flat, 'llama-server.exe'), '');
    expect(findServerBinary(flat, 'win32')).toBe(path.join(flat, 'llama-server.exe'));
    expect(findServerBinary(flat, 'darwin')).toBeNull();
    expect(findServerBinary(path.join(dir, 'missing'))).toBeNull();
  });

  it('serves on loopback only, with the model and its adapter', () => {
    const args = serverArgs({ model: '/m/base.gguf', adapter: '/a/cite.gguf', port: 40123 });
    expect(args.slice(0, 4)).toEqual(['-m', '/m/base.gguf', '--lora', '/a/cite.gguf']);
    expect(args[args.indexOf('--host') + 1]).toBe('127.0.0.1');
    expect(args[args.indexOf('--port') + 1]).toBe('40123');
  });

  it('offloads to the GPU unless told to stay on the CPU', () => {
    const base = { model: '/m/base.gguf', adapter: '/a/cite.gguf', port: 1 };
    const ngl = (a: string[]) => a[a.indexOf('-ngl') + 1];
    expect(ngl(serverArgs(base))).toBe('99');
    expect(ngl(serverArgs({ ...base, gpu: false }))).toBe('0');
  });

  it('uses GPU-capable engine builds on Windows and Linux', () => {
    for (const [p, a] of [['win32', 'x64'], ['linux', 'x64'], ['linux', 'arm64']]) {
      expect(engineAsset(p, a)!.file).toContain('vulkan');
    }
    expect(engineAsset('win32', 'arm64')!.file).toContain('win-cpu-arm64');
  });
});

describe('downloadPinned', () => {
  it('downloads, verifies, and only then gives the file its final name', async () => {
    const seen: number[] = [];
    await downloadPinned(dir, pin(), (p) => seen.push(p.receivedBytes), server() as never);
    expect(fs.readFileSync(path.join(dir, 'model.bin')).equals(DATA)).toBe(true);
    expect(fs.existsSync(path.join(dir, 'model.bin.part'))).toBe(false);
    expect(pinnedPresent(dir, pin())).toBe(true);
    expect(seen.at(-1)).toBe(DATA.length);
  });

  it('does nothing when the file is already there', async () => {
    fs.writeFileSync(path.join(dir, 'model.bin'), DATA);
    const fetchImpl = server();
    await downloadPinned(dir, pin(), undefined, fetchImpl as never);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('resumes a partial download with a Range request', async () => {
    fs.writeFileSync(path.join(dir, 'model.bin.part'), DATA.subarray(0, 123));
    const fetchImpl = server();
    await downloadPinned(dir, pin(), undefined, fetchImpl as never);
    expect((fetchImpl.mock.calls[0]![1]!.headers as Record<string, string>).Range).toBe('bytes=123-');
    expect(fs.readFileSync(path.join(dir, 'model.bin')).equals(DATA)).toBe(true);
  });

  it('restarts the file when the server ignores the Range', async () => {
    fs.writeFileSync(path.join(dir, 'model.bin.part'), Buffer.from('garbage-from-before'));
    await downloadPinned(dir, pin(), undefined, server({ ignoreRange: true }) as never);
    expect(fs.readFileSync(path.join(dir, 'model.bin')).equals(DATA)).toBe(true);
  });

  it('verifies a complete partial file without fetching again', async () => {
    fs.writeFileSync(path.join(dir, 'model.bin.part'), DATA);
    const fetchImpl = server();
    await downloadPinned(dir, pin(), undefined, fetchImpl as never);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(pinnedPresent(dir, pin())).toBe(true);
  });

  it('discards a full-length file with the wrong checksum and never installs it', async () => {
    const bad = Buffer.from(DATA);
    bad[7] = 0x58;
    await expect(downloadPinned(dir, pin(), undefined, server({ data: bad }) as never)).rejects.toThrow(/integrity check/);
    expect(fs.existsSync(path.join(dir, 'model.bin'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'model.bin.part'))).toBe(false);
  });

  it('keeps a short file for the next attempt to resume', async () => {
    await expect(
      downloadPinned(dir, pin(), undefined, server({ data: DATA.subarray(0, 200) }) as never),
    ).rejects.toThrow(/interrupted/);
    expect(fs.existsSync(path.join(dir, 'model.bin'))).toBe(false);
    expect(fs.statSync(path.join(dir, 'model.bin.part')).size).toBe(200);
    await downloadPinned(dir, pin(), undefined, server() as never);
    expect(fs.readFileSync(path.join(dir, 'model.bin')).equals(DATA)).toBe(true);
  });

  it('reports an HTTP failure and refuses a non-https URL', async () => {
    const notFound = vi.fn(() => Promise.resolve(new Response('no', { status: 404 })));
    await expect(downloadPinned(dir, pin(), undefined, notFound as never)).rejects.toThrow(/HTTP 404/);
    await expect(downloadPinned(dir, pin({ url: 'http://example.test/model.bin' }), undefined, server() as never)).rejects.toThrow(/non-https/);
  });

  it('a partial file larger than the pin is thrown away, not appended to', async () => {
    fs.writeFileSync(path.join(dir, 'model.bin.part'), Buffer.concat([DATA, DATA]));
    await downloadPinned(dir, pin(), undefined, server() as never);
    expect(fs.readFileSync(path.join(dir, 'model.bin')).equals(DATA)).toBe(true);
  });
});

describe('startFailure', () => {
  it('names the missing Visual C++ runtime on Windows, with the installer for the machine', () => {
    const arm = startFailure(WINDOWS_DLL_NOT_FOUND, '', 'win32', 'arm64');
    expect(arm.missingRuntime).toBe(true);
    expect(arm.message).toContain('Visual C++ runtime');
    expect(arm.message).toContain('vc_redist.arm64.exe');
    expect(startFailure(WINDOWS_DLL_NOT_FOUND, '', 'win32', 'x64').message).toContain('vc_redist.x64.exe');
  });

  it('reports any other exit with the end of the engine output', () => {
    const other = startFailure(1, 'a\nb\nfailed to load model\n', 'win32', 'x64');
    expect(other.missingRuntime).toBe(false);
    expect(other.message).toBe('The model engine failed to start. (a b failed to load model)');
    // The same status means nothing special off Windows.
    expect(startFailure(WINDOWS_DLL_NOT_FOUND, '', 'linux', 'x64').missingRuntime).toBe(false);
    expect(startFailure(null, '', 'darwin', 'arm64').message).toBe('The model engine failed to start.');
  });
});
