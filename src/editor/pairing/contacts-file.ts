/**
 * Contacts file — a recipients list on its own, for handing your
 * contacts to a teammate or moving them to another machine without
 * exporting every setting.
 *
 * The file holds only what identifies a contact: its code and its name.
 * "Hidden from the Send pill" is a personal display choice and is not
 * exported. Rows with no code yet (a recipient added but not filled in)
 * are not contacts and are left out.
 *
 * Importing ADDS: a contact whose code is already in the list is left
 * exactly as it is (the user's own name for it wins); nothing is ever
 * removed or renamed.
 */

import type { PairingPartner } from '../settings.js';
import { normalizePairingCode } from './pairing-ids.js';

export const CONTACTS_FILE_KIND = 'cardmirror-contacts';
export const CONTACTS_FILE_NAME = 'cardmirror-contacts.json';

export interface Contact {
  code: string;
  name: string;
}

/** The recipients that can be exported: those with a code. */
export function exportableContacts(partners: readonly PairingPartner[]): Contact[] {
  const out: Contact[] = [];
  const seen = new Set<string>();
  for (const p of partners) {
    const code = normalizePairingCode(p.code ?? '');
    if (!code || seen.has(code)) continue;
    seen.add(code);
    out.push({ code, name: (p.name ?? '').trim() });
  }
  return out;
}

export function contactsFileText(contacts: readonly Contact[]): string {
  return JSON.stringify({ kind: CONTACTS_FILE_KIND, version: 1, contacts }, null, 2);
}

/** The contacts in a file's text, or null when it is not a contacts
 *  file. A full settings export is accepted too (its recipients list),
 *  so someone who was sent the wrong kind of file still gets the
 *  contacts and nothing else. */
export function parseContactsFile(text: string): Contact[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const obj = parsed as { kind?: unknown; contacts?: unknown; settings?: { pairingPartners?: unknown }; pairingPartners?: unknown };
  const raw =
    obj.kind === CONTACTS_FILE_KIND
      ? obj.contacts
      : (obj.settings?.pairingPartners ?? obj.pairingPartners);
  if (!Array.isArray(raw)) return null;
  const out: Contact[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const code = normalizePairingCode(String((item as Contact).code ?? ''));
    if (!code || seen.has(code)) continue;
    seen.add(code);
    out.push({ code, name: String((item as Contact).name ?? '').trim().slice(0, 80) });
  }
  return out;
}

/** `current` plus every incoming contact whose code is not already in
 *  it. Existing rows are untouched. */
export function mergeContacts(
  current: readonly PairingPartner[],
  incoming: readonly Contact[],
): { next: PairingPartner[]; added: Contact[]; alreadyHad: number } {
  const have = new Set(current.map((p) => normalizePairingCode(p.code ?? '')).filter(Boolean));
  const added: Contact[] = [];
  let alreadyHad = 0;
  for (const c of incoming) {
    if (have.has(c.code)) {
      alreadyHad++;
      continue;
    }
    have.add(c.code);
    added.push({ code: c.code, name: c.name || `Recipient ${current.length + added.length + 1}` });
  }
  return { next: [...current, ...added], added, alreadyHad };
}
