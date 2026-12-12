/**
 * Downfile's markers in the two documents: a tint on every item that
 * differs, the differing words inside a changed card, and a bar above
 * each change with its actions. One plugin per pane, both drawing from
 * the same DownfileSession.
 *
 * The plugin in your copy is part of every editor's plugin list and
 * does nothing unless this window has a session. Decorations are
 * rebuilt when the session reports a new comparison and mapped through
 * edits in between.
 */

import { Plugin, PluginKey, type EditorState } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import type { DownfileChange } from './downfile-diff.js';
import type { DownfileSession } from './downfile-session.js';

export interface DownfileActions {
  session: DownfileSession;
  /** Scroll the other pane to this change. */
  reveal(change: DownfileChange, pane: 'from' | 'to'): void;
}

let active: DownfileActions | null = null;
export function setActiveDownfile(a: DownfileActions | null): void {
  active = a;
}
export function activeDownfile(): DownfileActions | null {
  return active;
}

const REBUILD = 'rebuild';
export const downfileToKey = new PluginKey<DecorationSet>('downfile-to');
export const downfileFromKey = new PluginKey<DecorationSet>('downfile-from');

const TITLE: Record<DownfileChange['kind'], string> = {
  added: 'In the canon, not in your copy',
  removed: 'Only in your copy',
  changed: 'Different in the canon',
  format: 'Formatting differs',
  moved: 'In a different place in the canon',
};

function button(label: string, title: string, run: () => void, cls = ''): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `pmd-df-btn ${cls}`.trim();
  b.textContent = label;
  b.title = title;
  // mousedown, so the editor never takes the click as a caret move.
  b.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    run();
  });
  return b;
}

/** The bar above a change: what it is, and what can be done about it. */
function bar(change: DownfileChange, pane: 'from' | 'to', a: DownfileActions): HTMLElement {
  const el = document.createElement('div');
  el.className = `pmd-df-bar pmd-df-bar-${change.kind}`;
  el.contentEditable = 'false';
  const text = document.createElement('button');
  text.type = 'button';
  text.className = 'pmd-df-bar-text';
  const more = change.count > 1 ? ` (+${change.count - 1} more)` : '';
  text.textContent = `${TITLE[change.kind]}: ${change.label}${more}`;
  text.title = pane === 'from' ? 'Show where this goes in your copy' : 'Show this in the canon';
  text.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    a.reveal(change, pane === 'from' ? 'to' : 'from');
  });
  el.appendChild(text);
  const s = a.session;
  const failed = (ok: boolean): void => {
    if (!ok) el.classList.add('pmd-df-bar-failed');
  };
  if (change.kind === 'added') {
    el.appendChild(button('Add to my copy', 'Insert this where the canon has it', () => failed(s.accept(change)), 'pmd-df-btn-primary'));
  } else if (change.kind === 'removed') {
    el.appendChild(button('Remove from my copy', 'Delete this from your copy. Never done by Accept all.', () => failed(s.accept(change)), 'pmd-df-btn-danger'));
  } else if (change.kind === 'changed') {
    el.appendChild(button("Use the canon's", "Replace your version with the canon's (your highlighting on it is lost)", () => failed(s.accept(change)), 'pmd-df-btn-primary'));
    el.appendChild(button('Keep both', "Leave yours and insert the canon's version after it", () => failed(s.accept(change, 'keep-both'))));
  } else if (change.kind === 'format') {
    el.appendChild(button("Use the canon's", "Replace your version with the canon's formatting", () => failed(s.accept(change)), 'pmd-df-btn-primary'));
  } else {
    el.appendChild(button('Move it', 'Move this to where the canon has it', () => failed(s.accept(change)), 'pmd-df-btn-primary'));
  }
  el.appendChild(button('Dismiss', 'Hide this difference until the window closes', () => s.dismiss(change)));
  return el;
}

function widget(pos: number, change: DownfileChange, pane: 'from' | 'to', a: DownfileActions): Decoration {
  return Decoration.widget(pos, () => bar(change, pane, a), {
    side: -1,
    key: `${pane}:${change.key}`,
    ignoreSelection: true,
    stopEvent: () => true,
  });
}

function buildTo(state: EditorState, a: DownfileActions): DecorationSet {
  const { session } = a;
  const diff = session.current();
  const size = state.doc.content.size;
  const decos: Decoration[] = [];
  for (const c of session.visible()) {
    if (c.kind === 'added') {
      const at = c.after === -1 ? 0 : diff.to[c.after]!.end;
      if (at <= size) decos.push(widget(at, c, 'to', a));
      continue;
    }
    const first = diff.to[c.to[0]!];
    if (!first || first.end > size) continue;
    decos.push(widget(first.pos, c, 'to', a));
    for (const i of c.to) {
      const it = diff.to[i]!;
      decos.push(Decoration.node(it.pos, it.end, { class: `pmd-df-item pmd-df-${c.kind}` }));
    }
    const words = session.wordsFor(c);
    if (words) for (const r of words.onlyTo) decos.push(Decoration.inline(r.from, r.to, { class: 'pmd-df-word-to' }));
  }
  return DecorationSet.create(state.doc, decos);
}

function buildFrom(state: EditorState, a: DownfileActions): DecorationSet {
  const { session } = a;
  const diff = session.current();
  const decos: Decoration[] = [];
  for (const c of session.visible()) {
    if (c.kind === 'removed') continue;
    const first = diff.from[c.from[0]!]!;
    // The actions for new material sit on the material itself.
    if (c.kind === 'added') decos.push(widget(first.pos, c, 'from', a));
    for (const i of c.from) {
      const it = diff.from[i]!;
      decos.push(Decoration.node(it.pos, it.end, { class: `pmd-df-item pmd-df-${c.kind}` }));
    }
    const words = session.wordsFor(c);
    if (words) for (const r of words.onlyFrom) decos.push(Decoration.inline(r.from, r.to, { class: 'pmd-df-word-from' }));
  }
  return DecorationSet.create(state.doc, decos);
}

function plugin(key: PluginKey<DecorationSet>, build: (state: EditorState, a: DownfileActions) => DecorationSet): Plugin {
  return new Plugin<DecorationSet>({
    key,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, set, _old, next) {
        if (!active) return DecorationSet.empty;
        if (tr.getMeta(key) === REBUILD) return build(next, active);
        return tr.docChanged ? set.map(tr.mapping, tr.doc) : set;
      },
    },
    props: {
      decorations: (state) => key.getState(state) ?? null,
    },
    view: () => ({
      update(view, prev) {
        // Your copy changed: have the session compare again shortly.
        if (key === downfileToKey && active && prev.doc !== view.state.doc) active.session.noteEdit();
      },
    }),
  });
}

/** In every editor's plugin list; inert outside a Downfile window. */
export function downfileToPlugin(): Plugin {
  return plugin(downfileToKey, buildTo);
}
export function downfileFromPlugin(): Plugin {
  return plugin(downfileFromKey, buildFrom);
}

/** Ask a pane to redraw its markers from the session. */
export function rebuildDownfileMarkers(view: { state: EditorState; dispatch: (tr: EditorState['tr']) => void }, pane: 'from' | 'to'): void {
  view.dispatch(view.state.tr.setMeta(pane === 'to' ? downfileToKey : downfileFromKey, REBUILD));
}
