/**
 * Machine-local choice between the app's own title strip and the
 * system title bar, for the main process.
 *
 * The choice is a renderer setting (`systemTitleBar`), but a window's
 * title bar style is fixed when the window is created, before any
 * page has loaded, so main keeps its own copy in a small file the
 * renderer updates. It takes effect in windows opened afterwards.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const TITLE_BAR_PREF_FILE = 'title-bar-pref.json';

interface TitleBarPref {
  systemTitleBar: boolean;
}

/** Whether the user asked for the system title bar. A missing or
 *  unreadable file means no: the app's own strip is the default. */
export function readSystemTitleBar(userDataDir: string): boolean {
  try {
    const parsed = JSON.parse(readFileSync(join(userDataDir, TITLE_BAR_PREF_FILE), 'utf8')) as
      | Partial<TitleBarPref>
      | null;
    return parsed?.systemTitleBar === true;
  } catch {
    return false;
  }
}

/** Persist the choice. Atomic (temp + rename): a crash mid-write
 *  leaves either the old file or the new one. */
export function writeSystemTitleBar(userDataDir: string, systemTitleBar: boolean): void {
  mkdirSync(userDataDir, { recursive: true });
  const target = join(userDataDir, TITLE_BAR_PREF_FILE);
  const tmp = `${target}.tmp`;
  const body: TitleBarPref = { systemTitleBar: systemTitleBar === true };
  writeFileSync(tmp, JSON.stringify(body));
  renameSync(tmp, target);
}
