/**
 * The on-screen key display for the armed modes: a row of key caps,
 * each showing a physical key and what it will do if pressed now. It
 * is how the modes explain themselves to someone who has never used
 * them, and it can be hidden once the keys are in the fingers.
 *
 * The display never takes focus, and the pointer passes through all of
 * it except its small buttons (settings, and the way out of the mode).
 * It sits at the bottom of the pane, and moves up to clear the pill
 * trays in the pane's bottom corners (Send, Receive and the rest)
 * whenever it is wide enough to reach them. While it is shown, the
 * document under it is given that much more room at its end, so the
 * last lines can be scrolled clear of it. With the caps turned off in Settings it shrinks to the mode's
 * name and those buttons, so an armed mode is never invisible. It owns
 * the polite live region through which the modes announce state
 * changes to screen readers.
 *
 * It is rebuilt only when its content changes: a model identical to
 * the one on screen costs a string comparison and no DOM work, so the
 * modes can call `update` freely.
 */
import { motionReduced } from './mode-overlay.js';

export interface KeyCapModel {
  /** The physical key, as printed on it. */
  key: string;
  /** What pressing it does now. */
  action: string;
  /** `lit` for a held or active key, `dim` for one that would do
   *  nothing now, `done` for a format just applied. */
  state?: 'normal' | 'lit' | 'dim' | 'done';
  /** A CSS color shown as a swatch on the cap (the highlight color). */
  swatch?: string | null;
  /** Which family of format the cap stands for; styles its accent. */
  tone?: 'precision' | 'underline' | 'emphasis' | 'highlight' | 'plain';
  /** The format this key applies, drawn on the key's own letter: an
   *  underline, a box, or the highlight color. Set whatever the action
   *  currently says, so a key that reads "Start" still shows what a
   *  second press of it would do. */
  format?: 'underline' | 'emphasis' | 'highlight';
  /** The highlight color for a `highlight` key, as CSS. Null when the
   *  pen is set to no highlight. */
  formatColor?: string | null;
}

export interface KeyDisplayModel {
  /** Short mode name shown at the left of the row. */
  title: string;
  /** A word or two beside the title, such as "Typing off". */
  note?: string;
  caps: KeyCapModel[];
  /** An extra chip after the caps, such as "Wheel: 1 word". */
  chip?: string;
  /** A line under the caps: what to do next. */
  hint?: string;
}

export interface KeyDisplayActions {
  /** Leave the mode. The display's close button calls this. */
  onClose: () => void;
  closeLabel: string;
  /** Open the mode's settings. Omitted, there is no settings button. */
  onSettings?: () => void;
  settingsLabel?: string;
  /** Rows for the tally panel, read each time it is shown. Omitted,
   *  there is no tally button. */
  tally?: () => { label: string; hover: string; hat: string }[];
}

const PRESS_MS = 150;
/** The pill trays in the bottom corners of the editor area. */
const TRAYS = '.pmd-pill-tray, .pmd-pill-tray-right';
/** Clear space kept between the display and a pill, and between the
 *  display and the bottom of its pane. */
const PILL_GAP = 8;
const PANE_GAP = 14;
/** Clear space between the last line of the document, scrolled all the
 *  way up, and the top of the display. */
const RUNWAY_GAP = 12;
/** On the editor element while the display is over its pane; the style
 *  sheet turns `--pmd-keydisplay-runway` into bottom padding. */
const RUNWAY_CLASS = 'pmd-keydisplay-over';
/** How long a flashed message replaces the hint line. */
const FLASH_MS = 2400;

export class ModeKeyDisplay {
  private readonly root: HTMLDivElement;
  private readonly titleEl: HTMLSpanElement;
  private readonly noteEl: HTMLSpanElement;
  private readonly capsEl: HTMLDivElement;
  private readonly chipEl: HTMLSpanElement;
  private readonly hintEl: HTMLDivElement;
  private readonly live: HTMLDivElement;
  private capEls: HTMLDivElement[] = [];
  private signature = '';
  private pressTimers: (number | undefined)[] = [];
  private host: HTMLElement | null = null;
  private observer: ResizeObserver | null = null;
  private visible = false;
  private hint = '';
  private flashTimer = 0;
  private tallyBtn: HTMLButtonElement | null = null;
  private tallyPanel: HTMLDivElement | null = null;
  private readonly tallyRows: KeyDisplayActions['tally'];

  constructor(extraClass: string, actions: KeyDisplayActions) {
    this.root = document.createElement('div');
    this.root.className = `pmd-keydisplay ${extraClass}`.trim();
    this.root.hidden = true;
    const row = document.createElement('div');
    row.className = 'pmd-keydisplay-row';
    const name = document.createElement('div');
    name.className = 'pmd-keydisplay-name';
    this.titleEl = document.createElement('span');
    this.titleEl.className = 'pmd-keydisplay-title';
    this.noteEl = document.createElement('span');
    this.noteEl.className = 'pmd-keydisplay-note';
    name.append(this.titleEl, this.noteEl);
    this.capsEl = document.createElement('div');
    this.capsEl.className = 'pmd-keydisplay-caps';
    this.capsEl.setAttribute('aria-hidden', 'true');
    this.chipEl = document.createElement('span');
    this.chipEl.className = 'pmd-keydisplay-chip';
    const buttons = document.createElement('div');
    buttons.className = 'pmd-keydisplay-buttons';
    this.tallyRows = actions.tally;
    const button = (text: string, label: string, run: () => void): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.title = label;
      b.setAttribute('aria-label', label);
      // The editor must keep its focus and its selection.
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', run);
      buttons.appendChild(b);
      return b;
    };
    if (actions.tally) {
      this.tallyBtn = button('#', 'Show the tally for this session', () => this.toggleTally());
      this.tallyBtn.hidden = true;
    }
    if (actions.onSettings) button('⚙', actions.settingsLabel ?? 'Settings', actions.onSettings);
    button('✕', actions.closeLabel, actions.onClose);
    row.append(name, this.capsEl, this.chipEl, buttons);
    this.hintEl = document.createElement('div');
    this.hintEl.className = 'pmd-keydisplay-hint';
    this.root.append(row, this.hintEl);
    this.live = document.createElement('div');
    this.live.className = 'pmd-keydisplay-live';
    this.live.setAttribute('aria-live', 'polite');
    this.live.setAttribute('role', 'status');
    document.body.append(this.root, this.live);
  }

  /** Dock the display at the bottom of `host` (a pane's scroll area).
   *  It follows the host's size and position. `content` is the editor
   *  element inside it, which gets the room to scroll its end clear. */
  dock(host: HTMLElement | null, content: HTMLElement | null = null): void {
    if (host === this.host && content === this.content) return;
    this.observer?.disconnect();
    this.observer = null;
    this.clearRunway();
    this.host = host;
    this.content = content;
    if (!host) return;
    if (typeof ResizeObserver !== 'undefined') {
      // The pane and the display itself (its caps change) decide where
      // it can sit; so do the pills, which `watchTrays` follows.
      this.observer = new ResizeObserver(() => this.reposition());
      this.observer.observe(host);
      this.observer.observe(this.root);
    }
    this.reposition();
  }

  private trayWatch: MutationObserver | null = null;
  private watched = new Set<Element>();
  private trayFrame = 0;

  /**
   * Follow the pill trays for as long as the display is shown. A tray
   * is made the first time a pill is needed, is moved by inline styles
   * when the layout changes, and its pills show and hide by attribute,
   * none of which a size observer sees. The trays are small and change
   * rarely, so watching their subtrees costs nothing while the user
   * works; the document's own mutations are not watched.
   */
  private watchTrays(on: boolean): void {
    this.trayWatch?.disconnect();
    this.trayWatch = null;
    this.watched.clear();
    cancelAnimationFrame(this.trayFrame);
    this.trayFrame = 0;
    if (!on || typeof MutationObserver === 'undefined') return;
    const watch = new MutationObserver(() => {
      this.adoptTrays();
      if (this.trayFrame === 0) {
        this.trayFrame = requestAnimationFrame(() => {
          this.trayFrame = 0;
          this.reposition();
        });
      }
    });
    this.trayWatch = watch;
    // New trays are appended to the body, or to a pane's own element.
    watch.observe(document.body, { childList: true });
    this.adoptTrays();
  }

  private adoptTrays(): void {
    if (!this.trayWatch) return;
    for (const tray of document.querySelectorAll(TRAYS)) {
      if (this.watched.has(tray)) continue;
      this.watched.add(tray);
      this.trayWatch.observe(tray, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
    }
  }

  private reposition(): void {
    if (!this.host || !this.visible) return;
    const r = this.host.getBoundingClientRect();
    const centre = Math.round(r.left + r.width / 2);
    this.root.style.left = `${centre}px`;
    this.root.style.maxWidth = `${Math.max(240, Math.round(r.width - 24))}px`;
    let bottom = Math.max(0, Math.round(window.innerHeight - r.bottom)) + PANE_GAP;
    // Where the display would sit, against every pill on screen: one
    // it would cover lifts it to just above that pill.
    const width = this.root.offsetWidth;
    const height = this.root.offsetHeight;
    const left = centre - width / 2 - PILL_GAP;
    const right = centre + width / 2 + PILL_GAP;
    for (const tray of document.querySelectorAll(TRAYS)) {
      for (const pill of tray.children) {
        const p = pill.getBoundingClientRect();
        if (p.width === 0 || p.height === 0) continue;
        if (p.right <= left || p.left >= right) continue;
        const top = window.innerHeight - bottom - height;
        if (p.bottom <= top - PILL_GAP || p.top >= window.innerHeight - bottom + PILL_GAP) continue;
        bottom = Math.max(bottom, Math.round(window.innerHeight - p.top) + PILL_GAP);
      }
    }
    this.root.style.bottom = `${bottom}px`;
    this.setRunway(r.bottom - (window.innerHeight - bottom - height) + RUNWAY_GAP);
  }

  private content: HTMLElement | null = null;

  /** Whether the display is docked over this editor element. */
  isOver(content: HTMLElement): boolean {
    return this.content === content;
  }

  /**
   * Give the document room to scroll its last lines above the display:
   * `px` is how much of the bottom of the pane the display covers, in
   * screen pixels. The editor may be zoomed, and padding inside it is
   * in its own pixels, so the figure is divided by the zoom.
   */
  private setRunway(px: number): void {
    const el = this.content;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const scale = el.offsetWidth > 0 && box.width > 0 ? box.width / el.offsetWidth : 1;
    const value = `${Math.max(0, Math.ceil(px / scale))}px`;
    if (el.style.getPropertyValue('--pmd-keydisplay-runway') !== value) el.style.setProperty('--pmd-keydisplay-runway', value);
    el.classList.add(RUNWAY_CLASS);
  }

  private clearRunway(): void {
    const el = this.content;
    if (!el) return;
    el.classList.remove(RUNWAY_CLASS);
    el.style.removeProperty('--pmd-keydisplay-runway');
  }

  show(on: boolean): void {
    if (this.visible === on) return;
    this.visible = on;
    this.root.hidden = !on;
    if (on) window.addEventListener('resize', this.onWindowResize, { passive: true });
    else window.removeEventListener('resize', this.onWindowResize);
    if (!on) this.clearRunway();
    this.watchTrays(on);
    if (on) {
      this.reposition();
      if (!motionReduced()) {
        this.root.animate(
          [
            { opacity: 0, transform: 'translate(-50%, 8px)' },
            { opacity: 1, transform: 'translate(-50%, 0)' },
          ],
          { duration: 160, easing: 'cubic-bezier(0.2, 0.9, 0.25, 1)' },
        );
      }
    }
  }

  update(model: KeyDisplayModel): void {
    const sig = JSON.stringify(model);
    if (sig === this.signature) return;
    this.signature = sig;
    this.titleEl.textContent = model.title;
    this.noteEl.textContent = model.note ?? '';
    while (this.capEls.length > model.caps.length) this.capEls.pop()!.remove();
    model.caps.forEach((cap, i) => {
      let el = this.capEls[i];
      if (!el) {
        el = document.createElement('div');
        el.className = 'pmd-keycap';
        const key = document.createElement('kbd');
        key.className = 'pmd-keycap-key';
        // The letter is its own element so that a format can be drawn
        // on it without touching the cap around it.
        const glyph = document.createElement('span');
        glyph.className = 'pmd-keycap-glyph';
        key.appendChild(glyph);
        const action = document.createElement('span');
        action.className = 'pmd-keycap-action';
        el.append(key, action);
        this.capsEl.appendChild(el);
        this.capEls[i] = el;
      }
      const key = el.firstElementChild!.firstElementChild as HTMLElement;
      const action = el.lastElementChild as HTMLElement;
      if (key.textContent !== cap.key) key.textContent = cap.key;
      el.dataset.format = cap.format ?? '';
      if (cap.format === 'highlight' && cap.formatColor) el.style.setProperty('--pmd-keycap-ink', cap.formatColor);
      else el.style.removeProperty('--pmd-keycap-ink');
      el.classList.toggle('has-ink', cap.format === 'highlight' && !!cap.formatColor);
      if (action.textContent !== cap.action) action.textContent = cap.action;
      el.dataset.state = cap.state ?? 'normal';
      el.dataset.tone = cap.tone ?? 'plain';
      if (cap.swatch) el.style.setProperty('--pmd-keycap-swatch', cap.swatch);
      else el.style.removeProperty('--pmd-keycap-swatch');
      el.classList.toggle('has-swatch', !!cap.swatch);
    });
    this.chipEl.textContent = model.chip ?? '';
    this.chipEl.hidden = !model.chip;
    this.hint = model.hint ?? '';
    if (this.flashTimer === 0) this.showHint();
    if (this.tallyPanel && !this.tallyPanel.hidden) this.fillTally();
  }

  private onWindowResize = (): void => this.reposition();

  private showHint(): void {
    this.hintEl.classList.remove('is-flash');
    this.hintEl.textContent = this.hint;
    this.hintEl.hidden = !this.hint;
  }

  /** Put a short message where the hint is, for a moment: why a key
   *  did nothing, or what a format actually touched. It is also
   *  announced. */
  flash(text: string): void {
    window.clearTimeout(this.flashTimer);
    this.hintEl.textContent = text;
    this.hintEl.hidden = false;
    this.hintEl.classList.add('is-flash');
    this.flashTimer = window.setTimeout(() => {
      this.flashTimer = 0;
      this.showHint();
    }, FLASH_MS);
    this.announce(text);
  }

  /** Show or hide the tally button (the "Keep a tally" setting). */
  setTallyVisible(on: boolean): void {
    if (!this.tallyBtn) return;
    this.tallyBtn.hidden = !on;
    if (!on && this.tallyPanel) this.tallyPanel.hidden = true;
  }

  private toggleTally(): void {
    if (!this.tallyPanel) {
      this.tallyPanel = document.createElement('div');
      this.tallyPanel.className = 'pmd-keydisplay-tally';
      this.tallyPanel.hidden = true;
      this.root.insertBefore(this.tallyPanel, this.root.firstChild);
    }
    this.tallyPanel.hidden = !this.tallyPanel.hidden;
    if (!this.tallyPanel.hidden) this.fillTally();
  }

  private fillTally(): void {
    const panel = this.tallyPanel;
    if (!panel || !this.tallyRows) return;
    const table = document.createElement('table');
    const head = table.createTHead().insertRow();
    for (const t of ['This session', 'Hover select', 'Hat mode']) {
      const th = document.createElement('th');
      th.textContent = t;
      head.appendChild(th);
    }
    const body = table.createTBody();
    for (const r of this.tallyRows()) {
      const row = body.insertRow();
      row.insertCell().textContent = r.label;
      row.insertCell().textContent = r.hover;
      row.insertCell().textContent = r.hat;
    }
    panel.replaceChildren(table);
  }

  /** Show or hide the caps, leaving the mode's name and buttons. */
  setCapsVisible(on: boolean): void {
    this.root.classList.toggle('is-compact', !on);
  }

  /** A swallowed key: nudge the name, so it is clear where it went. */
  nudge(): void {
    if (motionReduced()) return;
    this.titleEl.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.12)' }, { transform: 'scale(1)' }], {
      duration: 170,
      easing: 'ease-out',
    });
  }

  /** Show cap `index` as pressed for a moment. */
  press(index: number): void {
    const el = this.capEls[index];
    if (!el) return;
    el.classList.add('is-pressed');
    window.clearTimeout(this.pressTimers[index]);
    this.pressTimers[index] = window.setTimeout(() => el.classList.remove('is-pressed'), PRESS_MS);
  }

  /** A short shake: the key just pressed did nothing here. */
  refuse(): void {
    if (motionReduced()) return;
    this.root.animate(
      [
        { transform: 'translate(-50%, 0)' },
        { transform: 'translate(calc(-50% - 5px), 0)' },
        { transform: 'translate(calc(-50% + 4px), 0)' },
        { transform: 'translate(-50%, 0)' },
      ],
      { duration: 180, easing: 'ease-out' },
    );
  }

  /** Say something to a screen reader, politely. */
  announce(text: string): void {
    // Changing the text is what triggers the announcement; the same
    // text twice in a row needs clearing first.
    this.live.textContent = '';
    this.live.textContent = text;
  }

  destroy(): void {
    window.clearTimeout(this.flashTimer);
    window.removeEventListener('resize', this.onWindowResize);
    this.watchTrays(false);
    this.clearRunway();
    this.observer?.disconnect();
    for (const t of this.pressTimers) window.clearTimeout(t);
    this.root.remove();
    this.live.remove();
  }
}
