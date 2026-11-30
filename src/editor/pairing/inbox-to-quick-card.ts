/**
 * Turning a received message into a quick card (the Inbox's "Make quick
 * card" button).
 *
 *   name     the message's subject; with no subject, its first heading
 *            (failing that, the card's name as it arrived);
 *   tags     the message's tags;
 *   note     the message's note;
 *   content  the message's content, as it was sent.
 *
 * The card has no source line (that is for the file a card was captured
 * from); who sent the message is not recorded on it.
 *
 * A quick card's name-plus-tags must be unique in the library. Making a
 * quick card from the same message twice does not make a second copy:
 * the first one is returned. A DIFFERENT card that happens to share the
 * name and tags gets " (2)", " (3)", … on its name instead.
 *
 * Pure: builds the card; the caller stores it.
 */

import type { Node as PMNode } from 'prosemirror-model';
import { TYPE_TO_LEVEL } from '../headings.js';
import { docFromSliceJson } from '../card-preview-modal.js';
import { buildQuickCard, findDuplicate, type QuickCard } from '../quick-cards-store.js';
import type { InboxItem } from './inbox-store.js';

export type QuickCardFromInbox =
  /** A new card to store. */
  | { kind: 'new'; card: QuickCard }
  /** This message is already a quick card. */
  | { kind: 'existing'; card: QuickCard }
  /** The message's content could not be read. */
  | { kind: 'unreadable' };

function firstHeading(doc: PMNode): string {
  let found = '';
  doc.descendants((node) => {
    if (found) return false;
    if (node.isTextblock && node.type.name in TYPE_TO_LEVEL && node.textContent.trim()) found = node.textContent.trim();
    return !node.isTextblock;
  });
  return found;
}

export function quickCardFromInboxItem(item: InboxItem, library: QuickCard[]): QuickCardFromInbox {
  let doc: PMNode;
  try {
    doc = docFromSliceJson(item.sliceJson);
  } catch {
    return { kind: 'unreadable' };
  }
  const baseName = (item.subject ?? '').trim() || firstHeading(doc) || item.label.trim() || 'Received card';
  const tags = item.tags ?? [];
  const contentKey = JSON.stringify(item.sliceJson);
  let name = baseName;
  for (let n = 2; ; n++) {
    const clash = findDuplicate(library, name, tags);
    if (!clash) break;
    // The same content under the same name and tags: it IS this card.
    if (JSON.stringify(clash.contentJson) === contentKey) return { kind: 'existing', card: clash };
    name = `${baseName} (${n})`;
  }
  return {
    kind: 'new',
    card: buildQuickCard({
      name,
      tags,
      contentJson: item.sliceJson,
      plainText: doc.textBetween(0, doc.content.size, '\n', '\n'),
      // No source line: a quick card's source is the FILE it was taken
      // from, and a received card has none.
      sourceName: '',
      note: item.note,
    }),
  };
}
