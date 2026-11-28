/**
 * "Other font..." support for the settings font pickers: a free-text
 * family name field with installed-font suggestions where available.
 *
 * The suggestions are our own list, not a native `<datalist>`: the
 * native popup cannot be scrolled or styled in Electron (it drew in a
 * system font unrelated to the UI) and re-filtered several hundred
 * `<option>`s on every keystroke, which made typing lag. This one sits
 * in the row beneath the field, scrolls, and uses the UI font. Every
 * match is listed — a few hundred plain text rows cost nothing to
 * build, so there is no "keep typing" cutoff.
 */
import { settings } from './settings.js';
import { isFontAvailable } from './font-detect.js';

/** Sentinel `<option>` value for "Other font..." in the font pickers. */
export const OTHER_FONT_VALUE = '__pmd_other_font__';

export function buildOtherFontOption(): HTMLOptionElement {
  const opt = document.createElement('option');
  opt.value = OTHER_FONT_VALUE;
  opt.textContent = 'Other font...';
  return opt;
}

/** Installed family names via the Local Font Access API (Chromium and
 *  Electron only). Resolves to [] where unsupported or denied. The
 *  enumeration itself takes a moment on a machine with many fonts, so
 *  it runs once and is shared by both pickers. */
let localFontsPromise: Promise<string[]> | null = null;
function loadLocalFontFamilies(): Promise<string[]> {
  const query = (window as unknown as {
    queryLocalFonts?: () => Promise<Array<{ family: string }>>;
  }).queryLocalFonts;
  if (!query) return Promise.resolve([]);
  localFontsPromise ??= query()
    .then((fonts) => [...new Set(fonts.map((f) => f.family))].sort((a, b) => a.localeCompare(b)))
    .catch(() => {
      localFontsPromise = null; // denied or no user activation: retry next time
      return [];
    });
  return localFontsPromise;
}

/** Test seam: forget the cached enumeration. */
export function resetLocalFontCacheForTests(): void {
  localFontsPromise = null;
}

/** Families matching what has been typed: names that START with it
 *  first, then names that merely contain it, each group alphabetical
 *  (the input order). An empty query matches everything. */
export function matchFontFamilies(families: readonly string[], typed: string): string[] {
  const q = typed.trim().toLowerCase();
  if (!q) return [...families];
  const starts: string[] = [];
  const contains: string[] = [];
  for (const family of families) {
    const at = family.toLowerCase().indexOf(q);
    if (at === 0) starts.push(family);
    else if (at > 0) contains.push(family);
  }
  return [...starts, ...contains];
}

/** Wires the select's change handler and adds a free-text font name
 *  field shown when "Other font..." is picked. The field suggests
 *  installed fonts where the browser can list them, and accepts any
 *  name, as Word does. */
export interface CustomFontInput {
  /** True while the picker should sit on "Other font...": the user
   *  chose it, or the saved font is not one the list offers. Read by
   *  the picker's `populate` when it rebuilds its options. */
  otherActive(): boolean;
  /** Bring the text box in line with the select after `populate`:
   *  shown and holding the saved font when the select is on "Other
   *  font...", hidden otherwise. */
  sync(): void;
  /** Whether select + text box already reflect the saved font, so the
   *  picker need not be rebuilt on an unrelated settings change. */
  inSync(): boolean;
}

export function attachCustomFontInput(
  wrap: HTMLElement,
  select: HTMLSelectElement,
  key: 'bodyFont' | 'uiFont',
): CustomFontInput {
  const listId = `pmd-font-suggest-${key}`;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'pmd-body-font-select';
  input.placeholder = 'Font name';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('aria-label', 'Font name');
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', listId);
  input.setAttribute('aria-expanded', 'false');

  // The field and its clear (×) button, shown and hidden as one unit.
  const box = document.createElement('span');
  box.className = 'pmd-font-name-box';
  box.hidden = true;
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'pmd-font-name-clear';
  clear.textContent = '×';
  clear.title = 'Clear';
  clear.setAttribute('aria-label', 'Clear font name');
  clear.hidden = true;
  box.append(input, clear);

  const list = document.createElement('div');
  list.id = listId;
  list.className = 'pmd-font-suggest';
  list.setAttribute('role', 'listbox');
  list.hidden = true;

  const note = document.createElement('span');
  note.className = 'pmd-settings-row-desc';
  note.setAttribute('role', 'status');

  let families: string[] = [];
  let shown: string[] = [];
  let active = -1;
  // The field opens holding the current font's name. Until the user
  // actually types, that text is not a search: list every font.
  let typedSinceOpen = false;
  // The user picked "Other font..." and has not since picked a listed font.
  let otherChosen = false;

  function updateClear(): void {
    clear.hidden = input.value === '';
  }

  function closeList(): void {
    list.hidden = true;
    list.textContent = '';
    shown = [];
    active = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function setActive(index: number): void {
    const rows = list.querySelectorAll<HTMLElement>('.pmd-font-suggest-item');
    rows[active]?.classList.remove('pmd-font-suggest-active');
    active = index;
    const row = rows[active];
    if (!row) {
      input.removeAttribute('aria-activedescendant');
      return;
    }
    row.classList.add('pmd-font-suggest-active');
    input.setAttribute('aria-activedescendant', row.id);
    row.scrollIntoView?.({ block: 'nearest' });
  }

  function renderList(): void {
    if (box.hidden || document.activeElement !== input) return closeList();
    const matches = matchFontFamilies(families, typedSinceOpen ? input.value : '');
    // Nothing to offer, or the only match is exactly what is typed.
    if (
      matches.length === 0 ||
      (typedSinceOpen &&
        matches.length === 1 &&
        matches[0]!.toLowerCase() === input.value.trim().toLowerCase())
    ) {
      return closeList();
    }
    shown = matches;
    active = -1;
    const frag = document.createDocumentFragment();
    shown.forEach((family, i) => {
      const row = document.createElement('div');
      row.className = 'pmd-font-suggest-item';
      row.id = `${listId}-${i}`;
      row.setAttribute('role', 'option');
      row.textContent = family;
      row.dataset.index = String(i);
      frag.appendChild(row);
    });
    list.replaceChildren(frag);
    list.scrollTop = 0;
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    input.removeAttribute('aria-activedescendant');
  }

  function commit(raw: string): void {
    const name = raw.replace(/["',]/g, '').trim();
    if (!name) return;
    note.textContent = isFontAvailable(name)
      ? ''
      : `"${name}" was not found on this device; a fallback font will be shown.`;
    settings.set(key, name);
  }

  function choose(family: string): void {
    input.value = family;
    updateClear();
    closeList();
    commit(family);
  }

  function warmFontList(): void {
    void loadLocalFontFamilies().then((found) => {
      families = found;
      renderList();
    });
  }

  // Start enumerating as soon as the user reaches for the picker, so the
  // list is usually ready by the time "Other font..." is chosen.
  select.addEventListener('pointerdown', warmFontList);
  select.addEventListener('focus', warmFontList);

  select.addEventListener('change', () => {
    if (select.value !== OTHER_FONT_VALUE) {
      otherChosen = false;
      box.hidden = true;
      closeList();
      note.textContent = '';
      settings.set(key, select.value);
      return;
    }
    otherChosen = true;
    box.hidden = false;
    input.value = settings.get(key);
    updateClear();
    typedSinceOpen = false;
    input.focus();
    input.select();
    // Called inside the change event so Chromium sees user activation.
    warmFontList();
  });

  input.addEventListener('input', () => {
    typedSinceOpen = true;
    updateClear();
    renderList();
  });

  // × empties the box and puts the cursor back in it with the whole
  // list showing. It clears what is typed, not the saved font: that
  // changes only when a new name is entered or picked.
  clear.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the field
  clear.addEventListener('click', () => {
    input.value = '';
    typedSinceOpen = true;
    updateClear();
    input.focus();
    renderList();
  });
  input.addEventListener('focus', renderList);
  // A click on a row lands after blur; mousedown below keeps focus, so
  // by the time blur fires the pointer really has gone elsewhere.
  input.addEventListener('blur', closeList);
  input.addEventListener('change', () => commit(input.value));

  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (list.hidden) {
        renderList();
        if (list.hidden) return;
      }
      e.preventDefault();
      const n = shown.length;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive(active < 0 ? (step === 1 ? 0 : n - 1) : (active + step + n) % n);
    } else if (e.key === 'Enter') {
      if (!list.hidden && active >= 0 && shown[active]) {
        e.preventDefault();
        choose(shown[active]!);
      } else {
        closeList();
        commit(input.value);
      }
    } else if (e.key === 'Escape' && !list.hidden) {
      // Close the suggestions only; a second Esc reaches the dialog.
      e.preventDefault();
      e.stopPropagation();
      closeList();
    }
  });

  list.addEventListener('mousedown', (e) => {
    e.preventDefault(); // keep focus in the field (and the list open)
    const row = (e.target as HTMLElement | null)?.closest<HTMLElement>('.pmd-font-suggest-item');
    const family = row ? shown[Number(row.dataset.index)] : undefined;
    if (family) choose(family);
  });

  wrap.append(select, box, list, note);

  return {
    otherActive: () => otherChosen,
    sync(): void {
      if (select.value !== OTHER_FONT_VALUE) {
        otherChosen = false;
        box.hidden = true;
        closeList();
        note.textContent = '';
        return;
      }
      otherChosen = true;
      box.hidden = false;
      const current = settings.get(key);
      // Never rewrite the box under the user's cursor.
      if (document.activeElement !== input) {
        input.value = current;
        typedSinceOpen = false;
        note.textContent =
          !current || isFontAvailable(current)
            ? ''
            : `"${current}" was not found on this device; a fallback font will be shown.`;
      }
      updateClear();
    },
    inSync(): boolean {
      const current = settings.get(key);
      if (select.value !== OTHER_FONT_VALUE) return select.value === current;
      return document.activeElement === input || input.value === current;
    },
  };
}
