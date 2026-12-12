/**
 * Home-screen tips: one tip at a time under the New / Open buttons,
 * with previous / next, a "tip x of y" counter, and a check button
 * that retires a tip for good ("I know this one").
 *
 * Which tips show is the `homeTips` setting, an audience: each one sees
 * its own tips and those of every more experienced audience. Retired
 * tips are remembered in `homeTipsDismissed`.
 */

import { settings, type Settings } from './settings.js';
import { HOME_TIPS } from './home-tips-data.js';
import { getElectronHost } from './host/index.js';
import { isLiteBuild } from './lite.js';
import { collabEnabled } from './collab/collab-gate.js';
import { setIcon } from './icons';

export interface HomeTip {
  id: string;
  /** 1 = new to text editors only, 2 = also new to debate text
   *  editors, 3 = everyone with tips on. */
  level: 1 | 2 | 3;
  title: string;
  /** `{...}` marks a key or literal, shown as a keycap. */
  text: string;
  /** Shown only where this is available. */
  needs?: 'desktop' | 'ai' | 'collab';
}

export type HomeTipsAudience = Settings['homeTips'];

export const HOME_TIPS_AUDIENCES: readonly { value: HomeTipsAudience; label: string; description: string }[] = [
  {
    value: 'text-editors',
    label: 'New to text editors',
    description: 'Every tip, starting with the basics: saving, selecting, undo.',
  },
  {
    value: 'debate-editors',
    label: 'New to debate text editors',
    description: 'Cards, tags, cites and speech documents, plus what is special about CardMirror.',
  },
  {
    value: 'cardmirror',
    label: 'New to CardMirror',
    description: 'Only what CardMirror does that Verbatim does not.',
  },
  { value: 'off', label: 'Off', description: 'No tips on the home screen.' },
];

/** The lowest tip level an audience sees. */
const FLOOR: Record<Exclude<HomeTipsAudience, 'off'>, number> = {
  'text-editors': 1,
  'debate-editors': 2,
  cardmirror: 3,
};

export interface TipsEnv {
  desktop: boolean;
  ai: boolean;
  collab: boolean;
}

function currentEnv(): TipsEnv {
  return { desktop: getElectronHost() !== null, ai: !isLiteBuild(), collab: collabEnabled() };
}

/** The tips an audience still has to see, in list order. */
export function tipsFor(
  audience: HomeTipsAudience,
  dismissed: readonly string[],
  env: TipsEnv,
  all: readonly HomeTip[] = HOME_TIPS,
): HomeTip[] {
  if (audience === 'off') return [];
  const floor = FLOOR[audience];
  const gone = new Set(dismissed);
  return all.filter((t) => t.level >= floor && !gone.has(t.id) && (!t.needs || env[t.needs]));
}

/** A key as this platform writes it: `Mod-Shift-S` is ⌘⇧S on a Mac and
 *  Ctrl+Shift+S elsewhere. Anything that is not a key chord is returned
 *  as written. */
export function tipKeyLabel(key: string, mac: boolean): string {
  // The last key may itself be a hyphen (`Mod--`).
  const last = key.endsWith('--') ? '-' : null;
  const parts = (last ? key.slice(0, -2) : key).split('-');
  if (last) parts.push(last);
  const names: Record<string, [string, string]> = {
    Mod: ['⌘', 'Ctrl'],
    Shift: ['⇧', 'Shift'],
    Alt: ['⌥', 'Alt'],
  };
  if (!parts.some((p) => p in names)) return key;
  return parts.map((p) => names[p]?.[mac ? 0 : 1] ?? p).join(mac ? '' : '+');
}

/** A tip's text as nodes: plain text with each `{...}` as a keycap. */
export function renderTipText(text: string, mac: boolean): Node[] {
  return text.split(/\{([^}]+)\}/).map((part, i) => {
    if (i % 2 === 0) return document.createTextNode(part);
    const kbd = document.createElement('kbd');
    kbd.className = 'pmd-home-tip-key';
    kbd.textContent = tipKeyLabel(part, mac);
    return kbd;
  });
}

function isMac(): boolean {
  return typeof navigator !== 'undefined' && /mac/i.test(navigator.platform ?? '');
}

export interface HomeTipsHandle {
  el: HTMLElement;
  /** Move to the next (1) or previous (-1) tip. False when the
   *  carousel is hidden or has a single tip, so the key is left alone. */
  step(by: 1 | -1): boolean;
  destroy(): void;
}

/** Build the carousel. It hides itself while tips are off or every tip
 *  has been retired, and follows the settings live. `startAt` picks the
 *  first tip from the count of tips (random by default). */
export function buildHomeTips(
  startAt: (count: number) => number = (n) => Math.floor(Math.random() * n),
): HomeTipsHandle {
  const el = document.createElement('section');
  el.className = 'pmd-home-tips-section';
  const heading = document.createElement('h2');
  heading.className = 'pmd-home-section-title';
  heading.textContent = 'Tips';
  const box = document.createElement('div');
  box.className = 'pmd-home-tips';
  el.append(heading, box);

  const body = document.createElement('p');
  body.className = 'pmd-home-tip';
  body.setAttribute('aria-live', 'polite');

  const controls = document.createElement('div');
  controls.className = 'pmd-home-tips-controls';
  const button = (icon: 'chevron-left' | 'chevron-right' | 'check', label: string, run: () => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pmd-home-tips-btn';
    setIcon(b, icon);
    b.title = label;
    b.setAttribute('aria-label', label);
    b.addEventListener('click', run);
    return b;
  };
  const counter = document.createElement('span');
  counter.className = 'pmd-home-tips-counter';

  let tips: HomeTip[] = [];
  /** The tip on screen, by id, so it survives the list changing under it. */
  let currentId: string | null = null;
  let index = 0;

  const show = (): void => {
    const tip = tips[index];
    el.hidden = !tip;
    if (!tip) {
      currentId = null;
      return;
    }
    currentId = tip.id;
    const title = document.createElement('strong');
    title.textContent = tip.title;
    body.replaceChildren(title, document.createTextNode(' '), ...renderTipText(tip.text, isMac()));
    counter.textContent = `Tip ${index + 1} of ${tips.length}`;
    prev.disabled = next.disabled = tips.length < 2;
  };
  const step = (by: number): void => {
    if (!tips.length) return;
    index = (index + by + tips.length) % tips.length;
    show();
  };
  const prev = button('chevron-left', 'Previous tip', () => step(-1));
  const next = button('chevron-right', 'Next tip', () => step(1));
  const known = button('check', "I know this one — don't show it again", () => {
    if (!currentId) return;
    settings.set('homeTipsDismissed', [...settings.get('homeTipsDismissed'), currentId]);
  });
  known.classList.add('pmd-home-tips-known');
  controls.append(prev, counter, next, known);
  box.append(body, controls);

  let first = true;
  const refresh = (): void => {
    const nextTips = tipsFor(settings.get('homeTips'), settings.get('homeTipsDismissed'), currentEnv());
    const kept = currentId ? nextTips.findIndex((t) => t.id === currentId) : -1;
    if (kept >= 0) index = kept;
    else if (first) index = nextTips.length ? startAt(nextTips.length) : 0;
    // The tip on screen was retired: the one after it slides into its place.
    else index = nextTips.length ? Math.min(index, nextTips.length) % nextTips.length : 0;
    first = false;
    tips = nextTips;
    show();
  };
  refresh();
  const unsub = settings.subscribe(refresh);
  return {
    el,
    step: (by) => {
      if (el.hidden || tips.length < 2) return false;
      step(by);
      return true;
    },
    destroy: () => unsub(),
  };
}
