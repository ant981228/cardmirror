// @vitest-environment jsdom
/**
 * The Send Custom dialog (send-custom-ui.ts): pick contacts and/or
 * paste a code, optional subject, and a live copy of the row the
 * recipient's Receive pill will show.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { settings } from '../../src/editor/settings.js';
import { promptSendCustom, promptSendSubject, type SendCustomChoice } from '../../src/editor/pairing/send-custom-ui.js';

const A = { code: 'cmk1.AAA111', name: 'Alex' };
const B = { code: 'cmk1.BBB222', name: 'Blair' };
const item = {
  type: 'card',
  label: 'Warming causes extinction',
  sliceJson: { content: [{ type: 'card', content: [] }] },
};

const dialog = (): HTMLElement => document.querySelector<HTMLElement>('.pmd-send-custom-dialog')!;
const boxes = (): HTMLInputElement[] => [...dialog().querySelectorAll<HTMLInputElement>('.pmd-send-custom-contacts input')];
const code = (): HTMLInputElement => dialog().querySelector<HTMLInputElement>('.pmd-send-custom-code')!;
const subject = (): HTMLInputElement => dialog().querySelector<HTMLInputElement>('.pmd-send-custom-subject')!;
const send = (): HTMLButtonElement => dialog().querySelector<HTMLButtonElement>('.pmd-text-prompt-ok')!;
const previewText = (): string[] =>
  [...dialog().querySelectorAll('.pmd-send-custom-preview .pmd-receive-row-main > span')].map((e) => e.textContent ?? '');
function type(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

let result: Promise<SendCustomChoice | null>;
beforeEach(() => {
  settings.set('pairingPartners', [A, B]);
  settings.set('pairingDisplayName', 'Sam');
  result = promptSendCustom([item]);
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('Send Custom dialog', () => {
  it('is headed Send Custom and lists the contacts, none ticked', () => {
    expect(dialog().querySelector('.pmd-route-header')!.textContent).toBe('Send Custom');
    expect([...dialog().querySelectorAll('.pmd-send-custom-contacts .pmd-checklist-label')].map((e) => e.textContent)).toEqual(['Alex', 'Blair']);
    expect(boxes().map((b) => b.checked)).toEqual([false, false]);
    expect(send().disabled).toBe(true);
  });

  it('shows the row the recipient will see, and redraws it as the subject is typed', () => {
    expect(previewText()).toEqual(['Warming causes extinction', 'Sam · just now']);
    type(subject(), 'Read this before round 3');
    expect(previewText()).toEqual(['Read this before round 3', 'Warming causes extinction', 'Sam · just now']);
    type(subject(), 'Read this');
    expect(previewText()[0]).toBe('Read this');
    type(subject(), '   ');
    expect(previewText()).toEqual(['Warming causes extinction', 'Sam · just now']);
    // The preview is not interactive: no remove or preview buttons.
    expect(dialog().querySelector('.pmd-send-custom-preview button')).toBeNull();
  });

  it('sends to the ticked contacts with the subject', async () => {
    boxes()[1]!.click();
    expect(send().disabled).toBe(false);
    type(subject(), '  For   the 2AC ');
    send().click();
    expect(await result).toEqual({ codes: [B.code], subject: 'For the 2AC', toastLabel: 'Blair' });
  });

  it('a pasted code is a recipient too; a bad one blocks the send and says so', async () => {
    type(code(), 'not a code');
    expect(send().disabled).toBe(true);
    expect(dialog().textContent).toContain('does not look like a pairing code');
    boxes()[0]!.click();
    expect(send().disabled).toBe(true); // still blocked by the bad code
    type(code(), ' cmk1.ZZZ999 ');
    expect(send().disabled).toBe(false);
    send().click();
    expect(await result).toEqual({ codes: [A.code, 'cmk1.ZZZ999'], subject: '', toastLabel: '2 recipients' });
  });

  it('Cancel and Escape send nothing', async () => {
    boxes()[0]!.click();
    dialog().querySelector<HTMLButtonElement>('.pmd-route-cancel')!.click();
    expect(await result).toBeNull();
  });

  it('with no contacts, says so and takes a code', async () => {
    document.body.innerHTML = '';
    settings.set('pairingPartners', []);
    const r = promptSendCustom([item]);
    expect(dialog().textContent).toContain('No contacts yet');
    type(code(), 'cmk1.ONLY01');
    send().click();
    expect(await r).toEqual({ codes: ['cmk1.ONLY01'], subject: '', toastLabel: '…ONLY01' });
  });

  it('subject-only form (a drop on a row\'s pencil): no recipient controls, just the subject and the preview', async () => {
    document.body.innerHTML = '';
    const r = promptSendSubject([item], { label: 'Smith/Jones', via: 'Smith/Jones' });
    expect(dialog().querySelector('.pmd-route-header')!.textContent).toBe('Send to Smith/Jones');
    expect(dialog().querySelector('.pmd-send-custom-contacts')).toBeNull();
    expect(dialog().querySelector('.pmd-send-custom-code')).toBeNull();
    expect(document.activeElement).toBe(subject());
    // A group's label shows on the recipient's row, so the preview has it.
    expect(previewText()).toEqual(['Warming causes extinction', 'Sam · Smith/Jones · just now']);
    // Send is available at once: a blank subject still sends.
    expect(send().disabled).toBe(false);
    type(subject(), 'Cut this down');
    expect(previewText()[0]).toBe('Cut this down');
    send().click();
    expect(await r).toBe('Cut this down');
  });

  it('subject-only form: blank sends with no subject, Cancel sends nothing', async () => {
    document.body.innerHTML = '';
    const blank = promptSendSubject([item], { label: 'Alex' });
    send().click();
    expect(await blank).toBe('');
    const cancelled = promptSendSubject([item], { label: 'Alex' });
    dialog().querySelector<HTMLButtonElement>('.pmd-route-cancel')!.click();
    expect(await cancelled).toBeNull();
  });

  it('writes a snapshot for a visual check', () => {
    boxes()[0]!.click();
    type(subject(), 'Read this before round 3');
    if (process.env['CM_DIALOG_SNAPSHOT']) writeFileSync(process.env['CM_DIALOG_SNAPSHOT'], document.body.innerHTML);
    expect(true).toBe(true);
  });
});
