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
import { quickCardsStore } from '../../src/editor/quick-cards-store.js';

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
const subject = (): HTMLTextAreaElement => dialog().querySelector<HTMLTextAreaElement>('.pmd-inbox-subject')!;
const notes = (): HTMLTextAreaElement => dialog().querySelector<HTMLTextAreaElement>('.pmd-inbox-notes-input')!;
const button = (cls: string): HTMLButtonElement => dialog().querySelector<HTMLButtonElement>(cls)!;
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
/** Quick cards the Inbox asked Manage Quick Cards to show. */
let openedQuickCards: string[] = [];
function open(): void {
  openInboxModal({
    metaFor: (item) => `${item.senderName} · then`,
    sessionBadge: 'SES',
    senderOf: (item: InboxItem) => item.senderName,
    openQuickCard: (id) => void openedQuickCards.push(id),
  });
}

beforeEach(async () => {
  localStorage.clear();
  await inboxStore.init();
  // Everything out, the Archive included.
  for (const it of [...inboxStore.list(), ...inboxStore.archivedList()]) await inboxStore.remove(it.id);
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
    // In place of a preview: one card naming the kind, the document and
    // the sender, without repeating the header's one-line summary.
    const card = dialog().querySelector('.pmd-inbox-invite-card')!;
    expect(card.querySelector('.pmd-inbox-invite-kind')!.textContent).toBe('Co-editing session invitation');
    expect(card.querySelector('.pmd-inbox-invite-title')!.textContent).toBe('Aff file');
    expect(card.querySelector('.pmd-inbox-invite-from')!.textContent).toBe('From Alex');
    expect(card.textContent).not.toContain('Invited you to collaborate');
    expect(dialog().querySelectorAll('.pmd-inbox-message')).toHaveLength(0);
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
    button('.pmd-bulk-close').click();
    open();
    rows()[1]!.click();
    expect(notes().value).toBe('Use this in the 1AR');
  });

  it('closing saves what is in the note box', async () => {
    open();
    rows()[2]!.click();
    notes().value = 'typed and closed';
    notes().dispatchEvent(new Event('input', { bubbles: true }));
    button('.pmd-bulk-close').click();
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

  it('the subject box wraps (a multi-line box), but Enter finishes instead of adding a line', async () => {
    open();
    rows()[2]!.click();
    expect(subject().tagName).toBe('TEXTAREA');
    subject().focus();
    subject().value = 'A long name';
    subject().dispatchEvent(new Event('input', { bubbles: true }));
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    subject().dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    await settle();
    expect(inboxStore.list().find((it) => it.id === 'rx-1')!.subject).toBe('A long name');
    // A pasted line break is saved as a space: a subject is one line.
    subject().value = 'two\nlines';
    subject().dispatchEvent(new Event('input', { bubbles: true }));
    subject().dispatchEvent(new Event('blur'));
    await settle();
    expect(inboxStore.list().find((it) => it.id === 'rx-1')!.subject).toBe('two lines');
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
    openInboxModal({ metaFor: (item) => `${item.senderName} · then`, sessionBadge: 'SES', senderOf: (item: InboxItem) => item.senderName }, 'rx-1');
    expect(selectedId()).toBe('rx-1');
    expect(previewText()).toContain('first body');
    // Already open: asking for another item moves to it.
    openInboxModal({ metaFor: (item) => `${item.senderName} · then`, sessionBadge: 'SES', senderOf: (item: InboxItem) => item.senderName }, 'rx-2');
    expect(document.querySelectorAll('.pmd-inbox-dialog').length).toBe(1);
    expect(selectedId()).toBe('rx-2');
  });

  describe('archive', () => {
    const tab = (v: string): HTMLButtonElement => dialog().querySelector<HTMLButtonElement>(`.pmd-inbox-tab[data-view="${v}"]`)!;
    const ids = (): Array<string | undefined> => rows().map((r) => r.dataset['id']);

    it('Archive takes an item out of the inbox and the Receive pill\'s list, and keeps it in the Archive', async () => {
      open();
      rows()[1]!.click(); // rx-2, unread until selected
      button('.pmd-inbox-archive').click();
      await settle();
      expect(ids()).toEqual(['rx-3', 'rx-1']);
      expect(selectedId()).toBe('rx-3'); // moved on to another item
      // What the Receive pill reads: the active list and its unread count.
      expect(inboxStore.list().map((it) => it.id).sort()).toEqual(['rx-1', 'rx-3']);
      expect(inboxStore.archivedList().map((it) => it.id)).toEqual(['rx-2']);
      expect(tab('inbox').textContent).toBe('Inbox 2');
      expect(tab('archive').textContent).toBe('Archive 1');
      // The Archive tab shows it, with its subject, preview and notes.
      tab('archive').click();
      expect(ids()).toEqual(['rx-2']);
      expect(selectedId()).toBe('rx-2');
      expect(previewText()).toContain('second body');
      expect(button('.pmd-inbox-archive').textContent).toBe('Move to inbox');
    });

    it('archiving marks the item read, and an archived item never counts as unread', async () => {
      await inboxStore.setArchived('rx-1', true);
      expect(inboxStore.archivedList()[0]!.read).toBe(true);
      expect(inboxStore.unreadCount()).toBe(2);
    });

    it('Move to inbox brings it back', async () => {
      await inboxStore.setArchived('rx-2', true);
      open();
      tab('archive').click();
      button('.pmd-inbox-archive').click();
      await settle();
      expect(ids()).toEqual([]);
      expect(dialog().textContent).toContain('Nothing archived');
      tab('inbox').click();
      expect(ids()).toEqual(['rx-3', 'rx-2', 'rx-1']);
    });

    it('Clear empties the inbox but leaves the Archive alone', async () => {
      await inboxStore.setArchived('rx-2', true);
      await inboxStore.clear();
      expect(inboxStore.list()).toEqual([]);
      expect(inboxStore.archivedList().map((it) => it.id)).toEqual(['rx-2']);
      open();
      expect(dialog().textContent).toContain('Your inbox is empty.');
      tab('archive').click();
      expect(ids()).toEqual(['rx-2']);
    });

    it('a note and a name typed just before archiving go with the item', async () => {
      open();
      rows()[2]!.click();
      notes().value = 'keep for nationals';
      notes().dispatchEvent(new Event('input', { bubbles: true }));
      subject().value = 'Nationals file';
      subject().dispatchEvent(new Event('input', { bubbles: true }));
      button('.pmd-inbox-archive').click();
      await settle();
      const kept = inboxStore.archivedList()[0]!;
      expect(kept.note).toBe('keep for nationals');
      expect(kept.subject).toBe('Nationals file');
    });

    it('Remove deletes an archived item for good', async () => {
      await inboxStore.setArchived('rx-2', true);
      open();
      tab('archive').click();
      button('.pmd-inbox-remove').click();
      await settle();
      expect(inboxStore.archivedList()).toEqual([]);
      expect(inboxStore.list().length).toBe(2);
    });
  });

  describe('the preview\'s outline', () => {
    const nav = (): HTMLElement => dialog().querySelector<HTMLElement>('.pmd-recover-preview-nav')!;
    const divider = (): HTMLElement => dialog().querySelector<HTMLElement>('.pmd-inbox-nav-divider')!;
    const pullTab = (): HTMLButtonElement => button('.pmd-inbox-nav-pull-tab');
    /** The × on the outline itself (not the magnifier beside it). */
    const closeX = (): HTMLButtonElement => nav().querySelector<HTMLButtonElement>('.pmd-nav-close:not(.pmd-nav-search-btn)')!;
    const drag = (dx: number): void => {
      divider().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 300, button: 0 }));
      document.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 300 + dx }));
      document.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 300 + dx }));
    };

    it('starts collapsed with a pull tab; the tab opens it and the × on the outline closes it', () => {
      open();
      rows()[1]!.click(); // rx-2
      expect(nav().hidden).toBe(true);
      expect(pullTab().hidden).toBe(false);
      pullTab().click();
      expect(nav().hidden).toBe(false);
      expect(divider().hidden).toBe(false);
      expect(pullTab().hidden).toBe(true);
      closeX().click();
      expect(nav().hidden).toBe(true);
      expect(pullTab().hidden).toBe(false);
      // There is no Outline button in the bottom bar.
      expect(dialog().querySelector('.pmd-inbox-nav-toggle')).toBeNull();
    });

    it('whether it is open is remembered per message', () => {
      open();
      rows()[1]!.click(); // rx-2
      pullTab().click();
      // Another message has its own state: still collapsed.
      rows()[2]!.click(); // rx-1
      expect(nav().hidden).toBe(true);
      // Back to the first: open, as it was left.
      rows()[1]!.click();
      expect(nav().hidden).toBe(false);
      // And after closing and reopening the Inbox.
      button('.pmd-bulk-close').click();
      open();
      rows()[1]!.click();
      expect(nav().hidden).toBe(false);
      rows()[2]!.click();
      expect(nav().hidden).toBe(true);
      // Collapsing it again is remembered too.
      rows()[1]!.click();
      closeX().click();
      rows()[2]!.click();
      rows()[1]!.click();
      expect(nav().hidden).toBe(true);
    });

    it('forgets the setting of a message that has been deleted', async () => {
      open();
      rows()[1]!.click();
      pullTab().click();
      expect(localStorage.getItem('pmd-inbox-nav-open')).toContain('rx-2');
      button('.pmd-bulk-close').click();
      await inboxStore.remove('rx-2');
      open();
      expect(localStorage.getItem('pmd-inbox-nav-open') ?? '').not.toContain('rx-2');
    });

    it('its width follows a drag on the divider, within limits, and is remembered', () => {
      open();
      rows()[1]!.click();
      pullTab().click(); // open it (it starts collapsed)
      expect(nav().style.width).toBe('240px');
      drag(100);
      expect(nav().style.width).toBe('340px');
      drag(-1000);
      expect(nav().style.width).toBe('120px'); // never narrower than the minimum
      drag(60);
      rows()[2]!.click();
      expect(nav().style.width).toBe('180px');
      button('.pmd-bulk-close').click();
      open();
      rows()[1]!.click();
      expect(nav().style.width).toBe('180px');
      divider().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      expect(nav().style.width).toBe('240px');
    });

    it('an invite has no outline and no pull tab', () => {
      open();
      expect(dialog().querySelector('.pmd-inbox-nav-pull-tab')).toBeNull();
      expect(dialog().querySelector('.pmd-recover-preview-nav')).toBeNull();
    });
  });

  describe('Archive and Remove buttons', () => {
    const rowBtn = (i: number, cls: string): HTMLButtonElement => rows()[i]!.querySelector<HTMLButtonElement>(cls)!;
    const ids = (): Array<string | undefined> => rows().map((r) => r.dataset['id']);

    it('are in the toolbar under the heading (icon and word), not in the bottom bar', () => {
      open();
      rows()[1]!.click();
      const toolbar = dialog().querySelector<HTMLElement>('.pmd-inbox-toolbar')!;
      const detail = dialog().querySelector<HTMLElement>('.pmd-inbox-detail')!;
      // Heading, then the toolbar, then the message.
      expect([...detail.children].map((c) => c.className.split(' ')[0])).toEqual([
        'pmd-inbox-detail-head',
        'pmd-inbox-toolbar',
        'pmd-recover-preview-pane',
        'pmd-inbox-notes',
      ]);
      const tools = [...toolbar.querySelectorAll<HTMLButtonElement>('.pmd-inbox-tool')];
      // Archive, Remove and Copy on the left; Read mode alone on the right.
      expect(tools.map((t) => t.textContent)).toEqual(['Archive', 'Delete', 'Make quick card', 'Copy to clipboard', 'Send to speech', 'Send to dropzone', 'Block sender', '']);
      expect(tools.every((t) => t.querySelector('.pmd-icon') !== null)).toBe(true);
      expect([...toolbar.children].map((c) => c.className.split(' ').pop())).toEqual([
        'pmd-inbox-archive',
        'pmd-inbox-remove',
        'pmd-inbox-make-quick-card',
        'pmd-card-preview-copy',
        'pmd-card-send-speech',
        'pmd-card-send-dropzone',
        'pmd-inbox-block',
        'pmd-inbox-tool-icon-only',
      ]);
      // Read mode is the ribbon's eye alone — no word — last in the row,
      // right after the other buttons (nothing pushes it to the far side).
      const read = tools[tools.length - 1]!;
      expect(read.classList.contains('pmd-card-preview-readmode')).toBe(true);
      expect(read.querySelector('.pmd-icon-read-mode')).not.toBeNull();
      expect(read.textContent).toBe('');
      expect(read.getAttribute('aria-label')).toBe('Read mode');
      expect(toolbar.querySelector('.pmd-inbox-actions-spacer')).toBeNull();
      // No bottom bar and no Close button: the × and Esc close.
      expect(dialog().querySelector('.pmd-bulk-actions')).toBeNull();
      expect(dialog().querySelector('.pmd-card-preview-close')).toBeNull();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(document.querySelector('.pmd-inbox-dialog')).toBeNull();
    });

    it('are on every row of the list, and act on THAT row without selecting it', async () => {
      open(); // rx-3 selected
      // Stacked at the row's right end: Archive above the bin.
      const stack = rows()[0]!.querySelector('.pmd-inbox-row-actions')!;
      expect([...stack.children].map((c) => c.className.split(' ').pop())).toEqual(['pmd-receive-row-archive', 'pmd-receive-row-trash']);
      expect(rows().every((r) => r.querySelector('.pmd-receive-row-archive') && r.querySelector('.pmd-receive-row-trash'))).toBe(true);
      rowBtn(2, '.pmd-receive-row-archive').click(); // archive rx-1
      await settle();
      expect(ids()).toEqual(['rx-3', 'rx-2']);
      expect(selectedId()).toBe('rx-3'); // the open message did not change
      expect(inboxStore.archivedList().map((it) => it.id)).toEqual(['rx-1']);
      rowBtn(1, '.pmd-receive-row-trash').click(); // delete rx-2
      await settle();
      expect(ids()).toEqual(['rx-3']);
      expect(selectedId()).toBe('rx-3');
    });

    it('in the Archive the row and toolbar buttons move the item back', async () => {
      await inboxStore.setArchived('rx-1', true);
      await inboxStore.setArchived('rx-2', true);
      open();
      dialog().querySelector<HTMLButtonElement>('.pmd-inbox-tab[data-view="archive"]')!.click();
      expect(rowBtn(0, '.pmd-receive-row-archive').title).toBe('Move to inbox');
      expect(button('.pmd-inbox-toolbar .pmd-inbox-archive').textContent).toBe('Move to inbox');
      rowBtn(1, '.pmd-receive-row-archive').click();
      await settle();
      expect(inboxStore.list().map((it) => it.id).sort()).toEqual(['rx-1', 'rx-3']);
      expect(ids()).toEqual(['rx-2']);
    });
  });

  it('can open straight on the Archive tab, and an open Inbox switches tab when asked (the Open Inbox / Open Archive commands)', async () => {
    await inboxStore.setArchived('rx-1', true);
    const deps = { metaFor: (item: InboxItem) => `${item.senderName} · then`, sessionBadge: 'SES', senderOf: (item: InboxItem) => item.senderName };
    openInboxModal(deps, undefined, 'archive');
    expect(rows().map((r) => r.dataset['id'])).toEqual(['rx-1']);
    expect(dialog().querySelector('.pmd-inbox-tab-on')!.getAttribute('data-view')).toBe('archive');
    openInboxModal(deps, undefined, 'inbox');
    expect(document.querySelectorAll('.pmd-inbox-dialog').length).toBe(1);
    expect(rows().map((r) => r.dataset['id'])).toEqual(['rx-3', 'rx-2']);
  });

  describe('tags', () => {
    const tagsBtn = (): HTMLButtonElement => button('.pmd-inbox-tags-btn');
    const popup = (): HTMLElement | null => dialog().querySelector('.pmd-inbox-tag-popup');
    const tagInput = (): HTMLInputElement => popup()!.querySelector<HTMLInputElement>('.pmd-inbox-tag-input')!;
    const tagRows = (): string[] => [...popup()!.querySelectorAll('.pmd-inbox-tag-row')].map((r) => r.textContent ?? '');
    const ticked = (): string[] =>
      [...popup()!.querySelectorAll<HTMLLabelElement>('label.pmd-inbox-tag-row')]
        .filter((r) => r.querySelector<HTMLInputElement>('input')!.checked)
        .map((r) => r.textContent ?? '');
    const typeTag = (v: string): void => {
      tagInput().value = v;
      tagInput().dispatchEvent(new Event('input', { bubbles: true }));
    };
    const enter = (): void => void tagInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    const tagsOf = (id: string): string[] | undefined => inboxStore.list().find((it) => it.id === id)?.tags;

    it('the Tags button sits on the subject\'s row and opens a pop-up; typing a new tag creates it', async () => {
      open();
      rows()[1]!.click(); // rx-2
      expect(tagsBtn().parentElement!.classList.contains('pmd-inbox-subject-row')).toBe(true);
      expect(tagsBtn().textContent).toBe('Tags');
      tagsBtn().click();
      expect(popup()).not.toBeNull();
      expect(popup()!.textContent).toContain('No tags yet');
      typeTag('  round  3 ');
      expect(tagRows()).toEqual(['Create “round 3”']);
      enter();
      await settle();
      expect(tagsOf('rx-2')).toEqual(['round 3']);
      expect(tagsBtn().textContent).toBe('Tags 1');
      // Shown on the message and on its row in the list.
      expect([...dialog().querySelectorAll('.pmd-inbox-detail-meta .pmd-inbox-tag-chip')].map((c) => c.textContent)).toEqual(['round 3']);
      expect([...rows()[1]!.querySelectorAll('.pmd-inbox-tag-chip')].map((c) => c.textContent)).toEqual(['round 3']);
      // The box is cleared and the new tag is in the list, ticked.
      expect(tagInput().value).toBe('');
      expect(ticked()).toEqual(['round 3']);
    });

    it('existing tags are a tick-list you can multi-select, and typing narrows it', async () => {
      await inboxStore.setTags('rx-1', ['econ', 'impact', 'Economy DA']);
      open();
      rows()[1]!.click(); // rx-2 has none yet
      tagsBtn().click();
      expect(tagRows()).toEqual(['econ', 'Economy DA', 'impact']); // A to Z
      expect(ticked()).toEqual([]);
      const boxes = (): HTMLInputElement[] => [...popup()!.querySelectorAll<HTMLInputElement>('label.pmd-inbox-tag-row input')];
      boxes()[0]!.click();
      await settle();
      boxes()[2]!.click();
      await settle();
      expect(tagsOf('rx-2')).toEqual(['econ', 'impact']);
      expect(ticked()).toEqual(['econ', 'impact']);
      // Typing searches the existing tags (any part, any case).
      typeTag('ECON');
      expect(tagRows()).toEqual(['econ', 'Economy DA']); // exact match exists: no Create row
      typeTag('eco');
      expect(tagRows()).toEqual(['Create “eco”', 'econ', 'Economy DA']);
      // Unticking removes the tag.
      typeTag('');
      boxes()[0]!.click();
      await settle();
      expect(tagsOf('rx-2')).toEqual(['impact']);
    });

    it('Enter on an existing tag\'s name ticks it rather than making a duplicate, whatever the case', async () => {
      await inboxStore.setTags('rx-1', ['Econ']);
      open();
      rows()[1]!.click();
      tagsBtn().click();
      typeTag('econ');
      enter();
      await settle();
      expect(tagsOf('rx-2')).toEqual(['Econ']);
      expect(inboxStore.allTags()).toEqual(['Econ']);
    });

    it('Escape closes the pop-up first, then the Inbox; clicking elsewhere closes the pop-up', () => {
      open();
      rows()[1]!.click();
      tagsBtn().click();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(popup()).toBeNull();
      expect(document.querySelector('.pmd-inbox-dialog')).not.toBeNull();
      tagsBtn().click();
      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      expect(popup()).toBeNull();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(document.querySelector('.pmd-inbox-dialog')).toBeNull();
    });

    it('tags stay with an archived message and are offered from the Archive too', async () => {
      await inboxStore.setTags('rx-1', ['keep']);
      await inboxStore.setArchived('rx-1', true);
      expect(inboxStore.archivedList()[0]!.tags).toEqual(['keep']);
      open();
      rows()[1]!.click();
      tagsBtn().click();
      expect(tagRows()).toEqual(['keep']);
    });
  });

  describe('search and filter', () => {
    const search = (): HTMLInputElement => dialog().querySelector<HTMLInputElement>('.pmd-inbox-search')!;
    const type = (q: string): void => {
      search().value = q;
      search().dispatchEvent(new Event('input', { bubbles: true }));
    };
    /** The list as shown: section headings and message ids, in order. */
    const listing = (): string[] =>
      [...dialog().querySelectorAll<HTMLElement>('.pmd-inbox-list > li')].map((li) =>
        li.classList.contains('pmd-inbox-section') ? `[${li.textContent}]` : (li.dataset['id'] ?? '?'),
      );
    const filterBtn = (): HTMLButtonElement => button('.pmd-inbox-filter-btn');
    const filterPopup = (): HTMLElement | null => dialog().querySelector('.pmd-inbox-filter-popup');
    const filterOption = (label: string): HTMLInputElement =>
      [...filterPopup()!.querySelectorAll<HTMLLabelElement>('label')].find((l) => l.textContent === label)!.querySelector('input')!;

    it('the search box and the Filter button sit on one row above the tabs', () => {
      open();
      const col = dialog().querySelector<HTMLElement>('.pmd-inbox-list-col')!;
      expect([...col.children].map((c) => c.className.split(' ')[0])).toEqual(['pmd-inbox-search-row', 'pmd-inbox-tabs', 'pmd-inbox-bulk', 'pmd-inbox-list']);
      expect([...col.querySelector('.pmd-inbox-search-row')!.children].map((c) => c.className.split(' ').pop())).toEqual([
        'pmd-inbox-search',
        'pmd-inbox-filter-btn',
      ]);
    });

    it('results come from the inbox AND the Archive: inbox first, each under its own heading', async () => {
      await inboxStore.setArchived('rx-1', true); // "Warming causes extinction", body "first body"
      open();
      type('body'); // rx-2 (inbox, "second body") and rx-1 (archive, "first body")
      expect(listing()).toEqual(['[Inbox · 1]', 'rx-2', '[Archive · 1]', 'rx-1']);
      // The Archive's rows are marked as such.
      const archivedRow = rows().find((r) => r.dataset['id'] === 'rx-1')!;
      expect(archivedRow.classList.contains('pmd-inbox-row-archived')).toBe(true);
      expect(rows().find((r) => r.dataset['id'] === 'rx-2')!.classList.contains('pmd-inbox-row-archived')).toBe(false);
      // A content match shows the text around it, with the match marked.
      expect(archivedRow.querySelector('.pmd-inbox-row-snippet mark')!.textContent).toBe('body');
      // Its Archive button is "Move to inbox", whichever tab was showing.
      expect(archivedRow.querySelector<HTMLButtonElement>('.pmd-receive-row-archive')!.title).toBe('Move to inbox');
      // Neither tab is "on" while searching.
      expect(dialog().querySelector('.pmd-inbox-tab-on')).toBeNull();
    });

    it('ranks subject, then sender, then content, within each section', async () => {
      await inboxStore.setSubject('rx-1', 'Decline notes'); // subject match for "decline"
      // rx-2's card is named "Decline causes war" (a heading match).
      open();
      type('decline');
      expect(listing()).toEqual(['[Inbox · 2]', 'rx-1', 'rx-2']);
    });

    it('uses the Find bar\'s folding: a hyphen finds a dash, three dots find an ellipsis', async () => {
      await inboxStore.setSubject('rx-1', 'Aff — round 3… final');
      open();
      type('aff - round');
      expect(listing()).toEqual(['[Inbox · 1]', 'rx-1']);
      type('3... final');
      expect(listing()).toEqual(['[Inbox · 1]', 'rx-1']);
    });

    it('opens the first result without marking it read, and says so when nothing matches', async () => {
      open(); // rx-3 open (and so read); rx-2 and rx-1 unread
      type('first body');
      expect(selectedId()).toBe('rx-1');
      await settle();
      expect(inboxStore.list().find((it) => it.id === 'rx-1')!.read).toBe(false);
      type('zzzz');
      expect(listing()).toEqual([]);
      expect(dialog().textContent).toContain('No messages match “zzzz”.');
    });

    it('clearing the search, or clicking a tab, goes back to the ordinary list', async () => {
      await inboxStore.setArchived('rx-1', true);
      open();
      type('body');
      type('');
      expect(listing()).toEqual(['rx-3', 'rx-2']);
      type('body');
      dialog().querySelector<HTMLButtonElement>('.pmd-inbox-tab[data-view="archive"]')!.click();
      expect(search().value).toBe('');
      expect(listing()).toEqual(['rx-1']);
      // Esc in the search box clears the search before it closes the Inbox.
      type('body');
      search().focus();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(search().value).toBe('');
      expect(document.querySelector('.pmd-inbox-dialog')).not.toBeNull();
    });

    it('the Filter button filters by sender, by when it arrived, and by tag', async () => {
      inboxStore.addIncoming([{ ...CARD1, id: 'rx-b', label: 'From Blair', senderName: 'Blair', senderCode: 'cmk1.BBB', receivedAt: Date.now() }]);
      await inboxStore.setTags('rx-2', ['econ']);
      open();
      expect(filterBtn().textContent).toBe('Filter');
      filterBtn().click();
      expect([...filterPopup()!.querySelectorAll('.pmd-inbox-filter-title')].map((t) => t.textContent)).toEqual(['From', 'Received', 'Tagged']);
      // By sender.
      filterOption('Blair').click();
      expect(listing()).toEqual(['rx-b']);
      expect(filterBtn().textContent).toBe('Filter 1');
      filterOption('Blair').click();
      // By tag.
      filterOption('econ').click();
      expect(listing()).toEqual(['rx-2']);
      filterOption('econ').click();
      // By when: the fixtures are dated 1970, the new one is now.
      filterOption('Last 7 days').click();
      expect(listing()).toEqual(['rx-b']);
      // Filters narrow a search too.
      type('first body');
      expect(listing()).toEqual(['[Inbox · 1]', 'rx-b']);
      type('');
      // Clear filters.
      filterPopup()!.querySelector<HTMLButtonElement>('.pmd-inbox-filter-clear')!.click();
      expect(filterPopup()).toBeNull();
      expect(filterBtn().textContent).toBe('Filter');
      expect(listing().length).toBe(4);
    });
  });

  describe('Make quick card', () => {
    const make = (): HTMLButtonElement => button('.pmd-inbox-make-quick-card');
    const library = () => quickCardsStore.list();
    beforeEach(async () => {
      openedQuickCards = [];
      for (const c of quickCardsStore.list()) await quickCardsStore.remove(c.id);
    });

    it('sits next to Archive and Remove; the subject becomes the name, and tags, note and content come along', async () => {
      await inboxStore.setTags('rx-2', ['econ', 'round 3']);
      await inboxStore.setNote('rx-2', 'Use in the 1AR');
      open();
      rows()[1]!.click(); // rx-2: subject "Read before round 3", card "Decline causes war"
      const toolbar = dialog().querySelector('.pmd-inbox-toolbar')!;
      expect([...toolbar.querySelectorAll('.pmd-inbox-tool')].map((t) => t.textContent).slice(0, 4)).toEqual([
        'Archive',
        'Delete',
        'Make quick card',
        'Copy to clipboard',
      ]);
      make().click();
      await settle();
      expect(library().length).toBe(1);
      const card = library()[0]!;
      expect(card.name).toBe('Read before round 3');
      expect(card.tags).toEqual(['econ', 'round 3']);
      expect(card.note).toBe('Use in the 1AR');
      expect(JSON.stringify(card.contentJson)).toBe(JSON.stringify(CARD2.sliceJson));
      expect(card.textLower).toContain('second body');
      // No "Received from …" source line: a source is a file, and this has none.
      expect(card.sourceName).toBe('');
      // The Inbox closed and Manage Quick Cards was asked to show the card.
      expect(document.querySelector('.pmd-inbox-dialog')).toBeNull();
      expect(openedQuickCards).toEqual([card.id]);
      // The message itself is untouched.
      expect(inboxStore.list().some((it) => it.id === 'rx-2')).toBe(true);
    });

    it('with no subject, the first heading is the name', async () => {
      open();
      rows()[2]!.click(); // rx-1: no subject, heading "Warming causes extinction"
      make().click();
      await settle();
      expect(library()[0]!.name).toBe('Warming causes extinction');
    });

    it('uses what is typed in the subject and note boxes, even if not saved yet', async () => {
      open();
      rows()[2]!.click();
      subject().value = 'Typed just now';
      subject().dispatchEvent(new Event('input', { bubbles: true }));
      notes().value = 'a fresh note';
      notes().dispatchEvent(new Event('input', { bubbles: true }));
      make().click();
      await settle();
      expect(library()[0]!.name).toBe('Typed just now');
      expect(library()[0]!.note).toBe('a fresh note');
    });

    it('making it twice does not make two; a different card with the same name gets a number', async () => {
      open();
      rows()[2]!.click();
      make().click();
      await settle();
      open();
      rows()[2]!.click();
      make().click();
      await settle();
      expect(library().length).toBe(1);
      expect(openedQuickCards).toEqual([library()[0]!.id, library()[0]!.id]);
      // A different message given the same name.
      await inboxStore.setSubject('rx-2', 'Warming causes extinction');
      open();
      rows()[1]!.click();
      make().click();
      await settle();
      // (This test environment has no IndexedDB, so its library holds only
      // the latest write; the new card's NAME is what is being checked.)
      const made = library().find((c) => c.id === openedQuickCards.at(-1))!;
      expect(made.name).toBe('Warming causes extinction (2)');
      expect(made.textLower).toContain('second body');
    });

    it('is not offered for a session invite', () => {
      open(); // the invite is selected
      expect(make().hidden).toBe(true);
    });
  });

  describe('ticking several messages', () => {
    const tick = (i: number): HTMLInputElement => rows()[i]!.querySelector<HTMLInputElement>('.pmd-inbox-row-tick')!;
    const bulk = (): HTMLElement => dialog().querySelector<HTMLElement>('.pmd-inbox-bulk')!;
    const bulkBtn = (cls: string): HTMLButtonElement => bulk().querySelector<HTMLButtonElement>(cls)!;
    const ids = (): Array<string | undefined> => rows().map((r) => r.dataset['id']);
    const confirmDelete = async (): Promise<void> => {
      await settle();
      [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Delete' && !b.closest('.pmd-inbox-dialog'))!.click();
      await settle();
    };

    it('each row has a tick-box under its type chip; ticking brings up the bar at the top of the list', () => {
      open();
      const lead = rows()[1]!.querySelector('.pmd-inbox-row-lead')!;
      expect([...lead.children].map((c) => c.className.split(' ')[0])).toEqual(['pmd-dropzone-row-type', 'pmd-inbox-row-tick-hit']);
      // The box sits inside a larger target; a click on the target ticks it.
      const hit = lead.querySelector<HTMLElement>('.pmd-inbox-row-tick-hit')!;
      expect(hit.tagName).toBe('LABEL');
      expect(hit.querySelector('.pmd-inbox-row-tick')).not.toBeNull();
      expect(bulk().hidden).toBe(true);
      tick(1).click();
      expect(bulk().hidden).toBe(false);
      expect(bulk().textContent).toContain('1 selected');
      // Between the tabs and the list.
      const col = dialog().querySelector('.pmd-inbox-list-col')!;
      expect([...col.children].map((c) => c.className.split(' ')[0])).toEqual([
        'pmd-inbox-search-row',
        'pmd-inbox-tabs',
        'pmd-inbox-bulk',
        'pmd-inbox-list',
      ]);
      // Ticking does not open the message.
      expect(selectedId()).toBe('rx-3');
      tick(2).click();
      expect(bulk().textContent).toContain('2 selected');
      expect(bulkBtn('.pmd-inbox-bulk-archive').hidden).toBe(false);
      expect(bulkBtn('.pmd-inbox-bulk-restore').hidden).toBe(true);
    });

    it('Archive archives every ticked message', async () => {
      open();
      tick(1).click();
      tick(2).click();
      bulkBtn('.pmd-inbox-bulk-archive').click();
      await settle();
      expect(ids()).toEqual(['rx-3']);
      expect(inboxStore.archivedList().map((it) => it.id).sort()).toEqual(['rx-1', 'rx-2']);
      expect(bulk().hidden).toBe(true);
    });

    it('in the Archive the bar offers Move to inbox', async () => {
      await inboxStore.setArchived('rx-1', true);
      await inboxStore.setArchived('rx-2', true);
      open();
      dialog().querySelector<HTMLButtonElement>('.pmd-inbox-tab[data-view="archive"]')!.click();
      tick(0).click();
      tick(1).click();
      expect(bulkBtn('.pmd-inbox-bulk-archive').hidden).toBe(true);
      expect(bulkBtn('.pmd-inbox-bulk-restore').hidden).toBe(false);
      bulkBtn('.pmd-inbox-bulk-restore').click();
      await settle();
      expect(inboxStore.archivedList()).toEqual([]);
      expect(inboxStore.list().length).toBe(3);
    });

    it('Delete asks once, then deletes every ticked message', async () => {
      open();
      tick(1).click();
      tick(2).click();
      bulkBtn('.pmd-inbox-bulk-delete').click();
      await settle();
      expect(document.body.textContent).toContain('Delete 2 messages?');
      expect(inboxStore.list().length).toBe(3); // nothing yet
      await confirmDelete();
      expect(inboxStore.list().map((it) => it.id)).toEqual(['rx-3']);
    });

    it('a row\'s own Archive and Remove still act on that row alone, whatever is ticked', async () => {
      open();
      tick(1).click(); // rx-2 ticked
      rows()[2]!.querySelector<HTMLButtonElement>('.pmd-receive-row-archive')!.click(); // archive rx-1
      await settle();
      expect(inboxStore.archivedList().map((it) => it.id)).toEqual(['rx-1']);
      expect(ids()).toEqual(['rx-3', 'rx-2']);
      // rx-2 is still ticked and still in the inbox.
      expect(tick(1).checked).toBe(true);
      expect(bulk().textContent).toContain('1 selected');
    });

    it('a ticked message that drops out of the list is unticked; Clear unticks all', async () => {
      open();
      tick(1).click();
      tick(2).click();
      const box = dialog().querySelector<HTMLInputElement>('.pmd-inbox-search')!;
      box.value = 'second body'; // only rx-2 matches
      box.dispatchEvent(new Event('input', { bubbles: true }));
      expect(bulk().textContent).toContain('1 selected');
      box.value = '';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      expect(bulk().textContent).toContain('1 selected'); // rx-1 did not come back ticked
      bulk().querySelector<HTMLButtonElement>('.pmd-inbox-bulk-clear')!.click();
      expect(bulk().hidden).toBe(true);
      expect(rows().some((r) => r.querySelector<HTMLInputElement>('.pmd-inbox-row-tick')!.checked)).toBe(false);
    });
  });

  describe('Send to speech and Send to dropzone', () => {
    const speech = (): HTMLButtonElement => button('.pmd-card-send-speech');
    const shelf = (): HTMLButtonElement => button('.pmd-card-send-dropzone');

    it('Send to dropzone is live only while the shelf is on, and puts the card on it', async () => {
      const { settings } = await import('../../src/editor/settings.js');
      const { dropzoneStore } = await import('../../src/editor/dropzone-store.js');
      settings.set('showDropzonePill', false);
      open();
      rows()[1]!.click();
      expect(shelf().disabled).toBe(true);
      expect(shelf().title).toContain('turn it on in Settings');
      // Turned on while the Inbox is open: the button follows.
      settings.set('showDropzonePill', true);
      expect(shelf().disabled).toBe(false);
      const before = dropzoneStore.list().length;
      shelf().click();
      await settle();
      const added = dropzoneStore.list().slice(before);
      expect(added.length).toBe(1);
      expect(JSON.stringify(added[0]!.sliceJson)).toContain('second body');
      settings.set('showDropzonePill', false);
    });

    it('Send to speech is live only while there is a speech document', async () => {
      const { getSpeechDocResolver } = await import('../../src/editor/speech-doc-registry.js');
      const resolver = getSpeechDocResolver();
      resolver.setSpeechByUid(null);
      open();
      rows()[1]!.click();
      expect(speech().disabled).toBe(true);
      expect(speech().title).toContain('No speech document');
      resolver.setSpeechByUid('some-doc');
      expect(speech().disabled).toBe(false);
      resolver.setSpeechByUid(null);
      expect(speech().disabled).toBe(true);
    });

    it('neither is offered for a session invite', () => {
      open();
      expect(speech().hidden).toBe(true);
      expect(shelf().hidden).toBe(true);
    });
  });

  it('an empty inbox says so', async () => {
    await inboxStore.clear();
    open();
    expect(rows()).toEqual([]);
    expect(dialog().textContent).toContain("You haven't received anything yet.");
    expect(dialog().querySelector<HTMLElement>('.pmd-inbox-toolbar')!.hidden).toBe(true);
  });

  it('writes a snapshot for a visual check', async () => {
    await inboxStore.setTags('rx-2', ['round 3', 'econ']);
    await inboxStore.setTags('rx-1', ['impact']);
    open();
    rows()[1]!.click();
    if (process.env['CM_SNAPSHOT_TAG_POPUP']) button('.pmd-inbox-tags-btn').click();
    if (process.env['CM_SNAPSHOT_TICKS']) {
      rows()[1]!.querySelector<HTMLInputElement>('.pmd-inbox-row-tick')!.click();
      rows()[2]!.querySelector<HTMLInputElement>('.pmd-inbox-row-tick')!.click();
      for (const b of dialog().querySelectorAll<HTMLInputElement>('.pmd-inbox-row-tick')) if (b.checked) b.setAttribute('checked', '');
    }
    if (process.env['CM_SNAPSHOT_SEARCH']) {
      await inboxStore.setArchived('rx-1', true);
      const box = dialog().querySelector<HTMLInputElement>('.pmd-inbox-search')!;
      box.value = 'body';
      box.setAttribute('value', 'body');
      box.dispatchEvent(new Event('input', { bubbles: true }));
      if (process.env['CM_SNAPSHOT_SEARCH'] === 'filter') button('.pmd-inbox-filter-btn').click();
    }
    notes().value = 'Use this in the 1AR';
    if (process.env['CM_DIALOG_SNAPSHOT']) writeFileSync(process.env['CM_DIALOG_SNAPSHOT'], document.body.innerHTML);
    expect(true).toBe(true);
  });

describe('the sender in the message heading', () => {
  it('copies the sender\'s pairing code when clicked', async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (t: string) => void copied.push(t) },
      configurable: true,
    });
    const item = inboxStore.list().find((it) => it.senderCode)!;
    openInboxModal({ metaFor: (it) => `${it.senderName} · then`, sessionBadge: 'SES', senderOf: (it: InboxItem) => it.senderName }, item.id);
    const sub = document.querySelector<HTMLElement>('.pmd-inbox-detail-sub')!;
    const btn = sub.querySelector<HTMLButtonElement>('.pmd-inbox-sender')!;
    expect(btn.textContent).toBe(item.senderName);
    expect(sub.textContent).toBe(`${item.senderName} · then`);
    btn.click();
    await Promise.resolve();
    expect(copied).toEqual([item.senderCode]);
  });
});

describe('Block sender', () => {
  it('asks, then adds the sender to the blocked list: their messages leave the Inbox, and nothing is deleted', async () => {
    const { settings } = await import('../../src/editor/settings.js');
    settings.set('pairingBlockedCodes', []);
    const item = inboxStore.list().find((it) => it.senderCode)!;
    const before = inboxStore.list().length;
    const theirs = inboxStore.list().filter((it) => it.senderCode === item.senderCode).length;
    openInboxModal({ metaFor: (it) => `${it.senderName} · then`, sessionBadge: 'SES', senderOf: (it: InboxItem) => it.senderName }, item.id);
    const btn = document.querySelector<HTMLButtonElement>('.pmd-inbox-block')!;
    expect(btn.textContent).toBe('Block sender');
    btn.click();
    await new Promise((r) => setTimeout(r, 0));
    // Asked first: nothing blocked yet.
    expect(settings.get('pairingBlockedCodes')).toEqual([]);
    const ok = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Block')!;
    ok.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(settings.get('pairingBlockedCodes')).toEqual([item.senderCode]);
    expect(inboxStore.list().length).toBe(before - theirs);
    // Unblocking brings them back.
    settings.set('pairingBlockedCodes', []);
    expect(inboxStore.list().length).toBe(before);
  });
});
});
