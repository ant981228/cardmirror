/**
 * Theme colors from a picture: finds the colors that make up an image
 * and returns up to three of them as seed colors for the Theme colors
 * picker, so the picker's dots take the picture's colors.
 *
 * The picture is decoded and read on this device and is not kept:
 * only the colors it yields reach the `appTheme` setting.
 */

import {
  APP_THEME_MAX_COLORS,
  depthOf,
  isGreySeed,
  seedFromOklch,
  srgbToOklch,
  vividnessOf,
  type AppThemeColor,
} from './app-theme.js';

/** Below this OKLCH chroma a pixel is grey: it belongs to no color. */
const GREY_CHROMA = 0.02;

/** A picture with less than this share of colored pixels is treated
 *  as black and white. */
const MIN_COLORED = 0.02;

/** Pixels more transparent than this are not part of the picture. */
const MIN_ALPHA = 128;

/** How many colors the picture is first sorted into, before like
 *  colors are joined. */
const START_GROUPS = 12;

/** Passes that move each starting color to the middle of its pixels. */
const REFINE_PASSES = 6;

/** Lightness counts half as much as hue and chroma when pixels are
 *  sorted into colors, so a shadow falling across one surface does
 *  not split it before a different hue is told apart. */
const LIGHTNESS_WEIGHT = 0.5;

/** Two colors are different hues when both are colored and their hues
 *  are at least this many degrees apart. */
const HUE_APART = 25;

/** Two colors of one hue are different shades when their depths
 *  differ by this much, or their vividness by `VIVIDNESS_APART`. */
const DEPTH_APART = 0.15;
const VIVIDNESS_APART = 0.3;

/** A color needs this share of the picture's color to be offered. */
const MIN_SHARE = 0.03;

/** Running sums for one color: pixel count, summed OKLab coordinates
 *  and summed vividness (the color's weight in the picture). */
interface Group {
  n: number;
  l: number;
  a: number;
  b: number;
  weight: number;
}

function seedOf(g: Group): AppThemeColor {
  const a = g.a / g.n;
  const b = g.b / g.n;
  return seedFromOklch(g.l / g.n, Math.hypot(a, b), (Math.atan2(b, a) * 180) / Math.PI);
}

function hueGap(x: number, y: number): number {
  return Math.abs(((x - y + 540) % 360) - 180);
}

function hueApart(x: AppThemeColor, y: AppThemeColor): boolean {
  return !isGreySeed(x) && !isGreySeed(y) && hueGap(x.h, y.h) >= HUE_APART;
}

/** Whether two seeds would look different as theme colors: another
 *  hue, or another shade of the same one. */
function distinct(x: AppThemeColor, y: AppThemeColor): boolean {
  return (
    hueApart(x, y) ||
    Math.abs(depthOf(x) - depthOf(y)) >= DEPTH_APART ||
    Math.abs(x.c - y.c) >= VIVIDNESS_APART
  );
}

function distance(g: Group, l: number, a: number, b: number): number {
  const dl = (g.l / g.n - l) * LIGHTNESS_WEIGHT;
  const da = g.a / g.n - a;
  const db = g.b / g.n - b;
  return dl * dl + da * da + db * db;
}

/**
 * The colors of an image as theme seeds: one to
 * `APP_THEME_MAX_COLORS`, or none when the image has no visible
 * pixels. `rgba` is four bytes a pixel, as canvas image data.
 *
 * Colored pixels are sorted into a dozen colors in OKLab, and colors
 * too alike to tell apart as seeds are joined. A color's weight is
 * the vividness of its pixels added up, so a large muted area and a
 * small vivid one can both register and greys register as nothing.
 * The heaviest color comes first. The rest of the three places go
 * to different hues before lighter or darker shades of a hue already
 * taken, so a second hue in the picture is not crowded out by shades
 * of the first. A picture with next to no color gives a single grey.
 */
export function themeColorsFromPixels(rgba: ArrayLike<number>): AppThemeColor[] {
  const ls: number[] = [];
  const as: number[] = [];
  const bs: number[] = [];
  const ws: number[] = [];
  let visible = 0;
  let lightnessSum = 0;

  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3]! < MIN_ALPHA) continue;
    const [l, c, h] = srgbToOklch(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!);
    visible++;
    lightnessSum += l;
    if (c < GREY_CHROMA) continue;
    const rad = (h * Math.PI) / 180;
    ls.push(l);
    as.push(c * Math.cos(rad));
    bs.push(c * Math.sin(rad));
    ws.push(vividnessOf(c));
  }

  if (visible === 0) return [];
  const count = ls.length;
  if (count < visible * MIN_COLORED) return [seedFromOklch(lightnessSum / visible, 0, 0)];

  // Starting colors: the fullest cells of a coarse OKLab grid, which
  // puts every start on a color the picture really has much of.
  const cells = new Map<number, Group>();
  for (let i = 0; i < count; i++) {
    const key =
      Math.min(5, Math.floor(ls[i]! * 6)) * 10000 +
      Math.floor((as[i]! + 0.5) / 0.05) * 100 +
      Math.floor((bs[i]! + 0.5) / 0.05);
    let cell = cells.get(key);
    if (!cell) cells.set(key, (cell = { n: 0, l: 0, a: 0, b: 0, weight: 0 }));
    cell.n++;
    cell.l += ls[i]!;
    cell.a += as[i]!;
    cell.b += bs[i]!;
    cell.weight += ws[i]!;
  }
  let groups = [...cells.values()].sort((x, y) => y.n - x.n).slice(0, START_GROUPS);

  for (let pass = 0; pass < REFINE_PASSES; pass++) {
    const next: Group[] = groups.map(() => ({ n: 0, l: 0, a: 0, b: 0, weight: 0 }));
    for (let i = 0; i < count; i++) {
      let best = 0;
      let bestD = Infinity;
      for (let g = 0; g < groups.length; g++) {
        const d = distance(groups[g]!, ls[i]!, as[i]!, bs[i]!);
        if (d < bestD) {
          bestD = d;
          best = g;
        }
      }
      const into = next[best]!;
      into.n++;
      into.l += ls[i]!;
      into.a += as[i]!;
      into.b += bs[i]!;
      into.weight += ws[i]!;
    }
    groups = next.filter((g) => g.n > 0);
  }

  // Join the closest pair that would not look different as seeds,
  // until every color left does.
  for (;;) {
    const seeds = groups.map(seedOf);
    let pair: [number, number] | null = null;
    let pairD = Infinity;
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        if (distinct(seeds[i]!, seeds[j]!)) continue;
        const gj = groups[j]!;
        const d = distance(groups[i]!, gj.l / gj.n, gj.a / gj.n, gj.b / gj.n);
        if (d < pairD) {
          pairD = d;
          pair = [i, j];
        }
      }
    }
    if (!pair) break;
    const [i, j] = pair;
    const x = groups[i]!;
    const y = groups[j]!;
    groups[i] = { n: x.n + y.n, l: x.l + y.l, a: x.a + y.a, b: x.b + y.b, weight: x.weight + y.weight };
    groups.splice(j, 1);
  }

  const total = groups.reduce((sum, g) => sum + g.weight, 0);
  const ranked = groups
    .sort((x, y) => y.weight - x.weight)
    .map((g, i) => ({ seed: seedOf(g), kept: i === 0 || g.weight >= total * MIN_SHARE }))
    .filter((c) => c.kept)
    .map((c) => c.seed);
  // A color too pale to tint anything is offered only when the
  // picture has nothing stronger.
  const colored = ranked.filter((seed) => !isGreySeed(seed));
  const pool = colored.length > 0 ? colored : ranked.slice(0, 1);

  const picked = [pool[0]!];
  for (const seed of pool.slice(1)) {
    if (picked.length >= APP_THEME_MAX_COLORS) break;
    if (picked.every((p) => hueApart(p, seed))) picked.push(seed);
  }
  for (const seed of pool) {
    if (picked.length >= APP_THEME_MAX_COLORS) break;
    if (!picked.includes(seed)) picked.push(seed);
  }
  return picked;
}

/** Longest edge, in pixels, of the copy of the picture that is read.
 *  The picture's colors survive the shrink, and reading stays instant
 *  for a full-size photo. */
const SAMPLE_EDGE = 96;

/** Decode a picture file and return a small copy's pixels as RGBA
 *  bytes. Rejects when the file is not a picture this device can
 *  decode. */
export async function readPhotoPixels(file: Blob): Promise<Uint8ClampedArray> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, SAMPLE_EDGE / Math.max(bitmap.width, bitmap.height, 1));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('No 2D canvas');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h).data;
  } finally {
    bitmap.close();
  }
}
