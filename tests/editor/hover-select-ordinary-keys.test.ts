/**
 * Hover select and the editor's ordinary formatting keys (F9 to F12 and
 * the rest). While the mode hides the text cursor, those keys are aimed
 * at the pointer instead of acting at the hidden cursor.
 */
import { describe, expect, it } from 'vitest';
import {
  ordinaryKeyIsAimed,
  pointerAimFor,
  pointerAimedCommandIds,
} from '../../src/editor/hover-select-core.js';
import { DEFAULT_RIBBON_KEYS, ribbonCommandForKey } from '../../src/editor/ribbon-commands.js';

describe('which commands are aimed at the pointer', () => {
  it('the character formats act on the pointed word', () => {
    for (const id of ['applyUnderline', 'applyEmphasis', 'applyHighlight', 'clearToNormal', 'applyCite', 'toggleBold']) {
      expect(pointerAimFor(id)).toBe('word');
    }
  });

  it('paragraph and card commands act at the pointed place', () => {
    for (const id of ['setPocket', 'setHat', 'setBlock', 'setTag', 'setAnalytic', 'setUndertag', 'shrink', 'condenseDefault']) {
      expect(pointerAimFor(id)).toBe('cursor');
    }
  });

  it('commands that do not format keep their ordinary meaning', () => {
    for (const id of ['undo', 'redo', 'save', 'openFile', 'toggleReadMode', 'pasteAsText', 'someUnknownCommand']) {
      expect(pointerAimFor(id)).toBeNull();
    }
    expect(pointerAimFor(null)).toBeNull();
    // Object.prototype members are not commands.
    expect(pointerAimFor('toString')).toBeNull();
    expect(pointerAimFor('constructor')).toBeNull();
  });

  it('every aimed id is a real command', () => {
    const known = new Set(Object.keys(DEFAULT_RIBBON_KEYS));
    const unknown = pointerAimedCommandIds().filter((id) => !known.has(id));
    expect(unknown).toEqual([]);
  });

  it('the default F9 to F12 keys all resolve to aimed commands', () => {
    for (const key of ['F9', 'F10', 'F11', 'F12']) {
      const id = ribbonCommandForKey(key);
      expect(id, key).not.toBeNull();
      expect(pointerAimFor(id), key).toBe('word');
    }
    for (const key of ['F4', 'F5', 'F6', 'F7']) {
      expect(pointerAimFor(ribbonCommandForKey(key)), key).toBe('cursor');
    }
  });
});

describe('when an ordinary formatting key is aimed', () => {
  const base = { phase: 'idle' as const, typingOffForMode: true, otherSelectionShowing: false };

  it('with typing off for the mode, it is aimed at the pointer', () => {
    expect(ordinaryKeyIsAimed(base)).toBe(true);
    expect(ordinaryKeyIsAimed({ ...base, phase: 'stacking' })).toBe(true);
  });

  it('with typing on, the text cursor is visible and the key is left alone', () => {
    expect(ordinaryKeyIsAimed({ ...base, typingOffForMode: false })).toBe(false);
    expect(ordinaryKeyIsAimed({ ...base, phase: 'stacking', typingOffForMode: false })).toBe(false);
  });

  it('while a span is open it always applies to the span', () => {
    expect(ordinaryKeyIsAimed({ ...base, phase: 'pending' })).toBe(true);
    expect(ordinaryKeyIsAimed({ ...base, phase: 'pending', typingOffForMode: false })).toBe(true);
    expect(ordinaryKeyIsAimed({ phase: 'pending', typingOffForMode: false, otherSelectionShowing: true })).toBe(true);
  });

  it('a selection made some other way is a visible target and keeps the key', () => {
    expect(ordinaryKeyIsAimed({ ...base, otherSelectionShowing: true })).toBe(false);
    expect(ordinaryKeyIsAimed({ ...base, phase: 'stacking', otherSelectionShowing: true })).toBe(false);
  });
});
