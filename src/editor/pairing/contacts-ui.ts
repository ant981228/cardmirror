/**
 * Export contacts… / Import contacts… — the two buttons under
 * Settings → Collaboration → Recipients. The file format and the merge
 * rule are in contacts-file.ts; this is the dialog and file handling.
 */

import { settings } from '../settings.js';
import { getHost } from '../host/index.js';
import { showToast } from '../toast.js';
import { promptForChecklist } from '../text-prompt.js';
import {
  CONTACTS_FILE_NAME,
  contactsFileText,
  exportableContacts,
  mergeContacts,
  parseContactsFile,
} from './contacts-file.js';

/** Export contacts: pick who (everyone ticked to start), then save. */
export async function exportContacts(): Promise<void> {
  const contacts = exportableContacts(settings.get('pairingPartners'));
  if (contacts.length === 0) {
    showToast('No recipients to export yet.');
    return;
  }
  const picked = await promptForChecklist({
    message: 'Export contacts',
    detail: 'Choose who to include. The file holds each contact\'s name and code.',
    items: contacts.map((c) => ({
      value: c.code,
      label: c.name || 'Unnamed',
      detail: `…${c.code.slice(-6)}`,
    })),
    okLabel: 'Export…',
  });
  if (!picked) return;
  const chosen = new Set(picked);
  const bytes = new TextEncoder().encode(contactsFileText(contacts.filter((c) => chosen.has(c.code))));
  await getHost().saveAs(CONTACTS_FILE_NAME, bytes, { filters: [{ name: 'JSON', extensions: ['json'] }] });
}

/** Import contacts: add those not already in the recipients list. */
export async function importContacts(): Promise<void> {
  const opened = await getHost().openFile({ filters: [{ name: 'JSON', extensions: ['json'] }] });
  if (!opened) return;
  const incoming = parseContactsFile(new TextDecoder().decode(opened.bytes));
  if (!incoming) {
    showToast(`“${opened.name}” doesn't look like a contacts file.`);
    return;
  }
  const { next, added, alreadyHad } = mergeContacts(settings.get('pairingPartners'), incoming);
  if (added.length > 0) settings.set('pairingPartners', next);
  const had = alreadyHad > 0 ? ` ${alreadyHad} already in your list.` : '';
  showToast(
    added.length === 0
      ? incoming.length === 0
        ? `“${opened.name}” has no contacts in it.`
        : 'Nothing to add: you already have every contact in that file.'
      : `Added ${added.length} contact${added.length === 1 ? '' : 's'}.${had}`,
  );
}
