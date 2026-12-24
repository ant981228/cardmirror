// @vitest-environment jsdom
/**
 * The rules behind the additions to hover select and hat mode, with no
 * pointer and no layout: chunk boundaries and chunk steps, comparing
 * and restoring marks, the session tally, and the plugin state the
 * wheel nudge and the hat-mode jump keys rely on. Also the acronym key:
 * its state, and the letters its formats mark.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { history, undo } from 'prosemirror-history';
import { schema, newHeadingId } from '../../src/schema/index.js';
import {
  CHUNK_MAX_WORDS,
  anchorAt,
  chunkBreakAfter,
  chunkEndIndex,
  chunkHeadFor,
  chunkModel,
  chunkStartIndex,
  restsOnBoundary,
  spanFor,
  wheelStep,
  type ChunkModel,
  type HoverAnchor,
} from '../../src/editor/hover-select-core.js';
import { hoverSelectPlugin, hoverStateOf, withHoverMeta } from '../../src/editor/hover-select-plugin.js';
import { hatModePlugin, hatStateOf, withHatMeta } from '../../src/editor/hat-mode-plugin.js';
import { blocksAround, changedRanges, markDiff, restoreMarks, sameText } from '../../src/editor/mark-diff.js';
import { resetTally, tallyKey, tallyNudge, tallyOf, tallyRows, tallySpan, tallyTransaction } from '../../src/editor/mode-stats.js';
import { settings } from '../../src/editor/settings.js';
import {
  acronymHeld,
  acronymKeyDown,
  acronymKeyUp,
  precisionHeld,
  releasePrecision,
  resetAcronymLatch,
  resetPrecisionLatch,
} from '../../src/editor/precision-key.js';
import { acronymRangesFor, emphasizeAcronym, highlightAcronym } from '../../src/editor/ribbon-commands.js';
import {
  FMT_EMPHASIS,
  FMT_HIGHLIGHT,
  FMT_UNDERLINE,
  flatFormat,
  formatCount,
  stepBounds,
  textBlocksIn,
  wordsCarrying,
  type TextBlock,
} from '../../src/editor/text-units.js';

function makeView(paras: string[]): EditorView {
  const card = schema.nodes['card']!.createChecked(null, [
    schema.nodes['tag']!.create({ id: newHeadingId() }, schema.text('Tag line')),
    ...paras.map((t) => schema.nodes['card_body']!.create(null, schema.text(t))),
  ]);
  const doc = schema.nodes['doc']!.create(null, [card]);
  const container = document.createElement('div');
  document.body.appendChild(container);
  return new EditorView(container, {
    state: EditorState.create({ doc, plugins: [hoverSelectPlugin(), hatModePlugin()] }),
  });
}

/** Doc position of `needle` in the document's text. */
function posOf(view: EditorView, needle: string): number {
  let found = -1;
  view.state.doc.descendants((node, pos) => {
    if (found >= 0 || !node.isText) return;
    const i = node.text!.indexOf(needle);
    if (i >= 0) found = pos + i;
  });
  if (found < 0) throw new Error(`not in the document: ${needle}`);
  return found;
}

const mark = (view: EditorView, needle: string, name: string, attrs: Record<string, unknown> | null = null): void => {
  const from = posOf(view, needle);
  view.dispatch(view.state.tr.addMark(from, from + needle.length, schema.marks[name]!.create(attrs)));
};

/** Doc position of the start of the first body paragraph. */
const bodyStart = (view: EditorView): number => 1 + view.state.doc.child(0).child(0).nodeSize + 1;

/** The card as a stepping range. Its words include the tag's, which
 *  come first; `first` is the index of the body's first word. */
function modelOf(view: EditorView): { m: ChunkModel; blocks: TextBlock[]; bounds: { from: number; to: number }; first: number } {
  const doc = view.state.doc;
  const bounds = stepBounds(doc, bodyStart(view))!;
  const blocks = textBlocksIn(doc, bounds.from, bounds.to);
  const m = chunkModel(blocks);
  return { m, blocks, bounds, first: Math.max(0, m.words.findIndex((w) => w.from >= bodyStart(view))) };
}

const wordText = (view: EditorView, m: ChunkModel, i: number): string => view.state.doc.textBetween(m.words[i]!.from, m.words[i]!.to);
const chunkText = (view: EditorView, m: ChunkModel, i: number): string =>
  view.state.doc.textBetween(m.words[chunkStartIndex(m, i)]!.from, m.words[chunkEndIndex(m, i)]!.to);
const indexOfWord = (view: EditorView, m: ChunkModel, w: string): number => {
  const at = posOf(view, w);
  return m.words.findIndex((x) => x.from === at);
};

describe('chunk boundaries', () => {
  const P = "Arms sales, critics say, don't deter anyone. A cross-strait war costs 3.5 trillion dollars (at least); nobody wins.";

  it('end at clause and sentence punctuation with a space beside it', () => {
    const view = makeView([P]);
    const { m } = modelOf(view);
    const after = (w: string): boolean => chunkBreakAfter(m, indexOfWord(view, m, w));
    expect(after('sales')).toBe(true); // comma
    expect(after('say')).toBe(true);
    expect(after('anyone')).toBe(true); // full stop
    expect(after('dollars')).toBe(true); // opening bracket
    expect(after('least')).toBe(true); // closing bracket and semicolon
    expect(after('Arms')).toBe(false);
  });

  it('do not fall inside a word: an apostrophe, a compound, a decimal', () => {
    const view = makeView([P]);
    const { m } = modelOf(view);
    const after = (w: string): boolean => chunkBreakAfter(m, indexOfWord(view, m, w));
    expect(after('cross')).toBe(false);
    expect(after('3')).toBe(false);
    // "don't" is one word or two depending on the word model; either
    // way nothing inside it ends a chunk.
    const don = indexOfWord(view, m, 'don');
    if (wordText(view, m, don) === 'don') expect(chunkBreakAfter(m, don)).toBe(false);
  });

  it('end at the end of a paragraph and of the card', () => {
    const view = makeView(['one two three', 'four five']);
    const { m } = modelOf(view);
    expect(chunkBreakAfter(m, indexOfWord(view, m, 'three'))).toBe(true);
    expect(chunkBreakAfter(m, indexOfWord(view, m, 'five'))).toBe(true);
    expect(chunkBreakAfter(m, indexOfWord(view, m, 'two'))).toBe(false);
  });

  it('end where the formatting changes', () => {
    const view = makeView(['alpha bravo charlie delta echo foxtrot']);
    mark(view, 'bravo charlie', 'underline_mark');
    mark(view, 'charlie', 'highlight', { color: 'yellow' });
    const { m } = modelOf(view);
    const after = (w: string): boolean => chunkBreakAfter(m, indexOfWord(view, m, w));
    expect(after('alpha')).toBe(true); // plain → underlined
    expect(after('bravo')).toBe(true); // underlined → underlined and highlighted
    expect(after('charlie')).toBe(true); // back to plain
    expect(after('delta')).toBe(false);
  });

  it('give whole phrases between them', () => {
    const view = makeView([P]);
    const { m } = modelOf(view);
    expect(chunkText(view, m, indexOfWord(view, m, 'critics'))).toBe('critics say');
    expect(chunkText(view, m, indexOfWord(view, m, 'war'))).toBe('A cross-strait war costs 3.5 trillion dollars');
  });
});

describe('chunks in text with nothing to go by', () => {
  const words = Array.from({ length: 34 }, (_, i) => `w${i}`);

  it('stop at the limit when a run has no punctuation at all', () => {
    const view = makeView([words.join(' ')]);
    const { m, first } = modelOf(view);
    expect(chunkEndIndex(m, first)).toBe(first + CHUNK_MAX_WORDS - 1);
    expect(chunkStartIndex(m, first + 20)).toBe(first + 20 - CHUNK_MAX_WORDS + 1);
  });

  it('prefer to stop in front of a joining word inside the limit', () => {
    const text = words.slice(0, 6).join(' ') + ' because ' + words.slice(6, 20).join(' ');
    const view = makeView([text]);
    const { m, first } = modelOf(view);
    expect(wordText(view, m, chunkEndIndex(m, first))).toBe('w5');
    // From the joining word itself the chunk runs on.
    expect(chunkEndIndex(m, first + 6)).toBeGreaterThan(first + 6);
  });

  it('always move, and never throw, whatever the text', () => {
    const odd = [
      '',
      '...',
      '— — —',
      'word',
      ',,,a,,,b,,,',
      'ALLCAPSNOSPACES',
      '1. 2. 3. 4.',
      'a\tb\tc',
      'ünïcödé wörds ánd 中文 字',
      words.join(' '),
    ];
    for (const text of odd) {
      const view = makeView([text || ' ']);
      const doc = view.state.doc;
      const { m, blocks, bounds } = modelOf(view);
      for (let i = 0; i < m.words.length; i++) {
        expect(chunkEndIndex(m, i)).toBeGreaterThanOrEqual(i);
        expect(chunkStartIndex(m, i)).toBeLessThanOrEqual(i);
        expect(chunkEndIndex(m, i) - i).toBeLessThan(CHUNK_MAX_WORDS);
      }
      const a = anchorAt(doc, bodyStart(view), false);
      if (!a) continue;
      // Rolling forward reaches the end of the card in a bounded number
      // of steps, each one moving.
      let head = a.point;
      for (let n = 0; n < 60; n++) {
        const r = wheelStep(blocks, a, head, 1, 'chunk', bounds, m);
        if (!r.moved) break;
        expect(r.head).toBeGreaterThan(head);
        head = r.head;
      }
      expect(wheelStep(blocks, a, head, 1, 'chunk', bounds, m).moved).toBe(false);
    }
  });
});

describe('chunk steps', () => {
  const P = 'Planners are not reckless. Internal writings stress speed, and weapons that buy weeks undermine it.';
  const setup = (word: string) => {
    const view = makeView([P]);
    const { m, blocks, bounds } = modelOf(view);
    const a = anchorAt(view.state.doc, posOf(view, word) + 1, false)!;
    const sel = (head: number): string => {
      const s = spanFor(a, head);
      return view.state.doc.textBetween(Math.min(s.anchor, s.head), Math.max(s.anchor, s.head));
    };
    const roll = (head: number, dir: 1 | -1, unit: 'word' | 'chunk' = 'chunk') => wheelStep(blocks, a, head, dir, unit, bounds, m).head;
    return { view, m, a, sel, roll };
  };

  it('grow forward a phrase at a time, and come back the same way', () => {
    const { a, sel, roll } = setup('Planners');
    let head = roll(a.point, 1);
    expect(sel(head)).toBe('Planners are not reckless');
    head = roll(head, 1);
    expect(sel(head)).toBe('Planners are not reckless. Internal writings stress speed');
    head = roll(head, -1);
    expect(sel(head)).toBe('Planners are not reckless');
    head = roll(head, -1);
    expect(sel(head).trim()).toBe('Planners');
  });

  it('mix with word steps: a phrase forward, a word back', () => {
    const { a, sel, roll } = setup('Planners');
    let head = roll(a.point, 1);
    head = roll(head, -1, 'word');
    expect(sel(head)).toBe('Planners are not');
  });

  it('grow backward from the anchor too', () => {
    const { a, sel, roll } = setup('speed');
    let head = roll(a.point, -1);
    expect(sel(head).trim()).toBe('Internal writings stress speed');
    head = roll(head, -1);
    expect(sel(head).trim()).toBe('Planners are not reckless. Internal writings stress speed');
    head = roll(head, 1);
    expect(sel(head).trim()).toBe('Internal writings stress speed');
  });

  it('under the pointer, land on the end of the pointed phrase', () => {
    const { view, m, a, sel } = setup('Planners');
    const w = posOf(view, 'writings');
    expect(sel(chunkHeadFor(m, a, w, w + 8))).toBe('Planners are not reckless. Internal writings stress speed');
    // On the anchor word itself the span is that word.
    expect(chunkHeadFor(m, a, a.from, a.to - 1)).toBe(a.point);
  });

  it('know when a far end rests where spans tend to end', () => {
    const { view, m, a } = setup('Planners');
    const end = (w: string): number => posOf(view, w) + w.length;
    expect(restsOnBoundary(m, a, end('reckless'))).toBe(true);
    expect(restsOnBoundary(m, a, end('speed'))).toBe(true);
    expect(restsOnBoundary(m, a, end('not'))).toBe(false);
    expect(restsOnBoundary(m, a, a.point)).toBe(false);
  });
});

describe('format lookups', () => {
  it('report underline, emphasis and highlight per character', () => {
    const view = makeView(['alpha bravo charlie']);
    mark(view, 'bravo', 'underline_mark');
    mark(view, 'char', 'emphasis_mark');
    mark(view, 'bravo', 'highlight', { color: 'yellow' });
    const doc = view.state.doc;
    const $p = doc.resolve(posOf(view, 'alpha'));
    const f = flatFormat($p.parent);
    expect(f[0]).toBe(0);
    expect(f[6]).toBe(FMT_UNDERLINE | FMT_HIGHLIGHT);
    expect(f[12]).toBe(FMT_EMPHASIS);
    expect(f[18]).toBe(0);
    const from = $p.start();
    const to = $p.end();
    expect(formatCount(doc, from, to, FMT_UNDERLINE)).toBe(5);
    expect(formatCount(doc, from, to, FMT_EMPHASIS)).toBe(4);
    expect(wordsCarrying(doc, from, to, FMT_HIGHLIGHT)).toEqual({ total: 3, carrying: 1 });
    expect(wordsCarrying(doc, from, to, FMT_EMPHASIS)).toEqual({ total: 3, carrying: 1 });
  });
});

describe('comparing and restoring marks', () => {
  it('finds exactly the characters a format touched', () => {
    const view = makeView(['alpha bravo charlie delta']);
    const before = view.state.doc;
    mark(view, 'bravo charlie', 'underline_mark');
    const r = blocksAround(view.state.doc, posOf(view, 'bravo'), posOf(view, 'bravo') + 3);
    const diff = markDiff(before, view.state.doc, r.from, r.to)!;
    expect(diff.length).toBe(1);
    expect(view.state.doc.textBetween(diff[0]!.from, diff[0]!.to)).toBe('bravo charlie');
    expect(diff[0]!.added.map((m) => m.type.name)).toEqual(['underline_mark']);
    expect(diff[0]!.removed).toEqual([]);
    expect(changedRanges(diff)).toEqual([{ from: diff[0]!.from, to: diff[0]!.to }]);
    expect(markDiff(before, before, r.from, r.to)).toEqual([]);
  });

  it('puts the earlier marks back, added and removed alike', () => {
    const view = makeView(['alpha bravo charlie delta']);
    mark(view, 'alpha bravo', 'underline_mark');
    const before = view.state.doc;
    // Take underline off one word and add emphasis to another.
    const b = posOf(view, 'bravo');
    view.dispatch(view.state.tr.removeMark(b, b + 5, schema.marks['underline_mark']!));
    mark(view, 'delta', 'emphasis_mark');
    expect(view.state.doc.eq(before)).toBe(false);
    const r = blocksAround(view.state.doc, b, b + 1);
    const tr = view.state.tr;
    expect(restoreMarks(tr, before, r.from, r.to)).toBe(true);
    view.dispatch(tr);
    expect(view.state.doc.eq(before)).toBe(true);
  });

  it('refuses when the text is not the same', () => {
    const view = makeView(['alpha bravo']);
    const before = view.state.doc;
    view.dispatch(view.state.tr.insertText('X', posOf(view, 'bravo')));
    const size = Math.min(before.content.size, view.state.doc.content.size);
    expect(sameText(before, view.state.doc, 0, size)).toBe(false);
    expect(markDiff(before, view.state.doc, 0, size)).toBeNull();
    const tr = view.state.tr;
    expect(restoreMarks(tr, before, 0, size)).toBe(false);
    expect(tr.steps.length).toBe(0);
  });
});

describe('the session tally', () => {
  beforeEach(() => {
    resetTally();
    settings.set('dragFreeTally', true);
  });

  it('counts nothing while the setting is off', () => {
    settings.set('dragFreeTally', false);
    tallyKey('hover');
    tallySpan('hover', 4, 1000);
    expect(tallyOf('hover')).toMatchObject({ spans: 0, keys: 0 });
  });

  it('counts spans, keys and nudges per mode', () => {
    tallyKey('hover');
    tallyKey('hover');
    tallySpan('hover', 6, 1000);
    tallyNudge('hover', 1100);
    tallyKey('hat');
    tallyKey('hat');
    tallyKey('hat');
    tallySpan('hat', 2, 2000);
    expect(tallyOf('hover')).toMatchObject({ spans: 1, words: 6, keys: 2, nudges: 1 });
    expect(tallyOf('hat')).toMatchObject({ spans: 1, keys: 3 });
    const rows = tallyRows();
    expect(rows.find((r) => r.label === 'Keys per span')).toMatchObject({ hover: '2.0', hat: '3.0' });
  });

  it('counts an undo straight after a format, once, and not a late one', () => {
    const view = makeView(['alpha bravo']);
    const undoTr = () => view.state.tr.setMeta('history$', { redo: false });
    tallySpan('hover', 1, 1000);
    const first = undoTr();
    tallyTransaction(first, 1500);
    tallyTransaction(first, 1500);
    tallyTransaction(undoTr(), 1600);
    expect(tallyOf('hover').quickUndos).toBe(1);
    tallySpan('hover', 1, 5000);
    tallyTransaction(undoTr(), 9000);
    expect(tallyOf('hover').quickUndos).toBe(1);
    tallySpan('hat', 1, 10000);
    tallyTransaction(view.state.tr.setMeta('history$', { redo: true }), 10100);
    expect(tallyOf('hat').quickUndos).toBe(0);
  });
});

describe('plugin state for the additions', () => {
  it('hover select keeps the two ends with the span it formatted', () => {
    const view = makeView(['alpha bravo charlie delta']);
    const doc = view.state.doc;
    const a: HoverAnchor = anchorAt(doc, posOf(view, 'bravo') + 1, false)!;
    const head = posOf(view, 'charlie') + 7;
    const span = { from: a.from, to: head };
    view.dispatch(withHoverMeta(view.state.tr, { type: 'commit', span, ends: { anchor: a, head } }));
    let st = hoverStateOf(view.state);
    expect(st.phase).toBe('stacking');
    expect(st.anchor).toEqual(a);
    expect(st.head).toBe(head);
    // A second format names no ends and keeps them.
    view.dispatch(withHoverMeta(view.state.tr, { type: 'commit', span }));
    st = hoverStateOf(view.state);
    expect(st.anchor).toEqual(a);
    expect(st.head).toBe(head);
    // An edit before the span carries them along.
    view.dispatch(view.state.tr.insertText('XX ', posOf(view, 'alpha')));
    st = hoverStateOf(view.state);
    expect(view.state.doc.textBetween(st.anchor!.from, st.head!)).toBe('bravo charlie');
    view.dispatch(withHoverMeta(view.state.tr, { type: 'idle' }));
    expect(hoverStateOf(view.state).anchor).toBeNull();
  });

  it('hat mode remembers the words last formatted, across a move to another card', () => {
    const view = makeView(['alpha bravo charlie delta']);
    const card = { from: 0, to: view.state.doc.child(0).nodeSize };
    const at = posOf(view, 'alpha');
    view.dispatch(withHatMeta(view.state.tr, { type: 'enter', card, windowStart: at }));
    const span = { from: posOf(view, 'bravo'), to: posOf(view, 'bravo') + 5 };
    view.dispatch(withHatMeta(view.state.tr, { type: 'commit', span, windowStart: at }));
    expect(hatStateOf(view.state).lastFormat).toEqual(span);
    view.dispatch(view.state.tr.insertText('ZZ ', at));
    const moved = hatStateOf(view.state).lastFormat!;
    expect(view.state.doc.textBetween(moved.from, moved.to)).toBe('bravo');
    // Entering again (another card) keeps it; leaving forgets it.
    view.dispatch(withHatMeta(view.state.tr, { type: 'enter', card, windowStart: at }));
    expect(hatStateOf(view.state).lastFormat).toEqual(moved);
    view.dispatch(withHatMeta(view.state.tr, { type: 'exit' }));
    expect(hatStateOf(view.state).lastFormat).toBeNull();
  });

  it('hat mode tells marking letters from letters that are finished', () => {
    const view = makeView(['alpha bravo']);
    const card = { from: 0, to: view.state.doc.child(0).nodeSize };
    const at = posOf(view, 'alpha');
    const word = { from: at, to: at + 5 };
    view.dispatch(withHatMeta(view.state.tr, { type: 'enter', card, windowStart: at }));
    view.dispatch(withHatMeta(view.state.tr.setSelection(TextSelection.create(view.state.doc, word.from, word.to)), { type: 'pick', first: word, far: word }));
    const letters = { history: [[0], [1]], tie: null };
    view.dispatch(withHatMeta(view.state.tr, { type: 'letters', letters }));
    expect(hatStateOf(view.state)).toMatchObject({ phase: 'letters', lettersDone: false });
    view.dispatch(withHatMeta(view.state.tr, { type: 'letters', letters, done: true }));
    expect(hatStateOf(view.state)).toMatchObject({ phase: 'letters', lettersDone: true });
    view.dispatch(withHatMeta(view.state.tr, { type: 'letters', letters }));
    expect(hatStateOf(view.state).lettersDone).toBe(false);
    view.dispatch(withHatMeta(view.state.tr, { type: 'letters', letters: null }));
    expect(hatStateOf(view.state)).toMatchObject({ phase: 'span', lettersDone: false });
  });

  it('hat mode goes back to the picked span when a format is undone', () => {
    const card0 = schema.nodes['card']!.createChecked(null, [
      schema.nodes['tag']!.create({ id: newHeadingId() }, schema.text('Tag line')),
      schema.nodes['card_body']!.create(null, schema.text('alpha bravo charlie delta echo')),
    ]);
    const container = document.createElement('div');
    document.body.appendChild(container);
    const view = new EditorView(container, {
      state: EditorState.create({ doc: schema.nodes['doc']!.create(null, [card0]), plugins: [hatModePlugin(), history()] }),
    });
    const card = { from: 0, to: view.state.doc.child(0).nodeSize };
    const at = posOf(view, 'alpha');
    view.dispatch(withHatMeta(view.state.tr, { type: 'enter', card, windowStart: at }));
    const pick = (a: string, b: string) => {
      const first = { from: posOf(view, a), to: posOf(view, a) + a.length };
      const far = { from: posOf(view, b), to: posOf(view, b) + b.length };
      view.dispatch(
        withHatMeta(view.state.tr.setSelection(TextSelection.create(view.state.doc, first.from, far.to)), { type: 'pick', first, far }),
      );
    };
    // A format, as the controller applies one: the marks, the selection
    // collapsed to the end, the window moved on, and the way back.
    const format = (markName: string, advanceTo: string) => {
      const st = hatStateOf(view.state);
      const sel = view.state.selection;
      const span = { from: sel.from, to: sel.to };
      const tr = view.state.tr.addMark(span.from, span.to, schema.marks[markName]!.create(markName === 'highlight' ? { color: 'yellow' } : null));
      tr.setSelection(TextSelection.create(tr.doc, span.to));
      view.dispatch(
        withHatMeta(tr, { type: 'commit', span, windowStart: posOf(view, advanceTo), undo: { to: st, before: view.state.doc } }),
      );
      return span;
    };

    pick('bravo', 'charlie');
    const picked = hatStateOf(view.state);
    const span = format('underline_mark', 'delta');
    expect(hatStateOf(view.state)).toMatchObject({ phase: 'committed', windowStart: posOf(view, 'delta') });

    undo(view.state, view.dispatch);
    const back = hatStateOf(view.state);
    expect(back).toBe(picked);
    expect(back).toMatchObject({ phase: 'span', windowStart: at });
    expect(view.state.doc.textBetween(back.first!.from, back.far!.to)).toBe('bravo charlie');
    // The selection the history restored is the span, so a format key
    // has something to act on.
    expect(view.state.selection.from).toBe(span.from);
    expect(view.state.selection.to).toBe(span.to);

    // Two formats on the same words, then two undos: first back to
    // "formatted once", then back to the picked span.
    format('underline_mark', 'delta');
    const once = hatStateOf(view.state);
    view.dispatch(
      withHatMeta(view.state.tr.setSelection(TextSelection.create(view.state.doc, span.from, span.to)), {
        type: 'commit',
        span,
        windowStart: once.windowStart,
      }),
    );
    const st2 = hatStateOf(view.state);
    const tr2 = view.state.tr.addMark(span.from, span.to, schema.marks['highlight']!.create({ color: 'yellow' }));
    tr2.setSelection(TextSelection.create(tr2.doc, span.to));
    // Kept apart from the first format in the history, as two key
    // presses more than half a second apart are.
    tr2.setMeta('addToHistory', true).setTime(Date.now() + 5000);
    view.dispatch(withHatMeta(tr2, { type: 'commit', span, windowStart: once.windowStart, undo: { to: once, before: view.state.doc } }));
    expect(st2.phase).toBe('committed');
    undo(view.state, view.dispatch);
    expect(hatStateOf(view.state)).toBe(once);
    undo(view.state, view.dispatch);
    expect(hatStateOf(view.state)).toBe(picked);

    // An undo of something else does not disturb the mode.
    pick('delta', 'echo');
    const other = hatStateOf(view.state);
    view.dispatch(view.state.tr.insertText('ZZ ', posOf(view, 'Tag')).setTime(Date.now() + 20000));
    undo(view.state, view.dispatch);
    expect(hatStateOf(view.state).phase).not.toBe('committed');
    expect(hatStateOf(view.state).undo).toBe(other.undo);
  });
});

describe('the acronym key', () => {
  beforeEach(() => {
    settings.set('precisionKeyLatches', false);
    settings.set('highlightUnderlinedOnly', false);
    settings.set('acronymPatterns', []);
    releasePrecision();
    resetPrecisionLatch();
    resetAcronymLatch();
  });

  const lettersAt = (view: EditorView, ranges: { from: number; to: number }[]): string =>
    ranges.map((r) => view.state.doc.textBetween(r.from, r.to)).join('');
  const select = (view: EditorView, first: string, last: string): { from: number; to: number } => {
    const span = { from: posOf(view, first), to: posOf(view, last) + last.length };
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, span.from, span.to)));
    return span;
  };
  const marked = (view: EditorView, name: string): string => {
    let out = '';
    view.state.doc.descendants((node) => {
      if (node.isText && node.marks.some((m) => m.type.name === name)) out += node.text;
    });
    return out;
  };

  it('is on only while held, and is its own key', () => {
    expect(acronymHeld()).toBe(false);
    acronymKeyDown();
    expect(acronymHeld()).toBe(true);
    expect(precisionHeld()).toBe(false);
    acronymKeyUp();
    expect(acronymHeld()).toBe(false);
    acronymKeyDown();
    releasePrecision();
    expect(acronymHeld()).toBe(false);
  });

  it('with the latch setting, stays on past the first format and until the words are done with', () => {
    settings.set('precisionKeyLatches', true);
    acronymKeyDown();
    acronymKeyUp();
    expect(acronymHeld()).toBe(true);
    // The end of a pending span drops the other latches, not this one.
    resetPrecisionLatch();
    expect(acronymHeld()).toBe(true);
    resetAcronymLatch();
    expect(acronymHeld()).toBe(false);
    acronymKeyDown();
    acronymKeyDown();
    expect(acronymHeld()).toBe(false);
  });

  it('marks the first letter of each word of the span', () => {
    const view = makeView(['the United States Capitol Police said']);
    const span = { from: posOf(view, 'United'), to: posOf(view, 'Police') + 6 };
    expect(lettersAt(view, acronymRangesFor(view.state.doc, span.from, span.to, 'emphasis'))).toBe('USCP');
    expect(lettersAt(view, acronymRangesFor(view.state.doc, span.from, span.to, 'underline'))).toBe('USCP');
    expect(lettersAt(view, acronymRangesFor(view.state.doc, span.from, span.to, 'highlight'))).toBe('USCP');
    expect(acronymRangesFor(view.state.doc, span.from, span.from, 'emphasis')).toEqual([]);
  });

  it('marks the letters picked for a phrase that has them', () => {
    settings.set('acronymPatterns', [{ phrase: 'weapons of mass destruction', chars: [0, 11, 16] }]);
    const view = makeView(['about weapons of mass destruction today']);
    const span = { from: posOf(view, 'weapons'), to: posOf(view, 'destruction') + 11 };
    expect(lettersAt(view, acronymRangesFor(view.state.doc, span.from, span.to, 'emphasis'))).toBe('wmd');
  });

  it('leaves the tag out for underline and emphasis, not for highlight', () => {
    const view = makeView(['alpha bravo']);
    const from = posOf(view, 'Tag');
    const to = posOf(view, 'bravo') + 5;
    expect(lettersAt(view, acronymRangesFor(view.state.doc, from, to, 'emphasis'))).toBe('ab');
    expect(lettersAt(view, acronymRangesFor(view.state.doc, from, to, 'highlight'))).toBe('Tlab');
  });

  it('holds highlight to underlined text when that setting is on', () => {
    const view = makeView(['alpha bravo charlie delta']);
    mark(view, 'bravo charlie', 'underline_mark');
    const span = select(view, 'alpha', 'delta');
    expect(lettersAt(view, acronymRangesFor(view.state.doc, span.from, span.to, 'highlight'))).toBe('abcd');
    settings.set('highlightUnderlinedOnly', true);
    expect(lettersAt(view, acronymRangesFor(view.state.doc, span.from, span.to, 'highlight'))).toBe('bc');
    // Emphasis is not a highlight: the setting does not reach it.
    expect(lettersAt(view, acronymRangesFor(view.state.doc, span.from, span.to, 'emphasis'))).toBe('abcd');

    expect(highlightAcronym(() => 'yellow', { underlinedOnly: true })(view.state, view.dispatch)).toBe(true);
    expect(marked(view, 'highlight')).toBe('bc');
  });

  it('refuses a highlight with nothing underlined to put it on, and leaves the plain command alone', () => {
    settings.set('highlightUnderlinedOnly', true);
    const view = makeView(['alpha bravo charlie']);
    select(view, 'alpha', 'charlie');
    expect(highlightAcronym(() => 'yellow', { underlinedOnly: true })(view.state, view.dispatch)).toBe(false);
    expect(marked(view, 'highlight')).toBe('');
    expect(highlightAcronym(() => 'yellow')(view.state, view.dispatch)).toBe(true);
    expect(marked(view, 'highlight')).toBe('abc');
  });

  it('only adds: a second run changes nothing', () => {
    const view = makeView(['alpha bravo charlie']);
    const span = select(view, 'alpha', 'charlie');
    let changed = false;
    emphasizeAcronym()(view.state, (tr) => {
      changed = tr.docChanged;
      view.dispatch(tr);
    });
    expect(changed).toBe(true);
    expect(marked(view, 'emphasis_mark')).toBe('abc');
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, span.from, span.to)));
    emphasizeAcronym()(view.state, (tr) => {
      changed = tr.docChanged;
    });
    expect(changed).toBe(false);
  });
});
