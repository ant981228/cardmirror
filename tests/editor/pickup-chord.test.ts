/**
 * The keys held to drag a card off the page (pickup-chord.ts).
 */
import { describe, expect, it } from 'vitest';
import {
  PICKUP_CHORD_DEFAULT,
  explicitPickupChord,
  isCustomPickupChord,
  normalizePickupChord,
  pickupChordHeld,
  pickupChordKey,
  pickupChordLabel,
} from '../../src/editor/pickup-chord.js';
import { settings } from '../../src/editor/settings.js';

const keys = (held: string, altGraph = false) => ({
  ctrlKey: held.includes('c'),
  metaKey: held.includes('m'),
  altKey: held.includes('a'),
  shiftKey: held.includes('s'),
  getModifierState: (k: string) => k === 'AltGraph' && altGraph,
});

describe('pickup chord', () => {
  it('normalizes stored values', () => {
    expect(normalizePickupChord('Alt + SHIFT+mod')).toBe('mod+shift+alt');
    expect(normalizePickupChord('mod+ctrl+alt')).toBe('mod+alt');
    expect(normalizePickupChord('alt+ctrl')).toBe('ctrl+alt');
    for (const bad of ['', 'space+x', 7, null, undefined]) {
      expect(normalizePickupChord(bad)).toBe(PICKUP_CHORD_DEFAULT);
    }
  });

  it('the default is held with Ctrl or Cmd, as before', () => {
    expect(pickupChordHeld(PICKUP_CHORD_DEFAULT, keys('csa'))).toBe(true);
    expect(pickupChordHeld(PICKUP_CHORD_DEFAULT, keys('msa'))).toBe(true);
    expect(pickupChordHeld(PICKUP_CHORD_DEFAULT, keys('sa'))).toBe(false);
    expect(pickupChordHeld(PICKUP_CHORD_DEFAULT, keys('cs'))).toBe(false);
  });

  it('matches exactly, so a shorter chord ignores a longer one', () => {
    expect(pickupChordHeld('mod+alt', keys('ca'))).toBe(true);
    expect(pickupChordHeld('mod+alt', keys('csa'))).toBe(false);
    expect(pickupChordHeld('mod+shift', keys('ms'))).toBe(true);
    expect(pickupChordHeld('mod+shift', keys('s'))).toBe(false);
  });

  it('a custom chord names its keys exactly', () => {
    expect(pickupChordHeld('ctrl+alt', keys('ca'))).toBe(true);
    expect(pickupChordHeld('ctrl+alt', keys('ma'))).toBe(false);
    expect(pickupChordHeld('ctrl+alt', keys('cma'))).toBe(false);
    expect(pickupChordHeld('alt', keys('a'))).toBe(true);
    expect(pickupChordHeld('alt', keys(''))).toBe(false);
  });

  it('never counts AltGr', () => {
    expect(pickupChordHeld('mod+alt', keys('ca', true))).toBe(false);
  });

  it('labels per platform and tells presets from custom chords', () => {
    expect(pickupChordLabel('mod+shift+alt', true)).toBe('Cmd+Shift+Option');
    expect(pickupChordLabel('mod+shift+alt', false)).toBe('Ctrl+Shift+Alt');
    expect(isCustomPickupChord('mod+alt')).toBe(false);
    expect(explicitPickupChord('mod+alt', true)).toBe('meta+alt');
    expect(explicitPickupChord('mod+alt', false)).toBe('ctrl+alt');
    expect(isCustomPickupChord(explicitPickupChord('mod+shift+alt', false))).toBe(true);
  });

  it('a custom chord can add one more key, held with the modifiers', () => {
    expect(normalizePickupChord('key:KeyD+alt+ctrl')).toBe('ctrl+alt+key:KeyD');
    expect(normalizePickupChord('key:KeyD')).toBe(PICKUP_CHORD_DEFAULT);
    expect(normalizePickupChord('alt+key:ShiftLeft')).toBe('alt');
    expect(pickupChordKey('ctrl+alt+key:KeyD')).toBe('KeyD');
    expect(pickupChordKey('mod+alt')).toBeNull();
    expect(pickupChordHeld('ctrl+alt+key:KeyD', keys('ca'))).toBe(false);
    expect(pickupChordHeld('ctrl+alt+key:KeyD', keys('ca'), true)).toBe(true);
    expect(pickupChordHeld('ctrl+alt+key:KeyD', keys('c'), true)).toBe(false);
    expect(pickupChordLabel('meta+alt+key:KeyD', true)).toBe('Cmd+Option+D');
    expect(pickupChordLabel('ctrl+key:Space', false)).toBe('Ctrl+Space');
    expect(explicitPickupChord('mod+key:Digit4', false)).toBe('ctrl+key:Digit4');
    expect(isCustomPickupChord('mod+alt+key:KeyD')).toBe(true);
  });

  it('the setting keeps only a valid chord', () => {
    expect(settings.get('editorPickupChord')).toBe(PICKUP_CHORD_DEFAULT);
    settings.replaceAll({ editorPickupChord: 'shift+banana+ctrl' });
    expect(settings.get('editorPickupChord')).toBe('ctrl+shift');
    settings.replaceAll({ editorPickupChord: 42 });
    expect(settings.get('editorPickupChord')).toBe(PICKUP_CHORD_DEFAULT);
  });
});
