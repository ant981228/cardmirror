/**
 * Horizontal placement of the search palette. `left` is the bar's CENTER
 * (the stylesheet shifts it back by half its width), so a center near the
 * window's edge puts half the bar off screen. That happened with a pane
 * narrower than the bar's 240px minimum at the window's edge, and with a
 * pane partly scrolled out of view in the wide-scroll three-pane layout.
 */

import { describe, expect, it } from 'vitest';
import { paletteHorizontalPlacement } from '../../src/editor/quick-card-search-ui.js';

const edges = (p: { left: number; width: number }) => ({
  from: p.left - p.width / 2,
  to: p.left + p.width / 2,
});

describe('paletteHorizontalPlacement', () => {
  it('centers over a wide pane at full width, as before', () => {
    expect(paletteHorizontalPlacement({ left: 200, width: 800 }, 1200)).toEqual({ left: 600, width: 540 });
  });

  it('shrinks to fit a narrower pane, as before', () => {
    expect(paletteHorizontalPlacement({ left: 0, width: 400 }, 1200)).toEqual({ left: 200, width: 376 });
  });

  it('centers in the window when there is no pane', () => {
    expect(paletteHorizontalPlacement(null, 1000)).toEqual({ left: 500, width: 540 });
  });

  it('keeps the bar inside the window for a narrow pane at the right edge', () => {
    // A 200px pane flush with the right edge: the bar keeps its 240px
    // minimum, so centering over the pane would hang 20px off screen.
    const p = paletteHorizontalPlacement({ left: 800, width: 200 }, 1000);
    expect(p.width).toBe(240);
    expect(edges(p).to).toBeLessThanOrEqual(1000 - 8);
  });

  it('keeps the bar inside the window for a pane partly scrolled off the left', () => {
    const p = paletteHorizontalPlacement({ left: -500, width: 600 }, 1000);
    expect(edges(p).from).toBeGreaterThanOrEqual(8);
  });

  it('keeps the bar inside the window for a pane partly scrolled off the right', () => {
    const p = paletteHorizontalPlacement({ left: 900, width: 600 }, 1000);
    expect(edges(p).to).toBeLessThanOrEqual(1000 - 8);
  });

  it('never grows wider than the window', () => {
    const p = paletteHorizontalPlacement({ left: 0, width: 230 }, 250);
    expect(p.width).toBe(234);
    expect(edges(p).from).toBeGreaterThanOrEqual(8);
    expect(edges(p).to).toBeLessThanOrEqual(250 - 8);
  });
});
