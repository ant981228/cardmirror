import { describe, expect, it } from 'vitest';
import { themeColorsFromPixels } from '../../src/editor/app-theme-photo.js';
import {
  APP_THEME_DEPTH,
  depthOf,
  displayColor,
  oklchToHex,
  seedFromOklch,
  srgbToOklch,
} from '../../src/editor/app-theme.js';

type Rgb = [number, number, number];

function bytes(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** An image made of solid areas: `[color, pixel count, alpha?]`. */
function image(...areas: [Rgb, number, number?][]): Uint8ClampedArray {
  const total = areas.reduce((n, a) => n + a[1], 0);
  const out = new Uint8ClampedArray(total * 4);
  let i = 0;
  for (const [[r, g, b], count, alpha = 255] of areas) {
    for (let k = 0; k < count; k++) {
      out.set([r, g, b, alpha], i);
      i += 4;
    }
  }
  return out;
}

const hueGap = (a: number, b: number): number => Math.abs(((a - b + 540) % 360) - 180);

const SKY: Rgb = bytes(oklchToHex(0.75, 0.09, 240));
const GRASS: Rgb = bytes(oklchToHex(0.6, 0.14, 140));
const BRICK: Rgb = bytes(oklchToHex(0.5, 0.15, 30));
const GOLD: Rgb = bytes(oklchToHex(0.8, 0.14, 90));

describe('srgbToOklch', () => {
  it('reads the anchors: white, black, and the hue of pure red', () => {
    const [lw, cw] = srgbToOklch(255, 255, 255);
    expect(lw).toBeCloseTo(1, 3);
    expect(cw).toBeLessThan(0.001);
    expect(srgbToOklch(0, 0, 0)[0]).toBeCloseTo(0, 5);
    const [lr, cr, hr] = srgbToOklch(255, 0, 0);
    expect(lr).toBeCloseTo(0.628, 2);
    expect(cr).toBeCloseTo(0.258, 2);
    expect(hr).toBeCloseTo(29.2, 0);
  });

  it('undoes oklchToHex for a color inside sRGB', () => {
    const [l, c, h] = srgbToOklch(...bytes(oklchToHex(0.6, 0.1, 200)));
    expect(l).toBeCloseTo(0.6, 2);
    expect(c).toBeCloseTo(0.1, 2);
    expect(hueGap(h, 200)).toBeLessThan(1.5);
  });
});

describe('seedFromOklch', () => {
  it('gives the seed whose picker dot is that color', () => {
    const seed = seedFromOklch(0.5, 0.1, 250);
    expect(displayColor(seed)).toBe(oklchToHex(0.5, 0.1, 250));
  });

  it('keeps vividness and depth inside what a seed can hold', () => {
    const seed = seedFromOklch(0.05, 0.4, -30);
    expect(seed.c).toBe(1);
    expect(seed.h).toBe(330);
    expect(depthOf(seed)).toBe(APP_THEME_DEPTH.deep);
    expect(depthOf(seedFromOklch(0.99, 0.05, 10))).toBe(APP_THEME_DEPTH.pale);
  });
});

describe('themeColorsFromPixels', () => {
  it('a one-color picture gives that color: hue, vividness and depth', () => {
    const colors = themeColorsFromPixels(image([SKY, 500]));
    expect(colors).toHaveLength(1);
    expect(hueGap(colors[0]!.h, 240)).toBeLessThan(3);
    expect(displayColor(colors[0]!)).toBe(displayColor(seedFromOklch(...srgbToOklch(...SKY))));
    expect(depthOf(colors[0]!)).toBeCloseTo(0.75, 1);
  });

  it('orders the colors by how much of the picture they are', () => {
    const colors = themeColorsFromPixels(image([GRASS, 300], [SKY, 900], [BRICK, 150]));
    expect(colors).toHaveLength(3);
    expect(hueGap(colors[0]!.h, 240)).toBeLessThan(4);
    expect(hueGap(colors[1]!.h, 140)).toBeLessThan(4);
    expect(hueGap(colors[2]!.h, 30)).toBeLessThan(4);
  });

  it('never gives more than three colors', () => {
    const colors = themeColorsFromPixels(image([SKY, 400], [GRASS, 300], [BRICK, 250], [GOLD, 200]));
    expect(colors).toHaveLength(3);
    // Gold is the smallest area and the one left out.
    expect(colors.every((c) => hueGap(c.h, 90) > 20)).toBe(true);
  });

  it('a small vivid area can outrank a large muted one, but a speck is ignored', () => {
    const muted: Rgb = bytes(oklchToHex(0.7, 0.03, 240));
    const vivid: Rgb = bytes(oklchToHex(0.6, 0.2, 30));
    const ranked = themeColorsFromPixels(image([muted, 700], [vivid, 300]));
    expect(hueGap(ranked[0]!.h, 30)).toBeLessThan(4);
    expect(hueGap(ranked[1]!.h, 240)).toBeLessThan(6);
    const speck = themeColorsFromPixels(image([SKY, 990], [vivid, 10]));
    expect(speck).toHaveLength(1);
    expect(hueGap(speck[0]!.h, 240)).toBeLessThan(4);
  });

  it('a light and a dark shade of one hue are two colors', () => {
    const light: Rgb = bytes(oklchToHex(0.8, 0.08, 236));
    const dark: Rgb = bytes(oklchToHex(0.4, 0.1, 246));
    const colors = themeColorsFromPixels(image([light, 600], [dark, 400]));
    expect(colors).toHaveLength(2);
    expect(colors.every((c) => hueGap(c.h, 241) < 8)).toBe(true);
    expect(depthOf(colors[0]!)).toBeCloseTo(0.8, 1);
    expect(depthOf(colors[1]!)).toBeCloseTo(0.4, 1);
  });

  it('shades too close to tell apart come out as one color', () => {
    const a: Rgb = bytes(oklchToHex(0.7, 0.09, 238));
    const b: Rgb = bytes(oklchToHex(0.62, 0.1, 244));
    const colors = themeColorsFromPixels(image([a, 500], [b, 500]));
    expect(colors).toHaveLength(1);
    expect(hueGap(colors[0]!.h, 241)).toBeLessThan(6);
    expect(depthOf(colors[0]!)).toBeGreaterThan(0.62);
    expect(depthOf(colors[0]!)).toBeLessThan(0.7);
  });

  it('a second hue is taken before another shade of the first', () => {
    const light: Rgb = bytes(oklchToHex(0.8, 0.09, 240));
    const mid: Rgb = bytes(oklchToHex(0.58, 0.11, 240));
    const dark: Rgb = bytes(oklchToHex(0.36, 0.09, 240));
    const colors = themeColorsFromPixels(image([light, 400], [mid, 350], [dark, 300], [GOLD, 120]));
    expect(colors).toHaveLength(3);
    expect(hueGap(colors[0]!.h, 240)).toBeLessThan(5);
    // Gold is the smallest area, but it is the only other hue.
    expect(hueGap(colors[1]!.h, 90)).toBeLessThan(5);
    expect(hueGap(colors[2]!.h, 240)).toBeLessThan(5);
    expect(Math.abs(depthOf(colors[2]!) - depthOf(colors[0]!))).toBeGreaterThan(0.14);
  });

  it('a picture of one hue in three shades fills all three places', () => {
    const light: Rgb = bytes(oklchToHex(0.82, 0.08, 150));
    const mid: Rgb = bytes(oklchToHex(0.6, 0.12, 150));
    const dark: Rgb = bytes(oklchToHex(0.36, 0.08, 150));
    const colors = themeColorsFromPixels(image([light, 400], [mid, 350], [dark, 300]));
    expect(colors).toHaveLength(3);
    expect(colors.every((c) => hueGap(c.h, 150) < 6)).toBe(true);
    expect(new Set(colors.map((c) => Math.round(depthOf(c) * 10))).size).toBe(3);
  });

  it('hues 25 degrees apart are two colors', () => {
    const a: Rgb = bytes(oklchToHex(0.6, 0.12, 200));
    const b: Rgb = bytes(oklchToHex(0.6, 0.12, 226));
    const colors = themeColorsFromPixels(image([a, 500], [b, 400]));
    expect(colors).toHaveLength(2);
    expect(hueGap(colors[0]!.h, 200)).toBeLessThan(3);
    expect(hueGap(colors[1]!.h, 226)).toBeLessThan(3);
  });

  it('a hue that straddles 0 degrees is one color, not two', () => {
    const a: Rgb = bytes(oklchToHex(0.6, 0.14, 356));
    const b: Rgb = bytes(oklchToHex(0.6, 0.14, 4));
    const colors = themeColorsFromPixels(image([a, 500], [b, 500]));
    expect(colors).toHaveLength(1);
    expect(hueGap(colors[0]!.h, 0)).toBeLessThan(4);
  });

  it('greys, white and black do not vote', () => {
    const colors = themeColorsFromPixels(
      image([[255, 255, 255], 600], [[20, 20, 20], 300], [[128, 128, 128], 300], [GRASS, 100]),
    );
    expect(colors).toHaveLength(1);
    expect(hueGap(colors[0]!.h, 140)).toBeLessThan(4);
  });

  it('a black-and-white picture gives one grey at the picture\'s lightness', () => {
    const colors = themeColorsFromPixels(image([[40, 40, 40], 500], [[70, 70, 70], 500]));
    expect(colors).toHaveLength(1);
    expect(colors[0]!.c).toBe(0);
    expect(depthOf(colors[0]!)).toBeLessThan(0.45);
  });

  it('transparent pixels are not part of the picture', () => {
    const colors = themeColorsFromPixels(image([BRICK, 900, 0], [SKY, 100]));
    expect(colors).toHaveLength(1);
    expect(hueGap(colors[0]!.h, 240)).toBeLessThan(4);
  });

  it('a picture with nothing visible gives no colors', () => {
    expect(themeColorsFromPixels(image([BRICK, 50, 0]))).toEqual([]);
    expect(themeColorsFromPixels(new Uint8ClampedArray(0))).toEqual([]);
  });
});
