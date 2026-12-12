/**
 * The Downfile window: a regular single-document editor holding your
 * copy on the right, and the canon file, read-only with its own
 * outline, on the left. A bar under the ribbon names both files, counts
 * the differences, steps through them, and accepts them in bulk. The
 * two panes scroll independently; clicking a difference's bar brings
 * the same spot into view in the other.
 *
 * Everything an editor window can do to a document still works on your
 * copy here. What is switched off is its standing as an ordinary
 * window: it cannot be the speech document, take part in a co-editing
 * session, open other files, or hand content to other windows (see
 * downfile-flag.ts and the guards in index.ts).
 */

import type { EditorView } from 'prosemirror-view';
import type { Node as PMNode } from 'prosemirror-model';
import { getElectronHost } from '../host/index.js';
import { parseNative } from '../../native/index.js';
import { maybeDecryptForOpen } from '../open-encrypted.js';
import { mountVersionPreview } from '../version-history.js';
import { showToast } from '../toast.js';
import { alertDialog } from '../text-prompt.js';
import { BULK_KINDS, DownfileSession } from './downfile-session.js';
import type { DownfileChange, DownfileChangeKind } from './downfile-diff.js';
import { downfileFromPlugin, rebuildDownfileMarkers, setActiveDownfile } from './downfile-plugin.js';
import { markNavList } from './downfile-nav.js';

export interface DownfileWindowInfo {
  fromPath: string;
  fromName: string;
}

export interface DownfileWindowDeps {
  /** The editor holding your copy. */
  getView: () => EditorView | null;
  /** The name of your copy's file, for the bar. */
  toName: () => string;
}

async function readCanon(info: DownfileWindowInfo): Promise<PMNode> {
  const electron = getElectronHost();
  const file = electron ? await electron.readFileAtPath(info.fromPath) : null;
  if (!file) throw new Error(`“${info.fromName}” could not be read. It may have been moved or deleted.`);
  const bytes = await maybeDecryptForOpen(file.bytes, file.name);
  const isDocx = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!isDocx) return parseNative(bytes).doc;
  const { fromDocxFull } = await import('../../import/index.js');
  return (await fromDocxFull(bytes)).doc;
}

/** Scroll a view's document so the node at `pos` is in sight. */
function scrollToPos(view: EditorView, pos: number): void {
  const at = Math.max(0, Math.min(pos, view.state.doc.content.size));
  let el: Element | null = null;
  try {
    const dom = view.nodeDOM(at) ?? view.domAtPos(at).node;
    el = dom instanceof Element ? dom : (dom as Node).parentElement;
  } catch {
    el = null;
  }
  el?.scrollIntoView({ block: 'center', behavior: 'auto' });
  el?.classList.add('pmd-df-flash');
  window.setTimeout(() => el?.classList.remove('pmd-df-flash'), 900);
}

const KIND_LABEL: Record<DownfileChangeKind, [string, string]> = {
  added: ['new', 'new'],
  changed: ['changed', 'changed'],
  moved: ['moved', 'moved'],
  format: ['formatting', 'formatting'],
  removed: ['only in your copy', 'only in your copy'],
};

export async function startDownfileWindow(info: DownfileWindowInfo, deps: DownfileWindowDeps): Promise<void> {
  document.documentElement.classList.add('pmd-downfile');
  let canon: PMNode;
  try {
    canon = await readCanon(info);
  } catch (err) {
    document.documentElement.classList.remove('pmd-downfile');
    void alertDialog(`Downfile could not open the canon file. ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  // ── Layout: bar, then the canon pane on the left. Your copy's editor
  // and outline are moved to the right half by CSS. ──
  const barEl = document.createElement('div');
  barEl.className = 'pmd-df-toolbar';
  const pane = document.createElement('div');
  pane.className = 'pmd-df-from-pane';
  document.body.append(barEl, pane);

  const session = new DownfileSession(canon, deps.getView);
  const fromView = mountVersionPreview(pane, canon, { plugins: [downfileFromPlugin()] });

  const reveal = (change: DownfileChange, where: 'from' | 'to'): void => {
    const diff = session.current();
    if (where === 'from') {
      const i = change.from[0];
      if (i !== undefined) scrollToPos(fromView, diff.from[i]!.pos);
      else showToast('This is only in your copy; the canon has nothing to show.');
      return;
    }
    const view = deps.getView();
    if (!view) return;
    const j = change.to[0];
    const pos = j !== undefined ? diff.to[j]!.pos : change.after === -1 ? 0 : diff.to[change.after]!.pos;
    scrollToPos(view, pos);
  };
  setActiveDownfile({ session, reveal });

  // ── The bar ──
  const names = document.createElement('div');
  names.className = 'pmd-df-names';
  const fromName = document.createElement('span');
  fromName.className = 'pmd-df-name';
  fromName.textContent = `Downfile from: ${info.fromName}`;
  fromName.title = `${info.fromPath} (the canon; read-only)`;
  const toName = document.createElement('span');
  toName.className = 'pmd-df-name pmd-df-name-to';
  names.append(fromName, toName);

  // The color code, behind an "i" at the far left of the bar.
  const legendBtn = document.createElement('button');
  legendBtn.type = 'button';
  legendBtn.className = 'pmd-df-legend-btn';
  legendBtn.textContent = 'i';
  legendBtn.title = 'What the colors mean';
  legendBtn.setAttribute('aria-label', 'What the colors mean');
  legendBtn.setAttribute('aria-expanded', 'false');
  const legend = document.createElement('div');
  legend.className = 'pmd-df-legend';
  legend.hidden = true;
  const LEGEND: [DownfileChangeKind, string, string][] = [
    ['added', 'Green', 'In the canon, not in your copy.'],
    ['changed', 'Amber', 'The same card with different words. The differing words are marked on both sides.'],
    ['moved', 'Blue', 'The same item, in a different place.'],
    ['format', 'Violet', 'The same words with different formatting. Shown only with Formatting ticked.'],
    ['removed', 'Red', 'Only in your copy. Never removed by Accept.'],
  ];
  for (const [kind, name, meaning] of LEGEND) {
    const row = document.createElement('div');
    row.className = 'pmd-df-legend-row';
    const swatch = document.createElement('span');
    swatch.className = `pmd-df-legend-swatch pmd-df-nav-dot-${kind}`;
    const text = document.createElement('span');
    const strong = document.createElement('strong');
    strong.textContent = `${name}. `;
    text.append(strong, document.createTextNode(meaning));
    row.append(swatch, text);
    legend.appendChild(row);
  }
  const legendNote = document.createElement('div');
  legendNote.className = 'pmd-df-legend-note';
  legendNote.textContent =
    'The same colors mark the rows of both outlines. A count beside a heading is how many differences its section holds.';
  legend.appendChild(legendNote);
  const setLegend = (open: boolean): void => {
    legend.hidden = !open;
    legendBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  legendBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setLegend(legend.hidden);
  });
  document.addEventListener('mousedown', (e) => {
    if (!legend.hidden && !legend.contains(e.target as Node) && e.target !== legendBtn) setLegend(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !legend.hidden) setLegend(false);
  });

  const summary = document.createElement('span');
  summary.className = 'pmd-df-summary';

  const mk = (label: string, title: string, run: () => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pmd-df-tool';
    b.textContent = label;
    b.title = title;
    b.addEventListener('click', run);
    return b;
  };
  let cursor = -1;
  const step = (by: 1 | -1): void => {
    const list = session.visible();
    if (list.length === 0) return;
    cursor = (cursor + by + list.length) % list.length;
    const c = list[cursor]!;
    if (c.from.length) reveal(c, 'from');
    reveal(c, 'to');
  };
  const prev = mk('◀ Previous', 'Go to the previous difference', () => step(-1));
  const next = mk('Next ▶', 'Go to the next difference', () => step(1));

  const acceptSel = document.createElement('select');
  acceptSel.className = 'pmd-df-tool pmd-df-accept';
  acceptSel.title = 'Apply many differences at once. What is only in your copy is never removed this way.';
  const options: [string, string][] = [
    ['', 'Accept…'],
    ['added', 'Add everything new'],
    ['changed', "Use the canon's for everything changed"],
    ['moved', 'Move everything that moved'],
    ['format', "Use the canon's formatting everywhere"],
    ['all', 'All of the above'],
    ['section', 'All of the above, in the section at my cursor'],
  ];
  for (const [value, label] of options) {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    acceptSel.appendChild(o);
  }
  /** The canon's range for the section holding the cursor in your copy. */
  const sectionAtCursor = (): { from: number; to: number } | null => {
    const view = deps.getView();
    if (!view) return null;
    const diff = session.current();
    const head = view.state.selection.from;
    let mine = -1;
    diff.to.forEach((it, i) => {
      if (it.pos <= head) mine = i;
    });
    let at = -1;
    for (let i = mine; i >= 0 && at === -1; i--) at = diff.partnerOfTo[i]!;
    if (at === -1) return null;
    let start = at;
    while (start > 0 && diff.from[start]!.level > 3) start--;
    const level = diff.from[start]!.level;
    let end = start + 1;
    while (end < diff.from.length && diff.from[end]!.level > Math.min(level, 3)) end++;
    return { from: diff.from[start]!.pos, to: end < diff.from.length ? diff.from[end]!.pos : canon.content.size + 1 };
  };
  acceptSel.addEventListener('change', () => {
    const choice = acceptSel.value;
    acceptSel.value = '';
    if (!choice) return;
    const kinds: readonly DownfileChangeKind[] =
      choice === 'all' || choice === 'section'
        ? BULK_KINDS.filter((k) => k !== 'format' || session.formattingShown())
        : [choice as DownfileChangeKind];
    if (choice === 'format' && !session.formattingShown()) {
      showToast('Turn on "Formatting" first to see what would change.');
      return;
    }
    const range = choice === 'section' ? sectionAtCursor() : undefined;
    if (choice === 'section' && !range) {
      showToast('Put the cursor in a section the canon also has.');
      return;
    }
    const n = session.acceptAll(kinds, range ?? undefined);
    showToast(n === 0 ? 'Nothing to accept there.' : `Accepted ${n} ${n === 1 ? 'difference' : 'differences'}. Undo steps back through them.`);
  });

  const check = (label: string, title: string, initial: boolean, onChange: (on: boolean) => void): HTMLLabelElement => {
    const wrap = document.createElement('label');
    wrap.className = 'pmd-df-check';
    wrap.title = title;
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = initial;
    box.addEventListener('change', () => onChange(box.checked));
    wrap.append(box, document.createTextNode(` ${label}`));
    return wrap;
  };
  const formatBox = check('Formatting', 'Also show cards whose words match but whose highlighting, underlining or sizes differ', false, (on) =>
    session.setFormattingShown(on),
  );

  const tools = document.createElement('div');
  tools.className = 'pmd-df-tools';
  tools.append(summary, prev, next, acceptSel, formatBox);
  barEl.append(legendBtn, legend, names, tools);

  // The two outlines carry the same colors as the documents.
  const fromList = pane.querySelector<HTMLElement>('.pmd-nav-list');
  const toList = document.querySelector<HTMLElement>('#nav-panel .pmd-nav-list');
  const navMarkers = [
    fromList ? markNavList(fromList, session, 'from') : null,
    toList ? markNavList(toList, session, 'to') : null,
  ];

  const redraw = (): void => {
    toName.textContent = `Downfile to: ${deps.toName() || 'Untitled'}`;
    const counts = session.counts();
    const parts = (['added', 'changed', 'moved', 'format', 'removed'] as const)
      .filter((k) => counts[k] > 0)
      .map((k) => `${counts[k]} ${KIND_LABEL[k][0]}`);
    summary.textContent = parts.length ? parts.join(' · ') : 'No differences';
    const none = session.visible().length === 0;
    prev.disabled = none;
    next.disabled = none;
    const view = deps.getView();
    if (view) rebuildDownfileMarkers(view, 'to');
    rebuildDownfileMarkers(fromView, 'from');
    for (const m of navMarkers) m?.refresh();
  };
  session.subscribe(redraw);
  redraw();
}
