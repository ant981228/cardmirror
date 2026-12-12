// @vitest-environment jsdom
/**
 * Select Speech Document (select-speech-doc-ui.ts): asking for the
 * window twice before the document list arrives must still leave
 * exactly one window, and that one must close.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

let release: (rows: unknown[]) => void = () => {};
const listDocs = vi.fn(() => new Promise<unknown[]>((r) => (release = r)));
vi.mock('../../src/editor/host/index.js', () => ({
  getElectronHost: () => ({ listDocs, speechSet: async () => {} }),
}));

import { openSelectSpeechDocModal } from '../../src/editor/select-speech-doc-ui.js';

const overlays = (): Element[] => [...document.querySelectorAll('.pmd-select-speech-overlay')];

afterEach(() => {
  document.body.replaceChildren();
});

describe('Select Speech Document', () => {
  it('opens once when asked twice before the list arrives, and closes', async () => {
    const first = openSelectSpeechDocModal();
    const second = openSelectSpeechDocModal();
    release([]);
    await Promise.all([first, second]);
    expect(listDocs).toHaveBeenCalledTimes(1);
    expect(overlays()).toHaveLength(1);
    document.querySelector<HTMLButtonElement>('.pmd-select-speech-close')!.click();
    expect(overlays()).toHaveLength(0);
  });
});
