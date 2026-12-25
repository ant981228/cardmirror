/**
 * The "Theme colors" control in Settings → Appearance: a hue ×
 * vividness field with one to three draggable colors, paged preset
 * swatches, a "From a photo" button that takes the colors from a
 * picture, and depth, intensity and grain sliders. Every change is
 * written to the `appTheme` setting at once, so the app itself is the
 * preview.
 *
 * Modeled on Arc's Space theme picker: few inputs, and added colors
 * start near the first so the result holds together.
 */

import {
  APP_THEME_DEPTH,
  APP_THEME_MAX_COLORS,
  APP_THEME_PRESET_PAGES,
  depthOf,
  displayColor,
  linkedColor,
  moveColor,
  withDepth,
  type AppTheme,
  type AppThemeColor,
} from './app-theme.js';
import { readPhotoPixels, themeColorsFromPixels } from './app-theme-photo.js';

export interface AppThemePickerDeps {
  get(): AppTheme;
  set(theme: AppTheme): void;
  /** Called when the setting changes from anywhere; returns an
   *  unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** Reads a picture file's pixels as RGBA bytes; rejects when the
   *  file cannot be decoded. Defaults to decoding on a canvas. */
  readPhotoPixels?(file: Blob): Promise<ArrayLike<number>>;
  /** Shows a short message when a picture cannot be used. */
  notify?(message: string): void;
}

/** The color a first "+" starts from when the theme has none. */
const FIRST_COLOR: AppThemeColor = { h: 255, c: 0.8 };

/** Largest hue the field's right edge maps to: 360 would wrap to 0
 *  and throw the handle to the left edge. */
const MAX_HUE = 359.9;

function sameColors(a: readonly AppThemeColor[], b: readonly AppThemeColor[]): boolean {
  return (
    a.length === b.length &&
    a.every((color, i) => color.h === b[i]!.h && color.c === b[i]!.c && color.l === b[i]!.l)
  );
}

function swatchBackground(colors: readonly AppThemeColor[]): string {
  const stops = colors.map(displayColor);
  return stops.length === 1 ? stops[0]! : `linear-gradient(135deg, ${stops.join(', ')})`;
}

/** Build the picker. `destroy` drops the settings subscription. */
export function buildAppThemePicker(deps: AppThemePickerDeps): { el: HTMLElement; destroy: () => void } {
  const el = document.createElement('div');
  el.className = 'pmd-app-theme';

  // ── Field ────────────────────────────────────────────────────────
  const field = document.createElement('div');
  field.className = 'pmd-app-theme-field';
  const dots = document.createElement('div');
  dots.className = 'pmd-app-theme-dots';
  const hueStops: string[] = [];
  for (let h = 0; h <= 360; h += 20) hueStops.push(displayColor({ h: Math.min(h, MAX_HUE), c: 1 }));
  const grey = displayColor({ h: 0, c: 0 });
  // Vividness falls off down the field: the grey layer fades in over
  // the hue strip.
  dots.style.backgroundImage =
    `linear-gradient(to bottom, transparent, ${grey}), ` +
    `linear-gradient(to right, ${hueStops.join(', ')})`;
  field.appendChild(dots);
  // Handles are placed as a share of this layer, which covers exactly
  // the dotted area; the frame around it keeps an edge handle inside.
  const plane = document.createElement('div');
  plane.className = 'pmd-app-theme-plane';
  field.appendChild(plane);
  el.appendChild(field);
  // Under the field, never over it: text on the dots is unreadable.
  const hint = document.createElement('div');
  hint.className = 'pmd-app-theme-hint';
  hint.textContent = 'Click the field or pick a preset to choose a color.';
  el.appendChild(hint);
  const handles: HTMLButtonElement[] = [];

  // ── Count row ────────────────────────────────────────────────────
  const countRow = document.createElement('div');
  countRow.className = 'pmd-app-theme-row';
  const minus = document.createElement('button');
  minus.type = 'button';
  minus.className = 'pmd-app-theme-step';
  minus.textContent = '−';
  minus.title = 'Remove a color';
  minus.setAttribute('aria-label', 'Remove a color');
  const plus = document.createElement('button');
  plus.type = 'button';
  plus.className = 'pmd-app-theme-step';
  plus.textContent = '+';
  plus.title = 'Add a color';
  plus.setAttribute('aria-label', 'Add a color');
  const count = document.createElement('span');
  count.className = 'pmd-app-theme-count';
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'pmd-app-theme-reset';
  reset.textContent = 'Default colors';
  reset.title = 'Remove the theme colors and go back to the built-in look';
  const photo = document.createElement('button');
  photo.type = 'button';
  photo.className = 'pmd-app-theme-photo';
  photo.textContent = 'Photo\u2026';
  photo.title =
    'Take the colors from a photo. You can also drop a picture on the field. The picture stays on this device.';
  photo.setAttribute('aria-label', 'Take the colors from a photo');
  const photoInput = document.createElement('input');
  photoInput.type = 'file';
  photoInput.accept = 'image/*';
  photoInput.hidden = true;
  photoInput.tabIndex = -1;
  photoInput.setAttribute('aria-hidden', 'true');
  countRow.append(minus, plus, count, photo, reset, photoInput);
  el.appendChild(countRow);

  // ── Presets ──────────────────────────────────────────────────────
  const presetRow = document.createElement('div');
  presetRow.className = 'pmd-app-theme-presets';
  const prev = document.createElement('button');
  prev.type = 'button';
  prev.className = 'pmd-app-theme-page';
  prev.textContent = '‹';
  prev.setAttribute('aria-label', 'Previous presets');
  const next = document.createElement('button');
  next.type = 'button';
  next.className = 'pmd-app-theme-page';
  next.textContent = '›';
  next.setAttribute('aria-label', 'Next presets');
  const swatches = document.createElement('div');
  swatches.className = 'pmd-app-theme-swatches';
  const pageLabel = document.createElement('span');
  pageLabel.className = 'pmd-app-theme-page-label';
  presetRow.append(prev, swatches, next, pageLabel);
  el.appendChild(presetRow);

  // ── Depth ────────────────────────────────────────────────────────
  // Depth belongs to one color: the selected one (see `selected`).
  const depthLabel = document.createElement('label');
  depthLabel.className = 'pmd-app-theme-slider pmd-app-theme-depth';
  const depthText = document.createElement('span');
  const depth = document.createElement('input');
  depth.type = 'range';
  depth.min = '0';
  depth.max = '100';
  depth.step = '1';
  depthLabel.append(depthText, depth);
  el.appendChild(depthLabel);

  // ── Intensity ────────────────────────────────────────────────────
  const intensityLabel = document.createElement('label');
  intensityLabel.className = 'pmd-app-theme-slider pmd-app-theme-intensity';
  const intensityText = document.createElement('span');
  intensityText.textContent = 'Intensity';
  const intensity = document.createElement('input');
  intensity.type = 'range';
  intensity.min = '0';
  intensity.max = '100';
  intensity.step = '1';
  intensityLabel.append(intensityText, intensity);
  el.appendChild(intensityLabel);

  // ── Grain ────────────────────────────────────────────────────────
  const grainLabel = document.createElement('label');
  grainLabel.className = 'pmd-app-theme-slider pmd-app-theme-grain';
  const grainText = document.createElement('span');
  grainText.textContent = 'Grain';
  const grain = document.createElement('input');
  grain.type = 'range';
  grain.min = '0';
  grain.max = '100';
  grain.step = '1';
  grainLabel.append(grainText, grain);
  el.appendChild(grainLabel);

  // ── State ────────────────────────────────────────────────────────
  const pageOf = (colors: readonly AppThemeColor[]): number =>
    APP_THEME_PRESET_PAGES.findIndex((p) => p.presets.some((preset) => sameColors(preset.colors, colors)));
  let page = Math.max(0, pageOf(deps.get().colors));
  /** The color the Depth slider works on: the one last pressed,
   *  focused or added. */
  let selected = 0;
  const DEPTH_SPAN = APP_THEME_DEPTH.pale - APP_THEME_DEPTH.deep;

  function write(colors: AppThemeColor[]): void {
    deps.set({ ...deps.get(), colors });
  }

  function colorAt(clientX: number, clientY: number): AppThemeColor {
    const rect = plane.getBoundingClientRect();
    const x = rect.width > 0 ? Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) : 0;
    const y = rect.height > 0 ? Math.min(1, Math.max(0, (clientY - rect.top) / rect.height)) : 0;
    return { h: Math.min(MAX_HUE, x * 360), c: 1 - y };
  }

  // A drag writes at most once a frame: each write re-colors the app.
  let pending: { index: number; color: AppThemeColor } | null = null;
  let frame = 0;
  function flush(): void {
    frame = 0;
    if (!pending) return;
    const { index, color } = pending;
    pending = null;
    const colors = deps.get().colors;
    write(colors.length === 0 ? [color] : moveColor(colors, index, color));
  }
  function queue(index: number, color: AppThemeColor): void {
    pending = { index, color };
    if (!frame) frame = requestAnimationFrame(flush);
  }

  function beginDrag(index: number, ev: PointerEvent): void {
    ev.preventDefault();
    field.setPointerCapture?.(ev.pointerId);
    const move = (e: PointerEvent): void => queue(index, colorAt(e.clientX, e.clientY));
    const end = (): void => {
      field.removeEventListener('pointermove', move);
      field.removeEventListener('pointerup', end);
      field.removeEventListener('pointercancel', end);
      if (frame) {
        cancelAnimationFrame(frame);
        flush();
      }
    };
    field.addEventListener('pointermove', move);
    field.addEventListener('pointerup', end);
    field.addEventListener('pointercancel', end);
    queue(index, colorAt(ev.clientX, ev.clientY));
  }

  field.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    const target = ev.target as Element | null;
    const handle = target?.closest<HTMLButtonElement>('.pmd-app-theme-handle');
    const index = Math.max(0, handle ? handles.indexOf(handle) : 0);
    handle?.focus();
    selected = index;
    beginDrag(index, ev);
  });

  function onHandleKey(index: number, ev: KeyboardEvent): void {
    const color = deps.get().colors[index];
    if (!color) return;
    const fine = ev.shiftKey;
    let { h, c } = color;
    if (ev.key === 'ArrowLeft') h = Math.max(0, h - (fine ? 1 : 5));
    else if (ev.key === 'ArrowRight') h = Math.min(MAX_HUE, h + (fine ? 1 : 5));
    else if (ev.key === 'ArrowUp') c = Math.min(1, c + (fine ? 0.01 : 0.05));
    else if (ev.key === 'ArrowDown') c = Math.max(0, c - (fine ? 0.01 : 0.05));
    else return;
    ev.preventDefault();
    write(moveColor(deps.get().colors, index, { h, c }));
  }

  minus.addEventListener('click', () => write(deps.get().colors.slice(0, -1)));
  plus.addEventListener('click', () => {
    const colors = deps.get().colors;
    if (colors.length >= APP_THEME_MAX_COLORS) return;
    selected = colors.length;
    write(colors.length === 0 ? [FIRST_COLOR] : [...colors, linkedColor(colors[colors.length - 1]!)]);
  });
  reset.addEventListener('click', () => write([]));

  // ── Photo ────────────────────────────────────────────────────────
  // Only the newest picture counts: an earlier one still decoding
  // must not land its colors after it.
  let photoRun = 0;
  let destroyed = false;
  async function usePhoto(file: Blob): Promise<void> {
    const run = ++photoRun;
    photo.disabled = true;
    let colors: AppThemeColor[] = [];
    try {
      colors = themeColorsFromPixels(await (deps.readPhotoPixels ?? readPhotoPixels)(file));
    } catch {
      colors = [];
    }
    if (destroyed || run !== photoRun) return;
    photo.disabled = false;
    if (colors.length === 0) {
      deps.notify?.("Couldn't read that picture. Try a JPEG or PNG.");
      return;
    }
    selected = 0;
    write(colors);
  }
  photo.addEventListener('click', () => photoInput.click());
  photoInput.addEventListener('change', () => {
    const file = photoInput.files?.[0];
    // Cleared so picking the same file again still fires `change`.
    photoInput.value = '';
    if (file) void usePhoto(file);
  });
  const draggedPicture = (ev: DragEvent): boolean => !!ev.dataTransfer?.types?.includes('Files');
  field.addEventListener('dragover', (ev) => {
    if (!draggedPicture(ev)) return;
    ev.preventDefault();
    field.dataset['drop'] = 'true';
  });
  field.addEventListener('dragleave', () => {
    delete field.dataset['drop'];
  });
  field.addEventListener('drop', (ev) => {
    delete field.dataset['drop'];
    if (!draggedPicture(ev)) return;
    // Taken here even when it is not a picture, so the browser does
    // not open the file in place of the app.
    ev.preventDefault();
    ev.stopPropagation();
    const files = Array.from(ev.dataTransfer?.files ?? []);
    const file = files.find((f) => f.type.startsWith('image/'));
    if (file) void usePhoto(file);
    else deps.notify?.('Drop a picture file to take its colors.');
  });
  depth.addEventListener('input', () => {
    const l = APP_THEME_DEPTH.pale - (Number(depth.value) / 100) * DEPTH_SPAN;
    write(deps.get().colors.map((color, i) => (i === selected ? withDepth(color, l) : color)));
  });
  prev.addEventListener('click', () => {
    page = (page + APP_THEME_PRESET_PAGES.length - 1) % APP_THEME_PRESET_PAGES.length;
    renderPresets();
  });
  next.addEventListener('click', () => {
    page = (page + 1) % APP_THEME_PRESET_PAGES.length;
    renderPresets();
  });
  intensity.addEventListener('input', () => {
    deps.set({ ...deps.get(), intensity: Number(intensity.value) / 100 });
  });
  grain.addEventListener('input', () => {
    deps.set({ ...deps.get(), grain: Number(grain.value) / 100 });
  });

  function renderPresets(): void {
    const current = deps.get().colors;
    const p = APP_THEME_PRESET_PAGES[page]!;
    pageLabel.textContent = p.label;
    swatches.replaceChildren(
      ...p.presets.map((preset) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'pmd-app-theme-swatch';
        b.style.background = swatchBackground(preset.colors);
        b.title = preset.label;
        b.setAttribute('aria-label', preset.label);
        b.setAttribute('aria-pressed', sameColors(preset.colors, current) ? 'true' : 'false');
        b.addEventListener('click', () => {
          selected = 0;
          write(preset.colors.map((color) => ({ ...color })));
        });
        return b;
      }),
    );
  }

  function render(): void {
    const theme = deps.get();
    const n = theme.colors.length;
    while (handles.length > n) handles.pop()!.remove();
    while (handles.length < n) {
      const index = handles.length;
      const h = document.createElement('button');
      h.type = 'button';
      h.className = 'pmd-app-theme-handle';
      h.addEventListener('keydown', (ev) => onHandleKey(index, ev));
      h.addEventListener('focus', () => {
        if (selected === index) return;
        selected = index;
        render();
      });
      plane.appendChild(h);
      handles.push(h);
    }
    selected = Math.min(selected, Math.max(0, n - 1));
    theme.colors.forEach((color, i) => {
      const h = handles[i]!;
      h.style.left = `${(color.h / 360) * 100}%`;
      h.style.top = `${(1 - color.c) * 100}%`;
      h.style.background = displayColor(color);
      h.dataset['primary'] = i === 0 ? 'true' : 'false';
      // With one color there is nothing to tell apart.
      h.dataset['selected'] = n > 1 && i === selected ? 'true' : 'false';
      h.setAttribute(
        'aria-label',
        `Color ${i + 1}: hue ${Math.round(color.h)}°, vividness ${Math.round(color.c * 100)}%. Arrow keys adjust.`,
      );
    });
    hint.hidden = n > 0;
    minus.disabled = n === 0;
    plus.disabled = n >= APP_THEME_MAX_COLORS;
    reset.disabled = n === 0;
    count.textContent = n === 0 ? 'Built-in colors' : n === 1 ? '1 color' : `${n} colors`;
    const current = theme.colors[selected];
    depthText.textContent = n > 1 ? `Depth (color ${selected + 1})` : 'Depth';
    depth.disabled = n === 0;
    depth.value = String(
      Math.round(((APP_THEME_DEPTH.pale - (current ? depthOf(current) : APP_THEME_DEPTH.standard)) / DEPTH_SPAN) * 100),
    );
    intensity.disabled = n === 0;
    intensity.value = String(Math.round(theme.intensity * 100));
    grain.disabled = n === 0;
    grain.value = String(Math.round(theme.grain * 100));
    renderPresets();
  }

  render();
  const unsubscribe = deps.subscribe(render);
  return {
    el,
    destroy: () => {
      destroyed = true;
      unsubscribe();
      if (frame) cancelAnimationFrame(frame);
    },
  };
}
