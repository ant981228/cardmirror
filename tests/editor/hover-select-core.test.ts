// @vitest-environment jsdom
/**
 * Hover select's rules, with no pointer and no layout: the unit
 * lookups it shares with the mouse-selection plugin, where the two
 * ends of a span land, word stepping for the wheel, reading a wheel
 * stream, the slot keys and typing lock, and the span's plugin state
 * through edits.
 */
import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { schema, newHeadingId } from '../../src/schema/index.js';
import { bareUnitAtDocPos, queryUnitAtDocPos, wordSelectionPlugin } from '../../src/editor/word-selection-plugin.js';
import {
  nextWordEnd,
  pointedUnit,
  prevWordStart,
  stepBounds,
  textBlocksIn,
  unitAt,
  wordsIn,
} from '../../src/editor/text-units.js';
import {
  WheelReader,
  anchorAt,
  headForPointer,
  isTypingKey,
  resolveSlots,
  slotOf,
  spanFor,
  typingLocked,
  wheelStep,
  type HoverAnchor,
  type KeyLike,
  type WheelLike,
} from '../../src/editor/hover-select-core.js';
import { applyHoverState, hoverSelectKey, hoverSelectPlugin, hoverStateOf, withHoverMeta } from '../../src/editor/hover-select-plugin.js';

const P1 = 'nuclear deterrence fails. This matters';
const P2 = "Critics respond that H2O costs 1,234 dollars — it's true.";

function makeView(paras: string[] = [P1, P2], extra: string[] = []): EditorView {
  const card = (texts: string[]) =>
    schema.nodes['card']!.createChecked(null, [
      schema.nodes['tag']!.create({ id: newHeadingId() }, schema.text('Tag line')),
      ...texts.map((t) => schema.nodes['card_body']!.create(null, schema.text(t))),
    ]);
  const cards = [card(paras)];
  if (extra.length) cards.push(card(extra));
  const doc = schema.nodes['doc']!.create(null, cards);
  const container = document.createElement('div');
  document.body.appendChild(container);
  return new EditorView(container, {
    state: EditorState.create({ doc, plugins: [wordSelectionPlugin, hoverSelectPlugin()] }),
  });
}

/** Doc position of the start of the nth card body. */
function bodyStart(view: EditorView, n = 0): number {
  let found = -1;
  let i = 0;
  view.state.doc.descendants((node, pos) => {
    if (found < 0 && node.type.name === 'card_body' && i++ === n) found = pos + 1;
    return found < 0;
  });
  return found;
}

const text = (view: EditorView, from: number, to: number): string =>
  view.state.doc.textBetween(Math.min(from, to), Math.max(from, to), '¶');

describe('unit lookups', () => {
  it('answer what the mouse-selection plugin answers, at every position', () => {
    const view = makeView();
    const doc = view.state.doc;
    for (let pos = 0; pos <= doc.content.size; pos++) {
      const bare = bareUnitAtDocPos(view, pos);
      const mine = unitAt(doc, pos);
      expect(mine ? { from: mine.from, to: mine.to } : null).toEqual(bare);
      const query = queryUnitAtDocPos(view, pos);
      const absorbed = unitAt(doc, pos, true);
      expect(absorbed ? { from: absorbed.from, to: absorbed.to } : null).toEqual(query);
    }
  });

  it('treats a letter-digit run as one word and a grouped number as three units', () => {
    const view = makeView();
    const doc = view.state.doc;
    const b = bodyStart(view, 1);
    const h2o = unitAt(doc, b + P2.indexOf('H2O') + 1)!;
    expect(text(view, h2o.from, h2o.to)).toBe('H2O');
    const one = unitAt(doc, b + P2.indexOf('1,234'))!;
    expect(text(view, one.from, one.to)).toBe('1');
    const apostrophe = unitAt(doc, b + P2.indexOf("it's") + 2)!;
    expect(text(view, apostrophe.from, apostrophe.to)).toBe("it's");
  });

  it('aims a pointer over a gap at a word, never at the gap', () => {
    const view = makeView();
    const doc = view.state.doc;
    const b = bodyStart(view);
    // Position at the left edge of the space after "nuclear".
    const left = pointedUnit(doc, b + 7)!;
    expect(text(view, left.from, left.to)).toBe('nuclear');
    for (let pos = b; pos < b + P1.length; pos++) {
      const u = pointedUnit(doc, pos)!;
      expect(u.cls).not.toBe('space');
    }
  });

  it('lists the words of a card in reading order', () => {
    const view = makeView();
    const doc = view.state.doc;
    const bounds = stepBounds(doc, bodyStart(view))!;
    const words = wordsIn(textBlocksIn(doc, bounds.from, bounds.to)).map((w) => text(view, w.from, w.to));
    expect(words.slice(0, 8)).toEqual(['Tag', 'line', 'nuclear', 'deterrence', 'fails', 'This', 'matters', 'Critics']);
  });
});

describe('where the ends land', () => {
  const setup = () => {
    const view = makeView();
    const b = bodyStart(view);
    return { view, doc: view.state.doc, b, at: (s: string, into = 1) => b + P1.indexOf(s) + into };
  };
  const spanText = (view: EditorView, a: HoverAnchor, head: number): string => {
    const s = spanFor(a, head);
    return text(view, s.anchor, s.head);
  };

  it('word anchor, word far end: both words whole, in either direction', () => {
    const { view, doc, at } = setup();
    const a = anchorAt(doc, at('deterrence', 3), false)!;
    expect(spanText(view, a, headForPointer(doc, a, at('This', 2), false))).toBe('deterrence fails. This');
    expect(spanText(view, a, headForPointer(doc, a, at('nuclear', 2), false))).toBe('nuclear deterrence ');
  });

  it('a far end back inside the anchor word leaves the anchor word', () => {
    const { view, doc, at } = setup();
    const a = anchorAt(doc, at('deterrence', 3), false)!;
    expect(spanText(view, a, headForPointer(doc, a, at('deterrence', 8), false))).toBe('deterrence ');
    expect(spanText(view, a, headForPointer(doc, a, at('deterrence', 8), true))).toBe('deterrence ');
  });

  it('word anchor, exact far end', () => {
    const { view, doc, at } = setup();
    const a = anchorAt(doc, at('nuclear', 2), false)!;
    expect(spanText(view, a, headForPointer(doc, a, at('deterrence', 5), true))).toBe('nuclear deter');
  });

  it('exact anchor, word far end', () => {
    const { view, doc, at } = setup();
    const a = anchorAt(doc, at('nuclear', 3), true)!;
    expect(a.exact).toBe(true);
    expect(spanText(view, a, headForPointer(doc, a, at('deterrence', 5), false))).toBe('lear deterrence');
    // Leftward: to the far word's outer edge.
    const b = anchorAt(doc, at('fails', 2), true)!;
    expect(spanText(view, b, headForPointer(doc, b, at('nuclear', 3), false))).toBe('nuclear deterrence fa');
  });

  it('exact anchor, exact far end: exactly the characters between', () => {
    const { view, doc, at } = setup();
    const a = anchorAt(doc, at('nuclear', 3), true)!;
    expect(spanText(view, a, headForPointer(doc, a, at('deterrence', 5), true))).toBe('lear deter');
    expect(spanText(view, a, headForPointer(doc, a, at('nuclear', 1), true))).toBe('uc');
  });

  it('anchors on the nearest word when the pointer is over a gap', () => {
    const { view, doc, b } = setup();
    const a = anchorAt(doc, b + 7, false)!; // left edge of the space after "nuclear"
    expect(text(view, a.from, a.to)).toBe('nuclear ');
  });
});

describe('wheel steps', () => {
  const setup = (precise = false) => {
    const view = makeView();
    const doc = view.state.doc;
    const b = bodyStart(view);
    const bounds = stepBounds(doc, b)!;
    const blocks = textBlocksIn(doc, bounds.from, bounds.to);
    const a = anchorAt(doc, b + 2, precise)!;
    const roll = (head: number, dir: 1 | -1, exact = false) => wheelStep(blocks, a, head, dir, exact ? 'char' : 'word', bounds);
    const show = (head: number): string => {
      const s = spanFor(a, head);
      return text(view, s.anchor, s.head);
    };
    return { view, doc, b, a, bounds, blocks, roll, show };
  };

  it('follows the design table: one word per notch, punctuation crossed with the word', () => {
    const { a, roll, show } = setup();
    let head = a.point;
    expect(show(head)).toBe('nuclear ');
    head = roll(head, 1).head;
    expect(show(head)).toBe('nuclear deterrence');
    head = roll(head, 1).head;
    expect(show(head)).toBe('nuclear deterrence fails');
    const third = roll(head, 1).head;
    expect(show(third)).toBe('nuclear deterrence fails. This');
    // Two notches, then one more with precision held: the full stop.
    const exact = roll(head, 1, true).head;
    expect(show(exact)).toBe('nuclear deterrence fails.');
  });

  it('never rests the far end on a space', () => {
    const { a, roll, doc } = setup();
    let head = a.point;
    for (let i = 0; i < 6; i++) {
      const r = roll(head, 1);
      if (!r.moved) break;
      head = r.head;
      expect(doc.textBetween(head - 1, head)).not.toBe(' ');
    }
  });

  it('rolling back shrinks to the anchor word, then grows the other way', () => {
    const view = makeView();
    const doc = view.state.doc;
    const b = bodyStart(view);
    const bounds = stepBounds(doc, b)!;
    const blocks = textBlocksIn(doc, bounds.from, bounds.to);
    const a = anchorAt(doc, b + P1.indexOf('fails') + 1, false)!;
    const show = (head: number): string => {
      const s = spanFor(a, head);
      return text(view, s.anchor, s.head);
    };
    let head = wheelStep(blocks, a, a.point, 1, 'word', bounds).head;
    expect(show(head)).toBe('fails. This');
    head = wheelStep(blocks, a, head, -1, 'word', bounds).head;
    expect(show(head)).toBe('fails');
    head = wheelStep(blocks, a, head, -1, 'word', bounds).head;
    expect(show(head)).toBe('deterrence fails');
    head = wheelStep(blocks, a, head, -1, 'word', bounds).head;
    expect(show(head)).toBe('nuclear deterrence fails');
    // And back toward the anchor from the left.
    head = wheelStep(blocks, a, head, 1, 'word', bounds).head;
    expect(show(head)).toBe('deterrence fails');
  });

  it('crosses paragraphs but stops at the end of the card', () => {
    const view = makeView([P1, P2], ['Another card body here']);
    const doc = view.state.doc;
    const b = bodyStart(view);
    const bounds = stepBounds(doc, b)!;
    const blocks = textBlocksIn(doc, bounds.from, bounds.to);
    const a = anchorAt(doc, b + P1.indexOf('matters') + 1, false)!;
    let head = wheelStep(blocks, a, a.point, 1, 'word', bounds).head;
    expect(text(view, a.from, head)).toBe('matters¶Critics');
    let moved = true;
    let guard = 0;
    while (moved && guard++ < 50) {
      const r = wheelStep(blocks, a, head, 1, 'word', bounds);
      moved = r.moved;
      head = r.head;
    }
    expect(text(view, a.from, head).endsWith('true')).toBe(true);
    expect(head).toBeLessThanOrEqual(bounds.to);
    expect(text(view, a.from, head)).not.toContain('Another');
  });

  it('steps from an exact anchor without widening it to its word', () => {
    const { a, roll, show } = setup(true);
    expect(a.exact).toBe(true);
    const head = roll(a.point, 1).head;
    expect(show(head)).toBe('clear');
  });

  it('word-boundary scans agree with each other', () => {
    const { blocks, b } = setup();
    expect(nextWordEnd(blocks, b)).toBe(b + 'nuclear'.length);
    expect(prevWordStart(blocks, b + 9)).toBe(b + 8);
  });
});

describe('reading the wheel', () => {
  const ev = (over: Partial<WheelLike>): WheelLike => ({ deltaY: 100, deltaX: 0, deltaMode: 0, ctrlKey: false, timeStamp: 0, ...over });
  const auto = { mode: 'auto' as const, stepSize: 100 };

  it('one notch of an ordinary wheel is one step, in either direction', () => {
    const r = new WheelReader();
    expect(r.read(ev({ deltaY: 100, wheelDeltaY: -120, timeStamp: 0 }), auto)).toBe(1);
    expect(r.read(ev({ deltaY: -100, wheelDeltaY: 120, timeStamp: 400 }), auto)).toBe(-1);
  });

  it('a notched wheel that reports small accelerated pixels still steps once per notch', () => {
    const r = new WheelReader();
    expect(r.read(ev({ deltaY: 4.2, wheelDeltaY: -120, timeStamp: 0 }), auto)).toBe(1);
    expect(r.read(ev({ deltaY: 12.6, wheelDeltaY: -120, timeStamp: 300 }), auto)).toBe(1);
  });

  it('line-mode deltas are scaled so one notch is one step', () => {
    const r = new WheelReader();
    expect(r.read(ev({ deltaY: 3, deltaMode: 1, timeStamp: 0 }), auto)).toBe(1);
  });

  it('a trackpad stream scrolls the page in auto mode, for the whole gesture', () => {
    const r = new WheelReader();
    let t = 0;
    const stream = [2, 6, 14, 31, 58, 72, 60, 40, 22, 9, 3];
    for (const d of stream) {
      expect(r.read(ev({ deltaY: d, wheelDeltaY: -d * 3, timeStamp: (t += 16) }), auto)).toBeNull();
    }
    // A sideways component marks a trackpad too.
    const r2 = new WheelReader();
    expect(r2.read(ev({ deltaY: 100, deltaX: 3, wheelDeltaY: -300, timeStamp: 0 }), auto)).toBeNull();
  });

  it('a new gesture is judged afresh', () => {
    const r = new WheelReader();
    expect(r.read(ev({ deltaY: 3, wheelDeltaY: -9, timeStamp: 0 }), auto)).toBeNull();
    expect(r.read(ev({ deltaY: 100, wheelDeltaY: -120, timeStamp: 1000 }), auto)).toBe(1);
  });

  it('accumulates a smooth wheel up to the step size and resets on reversal', () => {
    const r = new WheelReader();
    const on = { mode: 'on' as const, stepSize: 100 };
    // Forced on, a pixel stream needs three times the step size.
    let steps = 0;
    for (let i = 0; i < 10; i++) steps += r.read(ev({ deltaY: 30, wheelDeltaY: -90, timeStamp: i * 150 }), on) ?? 0;
    expect(steps).toBe(1);
    const back = r.read(ev({ deltaY: -30, wheelDeltaY: 90, timeStamp: 1600 }), on);
    expect(back).toBe(0);
  });

  it('limits a free-spinning wheel to one step every 20 ms', () => {
    const r = new WheelReader();
    let steps = 0;
    for (let i = 0; i < 40; i++) steps += r.read(ev({ deltaY: 100, wheelDeltaY: -120, timeStamp: i * 2 }), auto) ?? 0;
    // 80 ms of spinning: the first notch, then one per 20 ms.
    expect(steps).toBeGreaterThanOrEqual(4);
    expect(steps).toBeLessThanOrEqual(5);
  });

  it('leaves Ctrl plus wheel to zoom, and does nothing when off', () => {
    const r = new WheelReader();
    expect(r.read(ev({ ctrlKey: true, wheelDeltaY: -120 }), auto)).toBeNull();
    expect(r.read(ev({ wheelDeltaY: -120 }), { mode: 'off', stepSize: 100 })).toBeNull();
  });
});

describe('slot keys and the typing lock', () => {
  const key = (over: Partial<KeyLike>): KeyLike => ({
    key: '',
    code: '',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    chord: '',
    ...over,
  });
  const cfg = { preset: 'frow' as const, fRowStart: 8, homeRowStart: 'a', custom: ['F8', 'F9', 'F10', 'F11'] };

  it('the F row from F8 keeps underline, emphasis and highlight where they are', () => {
    const slots = resolveSlots(cfg);
    expect(slots.map((s) => s.label)).toEqual(['F8', 'F9', 'F10', 'F11']);
    expect(slotOf(slots, key({ key: 'F9', code: 'F9', chord: 'F9' }))).toBe(1);
    expect(slotOf(slots, key({ key: 'F11', code: 'F11', chord: 'F11' }))).toBe(3);
    expect(typingLocked(slots, false)).toBe(false);
    expect(typingLocked(slots, true)).toBe(true);
  });

  it('a chord on a slot key passes through', () => {
    const slots = resolveSlots(cfg);
    expect(slotOf(slots, key({ key: 'F11', code: 'F11', altKey: true, chord: 'Alt-F11' }))).toBe(-1);
    expect(slotOf(slots, key({ key: 'F11', code: 'F11', ctrlKey: true, chord: 'Mod-F11' }))).toBe(-1);
  });

  it('the home row is matched by physical position and locks typing', () => {
    const slots = resolveSlots({ ...cfg, preset: 'homerow' });
    expect(slots.map((s) => s.label)).toEqual(['A', 'S', 'D', 'F']);
    // A Dvorak layout produces "o" from the key in the S position.
    expect(slotOf(slots, key({ key: 'o', code: 'KeyS', chord: 'o' }))).toBe(1);
    expect(typingLocked(slots, false)).toBe(true);
    const fromJ = resolveSlots({ ...cfg, preset: 'homerow', homeRowStart: 'j' });
    expect(fromJ.map((s) => s.label)).toEqual(['J', 'K', 'L', ';']);
  });

  it('a damaged setting still yields four working keys', () => {
    expect(resolveSlots({ ...cfg, fRowStart: 40 }).map((s) => s.label)).toEqual(['F8', 'F9', 'F10', 'F11']);
    expect(resolveSlots({ ...cfg, preset: 'homerow', homeRowStart: 'z' }).map((s) => s.label)).toEqual(['A', 'S', 'D', 'F']);
  });

  it('custom slots match whole chords and lock typing only for printing keys', () => {
    const slots = resolveSlots({ ...cfg, preset: 'custom', custom: ['Alt-q', 'F2', 'd', ''] });
    expect(slotOf(slots, key({ key: 'q', code: 'KeyQ', altKey: true, chord: 'Alt-q' }))).toBe(0);
    expect(slotOf(slots, key({ key: 'd', code: 'KeyD', chord: 'd' }))).toBe(2);
    expect(slotOf(slots, key({ key: '', code: '', chord: '' }))).toBe(-1);
    expect(typingLocked(slots, false)).toBe(true);
    expect(typingLocked(resolveSlots({ ...cfg, preset: 'custom', custom: ['Alt-q', 'F2', 'F3', 'F4'] }), false)).toBe(false);
  });

  it('knows a typing key from a shortcut', () => {
    expect(isTypingKey(key({ key: 'a' }))).toBe(true);
    expect(isTypingKey(key({ key: 'Enter' }))).toBe(true);
    expect(isTypingKey(key({ key: 'z', ctrlKey: true }))).toBe(false);
    expect(isTypingKey(key({ key: 'ArrowLeft' }))).toBe(false);
    expect(isTypingKey(key({ key: 'F9' }))).toBe(false);
  });
});

describe('the span through edits', () => {
  const start = (view: EditorView, word: string): HoverAnchor => {
    const doc = view.state.doc;
    const a = anchorAt(doc, bodyStart(view) + P1.indexOf(word) + 1, false)!;
    const s = spanFor(a, a.point);
    view.dispatch(
      withHoverMeta(view.state.tr.setSelection(TextSelection.create(doc, s.anchor, s.head)), {
        type: 'start',
        anchor: a,
        head: a.point,
        before: { anchor: 1, head: 1 },
      }),
    );
    return a;
  };

  it('maps both ends through an insertion before the span', () => {
    const view = makeView();
    const a = start(view, 'deterrence');
    const head = bodyStart(view) + P1.indexOf('fails') + 5;
    const s = spanFor(a, head);
    view.dispatch(withHoverMeta(view.state.tr.setSelection(TextSelection.create(view.state.doc, s.anchor, s.head)), { type: 'head', head }));
    view.dispatch(view.state.tr.insertText('XX ', bodyStart(view)));
    const st = hoverStateOf(view.state);
    expect(st.phase).toBe('pending');
    expect(text(view, st.anchor!.from, st.anchor!.to)).toBe('deterrence ');
    expect(text(view, st.anchor!.from, st.head!)).toBe('deterrence fails');
  });

  it('keeps the anchor word whole when text is typed inside the span', () => {
    const view = makeView();
    start(view, 'deterrence');
    const st0 = hoverStateOf(view.state);
    view.dispatch(view.state.tr.insertText('zz', st0.anchor!.from + 3));
    const st = hoverStateOf(view.state);
    expect(st.phase).toBe('pending');
    expect(text(view, st.anchor!.from, st.anchor!.to)).toBe('detzzerrence ');
  });

  it('drops the span, and says why, when the anchor word is deleted', () => {
    const view = makeView();
    start(view, 'deterrence');
    const st0 = hoverStateOf(view.state);
    view.dispatch(view.state.tr.delete(st0.anchor!.from - 2, st0.anchor!.to + 2));
    const st = hoverStateOf(view.state);
    expect(st.phase).toBe('idle');
    expect(st.lostAnchor).toBe(true);
    // The flag lasts one state.
    view.dispatch(view.state.tr.insertText('a', 1));
    expect(hoverStateOf(view.state).lostAnchor).toBe(false);
  });

  it('ends the span when something else moves the selection', () => {
    const view = makeView();
    start(view, 'deterrence');
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));
    expect(hoverStateOf(view.state).phase).toBe('idle');
  });

  it('remembers the committed span for a second format, mapped', () => {
    const view = makeView();
    const a = start(view, 'deterrence');
    const span = { from: a.from, to: a.to };
    view.dispatch(withHoverMeta(view.state.tr, { type: 'commit', span }));
    expect(hoverStateOf(view.state).phase).toBe('stacking');
    view.dispatch(view.state.tr.insertText('XX ', bodyStart(view)));
    const st = hoverStateOf(view.state);
    expect(text(view, st.lastSpan!.from, st.lastSpan!.to)).toBe('deterrence ');
    view.dispatch(withHoverMeta(view.state.tr, { type: 'idle' }));
    expect(hoverStateOf(view.state).phase).toBe('idle');
  });

  it('applyHoverState leaves an idle state alone', () => {
    const view = makeView();
    const st = hoverSelectKey.getState(view.state)!;
    expect(applyHoverState(view.state.tr.insertText('a', 1), st)).toBe(st);
  });
});
