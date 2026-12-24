import { describe, expect, it } from 'vitest';
import { layerScale } from '../../src/editor/mode-overlay.js';

describe('layerScale', () => {
  it('uses the reported zoom when the measurement agrees with it', () => {
    // 980 client px across 753.846 local px is 130%; a width rounded to
    // 754 measures 1.29973, which is 23px of drift 118,000px down.
    expect(layerScale(980, 754, 1.3)).toBe(1.3);
    expect(layerScale(980, 753.846, 1.3)).toBe(1.3);
    expect(layerScale(980, 653, 1.5)).toBe(1.5);
  });

  it('agrees across the rounding of a narrow pane', () => {
    // 150 local px rounded from 150.4: the widest relative rounding a
    // pane is likely to show.
    expect(layerScale(150.4 * 1.1, 150, 1.1)).toBe(1.1);
  });

  it('keeps the measurement when the reported zoom is something else', () => {
    // Client rectangles not multiplied by zoom.
    expect(layerScale(754, 754, 1.3)).toBe(1);
    // A scaled ancestor on top of the zoom.
    expect(layerScale(980 * 0.5, 753.846, 1.3)).toBeCloseTo(0.65, 4);
    // The next step of zoom is never taken for this one.
    expect(layerScale(980, 980 / 1.25, 1.3)).toBeCloseTo(1.25, 6);
  });

  it('measures when the browser reports no zoom', () => {
    expect(layerScale(980, 700, undefined)).toBeCloseTo(1.4, 6);
    expect(layerScale(980, 980, Number.NaN)).toBe(1);
  });

  it('falls back when the layer has no width yet', () => {
    expect(layerScale(0, 0, 1.2)).toBe(1.2);
    expect(layerScale(0, 0, undefined)).toBe(1);
    expect(layerScale(980, 0, undefined)).toBe(1);
  });
});
