/**
 * Diagnostics for the accessibility-tree crash.
 *
 * Electron 42 / Chromium 148 crashes in Blink's accessibility code
 * (blink::AXBlockFlowData::ComputeNeighborOnLine) once the page's
 * accessibility tree is built. We keep the tree off (main.ts: the
 * `disable-renderer-accessibility` switch plus the AppKit suppressor),
 * yet on 2026-11-28 the crash still happened twice in a dev build, with
 * the suppressor installed and no `accessibility-support-changed` event
 * logged — so something switches the tree on by a route we do not see.
 *
 * Nothing records which program asked. This module makes the NEXT
 * occurrence say as much as it can: whether Chromium believed assistive
 * support was active, when that last changed, and which programs that
 * commonly use the accessibility interface were running at that moment.
 * Local only — it is written to the same `renderer-crashes.log` the
 * crash line goes to, and sent nowhere.
 */

/** Programs known to use the macOS accessibility interface, matched
 *  against running process names (case-insensitive substrings). A hit is
 *  a lead, not a verdict: several are usually running at once. */
export const ASSISTIVE_PROCESS_HINTS: readonly string[] = [
  // System
  'VoiceOver',
  'Switch Control',
  'Voice Control',
  'AssistiveControl',
  'DictationIM',
  'SiriNCService',
  'generativeexperiencesd',
  'intelligenceflowd',
  // Text and dictation tools
  'Wispr',
  'superwhisper',
  'MacWhisper',
  'Grammarly',
  'TextExpander',
  'Typinator',
  'espanso',
  'PopClip',
  'Raycast',
  'Alfred',
  'Paste',
  // Window and input managers
  'yabai',
  'AltTab',
  'Rectangle',
  'Magnet',
  'Moom',
  'Swish',
  'Amethyst',
  'Hammerspoon',
  'BetterTouchTool',
  'Karabiner',
  'logioptionsplus',
  'LinearMouse',
  'Homerow',
  'Shortcat',
];

/** The hinted programs present in a `ps` listing of command names. */
export function assistiveProcessesIn(psOutput: string): string[] {
  const names = psOutput
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const found = new Set<string>();
  for (const hint of ASSISTIVE_PROCESS_HINTS) {
    const needle = hint.toLowerCase();
    if (names.some((n) => n.toLowerCase().includes(needle))) found.add(hint);
  }
  return [...found].sort((a, b) => a.localeCompare(b));
}

export interface AxSnapshot {
  /** `app.isAccessibilitySupportEnabled()` right now. */
  supportActive: boolean;
  /** The last `accessibility-support-changed` event this run, if any. */
  lastChange: { enabled: boolean; at: number } | null;
  /** Whether this launch keeps the tree off (the default). */
  treeDisabled: boolean;
  /** Whether the AppKit suppressor reported itself installed. */
  suppressorInstalled: boolean;
}

/** One log line describing accessibility state at `now`. */
export function describeAxState(snapshot: AxSnapshot, now: number, running: readonly string[] | null): string {
  const change = snapshot.lastChange
    ? `last-change=${snapshot.lastChange.enabled ? 'on' : 'off'}@${Math.round((now - snapshot.lastChange.at) / 1000)}s-ago`
    : 'last-change=none';
  const procs = running === null ? 'running=unknown' : `running=[${running.join(', ')}]`;
  return (
    `ax-state support-active=${snapshot.supportActive} ${change} ` +
    `tree-disabled=${snapshot.treeDisabled} suppressor=${snapshot.suppressorInstalled} ${procs}`
  );
}
