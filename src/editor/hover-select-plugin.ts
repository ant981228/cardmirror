/**
 * Hover select: the per-view state of a span being placed.
 *
 * A pending span is the real selection; this plugin holds what the
 * selection alone cannot say: where the anchor is and whether it is a
 * word or an exact point, where the far end was last put (the wheel
 * steps from there), the selection to go back to on Esc, and the span
 * last formatted, so a second format key can apply to it again. The
 * anchor and far end are kept with that span, so the wheel can move
 * its end after the format has been applied.
 *
 * Every position is mapped through every transaction. A hover span can
 * stay pending for a minute while a co-editor types above it, which a
 * mouse drag never does.
 *
 * Whether the mode is armed is not here. It is one flag for the whole
 * window (`hover-select-ui.ts`), like Morph mode's, so that rebuilding
 * a pane's plugins does not disarm it.
 */
import { Plugin, PluginKey, type EditorState, type Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { headOnAnchor, spanFor, type HoverAnchor } from './hover-select-core.js';
import { tallyTransaction } from './mode-stats.js';

export type HoverPhase = 'idle' | 'pending' | 'stacking';

export interface HoverSelectState {
  phase: HoverPhase;
  anchor: HoverAnchor | null;
  /** The far end's position. On the anchor itself until it moves. */
  head: number | null;
  /** The selection before the first press, restored on Esc. */
  before: { anchor: number; head: number } | null;
  /** The span last formatted, while a second format may still stack. */
  lastSpan: { from: number; to: number } | null;
  /** Set for one state when the pending span was dropped because its
   *  anchor text was deleted, so the mode can say so. */
  lostAnchor: boolean;
}

export type HoverMeta =
  | { type: 'start'; anchor: HoverAnchor; head: number; before: { anchor: number; head: number } }
  | { type: 'head'; head: number }
  | { type: 'commit'; span: { from: number; to: number }; ends?: { anchor: HoverAnchor; head: number } }
  | { type: 'idle' };

export const hoverSelectKey = new PluginKey<HoverSelectState>('hoverSelect');

const IDLE: HoverSelectState = {
  phase: 'idle',
  anchor: null,
  head: null,
  before: null,
  lastSpan: null,
  lostAnchor: false,
};

export function hoverStateOf(state: EditorState): HoverSelectState {
  return hoverSelectKey.getState(state) ?? IDLE;
}

/** Tag a transaction as this mode's own. */
export function withHoverMeta(tr: Transaction, meta: HoverMeta): Transaction {
  return tr.setMeta(hoverSelectKey, meta);
}

/** The next state. Exported for tests. */
export function applyHoverState(tr: Transaction, prev: HoverSelectState): HoverSelectState {
  const meta = tr.getMeta(hoverSelectKey) as HoverMeta | undefined;
  if (meta) {
    switch (meta.type) {
      case 'start':
        return { phase: 'pending', anchor: meta.anchor, head: meta.head, before: meta.before, lastSpan: null, lostAnchor: false };
      case 'head':
        return prev.phase === 'pending' ? { ...prev, head: meta.head, lostAnchor: false } : prev;
      case 'commit': {
        // The ends the span was placed with ride along while formats
        // stack; a commit that does not name them keeps the ones held.
        const ends = meta.ends ?? (prev.phase === 'stacking' && prev.anchor && prev.head !== null ? { anchor: prev.anchor, head: prev.head } : null);
        return {
          phase: 'stacking',
          anchor: ends ? mapAnchor(tr, ends.anchor).anchor : null,
          head: ends ? tr.mapping.map(ends.head, headSide(ends.anchor, ends.head)) : null,
          before: null,
          // The span was measured before the command ran.
          lastSpan: { from: tr.mapping.map(meta.span.from, 1), to: tr.mapping.map(meta.span.to, -1) },
          lostAnchor: false,
        };
      }
      case 'idle':
        return IDLE;
    }
  }
  if (prev.phase === 'idle') return prev.lostAnchor ? IDLE : prev;

  let next = prev;
  if (tr.docChanged) {
    if (prev.phase === 'stacking' && prev.lastSpan) {
      const from = tr.mapping.map(prev.lastSpan.from, 1);
      const to = tr.mapping.map(prev.lastSpan.to, -1);
      if (to <= from) {
        next = IDLE;
      } else {
        const m = prev.anchor ? mapAnchor(tr, prev.anchor) : null;
        const keep = !!m && !m.lost && prev.head !== null;
        next = {
          ...prev,
          lastSpan: { from, to },
          anchor: keep ? m!.anchor : null,
          head: keep ? tr.mapping.map(prev.head!, headSide(prev.anchor!, prev.head!)) : null,
        };
      }
    } else if (prev.phase === 'pending' && prev.anchor) {
      const a = prev.anchor;
      const { anchor, lost } = mapAnchor(tr, a);
      if (lost) return { ...IDLE, lostAnchor: true };
      const before = prev.before
        ? { anchor: tr.mapping.map(prev.before.anchor), head: tr.mapping.map(prev.before.head) }
        : null;
      const mappedHead = prev.head === null ? null : tr.mapping.map(prev.head, headSide(a, prev.head));
      next = { ...prev, anchor, head: mappedHead, before };
    }
  }
  // A selection this mode did not set ends the pending span: a click,
  // an arrow key, a command. A transaction that leaves the selection
  // where the span says it is (a co-editor's edit, mapped) does not.
  if (next.phase === 'pending' && tr.selectionSet && next.anchor && next.head !== null) {
    const want = spanFor(next.anchor, next.head);
    const sel = tr.selection;
    if (sel.anchor !== want.anchor || sel.head !== want.head) return IDLE;
  }
  return next;
}

/** An anchor carried through an edit, and whether its text went. */
function mapAnchor(tr: Transaction, a: HoverAnchor): { anchor: HoverAnchor; lost: boolean } {
  const point = tr.mapping.mapResult(a.point, 1);
  if (a.exact) {
    // An exact anchor has no text of its own to lose; it is lost only
    // when the text on both sides of it went.
    return {
      anchor: { from: point.pos, to: point.pos, point: point.pos, exact: true },
      lost: point.deletedBefore && point.deletedAfter,
    };
  }
  const from = tr.mapping.map(a.from, 1);
  const to = tr.mapping.map(a.to, -1);
  return { anchor: { from, to, point: Math.max(from, Math.min(to, point.pos)), exact: false }, lost: to <= from };
}

/** Which way a far end leans when text is inserted exactly at it: it
 *  stays on the span's side. */
function headSide(a: HoverAnchor, head: number): 1 | -1 {
  if (headOnAnchor(a, head)) return 1;
  return head > a.to ? -1 : 1;
}

/** What the mode's controller is told about each view. */
export interface HoverViewHooks {
  attach(view: EditorView): void;
  update(view: EditorView, prev: EditorState): void;
  detach(view: EditorView): void;
}

let hooks: HoverViewHooks | null = null;

export function setHoverViewHooks(h: HoverViewHooks): void {
  hooks = h;
}

export function hoverSelectPlugin(): Plugin<HoverSelectState> {
  return new Plugin<HoverSelectState>({
    key: hoverSelectKey,
    state: {
      init: () => IDLE,
      apply(tr, prev) {
        tallyTransaction(tr, Date.now());
        return applyHoverState(tr, prev);
      },
    },
    view(view) {
      hooks?.attach(view);
      return {
        update(v, prev) {
          hooks?.update(v, prev);
        },
        destroy() {
          hooks?.detach(view);
        },
      };
    },
  });
}
