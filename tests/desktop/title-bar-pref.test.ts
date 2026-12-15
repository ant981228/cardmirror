// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  TITLE_BAR_PREF_FILE,
  readSystemTitleBar,
  writeSystemTitleBar,
} from '../../apps/desktop/src/title-bar-pref.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cm-titlebar-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('title bar preference', () => {
  it('defaults to the app title strip when nothing is stored', () => {
    expect(readSystemTitleBar(dir)).toBe(false);
    expect(readSystemTitleBar(join(dir, 'missing'))).toBe(false);
  });

  it('round-trips the choice and leaves no temp file', () => {
    writeSystemTitleBar(dir, true);
    expect(readSystemTitleBar(dir)).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, TITLE_BAR_PREF_FILE), 'utf8'))).toEqual({ systemTitleBar: true });
    writeSystemTitleBar(dir, false);
    expect(readSystemTitleBar(dir)).toBe(false);
    expect(readdirSync(dir)).toEqual([TITLE_BAR_PREF_FILE]);
  });

  it('creates the folder on first write', () => {
    const nested = join(dir, 'a', 'b');
    writeSystemTitleBar(nested, true);
    expect(readSystemTitleBar(nested)).toBe(true);
  });

  it('treats a torn or wrong-shaped file as the default', () => {
    for (const body of ['{not json', 'null', '[]', '{"systemTitleBar":"yes"}', '{"systemTitleBar":1}']) {
      writeFileSync(join(dir, TITLE_BAR_PREF_FILE), body);
      expect(readSystemTitleBar(dir), body).toBe(false);
    }
  });
});
