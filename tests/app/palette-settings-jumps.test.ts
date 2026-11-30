// @vitest-environment jsdom
/**
 * The search palette's settings results for things that are not
 * settings rows: "benchmark" and "update" (which, like "version",
 * shows the running version).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { bootApp, sampleDoc } from './_harness.js';
import { searchSettingsSource } from '../../src/editor/quick-card-search-ui.js';
import { appVersion } from '../../src/editor/install-info.js';

beforeAll(async () => {
  await bootApp({ open: { path: '/docs/File.cmir', doc: sampleDoc('body'), docId: 'd' } });
}, 60_000);

// jsdom has no CSS.escape; the settings window uses it to find a target.
(globalThis as { CSS?: { escape(v: string): string } }).CSS ??= { escape: (v: string) => v };

describe('palette jumps into settings', () => {
  it('"benchmark" (or a start of it) offers the Performance benchmark section', () => {
    for (const q of ['benchmark', 'bench', 'performance benchmark']) {
      const hit = searchSettingsSource(q).find((r) => r.name === 'Performance benchmark');
      expect(hit?.settingsTarget, q).toEqual({ category: 'general', anchor: 'performance-benchmark' });
    }
    expect(searchSettingsSource('font').some((r) => r.name === 'Performance benchmark')).toBe(false);
  });

  // This harness runs as the web app, which has no Check for updates
  // button: the result still shows the version and lands on the About
  // section. (On desktop the same result targets the button.)
  it('"update" shows the version, as "version" does', () => {
    for (const q of ['update', 'upd', 'check for updates']) {
      const hit = searchSettingsSource(q).find((r) => r.name === `CardMirror ${appVersion}`);
      expect(hit, q).toBeDefined();
      expect(hit?.settingsTarget, q).toEqual({ category: 'general', anchor: 'about-this-install' });
    }
  });

  it('"version" still shows the version', () => {
    const hit = searchSettingsSource('version').find((r) => r.name === `CardMirror ${appVersion}`);
    expect(hit?.settingsTarget).toEqual({ category: 'general', anchor: 'about-this-install' });
  });

  it('the benchmark target exists in the settings window', async () => {
    const { openSettings, closeSettings } = await import('../../src/editor/settings-ui.js');
    openSettings({ category: 'general', anchor: 'performance-benchmark' });
    await new Promise((r) => setTimeout(r, 0));
    expect(document.querySelector('[data-anchor="performance-benchmark"]')?.textContent).toContain('Performance benchmark');
    closeSettings();
  });
});
