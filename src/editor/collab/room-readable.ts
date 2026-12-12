/**
 * Did this machine actually render the room it joined?
 *
 * The binding writes the editor's document back to the room as the
 * whole truth. That is right when the editor is showing the room, and
 * catastrophic when it is not: a machine that joined but failed to
 * build the document holds an editor with none of the room in it, and
 * the next local transaction deletes everything else for every peer.
 * That is how one unreadable list entry once emptied a room
 * (hollow-entries.ts, 2026-12-11). That cause is fixed; this is the
 * backstop for the ones nobody has met yet (an entry a newer version
 * wrote that this one cannot parse, another library oddity).
 *
 * The check itself lives in the binding (the loro-prosemirror patch,
 * `init` and cardmirrorUnreadableRooms), because it has to act before
 * ANY local transaction can reach Loro: by the time the app could look,
 * a normalizer plugin has already written the loss back, and stopping
 * the session flushes it. The binding marks the room, leaves the editor
 * alone and refuses every write for that document; this module reads
 * the mark so the join and resume flows can back out and say why.
 *
 * Narrow on purpose: the binding asks only whether a sample of the
 * room's first non-empty text reached the editor at all. It does not
 * compare counts or structure, since it legitimately repairs and merges
 * malformed content on load, and a guard that turned away good sessions
 * would be worse than what it guards against. A room with no text has
 * nothing to lose and always passes.
 */

import type { LoroDoc } from 'loro-crdt';

declare global {
  // eslint-disable-next-line no-var
  var __CM_UNREADABLE_ROOMS__: WeakSet<object> | undefined;
}

/** True when the binding could not render this room into its editor and
 *  has stopped writing to it. */
export function roomUnreadable(doc: LoroDoc): boolean {
  return globalThis.__CM_UNREADABLE_ROOMS__?.has(doc) === true;
}

/** Thrown by the join and resume flows when the guard trips. */
export class UnreadableRoomError extends Error {
  constructor() {
    super('this copy of CardMirror could not read the shared document');
    this.name = 'UnreadableRoomError';
  }
}

export const UNREADABLE_ROOM_MESSAGE =
  'Couldn’t open the shared document: this copy of CardMirror could not read it. ' +
  'Nothing in the session was changed. Update CardMirror and try again.';
