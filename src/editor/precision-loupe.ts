/**
 * The precision key's magnifier: a strip above the pointer that draws
 * the line being aimed at several times its size, with a caret at the
 * letter edge a key press would take.
 *
 * Each letter is drawn from its own box in the document, enlarged about
 * the aim point, so an edge in the strip is exactly the edge in the
 * text: the strip is a ruler for the hand as much as a picture. With
 * slower aim (hover-select-ui.ts) the far end moves a fraction of the
 * pointer's distance, and the same arithmetic keeps the strip still
 * while the pointer travels along it, one enlarged letter per letter.
 *
 * The line is measured once, when the aim reaches it; after that a
 * frame moves the strip and the caret and reads one position.
 */
import type { EditorView } from 'prosemirror-view';
import { loupeX } from './hover-select-core.js';
import { charRectAfter } from './mode-overlay.js';

/** How far along a line the strip measures on each side of the aim. */
const MAX_CHARS = 220;
const PAD_Y = 8;
const MAX_WIDTH = 620;

interface Line {
  view: EditorView;
  doc: EditorView['state']['doc'];
  stamp: string;
  gain: number;
  from: number;
  to: number;
  /** The line's box on screen when it was measured. */
  left: number;
  top: number;
  bottom: number;
}

interface Look {
  /** Font size in the editor's own pixels. */
  size: number;
  font: string;
  color: string;
  background: string;
}

export interface LoupeAim {
  /** The pointer, and the document x it stands for. */
  ptrX: number;
  aimX: number;
  /** The screen x the strip is centred on. */
  centerX: number;
  /** How many times larger the strip draws the text. */
  gain: number;
  /** The editor's zoom: screen pixels per pixel of its own. */
  scale: number;
  /** Changes when the text may have moved on screen. */
  stamp: string;
  /** The strip stays below this (the top of the pane). */
  minTop: number;
  /** A span open in the text, drawn on the enlarged line as well. */
  span: { from: number; to: number } | null;
}

export class PrecisionLoupe {
  private el: HTMLDivElement | null = null;
  private strip: HTMLDivElement | null = null;
  private caret: HTMLDivElement | null = null;
  private bar: HTMLDivElement | null = null;
  private line: Line | null = null;
  private shown = false;

  /** Half the strip's width on screen. */
  halfWidth(): number {
    return Math.min(MAX_WIDTH, Math.max(240, window.innerWidth - 40)) / 2;
  }

  hide(): void {
    if (!this.shown) return;
    this.shown = false;
    if (this.el) this.el.hidden = true;
  }

  destroy(): void {
    this.el?.remove();
    this.el = null;
    this.strip = null;
    this.caret = null;
    this.bar = null;
    this.line = null;
    this.shown = false;
  }

  /** Draw the line holding `pos` around the aim, with a caret at `pos`. */
  show(view: EditorView, pos: number, aim: LoupeAim): void {
    let c: { left: number; top: number; bottom: number };
    try {
      c = view.coordsAtPos(pos);
    } catch {
      this.hide();
      return;
    }
    const l = this.line;
    const kept =
      !!l &&
      l.view === view &&
      l.doc === view.state.doc &&
      l.stamp === aim.stamp &&
      l.gain === aim.gain &&
      pos >= l.from &&
      pos <= l.to &&
      c.bottom > l.top &&
      c.top < l.bottom;
    const line = kept ? l : this.measure(view, pos, c, aim);
    if (!line || !this.el || !this.strip || !this.caret || !this.bar) {
      this.hide();
      return;
    }
    const g = aim.gain;
    const width = this.halfWidth() * 2;
    const height = (line.bottom - line.top) * g + PAD_Y * 2;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, aim.centerX - width / 2));
    let top = c.top - height - 12;
    if (top < aim.minTop + 4) top = c.bottom + 26;
    const s = this.el.style;
    s.width = `${width}px`;
    s.height = `${height}px`;
    s.transform = `translate3d(${left}px, ${top}px, 0)`;
    this.strip.style.transform = `translate3d(${loupeX(line.left, aim.aimX, aim.ptrX, g) - left}px, ${PAD_Y}px, 0)`;
    const cs = this.caret.style;
    cs.height = `${(c.bottom - c.top) * g}px`;
    cs.transform = `translate3d(${loupeX(c.left, aim.aimX, aim.ptrX, g) - left - 1}px, ${PAD_Y + (c.top - line.top) * g}px, 0)`;
    this.placeSpan(view, line, aim, left);
    if (!this.shown) {
      this.shown = true;
      this.el.hidden = false;
    }
  }

  /** The part of the open span that is on this line, as a bar over the
   *  enlarged letters. */
  private placeSpan(view: EditorView, line: Line, aim: LoupeAim, left: number): void {
    const bar = this.bar;
    if (!bar) return;
    const from = aim.span ? Math.max(aim.span.from, line.from) : 0;
    const to = aim.span ? Math.min(aim.span.to, line.to) : 0;
    let x1 = 0;
    let x2 = 0;
    if (to > from) {
      try {
        x1 = view.coordsAtPos(from, 1).left;
        x2 = view.coordsAtPos(to, -1).left;
      } catch {
        x2 = x1;
      }
    }
    if (x2 <= x1) {
      bar.hidden = true;
      return;
    }
    const g = aim.gain;
    bar.hidden = false;
    bar.style.width = `${(x2 - x1) * g}px`;
    bar.style.height = `${(line.bottom - line.top) * g}px`;
    bar.style.transform = `translate3d(${loupeX(x1, aim.aimX, aim.ptrX, g) - left}px, ${PAD_Y}px, 0)`;
  }

  private ensure(): void {
    if (this.el?.isConnected) return;
    this.el?.remove();
    const el = document.createElement('div');
    el.className = 'pmd-precision-loupe';
    el.setAttribute('aria-hidden', 'true');
    el.hidden = true;
    const strip = document.createElement('div');
    strip.className = 'pmd-precision-loupe-strip';
    const caret = document.createElement('div');
    caret.className = 'pmd-precision-loupe-caret';
    const bar = document.createElement('div');
    bar.className = 'pmd-precision-loupe-span';
    bar.hidden = true;
    // Over the letters and their highlight, as the span's bar is over
    // the text: it is see-through, and has to show on highlighted words.
    el.append(strip, bar, caret);
    document.body.appendChild(el);
    this.el = el;
    this.strip = strip;
    this.caret = caret;
    this.bar = bar;
    this.shown = false;
  }

  /** Read the boxes of the letters on the line through `pos` and draw
   *  them enlarged. Null when there is no text there to draw. */
  private measure(view: EditorView, pos: number, c: { top: number; bottom: number }, aim: LoupeAim): Line | null {
    this.line = null;
    const doc = view.state.doc;
    if (pos < 0 || pos > doc.content.size) return null;
    const $pos = doc.resolve(pos);
    if (!$pos.parent.isTextblock) return null;
    const start = $pos.start();
    const end = $pos.end();
    const onLine = (r: DOMRect): boolean => {
      const overlap = Math.min(r.bottom, c.bottom) - Math.max(r.top, c.top);
      return overlap > Math.min(r.height, c.bottom - c.top) * 0.5;
    };
    const chars: { pos: number; rect: DOMRect }[] = [];
    for (let p = pos, n = 0; p < end && n < MAX_CHARS; p++, n++) {
      const r = charRectAfter(view, p);
      if (!r || !onLine(r)) break;
      chars.push({ pos: p, rect: r });
    }
    for (let p = pos - 1, n = 0; p >= start && n < MAX_CHARS; p--, n++) {
      const r = charRectAfter(view, p);
      if (!r || !onLine(r)) break;
      chars.unshift({ pos: p, rect: r });
    }
    if (chars.length === 0) return null;
    this.ensure();
    const strip = this.strip;
    if (!strip) return null;
    let left = Infinity;
    let right = -Infinity;
    let top = Infinity;
    let bottom = -Infinity;
    for (const ch of chars) {
      left = Math.min(left, ch.rect.left);
      right = Math.max(right, ch.rect.right);
      top = Math.min(top, ch.rect.top);
      bottom = Math.max(bottom, ch.rect.bottom);
    }
    const g = aim.gain;
    const looks = new Map<Element, Look | null>();
    // Underlines and boxes belong to the elements that draw them, not to
    // letters: an underline runs through the spaces between words, and a
    // box goes round a whole run. They are drawn from those elements'
    // own boxes on this line.
    const drawn = new Set<Element>();
    const lettered = chars.map((ch) => ({ ...ch, look: lookAt(view, ch.pos, looks, drawn) }));
    const marks: { rect: DOMRect; first: boolean; last: boolean; cs: CSSStyleDeclaration }[] = [];
    for (const el of drawn) {
      const cs = getComputedStyle(el);
      const rects = el.getClientRects();
      for (let i = 0; i < rects.length; i++) {
        const r = rects[i]!;
        if (r.width <= 0 || !onLine(r) || r.right < left - 1 || r.left > right + 1) continue;
        marks.push({ rect: r, first: i === 0, last: i === rects.length - 1, cs });
        top = Math.min(top, r.top);
        bottom = Math.max(bottom, r.bottom);
      }
    }
    const frag = document.createDocumentFragment();
    for (const ch of lettered) {
      const el = document.createElement('span');
      const text = doc.textBetween(ch.pos, ch.pos + 1);
      if (text.trim() !== '') el.textContent = text;
      const st = el.style;
      st.left = `${(ch.rect.left - left) * g}px`;
      st.top = `${(ch.rect.top - top) * g}px`;
      // A hair wider than its box, so neighbouring backgrounds meet.
      st.width = `${ch.rect.width * g + 0.5}px`;
      st.height = `${ch.rect.height * g}px`;
      st.lineHeight = `${ch.rect.height * g}px`;
      if (ch.look) {
        st.font = ch.look.font;
        st.fontSize = `${ch.look.size * aim.scale * g}px`;
        st.color = ch.look.color;
        if (ch.look.background) st.background = ch.look.background;
      }
      frag.appendChild(el);
    }
    for (const m of marks) {
      // Kept to the stretch of line that was measured.
      const x1 = Math.max(m.rect.left, left);
      const x2 = Math.min(m.rect.right, right);
      if (x2 <= x1) continue;
      const k = aim.scale * g;
      const bt = parseFloat(m.cs.borderTopWidth) || 0;
      const bb = parseFloat(m.cs.borderBottomWidth) || 0;
      const bl = m.first && x1 === m.rect.left ? parseFloat(m.cs.borderLeftWidth) || 0 : 0;
      const br = m.last && x2 === m.rect.right ? parseFloat(m.cs.borderRightWidth) || 0 : 0;
      if (bt + bb + bl + br > 0) {
        const box = document.createElement('i');
        box.className = 'pmd-precision-loupe-box';
        const st = box.style;
        st.left = `${(x1 - left) * g}px`;
        st.top = `${(m.rect.top - top) * g}px`;
        st.width = `${(x2 - x1) * g}px`;
        st.height = `${m.rect.height * g}px`;
        st.borderStyle = 'solid';
        st.borderColor = m.cs.borderTopColor;
        st.borderWidth = `${bt * k}px ${br * k}px ${bb * k}px ${bl * k}px`;
        frag.appendChild(box);
      }
      if (m.cs.textDecorationLine.includes('underline')) {
        const size = parseFloat(m.cs.fontSize) || 16;
        // The text's own box inside any border, and its baseline in it.
        const inTop = m.rect.top + (bt + (parseFloat(m.cs.paddingTop) || 0)) * aim.scale;
        const inBottom = m.rect.bottom - (bb + (parseFloat(m.cs.paddingBottom) || 0)) * aim.scale;
        const baseline = inTop + (inBottom - inTop) * ascentShare(m.cs);
        const set = parseFloat(m.cs.textDecorationThickness);
        const thick = (set > 0 ? set : Math.max(1, size * UNDERLINE_THICK)) * k;
        const line = document.createElement('i');
        line.className = 'pmd-precision-loupe-underline';
        const st = line.style;
        st.left = `${(x1 - left) * g}px`;
        st.top = `${(baseline + size * UNDERLINE_DROP * aim.scale - top) * g}px`;
        st.width = `${(x2 - x1) * g}px`;
        st.height = `${thick}px`;
        st.background = m.cs.textDecorationColor;
        frag.appendChild(line);
      }
    }
    strip.replaceChildren(frag);
    // The paper the text sits on, so its own colours read as they do there.
    if (this.el) this.el.style.background = paperOf(view);
    this.line = {
      view,
      doc,
      stamp: aim.stamp,
      gain: g,
      from: chars[0]!.pos,
      to: chars[chars.length - 1]!.pos + 1,
      left,
      top,
      bottom,
    };
    return this.line;
  }
}

function paperOf(view: EditorView): string {
  for (let e: Element | null = view.dom; e; e = e.parentElement) {
    const bg = getComputedStyle(e).backgroundColor;
    if (bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg;
  }
  return '';
}

/** Where an underline sits and how thick it is when the style leaves
 *  both to the font, as shares of the font size: the usual figures for
 *  a text face. */
const UNDERLINE_DROP = 0.08;
const UNDERLINE_THICK = 0.055;

let ruler: CanvasRenderingContext2D | null | undefined;
const ascents = new Map<string, number>();

/** How far down a font's own box its baseline is, as a share of the
 *  box's height. */
function ascentShare(cs: CSSStyleDeclaration): number {
  const font = `${cs.fontStyle} ${cs.fontWeight} 100px ${cs.fontFamily}`;
  const known = ascents.get(font);
  if (known !== undefined) return known;
  let share = 0.8;
  if (ruler === undefined) ruler = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
  if (ruler) {
    ruler.font = font;
    const m = ruler.measureText('x');
    const up = m.fontBoundingBoxAscent;
    const down = m.fontBoundingBoxDescent;
    if (up > 0 && down >= 0) share = up / (up + down);
  }
  ascents.set(font, share);
  return share;
}

/** How the letter after `pos` is drawn: its font and colours, read from
 *  the element it sits in and remembered per element. Elements round it
 *  that draw an underline or a border are added to `drawn`. */
function lookAt(view: EditorView, pos: number, cache: Map<Element, Look | null>, drawn: Set<Element>): Look | null {
  let node: Node | null;
  try {
    node = view.domAtPos(pos, 1).node;
  } catch {
    return null;
  }
  const el = node.nodeType === 3 ? node.parentElement : (node as Element);
  if (!el) return null;
  const known = cache.get(el);
  if (known !== undefined) return known;
  const cs = getComputedStyle(el);
  const size = parseFloat(cs.fontSize);
  let background = '';
  // Marks nest a few elements deep; the block they sit in ends the walk.
  for (let e: Element | null = el, depth = 0; e && e !== view.dom && depth < 6; e = e.parentElement, depth++) {
    const s = e === el ? cs : getComputedStyle(e);
    if (!s.display.startsWith('inline')) break;
    if (s.textDecorationLine.includes('underline') || parseFloat(s.borderTopWidth) > 0 || parseFloat(s.borderLeftWidth) > 0) drawn.add(e);
    if (!background && s.backgroundColor !== 'rgba(0, 0, 0, 0)' && s.backgroundColor !== 'transparent') background = s.backgroundColor;
  }
  const look: Look = {
    size: size > 0 ? size : 16,
    // The size here is a placeholder: each letter is given its own.
    font: `${cs.fontStyle} ${cs.fontWeight} 16px ${cs.fontFamily}`,
    color: cs.color,
    background,
  };
  cache.set(el, look);
  return look;
}
