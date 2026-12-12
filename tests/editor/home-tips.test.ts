// @vitest-environment jsdom
/**
 * Home-screen tips (home-tips.ts, home-tips-offer.ts):
 *  - each audience sees its own tips and the more experienced ones'
 *  - the carousel steps, counts, and retires a tip for good
 *  - the one-time question sets the audience, and the window-keys
 *    offer waits for it
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settings } from '../../src/editor/settings.js';
import { buildHomeTips, tipKeyLabel, tipsFor, type HomeTip } from '../../src/editor/home-tips.js';
import { HOME_TIPS } from '../../src/editor/home-tips-data.js';
import { runHomeTipsOffer, scheduleHomeTipsOffer } from '../../src/editor/home-tips-offer.js';
import { scheduleWindowKeysOffer } from '../../src/editor/window-keys-offer.js';

const everywhere = { desktop: true, ai: true, collab: true };
const SAMPLE: HomeTip[] = [
  { id: 'a', level: 1, title: 'A.', text: 'basic' },
  { id: 'b', level: 2, title: 'B.', text: 'debate' },
  { id: 'c', level: 3, title: 'C.', text: 'ours' },
  { id: 'd', level: 3, title: 'D.', text: 'ours, desktop', needs: 'desktop' },
];
const ids = (tips: HomeTip[]): string => tips.map((t) => t.id).join('');

beforeEach(() => {
  settings.set('homeTips', 'cardmirror');
  settings.set('homeTipsDismissed', []);
  settings.set('hasSeenTipsOffer', false);
  settings.set('hasSeenWindowKeysOffer', false);
  settings.set('ribbonKeyOverrides', {});
});
afterEach(() => {
  vi.useRealTimers();
  document.documentElement.classList.remove('pmd-home-active');
});

describe('which tips show', () => {
  it('nests the audiences', () => {
    expect(ids(tipsFor('text-editors', [], everywhere, SAMPLE))).toBe('abcd');
    expect(ids(tipsFor('debate-editors', [], everywhere, SAMPLE))).toBe('bcd');
    expect(ids(tipsFor('cardmirror', [], everywhere, SAMPLE))).toBe('cd');
    expect(ids(tipsFor('off', [], everywhere, SAMPLE))).toBe('');
  });

  it('drops retired tips and tips for things this build lacks', () => {
    expect(ids(tipsFor('text-editors', ['b'], everywhere, SAMPLE))).toBe('acd');
    expect(ids(tipsFor('text-editors', [], { ...everywhere, desktop: false }, SAMPLE))).toBe('abc');
  });

  it('the shipped list has unique ids and tips at every level', () => {
    expect(new Set(HOME_TIPS.map((t) => t.id)).size).toBe(HOME_TIPS.length);
    for (const level of [1, 2, 3]) expect(HOME_TIPS.some((t) => t.level === level)).toBe(true);
    for (const t of HOME_TIPS) expect(t.title.length > 0 && t.text.length > 0).toBe(true);
  });

  it('writes keys the way the platform does', () => {
    expect(tipKeyLabel('Mod-Shift-S', true)).toBe('⌘⇧S');
    expect(tipKeyLabel('Mod-Shift-S', false)).toBe('Ctrl+Shift+S');
    expect(tipKeyLabel('Mod--', false)).toBe('Ctrl+-');
    expect(tipKeyLabel('Alt-F8', true)).toBe('⌥F8');
    expect(tipKeyLabel('.cmir', true)).toBe('.cmir');
    expect(tipKeyLabel('F4', false)).toBe('F4');
  });
});

describe('the carousel', () => {
  const counter = (el: HTMLElement): string => el.querySelector('.pmd-home-tips-counter')!.textContent ?? '';
  const title = (el: HTMLElement): string => el.querySelector('.pmd-home-tip strong')!.textContent ?? '';
  const press = (el: HTMLElement, label: string): void =>
    [...el.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')!.startsWith(label))!.click();

  it('steps both ways, wraps, and counts', () => {
    const { el, destroy } = buildHomeTips(() => 0);
    const total = Number(counter(el).split(' of ')[1]);
    expect(total).toBeGreaterThan(2);
    expect(counter(el)).toBe(`Tip 1 of ${total}`);
    const firstTitle = title(el);
    press(el, 'Next');
    expect(counter(el)).toBe(`Tip 2 of ${total}`);
    press(el, 'Previous');
    press(el, 'Previous');
    expect(counter(el)).toBe(`Tip ${total} of ${total}`);
    press(el, 'Next');
    expect(title(el)).toBe(firstTitle);
    destroy();
  });

  it('steps from the keyboard hook, and declines when there is nothing to step', () => {
    const { el, step, destroy } = buildHomeTips(() => 0);
    expect(step(1)).toBe(true);
    expect(counter(el).startsWith('Tip 2 of')).toBe(true);
    expect(step(-1)).toBe(true);
    expect(counter(el).startsWith('Tip 1 of')).toBe(true);
    settings.set('homeTips', 'off');
    expect(step(1)).toBe(false);
    destroy();
  });

  it('retires a tip for good and moves on to the next', () => {
    const { el, destroy } = buildHomeTips(() => 0);
    const before = Number(counter(el).split(' of ')[1]);
    press(el, 'Next');
    const second = title(el);
    press(el, 'Previous');
    const first = title(el);
    press(el, 'I know this one');
    expect(settings.get('homeTipsDismissed')).toHaveLength(1);
    expect(counter(el)).toBe(`Tip 1 of ${before - 1}`);
    expect(title(el)).toBe(second);
    destroy();
    const again = buildHomeTips(() => 0);
    expect(title(again.el)).not.toBe(first);
    again.destroy();
  });

  it('hides when tips are off or all retired, and follows the setting', () => {
    const { el, destroy } = buildHomeTips(() => 0);
    expect(el.hidden).toBe(false);
    const few = Number(counter(el).split(' of ')[1]);
    settings.set('homeTips', 'text-editors');
    expect(Number(counter(el).split(' of ')[1])).toBeGreaterThan(few);
    settings.set('homeTips', 'off');
    expect(el.hidden).toBe(true);
    settings.set('homeTips', 'cardmirror');
    settings.set('homeTipsDismissed', HOME_TIPS.map((t) => t.id));
    expect(el.hidden).toBe(true);
    destroy();
  });
});

describe('the one-time question', () => {
  it('applies the answer and is not asked again', async () => {
    const prompt = vi.fn(async () => 'debate-editors' as const);
    expect(await runHomeTipsOffer({ prompt })).toBe('debate-editors');
    expect(settings.get('homeTips')).toBe('debate-editors');
    expect(await runHomeTipsOffer({ prompt })).toBe('not-asked');
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it('"ask me next time" changes nothing and asks again', async () => {
    expect(await runHomeTipsOffer({ prompt: async () => null })).toBe('deferred');
    expect(settings.get('homeTips')).toBe('cardmirror');
    expect(settings.get('hasSeenTipsOffer')).toBe(false);
  });

  it('comes before the window-keys offer', async () => {
    vi.useFakeTimers();
    document.documentElement.classList.add('pmd-home-active');
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const order: string[] = [];
    let answerTips: (v: 'off') => void = () => {};
    const hook = scheduleHomeTipsOffer(null, {
      prompt: () => {
        order.push('tips');
        return new Promise((r) => (answerTips = r));
      },
    });
    expect(hook).not.toBeNull();
    scheduleWindowKeysOffer(hook, {
      isMacDesktop: () => true,
      prompt: async () => {
        order.push('window-keys');
        return 'leave';
      },
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(order).toEqual(['tips']);
    answerTips('off');
    await vi.advanceTimersByTimeAsync(2000);
    expect(order).toEqual(['tips', 'window-keys']);
    expect(settings.get('homeTips')).toBe('off');
  });

  it('holds nobody up once it has been answered', () => {
    settings.set('hasSeenTipsOffer', true);
    expect(scheduleHomeTipsOffer(null, { prompt: async () => null })).toBeNull();
  });
});
