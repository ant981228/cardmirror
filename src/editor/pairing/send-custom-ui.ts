/**
 * Send Custom — the dialog behind the Send pill's "Send custom" drop
 * zone. Where a drop on a contact sends at once, this one lets the
 * sender choose more about the send:
 *
 *   - who: any of their contacts (a scrollable tick-list) and/or a
 *     pasted pairing code for a one-off recipient;
 *   - a subject line (optional; send-subject.ts);
 *   - and shows, read-only, the row the recipient will see in their
 *     Receive pill — redrawn as the subject is typed, by the same code
 *     the Receive pill itself uses (receive-row.ts).
 *
 * Resolves the choices, or null when cancelled. Sending is the
 * caller's job.
 */

import { pushOverlay, popOverlay } from '../overlay-stack.js';
import { isBackdropClick } from '../backdrop-click.js';
import { armDialogFocus, captureFocusForDialog, installModalKeys } from '../text-prompt.js';
import { settings } from '../settings.js';
import { looksLikePairingCode, normalizePairingCode } from './pairing-ids.js';
import { cleanSubject, SUBJECT_MAX_LENGTH } from './send-subject.js';
import { appendReceiveRowContent, type ReceiveRowContent } from './receive-row.js';
import { exportableContacts } from './contacts-file.js';

export interface SendCustomChoice {
  /** Recipient codes: the ticked contacts, then the pasted code if any. */
  codes: string[];
  /** '' when none was given. */
  subject: string;
  /** For the confirmation toast: a contact's name, a code's tail, or
   *  "N recipients". */
  toastLabel: string;
}

/** The recipient is already decided (a drop on a contact's or group's
 *  pencil): the dialog asks only for the subject. */
export interface SendCustomFixedTarget {
  /** The contact's or group's name, for the heading. */
  label: string;
  /** A group's label — it shows after the sender's name on the
   *  recipient's row, so the preview includes it. */
  via?: string;
}

/** Subject only, for a recipient already chosen. Resolves the subject
 *  ('' when left blank — the send still goes), or null when cancelled. */
export async function promptSendSubject(
  items: readonly ReceiveRowContent[],
  target: SendCustomFixedTarget,
): Promise<string | null> {
  const choice = await promptSendCustom(items, target);
  return choice ? choice.subject : null;
}

export function promptSendCustom(
  items: readonly ReceiveRowContent[],
  fixed?: SendCustomFixedTarget,
): Promise<SendCustomChoice | null> {
  return new Promise((resolve) => {
    const restoreFocus = captureFocusForDialog();
    const overlayToken = pushOverlay();
    const overlay = document.createElement('div');
    overlay.className = 'pmd-route-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'pmd-route-dialog pmd-text-prompt-dialog pmd-send-custom-dialog';

    const header = document.createElement('div');
    header.className = 'pmd-route-header';
    header.textContent = fixed ? `Send to ${fixed.label}` : 'Send Custom';
    dialog.appendChild(header);

    const section = (title: string): HTMLElement => {
      const el = document.createElement('div');
      el.className = 'pmd-send-custom-label';
      el.textContent = title;
      dialog.appendChild(el);
      return el;
    };

    // ── Who ─────────────────────────────────────────────────────────
    if (!fixed) section('Send to');
    const contacts = fixed ? [] : exportableContacts(settings.get('pairingPartners'));
    const list = document.createElement('div');
    list.className = 'pmd-checklist-list pmd-send-custom-contacts';
    const boxes: Array<{ box: HTMLInputElement; name: string }> = [];
    if (contacts.length === 0 && !fixed) {
      const empty = document.createElement('div');
      empty.className = 'pmd-send-custom-empty';
      empty.textContent = 'No contacts yet. Paste a pairing code below.';
      list.appendChild(empty);
    }
    for (const c of contacts) {
      const row = document.createElement('label');
      row.className = 'pmd-checklist-row';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = c.code;
      const name = document.createElement('span');
      name.className = 'pmd-checklist-label';
      name.textContent = c.name || 'Unnamed';
      const tail = document.createElement('span');
      tail.className = 'pmd-checklist-detail';
      tail.textContent = `…${c.code.slice(-6)}`;
      row.append(box, name, tail);
      list.appendChild(row);
      boxes.push({ box, name: c.name || `…${c.code.slice(-6)}` });
    }
    if (!fixed) dialog.appendChild(list);

    const codeInput = document.createElement('input');
    codeInput.type = 'text';
    codeInput.className = 'pmd-text-prompt-input pmd-send-custom-code';
    codeInput.placeholder = 'Or paste a pairing code (cmk1.…) for a one-off send';
    codeInput.spellcheck = false;
    codeInput.autocomplete = 'off';
    codeInput.setAttribute('aria-label', 'Pairing code');
    const codeNote = document.createElement('div');
    codeNote.className = 'pmd-send-custom-note';
    if (!fixed) dialog.append(codeInput, codeNote);

    // ── Subject ─────────────────────────────────────────────────────
    section('Subject');
    const subjectInput = document.createElement('input');
    subjectInput.type = 'text';
    subjectInput.className = 'pmd-text-prompt-input pmd-send-custom-subject';
    subjectInput.placeholder = 'Optional';
    subjectInput.maxLength = SUBJECT_MAX_LENGTH;
    subjectInput.setAttribute('aria-label', 'Subject');
    dialog.appendChild(subjectInput);

    // ── What they will see ──────────────────────────────────────────
    section('In their Receive pill');
    const preview = document.createElement('ul');
    preview.className = 'pmd-send-custom-preview';
    preview.setAttribute('aria-label', 'Preview of the row the recipient will see');
    dialog.appendChild(preview);
    const sender = settings.get('pairingDisplayName').trim();
    const previewNote = document.createElement('div');
    previewNote.className = 'pmd-send-custom-note';
    previewNote.textContent = sender
      ? 'Someone who has saved you as a contact sees their own name for you.'
      : 'You have no display name set, so they see their own name for you, or the end of your code.';
    dialog.appendChild(previewNote);
    const drawPreview = (): void => {
      const subject = cleanSubject(subjectInput.value);
      preview.replaceChildren();
      for (const item of items) {
        const row = document.createElement('li');
        // Unread, as it arrives.
        row.className = 'pmd-receive-row pmd-receive-row-unread pmd-send-custom-preview-row';
        appendReceiveRowContent(
          row,
          { ...item, ...(subject ? { subject } : { subject: undefined }) },
          `${sender || 'Your name'}${fixed?.via ? ` · ${fixed.via}` : ''} · just now`,
        );
        preview.appendChild(row);
      }
    };

    // ── Buttons ─────────────────────────────────────────────────────
    const buttons = document.createElement('div');
    buttons.className = 'pmd-text-prompt-buttons';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'pmd-route-cancel';
    cancelBtn.textContent = 'Cancel';
    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'pmd-text-prompt-ok';
    okBtn.textContent = 'Send';
    buttons.append(cancelBtn, okBtn);
    dialog.appendChild(buttons);

    /** The send as it stands, or null while it cannot go (nobody
     *  chosen, or the code box holds something that is not a code). */
    const current = (): SendCustomChoice | null => {
      if (fixed) return { codes: [], subject: cleanSubject(subjectInput.value), toastLabel: fixed.label };
      const ticked = boxes.filter((b) => b.box.checked);
      const code = normalizePairingCode(codeInput.value);
      if (code && !looksLikePairingCode(code)) return null;
      const codes = Array.from(new Set([...ticked.map((b) => b.box.value), ...(code ? [code] : [])]));
      if (codes.length === 0) return null;
      const toastLabel =
        codes.length > 1 ? `${codes.length} recipients` : ticked[0] ? ticked[0].name : `…${code.slice(-6)}`;
      return { codes, subject: cleanSubject(subjectInput.value), toastLabel };
    };
    const refresh = (): void => {
      const code = normalizePairingCode(codeInput.value);
      codeNote.textContent = code && !looksLikePairingCode(code) ? 'That does not look like a pairing code.' : '';
      okBtn.disabled = current() === null;
    };

    let settled = false;
    let removeKeys = (): void => {};
    const finish = (value: SendCustomChoice | null): void => {
      if (settled) return;
      settled = true;
      popOverlay(overlayToken);
      overlay.remove();
      removeKeys();
      restoreFocus();
      resolve(value);
    };
    const submit = (): void => {
      const choice = current();
      if (choice) finish(choice);
    };
    cancelBtn.addEventListener('click', () => finish(null));
    okBtn.addEventListener('click', submit);
    list.addEventListener('change', refresh);
    codeInput.addEventListener('input', refresh);
    subjectInput.addEventListener('input', drawPreview);

    overlay.appendChild(dialog);
    overlay.addEventListener('click', (e) => {
      if (isBackdropClick(e, overlay)) finish(null);
    });
    removeKeys = installModalKeys(dialog, overlayToken, (e) => {
      if (e.key === 'Escape') {
        finish(null);
        return true;
      }
      if (e.key === 'Enter' && !(e.target instanceof HTMLInputElement && e.target.type === 'checkbox')) {
        submit();
        return true;
      }
      return false;
    });
    document.body.appendChild(overlay);
    drawPreview();
    refresh();
    armDialogFocus(dialog, 'dialog', header.textContent ?? 'Send Custom');
    // Subject-only: there is one thing to do, so the cursor starts in it.
    // Otherwise, with no contacts, the code box is the only way to name
    // a recipient.
    if (fixed) subjectInput.focus();
    else if (contacts.length === 0) codeInput.focus();
  });
}
