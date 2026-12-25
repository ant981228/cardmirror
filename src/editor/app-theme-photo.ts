/**
 * Theme colors from a picture: finds the hues that dominate an image
 * and returns them as seed colors for the Theme colors picker, so the
 * picker's dots take the picture's colors.
 *
 * The picture is decoded and read on this device and is not kept:
 * only the colors it yields reach the `appTheme` setting.
 */

import {
  APP_THEME_MAX_COLORS,
  seedFromOklch,
  srgbToOklch,
  vividnessOf,
  type AppThemeColor,
} from './app-theme.js';

/** Hue histogram resolution: 72 bins of 5°. */
const BINS = 72;
const BIN_DEG = 360 / BINS;

/** Below this OKLCH chroma a pixel is grey: its hue is noise, so it
 *  votes for none. */
const GREY_CHROMA = 0.02;

/** Bins either side of a peak that belong to its color (±20°). */
const CLUSTER_REACH = 4;

/** Bins either side of a chosen peak that no later peak may sit in,
 *  so two results are always at least 35° apart. */
const PEAK_SPACING = 6;

/** A further color needs this share of the picture's color to count
 *  as dominant; the first needs none. */
const MIN_SHARE = 0.08;

/** A picture with less than this share of colored pixels is treated
 *  as black and white. */
const MIN_COLORED = 0.02;

/** Pixels more transparent than this are not part of the picture. */
const MIN_ALPHA = 128;

interface Cluster {
  weight: number;
  cos: number;
  sin: number;
  chroma: number;
  lightness: number;
}

/**
 * The dominant colors of an image, most dominant first: one to
 * `APP_THEME_MAX_COLORS` seeds, or none when the image has no
 * visible pixels. `rgba` is four bytes a pixel, as canvas image data.
 *
 * Each colored pixel votes for its hue with its vividness, so a large
 * muted area and a small vivid one can both register and plain greys
 * register as nothing. Peaks of the smoothed hue histogram become
 * the colors; each takes the mean hue, chroma and lightness of the
 * pixels around its peak. A picture with next to no color gives a
 * single grey.
 */
export function themeColorsFromPixels(rgba: ArrayLike<number>): AppThemeColor[] {
  const weight = new Float64Array(BINS);
  const cos = new Float64Array(BINS);
  const sin = new Float64Array(BINS);
  const chroma = new Float64Array(BINS);
  const lightness = new Float64Array(BINS);
  let visible = 0;
  let colored = 0;
  let lightnessSum = 0;

  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3]! < MIN_ALPHA) continue;
    const [l, c, h] = srgbToOklch(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!);
    visible++;
    lightnessSum += l;
    if (c < GREY_CHROMA) continue;
    colored++;
    const w = vividnessOf(c);
    const bin = Math.min(BINS - 1, Math.floor(h / BIN_DEG));
    const rad = (h * Math.PI) / 180;
    weight[bin]! += w;
    cos[bin]! += w * Math.cos(rad);
    sin[bin]! += w * Math.sin(rad);
    chroma[bin]! += w * c;
    lightness[bin]! += w * l;
  }

  if (visible === 0) return [];
  if (colored < visible * MIN_COLORED) return [seedFromOklch(lightnessSum / visible, 0, 0)];

  // Smoothing joins a hue spread over neighbouring bins into one peak.
  const kernel = [1, 2, 3, 2, 1];
  const smooth = new Float64Array(BINS);
  let total = 0;
  for (let b = 0; b < BINS; b++) {
    total += weight[b]!;
    for (let k = -2; k <= 2; k++) smooth[b]! += weight[(b + k + BINS) % BINS]! * kernel[k + 2]!;
  }

  const claimed = new Uint8Array(BINS);
  const clusters: Cluster[] = [];
  while (clusters.length < APP_THEME_MAX_COLORS) {
    let peak = -1;
    for (let b = 0; b < BINS; b++) {
      if (!claimed[b] && smooth[b]! > 0 && (peak < 0 || smooth[b]! > smooth[peak]!)) peak = b;
    }
    if (peak < 0) break;
    const cluster: Cluster = { weight: 0, cos: 0, sin: 0, chroma: 0, lightness: 0 };
    for (let k = -CLUSTER_REACH; k <= CLUSTER_REACH; k++) {
      const b = (peak + k + BINS) % BINS;
      if (claimed[b]) continue;
      cluster.weight += weight[b]!;
      cluster.cos += cos[b]!;
      cluster.sin += sin[b]!;
      cluster.chroma += chroma[b]!;
      cluster.lightness += lightness[b]!;
    }
    for (let k = -PEAK_SPACING; k <= PEAK_SPACING; k++) claimed[(peak + k + BINS) % BINS] = 1;
    if (cluster.weight <= 0) continue;
    if (clusters.length > 0 && cluster.weight < total * MIN_SHARE) continue;
    clusters.push(cluster);
  }

  return clusters
    .sort((a, b) => b.weight - a.weight)
    .map((c) =>
      seedFromOklch(
        c.lightness / c.weight,
        c.chroma / c.weight,
        (Math.atan2(c.sin, c.cos) * 180) / Math.PI,
      ),
    );
}

/** Longest edge, in pixels, of the copy of the picture that is read.
 *  Dominant colors survive the shrink, and reading stays instant for
 *  a full-size photo. */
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
