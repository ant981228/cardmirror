/**
 * One-time question: which home-screen tips, if any, does this person
 * want? Asked once per profile at the first calm moment, after the UI
 * tour when one is about to run, and before the macOS window-keys
 * offer (window-keys-offer.ts), which waits on `whenDone`.
 */

import { settings } from './settings.js';
import { isAnyOverlayOpen } from './overlay-stack.js';
import { HOME_TIPS_AUDIENCES, type HomeTipsAudience } from './home-tips.js';

/** The dialog: an ordinary small prompt, like the window-keys one.
 *  Resolves the audience picked, or null for "ask me next time" (Esc,
 *  overlay click, or the trailing button). */
export async function promptHomeTips(): Promise<HomeTipsAudience | null> {
  const { promptForChoice } = await import('./text-prompt.js');
  return promptForChoice<HomeTipsAudience>({
    message: 'Want tips on the home screen?',
    detail:
      'CardMirror can show you tips on the home screen. Choose what tips you want to see below - ' +
      '"new to text editors" starts from the basics, while "new to CardMirror" covers only what CardMirror adds. ' +
      'You can change this any time in Settings → General.',
    detailInline: true,
    buttonsFromLeft: true,
    choices: HOME_TIPS_AUDIENCES.map((a) => ({
      value: a.value,
      label: a.value === 'off' ? 'No tips' : a.label,
      primary: a.value === 'cardmirror',
    })),
    cancelLabel: 'Ask me next time',
  });
}

export interface HomeTipsOfferDeps {
  prompt: () => Promise<HomeTipsAudience | null>;
}
const defaultDeps: HomeTipsOfferDeps = { prompt: promptHomeTips };

let asking = false;

/** Ask and apply the answer. Returns what happened, for tests. */
export async function runHomeTipsOffer(
  deps: HomeTipsOfferDeps = defaultDeps,
  force = false,
): Promise<HomeTipsAudience | 'deferred' | 'not-asked'> {
  if (asking || (!force && settings.get('hasSeenTipsOffer'))) return 'not-asked';
  asking = true;
  // Recorded before the dialog opens: settings sync across windows, so
  // a second window starting at the same moment stays quiet.
  settings.set('hasSeenTipsOffer', true);
  try {
    const choice = await deps.prompt();
    if (choice === null) {
      // "Ask me next time": the next launch asks again.
      settings.set('hasSeenTipsOffer', false);
      return 'deferred';
    }
    settings.set('homeTips', choice);
    return choice;
  } finally {
    asking = false;
  }
}

/** Whether the app has something on screen to ask over. */
function appReady(): boolean {
  return (
    document.documentElement.classList.contains('pmd-home-active') ||
    (document.querySelector('.ProseMirror') !== null &&
      document.getElementById('formatting-panel') !== null)
  );
}

/** Dev aid, dev server only: `VITE_CM_FORCE_TIPS_OFFER=1` asks on every
 *  launch. Compiled out of production builds. */
function forcedForDev(): boolean {
  const env = (import.meta as { env?: Record<string, unknown> }).env;
  return env?.DEV === true && Boolean(env.VITE_CM_FORCE_TIPS_OFFER);
}

type AfterHook = (cb: () => void) => unknown;

/** Entry point, called once at startup. `afterTour` is the tour's end
 *  hook when a tour is about to run, else null. Returns a hook that
 *  runs its callback once this question is settled (answered, put off,
 *  or given up on), or null when there is nothing to ask this session
 *  and whoever is next need not wait. */
export function scheduleHomeTipsOffer(
  afterTour: AfterHook | null,
  deps: HomeTipsOfferDeps = defaultDeps,
): AfterHook | null {
  const force = deps === defaultDeps && forcedForDev();
  if (!force && settings.get('hasSeenTipsOffer')) return null;

  const waiting: Array<() => void> = [];
  let settled = false;
  const settle = (): void => {
    settled = true;
    for (const cb of waiting.splice(0)) cb();
  };
  const askWhenCalm = (): void => {
    let tries = 0;
    const poll = window.setInterval(() => {
      tries++;
      // Another window answered meanwhile, or two minutes without a
      // calm moment: the flag is left alone, so the next launch retries.
      if ((!force && settings.get('hasSeenTipsOffer')) || tries > 240) {
        window.clearInterval(poll);
        settle();
        return;
      }
      if (!appReady() || !document.hasFocus() || isAnyOverlayOpen()) return;
      window.clearInterval(poll);
      void runHomeTipsOffer(deps, force).finally(settle);
    }, 500);
  };
  // A beat after the tour's last card, so the two don't swap in one frame.
  if (afterTour) afterTour(() => window.setTimeout(askWhenCalm, 350));
  else askWhenCalm();
  return (cb) => {
    if (settled) cb();
    else waiting.push(cb);
  };
}
