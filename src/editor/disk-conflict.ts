/**
 * Disk-conflict state + the cloud badge (design brief 2026-09-06).
 *
 * Per open document (keyed by its on-disk handle) this tracks whether
 * the file lives in a cloud-synced folder and whether main's stat-only
 * poller has seen it change under the editor. One pill per window
 * shows the ACTIVE document's state, in its own tray at the editor's
 * bottom-right corner (the mirror of the Send / Receive / Dropzone
 * tray at the bottom-left, same pill styling):
 *
 *   local      — not rendered (no cloud provider);
 *   synced     — cloud glyph + the provider's name, "as of last sync"
 *                (we know the local disk, not the cloud); click reveals
 *                the file;
 *   changed    — amber + relative time; click opens the decision
 *                dialog (Reload / Keep mine as a copy / Overwrite);
 *   kept-copy  — the window is editing a conflicted copy; click
 *                offers the original.
 *
 * Nothing here ever toasts, steals focus, or animates on a state
 * transition — a conflict must never interrupt a speech. A keep-both
 * save announces itself only through the pill's "Conflicted copy"
 * state (design call 2026-09-06: no chip / toast on top of it). While read
 * mode or the timer pop-out is active the badge is frozen at its last
 * rendering and catches up when both clear. `changed` is cleared only
 * by a Reload or by an in-place save that main accepted (which means
 * the disk was byte-identical after all); a keep-both save moves the
 * window to the copy, whose state starts as `kept-copy`.
 */
import { promptForRouteChoice } from './text-prompt.js';
import { settings } from './settings.js';
import type { CloudProvider } from './host/types.js';

export type DiskBadgeState = 'local' | 'synced' | 'changed' | 'kept-copy';
export type ClaimResult = 'fresh' | 'journaled' | 'changed' | 'unknown';

export interface DocDiskInfo {
  provider: CloudProvider | null;
  state: DiskBadgeState;
  /** When the poller (or registration) first saw the file differ. */
  changedAt: number | null;
  /** For `kept-copy`: the original file's path. */
  copyOf: string | null;
}

const byHandle = new Map<string, DocDiskInfo>();

const PROVIDER_LABEL: Record<CloudProvider, string> = {
  dropbox: 'Dropbox',
  onedrive: 'OneDrive',
  gdrive: 'Google Drive',
  icloud: 'iCloud Drive',
  other: 'a synced folder',
};

/** Called whenever any document's disk state may have changed. A
 *  document shown in several windows has ONE window doing its file work
 *  (and so holding this state); that window uses the listener to send
 *  the state to the others, which adopt it with `setDiskInfo`. */
let changeListener: (() => void) | null = null;
export function setDiskInfoListener(listener: (() => void) | null): void {
  changeListener = listener;
}

/** Adopt disk state decided elsewhere (see `setDiskInfoListener`).
 *  Null forgets the handle. */
export function setDiskInfo(handle: string, info: DocDiskInfo | null): void {
  if (info) byHandle.set(handle, info);
  else byHandle.delete(handle);
  refreshDiskBadge();
}

export function diskInfoFor(handle: unknown): DocDiskInfo | null {
  return typeof handle === 'string' ? (byHandle.get(handle) ?? null) : null;
}

/** A window registered `handle` as its open document. `claim` says how
 *  the changed-on-disk baseline was obtained (see doc-writes.ts):
 *  `changed` means the file already differs from the journaled baseline
 *  a recovered doc carried, so the badge starts amber. A `kept-copy`
 *  marked just before registration (the keep-both save) is preserved. */
export function noteDocRegistered(handle: string, claim: ClaimResult, provider: CloudProvider | null): void {
  const prev = byHandle.get(handle);
  if (prev?.state === 'kept-copy') {
    byHandle.set(handle, { ...prev, provider });
  } else {
    byHandle.set(handle, {
      provider,
      state: claim === 'changed' ? 'changed' : provider ? 'synced' : 'local',
      changedAt: claim === 'changed' ? Date.now() : null,
      copyOf: null,
    });
  }
  refreshDiskBadge();
}

/** Main's poller saw the file change on disk (stat-only: a sync
 *  client's timestamp touch shows up too; the save corrects it). */
export function noteDiskChanged(handle: string, at: number = Date.now()): void {
  const prev = byHandle.get(handle);
  if (!prev || prev.state === 'changed') return;
  byHandle.set(handle, { ...prev, state: 'changed', changedAt: at });
  refreshDiskBadge();
}

/** An in-place save main ACCEPTED: the disk matched the baseline (or
 *  was byte-identical), so a standing `changed` was a false alarm. */
export function noteSavedInPlace(handle: string): void {
  const prev = byHandle.get(handle);
  if (!prev || prev.state !== 'changed') return;
  byHandle.set(handle, { ...prev, state: prev.provider ? 'synced' : 'local', changedAt: null });
  refreshDiskBadge();
}

/** The window switched to a conflicted copy of `originalHandle`. */
export function noteKeptCopy(copyHandle: string, originalHandle: string): void {
  const orig = byHandle.get(originalHandle);
  byHandle.set(copyHandle, {
    provider: orig?.provider ?? null,
    state: 'kept-copy',
    changedAt: null,
    copyOf: originalHandle,
  });
  refreshDiskBadge();
}

/** Reload from disk replaced the in-memory doc with the file. */
export function noteReloaded(handle: string): void {
  const prev = byHandle.get(handle);
  if (!prev) return;
  byHandle.set(handle, { ...prev, state: prev.provider ? 'synced' : 'local', changedAt: null, copyOf: null });
  refreshDiskBadge();
}

export function noteDocReleased(handle: string): void {
  byHandle.delete(handle);
  refreshDiskBadge();
}

/** The name used in a conflicted copy's filename: the co-editing display
 *  name if set, else the comment author name (the default "You" does not
 *  count), else null — main falls back to the computer account username.
 *  Never anything from the Debate Decoded account. */
export function conflictedCopyUserName(): string | null {
  const pairing = settings.get('pairingDisplayName').trim();
  if (pairing) return pairing;
  const author = settings.get('commentAuthor').trim();
  if (author && author.toLowerCase() !== 'you') return author;
  return null;
}

export function relativeTime(ms: number, now: number = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

// ── Pill ────────────────────────────────────────────────────────────
// One per window, in its own fixed tray at the editor's bottom-RIGHT
// corner — the mirror of the Send / Receive / Dropzone tray at the
// bottom-left, and styled as the same family of pills (design call
// 2026-09-06). Shows the ACTIVE document's state.

export interface DiskBadgeDeps {
  /** The active document's handle + display name (either layout). */
  getActive: () => { handle: string | null; name: string | null };
  /** Read mode or the timer pop-out is active: freeze the pill. */
  isSuppressed: () => boolean;
  /** The active document has unsaved edits — "Keep their changes" says
   *  it will discard them (no separate confirmation). */
  isDirty?: () => boolean;
  /** The active document hosts a live co-editing session — Reload is
   *  withheld (it would replace the shared document under everyone). */
  isSessionHost: (handle: string) => boolean;
  reveal: (handle: string) => void;
  /** Replaces the doc from disk, discarding unsaved edits (no prompt). */
  reloadFromDisk: (handle: string) => Promise<void>;
  keepMineAsCopy: (handle: string) => Promise<void>;
  /** Force-writes the disk (no second confirmation — design call). */
  overwrite: (handle: string) => Promise<void>;
  openOriginal: (originalHandle: string) => Promise<void>;
}

let trayEl: HTMLElement | null = null;
/** The document the pill last rendered for (null = hidden / none). */
let lastRenderedHandle: string | null = null;
let badgeEl: HTMLElement | null = null;
let labelEl: HTMLElement | null = null;
let barEl: HTMLElement | null = null;
let badgeDeps: DiskBadgeDeps | null = null;
let clockTimer: number | null = null;

/** Cloud outline, drawn like the Send pill's paper plane (stroke icon). */
const CLOUD_SVG =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M7 18.5h11a4 4 0 0 0 .6-7.95A6.5 6.5 0 0 0 6.2 9.3 4.6 4.6 0 0 0 7 18.5z"/></svg>';

/** Create the tray + pill once (in `opts.parent`, default the body). */
export function installDiskBadge(deps: DiskBadgeDeps, opts?: { parent?: HTMLElement }): void {
  badgeDeps = deps;
  if (badgeEl) return;
  const parent = opts?.parent ?? document.body;
  trayEl = document.createElement('div');
  trayEl.className = 'pmd-pill-tray-right';
  const root = document.createElement('div');
  root.className = 'pmd-pill pmd-disk-pill pmd-disk-badge';
  root.hidden = true;
  const bar = document.createElement('div');
  bar.className = 'pmd-pill-bar pmd-disk-bar';
  bar.setAttribute('role', 'button');
  bar.tabIndex = 0;
  const icon = document.createElement('span');
  icon.className = 'pmd-pill-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = CLOUD_SVG;
  bar.appendChild(icon);
  const label = document.createElement('span');
  label.className = 'pmd-pill-label';
  bar.appendChild(label);
  root.appendChild(bar);
  bar.addEventListener('mousedown', (e) => e.preventDefault()); // keep the editor's focus
  bar.addEventListener('click', () => void onBadgeClick());
  bar.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      void onBadgeClick();
    }
  });
  trayEl.appendChild(root);
  parent.appendChild(trayEl);
  badgeEl = root;
  barEl = bar;
  labelEl = label;
  refreshDiskBadge();
}

function render(): void {
  if (!badgeEl || !barEl || !labelEl || !badgeDeps) return;
  const { handle, name } = badgeDeps.getActive();
  lastRenderedHandle = handle;
  const info = handle ? byHandle.get(handle) : null;
  if (!info || info.state === 'local') {
    badgeEl.hidden = true;
    badgeEl.removeAttribute('data-state');
    document.documentElement.classList.remove('pmd-disk-pill-active');
    stopClock();
    return;
  }
  const provider = info.provider ? PROVIDER_LABEL[info.provider] : 'a synced folder';
  badgeEl.hidden = false;
  badgeEl.setAttribute('data-state', info.state);
  document.documentElement.classList.add('pmd-disk-pill-active');
  let label = '';
  let title = '';
  if (info.state === 'synced') {
    label = info.provider ? PROVIDER_LABEL[info.provider] : 'Synced';
    title = `In ${provider} · as of last sync. Click to reveal the file.`;
  } else if (info.state === 'changed') {
    const when = info.changedAt ? relativeTime(info.changedAt) : '';
    label = when ? `Changed on disk ${when}` : 'Changed on disk';
    title = `"${name ?? 'This document'}" changed on disk ${when} — another device or program wrote it. Click to decide.`;
  } else {
    label = 'Conflicted copy';
    title = `You are editing a conflicted copy of "${info.copyOf ? baseName(info.copyOf) : name ?? 'the original'}". Click for the original.`;
  }
  labelEl.textContent = label;
  badgeEl.title = title;
  barEl.title = title;
  barEl.setAttribute('aria-label', title);
  if (info.state === 'changed') startClock();
  else stopClock();
}

/** Re-render for the active document. While suppressed (read mode /
 *  timer pop-out) a STATE change of the same document is held back —
 *  the pill keeps its last rendering and catches up when the
 *  suppression clears, so a conflict never draws the eye mid-speech.
 *  A change of ACTIVE DOCUMENT always renders: the freeze used to
 *  cover that too, so clicking into a pane in read mode, or any
 *  pane with the timer popped out, kept the previous document's pill
 *  (field report 2026-09-09, three-pane). */
export function refreshDiskBadge(): void {
  changeListener?.();
  if (!badgeEl || !badgeDeps) return;
  if (badgeDeps.isSuppressed() && badgeDeps.getActive().handle === lastRenderedHandle) return;
  render();
}

function startClock(): void {
  if (clockTimer !== null) return;
  clockTimer = window.setInterval(() => refreshDiskBadge(), 30_000);
}
function stopClock(): void {
  if (clockTimer === null) return;
  window.clearInterval(clockTimer);
  clockTimer = null;
}

function baseName(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return i >= 0 ? p.slice(i + 1) : p;
}

async function onBadgeClick(): Promise<void> {
  if (!badgeDeps) return;
  const { handle, name } = badgeDeps.getActive();
  if (!handle) return;
  const info = byHandle.get(handle);
  if (!info) return;
  if (info.state === 'synced') {
    badgeDeps.reveal(handle);
    return;
  }
  if (info.state === 'kept-copy') {
    const choice = await promptForRouteChoice<'original' | 'reveal'>({
      message: `You are editing a conflicted copy of "${info.copyOf ? baseName(info.copyOf) : name ?? 'the original'}".`,
      choices: [
        { value: 'original', label: 'Open the original', description: 'In another window, alongside this copy.' },
        { value: 'reveal', label: 'Reveal in folder', description: 'Show both files in Finder / Explorer.' },
      ],
      cancelLabel: 'Close',
    });
    if (choice === 'original' && info.copyOf) await badgeDeps.openOriginal(info.copyOf);
    else if (choice === 'reveal') badgeDeps.reveal(handle);
    return;
  }
  // changed — three ways out, no secondary confirmations (design call
  // 2026-09-06): keep theirs (reload), keep mine (overwrite), keep both.
  const host = badgeDeps.isSessionHost(handle);
  const dirty = badgeDeps.isDirty?.() ?? false;
  const choices: Array<{ value: 'theirs' | 'mine' | 'both'; label: string; description: string }> = [];
  if (!host) {
    choices.push({
      value: 'theirs',
      label: 'Keep their changes',
      description: `Load their changes from disk. ${dirty ? 'Discards your unsaved changes.' : 'You have no unsaved changes.'}`,
    });
  }
  choices.push({
    value: 'mine',
    label: 'Keep my changes',
    description: 'Overwrite their changes with your version.',
  });
  choices.push({
    value: 'both',
    label: 'Keep both',
    description: 'Saves a conflicted copy in the same folder.',
  });
  const choice = await promptForRouteChoice<'theirs' | 'mine' | 'both'>({
    message:
      `"${name ?? 'This document'}" was changed by another device or program while you were editing it` +
      `${info.provider ? ` (it is in ${PROVIDER_LABEL[info.provider]})` : ''}.`,
    ...(host
      ? { detail: 'Keeping their changes is unavailable while you host a co-editing session — end the session first.' }
      : {}),
    choices,
  });
  if (choice === 'theirs') await badgeDeps.reloadFromDisk(handle);
  else if (choice === 'mine') await badgeDeps.overwrite(handle);
  else if (choice === 'both') await badgeDeps.keepMineAsCopy(handle);
}

/** Test seam. */
export function __resetDiskConflictForTests(): void {
  byHandle.clear();
  stopClock();
  trayEl?.remove();
  trayEl = null;
  lastRenderedHandle = null;
  badgeEl = null;
  barEl = null;
  labelEl = null;
  badgeDeps = null;
  document.documentElement.classList.remove('pmd-disk-pill-active');
}
