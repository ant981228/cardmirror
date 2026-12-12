/**
 * Round Mode's controls: the ribbon toggle (red while on, with the
 * start time and elapsed time on hover), the two confirmations, the log
 * export, and the Settings section that lists past rounds.
 */

import { getHost } from '../host/index.js';
import { settings } from '../settings.js';
import { showToast } from '../toast.js';
import { setIcon } from '../icons';
import {
  clearPastRounds,
  loadRoundMode,
  readRoundLog,
  roundAppInfo,
  roundModeActive,
  roundModeAvailable,
  roundModeState,
  startRoundMode,
  stopRoundMode,
  subscribeRoundMode,
} from './round-mode.js';
import { formatElapsed } from './round-store.js';
import { formatRoundTime, renderRoundReport, type RoundContact } from './round-report.js';
import { machineIdForCode } from './round-hash.js';

/** What Round Mode turns off, named feature by feature. Deliberately a
 *  list of what is blocked, never of what is left on. */
const AI_LINE =
  'These AI features are blocked: Ask AI, Repair Text, AI translation, generating alt text or a table from an image, and drafting flashcards.';

function onSince(now = Date.now()): string {
  const a = roundModeState().active;
  return a ? `on for ${formatElapsed(now - a.startedAt)}, since ${formatRoundTime(a.startedAt)}` : 'off';
}

/** Write the round's report wherever the user chooses. Resolves true
 *  when a file was saved. */
export async function exportRoundLog(): Promise<boolean> {
  const active = roundModeState().active;
  if (!active) {
    showToast('Round Mode is off: there is no log to export.');
    return false;
  }
  const { lines, verdict } = await readRoundLog();
  const round = roundModeState().active;
  if (!round) return false;
  // Match declared machine ids to this device's contacts.
  const byRid = new Map<string, RoundContact>();
  const byCode = new Map<string, RoundContact>();
  for (const p of settings.get('pairingPartners')) {
    const contact = { name: p.name, code: p.code };
    byCode.set(p.code, contact);
    const rid = await machineIdForCode(p.code);
    if (rid) byRid.set(rid, contact);
  }
  const now = Date.now();
  const text = renderRoundReport({
    active: round,
    lines,
    verdict,
    past: roundModeState().past,
    now,
    app: roundAppInfo(),
    contactForRid: (rid) => byRid.get(rid) ?? null,
    contactForCode: (code) => byCode.get(code) ?? null,
  });
  const d = new Date(now);
  const two = (n: number): string => String(n).padStart(2, '0');
  const name = `round-mode-report-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.txt`;
  const saved = await getHost().saveAs(name, new TextEncoder().encode(text), {
    filters: [{ name: 'Text', extensions: ['txt'] }],
  });
  if (saved) showToast(verdict.ok ? 'Round Mode report saved' : 'Round Mode report saved (the log failed its check; see the report)');
  return saved !== null;
}

async function confirmStart(): Promise<void> {
  const { promptForChoice } = await import('../text-prompt.js');
  const choice = await promptForChoice<'on'>({
    message: 'Turn on Round Mode?',
    detail:
      'Until you turn it off:\n' +
      `• ${AI_LINE}\n` +
      '• CardMirror keeps a log on this device of edits other people make in co-editing sessions you have open, and of cards you send and receive. The log is never sent anywhere; you can export it yourself.\n' +
      '• The time you turned it on is kept, through restarts and crashes.',
    detailInline: true,
    buttonsFromLeft: true,
    choices: [{ value: 'on', label: 'Turn on Round Mode', primary: true }],
  });
  if (choice === 'on') {
    await startRoundMode();
    if (roundModeActive()) showToast('Round Mode is on');
    else showToast("Round Mode could not be turned on: this device can't store its record.");
  }
}

async function confirmStop(): Promise<void> {
  const { promptForChoice } = await import('../text-prompt.js');
  for (;;) {
    if (!roundModeActive()) return;
    const choice = await promptForChoice<'export' | 'off'>({
      message: 'Turn off Round Mode?',
      detail: `Round Mode has been ${onSince()}.\n\nAI features become available again, and the start and end times of this round are kept.`,
      emphasis: "Turning it off deletes this round's log. It cannot be recovered. Export it first if anyone may ask to see it.",
      detailInline: true,
      buttonsFromLeft: true,
      choices: [
        { value: 'export', label: 'Export the log first…' },
        { value: 'off', label: 'Turn off and delete the log', primary: true },
      ],
    });
    if (choice === 'export') {
      await exportRoundLog();
      continue; // back to the question, with the log exported or not
    }
    if (choice === 'off') {
      await stopRoundMode();
      showToast("Round Mode is off; this round's log was deleted");
    }
    return;
  }
}

let asking = false;
/** The toggle: confirm, then turn Round Mode on or off. */
export async function toggleRoundMode(): Promise<void> {
  if (!roundModeAvailable() || asking) return;
  asking = true;
  try {
    await loadRoundMode();
    if (roundModeActive()) await confirmStop();
    else await confirmStart();
  } finally {
    asking = false;
  }
}

/** Put the toggle in the ribbon: a shield button like its neighbours, in
 *  a column of its own at the left of the right-hand cluster's first row. */
export function installRoundModeButton(): void {
  if (!roundModeAvailable()) return;
  const grid = document.querySelector<HTMLElement>('#ribbon .ribbon-right-grid');
  if (!grid || document.getElementById('round-mode-btn')) return;
  const btn = document.createElement('button');
  btn.id = 'round-mode-btn';
  btn.type = 'button';
  btn.className = 'pmd-round-mode-btn';
  setIcon(btn, 'shield');
  btn.addEventListener('click', () => void toggleRoundMode());
  grid.prepend(btn);
  // The grid fills row by row: an empty cell under the button keeps the
  // second row's buttons in their own columns.
  const spacer = document.createElement('span');
  spacer.className = 'pmd-round-mode-spacer';
  spacer.setAttribute('aria-hidden', 'true');
  const secondRow = grid.querySelector('#github-btn') ?? grid.querySelector('#timer-toggle-btn');
  grid.insertBefore(spacer, secondRow);

  const describe = (): void => {
    const on = roundModeActive();
    btn.title = on ? `Round Mode is ${onSince()}. Click to turn it off.` : 'Round Mode is off. Click to turn it on.';
  };
  const refresh = (): void => {
    const on = roundModeActive();
    btn.classList.toggle('pmd-round-mode-on', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.setAttribute('aria-label', on ? 'Round Mode is on' : 'Round Mode is off');
    // The setting hides the button only while Round Mode is off: a round
    // in progress must always be visible.
    const hidden = !on && settings.get('hideRoundModeButton');
    btn.hidden = hidden;
    spacer.hidden = hidden;
    grid.classList.toggle('pmd-round-col', !hidden);
    document.documentElement.classList.toggle('pmd-round-mode-active', on);
    describe();
  };
  // The elapsed time in the tooltip is computed when the pointer arrives.
  btn.addEventListener('mouseenter', describe);
  btn.addEventListener('focus', describe);
  refresh();
  subscribeRoundMode(refresh);
  settings.subscribe(refresh);
  void loadRoundMode().then(refresh);
}

/** Settings → General: status, the toggle, the export button, and the
 *  record of past rounds. */
export function buildRoundModeSection(): HTMLElement | null {
  if (!roundModeAvailable()) return null;
  const section = document.createElement('section');
  section.className = 'pmd-settings-round-mode';
  section.dataset['anchor'] = 'round-mode';
  const title = document.createElement('h3');
  title.className = 'pmd-settings-section-title';
  title.textContent = 'Round Mode';
  const desc = document.createElement('div');
  desc.className = 'pmd-settings-row-desc';
  desc.textContent =
    `For debates where outside help is not allowed. While Round Mode is on: ${AI_LINE} ` +
    'CardMirror also keeps a log on this device of edits other people make in co-editing sessions you have open, and of cards you send and receive. ' +
    "The log is never sent anywhere: export it yourself if someone asks for it. Turning Round Mode off deletes that round's log and keeps only its start and end times.";
  const status = document.createElement('p');
  status.className = 'pmd-round-mode-status';
  const actions = document.createElement('div');
  actions.className = 'pmd-settings-backup-actions';
  const mk = (run: () => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pmd-settings-backup-btn';
    b.addEventListener('click', run);
    return b;
  };
  const toggle = mk(() => void toggleRoundMode());
  const exportBtn = mk(() => void exportRoundLog());
  exportBtn.textContent = 'Export Round Mode log…';
  actions.append(toggle, exportBtn);

  const pastTitle = document.createElement('div');
  pastTitle.className = 'pmd-round-mode-past-title';
  const pastList = document.createElement('ul');
  pastList.className = 'pmd-round-mode-past';
  const clearPast = mk(() => void clearPastRounds());
  clearPast.textContent = 'Clear this record';
  clearPast.classList.add('pmd-round-mode-clear-past');

  const refresh = (): void => {
    const { active, past } = roundModeState();
    status.textContent = active ? `Round Mode is ${onSince()}. ${active.count} log ${active.count === 1 ? 'record' : 'records'} so far.` : 'Round Mode is off.';
    status.classList.toggle('pmd-round-mode-status-on', !!active);
    toggle.textContent = active ? 'Turn off Round Mode…' : 'Turn on Round Mode…';
    exportBtn.disabled = !active;
    exportBtn.title = active ? '' : 'There is a log to export only while Round Mode is on.';
    pastTitle.textContent = past.length ? `Past rounds on this device (${past.length})` : 'No past rounds on this device.';
    pastList.replaceChildren(
      ...[...past].reverse().map((p) => {
        const li = document.createElement('li');
        li.textContent = `${formatRoundTime(p.startedAt)}  to  ${formatRoundTime(p.endedAt)}  (${formatElapsed(p.endedAt - p.startedAt)})`;
        return li;
      }),
    );
    pastList.hidden = past.length === 0;
    clearPast.hidden = past.length === 0;
  };
  refresh();
  const unsub = subscribeRoundMode(refresh);
  // Settings rebuilds its panels on every open; drop the subscription
  // once this section has left the page.
  const tidy = window.setInterval(() => {
    if (section.isConnected) return;
    window.clearInterval(tidy);
    unsub();
  }, 30000);
  void loadRoundMode().then(refresh);
  section.append(title, desc, status, actions, pastTitle, pastList, clearPast);
  return section;
}
