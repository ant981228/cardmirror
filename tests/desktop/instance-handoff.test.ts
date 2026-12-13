import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  INSTANCE_FILE,
  describeSelf,
  handoffCommand,
  macBundle,
  readRunningInstance,
  writeRunningInstance,
} from '../../apps/desktop/src/instance-handoff.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const yes = (): boolean => true;
const MAC_A = '/Applications/Alpha.app/Contents/MacOS/Alpha';
const MAC_B = '/Applications/Beta Two.app/Contents/MacOS/Beta Two';

describe('the running copy’s record', () => {
  it('round-trips through the data folder', () => {
    writeRunningInstance(dir, { exec: MAC_A, packaged: true });
    expect(readRunningInstance(dir)).toEqual({ exec: MAC_A, packaged: true });
  });

  it('reads as nothing when absent, malformed, or not an absolute path', () => {
    expect(readRunningInstance(dir)).toBeNull();
    fs.writeFileSync(path.join(dir, INSTANCE_FILE), 'not json');
    expect(readRunningInstance(dir)).toBeNull();
    fs.writeFileSync(path.join(dir, INSTANCE_FILE), JSON.stringify({ exec: 'relative/app', packaged: true }));
    expect(readRunningInstance(dir)).toBeNull();
    fs.writeFileSync(path.join(dir, INSTANCE_FILE), JSON.stringify({ exec: 42 }));
    expect(readRunningInstance(dir)).toBeNull();
  });

  it('treats a missing packaged flag as a development run', () => {
    fs.writeFileSync(path.join(dir, INSTANCE_FILE), JSON.stringify({ exec: MAC_A }));
    expect(readRunningInstance(dir)).toEqual({ exec: MAC_A, packaged: false });
  });

  it('records the AppImage, not the binary inside its mount', () => {
    expect(describeSelf('/tmp/.mount_x/app', true, { APPIMAGE: '/home/u/App.AppImage' }).exec).toBe('/home/u/App.AppImage');
    expect(describeSelf('/opt/App/app', true, {}).exec).toBe('/opt/App/app');
  });
});

describe('macBundle', () => {
  it('finds the .app an executable lives in', () => {
    expect(macBundle(MAC_B)).toBe('/Applications/Beta Two.app');
    expect(macBundle('/usr/local/bin/tool')).toBeNull();
  });
});

describe('handoffCommand', () => {
  const self = { exec: MAC_A, packaged: true };

  it('does nothing when no copy is recorded', () => {
    expect(handoffCommand(null, self, '/f.cmir', 'darwin', yes)).toBeNull();
  });

  it('does nothing when the running copy is this same program', () => {
    expect(handoffCommand({ exec: MAC_A, packaged: true }, self, '/f.cmir', 'darwin', yes)).toBeNull();
    expect(handoffCommand({ exec: MAC_A.toUpperCase(), packaged: true }, self, '/f.cmir', 'darwin', yes)).toBeNull();
    const win = { exec: 'C:\\Apps\\One\\one.exe', packaged: true };
    expect(handoffCommand({ exec: 'c:\\apps\\one\\ONE.exe', packaged: true }, win, 'C:\\f.cmir', 'win32', yes)).toBeNull();
  });

  it('does nothing when the running copy is a development run', () => {
    expect(handoffCommand({ exec: MAC_B, packaged: false }, self, '/f.cmir', 'darwin', yes)).toBeNull();
  });

  it('does nothing when the recorded program is gone', () => {
    expect(handoffCommand({ exec: MAC_B, packaged: true }, self, '/f.cmir', 'darwin', () => false)).toBeNull();
    expect(handoffCommand({ exec: '/opt/b/b', packaged: true }, { exec: '/opt/a/a', packaged: true }, null, 'linux', () => false)).toBeNull();
  });

  it('opens the file with the other program’s bundle on macOS', () => {
    expect(handoffCommand({ exec: MAC_B, packaged: true }, self, '/Users/u/My File.cmir', 'darwin', yes)).toEqual({
      command: '/usr/bin/open',
      args: ['-a', '/Applications/Beta Two.app', '/Users/u/My File.cmir'],
    });
  });

  it('just brings the other program forward when there is no file', () => {
    expect(handoffCommand({ exec: MAC_B, packaged: true }, self, null, 'darwin', yes)).toEqual({
      command: '/usr/bin/open',
      args: ['-a', '/Applications/Beta Two.app'],
    });
  });

  it('starts the other program with the file on Windows and Linux', () => {
    const other = { exec: 'C:\\Apps\\Two\\Two App.exe', packaged: true };
    const me = { exec: 'C:\\Apps\\One\\one.exe', packaged: true };
    expect(handoffCommand(other, me, 'C:\\Docs\\a b.docx', 'win32', yes)).toEqual({
      command: 'C:\\Apps\\Two\\Two App.exe',
      args: ['C:\\Docs\\a b.docx'],
    });
    expect(handoffCommand({ exec: '/opt/b/b', packaged: true }, { exec: '/opt/a/a', packaged: true }, null, 'linux', yes)).toEqual({
      command: '/opt/b/b',
      args: [],
    });
  });

  it('is case-sensitive about program paths on Linux', () => {
    expect(handoffCommand({ exec: '/opt/App/app', packaged: true }, { exec: '/opt/app/app', packaged: true }, null, 'linux', yes)).not.toBeNull();
  });
});

describe('holderAlive', () => {
  it('reads the pid out of the lock link and asks whether it is alive', async () => {
    const { holderAlive } = await import('../../apps/desktop/src/instance-handoff.js');
    expect(holderAlive(dir)).toBe(false);
    fs.symlinkSync('my-host.local-4242', path.join(dir, 'SingletonLock'));
    const asked: number[] = [];
    expect(holderAlive(dir, (pid) => (asked.push(pid), true))).toBe(true);
    expect(asked).toEqual([4242]);
    expect(holderAlive(dir, () => false)).toBe(false);
  });

  it('is false for a link that names no pid', async () => {
    const { holderAlive } = await import('../../apps/desktop/src/instance-handoff.js');
    fs.symlinkSync('garbage', path.join(dir, 'SingletonLock'));
    expect(holderAlive(dir, () => true)).toBe(false);
  });

  it('finds this very process alive', async () => {
    const { holderAlive } = await import('../../apps/desktop/src/instance-handoff.js');
    fs.symlinkSync(`host-${process.pid}`, path.join(dir, 'SingletonLock'));
    expect(holderAlive(dir)).toBe(true);
  });
});

describe('sweepPassFolders', () => {
  it('removes old scratch folders and nothing else', async () => {
    const { sweepPassFolders, PASS_FOLDER_PREFIX } = await import('../../apps/desktop/src/instance-handoff.js');
    const old = path.join(dir, `${PASS_FOLDER_PREFIX}old`);
    const fresh = path.join(dir, `${PASS_FOLDER_PREFIX}new`);
    const other = path.join(dir, 'unrelated');
    for (const d of [old, fresh, other]) fs.mkdirSync(d);
    fs.writeFileSync(path.join(old, 'x'), 'x');
    const now = Date.now();
    fs.utimesSync(old, new Date(now - 120_000), new Date(now - 120_000));
    sweepPassFolders(dir, 60_000, now);
    expect(fs.existsSync(old)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
    expect(fs.existsSync(other)).toBe(true);
  });
});
