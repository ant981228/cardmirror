// @vitest-environment jsdom
/**
 * A quick card from a WORD file: making it bookmarks the header in the
 * file (as a linked copy from a Word file does), so the card follows
 * the header itself — through a rename, and past another header with
 * the same text — instead of matching text.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';

const disk = vi.hoisted(() => ({ bytes: null as Uint8Array | null, writes: 0, confirm: true, asked: 0 }));

vi.mock('../../src/editor/host/index.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../src/editor/host/index.js')>();
  return {
    ...mod,
    getElectronHost: () => ({
      readCmirFile: async () => (disk.bytes ? { name: 'Blocks.docx', bytes: disk.bytes } : null),
      writeSourceAnchor: async (..._args: unknown[]) => {
        disk.bytes = _args[5] as Uint8Array;
        disk.writes++;
        return { ok: true as const, name: 'Blocks.docx' };
      },
    }),
  };
});
vi.mock('../../src/editor/text-prompt.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/editor/text-prompt.js')>()),
  confirmDialog: async () => {
    disk.asked++;
    return disk.confirm;
  },
}));

import { schema } from '../../src/schema/index.js';
import { fromDocx } from '../../src/import/index.js';
import { toDocx } from '../../src/export/index.js';
import { Docx } from '../../src/ooxml/docx.js';
import { ensureDocxHeaderBookmark } from '../../src/editor/quick-card-link-io.js';
import { findLinkedHeading, linkToHeadingAt, sliceOfHeading } from '../../src/editor/quick-card-link.js';
import { collectHeadings, computeHeadingRange } from '../../src/editor/headings.js';

const n = schema.nodes;
/** Two blocks with the SAME title, each with its own paragraph. */
function wordDoc(firstTitle = 'Extensions'): PMNode {
  return n['doc']!.createChecked(null, [
    n['block']!.create({ id: 'tmp-1' }, schema.text(firstTitle)),
    n['paragraph']!.create(null, schema.text('under the first')),
    n['block']!.create({ id: 'tmp-2' }, schema.text('Extensions')),
    n['paragraph']!.create(null, schema.text('under the second')),
  ]);
}
/** A raw Word file: no bookmarks, so every read invents new header ids. */
async function rawDocx(doc: PMNode): Promise<Uint8Array> {
  const docx = await Docx.load(await toDocx(doc));
  const xml = (await docx.readText('word/document.xml'))!;
  docx.writeText('word/document.xml', xml.replace(/<w:bookmark(Start|End)\b[^>]*\/>/g, ''));
  return docx.toBuffer();
}
/** The palette's pick of the SECOND "Extensions" block in `doc`. */
function pickSecond(doc: PMNode) {
  const blocks = collectHeadings(doc, { skipCite: true }).filter((h) => h.type === 'block');
  const from = computeHeadingRange(doc, blocks[1]!)!.from;
  return { from, made: linkToHeadingAt(doc, from, '/files/Blocks.docx', 'Blocks.docx')! };
}
const textOf = (doc: PMNode, link: Parameters<typeof findLinkedHeading>[1]): string => {
  const found = findLinkedHeading(doc, link)!;
  const slice = sliceOfHeading(doc, found);
  return slice.content.textBetween(0, slice.content.size, ' ');
};

beforeEach(() => {
  disk.writes = 0;
  disk.asked = 0;
  disk.confirm = true;
});

describe('a quick card from a Word file', () => {
  it('without a bookmark, text is all there is: two headers with the same text cannot be told apart', async () => {
    disk.bytes = await rawDocx(wordDoc());
    const parsed = await fromDocx(disk.bytes);
    const { made } = pickSecond(parsed);
    // A later read has different ids: the pick's id is useless, and the
    // text finds the FIRST "Extensions".
    const later = await fromDocx(disk.bytes);
    expect(textOf(later, { ...made.link, headingId: '' })).toContain('under the first');
  });

  it('asks, writes one bookmark, and from then on finds THAT header — renamed, or among same-named ones', async () => {
    disk.bytes = await rawDocx(wordDoc());
    const parsed = await fromDocx(disk.bytes);
    const { from, made } = pickSecond(parsed);
    const out = await ensureDocxHeaderBookmark({
      path: '/files/Blocks.docx',
      fileName: 'Blocks.docx',
      from,
      headingId: made.found.id,
      headingText: made.found.text,
    });
    expect(out.anchored).toBe(true);
    expect(disk.asked).toBe(1);
    expect(disk.writes).toBe(1);
    if (!out.anchored) return;
    const link = { ...made.link, headingId: out.headingId };
    // A fresh read of the written file: the id is still there, on the
    // second block, and the card gets the second block's content.
    const reread = await fromDocx(disk.bytes!);
    expect(textOf(reread, link)).toContain('under the second');
    expect(textOf(reread, link)).not.toContain('under the first');
    // The header is renamed in the file (bookmark and all): still found.
    const docx = await Docx.load(disk.bytes!);
    const xml = (await docx.readText('word/document.xml'))!;
    const last = xml.lastIndexOf('Extensions');
    docx.writeText('word/document.xml', xml.slice(0, last) + 'Renamed block' + xml.slice(last + 'Extensions'.length));
    const renamed = await fromDocx(await docx.toBuffer());
    expect(findLinkedHeading(renamed, link)!.text).toBe('Renamed block');
    expect(textOf(renamed, link)).toContain('under the second');
  });

  it('a header that is already bookmarked is not written again and nothing is asked', async () => {
    disk.bytes = await rawDocx(wordDoc());
    const first = pickSecond(await fromDocx(disk.bytes));
    const a = await ensureDocxHeaderBookmark({ path: '/f/Blocks.docx', fileName: 'Blocks.docx', from: first.from, headingId: first.made.found.id, headingText: first.made.found.text });
    disk.writes = 0;
    disk.asked = 0;
    const second = pickSecond(await fromDocx(disk.bytes!));
    const b = await ensureDocxHeaderBookmark({ path: '/f/Blocks.docx', fileName: 'Blocks.docx', from: second.from, headingId: second.made.found.id, headingText: second.made.found.text });
    expect([disk.writes, disk.asked]).toEqual([0, 0]);
    expect(a.anchored && b.anchored && a.headingId === b.headingId).toBe(true);
  });

  it('declining leaves the file untouched and reports that text will be used', async () => {
    disk.bytes = await rawDocx(wordDoc());
    const before = disk.bytes;
    disk.confirm = false;
    const { from, made } = pickSecond(await fromDocx(disk.bytes));
    const out = await ensureDocxHeaderBookmark({ path: '/f/Blocks.docx', fileName: 'Blocks.docx', from, headingId: made.found.id, headingText: made.found.text });
    expect(out).toEqual({ anchored: false, reason: 'declined' });
    expect(disk.writes).toBe(0);
    expect(disk.bytes).toBe(before);
  });
});
