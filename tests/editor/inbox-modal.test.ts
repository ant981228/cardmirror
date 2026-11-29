// @vitest-environment jsdom
/**
 * The Inbox window (inbox-modal.ts): every received card and session
 * invite in a list, the selected one previewed beside it, and a private
 * note per item.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { schema, newHeadingId } from '../../src/schema/index.js';
import { Slice, Fragment } from 'prosemirror-model';
import { inboxStore, type InboxItem } from '../../src/editor/pairing/inbox-store.js';
import { openInboxModal, closeInboxModalForTests } from '../../src/editor/pairing/inbox-modal.js';
import { ROOM_INVITE_ITEM_TYPE } from '../../src/editor/pairing/room-invite.js';

const n = schema.nodes;
function cardSlice(tag: string, bodyText: string): unknown {
  const card = n['card']!.createChecked(null, [
    n['tag']!.create({ id: newHeadingId() }, schema.text(tag)),
    n['card_body']!.create(null, schema.text(bodyText)),
  ]);
  return new Slice(Fragment.from(card), 0, 0).toJSON();
}
const base = { senderName: 'Alex', senderCode: 'cmk1.AAA', read: false };
const CARD1: InboxItem = { ...base, id: 'rx-1', label: 'Warming causes extinction', type: 'card', sliceJson: cardSlice('Warming causes extinction', 'first body'), receivedAt: 1000 };
const CARD2: InboxItem = { ...base, id: 'rx-2', label: 'Decline causes war', subject: 'Read before round 3', type: 'card', sliceJson: cardSlice('Decline causes war', 'second body'), receivedAt: 2000 };
const INVITE: InboxItem = { ...base, id: 'rx-3', label: 'Session', type: ROOM_INVITE_ITEM_TYPE, sliceJson: { shareCode: 'cmshare1.room.key', title: 'Aff file' }, receivedAt: 3000 };

const dialog = (): HTMLElement => document.querySelector<HTMLElement>('.pmd-inbox-dialog')!;
const rows = (): HTMLElement[] => [...dialog().querySelectorAll<HTMLElement>('.pmd-inbox-row')];
const selectedId = (): string | undefined => dialog().querySelector<HTMLElement>('.pmd-inbox-row-selected')?.dataset['id'];
const title = (): string => dialog().querySelector('.pmd-inbox-detail-title')!.textContent ?? '';
const previewText = (): string => dialog().querySelector('.pmd-recover-preview-editor')?.textContent ?? '';
const subject = (): HTMLInputElement => dialog().querySelector<HTMLInputElement>('.pmd-inbox-subject')!;
const notes = (): HTMLTextAreaElement => dialog().querySelector<HTMLTextAreaElement>('.pmd-inbox-notes-input')!;
const button = (cls: string): HTMLButtonElement => dialog().querySelector<HTMLButtonElement>(cls)!;
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
function open(): void {
  openInboxModal({ metaFor: (item) => `${item.senderName} · then`, sessionBadge: 'SES' });
}

beforeEach(async () => {
  localStorage.clear();
  await inboxStore.init();
  await inboxStore.clear();
  // Oldest first, as deliveries arrive (each lands at the front).
  inboxStore.addIncoming([CARD1]);
  inboxStore.addIncoming([CARD2]);
  inboxStore.addIncoming([INVITE]);
});
afterEach(() => {
  closeInboxModalForTests();
  document.body.innerHTML = '';
});

describe('Inbox window', () => {
  it('lists cards and invites, newest first, and opens on the newest', async () => {
    open();
    expect(rows().map((r) => r.dataset['id'])).toEqual(['rx-3', 'rx-2', 'rx-1']);
    expect(selectedId()).toBe('rx-3');
    expect(dialog().querySelector('.pmd-card-preview-subtitle')!.textContent).toBe('3 items');
    // A subject leads its row, as in the Receive pill.
    expect(rows()[1]!.querySelector('.pmd-receive-row-subject')!.textContent).toBe('Read before round 3');
  });

  it('an invite has no preview: it says what it is; Read mode and Copy are hidden', () => {
    open();
    expect(title()).toBe('Invited you to collaborate on “Aff file”');
    expect(dialog().querySelector('.pmd-recover-preview-editor')).toBeNull();
    expect(button('.pmd-card-preview-readmode').hidden).toBe(true);
    expect(button('.pmd-card-preview-copy').hidden).toBe(true);
    expect(notes().closest<HTMLElement>('.pmd-inbox-notes')!.hidden).toBe(false);
  });

  it('clicking through messages previews each one, with the preview\'s controls', () => {
    open();
    rows()[1]!.click();
    expect(selectedId()).toBe('rx-2');
    expect(subject().value).toBe('Read before round 3');
    expect(title()).toBe('Decline causes war');
    expect(previewText()).toContain('second body');
    expect(button('.pmd-card-preview-readmode').hidden).toBe(false);
    expect(button('.pmd-card-preview-copy').hidden).toBe(false);
    rows()[2]!.click();
    expect(previewText()).toContain('first body');
    expect(previewText()).not.toContain('second body');
  });

  it('the arrow keys move through the list', () => {
    open();
    const list = dialog().querySelector<HTMLElement>('.pmd-inbox-list')!;
    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(selectedId()).toBe('rx-2');
    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(selectedId()).toBe('rx-1'); // stops at the end
    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(selectedId()).toBe('rx-2');
  });

  it('selecting an item marks it read', async () => {
    open();
    rows()[2]!.click();
    await settle();
    const read = Object.fromEntries(inboxStore.list().map((it) => [it.id, it.read]));
    expect(read).toEqual({ 'rx-1': true, 'rx-2': false, 'rx-3': true });
  });

  it('a note is saved with its item, shown again when you come back, and flagged in the list', async () => {
    open();
    rows()[1]!.click();
    notes().value = 'Use this in the 1AR';
    notes().dispatchEvent(new Event('input', { bubbles: true }));
    // Switching away saves at once (no waiting for the typing pause).
    rows()[2]!.click();
    await settle();
    expect(inboxStore.list().find((it) => it.id === 'rx-2')!.note).toBe('Use this in the 1AR');
    expect(notes().value).toBe('');
    expect(rows()[1]!.querySelector('.pmd-inbox-row-note')).not.toBeNull();
    expect(rows()[2]!.querySelector('.pmd-inbox-row-note')).toBeNull();
    rows()[1]!.click();
    expect(notes().value).toBe('Use this in the 1AR');
    // And it survives closing and reopening.
    button('.pmd-card-preview-close').click();
    open();
    rows()[1]!.click();
    expect(notes().value).toBe('Use this in the 1AR');
  });

  it('closing saves what is in the note box', async () => {
    open();
    rows()[2]!.click();
    notes().value = 'typed and closed';
    notes().dispatchEvent(new Event('input', { bubbles: true }));
    button('.pmd-card-preview-close').click();
    await settle();
    expect(inboxStore.list().find((it) => it.id === 'rx-1')!.note).toBe('typed and closed');
  });

  it('a note being typed is not disturbed when something else arrives', async () => {
    open();
    rows()[1]!.click();
    notes().value = 'half a thou';
    inboxStore.addIncoming([{ ...CARD1, id: 'rx-9', label: 'New arrival', receivedAt: 9000 }]);
    expect(rows().map((r) => r.dataset['id'])[0]).toBe('rx-9');
    expect(selectedId()).toBe('rx-2');
    expect(notes().value).toBe('half a thou');
  });

  it('Remove takes the item out and moves to the next one', async () => {
    open();
    rows()[1]!.click();
    button('.pmd-inbox-remove').click();
    await settle();
    expect(rows().map((r) => r.dataset['id'])).toEqual(['rx-3', 'rx-1']);
    expect(selectedId()).toBe('rx-3');
  });

  it('you can name something you received by editing its subject', async () => {
    open();
    rows()[2]!.click(); // the card that arrived with no subject
    expect(subject().value).toBe('');
    subject().value = '  Best warming   card ';
    subject().dispatchEvent(new Event('input', { bubbles: true }));
    subject().dispatchEvent(new Event('blur'));
    await settle();
    expect(inboxStore.list().find((it) => it.id === 'rx-1')!.subject).toBe('Best warming card');
    // The list shows the name at once, leading the row.
    expect(rows()[2]!.querySelector('.pmd-receive-row-subject')!.textContent).toBe('Best warming card');
    // What was typed is still in the box (the list redraw did not touch it).
    expect(subject().value).toBe('  Best warming   card ');
  });

  it('renaming replaces the sender\'s subject; clearing it removes the name', async () => {
    open();
    rows()[1]!.click();
    subject().value = 'My name for it';
    subject().dispatchEvent(new Event('input', { bubbles: true }));
    rows()[2]!.click(); // switching away saves
    await settle();
    expect(inboxStore.list().find((it) => it.id === 'rx-2')!.subject).toBe('My name for it');
    rows()[1]!.click();
    expect(subject().value).toBe('My name for it');
    subject().value = '';
    subject().dispatchEvent(new Event('input', { bubbles: true }));
    subject().dispatchEvent(new Event('blur'));
    await settle();
    expect(inboxStore.list().find((it) => it.id === 'rx-2')!.subject).toBeUndefined();
    expect(rows()[1]!.querySelector('.pmd-receive-row-subject')).toBeNull();
  });

  it('an invite can be named too', async () => {
    open();
    subject().value = 'Practice round';
    subject().dispatchEvent(new Event('input', { bubbles: true }));
    subject().dispatchEvent(new Event('blur'));
    await settle();
    expect(rows()[0]!.querySelector('.pmd-receive-row-subject')!.textContent).toBe('Practice round');
    expect(rows()[0]!.querySelector('.pmd-receive-row-label')!.textContent).toBe('Invited you to collaborate on “Aff file”');
  });

  it('can open on a given item (the Receive pill\'s Preview button)', () => {
    openInboxModal({ metaFor: (item) => `${item.senderName} · then`, sessionBadge: 'SES' }, 'rx-1');
    expect(selectedId()).toBe('rx-1');
    expect(previewText()).toContain('first body');
    // Already open: asking for another item moves to it.
    openInboxModal({ metaFor: (item) => `${item.senderName} · then`, sessionBadge: 'SES' }, 'rx-2');
    expect(document.querySelectorAll('.pmd-inbox-dialog').length).toBe(1);
    expect(selectedId()).toBe('rx-2');
  });

  it('an empty inbox says so', async () => {
    await inboxStore.clear();
    open();
    expect(rows()).toEqual([]);
    expect(dialog().textContent).toContain("You haven't received anything yet.");
    expect(button('.pmd-inbox-remove').hidden).toBe(true);
  });

  it('writes a snapshot for a visual check', () => {
    open();
    rows()[1]!.click();
    notes().value = 'Use this in the 1AR';
    if (process.env['CM_DIALOG_SNAPSHOT']) writeFileSync(process.env['CM_DIALOG_SNAPSHOT'], document.body.innerHTML);
    expect(true).toBe(true);
  });
});
