/**
 * The optional SUBJECT of a card send — one per send, typed in the
 * Send Custom dialog and shown on the recipient's Receive pill row.
 *
 * It travels as an extra field inside the encrypted message, so the
 * relay never sees it, and a client that predates it simply ignores the
 * field and shows the card as it always did. Co-editing invites have
 * no subject.
 *
 * The same rule is applied when sending and when receiving (a sender
 * could be any build): one line, trimmed, capped.
 *
 * apps/desktop/src/pairing-ipc.ts cannot import from src/ (separate
 * build root) and carries its own copy of `cleanSubject`;
 * tests/desktop/pairing-subject-parity.test.ts keeps the two identical.
 */

export const SUBJECT_MAX_LENGTH = 120;

/** A subject as stored and shown: line breaks and runs of whitespace
 *  become single spaces, ends trimmed, at most SUBJECT_MAX_LENGTH
 *  characters. Anything that is not a string is no subject. */
export function cleanSubject(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, SUBJECT_MAX_LENGTH);
}
