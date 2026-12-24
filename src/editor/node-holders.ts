/**
 * Which node types can contain a given node type, read off the
 * schema's content expressions.
 *
 * A walk looking for one kind of node (a live view, a linked copy)
 * need only descend into the types that can hold one at some depth.
 * Cards, headings and table cells hold neither, so such a walk visits
 * the document's blocks and never its text: its cost follows the
 * number of blocks, not the number of characters.
 */
import type { NodeType, Schema } from 'prosemirror-model';

const cache = new WeakMap<Schema, Map<string, Set<NodeType>>>();

/** The node types whose content can, at any depth, hold a node of the
 *  type named `typeName`. Computed once per schema and name. */
export function typesHolding(schema: Schema, typeName: string): Set<NodeType> {
  let byName = cache.get(schema);
  if (!byName) cache.set(schema, (byName = new Map()));
  const known = byName.get(typeName);
  if (known) return known;
  const children = new Map<NodeType, Set<NodeType>>();
  for (const type of Object.values(schema.nodes)) {
    const kids = new Set<NodeType>();
    const seen = new Set<typeof type.contentMatch>();
    const stack = [type.contentMatch];
    while (stack.length) {
      const match = stack.pop()!;
      if (seen.has(match)) continue;
      seen.add(match);
      for (let i = 0; i < match.edgeCount; i++) {
        const edge = match.edge(i);
        kids.add(edge.type);
        stack.push(edge.next);
      }
    }
    children.set(type, kids);
  }
  const holders = new Set<NodeType>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const [type, kids] of children) {
      if (holders.has(type)) continue;
      for (const kid of kids) {
        if (kid.name === typeName || holders.has(kid)) {
          holders.add(type);
          grew = true;
          break;
        }
      }
    }
  }
  byName.set(typeName, holders);
  return holders;
}
