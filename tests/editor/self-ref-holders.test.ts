/**
 * The live-view re-derive walk descends only into node types the schema lets
 * hold a `self_ref` (so a keystroke doesn't visit every text node). Pin that
 * set: if the schema ever lets a view nest somewhere new, this fails instead
 * of that view silently never re-deriving.
 */
import { describe, it, expect } from 'vitest';
import { schema } from '../../src/schema/index.js';
import { typesHoldingSelfRef } from '../../src/editor/self-transclusion.js';

describe('typesHoldingSelfRef', () => {
  it('is exactly the containers whose content expression admits a self_ref', () => {
    const names = [...typesHoldingSelfRef(schema)].map((t) => t.name).sort();
    expect(names).toEqual(['doc', 'self_ref', 'transclusion_ref']);
  });

  it('never descends into cards, headings or tables', () => {
    const holders = typesHoldingSelfRef(schema);
    for (const name of ['card', 'tag', 'card_body', 'pocket', 'hat', 'block', 'table', 'paragraph']) {
      expect(holders.has(schema.nodes[name]!)).toBe(false);
    }
  });
});

describe('walks for linked copies', () => {
  it('descend only into what can hold one', async () => {
    const { typesHolding } = await import('../../src/editor/node-holders.js');
    const names = [...typesHolding(schema, 'transclusion_ref')].map((t) => t.name).sort();
    expect(names).toEqual(['doc', 'self_ref', 'transclusion_ref']);
  });

  it('find every linked copy a full walk finds, without entering a card', async () => {
    const { isTransclusionNode, mayHoldTransclusion } = await import('../../src/editor/transclusion.js');
    const card = (t: string) =>
      schema.nodes['card']!.createChecked(null, [
        schema.nodes['tag']!.create(null, schema.text(t)),
        schema.nodes['card_body']!.create(null, schema.text(`${t} body text`)),
      ]);
    const zone = (id: string) =>
      schema.nodes['transclusion_ref']!.createChecked({ source_ref: 'a.cmir', source_heading_id: id }, [card(`in ${id}`)]);
    const doc = schema.nodes['doc']!.createChecked(null, [
      card('one'),
      zone('z1'),
      schema.nodes['pocket']!.create(null, schema.text('Pocket')),
      card('two'),
      schema.nodes['self_ref']!.createChecked({ source_heading_id: 'h' }, [zone('z2'), card('three')]),
      zone('z3'),
    ]);
    const full: number[] = [];
    doc.descendants((node, pos) => {
      if (isTransclusionNode(node)) full.push(pos);
      return true;
    });
    const narrow: number[] = [];
    let visited = 0;
    doc.descendants((node, pos) => {
      visited++;
      if (!isTransclusionNode(node)) return mayHoldTransclusion(node);
      narrow.push(pos);
      return false;
    });
    expect(full.length).toBe(3);
    expect(narrow).toEqual(full);
    // Top-level children plus the live view's two: no tag, body or text.
    expect(visited).toBe(8);
  });
});
