// @vitest-environment jsdom
/**
 * Turning "Menus and dialogs appear instantly" off while a dialog is
 * open must not fade that dialog in a second time. The entrance rules
 * start to match what is already on screen the moment the root
 * attribute goes, and a CSS animation starts when its rule starts to
 * apply, so the app ends those entrances at once.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { SettingsStore } from '../../src/editor/settings.js';
import { bootApp } from './_harness.js';

// Imported after the boot: the store reads what the harness saved for
// it the first time the module is loaded.
let settings: SettingsStore;

interface FakeAnimation {
  animationName?: string;
  finish: ReturnType<typeof vi.fn>;
}
let running: FakeAnimation[] = [];
const fake = (animationName?: string): FakeAnimation => ({ animationName, finish: vi.fn() });

beforeAll(async () => {
  await bootApp({ settings: { instantEntrances: true } });
  settings = (await import('../../src/editor/settings.js')).settings;
  // jsdom has no Web Animations.
  (document as unknown as { getAnimations: () => FakeAnimation[] }).getAnimations = () => running;
}, 60_000);

describe('"Menus and dialogs appear instantly" (whole app)', () => {
  it('starts with entrances off', () => {
    expect(document.documentElement.getAttribute('data-entrances')).toBe('off');
  });

  it('turning it off ends the entrances that would replay, and nothing else', () => {
    const fade = fake('pmd-fade-in');
    const dialog = fake('pmd-dialog-in');
    const pulse = fake('pmd-save-saving-pulse');
    const scripted = fake();
    running = [fade, dialog, pulse, scripted];
    settings.set('instantEntrances', false);
    expect(document.documentElement.hasAttribute('data-entrances')).toBe(false);
    expect(fade.finish).toHaveBeenCalledTimes(1);
    expect(dialog.finish).toHaveBeenCalledTimes(1);
    expect(pulse.finish).not.toHaveBeenCalled();
    expect(scripted.finish).not.toHaveBeenCalled();
  });

  it('a later change to another setting leaves a real entrance alone', () => {
    const fade = fake('pmd-fade-in');
    running = [fade];
    settings.set('navFollowCursor', !settings.get('navFollowCursor'));
    expect(fade.finish).not.toHaveBeenCalled();
    settings.set('navFollowCursor', !settings.get('navFollowCursor'));
  });

  it('turning it on ends nothing', () => {
    const fade = fake('pmd-fade-in');
    running = [fade];
    settings.set('instantEntrances', true);
    expect(document.documentElement.getAttribute('data-entrances')).toBe('off');
    expect(fade.finish).not.toHaveBeenCalled();
  });
});
