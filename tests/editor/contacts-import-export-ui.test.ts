// @vitest-environment jsdom
/**
 * Collaboration settings → Recipients: Export contacts… (pick who,
 * everyone ticked to start) and Import contacts… (adds only contacts
 * not already in the list).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settings } from '../../src/editor/settings.js';
import * as hostModule from '../../src/editor/host/index.js';
import { exportContacts, importContacts } from '../../src/editor/pairing/contacts-ui.js';
import { parseContactsFile } from '../../src/editor/pairing/contacts-file.js';

const A = { code: 'cmk1.AAA111', name: 'Alex' };
const B = { code: 'cmk1.BBB222', name: 'Blair' };
const C = { code: 'cmk1.CCC333', name: 'Casey' };

let saved: { name: string; text: string } | null;
let toOpen: { name: string; bytes: Uint8Array } | null;
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const dialog = (): HTMLElement | null => document.querySelector('.pmd-checklist-dialog');
const boxes = (): HTMLInputElement[] => [...document.querySelectorAll<HTMLInputElement>('.pmd-checklist-row input')];
const ok = (): HTMLButtonElement => dialog()!.querySelector<HTMLButtonElement>('.pmd-text-prompt-ok')!;

beforeEach(() => {
  saved = null;
  toOpen = null;
  vi.spyOn(hostModule, 'getHost').mockReturnValue({
    saveAs: async (name: string, bytes: Uint8Array) => {
      saved = { name, text: new TextDecoder().decode(bytes) };
      return { name, handle: null };
    },
    openFile: async () => toOpen,
  } as never);
  settings.set('pairingPartners', [A, { ...B, hidden: true }, C]);
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('export contacts', () => {
  it('starts with everyone ticked and exports them all', async () => {
    const done = exportContacts();
    await tick();
    expect(boxes().map((b) => b.checked)).toEqual([true, true, true]);
    expect(dialog()!.textContent).toContain('3 of 3 selected');
    ok().click();
    await done;
    expect(saved!.name).toBe('cardmirror-contacts.json');
    expect(parseContactsFile(saved!.text)).toEqual([A, B, C]);
    expect(saved!.text).not.toContain('hidden');
  });

  it('exports only the people left ticked', async () => {
    const done = exportContacts();
    await tick();
    boxes()[1]!.click();
    ok().click();
    await done;
    expect(parseContactsFile(saved!.text)).toEqual([A, C]);
  });

  it('cannot export nobody, and Cancel saves nothing', async () => {
    const done = exportContacts();
    await tick();
    [...dialog()!.querySelectorAll<HTMLButtonElement>('.pmd-checklist-tool')].find((b) => b.textContent === 'Select none')!.click();
    expect(ok().disabled).toBe(true);
    dialog()!.querySelector<HTMLButtonElement>('.pmd-route-cancel')!.click();
    await done;
    expect(saved).toBeNull();
  });
});

describe('import contacts', () => {
  it('adds the contacts you do not have and leaves the ones you do', async () => {
    settings.set('pairingPartners', [{ ...A, name: 'My Alex' }]);
    toOpen = {
      name: 'team.json',
      bytes: new TextEncoder().encode(JSON.stringify({ kind: 'cardmirror-contacts', version: 1, contacts: [A, B, C] })),
    };
    await importContacts();
    expect(settings.get('pairingPartners')).toEqual([{ ...A, name: 'My Alex' }, B, C]);
  });

  it('leaves the list alone for a file that is not contacts', async () => {
    toOpen = { name: 'notes.json', bytes: new TextEncoder().encode('{"hello":1}') };
    await importContacts();
    expect(settings.get('pairingPartners').length).toBe(3);
  });
});
