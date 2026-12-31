// @vitest-environment jsdom
/**
 * Hover select borrows "Maximum text width" while it is armed, when
 * the user has no width of their own set.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { settings, SETTING_METADATA, SETTINGS_DEFAULTS } from '../../src/editor/settings.js';
import {
  effectiveMaxTextWidthPx,
  noteHoverSelectArmed,
  onHoverSelectTextWidthChange,
} from '../../src/editor/text-width.js';
import { isHoverSelectArmed, setHoverSelectArmed } from '../../src/editor/hover-select-ui.js';

// jsdom has no Web Animations; the mode's key display fades in with one.
beforeAll(() => {
  const proto = Element.prototype as unknown as { animate?: unknown };
  proto.animate ??= () => ({ cancel() {}, finished: Promise.resolve() });
});

afterEach(() => {
  setHoverSelectArmed(false);
  noteHoverSelectArmed(false);
  settings.set('maxTextWidthPx', 0);
  settings.set('maxTextWidthChosenPx', 800);
  settings.set('hoverSelectLimitsTextWidth', true);
});

describe('the setting', () => {
  it('is on by default and sits with the other hover select settings', () => {
    expect(SETTINGS_DEFAULTS.hoverSelectLimitsTextWidth).toBe(true);
    const meta = SETTING_METADATA.find((m) => m.key === 'hoverSelectLimitsTextWidth');
    expect(meta?.kind).toBe('toggle');
    expect(meta?.category).toBe('accessibility');
    expect(meta?.section).toBe('Selecting without dragging');
  });

  it('survives a settings import as off, and defaults to on when absent', () => {
    settings.replaceAll({ hoverSelectLimitsTextWidth: false });
    expect(settings.get('hoverSelectLimitsTextWidth')).toBe(false);
    settings.replaceAll({});
    expect(settings.get('hoverSelectLimitsTextWidth')).toBe(true);
  });

  it('maximum text width is off by default, with 800 px in its box', () => {
    expect(SETTINGS_DEFAULTS.maxTextWidthPx).toBe(0);
    expect(SETTINGS_DEFAULTS.maxTextWidthChosenPx).toBe(800);
  });

  it('the width in the box has no row of its own', () => {
    expect(SETTING_METADATA.some((m) => m.key === 'maxTextWidthChosenPx')).toBe(false);
  });

  it('settings saved before the width was kept by itself keep their width', () => {
    settings.replaceAll({ maxTextWidthPx: 1100 });
    expect(settings.get('maxTextWidthChosenPx')).toBe(1100);
    settings.replaceAll({ maxTextWidthPx: 0 });
    expect(settings.get('maxTextWidthChosenPx')).toBe(800);
    settings.replaceAll({ maxTextWidthPx: 0, maxTextWidthChosenPx: 950 });
    expect(settings.get('maxTextWidthChosenPx')).toBe(950);
    settings.replaceAll({ maxTextWidthChosenPx: 99999 });
    expect(settings.get('maxTextWidthChosenPx')).toBe(3000);
    // With the limit on, the box always holds the limit's width.
    settings.replaceAll({ maxTextWidthPx: 1100, maxTextWidthChosenPx: 900 });
    expect(settings.get('maxTextWidthChosenPx')).toBe(1100);
  });
});

describe('the width in force', () => {
  it('is none with hover select off', () => {
    expect(effectiveMaxTextWidthPx()).toBe(0);
  });

  it('is the width in the Maximum text width box while hover select is armed', () => {
    noteHoverSelectArmed(true);
    expect(effectiveMaxTextWidthPx()).toBe(800);
    settings.set('maxTextWidthChosenPx', 1000);
    expect(effectiveMaxTextWidthPx()).toBe(1000);
    noteHoverSelectArmed(false);
    expect(effectiveMaxTextWidthPx()).toBe(0);
  });

  it('stays none while armed with the setting off', () => {
    settings.set('hoverSelectLimitsTextWidth', false);
    noteHoverSelectArmed(true);
    expect(effectiveMaxTextWidthPx()).toBe(0);
  });

  it("is the user's own width whether or not hover select is armed", () => {
    settings.set('maxTextWidthPx', 1100);
    expect(effectiveMaxTextWidthPx()).toBe(1100);
    noteHoverSelectArmed(true);
    expect(effectiveMaxTextWidthPx()).toBe(1100);
    settings.set('maxTextWidthPx', 600);
    expect(effectiveMaxTextWidthPx()).toBe(600);
  });
});

describe('telling the page', () => {
  it('runs listeners when arming or disarming changes the width', () => {
    const fn = vi.fn();
    const off = onHoverSelectTextWidthChange(fn);
    noteHoverSelectArmed(true);
    expect(fn).toHaveBeenCalledTimes(1);
    noteHoverSelectArmed(true);
    expect(fn).toHaveBeenCalledTimes(1);
    noteHoverSelectArmed(false);
    expect(fn).toHaveBeenCalledTimes(2);
    off();
    noteHoverSelectArmed(true);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('runs the listener before the new width is in force', () => {
    const seen: number[] = [];
    const off = onHoverSelectTextWidthChange(() => seen.push(effectiveMaxTextWidthPx()));
    noteHoverSelectArmed(true);
    off();
    // The listener is told after the state changed, so that it can apply
    // the new width; what was on screen is still the old layout.
    expect(seen).toEqual([800]);
  });

  it('does not run listeners when the width does not change', () => {
    const fn = vi.fn();
    const off = onHoverSelectTextWidthChange(fn);
    settings.set('maxTextWidthPx', 900);
    noteHoverSelectArmed(true);
    noteHoverSelectArmed(false);
    settings.set('maxTextWidthPx', 0);
    settings.set('hoverSelectLimitsTextWidth', false);
    noteHoverSelectArmed(true);
    noteHoverSelectArmed(false);
    off();
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('hover select itself', () => {
  it('turns the width on when armed and off when disarmed', () => {
    setHoverSelectArmed(true);
    expect(isHoverSelectArmed()).toBe(true);
    expect(effectiveMaxTextWidthPx()).toBe(800);
    setHoverSelectArmed(false);
    expect(effectiveMaxTextWidthPx()).toBe(0);
  });
});
