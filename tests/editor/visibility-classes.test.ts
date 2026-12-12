// @vitest-environment jsdom
/**
 * body.pmd-comments-open mirrors the comments column's `hidden` attribute.
 * It replaces `body:has(#comments-column:not([hidden]))` rules, which made
 * Chromium re-style the whole document whenever any element was shown or
 * hidden (a full-editor style recalc per menu or popover on large docs).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';
import { mirrorHiddenToBodyClass } from '../../src/editor/visibility-classes.js';

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('mirrorHiddenToBodyClass', () => {
  beforeEach(() => {
    document.body.className = '';
    document.body.innerHTML = '<aside id="hidden-el" hidden></aside><section id="shown-el"></section>';
  });

  it('sets the class from the initial state', () => {
    const stop = mirrorHiddenToBodyClass(document.getElementById('hidden-el')!, 'a-open');
    expect(document.body.classList.contains('a-open')).toBe(false);
    stop();
    const stop2 = mirrorHiddenToBodyClass(document.getElementById('shown-el')!, 'b-open');
    expect(document.body.classList.contains('b-open')).toBe(true);
    stop2();
  });

  it('follows hidden toggles until stopped', async () => {
    const el = document.getElementById('hidden-el')!;
    const stop = mirrorHiddenToBodyClass(el, 'a-open');
    el.hidden = false;
    await flush();
    expect(document.body.classList.contains('a-open')).toBe(true);
    el.hidden = true;
    await flush();
    expect(document.body.classList.contains('a-open')).toBe(false);
    stop();
    el.hidden = false;
    await flush();
    expect(document.body.classList.contains('a-open')).toBe(false);
  });
});

describe('stylesheet', () => {
  it('has no body-level :has() rule keyed on [hidden]', () => {
    const css = readFileSync(resolve(__dirname, '../../src/editor/style.css'), 'utf8');
    const bad = css
      .split(/\r?\n/)
      .filter((l) => /^\s*(?::root[^{]*\s)?(?:html|body)[^{,]*:has\([^{]*\[hidden\]/.test(l));
    expect(bad).toEqual([]);
  });

  it('gates the comment styling on body.pmd-comments-open', () => {
    const css = readFileSync(resolve(__dirname, '../../src/editor/style.css'), 'utf8');
    expect(css).toContain('body.pmd-comments-open:not(.pmd-multi-doc) .pmd-editor-row');
    expect(css).toContain('body.pmd-comments-open :is(#editor, .pmd-pane-editor) .pmd-comment-range');
  });
});
