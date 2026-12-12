// @vitest-environment jsdom
/**
 * The renderer's part in inbox mirroring. Pinned:
 *  - removing an item tells the host whether it is a delete (mirrored)
 *    or a local removal (a joined invite: the other machine keeps it);
 *  - the settings row's wording for each state and ending;
 *  - the settings mirror is cleaned on import.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

const remove = vi.fn(async () => {});
vi.mock('../../src/editor/host/index.js', () => ({
  getElectronHost: () => ({
    pairingInboxList: async () => [
      { id: 'rx-1', label: 'A', type: 'card', sliceJson: {}, senderName: '', senderCode: '', receivedAt: 1, read: false },
      { id: 'rx-2', label: 'B', type: 'room-invite', sliceJson: {}, senderName: '', senderCode: '', receivedAt: 2, read: false },
    ],
    onPairingInboxChanged: () => () => {},
    pairingInboxRemove: remove,
  }),
  getHost: () => ({ kind: 'electron' }),
}));

import { inboxStore } from '../../src/editor/pairing/inbox-store.js';
import {
  PAIRING_MIRROR_ERRORS,
  pairingMirrorEndedText,
  pairingMirrorStatusText,
} from '../../src/editor/pairing/mirror-text.js';
import { settings } from '../../src/editor/settings.js';

beforeEach(() => remove.mockClear());

describe('inbox mirroring, renderer side', () => {
  it('a delete is mirrored; a removal on join is local only', async () => {
    await inboxStore.init();
    await inboxStore.remove('rx-1');
    expect(remove).toHaveBeenLastCalledWith('rx-1', false);
    await inboxStore.remove('rx-2', { localOnly: true });
    expect(remove).toHaveBeenLastCalledWith('rx-2', true);
    expect(inboxStore.list()).toHaveLength(0);
  });

  it('words each state', () => {
    const st = { partnerCode: 'cmk1.x', partnerLabel: 'Desk (macOS)', paused: false };
    expect(pairingMirrorStatusText({ ...st, state: 'none' })).toBe('Not mirrored');
    expect(pairingMirrorStatusText({ ...st, state: 'pending' })).toMatch(/Waiting/);
    expect(pairingMirrorStatusText({ ...st, state: 'active' })).toBe('Mirroring with Desk (macOS)');
    expect(pairingMirrorStatusText({ ...st, state: 'active', partnerLabel: '' })).toBe('Mirroring with your other machine');
    expect(pairingMirrorStatusText({ ...st, state: 'active', paused: true })).toMatch(/paused/);
  });

  it('words every way a link can fail or end', () => {
    for (const key of ['badCode', 'self', 'busy', 'notSameAccount', 'account', 'noAccount', 'selfHosted', 'off', 'network']) {
      expect(PAIRING_MIRROR_ERRORS[key], key).toBeTruthy();
    }
    const texts = ['partner', 'account', 'refusedBusy', 'refusedAccount', 'expired'].map(pairingMirrorEndedText);
    expect(new Set(texts).size).toBe(5);
    expect(pairingMirrorEndedText('account')).toMatch(/same Debate Decoded account/);
  });

  it('keeps the settings mirror a short string', () => {
    settings.replaceAll({ ...settings.exportObject(), pairingMirrorPartner: 42 } as never);
    expect(settings.get('pairingMirrorPartner')).toBe('');
    settings.replaceAll({ ...settings.exportObject(), pairingMirrorPartner: 'Desk (macOS)' });
    expect(settings.get('pairingMirrorPartner')).toBe('Desk (macOS)');
    settings.set('pairingMirrorPartner', '');
  });
});
