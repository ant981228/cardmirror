/**
 * Handing a launch to the copy that is already running.
 *
 * Only one process may use a data folder at a time (the
 * single-instance lock). A second launch of the SAME program is
 * handled by Electron: its command line reaches the running copy as a
 * `second-instance` event and the file opens there. But more than one
 * program can be installed against the same data folder (the regular
 * and Lite editions, a release and a test build). When one of those is
 * running and the system starts another, for example because a
 * double-clicked file is associated with it, the newcomer loses the
 * lock and nothing reaches the running copy: on Windows the two do not
 * recognise each other, and on macOS the file arrives as an Apple
 * event that never becomes part of the command line. The click did
 * nothing.
 *
 * So the running copy records where its program is, and a newcomer
 * that loses the lock to a DIFFERENT program starts that program with
 * the file. That second start is now same-program, so the ordinary
 * path delivers it.
 */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

export const INSTANCE_FILE = 'running-instance.json';

export interface RunningInstance {
  /** The program to start to reach the running copy. */
  exec: string;
  /** False for a development run, which cannot be started by path. */
  packaged: boolean;
}

/** What to record for this process. An AppImage runs from a temporary
 *  mount, so its own path is the image, not the binary inside it. */
export function describeSelf(
  execPath: string,
  packaged: boolean,
  env: NodeJS.ProcessEnv = process.env,
): RunningInstance {
  return { exec: env.APPIMAGE || execPath, packaged };
}

export function writeRunningInstance(dir: string, self: RunningInstance): void {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, INSTANCE_FILE), JSON.stringify(self));
  } catch {
    /* without the record a newcomer just exits, as before */
  }
}

export function readRunningInstance(dir: string): RunningInstance | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, INSTANCE_FILE), 'utf8')) as Partial<RunningInstance>;
    if (typeof raw.exec !== 'string' || !path.isAbsolute(raw.exec)) return null;
    return { exec: raw.exec, packaged: raw.packaged === true };
  } catch {
    return null;
  }
}

/** The `.app` a macOS executable lives in, or null. */
export function macBundle(exec: string): string | null {
  const i = exec.indexOf('.app/Contents/MacOS/');
  return i < 0 ? null : exec.slice(0, i + 4);
}

function sameProgram(a: string, b: string, platform: string): boolean {
  const norm = (p: string): string => {
    const n = path.normalize(p);
    return platform === 'win32' || platform === 'darwin' ? n.toLowerCase() : n;
  };
  return norm(a) === norm(b);
}

export interface HandoffCommand {
  command: string;
  args: string[];
}

/**
 * How a newcomer that lost the lock should start the running copy's
 * program, or null when it should simply exit: nothing is recorded,
 * the record is this same program (Electron already delivered the
 * launch), the running copy is a development run, or the program is
 * gone.
 */
export function handoffCommand(
  other: RunningInstance | null,
  self: RunningInstance,
  file: string | null,
  platform: string = process.platform,
  exists: (p: string) => boolean = fs.existsSync,
): HandoffCommand | null {
  if (!other || !other.packaged) return null;
  if (sameProgram(other.exec, self.exec, platform)) return null;
  if (platform === 'darwin') {
    const bundle = macBundle(other.exec);
    if (!bundle || !exists(bundle)) return null;
    // `open` brings a running app forward and delivers the file to it
    // the way a double-click would.
    return { command: '/usr/bin/open', args: file ? ['-a', bundle, file] : ['-a', bundle] };
  }
  if (!exists(other.exec)) return null;
  return { command: other.exec, args: file ? [file] : [] };
}

export function runHandoff(cmd: HandoffCommand): void {
  try {
    spawn(cmd.command, cmd.args, { detached: true, stdio: 'ignore' }).unref();
  } catch {
    /* nothing more to try */
  }
}

/**
 * Whether a live process holds the data folder (macOS and Linux, where
 * the holder leaves a `SingletonLock` link named `<host>-<pid>`).
 *
 * macOS needs to know this BEFORE asking for the lock: a process that
 * asks and is refused never finishes launching, so it never receives
 * the `open-file` event that says which document it was started for.
 */
export function holderAlive(
  dir: string,
  alive: (pid: number) => boolean = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      // EPERM: the process exists but belongs to someone else.
      return (err as NodeJS.ErrnoException).code === 'EPERM';
    }
  },
): boolean {
  try {
    const target = fs.readlinkSync(path.join(dir, 'SingletonLock'));
    const pid = Number(target.slice(target.lastIndexOf('-') + 1));
    return Number.isInteger(pid) && pid > 0 && alive(pid);
  } catch {
    return false;
  }
}

/** Scratch data folders of processes that only passed a launch on. */
export const PASS_FOLDER_PREFIX = 'cardmirror-pass-';

/** Remove scratch folders left behind (one is normally removed by the
 *  process that made it). Only ones older than `minAgeMs`, so a pass
 *  happening right now keeps its folder. */
export function sweepPassFolders(tmp: string, minAgeMs = 60_000, now = Date.now()): void {
  let entries: string[];
  try {
    entries = fs.readdirSync(tmp);
  } catch {
    return;
  }
  for (const name of entries) {
    if (!name.startsWith(PASS_FOLDER_PREFIX)) continue;
    const full = path.join(tmp, name);
    try {
      if (now - fs.statSync(full).mtimeMs >= minAgeMs) fs.rmSync(full, { recursive: true, force: true });
    } catch {
      /* someone else's, or already gone */
    }
  }
}
