/**
 * The hover-select slot keys as the settings currently define them,
 * and the bridge from a real keyboard event to the slot match in
 * `hover-select-core.ts`.
 */
import { settings } from './settings.js';
import { formatKeyForDisplay, ribbonKeyStringFor } from './ribbon-commands.js';
import { resolveSlots, slotOf, type HoverKeyConfig, type KeyLike, type SlotKey } from './hover-select-core.js';

export function hoverKeyConfig(): HoverKeyConfig {
  return {
    preset: settings.get('hoverSelectPreset'),
    fRowStart: settings.get('hoverSelectFRowStart'),
    homeRowStart: settings.get('hoverSelectHomeRowStart'),
    custom: settings.get('hoverSelectCustomKeys'),
  };
}

let cached: SlotKey[] | null = null;
let cachedFor = '';

/** The four slot keys. Recomputed only when a setting behind them
 *  changes, since this is read on every key press. */
export function currentSlots(): SlotKey[] {
  const cfg = hoverKeyConfig();
  const sig = `${cfg.preset}|${cfg.fRowStart}|${cfg.homeRowStart}|${cfg.custom.join(',')}`;
  if (!cached || sig !== cachedFor) {
    cached = resolveSlots(cfg);
    cachedFor = sig;
  }
  return cached;
}

export function keyLike(e: KeyboardEvent): KeyLike {
  return {
    key: e.key,
    code: e.code,
    ctrlKey: e.ctrlKey,
    metaKey: e.metaKey,
    altKey: e.altKey,
    shiftKey: e.shiftKey,
    chord: ribbonKeyStringFor(e),
  };
}

/** Which slot a keyboard event is, or -1. */
export function slotOfEvent(e: KeyboardEvent): number {
  return slotOf(currentSlots(), keyLike(e));
}

/** Whether a key-up releases the given slot's key. A chord slot is
 *  released by its main key or by any modifier it needs. */
export function releasesSlot(e: KeyboardEvent, slot: SlotKey): boolean {
  if (slot.by === 'key') return e.key === slot.value;
  if (slot.by === 'code') return e.code === slot.value;
  const parts = slot.value.split('-');
  const main = (parts[parts.length - 1] ?? '').toLowerCase();
  if (e.key === 'Shift') return parts.includes('Shift');
  if (e.key === 'Alt') return parts.includes('Alt');
  if (e.key === 'Control' || e.key === 'Meta') return parts.includes('Mod');
  const released = e.code === 'Space' || e.key === ' ' ? 'space' : /^Digit[0-9]$/.test(e.code) ? e.code.slice(5) : e.key.toLowerCase();
  return released === main;
}

/** A key or chord as a key cap shows it: the ribbon's display form,
 *  with a letter key in capitals as it is printed on the keyboard. */
export function keyCapLabel(chord: string): string {
  const shown = formatKeyForDisplay(chord);
  const i = chord.lastIndexOf('-');
  const main = i < 0 ? chord : chord.slice(i + 1);
  return main.length === 1 ? shown.slice(0, -1) + main.toUpperCase() : shown;
}
