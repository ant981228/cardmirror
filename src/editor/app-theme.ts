/**
 * App theme generator: turns one to three seed colors and an intensity
 * into values for the chrome color tokens (surfaces, borders, text,
 * hover, accent, drag affordances), for light and dark mode, plus an
 * optional grain texture for the themed chrome.
 *
 * The generated values sit between the style.css defaults and the
 * per-token overrides from Settings → Accessibility: an override
 * always wins, and clearing one falls back to the generated value.
 * Tokens that carry meaning (status, highlight, aff/neg, category
 * chips, annotations) are never generated.
 *
 * Colors are built in OKLCH so equal steps look equal across hues,
 * then clipped into sRGB. Text tokens are pushed away from the
 * surfaces they sit on until they meet a fixed contrast floor, so no
 * seed can produce unreadable chrome.
 */

/** A seed color: hue in degrees, vividness from 0 (grey) to 1, and
 *  an optional depth. */
export interface AppThemeColor {
  h: number;
  c: number;
  /** Depth: the OKLCH lightness of the color itself, from
   *  `APP_THEME_DEPTH.pale` to `APP_THEME_DEPTH.deep`. Absent means
   *  `APP_THEME_DEPTH.standard`. The light/dark mode still decides
   *  whether surfaces are light or dark; within that, a deeper seed
   *  gives a darker, richer tint and a darker accent. The picker sets
   *  it with a slider, not the field, so a color keeps its depth while
   *  it is dragged. */
  l?: number;
}

/** The range of a seed's depth (OKLCH lightness; lower is deeper). */
export const APP_THEME_DEPTH = { pale: 0.85, standard: 0.72, deep: 0.3 } as const;

/** A seed's depth, standard when it carries none. */
export function depthOf(color: AppThemeColor): number {
  return color.l ?? APP_THEME_DEPTH.standard;
}

/** `color` at depth `l`, clamped to the range. The standard depth is
 *  stored as no depth at all, so a color brought back to it matches
 *  the presets again. */
export function withDepth(color: AppThemeColor, l: number): AppThemeColor {
  const clamped = Math.min(APP_THEME_DEPTH.pale, Math.max(APP_THEME_DEPTH.deep, l));
  const { l: _dropped, ...rest } = color;
  return Math.abs(clamped - APP_THEME_DEPTH.standard) < 0.005 ? rest : { ...rest, l: clamped };
}

/** How much deeper than standard a seed is: positive deeper, negative
 *  paler. */
function deepening(color: AppThemeColor): number {
  return APP_THEME_DEPTH.standard - depthOf(color);
}

export interface AppTheme {
  /** Zero colors means the built-in default theme. At most
   *  `APP_THEME_MAX_COLORS`. */
  colors: AppThemeColor[];
  /** 0–1: how strongly the surfaces take the seed's color. */
  intensity: number;
  /** 0–1: strength of the noise texture laid over the themed chrome.
   *  Zero is none. */
  grain: number;
}

export const APP_THEME_MAX_COLORS = 3;
export const DEFAULT_APP_THEME: AppTheme = { colors: [], intensity: 0.5, grain: 0 };

/** Hue step from a color to the one added after it. */
export const APP_THEME_LINK_HUE_STEP = 35;

export type AppThemeMode = 'light' | 'dark';

/** Surface tokens the generator sets, in the shape
 *  `[name, lightness at zero strength, lightness change at full
 *  strength, chroma at full strength]` per mode. Zero strength
 *  reproduces the style.css defaults' lightness with no tint. */
type SurfaceSpec = readonly [name: string, l0: number, dl: number, c1: number];

const LIGHT_SURFACES: readonly SurfaceSpec[] = [
  ['pmd-c-bg', 1.0, -0.03, 0.022],
  ['pmd-c-bg-soft', 0.976, -0.03, 0.028],
  ['pmd-c-surface-soft', 0.985, -0.035, 0.03],
  ['pmd-c-surface', 0.962, -0.09, 0.075],
  ['pmd-c-surface-alt', 0.94, -0.08, 0.07],
  ['pmd-c-border', 0.83, -0.07, 0.06],
  ['pmd-c-border-soft', 0.86, -0.08, 0.06],
  ['pmd-c-divider', 0.905, -0.075, 0.055],
  ['pmd-c-divider-faint', 0.94, -0.07, 0.05],
  ['pmd-c-hover', 0.937, -0.1, 0.07],
  ['pmd-c-hover-strong', 0.905, -0.105, 0.075],
];

const DARK_SURFACES: readonly SurfaceSpec[] = [
  ['pmd-c-bg', 0.218, 0.012, 0.03],
  ['pmd-c-bg-soft', 0.25, 0.012, 0.032],
  ['pmd-c-surface-soft', 0.236, 0.012, 0.032],
  ['pmd-c-surface', 0.27, 0.03, 0.05],
  ['pmd-c-surface-alt', 0.303, 0.03, 0.05],
  ['pmd-c-border', 0.41, 0.02, 0.05],
  ['pmd-c-border-soft', 0.35, 0.02, 0.05],
  ['pmd-c-divider', 0.31, 0.02, 0.045],
  ['pmd-c-divider-faint', 0.283, 0.015, 0.04],
  ['pmd-c-hover', 0.32, 0.03, 0.055],
  ['pmd-c-hover-strong', 0.37, 0.03, 0.06],
];

/** Text tokens: `[name, lightness, chroma at full strength, surface
 *  it must stay readable on, minimum contrast ratio]`. The floors
 *  match what the default palette gives on the same surfaces. */
type TextSpec = readonly [name: string, l: number, c1: number, on: string, min: number];

const LIGHT_TEXT: readonly TextSpec[] = [
  ['pmd-c-text', 0.25, 0.04, 'pmd-c-hover-strong', 9],
  ['pmd-c-text-strong', 0.13, 0.03, 'pmd-c-hover-strong', 12],
  ['pmd-c-text-secondary', 0.45, 0.045, 'pmd-c-surface-alt', 5.5],
  ['pmd-c-text-muted', 0.51, 0.045, 'pmd-c-surface', 4.6],
  ['pmd-c-text-faint', 0.62, 0.04, 'pmd-c-surface', 3.1],
];

const DARK_TEXT: readonly TextSpec[] = [
  ['pmd-c-text', 0.92, 0.02, 'pmd-c-hover-strong', 8],
  ['pmd-c-text-strong', 1.0, 0, 'pmd-c-hover-strong', 9],
  ['pmd-c-text-secondary', 0.78, 0.03, 'pmd-c-surface-alt', 5.5],
  ['pmd-c-text-muted', 0.68, 0.03, 'pmd-c-surface', 4.6],
  ['pmd-c-text-faint', 0.57, 0.03, 'pmd-c-surface', 3.1],
];

const ACCENT_TOKENS = [
  'pmd-c-accent',
  'pmd-c-accent-hover',
  'pmd-c-accent-soft',
  'pmd-c-focus',
  'pmd-c-text-on-accent',
  'pmd-c-drop',
  'pmd-c-drop-soft',
  'pmd-c-drop-mid',
] as const;

/** Every token the generator can set. */
export const APP_THEME_TOKEN_NAMES: readonly string[] = [
  ...LIGHT_SURFACES.map((s) => s[0]),
  ...LIGHT_TEXT.map((t) => t[0]),
  ...ACCENT_TOKENS,
];

/** The generated tokens that also render inside the document. With
 *  the theme limited to the chrome, style.css pins these back to
 *  their defaults on the editor, reading a `--pmd-user-*` mirror of
 *  any per-token override so an override still reaches the page. */
export const APP_THEME_DOC_TOKEN_NAMES: readonly string[] = [
  ...LIGHT_SURFACES.map((s) => s[0]),
  ...LIGHT_TEXT.map((t) => t[0]),
];

/** Name of the mirror variable for a per-token override. */
export function userMirrorVar(token: string): string {
  return '--pmd-user-' + token.replace(/^pmd-/, '');
}

/** Below this vividness a seed is treated as grey: it tints nothing
 *  and the accent stays on its default. */
const GREY_SEED = 0.12;

/** Whether a seed is too pale to tint anything. */
export function isGreySeed(color: AppThemeColor): boolean {
  return color.c < GREY_SEED;
}

/** Chroma of a fully vivid seed when shown in the picker. */
const DISPLAY_CHROMA = 0.17;

// ─── Color math ────────────────────────────────────────────────────

type Rgb = [r: number, g: number, b: number];

function oklchToLinear(l: number, c: number, hDeg: number): Rgb {
  const h = (hDeg * Math.PI) / 180;
  const a = c * Math.cos(h);
  const b = c * Math.sin(h);
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.291485548 * b;
  const L = l_ ** 3;
  const M = m_ ** 3;
  const S = s_ ** 3;
  return [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
  ];
}

function inGamut(rgb: Rgb): boolean {
  const e = 1e-4;
  return rgb.every((v) => v >= -e && v <= 1 + e);
}

/** OKLCH to linear sRGB, lowering chroma until the color fits. */
function toLinearClipped(l: number, c: number, h: number): Rgb {
  const L = Math.min(1, Math.max(0, l));
  let rgb = oklchToLinear(L, c, h);
  if (inGamut(rgb)) return rgb;
  let lo = 0;
  let hi = c;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (inGamut(oklchToLinear(L, mid, h))) lo = mid;
    else hi = mid;
  }
  rgb = oklchToLinear(L, lo, h);
  return [clamp01(rgb[0]), clamp01(rgb[1]), clamp01(rgb[2])];
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function encode(v: number): number {
  const x = clamp01(v);
  return x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
}

function decode(v: number): number {
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function linearToBytes(rgb: Rgb): Rgb {
  return [
    Math.round(encode(rgb[0]) * 255),
    Math.round(encode(rgb[1]) * 255),
    Math.round(encode(rgb[2]) * 255),
  ];
}

function bytesToHex(rgb: Rgb): string {
  return '#' + rgb.map((n) => n.toString(16).padStart(2, '0')).join('');
}

/** An sRGB color given as 0–255 bytes, as OKLCH: lightness 0–1,
 *  chroma, and hue in degrees from 0 up to 360. */
export function srgbToOklch(r: number, g: number, b: number): [l: number, c: number, h: number] {
  const R = decode(r / 255);
  const G = decode(g / 255);
  const B = decode(b / 255);
  const l_ = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m_ = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s_ = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const A = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const Bb = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
  return [L, Math.hypot(A, Bb), wrapHue((Math.atan2(Bb, A) * 180) / Math.PI)];
}

/** An OKLCH color as `#rrggbb`, clipped into sRGB. */
export function oklchToHex(l: number, c: number, h: number): string {
  return bytesToHex(linearToBytes(toLinearClipped(l, c, h)));
}

function hexToBytes(hex: string): Rgb {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [0, 0, 0];
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function luminance(hex: string): number {
  const [r, g, b] = hexToBytes(hex);
  return 0.2126 * decode(r / 255) + 0.7152 * decode(g / 255) + 0.0722 * decode(b / 255);
}

/** WCAG contrast ratio between two `#rrggbb` colors. */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Move a foreground's lightness away from `bg` until it reaches
 *  `min` contrast, or runs out of range. */
function readableOn(l: number, c: number, h: number, bg: string, min: number, mode: AppThemeMode): string {
  const step = mode === 'light' ? -0.01 : 0.01;
  let cur = l;
  let hex = oklchToHex(cur, c, h);
  while (contrastRatio(hex, bg) < min && cur > 0 && cur < 1) {
    cur = Math.min(1, Math.max(0, cur + step));
    hex = oklchToHex(cur, c, h);
  }
  return hex;
}

// ─── Generation ────────────────────────────────────────────────────

export interface GeneratedAppTheme {
  /** Token name (no `--`) to CSS color. */
  tokens: Record<string, string>;
  /** Background image for the main toolbars when the theme has more
   *  than one color; null for a flat surface. */
  wash: string | null;
  /** Tiling noise image for the themed chrome; null for no grain. */
  grain: string | null;
}

/** Opacity of the grain layer at full strength. The layer is blended
 *  with hard-light (see style.css): mid-grey changes nothing, darker
 *  noise multiplies the surface down and lighter noise screens it up,
 *  each by up to this share. */
const GRAIN_MAX_ALPHA = 0.34;

/** A tiling film-grain texture as a CSS image, or null for none:
 *  fine grey noise at an opacity set by `amount` (0–1). It is meant
 *  to be laid over a surface with `background-blend-mode: hard-light`,
 *  so the noise lightens and darkens around the surface's own color
 *  and never greys it. An SVG turbulence filter in a data URL needs
 *  no canvas, tiles without seams (`stitchTiles`) and is identical in
 *  every window. */
export function grainImage(amount: number): string | null {
  const a = clamp01(amount);
  if (a <= 0) return null;
  const alpha = Math.round(a * GRAIN_MAX_ALPHA * 1000) / 1000;
  const svg =
    "<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200'>" +
    // sRGB math keeps the noise centred on mid-grey, hard-light's
    // neutral point.
    "<filter id='n' color-interpolation-filters='sRGB'>" +
    "<feTurbulence type='fractalNoise' baseFrequency='1.25' numOctaves='3' stitchTiles='stitch'/>" +
    // Grey from the mean of the channels, at a constant alpha.
    `<feColorMatrix values='.33 .33 .33 0 0 .33 .33 .33 0 0 .33 .33 .33 0 0 0 0 0 0 ${alpha}'/>` +
    // Turbulence clusters near mid-grey; stretch it so the grain has
    // real lights and darks.
    "<feComponentTransfer><feFuncR type='linear' slope='2.6' intercept='-0.8'/>" +
    "<feFuncG type='linear' slope='2.6' intercept='-0.8'/><feFuncB type='linear' slope='2.6' intercept='-0.8'/>" +
    '</feComponentTransfer></filter>' +
    "<rect width='100%' height='100%' filter='url(#n)'/></svg>";
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

function strengthOf(color: AppThemeColor, intensity: number): number {
  return color.c < GREY_SEED ? 0 : clamp01(intensity) * clamp01(color.c);
}

/** The values a theme generates for `mode`, or null for the default
 *  theme (no colors). */
export function generateAppTheme(theme: AppTheme, mode: AppThemeMode): GeneratedAppTheme | null {
  const base = theme.colors[0];
  if (!base) return null;
  const tokens: Record<string, string> = {};
  const m = strengthOf(base, theme.intensity);
  const surfaces = mode === 'light' ? LIGHT_SURFACES : DARK_SURFACES;
  // A deeper seed darkens and enriches its tint, a paler one lightens
  // it; like the tint itself this scales with strength, so zero
  // intensity stays neutral.
  const depthShift = mode === 'light' ? 0.12 : 0.06;
  const surfaceHex = (spec: SurfaceSpec, strength: number, color: AppThemeColor): string => {
    const deep = deepening(color);
    return oklchToHex(
      spec[1] + spec[2] * strength - depthShift * deep * strength,
      spec[3] * strength * (1 + 0.4 * deep),
      color.h,
    );
  };

  for (const spec of surfaces) tokens[spec[0]] = surfaceHex(spec, m, base);

  for (const [name, l, c1, on, min] of mode === 'light' ? LIGHT_TEXT : DARK_TEXT) {
    tokens[name] = readableOn(l, c1 * m, base.h, tokens[on]!, min, mode);
  }

  const accentSeed = theme.colors[1] ?? base;
  if (accentSeed.c >= GREY_SEED) {
    const h = accentSeed.h;
    const c = 0.1 + 0.09 * clamp01(accentSeed.c);
    const bg = tokens['pmd-c-bg']!;
    if (mode === 'light') {
      // Starts from the seed's depth (0.56 at standard), then goes as
      // dark as white text on a filled button needs.
      let l = Math.min(0.62, Math.max(0.36, 0.56 - 0.385 * deepening(accentSeed)));
      let accent = oklchToHex(l, c, h);
      while (contrastRatio('#ffffff', accent) < 4.5 && l > 0.2) {
        l -= 0.01;
        accent = oklchToHex(l, c, h);
      }
      tokens['pmd-c-accent'] = accent;
      tokens['pmd-c-accent-hover'] = oklchToHex(l - 0.06, c, h);
      tokens['pmd-c-text-on-accent'] = '#ffffff';
      tokens['pmd-c-focus'] = readableOn(l + 0.1, c * 0.9, h, bg, 3, mode);
      tokens['pmd-c-drop'] = accent;
      tokens['pmd-c-drop-soft'] = oklchToHex(0.95, 0.03, h);
      tokens['pmd-c-drop-mid'] = oklchToHex(0.9, 0.055, h);
    } else {
      // On dark surfaces the accent stays light; depth moves it within
      // that.
      const l = Math.min(0.84, Math.max(0.62, 0.72 - 0.3 * deepening(accentSeed)));
      const accent = readableOn(l, c, h, bg, 4.5, mode);
      tokens['pmd-c-accent'] = accent;
      tokens['pmd-c-accent-hover'] = oklchToHex(l + 0.06, c, h);
      tokens['pmd-c-text-on-accent'] =
        contrastRatio('#ffffff', accent) >= 4.5 ? '#ffffff' : '#111111';
      tokens['pmd-c-focus'] = tokens['pmd-c-accent-hover']!;
      tokens['pmd-c-drop'] = accent;
      tokens['pmd-c-drop-soft'] = oklchToHex(0.3, 0.05, h);
      tokens['pmd-c-drop-mid'] = oklchToHex(0.37, 0.07, h);
    }
    const [r, g, b] = hexToBytes(tokens['pmd-c-accent']!);
    tokens['pmd-c-accent-soft'] = `rgba(${r}, ${g}, ${b}, ${mode === 'light' ? 0.12 : 0.18})`;
  }

  let wash: string | null = null;
  if (theme.colors.length > 1) {
    const surface = surfaces.find((s) => s[0] === 'pmd-c-surface')!;
    const stops = theme.colors.map((color) =>
      surfaceHex(surface, strengthOf(color, theme.intensity), color),
    );
    wash = `linear-gradient(90deg, ${stops.join(', ')})`;
  }
  return { tokens, wash, grain: grainImage(theme.grain) };
}

/** What to write inline on the root for each overridable token: the
 *  user's override if there is one, else the generated value, else
 *  null (remove, so the stylesheet default applies). */
export function resolveColorTokens(
  overrides: Readonly<Record<string, string>>,
  generated: Readonly<Record<string, string>>,
  knownTokens: readonly string[],
): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const token of knownTokens) {
    const own = Object.prototype.hasOwnProperty.call(overrides, token)
      ? overrides[token]!
      : Object.prototype.hasOwnProperty.call(generated, token)
        ? generated[token]!
        : null;
    out.set(token, own);
  }
  return out;
}

// ─── Picker support ────────────────────────────────────────────────

/** How a seed is drawn in the picker and on preset swatches. */
export function displayColor(color: AppThemeColor): string {
  return oklchToHex(depthOf(color), DISPLAY_CHROMA * clamp01(color.c), color.h);
}

/** The vividness (0–1) of a seed drawn at OKLCH chroma `chroma`. */
export function vividnessOf(chroma: number): number {
  return clamp01(chroma / DISPLAY_CHROMA);
}

/** The seed whose picker dot comes closest to an OKLCH color: its
 *  hue, the chroma as vividness, and the lightness as depth. The
 *  inverse of `displayColor`, within the range a seed can hold. */
export function seedFromOklch(l: number, c: number, h: number): AppThemeColor {
  return withDepth({ h: wrapHue(h), c: vividnessOf(c) }, l);
}

function wrapHue(h: number): number {
  return ((h % 360) + 360) % 360;
}

/** The color a "+" adds after `prev`: same vividness, one step round
 *  the hue wheel, so added colors always sit near the first. */
export function linkedColor(prev: AppThemeColor): AppThemeColor {
  return { ...prev, h: wrapHue(prev.h + APP_THEME_LINK_HUE_STEP) };
}

/** Move color `index` to `next`. Moving the first color carries the
 *  others with it, keeping their hue and vividness offsets; moving
 *  any other color moves only that one. */
export function moveColor(colors: readonly AppThemeColor[], index: number, next: AppThemeColor): AppThemeColor[] {
  const from = colors[index];
  if (!from) return colors.slice();
  const target = { ...from, h: wrapHue(next.h), c: clamp01(next.c) };
  if (index !== 0) return colors.map((color, i) => (i === index ? target : color));
  const dh = target.h - from.h;
  const dc = target.c - from.c;
  return colors.map((color, i) =>
    i === 0 ? target : { ...color, h: wrapHue(color.h + dh), c: clamp01(color.c + dc) },
  );
}

export interface AppThemePreset {
  label: string;
  colors: AppThemeColor[];
}
export interface AppThemePresetPage {
  label: string;
  presets: AppThemePreset[];
}

const HUES: readonly (readonly [label: string, hue: number])[] = [
  ['Red', 25],
  ['Orange', 55],
  ['Yellow', 100],
  // Dartmouth green's hue; the Depth slider takes it the rest of the way.
  ['Green', 157],
  ['Teal', 190],
  ['Blue', 255],
  ['Indigo', 280],
  ['Purple', 310],
  ['Pink', 350],
];

function singles(c: number): AppThemePreset[] {
  return HUES.map(([label, h]) => ({ label, colors: [{ h, c }] }));
}

/** One preset per hue: that hue and the `size - 1` after it round the
 *  list, all fully vivid. Neighbouring hues keep the fade smooth. */
function runs(size: number): AppThemePreset[] {
  return HUES.map((_, i) => {
    const run = Array.from({ length: size }, (_unused, k) => HUES[(i + k) % HUES.length]!);
    const names = run.map(([label]) => label);
    return {
      label: `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]!}`,
      colors: run.map(([, h]) => ({ h, c: 1 })),
    };
  });
}

/** Nine presets a page, as in the picker's swatch row. Presets set
 *  hue and vividness only; depth is the user's, on its slider. */
export const APP_THEME_PRESET_PAGES: readonly AppThemePresetPage[] = [
  { label: 'Vivid', presets: singles(1) },
  { label: 'Pairs', presets: runs(2) },
  { label: 'Trios', presets: runs(3) },
  { label: 'Soft', presets: singles(0.55) },
  {
    label: 'Muted',
    presets: [...singles(0.3).slice(0, 8), { label: 'Grey', colors: [{ h: 0, c: 0 }] }],
  },
];

// ─── Persistence ───────────────────────────────────────────────────

/** Scrub a stored theme: finite numbers in range, at most
 *  `APP_THEME_MAX_COLORS` colors. Anything else falls back to the
 *  default theme. */
export function sanitizeAppTheme(raw: unknown): AppTheme {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_APP_THEME, colors: [] };
  const r = raw as { colors?: unknown; intensity?: unknown; grain?: unknown };
  const colors: AppThemeColor[] = [];
  if (Array.isArray(r.colors)) {
    for (const entry of r.colors) {
      if (colors.length >= APP_THEME_MAX_COLORS) break;
      if (!entry || typeof entry !== 'object') continue;
      const { h, c, l } = entry as { h?: unknown; c?: unknown; l?: unknown };
      if (typeof h !== 'number' || typeof c !== 'number') continue;
      if (!Number.isFinite(h) || !Number.isFinite(c)) continue;
      const color: AppThemeColor = { h: wrapHue(h), c: clamp01(c) };
      colors.push(typeof l === 'number' && Number.isFinite(l) ? withDepth(color, l) : color);
    }
  }
  const intensity =
    typeof r.intensity === 'number' && Number.isFinite(r.intensity)
      ? clamp01(r.intensity)
      : DEFAULT_APP_THEME.intensity;
  const grain =
    typeof r.grain === 'number' && Number.isFinite(r.grain) ? clamp01(r.grain) : DEFAULT_APP_THEME.grain;
  return { colors, intensity, grain };
}
