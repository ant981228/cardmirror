// @vitest-environment jsdom
/**
 * The search palette opened over a window on the overlay stack (the
 * Inbox): the palette takes the keyboard — typing reaches it, and Esc
 * closes the palette, not the window under it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/editor/file-search-client.js', async () => ({
  getFileIndexClient: async () => null,
  setFileIndexClientForTests: () => {},
}));

import { quickCardSearchUI } from '../../src/editor/quick-card-search-ui.js';
import { inboxStore, type InboxItem } from '../../src/editor/pairing/inbox-store.js';
import { openInboxModal, closeInboxModalForTests } from '../../src/editor/pairing/inbox-modal.js';
import { isAnyOverlayOpen } from '../../src/editor/overlay-stack.js';

const deps = { metaFor: () => 'x', sessionBadge: 'SES', senderOf: (i: InboxItem) => i.senderName };
const palette = (): HTMLElement | null => document.querySelector('.pmd-qcs-input');
const inbox = (): HTMLElement | null => document.querySelector('.pmd-inbox-dialog');
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
function openPalette(): void {
  quickCardSearchUI.open({ view: null, paneEl: null, runCommand: () => {}, openFilePath: () => {} });
}
/** A key pressed with the keyboard in `el`; true when it was allowed through. */
function key(el: Element, k: string): boolean {
  return el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
}

beforeEach(async () => {
  localStorage.clear();
  await inboxStore.init();
});
afterEach(async () => {
  quickCardSearchUI.close();
  closeInboxModalForTests();
  await tick();
  document.body.innerHTML = '';
});

describe('search palette over the Inbox', () => {
  it('typing reaches the palette (the Inbox does not swallow the keys)', () => {
    openInboxModal(deps);
    // With only the Inbox open, a key aimed outside it is swallowed.
    const stray = document.createElement('input');
    document.body.appendChild(stray);
    expect(key(stray, 'a')).toBe(false);
    openPalette();
    expect(document.activeElement).toBe(palette());
    expect(key(palette()!, 'a')).toBe(true);
  });

  it('Esc closes the palette and leaves the Inbox open; a second Esc closes the Inbox', async () => {
    openInboxModal(deps);
    const list = inbox()!.querySelector<HTMLElement>('.pmd-inbox-list')!;
    list.focus();
    openPalette();
    key(palette()!, 'Escape');
    expect(palette()).toBeNull();
    expect(inbox()).not.toBeNull();
    // The keyboard is back in the Inbox, not in the document under it.
    expect(document.activeElement).toBe(list);
    await tick();
    key(list, 'Escape');
    expect(inbox()).toBeNull();
    await tick();
    expect(isAnyOverlayOpen()).toBe(false);
  });
});
