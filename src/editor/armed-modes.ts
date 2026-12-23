/**
 * The modes that change what plain keys or the pointer mean: hover
 * select, hat mode, Morph mode and the paintbrush. Only one is armed at
 * a time, since two would disagree about the same key press. Each
 * registers a way to disarm it; arming one disarms the rest.
 */
export type ArmedModeId = 'hoverSelect' | 'hatMode' | 'morph' | 'paintbrush';

const disarmers = new Map<ArmedModeId, () => void>();

/** Register how to disarm a mode. `disarm` must be safe to call when
 *  the mode is already off. */
export function registerArmedMode(id: ArmedModeId, disarm: () => void): void {
  disarmers.set(id, disarm);
}

/** Call when `id` is being armed: every other mode is disarmed. */
export function armingMode(id: ArmedModeId): void {
  for (const [other, disarm] of disarmers) {
    if (other !== id) disarm();
  }
}
