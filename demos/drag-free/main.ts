/**
 * Standalone demo of the drag-free selection features: hover select,
 * scroll to extend, and hat mode.
 *
 * The page is a minimal editor built from the real modules: the
 * schema, the mouse-selection plugin, the hover-select and hat-mode
 * plugins and controllers, and the real underline, emphasis and
 * highlight commands. Nothing about the features is reimplemented
 * here, so what the demo does is what the app does.
 *
 * Around the editor is a coach: three lessons, each a list of tasks
 * that tick themselves off as they are done, and a "Watch it" button
 * that plays the task with a ghost pointer and synthetic key presses
 * fed to the same listeners real input reaches.
 */
import { EditorState, Plugin, TextSelection, type Transaction } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { history, undo, redo } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import { baseKeymap } from 'prosemirror-commands';
import { schema, newHeadingId } from '../../src/schema/index.js';
import { settings } from '../../src/editor/settings.js';
import { wordSelectionPlugin } from '../../src/editor/word-selection-plugin.js';
import { buildSimilarSelectionPlugin } from '../../src/editor/similar-selection-plugin.js';
import { getRibbonCommand, highlightAcronym } from '../../src/editor/ribbon-commands.js';
import { hoverSelectPlugin, hoverStateOf } from '../../src/editor/hover-select-plugin.js';
import { configureHoverSelect, isHoverSelectArmed, setHoverSelectArmed } from '../../src/editor/hover-select-ui.js';
import { hatModePlugin, hatStateOf } from '../../src/editor/hat-mode-plugin.js';
import { configureHatMode, isHatModeActive, toggleHatMode } from '../../src/editor/hat-mode-ui.js';
import { currentSlots } from '../../src/editor/hover-select-keys.js';
import { chunkHeld } from '../../src/editor/precision-key.js';
import '../../src/editor/style.css';
import './demo.css';

// ─── The sample document ──────────────────────────────────────────

const CARDS: { tag: string; cite: string; body: string[] }[] = [
  {
    tag: 'Arms sales deter invasion by raising the cost of an amphibious assault',
    cite: 'Okafor 26 — senior fellow for defense policy, in a made-up journal written for this demo',
    body: [
      'The central question for policymakers is whether continued transfers of defensive weapons make a war more or less likely. The weight of the evidence suggests that they make it less likely. An amphibious invasion is among the most difficult operations in modern warfare, and every additional anti-ship missile, sea mine and mobile air defense battery raises the number of ships and soldiers that planners would expect to lose in the crossing.',
      'Planners are not reckless. Internal writings repeatedly stress that an assault must be quick and decisive to succeed before outside powers can intervene. Weapons that allow the defender to hold out for weeks rather than days undermine that premise directly. When leaders doubt that a fast victory is possible, they are far more likely to postpone the decision to use force.',
    ],
  },
  {
    tag: 'Nuclear deterrence is not automatic, and nonproliferation depends on it',
    cite: 'Lindqvist 25 — professor of international relations, also invented for this demo',
    body: [
      'Critics respond that arms sales provoke the very conflict they are meant to prevent. But four decades of sales have produced protests and sanctions, not war. Nuclear deterrence fails when it is assumed. This matters for nonproliferation, and the United States knows it: allies who doubt the guarantee look for weapons of their own.',
      'The stability of the last half century was built, not inherited. It rested on forces that could survive a first strike, on communication between rivals, and on the habit of restraint. Each of those can erode quietly, and none of them repairs itself.',
    ],
  },
];

function sampleDoc() {
  const n = schema.nodes;
  return n['doc']!.create(
    null,
    CARDS.map((c) =>
      n['card']!.createChecked(null, [
        n['tag']!.create({ id: newHeadingId() }, schema.text(c.tag)),
        n['cite_paragraph']!.create(null, schema.text(c.cite)),
        ...c.body.map((p) => n['card_body']!.create(null, schema.text(p))),
      ]),
    ),
  );
}

// ─── Page skeleton ────────────────────────────────────────────────

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector(sel) as T;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

document.body.classList.add('demo-body');
const root = el('div', 'demo-root');
root.innerHTML = `
  <header class="demo-header">
    <div class="demo-brand"><strong>CardMirror</strong><span>Selecting and formatting without dragging</span></div>
    <nav class="demo-tabs" role="tablist"></nav>
    <div class="demo-meter" title="How smoothly this page is drawing right now. Frame rate is capped by your display."><span class="demo-meter-fps">–</span><span class="demo-meter-sub">fps</span><span class="demo-meter-worst">–</span><span class="demo-meter-sub">ms longest frame</span></div>
  </header>
  <div class="demo-main">
    <div class="demo-stage"><div class="demo-scroll"><section class="pmd-pane-editor pmd-emphasis-bold pmd-emphasis-box pmd-undertag-italic demo-editor"></section></div></div>
    <aside class="demo-coach"></aside>
  </div>`;
document.body.appendChild(root);
const editorHost = $<HTMLElement>('.demo-editor');
const coach = $<HTMLElement>('.demo-coach');
const tabs = $<HTMLElement>('.demo-tabs');
// Emphasis is drawn as bold in a box, so it cannot be mistaken for
// underline. The app's rule for the box hangs off the root element.
document.documentElement.classList.add('pmd-emphasis-bold', 'pmd-emphasis-box');
editorHost.style.setProperty('--pmd-emphasis-box-size', '1pt');
document.documentElement.style.setProperty('--pmd-emphasis-box-size', '1pt');

// ─── Settings for a browser ───────────────────────────────────────

// The app's defaults, set explicitly so the page does not depend on
// what a browser profile has stored. Hat mode's keys are fixed.
settings.set('hoverSelectPreset', 'homerow');
settings.set('hoverSelectHomeRowStart', 'a');
settings.set('hoverSelectKeyDisplay', true);
settings.set('hoverSelectWheel', 'auto');
settings.set('hoverSelectChunkKey', 'Space');
settings.set('hoverSelectAcronymKey', 'Shift');
settings.set('hoverSelectNudge', true);
settings.set('hoverSelectDwell', false);
settings.set('hoverSelectGrip', 'off');
settings.set('hatModeWheel', 'window');
settings.set('dragFreeTally', false);

// ─── Watching what the user does ──────────────────────────────────

type Listener = (ev: DemoEvent) => void;
type DemoEvent =
  | { type: 'hover-start' }
  | { type: 'hover-extend'; words: number }
  | { type: 'hover-commit'; partial: boolean; rested: boolean }
  | { type: 'hover-stack' }
  | { type: 'hover-nudge' }
  | { type: 'hover-drop' }
  | { type: 'wheel-step'; dir: number; precise: boolean; chunk: boolean }
  | { type: 'wheel-other-side' }
  | { type: 'hat-enter' }
  | { type: 'hat-leave' }
  | { type: 'hat-pick'; words: number }
  | { type: 'hat-commit'; clear: boolean }
  | { type: 'hat-window'; wheel: boolean; back: boolean }
  | { type: 'hat-card' }
  | { type: 'hat-letters' }
  | { type: 'hat-letters-commit' };
const listeners = new Set<Listener>();
const emit = (ev: DemoEvent): void => listeners.forEach((l) => l(ev));

const wordCount = (state: EditorState): number => {
  const s = state.selection;
  const m = state.doc.textBetween(s.from, s.to, ' ').match(/[\p{L}\p{N}'’]+/gu);
  return m ? m.length : 0;
};
const endsOnWordEdges = (state: EditorState, from: number, to: number): boolean => {
  const isWord = (pos: number): boolean => pos > 0 && pos < state.doc.content.size && /[\p{L}\p{N}'’]/u.test(state.doc.textBetween(pos, pos + 1) || ' ');
  const before = from > 0 ? state.doc.textBetween(from - 1, from) : ' ';
  const beforeIsWord = /[\p{L}\p{N}'’]/u.test(before || ' ');
  const lastIn = state.doc.textBetween(Math.max(from, to - 1), to);
  const trimmedTo = lastIn === ' ' ? to - 1 : to;
  return !beforeIsWord && !isWord(trimmedTo);
};

let lastWheelAt = 0;
window.addEventListener('wheel', () => (lastWheelAt = performance.now()), { capture: true, passive: true });
// The last key pressed, and when: it tells a format applied by resting
// from one applied by a key, and Space (clear) from the other formats.
let lastKey = '';
let lastKeyAt = 0;
window.addEventListener(
  'keydown',
  (e) => {
    lastKey = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    lastKeyAt = performance.now();
  },
  true,
);

const watcher = new Plugin({
  view() {
    return {
      update(view, prev) {
        const h = hoverStateOf(view.state);
        const h0 = hoverStateOf(prev);
        if (h.phase === 'pending' && h0.phase !== 'pending') emit({ type: 'hover-start' });
        if (h.phase === 'pending' && h0.phase === 'pending' && h.head !== h0.head) {
          const viaWheel = performance.now() - lastWheelAt < 120;
          if (viaWheel && h.anchor && h.head !== null && h0.head !== null) {
            emit({ type: 'wheel-step', dir: Math.sign(h.head - h0.head), precise: Math.abs(h.head - h0.head) === 1, chunk: chunkHeld() });
            if (h.head < h.anchor.from) emit({ type: 'wheel-other-side' });
          }
          emit({ type: 'hover-extend', words: wordCount(view.state) });
        }
        if (h.phase === 'stacking' && h0.phase === 'pending' && h.lastSpan) {
          emit({
            type: 'hover-commit',
            partial: !endsOnWordEdges(view.state, h.lastSpan.from, h.lastSpan.to),
            rested: performance.now() - lastKeyAt > 250,
          });
        }
        if (h.phase === 'stacking' && h0.phase === 'stacking' && view.state.doc !== prev.doc) {
          emit(performance.now() - lastWheelAt < 120 ? { type: 'hover-nudge' } : { type: 'hover-stack' });
        }
        if (h.phase === 'idle' && h0.phase === 'pending') emit({ type: 'hover-drop' });

        const t = hatStateOf(view.state);
        const t0 = hatStateOf(prev);
        if (t.active && !t0.active) emit({ type: 'hat-enter' });
        if (!t.active && t0.active) emit({ type: 'hat-leave' });
        if (t.phase === 'span' && (t.first !== t0.first || t.far !== t0.far) && t.first && t.far) {
          emit({ type: 'hat-pick', words: wordCount(view.state) });
        }
        if (t.phase === 'committed' && t0.phase === 'span') emit({ type: 'hat-commit', clear: lastKey === ' ' });
        if (t.active && t0.active && t.card && t0.card && t.card.from !== t0.card.from && view.state.doc === prev.doc) emit({ type: 'hat-card' });
        if (t.phase === 'committed' && t0.phase === 'letters') emit({ type: 'hat-letters-commit' });
        if (t.active && t0.active && t.windowStart !== t0.windowStart && t.phase === t0.phase) {
          emit({ type: 'hat-window', wheel: performance.now() - lastWheelAt < 120, back: lastKey === 'p' });
        }
        if (t.phase === 'letters' && t.letters.history.length > 0) emit({ type: 'hat-letters' });
        if (t0.phase === 'letters' && t.phase === 'window' && view.state.doc !== prev.doc) emit({ type: 'hat-letters-commit' });
      },
    };
  },
});

// ─── The editor ───────────────────────────────────────────────────

const view = new EditorView(editorHost, {
  state: EditorState.create({
    doc: sampleDoc(),
    plugins: [
      hoverSelectPlugin(),
      hatModePlugin(),
      keymap({
        'Mod-z': undo,
        'Mod-y': redo,
        'Mod-Shift-z': redo,
        F1: () => {
          setHoverSelectArmed(!isHoverSelectArmed());
          return true;
        },
        'Shift-F1': () => {
          toggleHatMode();
          return true;
        },
      }),
      wordSelectionPlugin,
      keymap(baseKeymap),
      history(),
      buildSimilarSelectionPlugin(() => 11),
      watcher,
    ],
  }),
});

const toastEl = el('div', 'demo-toast');
document.body.appendChild(toastEl);
let toastTimer = 0;
function toast(text: string): void {
  toastEl.textContent = text;
  toastEl.classList.add('is-on');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('is-on'), 2600);
}

configureHoverSelect({
  buildCommand: (id) => getRibbonCommand(id),
  buildAcronymCommand: (format) =>
    format === 'highlight'
      ? highlightAcronym(() => 'yellow', { underlinedOnly: true })
      : getRibbonCommand(format === 'underline' ? 'underlineAcronym' : 'emphasizeAcronym'),
  highlightCss: () => '#ffff00',
  openSettings: () => toast('In CardMirror this opens Settings → Accessibility. Here, use the key choices in the panel on the right.'),
});
configureHatMode({
  buildCommand: (id) => getRibbonCommand(id),
  getView: () => view,
  notify: toast,
  highlightCss: () => '#ffff00',
  openSettings: () => toast('In CardMirror this opens Settings → Accessibility.'),
});

function resetText(): void {
  if (isHatModeActive()) toggleHatMode();
  const tr: Transaction = view.state.tr.replaceWith(0, view.state.doc.content.size, sampleDoc().content);
  view.dispatch(tr);
  $<HTMLElement>('.demo-scroll').scrollTop = 0;
}

// ─── Ghost input, for "Watch it" ──────────────────────────────────

const ghost = el('div', 'demo-ghost');
ghost.innerHTML =
  '<svg width="22" height="26" viewBox="0 0 22 26"><path d="M3 2l15 11.5-7 1.2 4.2 8.3-3 1.5L8 16.2 3 21z" fill="white" stroke="black" stroke-width="1.4" stroke-linejoin="round"/></svg><span class="demo-ghost-key"></span>';
document.body.appendChild(ghost);
const ghostKey = ghost.querySelector('.demo-ghost-key') as HTMLElement;
let playing = false;
let cancelPlay = false;
let gx = 0;
let gy = 0;

// While a playback runs, the real pointer must not fight the ghost.
// Registered before the modes arm, so it runs before their listeners.
for (const type of ['pointermove', 'mousemove', 'wheel'] as const) {
  window.addEventListener(
    type,
    (e) => {
      if (playing && e.isTrusted) e.stopImmediatePropagation();
    },
    { capture: true, passive: type !== 'wheel' },
  );
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
class Cancelled extends Error {}
const check = (): void => {
  if (cancelPlay) throw new Cancelled();
};

function pointOf(text: string, into = 0.5, nth = 0): { x: number; y: number } | null {
  let found: { from: number; to: number } | null = null;
  let n = nth;
  view.state.doc.descendants((node, pos) => {
    if (found || !node.isText || !node.text) return;
    let i = -1;
    while ((i = node.text.indexOf(text, i + 1)) !== -1) {
      if (n-- === 0) {
        found = { from: pos + i, to: pos + i + text.length };
        return;
      }
    }
  });
  const f = found as { from: number; to: number } | null;
  if (!f) return null;
  const a = view.coordsAtPos(f.from);
  const b = view.coordsAtPos(f.to);
  return { x: a.left + (b.left - a.left) * into, y: (a.top + a.bottom) / 2 };
}

function firePointer(x: number, y: number): void {
  gx = x;
  gy = y;
  ghost.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  const target = document.elementFromPoint(x, y) ?? document.body;
  target.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, bubbles: true, pointerType: 'mouse' }));
}

async function glideTo(text: string, ms = 650, into = 0.5, nth = 0): Promise<void> {
  const to = pointOf(text, into, nth);
  if (!to) return;
  const scroller = $<HTMLElement>('.demo-scroll');
  const r = scroller.getBoundingClientRect();
  if (to.y < r.top + 60 || to.y > r.bottom - 190) {
    scroller.scrollBy({ top: to.y - (r.top + r.height / 3) });
    await sleep(60);
    return glideTo(text, ms, into, nth);
  }
  const x0 = gx;
  const y0 = gy;
  const t0 = performance.now();
  await new Promise<void>((resolve, reject) => {
    const step = (now: number): void => {
      if (cancelPlay) return reject(new Cancelled());
      const t = Math.min(1, (now - t0) / ms);
      const k = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      firePointer(x0 + (to.x - x0) * k, y0 + (to.y - y0) * k);
      if (t < 1) requestAnimationFrame(step);
      else resolve();
    };
    requestAnimationFrame(step);
  });
}

const CODES: Record<string, string> = { ',': 'Comma', '.': 'Period', '/': 'Slash', ';': 'Semicolon', ' ': 'Space' };
function keyInit(key: string, shift = false): KeyboardEventInit {
  const code = /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : /^[0-9]$/.test(key) ? `Digit${key}` : (CODES[key] ?? key);
  return { key: shift && key.length === 1 ? key.toUpperCase() : key, code, shiftKey: shift, bubbles: true, cancelable: true };
}

async function tap(key: string, opts: { shift?: boolean; label?: string; hold?: number } = {}): Promise<void> {
  check();
  ghostKey.textContent = opts.label ?? (key === ' ' ? 'Space' : key.length === 1 ? key.toUpperCase() : key);
  ghostKey.classList.add('is-on');
  view.dom.dispatchEvent(new KeyboardEvent('keydown', keyInit(key, opts.shift)));
  await sleep(opts.hold ?? 150);
  view.dom.dispatchEvent(new KeyboardEvent('keyup', keyInit(key, opts.shift)));
  ghostKey.classList.remove('is-on');
  await sleep(260);
}

async function holdKey(key: string, during: () => Promise<void>): Promise<void> {
  check();
  ghostKey.textContent = `${key === ' ' ? 'Space' : key.toUpperCase()} held`;
  ghostKey.classList.add('is-on', 'is-held');
  view.dom.dispatchEvent(new KeyboardEvent('keydown', keyInit(key)));
  try {
    await during();
  } finally {
    view.dom.dispatchEvent(new KeyboardEvent('keyup', keyInit(key)));
    ghostKey.classList.remove('is-on', 'is-held');
  }
  await sleep(200);
}

async function roll(notches: number, gap = 230): Promise<void> {
  const dir = Math.sign(notches);
  for (let i = 0; i < Math.abs(notches); i++) {
    check();
    ghostKey.textContent = dir > 0 ? 'Wheel ↓' : 'Wheel ↑';
    ghostKey.classList.add('is-on');
    const target = document.elementFromPoint(gx, gy) ?? view.dom;
    // `wheelDeltaY` is how a notched wheel identifies itself; browsers
    // take it from the init object though it is not in the typings.
    const init = { deltaY: 100 * dir, wheelDeltaY: -120 * dir, deltaMode: 0, clientX: gx, clientY: gy, bubbles: true, cancelable: true };
    target.dispatchEvent(new WheelEvent('wheel', init as WheelEventInit));
    await sleep(gap);
  }
  ghostKey.classList.remove('is-on');
  await sleep(200);
}

async function play(script: () => Promise<void>): Promise<void> {
  if (playing) {
    cancelPlay = true;
    return;
  }
  playing = true;
  cancelPlay = false;
  document.body.classList.add('demo-playing');
  const r = $<HTMLElement>('.demo-scroll').getBoundingClientRect();
  gx = r.left + r.width * 0.75;
  gy = r.top + r.height * 0.7;
  ghost.style.transform = `translate3d(${gx}px, ${gy}px, 0)`;
  ghost.classList.add('is-on');
  view.focus();
  try {
    await script();
    await sleep(500);
  } catch (e) {
    if (!(e instanceof Cancelled)) throw e;
  } finally {
    playing = false;
    cancelPlay = false;
    ghost.classList.remove('is-on');
    ghostKey.classList.remove('is-on', 'is-held');
    document.body.classList.remove('demo-playing');
    renderCoach();
  }
}

// ─── Lessons ──────────────────────────────────────────────────────

interface Task {
  id: string;
  text: () => string;
  done: (ev: DemoEvent, seen: Set<string>) => boolean;
  watch?: () => Promise<void>;
}
interface Lesson {
  id: string;
  tab: string;
  title: string;
  intro: () => string;
  enter: () => void;
  tasks: Task[];
  footer: () => string;
}

const key = (i: number): string => `<kbd>${currentSlots()[i]?.label ?? '?'}</kbd>`;
const fmt = (i: number): string => (['precision', 'underline', 'emphasis', 'highlight'] as const)[i]!;
const slotKey = (i: number): string => {
  const s = currentSlots()[i]!;
  return s.by === 'code' ? s.label.toLowerCase() : s.value;
};
const HAT_KEYS = `<kbd>K</kbd> underline, <kbd>L</kbd> emphasis, <kbd>;</kbd> highlight`;

function ensureHover(): void {
  if (isHatModeActive()) toggleHatMode();
  if (!isHoverSelectArmed()) setHoverSelectArmed(true);
}

function ensureHat(): void {
  if (isHoverSelectArmed()) setHoverSelectArmed(false);
  if (isHatModeActive()) return;
  // Hat mode enters on the card the cursor is in: put it at the top of
  // the first card's body.
  let pos = 3;
  let found = false;
  view.state.doc.descendants((node, at) => {
    if (!found && node.type.name === 'card_body') {
      pos = at + 1;
      found = true;
    }
    return !found;
  });
  view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos))));
  view.focus();
  toggleHatMode();
}

const LESSONS: Lesson[] = [
  {
    id: 'hover',
    tab: '1 · Hover select',
    title: 'Hover select',
    intro: () =>
      `The pointer only ever <em>hovers</em>. One key press drops the start of a span on the word under the pointer, you glide, and a second key press applies a format from the start to wherever the pointer is. No button is ever held down.` +
      `<div class="demo-keys">${key(1)} ${fmt(1)} · ${key(2)} ${fmt(2)} · ${key(3)} ${fmt(3)} · hold ${key(0)} for exact letters</div>`,
    enter: ensureHover,
    tasks: [
      {
        id: 'start',
        text: () => `Point at any word (no click) and press ${key(1)}, ${key(2)} or ${key(3)}. The word is selected: a span has started, and no format is chosen yet.`,
        done: (ev) => ev.type === 'hover-start',
        watch: async () => {
          await glideTo('amphibious invasion', 650, 0.25);
          await tap(slotKey(3));
          await sleep(500);
          await tap('Escape', { label: 'Esc' });
        },
      },
      {
        id: 'glide',
        text: () => `Glide to a word further along. The span follows a word at a time. Anywhere inside a word is close enough.`,
        done: (ev) => ev.type === 'hover-extend' && ev.words >= 3,
        watch: async () => {
          await glideTo('amphibious invasion', 650, 0.25);
          await tap(slotKey(3));
          await glideTo('modern warfare', 900, 0.8);
          await sleep(400);
          await tap('Escape', { label: 'Esc' });
        },
      },
      {
        id: 'commit',
        text: () => `Press ${key(3)} to highlight it (or ${key(1)} to underline, ${key(2)} to emphasize). The second press decides the format.`,
        done: (ev) => ev.type === 'hover-commit',
        watch: async () => {
          await glideTo('amphibious invasion', 650, 0.25);
          await tap(slotKey(1));
          await glideTo('modern warfare', 900, 0.8);
          await tap(slotKey(3));
        },
      },
      {
        id: 'stack',
        text: () => `Right after applying a format, press a <em>second</em> format key without moving the pointer. It goes on the same words: underline plus highlight without selecting twice.`,
        done: (ev) => ev.type === 'hover-stack',
        watch: async () => {
          await glideTo('quick and decisive', 600, 0.05);
          await tap(slotKey(1));
          await glideTo('quick and decisive', 600, 0.95);
          await tap(slotKey(1));
          await tap(slotKey(3));
        },
      },
      {
        id: 'rest',
        text: () =>
          `Turn on <em>Rest to apply</em> below. Start a span with the key for the format you want, glide to the last word, and hold still: a small ring fills and the format applies with no second key press.`,
        done: (ev) => ev.type === 'hover-commit' && ev.rested,
        watch: async () => {
          const was = settings.get('hoverSelectDwell');
          settings.set('hoverSelectDwell', true);
          try {
            await glideTo('less likely', 650, 0.2, 1);
            await tap(slotKey(1));
            await glideTo('evidence suggests', 800, 0.8);
            await sleep(1100);
          } finally {
            settings.set('hoverSelectDwell', was);
          }
        },
      },
      {
        id: 'drop',
        text: () => `Start a span, then press <kbd>Q</kbd> or <kbd>Esc</kbd>. The span is dropped and the mode stays on. Neither turns the mode off.`,
        done: (ev) => ev.type === 'hover-drop',
        watch: async () => {
          await glideTo('reckless');
          await tap(slotKey(2));
          await glideTo('repeatedly', 600);
          await tap('q');
        },
      },
      {
        id: 'precise',
        text: () => `Hold ${key(0)} and the ends become exact to the letter: the outline becomes a thin bar. Hold it, start a span in the middle of a word, glide a few letters, and apply.`,
        done: (ev) => ev.type === 'hover-commit' && ev.partial,
        watch: async () => {
          await holdKey(slotKey(0), async () => {
            await glideTo('policymakers', 700, 0.0);
            await tap(slotKey(2));
            await glideTo('policymakers', 700, 0.5);
            await tap(slotKey(2));
          });
        },
      },
    ],
    footer: () =>
      `In CardMirror the mode is turned on with <kbd>F1</kbd>. The four keys are home-row letters by default, as here, and letters stop typing while the mode is on; they can be <kbd>F8</kbd>–<kbd>F11</kbd> instead, which keeps typing on and leaves underline, emphasis and highlight where they already are. A format key that has nothing to do (highlight where nothing is underlined, with "Highlight underlined text only" on) says so and leaves the span open.`,
  },
  {
    id: 'wheel',
    tab: '2 · Scroll to extend',
    title: 'Scroll to extend',
    intro: () =>
      `Same mode, different way to move the far end. Once a span is started, leave the pointer parked on the first word and roll the mouse wheel: each notch adds one word. Roll back to take words away.` +
      `<div class="demo-keys">${key(1)} ${key(2)} ${key(3)} start and apply · wheel ↓ adds a word · wheel ↑ takes one back</div>`,
    enter: ensureHover,
    tasks: [
      {
        id: 'roll',
        text: () => `Point at a word, press ${key(3)} to start, then roll the wheel down a few notches without moving the pointer.`,
        done: (ev) => ev.type === 'wheel-step' && ev.dir > 0,
        watch: async () => {
          await glideTo('Nuclear deterrence fails', 700, 0.12);
          await tap(slotKey(3));
          await roll(4);
          await tap('Escape', { label: 'Esc' });
        },
      },
      {
        id: 'back',
        text: () => `Roll back up. The span shrinks a word per notch.`,
        done: (ev) => ev.type === 'wheel-step' && ev.dir < 0,
        watch: async () => {
          await glideTo('Nuclear deterrence fails', 700, 0.12);
          await tap(slotKey(3));
          await roll(4);
          await roll(-2);
          await tap('Escape', { label: 'Esc' });
        },
      },
      {
        id: 'through',
        text: () => `Keep rolling up past the first word. The span turns around and grows the other way; the first word stays in it.`,
        done: (ev) => ev.type === 'wheel-other-side',
        watch: async () => {
          await glideTo('deterrence fails when', 700, 0.2);
          await tap(slotKey(3));
          await roll(2);
          await roll(-4);
          await tap('Escape', { label: 'Esc' });
        },
      },
      {
        id: 'chunk',
        text: () =>
          `Hold <kbd>Space</kbd> and roll: each notch now runs to the end of the phrase (the next comma, full stop, or edge of underlining). Let go to adjust by single words.`,
        done: (ev) => ev.type === 'wheel-step' && ev.chunk,
        watch: async () => {
          await glideTo('It rested on', 700, 0.1);
          await tap(slotKey(1));
          await holdKey(' ', async () => {
            await roll(3, 420);
          });
          await roll(-1);
          await sleep(300);
          await tap('Escape', { label: 'Esc' });
        },
      },
      {
        id: 'apply',
        text: () => `Roll to the length you want and press a format key. With a thumb button that sends the highlight key, the whole thing is one hand: button, roll, button.`,
        done: (ev, seen) => ev.type === 'hover-commit' && seen.has('roll'),
        watch: async () => {
          await glideTo('habit of restraint', 700, 0.1);
          await tap(slotKey(1));
          await roll(2);
          await tap(slotKey(1));
          await tap(slotKey(3));
        },
      },
      {
        id: 'nudge',
        text: () =>
          `Right after a format is applied, and before you move the pointer, roll one notch. The end of the words you just formatted moves with it: forward if the span stopped a word short, back if it took one too many.`,
        done: (ev) => ev.type === 'hover-nudge',
        watch: async () => {
          await glideTo('Each of those', 700, 0.1);
          await tap(slotKey(3));
          await roll(3);
          await tap(slotKey(3));
          await sleep(350);
          await roll(2, 380);
          await roll(-1, 380);
        },
      },
    ],
    footer: () =>
      `The wheel stops at the end of the card, so a fast spin cannot select half a file. A trackpad's two-finger scroll coasts after you let go, so by default only a wheel that clicks in notches moves the span, and a trackpad scrolls the page. <button type="button" class="demo-link" data-act="wheel-on">My wheel isn't moving the span</button>`,
  },
  {
    id: 'hat',
    tab: '3 · Hat mode',
    title: 'Hat mode',
    intro: () =>
      `No pointer at all. A stretch of words in one card gets a one-letter label each, a "hat". The hats are the letters your left hand and right index finger reach; the rest of the right hand formats. Type a hat to pick a word, a second hat to make it a run, then a format key.` +
      `<div class="demo-keys">letters pick words · ${HAT_KEYS} · <kbd>Space</kbd> clear · <kbd>Q</kbd> drop · <kbd>I</kbd> <kbd>O</kbd> or the wheel move the labels</div>`,
    enter: ensureHat,
    tasks: [
      {
        id: 'pick',
        text: () => `Type the letter over any word. That word is picked.`,
        done: (ev) => ev.type === 'hat-pick',
        watch: async () => {
          await tap('f');
          await sleep(500);
          await tap('q');
        },
      },
      {
        id: 'run',
        text: () => `Type the letter over a later word. Now it is a run from the first to that one. Typing another letter moves the end.`,
        done: (ev) => ev.type === 'hat-pick' && ev.words >= 3,
        watch: async () => {
          await tap('d');
          await tap('h');
          await tap('g');
          await sleep(400);
          await tap('q');
        },
      },
      {
        id: 'format',
        text: () => `Press ${HAT_KEYS}. The format is applied and the hats move on to the next words, following your work down the card. Another format key straight after adds to the same words.`,
        done: (ev) => ev.type === 'hat-commit' && !ev.clear,
        watch: async () => {
          await tap('s');
          await tap('j');
          await tap(';');
          await sleep(400);
          await tap('k');
        },
      },
      {
        id: 'clear',
        text: () => `Pick some formatted words again (<kbd>I</kbd> moves the labels back to them) and press <kbd>Space</kbd>: their underlining and emphasis are cleared.`,
        done: (ev) => ev.type === 'hat-commit' && ev.clear,
        watch: async () => {
          await tap('a');
          await tap('d');
          await tap('k');
          await sleep(300);
          await tap('i');
          await tap('a');
          await tap('d');
          await tap(' ');
        },
      },
      {
        id: 'window',
        text: () => `Move the labels with <kbd>O</kbd> (forward) and <kbd>I</kbd> (back), the keys right above K and L, or roll the wheel. Hold one to keep going; with <kbd>Shift</kbd> they move a paragraph at a time. The page follows, so the labels stay in the same place on screen.`,
        done: (ev) => ev.type === 'hat-window',
        watch: async () => {
          await tap('o');
          await sleep(400);
          await tap('o');
          await sleep(400);
          await tap('i');
        },
      },
      {
        id: 'card',
        text: () => `Keep moving forward past the end of the card: the labels carry on into the next card. Clicking in another card moves them there too.`,
        done: (ev) => ev.type === 'hat-card',
        watch: async () => {
          for (let i = 0; i < 14; i++) {
            const before = hatStateOf(view.state).card?.from;
            await tap('o', { hold: 90 });
            if (hatStateOf(view.state).card?.from !== before) break;
          }
        },
      },
      {
        id: 'back',
        text: () => `Press <kbd>P</kbd>: the labels go back to the words you formatted last, in whichever card they are.`,
        done: (ev) => ev.type === 'hat-card' || (ev.type === 'hat-window' && ev.back),
        watch: async () => {
          await tap('a');
          await tap('s');
          await tap('k');
          await tap('o');
          await tap('o');
          await sleep(300);
          await tap('p');
        },
      },
      {
        id: 'letters',
        text: () =>
          `Pick one word and press <kbd>Enter</kbd> to go inside it. Type the letters you want (try the first letter, then <kbd>Shift</kbd> + a later letter for everything in between), press <kbd>Enter</kbd> again to finish, then a format key.`,
        done: (ev) => ev.type === 'hat-letters-commit',
        watch: async () => {
          await tap('a');
          await tap('Enter');
          const st = hatStateOf(view.state);
          const word = st.first ? view.state.doc.textBetween(st.first.from, st.first.to) : 'ab';
          await tap(word[0]!.toLowerCase());
          const through = word[Math.min(3, word.length - 1)]!.toLowerCase();
          await tap(through, { shift: true, label: `⇧ ${through.toUpperCase()}` });
          await sleep(400);
          await tap('Enter');
          await tap('l');
        },
      },
      {
        id: 'leave',
        text: () => `Leave with <kbd>Shift</kbd>+<kbd>F1</kbd> or the × on the bar. <kbd>Q</kbd> and Esc do not leave: they only drop what you have picked, so a reflexive Esc never leaves you typing letters into a card.`,
        done: (ev) => ev.type === 'hat-leave',
      },
    ],
    footer: () =>
      `Your usual format keys (<kbd>F9</kbd>, <kbd>F10</kbd>, <kbd>F11</kbd>, <kbd>F12</kbd> in CardMirror) work in hat mode as well. With the wheel set to scroll the page instead, <kbd>'</kbd> brings the view back to the labels and <kbd>/</kbd> puts the labels on what is on screen. <button type="button" class="demo-link" data-act="hat-enter">Enter hat mode again</button>`,
  },
];

let current = LESSONS[0]!;
const doneTasks = new Map<string, Set<string>>(LESSONS.map((l) => [l.id, new Set<string>()]));

listeners.add((ev) => {
  if (playing) return;
  const seen = doneTasks.get(current.id)!;
  let changed = false;
  for (const t of current.tasks) {
    if (!seen.has(t.id) && t.done(ev, seen)) {
      seen.add(t.id);
      changed = true;
    }
  }
  if (changed) renderCoach();
});

function renderTabs(): void {
  tabs.replaceChildren();
  for (const l of LESSONS) {
    const b = el('button', `demo-tab${l === current ? ' is-on' : ''}`, l.tab);
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.addEventListener('click', () => selectLesson(l));
    tabs.appendChild(b);
  }
}

function renderCoach(): void {
  const seen = doneTasks.get(current.id)!;
  coach.replaceChildren();
  const h = el('h2', '', current.title);
  const intro = el('div', 'demo-intro');
  intro.innerHTML = current.intro();
  const list = el('ol', 'demo-tasks');
  for (const t of current.tasks) {
    const li = el('li', `demo-task${seen.has(t.id) ? ' is-done' : ''}`);
    const body = el('div', 'demo-task-text');
    body.innerHTML = t.text();
    li.appendChild(body);
    if (t.watch) {
      const w = el('button', 'demo-watch', playing ? 'Stop' : 'Watch it');
      w.type = 'button';
      w.addEventListener('mousedown', (e) => e.preventDefault());
      w.addEventListener('click', () => {
        current.enter();
        void play(t.watch!);
        renderCoach();
      });
      li.appendChild(w);
    }
    list.appendChild(li);
  }
  const all = seen.size === current.tasks.length;
  const status = el('div', `demo-status${all ? ' is-all' : ''}`, all ? 'All done. Try the next tab, or keep cutting.' : `${seen.size} of ${current.tasks.length} done. Tasks tick themselves off as you do them.`);
  const options = el('div', 'demo-options');
  if (current.id !== 'hat') {
    const label = el('span', '', 'Keys: ');
    options.appendChild(label);
    for (const [value, text] of [
      ['homerow', 'Home row (A S D F)'],
      ['frow', 'Function keys (F8–F11)'],
    ] as const) {
      const b = el('button', `demo-chip${settings.get('hoverSelectPreset') === value ? ' is-on' : ''}`, text);
      b.type = 'button';
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        settings.set('hoverSelectPreset', value);
        if (value === 'frow') toast('In a browser, F11 may switch to full screen and F5 may reload. In the app the function keys are safe.');
        renderCoach();
      });
      options.appendChild(b);
    }
  }
  const toggle = (text: string, isOn: () => boolean, flip: () => void, note = ''): void => {
    const b = el('button', `demo-chip${isOn() ? ' is-on' : ''}`, text);
    b.type = 'button';
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      flip();
      if (note) toast(note);
      renderCoach();
    });
    options.appendChild(b);
  };
  if (current.id !== 'hat') {
    options.appendChild(el('span', 'demo-options-break'));
    options.appendChild(el('span', '', 'Options: '));
    toggle(
      'Rest to apply',
      () => settings.get('hoverSelectDwell'),
      () => settings.set('hoverSelectDwell', !settings.get('hoverSelectDwell')),
      'Rest to apply: with a span started and its end moved, holding still applies the format of the key that started it.',
    );
    toggle(
      `Steadier outline: ${{ off: 'off', light: 'light', firm: 'firm' }[settings.get('hoverSelectGrip')]}`,
      () => settings.get('hoverSelectGrip') !== 'off',
      () => settings.set('hoverSelectGrip', ({ off: 'light', light: 'firm', firm: 'off' } as const)[settings.get('hoverSelectGrip')]),
      'Steadier outline: the pointer has to go further into the next word before the outline moves to it.',
    );
  } else {
    options.appendChild(el('span', '', 'Wheel: '));
    toggle(
      settings.get('hatModeWheel') === 'window' ? 'moves the labels' : 'scrolls the page',
      () => settings.get('hatModeWheel') === 'window',
      () => settings.set('hatModeWheel', settings.get('hatModeWheel') === 'window' ? 'scroll' : 'window'),
    );
  }
  toggle(
    'Tally',
    () => settings.get('dragFreeTally'),
    () => settings.set('dragFreeTally', !settings.get('dragFreeTally')),
    'Tally: a # button on the key bar shows spans, keys per span and quick undos for this session.',
  );
  const reset = el('button', 'demo-chip', 'Reset the text');
  reset.type = 'button';
  reset.addEventListener('click', () => {
    resetText();
    current.enter();
  });
  options.appendChild(reset);
  const footer = el('div', 'demo-footer');
  footer.innerHTML = current.footer();
  footer.querySelector('[data-act="wheel-on"]')?.addEventListener('click', () => {
    settings.set('hoverSelectWheel', 'on');
    toast('The wheel now always moves the span (more slowly, to tame a trackpad). In the app this is Settings → Accessibility → Mouse wheel moves the end of a span → On.');
  });
  footer.querySelector('[data-act="hat-enter"]')?.addEventListener('click', () => ensureHat());
  coach.append(h, intro, list, status, options, footer);
}

function selectLesson(l: Lesson): void {
  if (playing) cancelPlay = true;
  current = l;
  l.enter();
  renderTabs();
  renderCoach();
}

// ─── The smoothness meter ─────────────────────────────────────────

const fpsEl = $<HTMLElement>('.demo-meter-fps');
const worstEl = $<HTMLElement>('.demo-meter-worst');
{
  let last = 0;
  let frames = 0;
  let worst = 0;
  let windowStart = 0;
  const tick = (now: number): void => {
    if (last) {
      const dt = now - last;
      frames++;
      if (dt > worst) worst = dt;
      if (now - windowStart >= 500) {
        fpsEl.textContent = String(Math.round((frames * 1000) / (now - windowStart)));
        worstEl.textContent = worst.toFixed(1);
        frames = 0;
        worst = 0;
        windowStart = now;
      }
    } else {
      windowStart = now;
    }
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

renderTabs();
renderCoach();
view.focus();
current.enter();
