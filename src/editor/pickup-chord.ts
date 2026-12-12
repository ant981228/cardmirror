/**
 * The modifier keys held to pick a card up off the page and drag it
 * (drag-editor-surface.ts). Stored as `+`-joined tokens in a fixed
 * order: `mod` (Ctrl or Cmd, whichever the platform uses), or the
 * explicit `ctrl` / `meta`, then `shift`, then `alt`. A custom chord
 * may end with one more key, `key:<KeyboardEvent.code>` (`key:KeyD`),
 * held along with the modifiers.
 */

export type PickupChordToken = 'mod' | 'ctrl' | 'meta' | 'alt' | 'shift';

const ORDER: readonly PickupChordToken[] = ['mod', 'ctrl', 'meta', 'shift', 'alt'];

export const PICKUP_CHORD_DEFAULT = 'mod+shift+alt';

/** The chords offered by name; anything else is a custom chord. */
export const PICKUP_CHORD_PRESETS: readonly string[] = [PICKUP_CHORD_DEFAULT, 'mod+alt', 'mod+shift'];

export function pickupChordTokens(chord: string): PickupChordToken[] {
  const parts = new Set(chord.toLowerCase().split('+').map((p) => p.trim()));
  const tokens = ORDER.filter((t) => parts.has(t));
  // `mod` already means "Ctrl or Cmd"; an explicit one beside it adds nothing.
  return tokens.includes('mod') ? tokens.filter((t) => t !== 'ctrl' && t !== 'meta') : tokens;
}

/** The extra key's `KeyboardEvent.code`, or null for a modifiers-only
 *  chord. By physical key, since Option and Shift change what a key types. */
export function pickupChordKey(chord: string): string | null {
  for (const part of chord.split('+')) {
    const m = /^key:([A-Za-z0-9]+)$/.exec(part.trim());
    if (m && !MODIFIER_CODE.test(m[1]!)) return m[1]!;
  }
  return null;
}
const MODIFIER_CODE = /^(Control|Shift|Alt|Meta|OS)(Left|Right)?$/;

/** Canonical form of a stored value; the default when it names no
 *  modifier (a key alone would take that key away from typing). */
export function normalizePickupChord(raw: unknown): string {
  if (typeof raw !== 'string') return PICKUP_CHORD_DEFAULT;
  const tokens: string[] = pickupChordTokens(raw);
  if (!tokens.length) return PICKUP_CHORD_DEFAULT;
  const key = pickupChordKey(raw);
  if (key) tokens.push(`key:${key}`);
  return tokens.join('+');
}

export function isCustomPickupChord(chord: string): boolean {
  return !PICKUP_CHORD_PRESETS.includes(chord);
}

/** The chord with `mod` spelled as this platform's key, the starting
 *  point when the user switches to a custom chord. */
export function explicitPickupChord(chord: string, mac: boolean): string {
  const key = pickupChordKey(chord);
  return normalizePickupChord(
    [
      ...pickupChordTokens(chord).map((t) => (t === 'mod' ? (mac ? 'meta' : 'ctrl') : t)),
      ...(key ? [`key:${key}`] : []),
    ].join('+'),
  );
}

export interface ModifierState {
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  getModifierState?: (key: string) => boolean;
}

/** Whether the whole chord is down: its modifiers and, when it has an
 *  extra key, that key too (`keyDown`, tracked by the caller). */
export function pickupChordHeld(chord: string, e: ModifierState, keyDown = false): boolean {
  return pickupModifiersHeld(chord, e) && (keyDown || pickupChordKey(chord) === null);
}

/** Whether exactly the chord's modifiers are down. Exact, so a two-key
 *  chord stays quiet while a three-key shortcut is being pressed. AltGr
 *  reports as Ctrl+Alt on Windows; it never counts. */
export function pickupModifiersHeld(chord: string, e: ModifierState): boolean {
  if (e.getModifierState?.('AltGraph')) return false;
  const want = new Set(pickupChordTokens(chord));
  if (e.altKey !== want.has('alt') || e.shiftKey !== want.has('shift')) return false;
  if (want.has('mod')) return e.ctrlKey || e.metaKey;
  return e.ctrlKey === want.has('ctrl') && e.metaKey === want.has('meta');
}

export function pickupTokenLabel(token: PickupChordToken, mac: boolean): string {
  switch (token) {
    case 'mod':
      return mac ? 'Cmd' : 'Ctrl';
    case 'ctrl':
      return mac ? 'Control' : 'Ctrl';
    case 'meta':
      return mac ? 'Cmd' : 'Win';
    case 'alt':
      return mac ? 'Option' : 'Alt';
    case 'shift':
      return 'Shift';
  }
}

/** A key's name from its code: `KeyD` → D, `Digit4` → 4, else the code. */
export function pickupKeyLabel(code: string): string {
  return /^(Key|Digit)(.)$/.exec(code)?.[2] ?? code;
}

export function pickupChordLabel(chord: string, mac: boolean): string {
  const key = pickupChordKey(chord);
  return [...pickupChordTokens(chord).map((t) => pickupTokenLabel(t, mac)), ...(key ? [pickupKeyLabel(key)] : [])].join('+');
}
