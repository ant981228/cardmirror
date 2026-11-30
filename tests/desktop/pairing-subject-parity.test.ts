/**
 * The subject rule exists twice: src/editor/pairing/send-subject.ts
 * (web sender/receiver, the Send Custom dialog) and a copy in
 * apps/desktop/src/pairing-ipc.ts (desktop main, a separate build root
 * that cannot import from src/). They must stay the same rule.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { cleanSubject, SUBJECT_MAX_LENGTH } from '../../src/editor/pairing/send-subject.js';

const main = readFileSync('apps/desktop/src/pairing-ipc.ts', 'utf8');
const shared = readFileSync('src/editor/pairing/send-subject.ts', 'utf8');
const body = (src: string): string => /function cleanSubject\(raw: unknown\): string \{([\s\S]*?)\n\}/.exec(src)![1]!.replace(/\s+/g, ' ');

describe('subject rule', () => {
  it('is one line, trimmed, capped', () => {
    expect(cleanSubject('  Read\n this \t first  ')).toBe('Read this first');
    expect(cleanSubject('x'.repeat(500)).length).toBe(SUBJECT_MAX_LENGTH);
    expect(cleanSubject(undefined)).toBe('');
    expect(cleanSubject(42)).toBe('');
    expect(cleanSubject('   ')).toBe('');
  });

  it('desktop main carries the same rule and the same cap', () => {
    expect(body(main)).toBe(body(shared));
    expect(main).toContain(`const SUBJECT_MAX_LENGTH = ${SUBJECT_MAX_LENGTH};`);
  });

  it('both senders omit a blank subject and both receivers clean what arrives', () => {
    for (const src of [main, readFileSync('src/editor/pairing/web-mailbox.ts', 'utf8')]) {
      expect(src).toContain('subject: cleanSubject(payload.subject) || undefined');
      expect(src).toContain('cleanSubject(inner.subject) ? { subject: cleanSubject(inner.subject) } : {}');
    }
  });
});
