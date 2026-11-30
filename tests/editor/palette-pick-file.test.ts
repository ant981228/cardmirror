// @vitest-environment jsdom
/**
 * The search bar opened ONLY to navigate to a file and choose a header
 * (Insert Linked Copy from a File, Re-pick source, Add Quick Card from
 * File): files and folders only, and Enter on a file goes into it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const hostState = vi.hoisted(() => ({
  files: [] as Array<{ path: string; relPath: string; mtimeMs: number; size: number }>,
  reads: [] as string[],
  bytes: null as Uint8Array | null,
}));

vi.mock('../../src/editor/host/index.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../src/editor/host/index.js')>();
  return {
    ...mod,
    getElectronHost: () => ({
      readFileAtPath: async (p: string) => {
        hostState.reads.push(p);
        return hostState.bytes ? { name: p.split('/').pop()!, bytes: hostState.bytes, handle: p, format: 'cmir' } : null;
      },
    }),
  };
});
vi.mock('../../src/editor/file-search-client.js', async () => {
  const { makeFakeFileIndexClient } = await import('./_fake-file-index.js');
  return {
    getFileIndexClient: async () => makeFakeFileIndexClient(hostState),
    setFileIndexClientForTests: () => {},
  };
});

import { quickCardSearchUI } from '../../src/editor/quick-card-search-ui.js';
import { settings } from '../../src/editor/settings.js';
import { schema } from '../../src/schema/index.js';
import { serializeNative } from '../../src/native/index.js';

const opened: string[] = [];
const ran: string[] = [];
const picked: string[] = [];
function open(mode: 'normal' | 'linked-copy' | 'quick-card'): void {
  quickCardSearchUI.open({
    view: null,
    paneEl: null,
    runCommand: (id) => void ran.push(String(id)),
    openFilePath: (p) => void opened.push(p),
    ...(mode === 'linked-copy' ? { transcludeMode: true } : {}),
    ...(mode === 'quick-card' ? { pickHeader: (p) => void picked.push(`${p.fileName}:${p.name}`) } : {}),
  });
}
const input = (): HTMLInputElement => document.querySelector<HTMLInputElement>('.pmd-qcs-input')!;
function type(q: string): void {
  input().value = q;
  input().dispatchEvent(new Event('input', { bubbles: true }));
}
const rows = (): string[] => [...document.querySelectorAll('.pmd-qcs-row')].map((r) => r.textContent ?? '');
const hints = (): string => document.querySelector('.pmd-qcs-hints')?.textContent ?? '';
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const press = (k: string): void => void input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

beforeEach(() => {
  opened.length = ran.length = picked.length = hostState.reads.length = 0;
  hostState.files = [
    { path: '/root/Bold Moves.cmir', relPath: 'Bold Moves.cmir', mtimeMs: 2, size: 1 },
    { path: '/root/Courts.cmir', relPath: 'Courts.cmir', mtimeMs: 1, size: 1 },
  ];
  const n = schema.nodes;
  hostState.bytes = serializeNative(
    n['doc']!.createChecked(null, [n['block']!.create({ id: 'b1' }, schema.text('Extensions')), n['paragraph']!.create(null, schema.text('under it'))]),
  ) as Uint8Array;
  settings.set('fileSearchRoots', ['/root']);
});
afterEach(() => {
  if (quickCardSearchUI.isOpen()) quickCardSearchUI.close();
  document.body.innerHTML = '';
});

describe.each(['linked-copy', 'quick-card'] as const)('the bar opened to pick a header (%s)', (mode) => {
  it('lists files only: a command name finds no command, and a letter prefix is just file-name text', async () => {
    // The ordinary bar does offer the Bold command for "bold".
    open('normal');
    type('bold');
    await settle();
    expect(rows().some((r) => /toggle bold|^bold/i.test(r) && !r.includes('.cmir'))).toBe(true);
    quickCardSearchUI.close();

    open(mode);
    await settle();
    expect(input().placeholder).toBe('Find a file, then pick a header…');
    type('bold');
    await settle();
    expect(rows().length).toBe(1);
    expect(rows()[0]).toContain('Bold Moves');
    // "c ourts": not the commands prefix here.
    type('c ourts');
    await settle();
    expect(rows().every((r) => r.includes('Courts'))).toBe(true);
    expect(hints()).not.toContain('tags');
  });

  it('Enter on a file goes into it instead of opening it', async () => {
    open(mode);
    type('courts');
    await settle();
    expect(hints()).toContain('↵ search inside');
    press('Enter');
    await new Promise((r) => setTimeout(r, 60));
    expect(opened).toEqual([]);
    expect(hostState.reads).toEqual(['/root/Courts.cmir']);
    expect(quickCardSearchUI.isOpen()).toBe(true);
    expect(rows().join(' | ')).toContain('Extensions');
  });

  it('Tab does not open the quick-card tag filter', async () => {
    open(mode);
    await settle();
    type('zzz-no-file');
    await settle();
    press('Tab');
    expect(document.querySelector('.pmd-qctags-filter')).toBeNull();
  });
});

describe('the ordinary bar is unchanged', () => {
  it('Enter on a file opens it', async () => {
    open('normal');
    type('f courts');
    await settle();
    press('Enter');
    await settle();
    expect(opened).toEqual(['/root/Courts.cmir']);
  });
});
