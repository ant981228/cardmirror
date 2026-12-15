import { describe, expect, it } from 'vitest';
import {
  APP_THEME_DEPTH,
  APP_THEME_DOC_TOKEN_NAMES,
  APP_THEME_PRESET_PAGES,
  APP_THEME_TOKEN_NAMES,
  DEFAULT_APP_THEME,
  contrastRatio,
  depthOf,
  displayColor,
  generateAppTheme,
  grainImage,
  linkedColor,
  moveColor,
  resolveColorTokens,
  sanitizeAppTheme,
  userMirrorVar,
  withDepth,
  type AppTheme,
  type AppThemeMode,
} from '../../src/editor/app-theme.js';
import { CUSTOM_OVERRIDE_TOKEN_NAMES } from '../../src/editor/settings.js';

const HEX = /^#[0-9a-f]{6}$/;
const MODES: AppThemeMode[] = ['light', 'dark'];

function themes(): AppTheme[] {
  const out: AppTheme[] = [];
  for (let h = 0; h < 360; h += 20) {
    for (const c of [0.2, 0.6, 1]) {
      for (const intensity of [0, 0.5, 1]) {
        out.push({ colors: [{ h, c }], intensity, grain: 0 });
        // Both ends of the depth range.
        out.push({ colors: [{ h, c, l: 0.3 }], intensity, grain: 0 });
        out.push({ colors: [{ h, c, l: 0.85 }], intensity, grain: 0 });
      }
    }
  }
  return out;
}

describe('generateAppTheme', () => {
  it('generates nothing for the default theme', () => {
    expect(generateAppTheme(DEFAULT_APP_THEME, 'light')).toBeNull();
    expect(generateAppTheme({ colors: [], intensity: 1, grain: 0 }, 'dark')).toBeNull();
  });

  it('only sets tokens the accessibility panel can override', () => {
    const known = new Set(CUSTOM_OVERRIDE_TOKEN_NAMES);
    for (const name of APP_THEME_TOKEN_NAMES) expect(known.has(name), name).toBe(true);
    for (const name of APP_THEME_DOC_TOKEN_NAMES) expect(APP_THEME_TOKEN_NAMES).toContain(name);
    for (const mode of MODES) {
      const gen = generateAppTheme({ colors: [{ h: 150, c: 1 }], intensity: 1, grain: 0 }, mode)!;
      for (const name of Object.keys(gen.tokens)) expect(APP_THEME_TOKEN_NAMES).toContain(name);
    }
  });

  it('keeps text readable on its surface for every hue, vividness and intensity', () => {
    const floors: [text: string, surface: string, min: number][] = [
      ['pmd-c-text', 'pmd-c-hover-strong', 8],
      ['pmd-c-text', 'pmd-c-surface', 8],
      ['pmd-c-text', 'pmd-c-bg', 8],
      ['pmd-c-text-secondary', 'pmd-c-surface-alt', 5.5],
      ['pmd-c-text-muted', 'pmd-c-surface', 4.6],
      ['pmd-c-text-faint', 'pmd-c-surface', 3.1],
      ['pmd-c-text-on-accent', 'pmd-c-accent', 4.5],
      ['pmd-c-focus', 'pmd-c-bg', 3],
    ];
    for (const mode of MODES) {
      for (const theme of themes()) {
        const { tokens } = generateAppTheme(theme, mode)!;
        for (const [text, surface, min] of floors) {
          const ratio = contrastRatio(tokens[text]!, tokens[surface]!);
          expect(ratio, `${mode} ${JSON.stringify(theme)} ${text} on ${surface}`).toBeGreaterThanOrEqual(min);
        }
      }
    }
  });

  it('keeps light mode light and dark mode dark', () => {
    for (const theme of themes()) {
      const light = generateAppTheme(theme, 'light')!.tokens;
      const dark = generateAppTheme(theme, 'dark')!.tokens;
      expect(contrastRatio(light['pmd-c-surface']!, '#000000')).toBeGreaterThan(10);
      expect(contrastRatio(dark['pmd-c-surface']!, '#ffffff')).toBeGreaterThan(10);
    }
  });

  it('writes opaque hex for every token except the accent tint', () => {
    for (const mode of MODES) {
      const { tokens } = generateAppTheme({ colors: [{ h: 255, c: 1 }], intensity: 1, grain: 0 }, mode)!;
      for (const [name, value] of Object.entries(tokens)) {
        if (name === 'pmd-c-accent-soft') expect(value).toMatch(/^rgba\(\d+, \d+, \d+, 0\.1[28]\)$/);
        else expect(value, name).toMatch(HEX);
      }
    }
  });

  it('at zero intensity leaves surfaces neutral but still colors the accent', () => {
    const { tokens } = generateAppTheme({ colors: [{ h: 25, c: 1 }], intensity: 0, grain: 0 }, 'light')!;
    expect(tokens['pmd-c-bg']).toBe('#ffffff');
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(tokens['pmd-c-surface']!.slice(i, i + 2), 16));
    expect(Math.max(r!, g!, b!) - Math.min(r!, g!, b!)).toBeLessThanOrEqual(1);
    expect(tokens['pmd-c-accent']).toMatch(HEX);
  });

  it('a grey seed tints nothing and leaves the accent on its default', () => {
    const { tokens, wash } = generateAppTheme({ colors: [{ h: 0, c: 0 }], intensity: 1, grain: 0 }, 'light')!;
    expect(tokens['pmd-c-bg']).toBe('#ffffff');
    expect(tokens['pmd-c-accent']).toBeUndefined();
    expect(tokens['pmd-c-drop']).toBeUndefined();
    expect(wash).toBeNull();
  });

  it('takes the accent from the second color and fades the toolbars across all of them', () => {
    const one = generateAppTheme({ colors: [{ h: 150, c: 1 }], intensity: 0.7, grain: 0 }, 'light')!;
    const two = generateAppTheme({ colors: [{ h: 150, c: 1 }, { h: 300, c: 1 }], intensity: 0.7, grain: 0 }, 'light')!;
    const three = generateAppTheme(
      { colors: [{ h: 150, c: 1 }, { h: 300, c: 1 }, { h: 40, c: 1 }], intensity: 0.7, grain: 0 },
      'light',
    )!;
    expect(one.wash).toBeNull();
    expect(two.tokens['pmd-c-surface']).toBe(one.tokens['pmd-c-surface']);
    expect(two.tokens['pmd-c-accent']).not.toBe(one.tokens['pmd-c-accent']);
    expect(three.tokens['pmd-c-accent']).toBe(two.tokens['pmd-c-accent']);
    expect(two.wash).toMatch(/^linear-gradient\(90deg, #[0-9a-f]{6}, #[0-9a-f]{6}\)$/);
    expect(three.wash).toMatch(/^linear-gradient\(90deg, #[0-9a-f]{6}, #[0-9a-f]{6}, #[0-9a-f]{6}\)$/);
    expect(two.wash).toContain(one.tokens['pmd-c-surface']!);
  });
});

describe('grain', () => {
  it('is off at zero and for the default theme', () => {
    expect(grainImage(0)).toBeNull();
    expect(grainImage(-1)).toBeNull();
    expect(generateAppTheme({ colors: [{ h: 150, c: 1 }], intensity: 0.5, grain: 0 }, 'light')!.grain).toBeNull();
    expect(generateAppTheme({ colors: [], intensity: 0.5, grain: 1 }, 'light')).toBeNull();
  });
  it('is a tiling SVG noise image whose opacity follows the amount', () => {
    const alphaOf = (css: string) => Number(/0 0 0 0 ([\d.]+)'/.exec(decodeURIComponent(css))![1]);
    const half = grainImage(0.5)!;
    const full = grainImage(1)!;
    expect(half).toMatch(/^url\("data:image\/svg\+xml,/);
    expect(decodeURIComponent(half)).toContain("stitchTiles='stitch'");
    expect(alphaOf(full)).toBeCloseTo(2 * alphaOf(half));
    expect(alphaOf(grainImage(9)!)).toBe(alphaOf(full));
    expect(alphaOf(full)).toBeLessThanOrEqual(1);
  });
  it('does not change any generated color', () => {
    const plain = generateAppTheme({ colors: [{ h: 150, c: 1 }], intensity: 0.5, grain: 0 }, 'dark')!;
    const grainy = generateAppTheme({ colors: [{ h: 150, c: 1 }], intensity: 0.5, grain: 1 }, 'dark')!;
    expect(grainy.tokens).toEqual(plain.tokens);
    expect(grainy.grain).toBe(grainImage(1));
  });
});

describe('resolveColorTokens', () => {
  const known = ['pmd-c-bg', 'pmd-c-accent', 'pmd-c-link'];
  it('prefers an override, then the generated value, then nothing', () => {
    const out = resolveColorTokens({ 'pmd-c-bg': '#111111' }, { 'pmd-c-bg': '#eeeeee', 'pmd-c-accent': '#00aa00' }, known);
    expect(out.get('pmd-c-bg')).toBe('#111111');
    expect(out.get('pmd-c-accent')).toBe('#00aa00');
    expect(out.get('pmd-c-link')).toBeNull();
  });
  it('clearing an override falls back to what the theme generated', () => {
    const generated = { 'pmd-c-bg': '#eeeeee' };
    expect(resolveColorTokens({}, generated, known).get('pmd-c-bg')).toBe('#eeeeee');
    expect(resolveColorTokens({}, {}, known).get('pmd-c-bg')).toBeNull();
  });
});

describe('picker support', () => {
  it('draws seeds as in-gamut hex', () => {
    for (let h = 0; h < 360; h += 15) expect(displayColor({ h, c: 1 })).toMatch(HEX);
    expect(displayColor({ h: 200, c: 0 })).toMatch(/^#([0-9a-f]{2})\1\1$/);
  });
  it('adds a linked color one hue step on, wrapping at 360', () => {
    expect(linkedColor({ h: 100, c: 0.8 })).toEqual({ h: 135, c: 0.8 });
    expect(linkedColor({ h: 350, c: 1 })).toEqual({ h: 25, c: 1 });
  });
  it('moving the first color carries the others; moving another moves only it', () => {
    const colors = [{ h: 100, c: 0.8 }, { h: 135, c: 0.8 }, { h: 170, c: 0.5 }];
    expect(moveColor(colors, 0, { h: 340, c: 1 })).toEqual([
      { h: 340, c: 1 },
      { h: 15, c: 1 },
      { h: 50, c: 0.7 },
    ]);
    expect(moveColor(colors, 1, { h: 200, c: 0.2 })).toEqual([colors[0], { h: 200, c: 0.2 }, colors[2]]);
    expect(moveColor(colors, 5, { h: 0, c: 0 })).toEqual(colors);
  });
  it('a deep seed is drawn deep, keeps its depth when moved or linked, and deepens tint and accent', () => {
    const deep = { h: 157, c: 1, l: 0.46 };
    const standard = { h: 157, c: 1 };
    // Drawn close to Dartmouth green (#00693E), not the standard bright green.
    expect(contrastRatio(displayColor(deep), '#00693e')).toBeLessThan(1.08);
    expect(contrastRatio(displayColor(standard), '#00693e')).toBeGreaterThan(2);
    expect(moveColor([deep], 0, { h: 200, c: 0.5 })).toEqual([{ h: 200, c: 0.5, l: 0.46 }]);
    expect(moveColor([standard, deep], 0, { h: 167, c: 1 })[1]).toEqual({ h: 167, c: 1, l: 0.46 });
    expect(linkedColor(deep)).toEqual({ h: 192, c: 1, l: 0.46 });
    const light = (color: { h: number; c: number; l?: number }) =>
      generateAppTheme({ colors: [color], intensity: 0.5, grain: 0 }, 'light')!.tokens;
    const dark = (color: { h: number; c: number; l?: number }) =>
      generateAppTheme({ colors: [color], intensity: 0.5, grain: 0 }, 'dark')!.tokens;
    expect(contrastRatio(light(deep)['pmd-c-accent']!, '#00693e')).toBeLessThan(1.08);
    expect(contrastRatio('#ffffff', light(deep)['pmd-c-accent']!)).toBeGreaterThan(
      contrastRatio('#ffffff', light(standard)['pmd-c-accent']!),
    );
    // The tint gets deeper in both modes: darker on light, darker still on dark.
    const pale = { h: 157, c: 1, l: 0.85 };
    for (const tokens of [light, dark]) {
      const lum = (color: { h: number; c: number; l?: number }) =>
        contrastRatio(tokens(color)['pmd-c-surface']!, '#000000');
      expect(lum(deep)).toBeLessThan(lum(standard));
      expect(lum(pale)).toBeGreaterThan(lum(standard));
    }
    // In dark mode the accent stays light enough to read, and still follows depth.
    expect(contrastRatio(dark(deep)['pmd-c-accent']!, dark(deep)['pmd-c-bg']!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(dark(deep)['pmd-c-accent']!, '#000000')).toBeLessThan(
      contrastRatio(dark(pale)['pmd-c-accent']!, '#000000'),
    );
    // A pale seed cannot lighten the light-mode accent past what white text needs.
    expect(contrastRatio('#ffffff', light(pale)['pmd-c-accent']!)).toBeGreaterThanOrEqual(4.5);
    // At zero intensity depth leaves the surfaces neutral.
    const flat = (color: { h: number; c: number; l?: number }) =>
      generateAppTheme({ colors: [color], intensity: 0, grain: 0 }, 'light')!.tokens['pmd-c-surface'];
    expect(flat(deep)).toBe(flat(standard));
  });
  it('depth is clamped to its range, and the standard depth is stored as none', () => {
    expect(withDepth({ h: 1, c: 1 }, 0.1)).toEqual({ h: 1, c: 1, l: APP_THEME_DEPTH.deep });
    expect(withDepth({ h: 1, c: 1 }, 2)).toEqual({ h: 1, c: 1, l: APP_THEME_DEPTH.pale });
    expect(withDepth({ h: 1, c: 1, l: 0.4 }, APP_THEME_DEPTH.standard)).toEqual({ h: 1, c: 1 });
    expect(depthOf({ h: 1, c: 1 })).toBe(APP_THEME_DEPTH.standard);
    expect(depthOf({ h: 1, c: 1, l: 0.4 })).toBe(0.4);
  });
  it('no preset fixes a depth, and the green preset reaches Dartmouth green on the slider', () => {
    for (const page of APP_THEME_PRESET_PAGES) {
      for (const preset of page.presets) {
        for (const color of preset.colors) expect(color.l).toBeUndefined();
      }
    }
    const green = APP_THEME_PRESET_PAGES[0]!.presets.find((p) => p.label === 'Green')!.colors[0]!;
    expect(green).toEqual({ h: 157, c: 1 });
    expect(contrastRatio(displayColor(withDepth(green, 0.46)), '#00693e')).toBeLessThan(1.08);
  });
  it('has pages of singles, pairs and trios, named by their hues', () => {
    expect(APP_THEME_PRESET_PAGES.map((p) => p.label)).toEqual(['Vivid', 'Pairs', 'Trios', 'Soft', 'Muted']);
    const [, pairs, trios] = APP_THEME_PRESET_PAGES;
    expect(pairs!.presets.every((p) => p.colors.length === 2)).toBe(true);
    expect(trios!.presets.every((p) => p.colors.length === 3)).toBe(true);
    expect(pairs!.presets[0]).toEqual({ label: 'Red and Orange', colors: [{ h: 25, c: 1 }, { h: 55, c: 1 }] });
    expect(trios!.presets[0]).toEqual({
      label: 'Red, Orange and Yellow',
      colors: [{ h: 25, c: 1 }, { h: 55, c: 1 }, { h: 100, c: 1 }],
    });
    // The last ones wrap round to the start of the hue list.
    expect(trios!.presets[8]!.label).toBe('Pink, Red and Orange');
    // A trio fades the toolbars across all three and takes its accent from the second.
    const gen = generateAppTheme({ colors: trios!.presets[3]!.colors, intensity: 0.7, grain: 0 }, 'light')!;
    expect(gen.wash!.match(/#[0-9a-f]{6}/g)).toHaveLength(3);
  });
  it('offers nine presets a page, each within the color limit', () => {
    for (const page of APP_THEME_PRESET_PAGES) {
      expect(page.presets).toHaveLength(9);
      for (const preset of page.presets) {
        expect(preset.colors.length).toBeGreaterThanOrEqual(1);
        expect(preset.colors.length).toBeLessThanOrEqual(3);
        expect(sanitizeAppTheme({ colors: preset.colors, intensity: 0.5, grain: 0 }).colors).toEqual(preset.colors);
      }
    }
  });
  it('names the override mirror variable', () => {
    expect(userMirrorVar('pmd-c-bg')).toBe('--pmd-user-c-bg');
  });
});

describe('sanitizeAppTheme', () => {
  it('falls back to the default theme for junk', () => {
    for (const junk of [null, undefined, 'x', 3, [], { colors: 'red' }]) {
      expect(sanitizeAppTheme(junk)).toEqual(DEFAULT_APP_THEME);
    }
  });
  it('clamps, wraps and caps', () => {
    const out = sanitizeAppTheme({
      colors: [{ h: 400, c: 2 }, { h: -10, c: -1 }, { h: NaN, c: 1 }, 'x', { h: 10, c: 0.5 }, { h: 20, c: 0.5 }],
      intensity: 7,
    });
    expect(out).toEqual({ colors: [{ h: 40, c: 1 }, { h: 350, c: 0 }, { h: 10, c: 0.5 }], intensity: 1, grain: 0 });
    expect(sanitizeAppTheme({ colors: [], intensity: 'x' }).intensity).toBe(DEFAULT_APP_THEME.intensity);
  });
  it('keeps an optional depth in range and drops a bad one', () => {
    const out = sanitizeAppTheme({
      colors: [{ h: 1, c: 1, l: 0.46 }, { h: 2, c: 1, l: 5 }, { h: 3, c: 1, l: 'x' }],
      intensity: 0.5,
      grain: 3,
    });
    expect(out.colors).toEqual([{ h: 1, c: 1, l: 0.46 }, { h: 2, c: 1, l: 0.85 }, { h: 3, c: 1 }]);
    expect(out.grain).toBe(1);
    expect(sanitizeAppTheme({ colors: [], intensity: 0.5, grain: 'x' }).grain).toBe(0);
  });
  it('never hands back the shared default colors array', () => {
    expect(sanitizeAppTheme(null).colors).not.toBe(DEFAULT_APP_THEME.colors);
  });
});
