import { describe, expect, it } from 'vitest';
import { HOME_GREETINGS, pickHomeGreeting } from '../../src/editor/home-greetings.js';

describe('home greetings', () => {
  it('has no duplicates or blanks, and keeps the original instruction', () => {
    expect(new Set(HOME_GREETINGS).size).toBe(HOME_GREETINGS.length);
    for (const g of HOME_GREETINGS) expect(g.trim()).toBe(g);
    expect(HOME_GREETINGS.every((g) => g.length > 0)).toBe(true);
    expect(HOME_GREETINGS).toContain('Open a document to start, or pick up where you left off.');
  });

  it('picks across the whole list', () => {
    expect(pickHomeGreeting(null, () => 0)).toBe(HOME_GREETINGS[0]);
    expect(pickHomeGreeting(null, () => 0.9999)).toBe(HOME_GREETINGS[HOME_GREETINGS.length - 1]);
    expect(pickHomeGreeting(null, () => 1)).toBe(HOME_GREETINGS[HOME_GREETINGS.length - 1]);
  });

  it('never repeats the greeting it replaces', () => {
    for (const previous of HOME_GREETINGS) {
      for (let i = 0; i < 50; i++) {
        expect(pickHomeGreeting(previous, () => i / 50)).not.toBe(previous);
      }
    }
  });

  it('copes with a list of one', () => {
    expect(pickHomeGreeting('only', () => 0.5, ['only'])).toBe('only');
  });
});
