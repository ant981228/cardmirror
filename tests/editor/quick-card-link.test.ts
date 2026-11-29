/**
 * Quick cards from a file (quick-card-link.ts): the card points at a
 * header in a file, and resolving it reads what is under that header now.
 */
import { describe, expect, it } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';
import { schema } from '../../src/schema/index.js';
import { buildQuickCard } from '../../src/editor/quick-cards-store.js';
import {
  findLinkedHeading,
  linkToHeadingAt,
  resolveQuickCard,
  sliceOfHeading,
  storedCopyIsCurrent,
  type LinkFileReader,
} from '../../src/editor/quick-card-link.js';
import { collectHeadings, computeHeadingRange } from '../../src/editor/headings.js';

const n = schema.nodes;
const card = (id: string, tag: string, body: string): PMNode =>
  n['card']!.createChecked(null, [n['tag']!.create({ id }, schema.text(tag)), n['card_body']!.create(null, schema.text(body))]);
function fileDoc(blockBody: string, ids = { block: 'B1', tag: 'T1', other: 'B2' }): PMNode {
  return n['doc']!.createChecked(null, [
    n['block']!.create({ id: ids.block }, schema.text('Warming Advantage')),
    card(ids.tag, 'Warming causes extinction', blockBody),
    n['block']!.create({ id: ids.other }, schema.text('Economy Advantage')),
    card('T2', 'Decline causes war', 'trade collapses'),
  ]);
}
/** The position a palette in-file row would carry for a header. */
function rowFrom(doc: PMNode, id: string): number {
  const entry = collectHeadings(doc, { skipCite: true }).find((h) => h.id === id)!;
  return computeHeadingRange(doc, entry)!.from;
}
function reader(doc: PMNode | null, opts: { fail?: 'read' | 'parse' } = {}): LinkFileReader {
  return {
    stat: async () => (doc ? { mtimeMs: 5000, size: 10 } : null),
    read: async () => (opts.fail === 'read' ? Promise.reject(new Error('x')) : doc ? { bytes: new Uint8Array(1), format: 'cmir' as const } : null),
    parse: async () => {
      if (opts.fail === 'parse' || !doc) throw new Error('bad');
      return doc;
    },
  };
}
const PATH = '/files/Aff.cmir';
function linkedCard(doc: PMNode, id: string) {
  const made = linkToHeadingAt(doc, rowFrom(doc, id), PATH, 'Aff.cmir')!;
  const copy = sliceOfHeading(doc, made.found);
  return buildQuickCard({
    name: 'warm',
    tags: ['adv'],
    contentJson: copy.toJSON(),
    plainText: copy.content.textBetween(0, copy.content.size, '\n', '\n'),
    sourceName: '',
    link: made.link,
  });
}

describe('speed without staleness: the stored copy is used only while the file is unchanged', () => {
  /** A file on a fake disk, counting how often it is actually read. */
  function disk(initial: PMNode, mtimeMs: number) {
    const state = { doc: initial, mtimeMs, size: 100, reads: 0, stats: 0 };
    const io: LinkFileReader = {
      stat: async () => (state.stats++, { mtimeMs: state.mtimeMs, size: state.size }),
      read: async () => (state.reads++, { bytes: new Uint8Array(1), format: 'cmir' as const }),
      parse: async () => state.doc,
    };
    return { state, io };
  }
  const text = (o: Awaited<ReturnType<typeof resolveQuickCard>>): string => o.slice!.content.textBetween(0, o.slice!.content.size, ' ');

  it('first use reads the file and stamps the copy; later uses do not read it again while it is unchanged', async () => {
    const { state, io } = disk(fileDoc('version one'), 10_000);
    let qc = linkedCard(fileDoc('copied long ago'), 'B1'); // no stamp yet: never trusted
    let now = 60_000;
    const first = await resolveQuickCard(qc, io, () => now);
    expect(state.reads).toBe(1);
    expect(text(first)).toContain('version one');
    expect(first.refreshed!.link!.fileStamp).toEqual({ mtimeMs: 10_000, size: 100, readAt: 60_000 });
    qc = first.refreshed!; // the caller saves it
    for (let i = 0; i < 3; i++) {
      const again = await resolveQuickCard(qc, io, () => (now += 1000));
      expect(text(again)).toContain('version one');
      expect(again.live).toBe(true);
      expect(again.refreshed).toBeNull();
    }
    expect(state.reads).toBe(1); // only the cheap time-and-size check each time
    expect(state.stats).toBe(4);
  });

  it('an edit to the file is ALWAYS picked up: the file is read before anything is inserted', async () => {
    const { state, io } = disk(fileDoc('version one'), 10_000);
    let qc = (await resolveQuickCard(linkedCard(fileDoc('x'), 'B1'), io, () => 60_000)).refreshed!;
    state.doc = fileDoc('VERSION TWO');
    state.mtimeMs = 70_000;
    const out = await resolveQuickCard(qc, io, () => 90_000);
    expect(state.reads).toBe(2);
    expect(text(out)).toContain('VERSION TWO');
    expect(text(out)).not.toContain('version one');
    expect(out.refreshed!.link!.fileStamp!.mtimeMs).toBe(70_000);
    // And the refreshed copy holds the new content for search and the manager.
    expect(out.refreshed!.textLower).toContain('version two');
    qc = out.refreshed!;
    await resolveQuickCard(qc, io, () => 95_000);
    expect(state.reads).toBe(2);
  });

  it('a change in size alone (same timestamp) is a change', async () => {
    const { state, io } = disk(fileDoc('one'), 10_000);
    const qc = (await resolveQuickCard(linkedCard(fileDoc('x'), 'B1'), io, () => 60_000)).refreshed!;
    state.doc = fileDoc('two, same clock tick');
    state.size = 101;
    expect(text(await resolveQuickCard(qc, io, () => 61_000))).toContain('two, same clock tick');
  });

  it('a copy read within two seconds of the file\'s own edit is not trusted (a same-tick edit would look identical)', async () => {
    const { state, io } = disk(fileDoc('one'), 10_000);
    // Read 500ms after the file was last edited.
    const qc = (await resolveQuickCard(linkedCard(fileDoc('x'), 'B1'), io, () => 10_500)).refreshed!;
    // Edited again within the same timestamp and size.
    state.doc = fileDoc('two');
    const out = await resolveQuickCard(qc, io, () => 20_000);
    expect(state.reads).toBe(2);
    expect(text(out)).toContain('two');
    // That later read is far enough from the edit to be trusted.
    await resolveQuickCard(out.refreshed!, io, () => 21_000);
    expect(state.reads).toBe(2);
  });

  it('the rule itself', () => {
    const link = { path: PATH, fileName: 'a', headingId: 'x', headingText: 't', headingType: 'block' };
    const stamp = { mtimeMs: 10_000, size: 5 };
    expect(storedCopyIsCurrent(link, stamp)).toBe(false); // never stamped
    expect(storedCopyIsCurrent({ ...link, fileStamp: { ...stamp, readAt: 20_000 } }, stamp)).toBe(true);
    expect(storedCopyIsCurrent({ ...link, fileStamp: { ...stamp, readAt: 20_000 } }, { mtimeMs: 10_001, size: 5 })).toBe(false);
    expect(storedCopyIsCurrent({ ...link, fileStamp: { ...stamp, readAt: 20_000 } }, { mtimeMs: 10_000, size: 6 })).toBe(false);
    expect(storedCopyIsCurrent({ ...link, fileStamp: { ...stamp, readAt: 11_999 } }, stamp)).toBe(false);
    expect(storedCopyIsCurrent({ ...link, fileStamp: { ...stamp, readAt: 12_000 } }, stamp)).toBe(true);
  });
});

describe('linking to a header', () => {
  it('records the header\'s id, text and kind; a block links its whole section, a tag its card', () => {
    const doc = fileDoc('sea levels rise');
    const block = linkToHeadingAt(doc, rowFrom(doc, 'B1'), PATH, 'Aff.cmir')!;
    expect(block.link).toEqual({ path: PATH, fileName: 'Aff.cmir', headingId: 'B1', headingText: 'Warming Advantage', headingType: 'block' });
    expect(sliceOfHeading(doc, block.found).content.textBetween(0, sliceOfHeading(doc, block.found).content.size, ' ')).toContain('Warming Advantage');
    expect(sliceOfHeading(doc, block.found).content.textBetween(0, sliceOfHeading(doc, block.found).content.size, ' ')).toContain('sea levels rise');
    expect(sliceOfHeading(doc, block.found).content.textBetween(0, sliceOfHeading(doc, block.found).content.size, ' ')).not.toContain('Economy');
    const tag = linkToHeadingAt(doc, rowFrom(doc, 'T1'), PATH, 'Aff.cmir')!;
    expect(tag.link.headingType).toBe('tag');
    expect(sliceOfHeading(doc, tag.found).content.firstChild!.type.name).toBe('card');
  });
  it('is null where there is no header', () => {
    expect(linkToHeadingAt(fileDoc('x'), 9999, PATH, 'Aff.cmir')).toBeNull();
  });
});

describe('resolving a quick card from a file', () => {
  it('inserts what is under the header NOW, not what was there when the card was made', async () => {
    const then = fileDoc('sea levels rise');
    const qc = linkedCard(then, 'B1');
    const now = fileDoc('EDITED IN THE FILE since the card was made');
    const out = await resolveQuickCard(qc, reader(now));
    expect(out.live).toBe(true);
    expect(out.problem).toBeNull();
    const text = out.slice!.content.textBetween(0, out.slice!.content.size, ' ');
    expect(text).toContain('EDITED IN THE FILE');
    expect(text).not.toContain('sea levels rise');
  });

  it('finds the header by id even after it was renamed', async () => {
    const qc = linkedCard(fileDoc('body'), 'B1');
    const renamed = n['doc']!.createChecked(null, [
      n['block']!.create({ id: 'B1' }, schema.text('Climate Advantage (renamed)')),
      card('T1', 'A card', 'under the renamed block'),
    ]);
    const out = await resolveQuickCard(qc, reader(renamed));
    expect(out.live).toBe(true);
    expect(out.found!.text).toBe('Climate Advantage (renamed)');
  });

  it('finds it by text and kind when the ids are all new (a Word file)', async () => {
    const qc = linkedCard(fileDoc('body'), 'B1');
    const reIded = fileDoc('body after re-read', { block: 'X9', tag: 'X8', other: 'X7' });
    const out = await resolveQuickCard(qc, reader(reIded));
    expect(out.live).toBe(true);
    expect(out.slice!.content.textBetween(0, out.slice!.content.size, ' ')).toContain('body after re-read');
    expect(findLinkedHeading(reIded, qc.link!)!.id).toBe('X9');
  });

  it('falls back to the saved copy, with the reason, when the file or header is gone', async () => {
    const qc = linkedCard(fileDoc('the saved copy'), 'B1');
    const saved = (o: Awaited<ReturnType<typeof resolveQuickCard>>): string => o.slice!.content.textBetween(0, o.slice!.content.size, ' ');
    const missing = await resolveQuickCard(qc, reader(null));
    expect([missing.live, missing.problem]).toEqual([false, 'file-missing']);
    expect(saved(missing)).toContain('the saved copy');
    expect((await resolveQuickCard(qc, reader(fileDoc('x'), { fail: 'read' }))).problem).toBe('file-missing');
    expect((await resolveQuickCard(qc, reader(fileDoc('x'), { fail: 'parse' }))).problem).toBe('unreadable');
    const gone = n['doc']!.createChecked(null, [n['block']!.create({ id: 'ZZ' }, schema.text('Something else'))]);
    expect((await resolveQuickCard(qc, reader(gone))).problem).toBe('heading-missing');
    // Where files cannot be read at all.
    expect((await resolveQuickCard(qc, null)).problem).toBe('no-file-access');
  });

  it('an ordinary quick card is unaffected: its own content, no file read', async () => {
    const plain = buildQuickCard({ name: 'p', tags: [], contentJson: sliceOfHeading(fileDoc('own'), { from: 0, to: 4 }).toJSON(), plainText: '', sourceName: '' });
    let read = false;
    const out = await resolveQuickCard(plain, { stat: async () => ((read = true), null), read: async () => ((read = true), null), parse: async () => fileDoc('x') });
    expect(read).toBe(false);
    expect([out.live, out.problem]).toEqual([false, null]);
    expect(out.slice).not.toBeNull();
  });
});
