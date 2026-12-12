/**
 * Wording for inbox mirroring (the link between a member's two
 * machines; the logic is the main process's pairing-mirror.ts). Shared
 * by the settings row and the toasts so both say the same thing.
 */

/** What the settings row says for a mirror link's state. */
export function pairingMirrorStatusText(st: {
  state: 'none' | 'pending' | 'active';
  partnerCode: string;
  partnerLabel: string;
  paused: boolean;
}): string {
  const who = st.partnerLabel || 'your other machine';
  if (st.state === 'active') {
    return st.paused
      ? `Mirroring with ${who} is paused: this machine can\u2019t send right now. It catches up when it can.`
      : `Mirroring with ${who}`;
  }
  if (st.state === 'pending') return 'Waiting for the other machine to answer\u2026';
  return 'Not mirrored';
}

/** Why a link could not be made, or cannot be used right now. */
export const PAIRING_MIRROR_ERRORS: Record<string, string> = {
  badCode: 'That isn\u2019t a pairing code. Copy it from the other machine\u2019s Settings \u2192 Collaboration.',
  self: 'That is this machine\u2019s own code. Paste the OTHER machine\u2019s.',
  busy: 'This machine already has a mirror. Unlink it first.',
  notSameAccount:
    'That machine isn\u2019t linked to the same Debate Decoded account as this one. Link both to your account, then try again.',
  account: 'This machine needs a linked Debate Decoded account with an active membership to mirror.',
  noAccount: 'Link this machine to your Debate Decoded account first.',
  selfHosted: 'Inbox mirroring needs the official relay; a self-hosted relay has no accounts.',
  off: 'Turn on card sharing first.',
  network: 'Couldn\u2019t reach the relay, or it doesn\u2019t support mirroring yet.',
};

/** Why a mirror link ended, for the settings row and the toast. */
export function pairingMirrorEndedText(reason: string): string {
  switch (reason) {
    case 'partner':
      return 'Inbox mirroring was turned off from your other machine.';
    case 'account':
      return 'Inbox mirroring stopped: the two machines are no longer on the same Debate Decoded account.';
    case 'refusedBusy':
      return 'The other machine already has a mirror. Unlink it there first.';
    case 'refusedAccount':
      return 'The other machine isn\u2019t linked to the same Debate Decoded account.';
    case 'expired':
      return 'The other machine didn\u2019t answer. Make sure it is running an up-to-date CardMirror with card sharing on, then try again.';
    default:
      return 'Inbox mirroring is off.';
  }
}
