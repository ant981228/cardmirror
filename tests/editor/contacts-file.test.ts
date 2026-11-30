import { describe, expect, it } from 'vitest';
import {
  contactsFileText,
  exportableContacts,
  mergeContacts,
  parseContactsFile,
} from '../../src/editor/pairing/contacts-file.js';

const A = { code: 'cmk1.AAA', name: 'Alex' };
const B = { code: 'cmk1.BBB', name: 'Blair' };
const C = { code: 'cmk1.CCC', name: 'Casey' };

describe('contacts file', () => {
  it('exports code and name only, and skips rows with no code', () => {
    const out = exportableContacts([{ ...A, hidden: true }, { code: '', name: 'Recipient 2' }, B, { ...A, name: 'Duplicate' }]);
    expect(out).toEqual([A, B]);
    expect(contactsFileText(out)).not.toContain('hidden');
  });

  it('round-trips through a file', () => {
    expect(parseContactsFile(contactsFileText([A, B]))).toEqual([A, B]);
  });

  it('reads the recipients out of a full settings export, and nothing else', () => {
    const settingsFile = JSON.stringify({ version: 1, settings: { pairingPartners: [A, { code: ' cmk1. CCC ', name: 'Casey', hidden: true }], bodyFont: 'X' } });
    expect(parseContactsFile(settingsFile)).toEqual([A, C]);
  });

  it('rejects what is not a contacts file', () => {
    expect(parseContactsFile('not json')).toBeNull();
    expect(parseContactsFile('{"kind":"something-else"}')).toBeNull();
    expect(parseContactsFile('[1,2]')).toBeNull();
  });

  it('import adds only contacts not already in the list, and leaves existing rows alone', () => {
    const current = [{ ...A, name: 'My name for Alex', hidden: true }, { code: '', name: 'Recipient 2' }];
    const { next, added, alreadyHad } = mergeContacts(current, [A, B, C]);
    expect(next).toEqual([...current, B, C]);
    expect(added).toEqual([B, C]);
    expect(alreadyHad).toBe(1);
  });

  it('gives an unnamed incoming contact a placeholder name', () => {
    const { next } = mergeContacts([A], [{ code: 'cmk1.ZZZ', name: '' }]);
    expect(next[1]).toEqual({ code: 'cmk1.ZZZ', name: 'Recipient 2' });
  });
});
