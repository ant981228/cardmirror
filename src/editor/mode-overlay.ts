/**
 * A drawing layer over one editor view, for marks that follow the
 * pointer or label words: the hover-select lens and span, hat-mode
 * hats. Nothing here touches the document or its DOM, so drawing costs
 * no transaction, no re-render of text and no layout of the page.
 *
 * The layer is a child of the element that holds the editor's content,
 * so it scrolls with the text for free and shares its zoom. Boxes are
 * placed with a transform and animated with the Web Animations API on
 * `transform` and `opacity` only, which the compositor runs without the
 * main thread: a busy frame in the editor does not make a moving box
 * stutter.
 */
import type { EditorView } from 'prosemirror-view';

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const layers = new WeakMap<EditorView, OverlayLayer>();

/** The view's layer, made on first use. */
export function overlayFor(view: EditorView): OverlayLayer {
  let layer = layers.get(view);
  if (!layer || !layer.attached()) {
    layer = new OverlayLayer(view);
    layers.set(view, layer);
  }
  return layer;
}

/** Remove the view's layer, if it has one. */
export function dropOverlay(view: EditorView): void {
  layers.get(view)?.destroy();
  layers.delete(view);
}

let reducedQuery: MediaQueryList | null = null;

/** Whether animation should be skipped: the app's own setting or the
 *  system's. Read on every animated move, so the media query is made
 *  once. */
export function motionReduced(): boolean {
  if (typeof document === 'undefined') return true;
  if (document.documentElement.dataset.motion === 'reduce') return true;
  if (typeof matchMedia !== 'function') return false;
  reducedQuery ??= matchMedia('(prefers-reduced-motion: reduce)');
  return reducedQuery.matches;
}

let geometryEpoch = 0;

/** Say that boxes on screen may have moved. Layers re-read their own
 *  position after this. Scrolls and resizes are noticed here; a caller
 *  that reflows text itself (an edit, a class that changes line
 *  spacing) says so. */
export function geometryChanged(): void {
  geometryEpoch++;
}

let watching = false;
let sizeWatcher: ResizeObserver | null = null;
const reflowListeners = new Set<() => void>();

/**
 * Run `fn` when the box that holds an editor's content changes size:
 * its text has reflowed with no scroll and perhaps no edit (a zoom, a
 * pane made narrower, an image arriving above). Boxes already drawn
 * are then over the wrong text until they are measured again. Editors
 * are watched from the first box drawn in them. Returns the undo.
 */
export function onContentReflow(fn: () => void): () => void {
  reflowListeners.add(fn);
  return () => {
    reflowListeners.delete(fn);
  };
}

function contentResized(): void {
  geometryChanged();
  for (const fn of [...reflowListeners]) fn();
}

/** A layer's remembered position is in window coordinates, so any
 *  scroll or resize anywhere makes it stale. One passive listener for
 *  the whole window covers every layer. */
function watchGeometry(host: HTMLElement, content: HTMLElement): void {
  if (!watching && typeof window !== 'undefined') {
    watching = true;
    window.addEventListener('scroll', geometryChanged, { capture: true, passive: true });
    window.addEventListener('resize', geometryChanged, { passive: true });
  }
  if (typeof ResizeObserver !== 'undefined') {
    sizeWatcher ??= new ResizeObserver(contentResized);
    // Both boxes: a pane's holder keeps the pane's height however long
    // its text is, and the text's own box keeps its size when only the
    // holder is zoomed.
    sizeWatcher.observe(host);
    if (content !== host) sizeWatcher.observe(content);
  }
}

/** How far the measured factor may sit from the reported one and still
 *  be the same zoom: wider than the rounding of a narrow pane's width,
 *  far narrower than a step of zoom. */
const SCALE_AGREES = 0.004;

/**
 * How many client pixels one of a layer's own pixels covers, from the
 * layer's width in both.
 *
 * The measured ratio is right in every browser but only as fine as the
 * local width it is given, and the error it carries is multiplied by a
 * box's distance from the top of the document: a factor out by one part
 * in two thousand puts a box 70px off its word 140,000px down. So where
 * the browser reports the zoom itself (`reported`) and the measurement
 * agrees with it, the reported value is used: it is exact. Where they
 * disagree the measurement stands, since it also sees what the reported
 * zoom does not (a scaled ancestor, an engine whose client rectangles
 * are not multiplied by zoom).
 */
export function layerScale(clientWidth: number, localWidth: number, reported: number | undefined): number {
  const measured = localWidth > 0 && clientWidth > 0 ? clientWidth / localWidth : 0;
  const known = typeof reported === 'number' && Number.isFinite(reported) && reported > 0 ? reported : 0;
  if (!measured) return known || 1;
  if (known && Math.abs(measured - known) <= known * SCALE_AGREES) return known;
  return measured;
}

export class OverlayLayer {
  readonly el: HTMLDivElement;
  private readonly host: HTMLElement;

  constructor(readonly view: EditorView) {
    this.host = view.dom.parentElement ?? view.dom;
    this.el = document.createElement('div');
    this.el.className = 'pmd-mode-layer';
    this.el.setAttribute('aria-hidden', 'true');
    this.host.appendChild(this.el);
    watchGeometry(this.host, view.dom);
  }

  /** False once the pane's DOM was rebuilt around the view. */
  attached(): boolean {
    return this.el.isConnected && this.host.contains(this.view.dom);
  }

  destroy(): void {
    this.el.remove();
    sizeWatcher?.unobserve(this.host);
    sizeWatcher?.unobserve(this.view.dom);
  }

  private cached: { left: number; top: number; scale: number } | null = null;
  private cachedAt = -1;

  /** A frame of reference for turning client coordinates into the
   *  layer's own. Measured once per geometry change (`geometryChanged`),
   *  not per use: between a scroll and the next, the layer has not
   *  moved. */
  frame(): { left: number; top: number; scale: number } {
    if (this.cached && this.cachedAt === geometryEpoch) return this.cached;
    const r = this.el.getBoundingClientRect();
    // The used width keeps its fraction; `offsetWidth` is rounded to a
    // whole pixel.
    const used = typeof getComputedStyle === 'function' ? parseFloat(getComputedStyle(this.el).width) : NaN;
    const local = used > 0 ? used : this.el.offsetWidth;
    const scale = layerScale(r.width, local, (this.el as { currentCSSZoom?: number }).currentCSSZoom);
    this.cached = { left: r.left, top: r.top, scale };
    this.cachedAt = geometryEpoch;
    return this.cached;
  }

  /** A client-coordinate rectangle in layer coordinates. */
  toLocal(f: { left: number; top: number; scale: number }, r: { left: number; top: number; right: number; bottom: number }): Box {
    return {
      left: (r.left - f.left) / f.scale,
      top: (r.top - f.top) / f.scale,
      width: (r.right - r.left) / f.scale,
      height: (r.bottom - r.top) / f.scale,
    };
  }

  /** A box element in the layer. */
  make(className: string): HTMLDivElement {
    const el = document.createElement('div');
    el.className = className;
    this.el.appendChild(el);
    return el;
  }
}

const boxOf = new WeakMap<HTMLElement, Box>();
interface Glide {
  anim: Animation;
  from: Box;
  to: Box;
  ms: number;
}
const glideOf = new WeakMap<HTMLElement, Glide>();

function transformFor(b: Box): string {
  return `translate3d(${b.left}px, ${b.top}px, 0)`;
}

// The glide's easing: fast out of the gate, settling without overshoot.
// The same curve is evaluated here to know where a box is mid-glide,
// which would otherwise mean asking the browser for its computed
// style and forcing a style pass on every retarget.
const EASE = { x1: 0.2, y1: 0.9, x2: 0.25, y2: 1 };
const EASE_CSS = `cubic-bezier(${EASE.x1}, ${EASE.y1}, ${EASE.x2}, ${EASE.y2})`;

function bezier(t: number, p1: number, p2: number): number {
  const u = 1 - t;
  return 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t;
}

/** Eased progress for a linear time fraction, by bisection on the
 *  curve's x. */
function ease(x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    if (bezier(mid, EASE.x1, EASE.x2) < x) lo = mid;
    else hi = mid;
  }
  return bezier((lo + hi) / 2, EASE.y1, EASE.y2);
}

/** Put a box at `to`. With `ms` above zero it glides there from where
 *  it is now, including from the middle of an earlier glide: the box is
 *  given its final geometry at once and the difference is animated away
 *  as a transform, so no frame of the glide needs layout. */
export function placeBox(el: HTMLElement, to: Box, ms = 0): void {
  const prev = boxOf.get(el) ?? null;
  let from: Box | null = null;
  if (ms > 0 && prev && !motionReduced()) {
    from = currentBox(el, prev);
  }
  boxOf.set(el, to);
  const running = glideOf.get(el);
  if (running) {
    running.anim.cancel();
    glideOf.delete(el);
  }
  if (!prev || prev.width !== to.width) el.style.width = `${to.width}px`;
  if (!prev || prev.height !== to.height) el.style.height = `${to.height}px`;
  el.style.transform = transformFor(to);
  if (!from) return;
  if (
    Math.abs(from.left - to.left) < 0.5 &&
    Math.abs(from.top - to.top) < 0.5 &&
    Math.abs(from.width - to.width) < 0.5 &&
    Math.abs(from.height - to.height) < 0.5
  ) {
    return;
  }
  const sx = to.width > 0 ? from.width / to.width : 1;
  const sy = to.height > 0 ? from.height / to.height : 1;
  const anim = el.animate(
    [
      { transform: `translate3d(${from.left}px, ${from.top}px, 0) scale(${sx}, ${sy})` },
      { transform: `${transformFor(to)} scale(1, 1)` },
    ],
    { duration: ms, easing: EASE_CSS },
  );
  glideOf.set(el, { anim, from, to, ms });
}

/** The box as it is drawn this instant: its resting place, or a point
 *  along a glide still running. */
function currentBox(el: HTMLElement, resting: Box): Box {
  const g = glideOf.get(el);
  if (!g) return resting;
  // The animation's own clock, not the wall clock: it is the one the
  // compositor is drawing from, and reading it forces no style pass.
  const t = g.anim.currentTime;
  const x = typeof t === 'number' ? t / g.ms : 1;
  if (x >= 1) return resting;
  const k = ease(x);
  const mix = (a: number, b: number): number => a + (b - a) * k;
  return {
    left: mix(g.from.left, g.to.left),
    top: mix(g.from.top, g.to.top),
    width: mix(g.from.width, g.to.width),
    height: mix(g.from.height, g.to.height),
  };
}

/** Fade and scale a box in from nothing. */
export function popIn(el: HTMLElement, ms = 110): void {
  if (motionReduced()) return;
  el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: 'ease-out' });
}

/** Fade a box out, then remove it. */
export function fadeOutAndRemove(el: HTMLElement, ms = 140): void {
  if (motionReduced() || !el.isConnected) {
    el.remove();
    return;
  }
  const a = el.animate([{ opacity: getComputedStyle(el).opacity }, { opacity: 0 }], { duration: ms, easing: 'ease-in', fill: 'forwards' });
  a.onfinish = () => el.remove();
  a.oncancel = () => el.remove();
}

/** The client rectangles of a document range, one per line of text,
 *  top to bottom. The browser reports a rectangle per inline box, in
 *  the order of the content: a line of small text, larger underlined
 *  text and boxed emphasis comes back as many boxes of different
 *  heights, and a span that wraps reports all of its lines before the
 *  text inside it. So each box is put with the line it overlaps, any of
 *  them and not only the one before it, and a line is everything from
 *  its leftmost box to its rightmost. */
export function lineRects(view: EditorView, from: number, to: number): DOMRect[] {
  if (to <= from) return [];
  let range: Range;
  try {
    const a = view.domAtPos(from, 1);
    const b = view.domAtPos(to, -1);
    range = document.createRange();
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, b.offset);
  } catch {
    return [];
  }
  const lines: { left: number; top: number; right: number; bottom: number }[] = [];
  for (const r of range.getClientRects()) {
    if (r.width < 0.5 || r.height < 1) continue;
    // The line this box is on: the one it shares at least half of the
    // shorter of the two heights with. Lines of text overlap each other
    // by a few pixels at most. The line last added to is nearly always
    // the one, so the search starts there.
    let line: (typeof lines)[number] | null = null;
    for (let i = lines.length - 1; i >= 0; i--) {
      const l = lines[i]!;
      const shared = Math.min(l.bottom, r.bottom) - Math.max(l.top, r.top);
      if (shared > Math.min(l.bottom - l.top, r.height) * 0.5) {
        line = l;
        // Kept last, so the next box finds it first.
        if (i !== lines.length - 1) {
          lines.splice(i, 1);
          lines.push(l);
        }
        break;
      }
    }
    if (!line) {
      lines.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
      continue;
    }
    line.left = Math.min(line.left, r.left);
    line.top = Math.min(line.top, r.top);
    line.right = Math.max(line.right, r.right);
    line.bottom = Math.max(line.bottom, r.bottom);
  }
  lines.sort((a, b) => a.top - b.top || a.left - b.left);
  return lines.map((l) => new DOMRect(l.left, l.top, l.right - l.left, l.bottom - l.top));
}

let probe: Range | null = null;

/** The box of the one character after a document position, read
 *  straight from the DOM. Null where that character is not text (an
 *  image, the end of a block). Far cheaper than a hit test: it asks
 *  about one text node, not the whole page. */
export function charRectAfter(view: EditorView, pos: number): DOMRect | null {
  let at: { node: Node; offset: number };
  try {
    at = view.domAtPos(pos, 1);
  } catch {
    return null;
  }
  let node: Node | null = at.node;
  let offset = at.offset;
  if (node.nodeType !== 3) {
    node = node.childNodes[offset] ?? null;
    offset = 0;
    while (node && node.nodeType === 1) node = node.firstChild;
    if (!node || node.nodeType !== 3) return null;
  }
  const text = node as Text;
  if (offset >= text.length) return null;
  probe ??= document.createRange();
  probe.setStart(text, offset);
  probe.setEnd(text, offset + 1);
  const r = probe.getBoundingClientRect();
  return r.height > 0 ? r : null;
}

/**
 * The document position of the character under a point, searched for
 * inside one textblock by bisection: characters run in reading order,
 * so each probe of one character's box halves the range. About a dozen
 * probes for a long paragraph.
 *
 * Returns null when the search meets something it cannot order (an
 * inline image), or ends without a letter that contains the point or
 * sits right beside it: a line of mixed text sizes can put the point
 * above one letter and inside its neighbour, which sends the search
 * the wrong way. The caller then falls back to a hit test, so a wrong
 * guess is never returned as an answer.
 */
export function posAtPointIn(view: EditorView, from: number, to: number, x: number, y: number): number | null {
  let lo = from;
  let hi = to - 1;
  if (hi < lo) return null;
  let last: DOMRect | null = null;
  let lastPos = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = charRectAfter(view, mid);
    if (!r) return null;
    last = r;
    lastPos = mid;
    if (y < r.top) hi = mid - 1;
    else if (y >= r.bottom) lo = mid + 1;
    else if (x < r.left) hi = mid - 1;
    else if (x >= r.right) lo = mid + 1;
    else return mid;
  }
  // No character was found to contain the point. In a gap between two
  // letters the last probe is the letter beside it, and that is the
  // answer. Anywhere else the last probe says nothing: on a line of
  // mixed sizes the search is sent the wrong way by a small letter whose
  // box the point is above or below (inside a large letter next to it),
  // and ends on some letter far along the line, or on the line before.
  // So the last probe counts only when the point is right beside it;
  // otherwise the caller's hit test decides.
  if (!last) return null;
  const slack = last.height * 0.6;
  if (y < last.top - slack || y > last.bottom + slack) return null;
  const near = Math.max(4, last.width);
  if (x < last.left - near || x > last.right + near) return null;
  return x >= last.right ? Math.min(to, lastPos + 1) : lastPos;
}

/** How long a span's bar takes to reach a new extent. Short enough
 *  that it never trails the pointer by a visible distance. */
const SPAN_MS = 70;

interface SpanLine {
  el: HTMLDivElement;
  box: Box;
}

/**
 * Draws a span of text as one bar per line, standing in for the native
 * selection highlight, which cannot be animated. A bar that already
 * exists glides to its new extent; a line the span has just reached
 * grows from the side the span came from.
 */
export class SpanPainter {
  /** Bars keyed by the line's top in layer coordinates, which is
   *  stable for as long as the text does not reflow. */
  private readonly lines = new Map<number, SpanLine>();
  private layer: OverlayLayer | null = null;
  private drawn: { from: number; to: number; forward: boolean; doc: unknown } | null = null;

  constructor(private readonly className = 'pmd-mode-span') {}

  clear(): void {
    for (const line of this.lines.values()) line.el.remove();
    this.lines.clear();
    this.layer = null;
    this.drawn = null;
  }

  /** The bars' boxes in layer coordinates, top to bottom. */
  boxes(): Box[] {
    return [...this.lines.entries()].sort((a, b) => a[0] - b[0]).map(([, l]) => l.box);
  }

  /** Measure the span and draw it. */
  draw(view: EditorView, from: number, to: number, forward: boolean, animate: boolean): void {
    const layer = overlayFor(view);
    if (this.layer !== layer) {
      this.clear();
      this.layer = layer;
    }
    const rects = lineRects(view, from, to);
    const f = layer.frame();
    const seen = new Set<number>();
    for (const r of rects) {
      const box = layer.toLocal(f, { left: r.left - 1, top: r.top, right: r.right + 1, bottom: r.bottom });
      const key = Math.round(box.top);
      seen.add(key);
      const line = this.lines.get(key);
      if (!line) {
        const el = layer.make(this.className);
        this.lines.set(key, { el, box });
        if (animate) {
          placeBox(el, { left: forward ? box.left : box.left + box.width, top: box.top, width: 0.01, height: box.height });
          placeBox(el, box, SPAN_MS);
        } else {
          placeBox(el, box);
        }
      } else {
        line.box = box;
        placeBox(line.el, box, animate ? SPAN_MS : 0);
      }
    }
    for (const [key, line] of this.lines) {
      if (seen.has(key)) continue;
      this.lines.delete(key);
      if (animate) fadeOutAndRemove(line.el, 60);
      else line.el.remove();
    }
    this.drawn = { from, to, forward, doc: view.state.doc };
  }

  /**
   * Extend the drawn span to a far end on the line it already ends
   * on, from the far word's box alone. Moving along a line is the
   * common case, and here it costs no measurement of the span at all:
   * one bar gets a new edge. False when the far end is on another line
   * or the span turned around, which needs `draw`.
   */
  extendOnLine(
    view: EditorView,
    from: number,
    to: number,
    forward: boolean,
    wordRect: { left: number; top: number; right: number; bottom: number },
  ): boolean {
    const d = this.drawn;
    const layer = this.layer;
    if (!d || !layer || layer.view !== view || d.forward !== forward || d.doc !== view.state.doc) return false;
    // The fixed end must not have moved.
    if (forward ? d.from !== from : d.to !== to) return false;
    const w = layer.toLocal(layer.frame(), wordRect);
    const mid = w.top + w.height / 2;
    let line: SpanLine | null = null;
    let edgeKey = forward ? -Infinity : Infinity;
    for (const [key, l] of this.lines) {
      if (forward ? key > edgeKey : key < edgeKey) {
        edgeKey = key;
        line = l;
      }
    }
    if (!line || mid < line.box.top || mid > line.box.top + line.box.height) return false;
    const b = line.box;
    const next: Box = forward
      ? { left: b.left, top: b.top, width: w.left + w.width + 1 - b.left, height: b.height }
      : { left: w.left - 1, top: b.top, width: b.left + b.width - (w.left - 1), height: b.height };
    if (next.width <= 0) return false;
    line.box = next;
    placeBox(line.el, next, SPAN_MS);
    this.drawn = { ...d, from, to };
    return true;
  }
}

/** Leave a brief mark of a format over the text it was applied to,
 *  where the eyes already are. `tone` picks the mark: `underline`,
 *  `emphasis` or `highlight`. */
export function inkRange(view: EditorView, from: number, to: number, tone: string): void {
  if (motionReduced()) return;
  const layer = overlayFor(view);
  const f = layer.frame();
  for (const r of lineRects(view, from, to)) {
    const el = layer.make(`pmd-mode-ink is-${tone}`);
    placeBox(el, layer.toLocal(f, { left: r.left - 1, top: r.top, right: r.right + 1, bottom: r.bottom }));
    el.addEventListener('animationend', (e) => {
      if (e.target === el) el.remove();
    });
    window.setTimeout(() => el.remove(), 700);
  }
}
