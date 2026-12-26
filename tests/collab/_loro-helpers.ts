/**
 * Shared collab-test plumbing: Loro-bound EditorView peers over the real
 * schema, seed-doc builders, and PM inspection helpers. Prefixed `_` so
 * the vitest glob skips it. jsdom environment required (EditorView).
 */

import { appendFileSync } from 'node:fs';
import { afterAll } from 'vitest';
import { EditorState, type Plugin } from 'prosemirror-state';
import { EditorView, type NodeViewConstructor } from 'prosemirror-view';
import type { Node as PMNode, Mark, MarkType } from 'prosemirror-model';
import { LoroDoc } from 'loro-crdt';
import { LoroSyncPlugin, updateLoroToPmState } from 'loro-prosemirror';
import { schema, newHeadingId } from '../../src/schema/index.js';
import { installRemoteStepBuilder, remoteStepStats } from '../../src/editor/collab/remote-steps.js';

// Every collab test renders partner edits the way a session does.
installRemoteStepBuilder();
// REMOTE_STEP_STATS=<file>: append each worker's exact-vs-fallback counts.
if (process.env['REMOTE_STEP_STATS']) {
  afterAll(() => {
    appendFileSync(process.env['REMOTE_STEP_STATS']!, JSON.stringify(remoteStepStats) + '\n');
  });
}

type SyncDoc = Parameters<typeof LoroSyncPlugin>[0]['doc'];

/** Flush loro-prosemirror's setTimeout(0) init + Loro's microtask events. */
export async function settle(rounds = 3): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export { until } from '../_wait.js';

/** EXPERIMENT (document/view split): with `CM_HEADLESS_PEERS=1` every
 *  collab-test peer is driven WITHOUT an EditorView — a stand-in with
 *  only state, dispatch, the plugins' own `view()` hooks and the few
 *  members tests poke. Running the whole collab suite this way shows
 *  how much of co-editing needs a real window. */
const HEADLESS = process.env['CM_HEADLESS_PEERS'] === '1';

function mkHeadlessView(plugins: Plugin[]): EditorView {
  type PluginView = { update?: (view: EditorView, prev: EditorState) => void; destroy?: () => void };
  const pluginViews: PluginView[] = [];
  let props: { dispatchTransaction?: (tr: import('prosemirror-state').Transaction) => void } = {};
  const view = {
    state: EditorState.create({ schema, plugins }),
    isDestroyed: false,
    composing: false,
    editable: true,
    dom: typeof document !== 'undefined' ? document.createElement('div') : null,
    get props() {
      return props;
    },
    hasFocus: () => false,
    focus: () => {},
    setProps(next: typeof props) {
      props = { ...props, ...next };
    },
    updateState(state: EditorState) {
      const prev = view.state;
      view.state = state;
      for (const pv of pluginViews) pv.update?.(view as unknown as EditorView, prev);
    },
    dispatch(tr: import('prosemirror-state').Transaction) {
      if (props.dispatchTransaction) props.dispatchTransaction.call(view, tr);
      else view.updateState(view.state.apply(tr));
    },
    destroy() {
      view.isDestroyed = true;
      for (const pv of pluginViews) pv.destroy?.();
    },
  };
  for (const plugin of plugins) {
    const make = plugin.spec.view;
    if (make) pluginViews.push(make.call(plugin, view as unknown as EditorView) as PluginView);
  }
  return view as unknown as EditorView;
}

export function mkView(
  plugins: Plugin[],
  nodeViews?: Record<string, NodeViewConstructor>,
): EditorView {
  if (HEADLESS) return mkHeadlessView(plugins);
  const el = document.createElement('div');
  document.body.appendChild(el);
  const state = EditorState.create({ schema, plugins });
  return new EditorView(el, { state, nodeViews });
}

function textStyleConfig() {
  return Object.fromEntries(
    Object.entries(schema.marks).map(([name, type]) => [
      name,
      { expand: type.spec.inclusive !== false ? ('after' as const) : ('none' as const) },
    ]),
  );
}

export interface LoroPeer {
  view: EditorView;
  ldoc: LoroDoc;
  doc(): PMNode;
  exportAll(): Uint8Array;
  import(blob: Uint8Array): void;
  destroy(): void;
}

/** N peers seeded with identical CRDT history (snapshot clone), each
 *  bound to its own EditorView — the bake-off adapter, loro-only.
 *  `extraPlugins` lets a test add per-peer session plugins (undo,
 *  invariant heal) after the sync plugin. */
export async function createLoroPeers(
  seed: PMNode,
  n: number,
  extraPlugins?: (ldoc: LoroDoc) => Plugin[],
  nodeViews?: Record<string, NodeViewConstructor>,
): Promise<LoroPeer[]> {
  const seedDoc = new LoroDoc();
  seedDoc.configTextStyle(textStyleConfig());
  updateLoroToPmState(seedDoc as SyncDoc, new Map(), EditorState.create({ doc: seed }));
  seedDoc.commit();
  const snapshot = seedDoc.export({ mode: 'snapshot' });
  const peers: LoroPeer[] = [];
  for (let i = 0; i < n; i++) {
    const ldoc = new LoroDoc();
    ldoc.import(snapshot);
    const view = mkView(
      [LoroSyncPlugin({ doc: ldoc as SyncDoc }), ...(extraPlugins ? extraPlugins(ldoc) : [])],
      nodeViews,
    );
    peers.push({
      view,
      ldoc,
      doc: () => view.state.doc,
      exportAll: () => {
        ldoc.commit();
        return ldoc.export({ mode: 'update' });
      },
      import: (blob) => {
        ldoc.import(blob);
      },
      destroy: () => view.destroy(),
    });
  }
  await settle();
  return peers;
}

/** A NEW peer joining an existing session from an exported blob.
 *  Unlike `createLoroPeers` — which seeds a FRESH universe with fresh
 *  container ids every call — this boots the peer on the session's own
 *  history. A "joiner" built via createLoroPeers + import merges two
 *  unrelated seeds, and LWW on the root children key picks one
 *  universe wholesale (coin-flipped by random peer ids): a flaky
 *  clobber that can silently discard the session's actual state. */
export async function joinPeerFromBlob(
  blob: Uint8Array,
  extraPlugins?: (ldoc: LoroDoc) => Plugin[],
): Promise<LoroPeer> {
  const ldoc = new LoroDoc();
  ldoc.configTextStyle(textStyleConfig());
  ldoc.import(blob);
  const view = mkView([
    LoroSyncPlugin({ doc: ldoc as SyncDoc }),
    ...(extraPlugins ? extraPlugins(ldoc) : []),
  ]);
  const peer: LoroPeer = {
    view,
    ldoc,
    doc: () => view.state.doc,
    exportAll: () => {
      ldoc.commit();
      return ldoc.export({ mode: 'update' });
    },
    import: (b) => {
      ldoc.import(b);
    },
    destroy: () => view.destroy(),
  };
  await settle();
  return peer;
}

/** Exchange full updates among all peers until quiescent. */
export async function syncAll(peers: LoroPeer[]): Promise<void> {
  for (let round = 0; round < 3; round++) {
    for (const a of peers) {
      for (const b of peers) {
        if (a !== b) b.import(a.exportAll());
      }
    }
    await settle();
  }
}

// --- seed docs ---

export function para(text: string): PMNode {
  return schema.nodes['paragraph']!.create(null, text ? [schema.text(text)] : []);
}

export function cardNode(tagText: string, bodyTexts: string[]): PMNode {
  return schema.nodes['card']!.create(null, [
    schema.nodes['tag']!.create({ id: newHeadingId() }, tagText ? [schema.text(tagText)] : []),
    ...bodyTexts.map((t) =>
      schema.nodes['card_body']!.create(null, t ? [schema.text(t)] : []),
    ),
  ]);
}

export function tableNode(rows: number, cols: number, label = 'c'): PMNode {
  const rowNodes: PMNode[] = [];
  for (let r = 0; r < rows; r++) {
    const cells: PMNode[] = [];
    for (let c = 0; c < cols; c++) {
      cells.push(schema.nodes['table_cell']!.create(null, [para(`${label}${r}${c}`)]));
    }
    rowNodes.push(schema.nodes['table_row']!.create(null, cells));
  }
  return schema.nodes['table']!.create(null, rowNodes);
}

export function docOf(...children: PMNode[]): PMNode {
  return schema.nodes['doc']!.create(null, children);
}

export function simpleDoc(text: string): PMNode {
  return docOf(para(text));
}

export function mixedDoc(): PMNode {
  return docOf(
    para('Resolved: the quick fox jumped over the lazy dog near the riverbank today.'),
    cardNode('Warming causes conflict', [
      'Rising temperatures drive resource scarcity and mass migration across borders.',
    ]),
    tableNode(2, 3),
    para('Second analytic paragraph with more evidence text to edit concurrently here.'),
  );
}

// --- inspection ---

/** Absolute [from, to) of the first occurrence of `text` within a
 *  textblock (searches concatenated block text, so mark-split runs
 *  still match). */
export function findText(d: PMNode, text: string): { from: number; to: number } {
  let result: { from: number; to: number } | null = null;
  d.descendants((node, pos) => {
    if (result) return false;
    if (node.isTextblock) {
      const idx = node.textContent.indexOf(text);
      if (idx >= 0) result = { from: pos + 1 + idx, to: pos + 1 + idx + text.length };
      return false;
    }
    return true;
  });
  if (!result) throw new Error(`findText: "${text}" not found`);
  return result;
}

/** True iff every text position in [from,to) carries the mark (attrs
 *  subset-matched when given). */
export function rangeFullyMarked(
  d: PMNode,
  from: number,
  to: number,
  markType: MarkType,
  attrs?: Record<string, unknown>,
): boolean {
  let ok = true;
  d.nodesBetween(from, to, (node) => {
    if (!node.isText || !ok) return !node.isText;
    const mark = markType.isInSet(node.marks);
    if (!mark) {
      ok = false;
      return false;
    }
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if ((mark.attrs as Record<string, unknown>)[k] !== v) {
          ok = false;
          return false;
        }
      }
    }
    return false;
  });
  return ok;
}

export function docText(d: PMNode): string {
  return d.textBetween(0, d.content.size, '\n', '');
}

export function addMarkOn(view: EditorView, text: string, mark: Mark): void {
  const r = findText(view.state.doc, text);
  view.dispatch(view.state.tr.addMark(r.from, r.to, mark));
}

export function typeAfter(view: EditorView, afterText: string, insert: string): void {
  const r = findText(view.state.doc, afterText);
  view.dispatch(view.state.tr.insertText(insert, r.to));
}

/** Per-table array of per-row effective column widths. */
export function tableShapes(d: PMNode): number[][] {
  const shapes: number[][] = [];
  d.descendants((node) => {
    if (node.type.name !== 'table') return true;
    const rows: number[] = [];
    node.forEach((row) => {
      let w = 0;
      row.forEach((cell) => {
        w += (cell.attrs['colspan'] as number) ?? 1;
      });
      rows.push(w);
    });
    shapes.push(rows);
    return false;
  });
  return shapes;
}
