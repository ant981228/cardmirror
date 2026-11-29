/**
 * What one received card looks like in the Receive pill — built here so
 * the pill and the Send Custom dialog's preview draw it with the same
 * code. If the row changes, the preview changes with it.
 *
 * A row is: type chip, optional ×N bundle count, then a text column.
 * Without a subject the column is the card's label over "sender · when".
 * With a subject, the subject leads (it is what the sender wanted read
 * first) and the card's label drops to a second, quieter line.
 */

import { typeBadge } from '../dropzone-ui.js';
import { inboxItemCardCount } from './inbox-store.js';

export interface ReceiveRowContent {
  type: string;
  label: string;
  subject?: string;
  sliceJson: unknown;
}

/** Append the row's content (chip, count, text column) to `row`.
 *  `meta` is the "sender · when" line. */
export function appendReceiveRowContent(row: HTMLElement, item: ReceiveRowContent, meta: string): void {
  const badge = document.createElement('span');
  const { kind, label: typeLabel } = typeBadge(item.type);
  badge.className = `pmd-dropzone-row-type pmd-dropzone-row-type-${kind}`;
  badge.textContent = typeLabel;
  row.appendChild(badge);

  // Bundled multi-selection send → ×N count beside the type chip.
  const cardCount = inboxItemCardCount(item);
  if (cardCount > 1) {
    const count = document.createElement('span');
    count.className = 'pmd-receive-row-count';
    count.textContent = `×${cardCount}`;
    count.title = `${cardCount} cards — inserted together`;
    row.appendChild(count);
  }

  const main = document.createElement('span');
  main.className = 'pmd-receive-row-main';
  const subject = (item.subject ?? '').trim();
  if (subject) {
    const subjectEl = document.createElement('span');
    subjectEl.className = 'pmd-receive-row-subject';
    subjectEl.textContent = subject;
    subjectEl.title = subject;
    main.appendChild(subjectEl);
  }
  const label = document.createElement('span');
  label.className = 'pmd-receive-row-label';
  if (subject) label.classList.add('pmd-receive-row-label-under');
  label.textContent = item.label;
  label.title = item.label;
  main.appendChild(label);
  const metaEl = document.createElement('span');
  metaEl.className = 'pmd-receive-row-meta';
  metaEl.textContent = meta;
  metaEl.title = meta;
  main.appendChild(metaEl);
  row.appendChild(main);
}

/** A session invite's line of text ("Invited you to collaborate on …").
 *  A `cmview` code is a SPECTATE invite: joining watches the document
 *  live without editing. */
export function inviteRowLabel(invite: { shareCode: string; title: string }): string {
  const view = invite.shareCode.startsWith('cmview');
  if (view) {
    return invite.title ? `Invited you to watch “${invite.title}”` : 'Invited you to watch a collaboration session';
  }
  return invite.title ? `Invited you to collaborate on “${invite.title}”` : 'Invited you to a collaboration session';
}

/** Append a session invite's content (chip and text column) to `row`. */
export function appendInviteRowContent(
  row: HTMLElement,
  invite: { shareCode: string; title: string },
  meta: string,
  badgeLabel: string,
  /** The user's own name for the invite (Inbox), if they gave it one. */
  subject?: string,
): void {
  const badge = document.createElement('span');
  badge.className = 'pmd-dropzone-row-type pmd-dropzone-row-type-generic';
  badge.textContent = badgeLabel;
  row.appendChild(badge);
  const main = document.createElement('span');
  main.className = 'pmd-receive-row-main';
  const name = (subject ?? '').trim();
  if (name) {
    const subjectEl = document.createElement('span');
    subjectEl.className = 'pmd-receive-row-subject';
    subjectEl.textContent = name;
    subjectEl.title = name;
    main.appendChild(subjectEl);
  }
  const label = document.createElement('span');
  label.className = 'pmd-receive-row-label';
  if (name) label.classList.add('pmd-receive-row-label-under');
  label.textContent = inviteRowLabel(invite);
  label.title = label.textContent;
  main.appendChild(label);
  const metaEl = document.createElement('span');
  metaEl.className = 'pmd-receive-row-meta';
  metaEl.textContent = meta;
  metaEl.title = meta;
  main.appendChild(metaEl);
  row.appendChild(main);
}
