/**
 * Local cite model: what is downloaded, where from, and how each file
 * is fetched and checked. Pure helpers (no Electron) so the pins, the
 * resumable download and the server command line are unit-testable;
 * ipc.ts wires them to userData, the settings UI and the server
 * process.
 *
 * Three downloads, none of them in the installer (most people never
 * turn the feature on, and the base model alone is about 2 GB):
 *
 *   - the BASE MODEL, a general 2B-parameter language model in GGUF
 *     form. It is not specific to cites, so it lives in a folder any
 *     local-model feature can share (`text-models`), identified by its
 *     checksum;
 *   - the ADAPTER, a few megabytes of fine-tuning that specializes the
 *     base for cite formatting. It is versioned with the feature;
 *   - the ENGINE, llama.cpp's server, as published upstream for each
 *     platform. It loads base + adapter and answers chat-completions
 *     requests on a loopback port.
 *
 * Everything is pinned by SHA-256: a file that does not match is
 * discarded, never run or loaded.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface PinnedFile {
  file: string;
  url: string;
  sha256: string;
  bytes: number;
}

/** Where the model files are published: release attachments on a
 *  repository that holds nothing else. Not the app's own repository,
 *  whose release list the updater and the web app's download button
 *  read newest-first and expect to hold installers. */
const MODEL_RELEASE = 'https://github.com/ant981228/cardmirror-models/releases/download/text-models-1';

/** The base model: Qwen3.5-2B (Apache-2.0), 8-bit GGUF. The adapter was
 *  trained against these weights and is stored in this file's tensor
 *  layout; a GGUF of the same model from a different converter can name
 *  its tensors differently, and the adapter will not load on it. The
 *  filename and checksum are what another program sharing `text-models`
 *  looks for, so neither changes without a new pin. */
export const BASE_MODEL: PinnedFile = {
  file: 'qwen35-2b-q8_0.gguf',
  url: `${MODEL_RELEASE}/qwen35-2b-q8_0.gguf`,
  sha256: '829e2feabd9976c6da2b098dbe59ff84da29bbe927f44350098fc542ec96abf3',
  bytes: 2_076_673_088,
};

/** Bumped whenever a retrained adapter ships; the folder is named for
 *  it, so an update downloads fresh and the old one is swept. */
export const ADAPTER_VERSION = '1';
export const ADAPTER: PinnedFile = {
  file: 'adapter-1.lora.gguf',
  url: `${MODEL_RELEASE}/adapter-1.lora.gguf`,
  sha256: 'f8cbca7599e2363294077394aa280e2866844a8d1667ce92c86fbeea43ab5555',
  bytes: 12_799_040,
};

/** Pinned llama.cpp build. The adapter was validated on exactly this
 *  one; newer builds are adopted deliberately, with a re-run of that
 *  validation, not by tracking "latest". */
export const ENGINE_BUILD = 'b12977';
const ENGINE_RELEASE = `https://github.com/ggml-org/llama.cpp/releases/download/${ENGINE_BUILD}`;
const ENGINE_ASSETS: Record<string, { name: string; sha256: string; bytes: number }> = {
  'darwin-arm64': {
    name: 'bin-macos-arm64.tar.gz',
    sha256: '3eca6041c3a4e1a42c56136c34b88c55f5dc52028b8947f3e688548de1d7b1c9',
    bytes: 17_066_377,
  },
  'darwin-x64': {
    name: 'bin-macos-x64.tar.gz',
    sha256: '3c8fd1a9910907f13bb47481499222bad2ad47d23772347cb1c16663ace83a0f',
    bytes: 12_780_508,
  },
  // Linux and Windows get the Vulkan builds: one modest download that
  // uses whatever GPU the machine has (any vendor) and falls back to
  // the CPU where there is none. The vendor-specific builds are faster
  // still but several hundred megabytes each, for a one-line answer.
  'linux-x64': {
    name: 'bin-ubuntu-vulkan-x64.tar.gz',
    sha256: '0c594d3959fc30b3bec61f7a6a488552bc78d97f3793ebd9e96400a4c168381a',
    bytes: 36_505_403,
  },
  'linux-arm64': {
    name: 'bin-ubuntu-vulkan-arm64.tar.gz',
    sha256: 'de471cf4f19b56cf41e08ea224ab821977a5d04073e493719e1b37fea0148611',
    bytes: 29_302_450,
  },
  'win32-x64': {
    name: 'bin-win-vulkan-x64.zip',
    sha256: '7eb25d19b6279242eadcd6bca45a1ffb2660b7de7fe074014ae6e2dc739c511f',
    bytes: 38_599_391,
  },
  // Windows on ARM stays on the CPU build: the Vulkan drivers for
  // those graphics chips are the least proven with this engine, and
  // the CPUs are quick enough for a model this size.
  'win32-arm64': {
    name: 'bin-win-cpu-arm64.zip',
    sha256: '623c2062368a14660c16d837c6b9c71e36981f21ed0bb80e226ac631552f0782',
    bytes: 13_533_655,
  },
};

/** The engine archive for a host, or null where upstream publishes none. */
export function engineAsset(
  platform: string = process.platform,
  arch: string = process.arch,
): PinnedFile | null {
  const a = ENGINE_ASSETS[`${platform}-${arch}`];
  if (!a) return null;
  const file = `llama-${ENGINE_BUILD}-${a.name}`;
  return { file, url: `${ENGINE_RELEASE}/${file}`, sha256: a.sha256, bytes: a.bytes };
}

export function serverBinaryName(platform: string = process.platform): string {
  return platform === 'win32' ? 'llama-server.exe' : 'llama-server';
}

/** Upstream's archives differ in layout (a versioned top folder on
 *  macOS and Linux, flat on Windows), so look for the server a few
 *  levels down instead of assuming a path. */
export function findServerBinary(dir: string, platform: string = process.platform, depth = 3): string | null {
  const want = serverBinaryName(platform);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of entries) {
    if (e.isFile() && e.name === want) return path.join(dir, e.name);
  }
  if (depth <= 0) return null;
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const hit = findServerBinary(path.join(dir, e.name), platform, depth - 1);
    if (hit) return hit;
  }
  return null;
}

/** The server command line. These are the flags the adapter was
 *  validated under; in particular the context size bounds memory and
 *  `--reasoning-budget 0` keeps the model from thinking before a
 *  one-line answer. Loopback only — nothing off this machine can reach
 *  the port. `gpu: false` keeps every layer on the CPU, for a machine
 *  whose graphics driver the engine cannot start on. */
export function serverArgs(opts: { model: string; adapter: string; port: number; gpu?: boolean }): string[] {
  return [
    '-m', opts.model,
    '--lora', opts.adapter,
    '--host', '127.0.0.1',
    '--port', String(opts.port),
    '-c', '4096',
    '-ngl', opts.gpu === false ? '0' : '99',
    '--jinja',
    '--reasoning-budget', '0',
  ];
}

export async function sha256File(file: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    fs.createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', resolve)
      .on('error', reject);
  });
  return hash.digest('hex');
}

/** Present = the finished file at its pinned size. The checksum was
 *  verified when the file was put there (a download is only renamed
 *  into place after it matches), and hashing 2 GB on every settings
 *  open would cost seconds. */
export function pinnedPresent(dir: string, pin: PinnedFile): boolean {
  try {
    return fs.statSync(path.join(dir, pin.file)).size === pin.bytes;
  } catch {
    return false;
  }
}

/** Written beside an installed adapter: the base model file it loads
 *  on. An adapter only works with the base it was trained against, so
 *  an adapter kept in use after a build pins a different base needs to
 *  know which file that was. */
export const ADAPTER_BASE_NOTE = 'base.json';
/** The base of adapters installed before the note existed. */
const FIRST_BASE_FILE = 'qwen35-2b-q8_0.gguf';

export function writeAdapterBaseNote(adapterDir: string, baseFile: string): void {
  fs.writeFileSync(path.join(adapterDir, ADAPTER_BASE_NOTE), JSON.stringify({ base: baseFile }));
}

function adapterBaseFile(adapterDir: string): string {
  try {
    const note = JSON.parse(fs.readFileSync(path.join(adapterDir, ADAPTER_BASE_NOTE), 'utf8')) as { base?: unknown };
    if (typeof note.base === 'string' && note.base && path.basename(note.base) === note.base) return note.base;
  } catch {
    /* no note: installed before there was one */
  }
  return FIRST_BASE_FILE;
}

/** Folders under `root` other than `current`, most recently changed
 *  first. Skips the staging folder of an engine being unpacked. */
function otherFolders(root: string, current: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && e.name !== current && !e.name.endsWith('.extract'))
    .map((e) => {
      const dir = path.join(root, e.name);
      return { dir, at: fs.statSync(dir).mtimeMs };
    })
    .sort((a, b) => b.at - a.at)
    .map((e) => e.dir);
}

/** The files one model server runs on. */
export interface InstalledSet {
  server: string;
  adapter: string;
  model: string;
}

export interface SetLocations {
  engineRoot: string;
  adapterRoot: string;
  textModelsDir: string;
  platform?: string;
}

/** The server binary of the pinned engine build, or null. */
function pinnedServer(loc: SetLocations): string | null {
  return findServerBinary(path.join(loc.engineRoot, ENGINE_BUILD), loc.platform);
}

/** Everything this build pins, complete on disk — or null. */
export function pinnedSet(loc: SetLocations): InstalledSet | null {
  const server = pinnedServer(loc);
  const adapterDir = path.join(loc.adapterRoot, ADAPTER_VERSION);
  if (!server || !pinnedPresent(adapterDir, ADAPTER) || !pinnedPresent(loc.textModelsDir, BASE_MODEL)) return null;
  return {
    server,
    adapter: path.join(adapterDir, ADAPTER.file),
    model: path.join(loc.textModelsDir, BASE_MODEL.file),
  };
}

/**
 * A working set left by an earlier build, for the time between an app
 * update that pins a newer adapter, engine or base and the download of
 * it: the cite tools keep answering from what is already on disk.
 *
 * Each piece is the earlier one where there is one, and the pinned one
 * where that piece did not change. Null when nothing earlier is
 * installed (a first download, or one interrupted part-way), and when
 * any piece of the earlier set is gone.
 */
export function earlierSet(loc: SetLocations): InstalledSet | null {
  let earlier = false;

  let server: string | null = null;
  for (const dir of otherFolders(loc.engineRoot, ENGINE_BUILD)) {
    server = findServerBinary(dir, loc.platform);
    if (server) break;
  }
  if (server) earlier = true;
  else server = pinnedServer(loc);
  if (!server) return null;

  let adapter: string | null = null;
  let baseFile = BASE_MODEL.file;
  for (const dir of otherFolders(loc.adapterRoot, ADAPTER_VERSION)) {
    let name: string | undefined;
    try {
      name = fs.readdirSync(dir).find((f) => f.endsWith('.lora.gguf'));
    } catch {
      name = undefined;
    }
    if (!name) continue;
    adapter = path.join(dir, name);
    baseFile = adapterBaseFile(dir);
    break;
  }
  if (adapter) {
    earlier = true;
  } else {
    const dir = path.join(loc.adapterRoot, ADAPTER_VERSION);
    if (!pinnedPresent(dir, ADAPTER)) return null;
    adapter = path.join(dir, ADAPTER.file);
  }

  const model = path.join(loc.textModelsDir, baseFile);
  if (baseFile === BASE_MODEL.file) {
    if (!pinnedPresent(loc.textModelsDir, BASE_MODEL)) return null;
  } else {
    try {
      if (!fs.statSync(model).isFile()) return null;
    } catch {
      return null;
    }
    earlier = true;
  }
  return earlier ? { server, adapter, model } : null;
}

export interface DownloadProgress {
  receivedBytes: number;
  totalBytes: number;
  verifying?: boolean;
}

/**
 * Download `pin` into `dir`, resuming a previous partial download and
 * verifying the checksum before the file takes its final name.
 *
 * The bytes go to `<file>.part`. A second attempt asks the server for
 * only what is missing (`Range`); a server that ignores the range and
 * answers 200 simply restarts the file. Only a `.part` whose SHA-256
 * matches the pin is renamed into place — so the final name never
 * holds a truncated or tampered file, and two programs sharing the
 * folder never see a half-written model as complete.
 */
export async function downloadPinned(
  dir: string,
  pin: PinnedFile,
  onProgress: (p: DownloadProgress) => void = () => {},
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<void> {
  if (pinnedPresent(dir, pin)) return;
  if (!pin.url.startsWith('https://')) throw new Error(`Refusing a non-https download (${pin.file}).`);
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, pin.file);
  const part = `${dest}.part`;

  let have = 0;
  try {
    have = fs.statSync(part).size;
  } catch {
    have = 0;
  }
  if (have > pin.bytes) {
    fs.rmSync(part, { force: true });
    have = 0;
  }

  if (have < pin.bytes) {
    const res = await fetchImpl(pin.url, {
      redirect: 'follow',
      headers: have > 0 ? { Range: `bytes=${have}-` } : undefined,
      signal,
    });
    if (res.status === 416) {
      // The partial file no longer lines up with what the server has.
      fs.rmSync(part, { force: true });
      throw new Error(`The download of ${pin.file} could not be resumed - try again.`);
    }
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} downloading ${pin.file}`);
    const resumed = res.status === 206;
    if (!resumed) have = 0;
    const out = fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' });
    const reader = res.body.getReader();
    let received = have;
    let lastPct = -1;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        await new Promise<void>((resolve, reject) =>
          out.write(Buffer.from(value), (err) => (err ? reject(err) : resolve())),
        );
        const pct = Math.floor((received / pin.bytes) * 100);
        if (pct !== lastPct) {
          lastPct = pct;
          onProgress({ receivedBytes: received, totalBytes: pin.bytes });
        }
      }
    } finally {
      await new Promise<void>((resolve) => out.end(() => resolve()));
    }
  }

  onProgress({ receivedBytes: pin.bytes, totalBytes: pin.bytes, verifying: true });
  const size = fs.statSync(part).size;
  const actual = size === pin.bytes ? await sha256File(part) : '';
  if (actual !== pin.sha256) {
    // A short file is an interrupted download and worth resuming; a
    // full-length file with the wrong checksum is not.
    if (size >= pin.bytes) fs.rmSync(part, { force: true });
    throw new Error(
      size < pin.bytes
        ? `The download of ${pin.file} was interrupted - try again to resume it.`
        : `${pin.file} failed its integrity check and was discarded - try again.`,
    );
  }
  fs.renameSync(part, dest);
}

/** Windows' exit status for a program that could not load a DLL it
 *  links against (STATUS_DLL_NOT_FOUND), as Node reports it. */
export const WINDOWS_DLL_NOT_FOUND = 0xc0000135;

/** Why the engine exited before it could serve, in words for the
 *  person. `missingRuntime` marks the one cause a retry cannot fix:
 *  the upstream Windows builds link Microsoft's Visual C++ runtime
 *  dynamically and do not ship it, so a machine without it (common on
 *  Windows on ARM, where little else installs the ARM copy) cannot
 *  start the engine at all. */
export function startFailure(
  code: number | null,
  tail: string,
  platform: string = process.platform,
  arch: string = process.arch,
): { message: string; missingRuntime: boolean } {
  if (platform === 'win32' && code === WINDOWS_DLL_NOT_FOUND) {
    const build = arch === 'arm64' ? 'arm64' : 'x64';
    return {
      missingRuntime: true,
      message:
        `This computer is missing Microsoft's Visual C++ runtime, which the model engine needs. ` +
        `Install it from https://aka.ms/vs/17/release/vc_redist.${build}.exe and try again.`,
    };
  }
  const last = tail.trim().split('\n').slice(-3).join(' ').slice(0, 300);
  return { missingRuntime: false, message: `The model engine failed to start.${last ? ` (${last})` : ''}` };
}
