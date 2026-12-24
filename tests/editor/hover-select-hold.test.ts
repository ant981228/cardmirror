import { describe, expect, it } from 'vitest';
import { HOLD_ONE_WORD_MS, releaseApplies } from '../../src/editor/hover-select-core.js';
import { settings } from '../../src/editor/settings.js';

describe('hold to apply: what letting go of the key does', () => {
  it('applies once the far end has left the first word, however short the hold', () => {
    expect(releaseApplies(true, 0)).toBe(true);
    expect(releaseApplies(true, 40)).toBe(true);
  });

  it('treats a quick press and release on the first word as a tap', () => {
    expect(releaseApplies(false, 0)).toBe(false);
    expect(releaseApplies(false, HOLD_ONE_WORD_MS - 1)).toBe(false);
  });

  it('applies to the one word after a deliberate hold', () => {
    expect(releaseApplies(false, HOLD_ONE_WORD_MS)).toBe(true);
    expect(releaseApplies(false, 2000)).toBe(true);
  });

  it('is off unless asked for', () => {
    expect(settings.get('hoverSelectHoldToApply')).toBe(false);
  });
});

describe('slower aim and the magnifier', () => {
  it('moves the aim a third as far as the pointer', async () => {
    const { AIM_GAIN, slowAimX } = await import('../../src/editor/hover-select-core.js');
    expect(AIM_GAIN).toBe(3);
    const o = { docX: 400, ptrX: 400 };
    expect(slowAimX(o, 400)).toBe(400);
    expect(slowAimX(o, 460)).toBe(420);
    expect(slowAimX(o, 340)).toBe(380);
  });

  it('re-centring on the pointer leaves the aim where it was', async () => {
    const { slowAimX } = await import('../../src/editor/hover-select-core.js');
    const o = { docX: 400, ptrX: 400 };
    const aim = slowAimX(o, 640);
    const again = { docX: aim, ptrX: 640 };
    expect(slowAimX(again, 640)).toBe(aim);
    expect(slowAimX(again, 643)).toBeCloseTo(aim + 1, 6);
  });

  it('draws the aim at the pointer and everything else enlarged about it', async () => {
    const { loupeX, slowAimX } = await import('../../src/editor/hover-select-core.js');
    expect(loupeX(420, 420, 460)).toBe(460);
    expect(loupeX(430, 420, 460)).toBe(490);
    // Under slower aim a point of the text keeps its place on screen
    // while the pointer moves: the enlarged line stands still.
    const o = { docX: 400, ptrX: 400 };
    const at = (ptrX: number): number => loupeX(455, slowAimX(o, ptrX), ptrX);
    expect(at(400)).toBeCloseTo(at(520), 6);
  });

  it('is off unless asked for', () => {
    expect(settings.get('precisionMagnifier')).toBe('off');
  });
});
