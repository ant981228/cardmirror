// @vitest-environment jsdom
/**
 * Hat mode's rules, with no layout: which letters are hats, which
 * words a window labels and how it moves, how letters mark the inside
 * of a word, and the mode's plugin state through edits.
 */
import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { schema, newHeadingId } from '../../src/schema/index.js';
import {
  MIN_TRIMMED_WINDOW,
  NO_LETTERS,
  assignHats,
  hatAlphabet,
  markLetter,
  markedIndices,
  markedRuns,
  moveWindow,
  sentenceEndsAfter,
  unmarkLast,
  windowCount,
  wordIndexAt,
  type LetterState,
} from '../../src/editor/hat-mode-core.js';
import { hatModePlugin, hatStateOf, withHatMeta } from '../../src/editor/hat-mode-plugin.js';
import { flatText, wordsIn, type TextBlock } from '../../src/editor/text-units.js';

const blocksOf = (...paras: string[]): TextBlock[] => {
  let start = 10;
  return paras.map((text) => {
    const b = { start, text };
    start += text.length + 2;
    return b;
  });
};
const textOf = (blocks: TextBlock[], w: { from: number; to: number }): string => {
  const b = blocks.find((x) => w.from >= x.start && w.to <= x.start + x.text.length)!;
  return b.text.slice(w.from - b.start, w.to - b.start);
};

const LONG =
  'One two three four five six seven eight nine ten eleven twelve thirteen fourteen. ' +
  'Fifteen sixteen seventeen eighteen nineteen twenty twentyone twentytwo twentythree twentyfour twentyfive twentysix twentyseven twentyeight twentynine thirty.';

describe('the hat alphabet', () => {
  it('hands out the home positions first, and each of the 21 reachable letters once', () => {
    const a = hatAlphabet('homerow');
    expect(a.slice(0, 7).join('')).toBe('asdfjgh');
    expect(a.length).toBe(21);
    expect(new Set(a).size).toBe(21);
    expect(hatAlphabet('alphabetical').join('')).toBe('abcdefghjmnqrstuvwxyz');
  });

  it('keeps the right hand\'s other keys for the mode: K L ; format, I O P move the labels', () => {
    for (const order of ['homerow', 'alphabetical'] as const) {
      const a = hatAlphabet(order);
      for (const c of 'kliop') expect(a).not.toContain(c);
    }
  });

  it('leaves out letters bound to a command as a bare key', () => {
    const a = hatAlphabet('homerow', new Set(['s', 'x']));
    expect(a).not.toContain('s');
    expect(a).not.toContain('x');
    expect(a.length).toBe(19);
  });
});

describe('the window', () => {
  it('labels one word per letter, in reading order', () => {
    const blocks = blocksOf('alpha bravo charlie delta');
    const words = wordsIn(blocks);
    const hats = assignHats(blocks, words, 0, hatAlphabet('homerow'), false);
    expect(hats.map((h) => `${h.letter}:${textOf(blocks, h)}`)).toEqual(['a:alpha', 's:bravo', 'd:charlie', 'f:delta']);
  });

  it('is cut back to the last sentence end when that leaves enough words', () => {
    const blocks = blocksOf(LONG);
    const words = wordsIn(blocks);
    const alphabet = hatAlphabet('homerow');
    const full = assignHats(blocks, words, 0, alphabet, false);
    expect(full.length).toBe(21);
    const trimmed = assignHats(blocks, words, 0, alphabet, true);
    expect(trimmed.length).toBe(14);
    expect(textOf(blocks, trimmed[trimmed.length - 1]!)).toBe('fourteen');
    expect(trimmed.length).toBeGreaterThanOrEqual(MIN_TRIMMED_WINDOW);
  });

  it('is not cut back below the minimum', () => {
    const blocks = blocksOf('Short one. ' + LONG);
    const words = wordsIn(blocks);
    const hats = assignHats(blocks, words, 0, hatAlphabet('homerow'), true);
    // The only sentence end in reach leaves two words, or sixteen.
    expect(hats.length).toBe(16);
  });

  it('takes what is left at the end of the card', () => {
    const blocks = blocksOf('alpha bravo charlie');
    const words = wordsIn(blocks);
    expect(assignHats(blocks, words, 1, hatAlphabet('homerow'), true).length).toBe(2);
    expect(assignHats(blocks, words, 5, hatAlphabet('homerow'), true)).toEqual([]);
  });

  it('gives the same hats for the same start, whatever came before', () => {
    const blocks = blocksOf(LONG);
    const words = wordsIn(blocks);
    const alphabet = hatAlphabet('homerow');
    expect(assignHats(blocks, words, 3, alphabet, true)).toEqual(assignHats(blocks, words, 3, alphabet, true));
  });

  it('knows a sentence end from a comma, and counts a paragraph end', () => {
    const blocks = blocksOf('It works, mostly. "Quoted end." Next', 'New paragraph');
    const words = wordsIn(blocks);
    const at = (w: string) => words.findIndex((x) => textOf(blocks, x) === w);
    expect(sentenceEndsAfter(blocks, words, at('works'))).toBe(false);
    expect(sentenceEndsAfter(blocks, words, at('mostly'))).toBe(true);
    expect(sentenceEndsAfter(blocks, words, at('end'))).toBe(true);
    expect(sentenceEndsAfter(blocks, words, at('Next'))).toBe(true);
  });

  it('finds the word at or after a position', () => {
    const blocks = blocksOf('alpha bravo charlie');
    const words = wordsIn(blocks);
    expect(wordIndexAt(words, 10)).toBe(0);
    expect(wordIndexAt(words, 13)).toBe(0);
    expect(wordIndexAt(words, 15)).toBe(1);
    expect(wordIndexAt(words, 999)).toBe(2);
  });
});

describe('moving the window', () => {
  const blocks = blocksOf('one two three four', 'five six seven', 'eight nine');
  const words = wordsIn(blocks);
  const go = (start: number, size: number, m: Parameters<typeof moveWindow>[4]) => moveWindow(blocks, words, start, size, m, 26);

  it('forward by one window, and nowhere at the end of the card', () => {
    expect(go(0, 4, 'next')).toBe(4);
    expect(go(7, 2, 'next')).toBeNull();
  });

  it('back by a full alphabet, clamped to the start', () => {
    expect(go(6, 3, 'prev')).toBe(0);
    expect(go(0, 4, 'prev')).toBeNull();
  });

  it('a step back undoes a step forward, sentence trimming included', () => {
    const long = blocksOf(LONG);
    const ws = wordsIn(long);
    const n = hatAlphabet('homerow').length;
    for (const trim of [true, false]) {
      let start = 0;
      const visited = [start];
      for (;;) {
        const next = moveWindow(long, ws, start, windowCount(long, ws, start, n, trim), 'next', n, trim);
        if (next === null) break;
        visited.push(next);
        start = next;
      }
      expect(visited.length).toBeGreaterThan(1);
      for (let i = visited.length - 1; i > 0; i--) {
        const back = moveWindow(long, ws, visited[i]!, windowCount(long, ws, visited[i]!, n, trim), 'prev', n, trim);
        expect(back).toBe(visited[i - 1]);
      }
    }
  });

  it('to the next and previous paragraph', () => {
    expect(go(1, 3, 'nextParagraph')).toBe(4);
    expect(go(4, 3, 'nextParagraph')).toBe(7);
    expect(go(7, 2, 'nextParagraph')).toBeNull();
    // From inside a paragraph: its own start. From its start: the one before.
    expect(go(5, 2, 'prevParagraph')).toBe(4);
    expect(go(4, 3, 'prevParagraph')).toBe(0);
    expect(go(0, 4, 'prevParagraph')).toBeNull();
  });

  it('home', () => {
    expect(go(5, 2, 'home')).toBe(0);
    expect(go(0, 4, 'home')).toBeNull();
  });
});

describe('inside a word', () => {
  const type = (word: string, keys: (string | [string, 'shift'])[]): LetterState => {
    let s = NO_LETTERS;
    for (const k of keys) {
      const next = Array.isArray(k) ? markLetter(word, s, k[0], true) : markLetter(word, s, k, false);
      expect(next, `key ${String(k)} in ${word}`).not.toBeNull();
      s = next!;
    }
    return s;
  };
  const marked = (word: string, s: LetterState): string =>
    markedRuns(s)
      .map((r) => word.slice(r.from, r.to))
      .join('+');

  it('United: u marks the capital U', () => {
    expect(marked('United', type('United', ['u']))).toBe('U');
  });

  it('proliferation: p, then Shift-f, marks the prefix through f', () => {
    expect(marked('proliferation', type('proliferation', ['p', ['f', 'shift']]))).toBe('prolif');
  });

  it('nonproliferation: n then 2 moves the mark to the second n', () => {
    const s = type('nonproliferation', ['n', '2']);
    expect(markedIndices(s)).toEqual([2]);
  });

  it('weapons: w and s mark two letters that are not next to each other', () => {
    const s = type('weapons', ['w', 's']);
    expect(markedRuns(s)).toEqual([
      { from: 0, to: 1 },
      { from: 6, to: 7 },
    ]);
    expect(marked('weapons', s)).toBe('w+s');
  });

  it('typing a prefix in order never needs a digit', () => {
    const s = type('proliferation', ['p', 'r', 'o', 'l', 'i']);
    expect(marked('proliferation', s)).toBe('proli');
  });

  it('shows a tie only when the letter repeats among unmarked letters', () => {
    expect(type('weapons', ['w']).tie).toBeNull();
    const s = type('nonproliferation', ['n']);
    expect(s.tie?.candidates).toEqual([0, 2, 15]);
    // Any other key accepts the leftmost and clears the tie.
    const next = markLetter('nonproliferation', s, 'p', false)!;
    expect(markedIndices(next)).toEqual([0, 3]);
    expect(next.tie).toBeNull();
  });

  it('a digit can be changed while the tie is showing', () => {
    let s = type('nonproliferation', ['n', '2']);
    s = markLetter('nonproliferation', s, '3', false)!;
    expect(markedIndices(s)).toEqual([15]);
    expect(markLetter('nonproliferation', s, '7', false)).toBeNull();
  });

  it('Shift with a repeated letter stops at the first one after the last mark, and a digit moves it', () => {
    // b a n a n a s: from b through the first a, then the digit picks.
    let s = type('bananas', ['b', ['a', 'shift']]);
    expect(marked('bananas', s)).toBe('ba');
    s = markLetter('bananas', s, '2', false)!;
    expect(marked('bananas', s)).toBe('bana');
    s = markLetter('bananas', s, '3', false)!;
    expect(marked('bananas', s)).toBe('banana');
  });

  it('Shift ranges continue from where the last one ended', () => {
    const s = type('proliferation', ['p', ['l', 'shift'], ['r', 'shift']]);
    expect(marked('proliferation', s)).toBe('prolifer');
  });

  it('Backspace undoes one key, a whole Shift range at a time', () => {
    let s = type('proliferation', ['p', ['f', 'shift']]);
    s = unmarkLast(s);
    expect(marked('proliferation', s)).toBe('p');
    s = unmarkLast(s);
    expect(markedIndices(s)).toEqual([]);
  });

  it('marks a digit character when no tie is showing', () => {
    expect(marked('H2O', type('H2O', ['2']))).toBe('2');
    expect(marked('H2O', type('H2O', ['h', ['o', 'shift']]))).toBe('H2O');
  });

  it('refuses a letter the word does not have, and a second mark of a letter that is used up', () => {
    expect(markLetter('weapons', NO_LETTERS, 'z', false)).toBeNull();
    const s = type('weapons', ['w']);
    expect(markLetter('weapons', s, 'w', false)).toBeNull();
  });

  it('ignores case in both directions', () => {
    expect(marked('NATO', type('NATO', ['n', 'a']))).toBe('NA');
    expect(marked('nato', type('nato', ['N']))).toBe('n');
  });
});

describe('the mode through edits', () => {
  const BODY = 'alpha bravo charlie delta echo';
  function makeView(): { view: EditorView; card: { from: number; to: number }; body: number } {
    const doc = schema.nodes['doc']!.create(null, [
      schema.nodes['card']!.createChecked(null, [
        schema.nodes['tag']!.create({ id: newHeadingId() }, schema.text('Tag')),
        schema.nodes['card_body']!.create(null, schema.text(BODY)),
      ]),
      schema.nodes['paragraph']!.create(null, schema.text('after')),
    ]);
    const container = document.createElement('div');
    document.body.appendChild(container);
    const view = new EditorView(container, { state: EditorState.create({ doc, plugins: [hatModePlugin()] }) });
    const cardNode = doc.firstChild!;
    let body = -1;
    doc.descendants((n, pos) => {
      if (body < 0 && n.type.name === 'card_body') body = pos + 1;
      return body < 0;
    });
    return { view, card: { from: 0, to: cardNode.nodeSize }, body };
  }
  const word = (body: number, w: string) => ({ from: body + BODY.indexOf(w), to: body + BODY.indexOf(w) + w.length });

  it('puts a class on the card while the mode is on, and takes it off', () => {
    const { view, card, body } = makeView();
    view.dispatch(withHatMeta(view.state.tr, { type: 'enter', card, windowStart: body }));
    expect(view.dom.querySelector('.pmd-card')!.classList.contains('pmd-hatmode-card')).toBe(true);
    view.dispatch(withHatMeta(view.state.tr, { type: 'exit' }));
    expect(view.dom.querySelector('.pmd-hatmode-card')).toBeNull();
    expect(hatStateOf(view.state).active).toBe(false);
  });

  it('maps the window, the span and the card through an insertion', () => {
    const { view, card, body } = makeView();
    view.dispatch(withHatMeta(view.state.tr, { type: 'enter', card, windowStart: word(body, 'bravo').from }));
    view.dispatch(withHatMeta(view.state.tr, { type: 'pick', first: word(body, 'bravo'), far: word(body, 'delta') }));
    view.dispatch(view.state.tr.insertText('XX ', body));
    const st = hatStateOf(view.state);
    const t = (w: { from: number; to: number }) => view.state.doc.textBetween(w.from, w.to);
    expect(st.phase).toBe('span');
    expect(t(st.first!)).toBe('bravo');
    expect(t(st.far!)).toBe('delta');
    expect(view.state.doc.textBetween(st.windowStart, st.windowStart + 5)).toBe('bravo');
    expect(st.card!.to - st.card!.from).toBe(card.to - card.from + 3);
  });

  it('drops the span when one of its words is deleted, and stays in the mode', () => {
    const { view, card, body } = makeView();
    view.dispatch(withHatMeta(view.state.tr, { type: 'enter', card, windowStart: body }));
    const far = word(body, 'delta');
    view.dispatch(withHatMeta(view.state.tr, { type: 'pick', first: word(body, 'bravo'), far }));
    view.dispatch(view.state.tr.delete(far.from, far.to));
    const st = hatStateOf(view.state);
    expect(st.active).toBe(true);
    expect(st.phase).toBe('window');
    expect(st.first).toBeNull();
  });

  it('forgets letter marks when the word is edited', () => {
    const { view, card, body } = makeView();
    const w = word(body, 'charlie');
    view.dispatch(withHatMeta(view.state.tr, { type: 'enter', card, windowStart: body }));
    view.dispatch(withHatMeta(view.state.tr, { type: 'pick', first: w, far: w }));
    view.dispatch(withHatMeta(view.state.tr, { type: 'letters', letters: markLetter('charlie', NO_LETTERS, 'c', false) }));
    expect(hatStateOf(view.state).phase).toBe('letters');
    view.dispatch(view.state.tr.insertText('z', w.from + 2));
    const st = hatStateOf(view.state);
    expect(st.letters).toBe(NO_LETTERS);
    expect(st.phase).toBe('span');
  });

  it('leaves the mode when the card itself is deleted', () => {
    const { view, card, body } = makeView();
    view.dispatch(withHatMeta(view.state.tr, { type: 'enter', card, windowStart: body }));
    view.dispatch(view.state.tr.delete(card.from, card.to));
    expect(hatStateOf(view.state).active).toBe(false);
  });

  it('a selection made some other way ends a pending span', () => {
    const { view, card, body } = makeView();
    const w = word(body, 'bravo');
    view.dispatch(withHatMeta(view.state.tr, { type: 'enter', card, windowStart: body }));
    view.dispatch(withHatMeta(view.state.tr, { type: 'pick', first: w, far: w }));
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, body + 1)));
    expect(hatStateOf(view.state).phase).toBe('window');
  });

  it('remembers the committed span and the advanced window', () => {
    const { view, card, body } = makeView();
    const w = word(body, 'bravo');
    view.dispatch(withHatMeta(view.state.tr, { type: 'enter', card, windowStart: body }));
    view.dispatch(withHatMeta(view.state.tr, { type: 'commit', span: w, windowStart: word(body, 'charlie').from }));
    const st = hatStateOf(view.state);
    expect(st.phase).toBe('committed');
    expect(view.state.doc.textBetween(st.lastSpan!.from, st.lastSpan!.to)).toBe('bravo');
    expect(view.state.doc.textBetween(st.windowStart, st.windowStart + 7)).toBe('charlie');
  });

  it('flatText keeps one character per document position', () => {
    const { view } = makeView();
    const bodyNode = view.state.doc.firstChild!.child(1);
    expect(flatText(bodyNode)).toBe(BODY);
  });
});
