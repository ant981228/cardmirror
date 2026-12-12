/**
 * Downfile comparison and apply (downfile-diff.ts, downfile-apply.ts).
 * Each scenario builds a canon and a copy, checks the changes found,
 * applies them, and checks that comparing again finds them gone.
 */
import { describe, expect, it } from 'vitest';
import { EditorState } from 'prosemirror-state';
import type { Mark, Node as PMNode } from 'prosemirror-model';
import { schema, newHeadingId } from '../../src/schema/index.js';
import { diffDocs, extractItems, normalizeText, wordDiff, wordsOf, type DownfileChange } from '../../src/editor/downfile/downfile-diff.js';
import { acceptChange } from '../../src/editor/downfile/downfile-apply.js';

const n = schema.nodes;
const U = (): Mark => schema.marks['underline_mark']!.create();
let auto = 0;
const id = (given?: string): string => given ?? `auto-${++auto}-${newHeadingId()}`;
const block = (title: string, given?: string): PMNode => n['block']!.create({ id: id(given) }, schema.text(title));
const card = (tag: string, cite: string, body: string, given?: string, marks: Mark[] = []): PMNode =>
  n['card']!.createChecked(null, [
    n['tag']!.create({ id: id(given) }, schema.text(tag)),
    n['cite_paragraph']!.create(null, schema.text(cite)),
    n['card_body']!.create(null, schema.text(body, marks)),
  ]);
const para = (text: string): PMNode => n['paragraph']!.create(null, text ? schema.text(text) : undefined);
const doc = (...nodes: PMNode[]): PMNode => n['doc']!.createChecked(null, nodes);
const kinds = (changes: DownfileChange[]): string[] => changes.map((c) => c.kind);

/** Apply every change of `kind` in turn, comparing again after each. */
function applyAll(canon: PMNode, mine: PMNode, kind: DownfileChange['kind'], mode: 'replace' | 'keep-both' = 'replace'): PMNode {
  let state = EditorState.create({ doc: mine });
  for (let guard = 0; guard < 50; guard++) {
    const diff = diffDocs(canon, state.doc);
    const change = diff.changes.find((c) => c.kind === kind);
    if (!change) return state.doc;
    const tr = acceptChange(state, canon, diff, change, mode);
    if (!tr) throw new Error('change did not apply');
    state = state.apply(tr);
  }
  throw new Error('did not settle');
}
const titles = (d: PMNode): string[] => extractItems(d).map((it) => it.title);

describe('finding changes', () => {
  it('finds nothing between a file and an exact copy', () => {
    const canon = doc(block('Econ', 'b1'), card('Growth slows', 'Smith 24', 'The economy shrank.', 'c1'));
    expect(diffDocs(canon, canon).changes).toEqual([]);
  });

  it('skips empty paragraphs and ignores spacing and quote style', () => {
    const canon = doc(card('“Growth” slows', 'Smith 24', 'The  economy shrank.', 'c1'));
    const mine = doc(para(''), card('"Growth" slows', 'Smith 24', 'The economy shrank.', 'c1'), para(''));
    expect(diffDocs(canon, mine).changes).toEqual([]);
    expect(normalizeText(' a  ‘b’ ')).toBe("a 'b'");
  });

  it('a card the canon has and you lack is added, placed after the item before it', () => {
    const canon = doc(block('Econ', 'b1'), card('One', 'A 24', 'first', 'c1'), card('Two', 'B 24', 'second', 'c2'));
    const mine = doc(block('Econ', 'b1'), card('One', 'A 24', 'first', 'c1'));
    const diff = diffDocs(canon, mine);
    expect(kinds(diff.changes)).toEqual(['added']);
    expect(diff.changes[0]).toMatchObject({ label: 'Two', count: 1 });
    expect(diff.to[diff.changes[0]!.after]!.title).toBe('One');
    expect(titles(applyAll(canon, mine, 'added'))).toEqual(['Econ', 'One', 'Two']);
  });

  it('a run of new items is one change, and lands under the right heading', () => {
    const canon = doc(block('Econ', 'b1'), card('One', 'A', 'x', 'c1'), block('War', 'b2'), card('Two', 'B', 'y', 'c2'), card('Three', 'C', 'z', 'c3'));
    const mine = doc(block('Econ', 'b1'), card('One', 'A', 'x', 'c1'), card('Mine', 'M', 'own work'));
    const diff = diffDocs(canon, mine);
    expect(kinds(diff.changes)).toEqual(['added', 'removed']);
    expect(diff.changes[0]).toMatchObject({ count: 3, label: 'War' });
    // After "One" — the item before the run in the canon — not after my own card.
    expect(titles(applyAll(canon, mine, 'added'))).toEqual(['Econ', 'One', 'War', 'Two', 'Three', 'Mine']);
  });

  it('what only you have is reported as removed, and can be deleted', () => {
    const canon = doc(card('One', 'A', 'x', 'c1'));
    const mine = doc(card('One', 'A', 'x', 'c1'), card('Mine', 'M', 'own work'));
    const diff = diffDocs(canon, mine);
    expect(kinds(diff.changes)).toEqual(['removed']);
    expect(titles(applyAll(canon, mine, 'removed'))).toEqual(['One']);
  });

  it('different words are a change; the same words with other formatting is a format change', () => {
    const canon = doc(card('One', 'A', 'the economy grew', 'c1'), card('Two', 'B', 'peace holds', 'c2'));
    const mine = doc(card('One', 'A', 'the economy shrank', 'c1'), card('Two', 'B', 'peace holds', 'c2', [U()]));
    const diff = diffDocs(canon, mine);
    expect(kinds(diff.changes)).toEqual(['changed', 'format']);
    const fixed = applyAll(canon, applyAll(canon, mine, 'changed'), 'format');
    expect(diffDocs(canon, fixed).changes).toEqual([]);
  });

  it('pairs by permanent id through a retag', () => {
    const canon = doc(card('Growth is collapsing', 'A 24', 'body', 'c1'));
    const mine = doc(card('Growth slows', 'A 24', 'body', 'c1'));
    expect(kinds(diffDocs(canon, mine).changes)).toEqual(['changed']);
  });

  it('without shared ids, pairs by tag and cite, then by cite and body, then by text', () => {
    const canon = doc(block('Econ'), card('One', 'A 24', 'first cut'), card('Retagged now', 'B 24', 'second'), para('A loose note.'));
    const mine = doc(block('Econ'), card('One', 'A 24', 'first cut, longer'), card('Two', 'B 24', 'second'), para('A loose note.'));
    const diff = diffDocs(canon, mine);
    expect(kinds(diff.changes)).toEqual(['changed', 'changed']);
    expect(diff.partnerOfFrom).toEqual([0, 1, 2, 3]);
  });

  it('does not pair on a guess: a different tag, cite and body is one added and one removed', () => {
    const canon = doc(card('One', 'A', 'x'));
    const mine = doc(card('Uno', 'Z', 'y'));
    expect(kinds(diffDocs(canon, mine).changes)).toEqual(['added', 'removed']);
  });

  it('duplicates pair first with first', () => {
    const canon = doc(card('Same', 'A', 'x'), card('Same', 'A', 'x'), card('Same', 'A', 'x'));
    const mine = doc(card('Same', 'A', 'x'), card('Same', 'A', 'x'));
    const diff = diffDocs(canon, mine);
    expect(kinds(diff.changes)).toEqual(['added']);
    expect(diff.changes[0]!.from).toEqual([2]);
  });
});

describe('order', () => {
  const a = (): PMNode => card('A', 'a', 'x', 'ca');
  const b = (): PMNode => card('B', 'b', 'y', 'cb');
  const c = (): PMNode => card('C', 'c', 'z', 'cc');
  const d = (): PMNode => card('D', 'd', 'w', 'cd');

  it('one card out of place is one move, and accepting puts it where the canon has it', () => {
    const canon = doc(a(), b(), c(), d());
    const mine = doc(a(), c(), d(), b());
    const diff = diffDocs(canon, mine);
    expect(kinds(diff.changes)).toEqual(['moved']);
    expect(diff.changes[0]).toMatchObject({ label: 'B', count: 1 });
    expect(titles(applyAll(canon, mine, 'moved'))).toEqual(['A', 'B', 'C', 'D']);
  });

  it('a section that moved together is one move', () => {
    const canon = doc(block('One', 'b1'), a(), block('Two', 'b2'), b(), c());
    const mine = doc(block('Two', 'b2'), b(), c(), block('One', 'b1'), a());
    const diff = diffDocs(canon, mine);
    expect(kinds(diff.changes)).toEqual(['moved']);
    expect(diff.changes[0]!.count).toBeGreaterThan(1);
    expect(titles(applyAll(canon, mine, 'moved'))).toEqual(['One', 'A', 'Two', 'B', 'C']);
  });

  it('your own additions do not count as out of order and stay put', () => {
    const canon = doc(a(), b(), c());
    const mine = doc(a(), card('Mine', 'm', 'own'), b(), c());
    expect(kinds(diffDocs(canon, mine).changes)).toEqual(['removed']);
  });

  it('a card that both moved and changed is two changes', () => {
    const canon = doc(a(), b(), c());
    const mine = doc(b(), c(), card('A', 'a', 'x but edited', 'ca'));
    expect(kinds(diffDocs(canon, mine).changes).sort()).toEqual(['changed', 'moved']);
  });
});

describe('keeping both versions', () => {
  it('leaves yours in place, adds the canon’s after it, and settles the change', () => {
    const canon = doc(card('One', 'A', 'the economy grew', 'c1'));
    const mine = doc(card('One', 'A', 'the economy shrank', 'c1'));
    const both = applyAll(canon, mine, 'changed', 'keep-both');
    expect(extractItems(both).map((it) => it.bodyKey)).toEqual(['the economy shrank', 'the economy grew']);
    // The canon's version now pairs exactly; my old version is only mine.
    expect(kinds(diffDocs(canon, both).changes)).toEqual(['removed']);
  });
});

describe('words that differ', () => {
  it('marks only the differing words on each side', () => {
    const canon = doc(card('One', 'A', 'the economy grew quickly last year', 'c1'));
    const mine = doc(card('One', 'A', 'the economy shrank last year', 'c1'));
    const diff = diffDocs(canon, mine);
    const f = diff.from[0]!;
    const t = diff.to[0]!;
    const words = wordDiff(wordsOf(canon, f.pos, f.end), wordsOf(mine, t.pos, t.end));
    expect(words.onlyFrom.map((r) => canon.textBetween(r.from, r.to))).toEqual(['grew quickly']);
    expect(words.onlyTo.map((r) => mine.textBetween(r.from, r.to))).toEqual(['shrank']);
  });

  it('a word that crosses a formatting boundary is still one word', () => {
    const body = n['card_body']!.create(null, [schema.text('eco', [U()]), schema.text('nomy grew')]);
    const d = doc(n['card']!.createChecked(null, [n['tag']!.create({ id: id() }, schema.text('T')), body]));
    expect(wordsOf(d, 0, d.content.size).map((w) => w.text)).toEqual(['T', 'economy', 'grew']);
  });
});
