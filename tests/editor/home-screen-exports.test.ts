// @vitest-environment jsdom
/**
 * Home screen's Recent exports section: copies written from a working
 * document (send / read / marked / custom) list here, below Sessions,
 * instead of taking places among the ten recent files. Pinned: hidden
 * while empty, appears live when an export is written, lists newest
 * first with at most five, reopens through the same callback as a
 * recent file, and Clear empties it without touching Recent.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { homeScreen, type HomeScreenCallbacks } from '../../src/editor/home-screen.js';
import { recordRecent, recordRecentExport, listRecents } from '../../src/editor/recents-store.js';

const section = (): HTMLElement => document.querySelector<HTMLElement>('.pmd-home-exports-section')!;
const rows = (): HTMLButtonElement[] =>
  Array.from(section().querySelectorAll<HTMLButtonElement>('.pmd-home-recent'));
const names = (): string[] => rows().map((r) => r.querySelector('.pmd-home-recent-name')!.textContent ?? '');

describe('home screen — recent exports', () => {
  let cb: HomeScreenCallbacks;

  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '';
    cb = {
      newDoc: vi.fn(),
      newSpeechDoc: vi.fn(),
      open: vi.fn(),
      openRecent: vi.fn(),
      manageQuickCards: vi.fn(),
      reopenWorkspace: vi.fn(),
    };
    homeScreen.mount(document.body, cb);
    homeScreen.show();
  });
  afterEach(() => homeScreen.hide());

  it('is hidden until there is an export, then lists it live under its own heading', () => {
    expect(section().hidden).toBe(true);
    recordRecentExport({ handle: '/out/Aff (send).docx', filename: 'Aff (send).docx', format: 'docx' });
    expect(section().hidden).toBe(false);
    expect(section().querySelector('.pmd-home-section-title')!.textContent).toBe('Recent exports');
    expect(names()).toEqual(['Aff (send)']);
    // It comes after the Sessions section in the page.
    const sessions = document.querySelector('.pmd-home-sessions-section')!;
    expect(sessions.compareDocumentPosition(section()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the newest five, reopens like a recent file, and Clear leaves Recent alone', () => {
    recordRecent({ handle: '/docs/working.cmir', filename: 'working.cmir', format: 'cmir' });
    for (let i = 0; i < 6; i++) {
      recordRecentExport({ handle: `/out/e${i}.docx`, filename: `e${i}.docx`, format: 'docx' });
    }
    expect(names()).toEqual(['e5', 'e4', 'e3', 'e2', 'e1']);
    rows()[0]!.click();
    expect(cb.openRecent).toHaveBeenCalledWith(expect.objectContaining({ handle: '/out/e5.docx' }));
    (section().querySelector('.pmd-home-recents-clear') as HTMLButtonElement).click();
    expect(section().hidden).toBe(true);
    expect(listRecents().map((r) => r.filename)).toEqual(['working.cmir']);
  });
});
