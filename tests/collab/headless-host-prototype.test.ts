/**
 * PROTOTYPE — can the co-editing engine run with NO window?
 * (Document/view split, step two; see
 * tests/editor/doc-view-split-prototype.test.ts for the first half.)
 *
 * This file runs in vitest's default NODE environment on purpose: there
 * is no `document`, no `window`, no EditorView. The co-editing binding
 * (loro-prosemirror's sync and undo plugins, our undo guard and heal
 * plugins) is driven by a stand-in that has only what the binding
 * touches: `state`, `dispatch`, `isDestroyed`, and the plugins' own
 * `view()` hooks.
 *
 * Questions:
 *   1. Does a headless peer converge with another peer?
 *   2. Does it converge with a peer that HAS a real window? (see the
 *      jsdom twin: headless-host-vs-window.test.ts)
 *   3. Can a headless host with the document plugins serve follower
 *      views while a partner edits — everyone identical?
 *   4. Does session undo work with no window?
 */
import { describe, expect, it } from 'vitest';
import { EditorState, Plugin, Selection, type Transaction } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { Step } from 'prosemirror-transform';
import { LoroDoc, UndoManager } from 'loro-crdt';
import { LoroSyncPlugin, LoroUndoPlugin, updateLoroToPmState, undo as loroUndo, redo as loroRedo } from 'loro-prosemirror';
import { schema, newHeadingId } from '../../src/schema/index.js';
import { installRemoteStepBuilder } from '../../src/editor/collab/remote-steps.js';
import { collabInvariantHealPlugin } from '../../src/editor/collab/collab-invariants.js';
import { containerIntegrityPlugin } from '../../src/editor/container-integrity-plugin.js';
import { absorbPlugin } from '../../src/editor/absorb-plugin.js';
import { citeClassifierPlugin } from '../../src/editor/cite-classifier-plugin.js';
import { namedStyleNormalizerPlugin } from '../../src/editor/named-style-normalizer-plugin.js';
import { headingIdGuardPlugin } from '../../src/editor/heading-id-guard.js';

installRemoteStepBuilder();

type SyncDoc = Parameters<typeof LoroSyncPlugin>[0]['doc'];
const n = schema.nodes;

async function settle(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 0));
}

function textStyleConfig() {
  return Object.fromEntries(
    Object.entries(schema.marks).map(([name, type]) => [
      name,
      { expand: type.spec.inclusive !== false ? ('after' as const) : ('none' as const) },
    ]),
  );
}

/** What a plugin sees in place of an EditorView. */
class HeadlessView {
  state: EditorState;
  isDestroyed = false;
  private readonly pluginViews: Array<{ update?: (view: never, prev: EditorState) => void; destroy?: () => void }> = [];
  /** Called after every applied transaction. */
  onApplied: ((trs: readonly Transaction[], state: EditorState) => void) | null = null;

  constructor(plugins: Plugin[], doc?: PMNode) {
    this.state = EditorState.create({ schema, ...(doc ? { doc } : {}), plugins });
    for (const plugin of plugins) {
      const make = plugin.spec.view;
      if (make) this.pluginViews.push(make.call(plugin, this as never) as never);
    }
  }
  dispatch = (tr: Transaction): void => {
    const prev = this.state;
    const { state, transactions } = this.state.applyTransaction(tr);
    this.state = state;
    for (const pv of this.pluginViews) pv.update?.(this as never, prev);
    this.onApplied?.(transactions, state);
  };
  destroy(): void {
    this.isDestroyed = true;
    for (const pv of this.pluginViews) pv.destroy?.();
  }
}

interface Peer {
  view: HeadlessView;
  ldoc: LoroDoc;
  undo: UndoManager;
  doc(): PMNode;
  exportAll(): Uint8Array;
  import(blob: Uint8Array): void;
}

function snapshotOf(seed: PMNode): Uint8Array {
  const seedDoc = new LoroDoc();
  seedDoc.configTextStyle(textStyleConfig());
  updateLoroToPmState(seedDoc as SyncDoc, new Map(), EditorState.create({ doc: seed }));
  seedDoc.commit();
  return seedDoc.export({ mode: 'snapshot' });
}

/** A co-editing peer with no window. `documentPlugins` adds the
 *  editor's content normalizers, as a document host would run. */
async function headlessPeer(snapshot: Uint8Array, documentPlugins = false): Promise<Peer> {
  const ldoc = new LoroDoc();
  ldoc.import(snapshot);
  const undo = new UndoManager(ldoc, {});
  const view = new HeadlessView([
    LoroSyncPlugin({ doc: ldoc as SyncDoc }),
    LoroUndoPlugin({ doc: ldoc as SyncDoc, undoManager: undo }),
    collabInvariantHealPlugin(),
    ...(documentPlugins
      ? [containerIntegrityPlugin, absorbPlugin, citeClassifierPlugin, namedStyleNormalizerPlugin, headingIdGuardPlugin]
      : []),
  ]);
  await settle();
  return {
    view,
    ldoc,
    undo,
    doc: () => view.state.doc,
    exportAll: () => {
      ldoc.commit();
      return ldoc.export({ mode: 'update' });
    },
    import: (blob) => void ldoc.import(blob),
  };
}

async function sync(...peers: Peer[]): Promise<void> {
  for (let round = 0; round < 2; round++) {
    const blobs = peers.map((p) => p.exportAll());
    peers.forEach((p, i) => blobs.forEach((b, j) => i !== j && p.import(b)));
    await settle();
  }
}

function card(tag: string, ...bodies: string[]): PMNode {
  return n['card']!.createChecked(null, [
    n['tag']!.create({ id: newHeadingId() }, schema.text(tag)),
    ...bodies.map((b) => n['card_body']!.create(null, schema.text(b))),
  ]);
}
const seed = (): PMNode =>
  n['doc']!.createChecked(null, [card('Alpha', 'alpha body one'), card('Bravo', 'bravo body'), card('Charlie', 'charlie body')]);

function find(doc: PMNode, text: string): number {
  let at = -1;
  doc.descendants((node, pos) => {
    if (at < 0 && node.isText && (node.text ?? '').includes(text)) at = pos + (node.text ?? '').indexOf(text) + text.length;
    return true;
  });
  if (at < 0) throw new Error(`"${text}" not found`);
  return at;
}
const typeAfter = (p: { view: { state: EditorState; dispatch: (tr: Transaction) => void } }, anchor: string, text: string): void =>
  p.view.dispatch(p.view.state.tr.insertText(text, find(p.view.state.doc, anchor)));

// ── A follower view fed by a headless host (as in the first prototype) ──

class Follower {
  state: EditorState;
  constructor(private readonly host: HeadlessView) {
    this.state = EditorState.create({
      doc: schema.nodeFromJSON(JSON.parse(JSON.stringify(host.state.doc.toJSON()))),
      plugins: [
        new Plugin({ filterTransaction: (tr) => !tr.docChanged || tr.getMeta('fromHost') === true }),
      ],
    });
    const prior = host.onApplied;
    host.onApplied = (trs, state) => {
      prior?.(trs, state);
      for (const t of trs) {
        if (!t.docChanged) continue;
        const tr = this.state.tr.setMeta('fromHost', true);
        for (const s of JSON.parse(JSON.stringify(t.steps.map((x) => x.toJSON()))) as unknown[]) {
          tr.step(Step.fromJSON(schema, s));
        }
        this.state = this.state.apply(tr);
      }
    };
  }
  /** An edit made in this view: forwarded, never applied here. */
  dispatch = (tr: Transaction): void => {
    if (!tr.docChanged) {
      this.state = this.state.apply(tr);
      return;
    }
    const steps = JSON.parse(JSON.stringify(tr.steps.map((s) => s.toJSON()))) as unknown[];
    const hostTr = this.host.state.tr;
    for (const s of steps) hostTr.step(Step.fromJSON(schema, s));
    hostTr.setSelection(Selection.fromJSON(hostTr.doc, tr.selection.toJSON()));
    this.host.dispatch(hostTr);
  };
  get view(): { state: EditorState; dispatch: (tr: Transaction) => void } {
    return { state: this.state, dispatch: this.dispatch };
  }
}

describe('co-editing with no window (Node environment)', () => {
  it('really has no DOM', () => {
    expect(typeof document).toBe('undefined');
    expect(typeof window).toBe('undefined');
  });

  it('a headless peer loads the shared document and two of them converge', async () => {
    const snap = snapshotOf(seed());
    const A = await headlessPeer(snap);
    const B = await headlessPeer(snap);
    expect(A.doc().textContent).toBe(seed().textContent);
    typeAfter(A, 'Alpha', ' <a>');
    typeAfter(B, 'charlie body', ' <b>');
    await settle();
    await sync(A, B);
    expect(A.doc().eq(B.doc())).toBe(true);
    expect(A.doc().textContent).toContain('Alpha <a>');
    expect(A.doc().textContent).toContain('charlie body <b>');
    A.doc().check();
  });

  it('session undo works with no window, and only undoes my own edit', async () => {
    const snap = snapshotOf(seed());
    const A = await headlessPeer(snap);
    const B = await headlessPeer(snap);
    typeAfter(A, 'Alpha', ' <mine>');
    await settle();
    typeAfter(B, 'bravo body', ' <theirs>');
    await settle();
    await sync(A, B);
    expect(loroUndo(A.view.state, A.view.dispatch, A.view as never)).toBe(true);
    await settle();
    await sync(A, B);
    expect(A.doc().textContent).not.toContain('<mine>');
    expect(A.doc().textContent).toContain('<theirs>');
    expect(B.doc().eq(A.doc())).toBe(true);
    expect(loroRedo(A.view.state, A.view.dispatch, A.view as never)).toBe(true);
    await settle();
    await sync(A, B);
    expect(B.doc().textContent).toContain('<mine>');
    expect(B.doc().eq(A.doc())).toBe(true);
  });

  it('a headless HOST with the document plugins serves two views while a partner edits: all identical', async () => {
    const snap = snapshotOf(seed());
    const host = await headlessPeer(snap, true);
    const partner = await headlessPeer(snap, true);
    const v1 = new Follower(host.view);
    const v2 = new Follower(host.view);
    const same = (): void => {
      expect(v1.state.doc.eq(host.doc())).toBe(true);
      expect(v2.state.doc.eq(host.doc())).toBe(true);
    };

    // A view types: host, the other view and the partner all get it.
    typeAfter(v1, 'Alpha', ' <view1>');
    await settle();
    same();
    typeAfter(v2, 'bravo body', ' <view2>');
    await settle();
    same();
    await sync(host, partner);
    expect(partner.doc().eq(host.doc())).toBe(true);
    expect(partner.doc().textContent).toContain('<view1>');
    expect(partner.doc().textContent).toContain('<view2>');

    // The partner types: it reaches both views through the host.
    typeAfter(partner, 'charlie body', ' <partner>');
    await settle();
    await sync(host, partner);
    same();
    expect(v1.state.doc.textContent).toContain('<partner>');

    // Both sides at once, in the same card.
    typeAfter(v1, 'alpha body one', ' <v1-again>');
    typeAfter(partner, 'Alpha', ' <p-again>');
    await settle();
    await sync(host, partner);
    same();
    expect(partner.doc().eq(host.doc())).toBe(true);
    host.doc().check();
  });

  it('random editing: two views on a headless host and a partner stay identical across 40 seeded sessions', async () => {
    const mulberry32 = (s: number) => () => {
      let t = (s += 0x6d2b79f5);
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const problems: string[] = [];
    for (let s = 1; s <= 40; s++) {
      const rng = mulberry32(s);
      const snap = snapshotOf(seed());
      const host = await headlessPeer(snap, true);
      const partner = await headlessPeer(snap, true);
      const views = [new Follower(host.view), new Follower(host.view)];
      for (let op = 0; op < 25; op++) {
        const who = rng() < 0.6 ? views[rng() < 0.5 ? 0 : 1]!.view : partner.view;
        const doc = who.state.doc;
        // A random spot inside text.
        const spots: number[] = [];
        doc.descendants((node, pos) => {
          if (node.isTextblock) for (let i = 0; i <= node.content.size; i++) spots.push(pos + 1 + i);
          return true;
        });
        const at = spots[Math.floor(rng() * spots.length)]!;
        const kind = rng();
        try {
          if (kind < 0.6) who.dispatch(who.state.tr.insertText('x', at));
          else if (kind < 0.85 && at > 1) {
            const $at = doc.resolve(at);
            if ($at.parentOffset > 0) who.dispatch(who.state.tr.delete(at - 1, at));
          } else {
            const $at = doc.resolve(at);
            if ($at.parent.type.name === 'card_body') who.dispatch(who.state.tr.split(at));
          }
        } catch (err) {
          problems.push(`session ${s} op ${op}: threw ${(err as Error).message}`);
          break;
        }
        if (rng() < 0.4) {
          await settle(1);
          await sync(host, partner);
        }
        for (const [i, v] of views.entries()) {
          if (!v.state.doc.eq(host.doc())) problems.push(`session ${s} op ${op}: view ${i} differs from the host`);
        }
        if (problems.length) break;
      }
      await settle();
      await sync(host, partner);
      if (!partner.doc().eq(host.doc())) problems.push(`session ${s}: partner did not converge with the host`);
      for (const [i, v] of views.entries()) {
        if (!v.state.doc.eq(host.doc())) problems.push(`session ${s}: view ${i} differs from the host at the end`);
      }
      try {
        host.doc().check();
      } catch (err) {
        problems.push(`session ${s}: invalid document ${(err as Error).message}`);
      }
      host.view.destroy();
      partner.view.destroy();
    }
    expect(problems, problems.slice(0, 8).join('\n')).toEqual([]);
  }, 120_000);
});
