// @vitest-environment jsdom
/**
 * The document's plugin list (document-plugins.ts) against the editor's
 * full list (`buildEditorPlugins`, which needs the whole app to load).
 *
 * A window showing a document that lives elsewhere refuses its own
 * plugins' corrections; the document's process must therefore run every
 * plugin that corrects. If someone adds a correcting plugin to the
 * editor and not to the document list, the correction silently stops
 * happening for documents with several views. This test is the fence.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Plugin } from 'prosemirror-state';
import { bootApp, type App } from './_harness.js';
import { buildDocumentPlugins } from '../../src/editor/document-plugins.js';
import { transclusionSelectionGuard } from '../../src/editor/transclusion-selection-guard.js';

let app: App;
let full: Plugin[];
beforeAll(async () => {
  app = await bootApp();
  full = app.mod.buildEditorPlugins('some-uid');
}, 60_000);

/** The same plugin, or two builds of the same plugin factory. */
function sameKind(a: Plugin, b: Plugin): boolean {
  if (a === b) return true;
  const ka = (a.spec.key as unknown as { key?: string } | undefined)?.key;
  const kb = (b.spec.key as unknown as { key?: string } | undefined)?.key;
  // Named keys only: unnamed plugins get a generated `plugin$N` key.
  if (ka && kb && ka === kb && !/^plugin\$/.test(ka)) return true;
  const fa = a.spec.appendTransaction?.toString();
  const fb = b.spec.appendTransaction?.toString();
  return !!fa && fa === fb;
}

/** Plugins that append transactions but never change the document
 *  (they only move the selection), so they belong to the window. */
const WINDOW_SIDE_APPENDERS: Plugin[] = [transclusionSelectionGuard];
/** The same, named by key, for plugins built fresh per editor. Fork: the
 *  card-highlight stash only records the undo depth in its own state
 *  (a meta, no steps), so it never changes the document either. */
const WINDOW_SIDE_KEYS = ['pmd-card-highlight-stash$'];

describe('document plugins vs the editor\'s full list', () => {
  it('every document plugin is in the editor\'s list, in the same order', () => {
    const doc = buildDocumentPlugins();
    const positions = doc.map((d) => full.findIndex((f) => sameKind(d, f)));
    expect(positions.every((p) => p >= 0), `missing from the editor's list at index ${positions.indexOf(-1)}`).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it('every editor plugin that appends transactions is a document plugin, or known to be window-side', () => {
    const doc = buildDocumentPlugins();
    const unclassified = full
      .filter((f) => typeof f.spec.appendTransaction === 'function')
      .filter((f) => !doc.some((d) => sameKind(d, f)) && !WINDOW_SIDE_APPENDERS.includes(f))
      .filter((f) => !WINDOW_SIDE_KEYS.includes((f.spec.key as unknown as { key?: string } | undefined)?.key ?? ''))
      .map((f) => (f.spec.key as unknown as { key?: string } | undefined)?.key ?? f.spec.appendTransaction!.toString().slice(0, 80));
    // A new entry here means: decide whether the plugin corrects the
    // DOCUMENT (add it to buildDocumentPlugins) or only the window's
    // selection (add it to WINDOW_SIDE_APPENDERS above).
    expect(unclassified).toEqual([]);
  });
});
