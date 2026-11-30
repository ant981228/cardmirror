// @vitest-environment jsdom

/**
 * /replace changes only the part of a line that differs (added on merge
 * of PR #120). An outside app sends plain text; swapping the whole line
 * for it stripped formatting the app never touched and, on a cite line,
 * turned the whole line into cite text. Pinned:
 *  - marks on the unchanged start and end of a line survive
 *  - a cite line keeps its styled / unstyled split
 *  - comments and links on untouched text survive
 *  - inserted text takes the marks typing there would
 *  - identical text is a no-op that still answers ok with a fresh token
 *  - an inline non-text node survives an edit wholly to one side of it
 *  - repeated characters and surrogate pairs don't confuse the diff
 *  - a heading found by text comes back with the id it actually carries
 *  - and /jump's approximate fallback, which the write routes never use
 */

import { describe, expect, it } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';
import { EditorState, type Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { schema, newHeadingId } from '../../src/schema/index.js';
import { buildDescriptor } from '../../src/editor/learn-anchor.js';
import {
  buildExternalReplaceTransaction,
  replaceTokenInView,
} from '../../src/editor/external-replace.js';
import { resolveJumpInView } from '../../src/editor/plugin-jump.js';
import {
  resolveSourceFallbackHeading,
  resolveSourceRange,
} from '../../src/editor/plugin-source-range.js';
import { mintSourceToken, parseSourceToken } from '../../src/editor/plugin-source-token.js';

const n = schema.nodes;
const m = schema.marks;
const BODY = 'Body sentence long enough to supply real anchor context.';

function stubView(doc: PMNode): { view: EditorView; dispatched: Transaction[] } {
  let state = EditorState.create({ doc });
  const dispatched: Transaction[] = [];
  const stub = {
    editable: true,
    get state(): EditorState {
      return state;
    },
    dispatch(tr: Transaction): void {
      dispatched.push(tr);
      state = state.apply(tr);
    },
    focus(): void {},
    dom: document.createElement('div'),
  };
  return { view: stub as unknown as EditorView, dispatched };
}

function first(doc: PMNode, type: string): { pos: number; node: PMNode } {
  let pos = -1;
  doc.descendants((x, p) => {
    if (pos < 0 && x.type.name === type) pos = p;
    return pos < 0;
  });
  if (pos < 0) throw new Error(`no ${type}`);
  return { pos, node: doc.nodeAt(pos)! };
}

/** `marks|text` for each inline child of the first node of `type`. */
function runs(doc: PMNode, type: string): string[] {
  const out: string[] = [];
  first(doc, type).node.forEach((x) =>
    out.push(`${x.marks.map((k) => k.type.name).join(',')}|${x.isText ? x.text : `<${x.type.name}>`}`),
  );
  return out;
}

function cardDoc(tagId: string, tag: PMNode[] | PMNode, extra: PMNode[] = []): PMNode {
  return n['doc']!.createChecked(null, [
    n['card']!.createChecked(null, [
      n['tag']!.create({ id: tagId }, tag),
      ...extra,
      n['card_body']!.create(null, schema.text(BODY)),
    ]),
  ]);
}

const idToken = (id: string): string =>
  mintSourceToken({ docId: 'd1', docTitle: 'T', headingId: id, scopeId: id, anchor: null });

function lineToken(doc: PMNode, type: string, scopeId: string): string {
  const { pos, node } = first(doc, type);
  return mintSourceToken({
    docId: 'd1',
    docTitle: 'T',
    headingId: null,
    scopeId,
    anchor: buildDescriptor(doc, pos + 1, pos + node.nodeSize - 1),
  });
}

function replace(view: EditorView, token: string, text: string): string {
  const r = replaceTokenInView(view, 'd1', token, text);
  if (r === 'not-mine' || !r.ok) throw new Error(`expected ok, got ${JSON.stringify(r)}`);
  return r.source;
}

describe('/replace changes only what differs', () => {
  it('keeps a highlighted phrase when text is added at the end', () => {
    const id = newHeadingId();
    const doc = cardDoc(id, [
      schema.text('Plain start '),
      schema.text('highlighted middle', [m['highlight']!.create({ color: 'yellow' })]),
      schema.text(' plain end'),
    ]);
    const { view } = stubView(doc);
    replace(view, idToken(id), 'Plain start highlighted middle plain end!');
    expect(runs(view.state.doc, 'tag')).toEqual([
      '|Plain start ',
      'highlight|highlighted middle',
      '| plain end!',
    ]);
  });

  it('keeps a cite line styled / unstyled split when its tail changes', () => {
    const id = newHeadingId();
    const cite = n['cite_paragraph']!.create(null, [
      schema.text('Smith 24', [m['cite_mark']!.create()]),
      schema.text(' — Professor of Things, "A Title," Journal, p. 5'),
    ]);
    const doc = cardDoc(id, schema.text('Tag text here'), [cite]);
    const { view } = stubView(doc);
    replace(view, lineToken(doc, 'cite_paragraph', id), 'Smith 24 — Professor of Things, "A Title," Journal, p. 6');
    expect(runs(view.state.doc, 'cite_paragraph')).toEqual([
      'cite_mark|Smith 24',
      '| — Professor of Things, "A Title," Journal, p. 6',
    ]);
  });

  it('keeps a cite line split when the styled name changes', () => {
    const id = newHeadingId();
    const cite = n['cite_paragraph']!.create(null, [
      schema.text('Smith 24', [m['cite_mark']!.create()]),
      schema.text(' — Professor of Things'),
    ]);
    const doc = cardDoc(id, schema.text('Tag text here'), [cite]);
    const { view } = stubView(doc);
    replace(view, lineToken(doc, 'cite_paragraph', id), 'Smyth 24 — Professor of Things');
    expect(runs(view.state.doc, 'cite_paragraph')).toEqual([
      'cite_mark|Smyth 24',
      '| — Professor of Things',
    ]);
  });

  it('keeps a link on text the edit did not touch', () => {
    const id = newHeadingId();
    const link = m['link']!.create({ href: 'https://example.com' });
    const doc = cardDoc(id, [schema.text('See '), schema.text('the source', [link]), schema.text(' for more')]);
    const { view } = stubView(doc);
    replace(view, idToken(id), 'See the source for much more');
    expect(runs(view.state.doc, 'tag')).toEqual(['|See ', 'link|the source', '| for much more']);
  });

  it('text typed inside a highlighted phrase is highlighted, like typing there', () => {
    const id = newHeadingId();
    const hl = m['highlight']!.create({ color: 'yellow' });
    const doc = cardDoc(id, [schema.text('A '), schema.text('big claim', [hl]), schema.text(' here')]);
    const { view } = stubView(doc);
    replace(view, idToken(id), 'A big bold claim here');
    expect(runs(view.state.doc, 'tag')).toEqual(['|A ', 'highlight|big bold claim', '| here']);
  });

  it('a wholly different line takes the marks of the run it replaces', () => {
    const id = newHeadingId();
    const hl = m['highlight']!.create({ color: 'yellow' });
    const doc = cardDoc(id, schema.text('Old wording', [hl]));
    const { view } = stubView(doc);
    replace(view, idToken(id), 'Completely new');
    expect(runs(view.state.doc, 'tag')).toEqual(['highlight|Completely new']);
  });

  it('identical text changes nothing and still answers ok with a usable token', () => {
    const id = newHeadingId();
    const doc = cardDoc(id, schema.text('Same words'));
    const { view, dispatched } = stubView(doc);
    const token = replace(view, idToken(id), 'Same words');
    expect(dispatched.at(-1)!.docChanged).toBe(false);
    expect(view.state.doc.eq(doc)).toBe(true);
    expect(resolveSourceRange(view.state.doc, parseSourceToken(token)!)).not.toBeNull();
  });

  it('deleting from the middle removes only that text', () => {
    const id = newHeadingId();
    const hl = m['highlight']!.create({ color: 'yellow' });
    const doc = cardDoc(id, [schema.text('Keep '), schema.text('this', [hl]), schema.text(' extra bit')]);
    const { view } = stubView(doc);
    replace(view, idToken(id), 'Keep this bit');
    expect(runs(view.state.doc, 'tag')).toEqual(['|Keep ', 'highlight|this', '| bit']);
  });

  it('repeated characters: the shared start and end never overlap', () => {
    const id = newHeadingId();
    for (const [before, after] of [
      ['aa', 'aaa'],
      ['aaa', 'aa'],
      ['abab', 'ab'],
      ['ab', 'abab'],
    ] as const) {
      const doc = cardDoc(id, schema.text(before));
      const { view } = stubView(doc);
      replace(view, idToken(id), after);
      expect(first(view.state.doc, 'tag').node.textContent).toBe(after);
    }
  });

  it('never splits a surrogate pair', () => {
    const id = newHeadingId();
    const doc = cardDoc(id, schema.text('Warming 🔥 bad'));
    const { view } = stubView(doc);
    replace(view, idToken(id), 'Warming 🔴 bad'); // shares the high surrogate with 🔥
    expect(first(view.state.doc, 'tag').node.textContent).toBe('Warming 🔴 bad');
    replace(view, idToken(id), 'Warming 🟢 bad');
    expect(first(view.state.doc, 'tag').node.textContent).toBe('Warming 🟢 bad');
  });

  it('the result always reads exactly what was sent', () => {
    const id = newHeadingId();
    const hl = m['highlight']!.create({ color: 'yellow' });
    const base = [schema.text('The '), schema.text('plan', [hl]), schema.text(' solves war')];
    for (const text of ['The plan solves', 'plan solves war', 'A', 'The plan solves war and more', 'solves']) {
      const doc = cardDoc(id, base);
      const { view } = stubView(doc);
      replace(view, idToken(id), text);
      expect(first(view.state.doc, 'tag').node.textContent).toBe(text);
    }
  });

  it('an inline non-text node survives an edit wholly to one side of it', () => {
    const leaf = Object.values(n).find((t) => t.isInline && !t.isText && t.isLeaf && t.name !== 'hard_break');
    if (!leaf) return; // schema has no such node; nothing to pin
    const id = newHeadingId();
    let atom: PMNode;
    try {
      atom = leaf.createAndFill()!;
      cardDoc(id, [schema.text('Before '), atom, schema.text(' after')]).check();
    } catch {
      return; // not allowed inside a tag
    }
    const doc = cardDoc(id, [schema.text('Before '), atom, schema.text(' after')]);
    const { view } = stubView(doc);
    const tr = buildExternalReplaceTransaction(view.state, {
      from: first(doc, 'tag').pos + 1,
      to: first(doc, 'tag').pos + first(doc, 'tag').node.nodeSize - 1,
      text: 'Before  after all',
    })!;
    view.dispatch(tr);
    expect(runs(view.state.doc, 'tag')).toEqual(['|Before ', `|<${leaf.name}>`, '| after all']);
  });

  it('a heading found by its text comes back named by the id it carries', () => {
    const realId = newHeadingId();
    const doc = cardDoc(realId, schema.text('A distinctive tag line'));
    const { pos, node } = first(doc, 'tag');
    const stale = mintSourceToken({
      docId: 'd1',
      docTitle: 'T',
      headingId: newHeadingId(), // an id no heading has any more
      scopeId: 'gone',
      anchor: buildDescriptor(doc, pos + 1, pos + node.nodeSize - 1),
    });
    const { view } = stubView(doc);
    const fresh = parseSourceToken(replace(view, stale, 'A distinctive tag line, edited'))!;
    expect(fresh.headingId).toBe(realId);
    expect(fresh.scopeId).toBe(realId);
  });
});

describe('/jump falls back to the card when the line is gone', () => {
  const UNDER = 'The original undertag wording';
  function doc(tagId: string, under: string): PMNode {
    return cardDoc(tagId, schema.text('Tag text here'), [n['undertag']!.create(null, schema.text(under))]);
  }

  it('a reworded undertag: the jump lands on its tag (new-format token)', () => {
    const tagId = newHeadingId();
    const token = lineToken(doc(tagId, UNDER), 'undertag', tagId);
    const { view } = stubView(doc(tagId, 'Entirely different words now'));
    const payload = parseSourceToken(token)!;
    expect(resolveSourceRange(view.state.doc, payload)).toBeNull(); // writes still refuse
    expect(resolveJumpInView(view, payload)).toBe(true);
    expect(view.state.selection.$head.parent.attrs['id']).toBe(tagId);
  });

  it('a reworded undertag: the jump lands on its tag (earlier-build token)', () => {
    const tagId = newHeadingId();
    const d0 = doc(tagId, UNDER);
    const u = first(d0, 'undertag');
    const legacy = mintSourceToken({
      docId: 'd1',
      docTitle: 'T',
      headingId: tagId, // earlier builds put the governing heading here
      scopeId: null,
      anchor: buildDescriptor(d0, u.pos + 1, u.pos + u.node.nodeSize - 1),
    });
    const { view } = stubView(doc(tagId, 'Entirely different words now'));
    const payload = parseSourceToken(legacy)!;
    expect(resolveSourceRange(view.state.doc, payload)).toBeNull();
    expect(resolveJumpInView(view, payload)).toBe(true);
    expect(view.state.selection.$head.parent.type.name).toBe('tag');
  });

  it('still lands on the line itself when it can be found', () => {
    const tagId = newHeadingId();
    const d0 = doc(tagId, UNDER);
    const { view } = stubView(d0);
    expect(resolveJumpInView(view, parseSourceToken(lineToken(d0, 'undertag', tagId))!)).toBe(true);
    expect(view.state.selection.$head.parent.type.name).toBe('undertag');
  });

  it('fails when the card is gone too', () => {
    const tagId = newHeadingId();
    const token = lineToken(doc(tagId, UNDER), 'undertag', tagId);
    const { view } = stubView(doc(newHeadingId(), 'Entirely different words now'));
    const payload = parseSourceToken(token)!;
    expect(resolveSourceFallbackHeading(view.state.doc, payload)).toBeNull();
    expect(resolveJumpInView(view, payload)).toBe(false);
  });

  it('a write to a reworded line is still refused, never redirected to the tag', () => {
    const tagId = newHeadingId();
    const token = lineToken(doc(tagId, UNDER), 'undertag', tagId);
    const { view } = stubView(doc(tagId, 'Entirely different words now'));
    const r = replaceTokenInView(view, 'd1', token, 'Overwrite attempt');
    expect(r).toMatchObject({ ok: false, error: 'not-found' });
    expect(first(view.state.doc, 'tag').node.textContent).toBe('Tag text here');
  });
});
