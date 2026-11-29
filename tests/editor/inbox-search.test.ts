/**
 * Inbox search and filters (inbox-search.ts): what matches, in what
 * order, and with which folding.
 */
import { describe, expect, it } from 'vitest';
import { Fragment, Slice } from 'prosemirror-model';
import { schema, newHeadingId } from '../../src/schema/index.js';
import type { InboxItem } from '../../src/editor/pairing/inbox-store.js';
import { applyInboxFilter, filterCount, NO_FILTER, searchInbox } from '../../src/editor/pairing/inbox-search.js';
import { ROOM_INVITE_ITEM_TYPE } from '../../src/editor/pairing/room-invite.js';

const n = schema.nodes;
function slice(tag: string, cite: string, body: string): unknown {
  const card = n['card']!.createChecked(null, [
    n['tag']!.create({ id: newHeadingId() }, schema.text(tag)),
    n['cite_paragraph']!.create(null, schema.text(cite)),
    n['card_body']!.create(null, schema.text(body)),
  ]);
  return new Slice(Fragment.from(card), 0, 0).toJSON();
}
let clock = 1000;
function item(id: string, over: Partial<InboxItem> & { tag?: string; cite?: string; body?: string }): InboxItem {
  const { tag = 'A tag', cite = 'Someone 24', body = 'some body text', ...rest } = over;
  return {
    id,
    label: tag,
    type: 'card',
    sliceJson: slice(tag, cite, body),
    senderName: 'Alex',
    senderCode: 'cmk1.ALEX',
    receivedAt: clock++,
    read: true,
    ...rest,
  };
}
const sender = (it: InboxItem): string => it.senderName;
const ids = (hits: Array<{ item: InboxItem }>): string[] => hits.map((h) => h.item.id);

describe('inbox search: ranking', () => {
  const items = [
    item('body', { body: 'the warming keeps going' }),
    item('cite', { cite: 'Warming Institute 24' }),
    item('heading', { tag: 'Warming causes extinction' }),
    item('sender', { senderName: 'Warming Team' }),
    item('subject', { subject: 'warming file' }),
    item('yours', { note: 'use in the warming debate' }),
    item('none', {}),
  ];

  it('subject, then sender, then content (heading, cite, body), then your own note and tags', () => {
    const hits = searchInbox(items, 'warming', sender);
    expect(ids(hits)).toEqual(['subject', 'sender', 'heading', 'cite', 'body', 'yours']);
    expect(hits.map((h) => h.rank)).toEqual(['subject', 'sender', 'heading', 'cite', 'body', 'yours']);
  });

  it('a message is ranked by the BEST place it matches', () => {
    const both = item('both', { subject: 'Warming', body: 'warming again' });
    expect(searchInbox([both], 'warming', sender)[0]!.rank).toBe('subject');
  });

  it('inside one rank, newer first', () => {
    const older = item('older', { subject: 'econ one' });
    const newer = item('newer', { subject: 'econ two' });
    expect(ids(searchInbox([older, newer], 'econ', sender))).toEqual(['newer', 'older']);
  });

  it('content and note matches carry the text around the match; subject and sender do not', () => {
    const hits = searchInbox(items, 'warming', sender);
    const by = Object.fromEntries(hits.map((h) => [h.item.id, h.snippet]));
    expect(by['subject']).toBeNull();
    expect(by['sender']).toBeNull();
    expect(by['heading']).toBeNull(); // the row already shows the card's name
    expect(by['body']).toEqual({ before: 'the ', match: 'warming', after: ' keeps going' });
    expect(by['cite']!.match).toBe('Warming');
    expect(by['yours']!.match).toBe('warming');
  });

  it('an empty query matches nothing', () => {
    expect(searchInbox(items, '   ', sender)).toEqual([]);
  });
});

describe('inbox search: the same folding as Find', () => {
  it('a hyphen finds any dash, and the reverse', () => {
    const it1 = item('dash', { subject: 'Aff — extensions' });
    expect(ids(searchInbox([it1], 'aff - ext', sender))).toEqual(['dash']);
    expect(ids(searchInbox([item('hy', { subject: 'two-level' })], 'two–level', sender))).toEqual(['hy']);
  });
  it('three dots find the ellipsis character, and the reverse', () => {
    expect(ids(searchInbox([item('el', { body: 'and then… nothing' })], 'then... nothing', sender))).toEqual(['el']);
    expect(ids(searchInbox([item('dots', { body: 'and then... nothing' })], 'then… nothing', sender))).toEqual(['dots']);
  });
  it('straight and curly quotes match; case is ignored', () => {
    expect(ids(searchInbox([item('q', { tag: 'They don’t solve' })], "DON'T", sender))).toEqual(['q']);
  });
  it('a match after an ellipsis is still cut out of the right place', () => {
    const hit = searchInbox([item('s', { body: 'wait... the warming part' })], 'warming', sender)[0]!;
    expect(hit.snippet!.match).toBe('warming');
    expect(hit.snippet!.before).toBe('wait... the ');
  });
});

describe('inbox search: invites and unreadable cards', () => {
  it('an invite matches on what it invites you to', () => {
    const invite: InboxItem = {
      id: 'inv', label: 'Session', type: ROOM_INVITE_ITEM_TYPE,
      sliceJson: { shareCode: 'cmshare1.room.key', title: 'Aff practice' },
      senderName: 'Alex', senderCode: 'cmk1.ALEX', receivedAt: 5, read: true,
    };
    expect(searchInbox([invite], 'practice', sender)[0]!.rank).toBe('heading');
  });
  it('a card whose content cannot be read still matches by subject', () => {
    const broken = { ...item('x', { subject: 'findable' }), sliceJson: { nonsense: true } };
    expect(ids(searchInbox([broken], 'findable', sender))).toEqual(['x']);
  });
});

describe('inbox filters', () => {
  const NOW = new Date(2026, 10, 30, 15, 0, 0).getTime();
  const DAY = 24 * 60 * 60 * 1000;
  const items = [
    { ...item('today-alex', { tags: ['econ'] }), receivedAt: NOW - 2 * 60 * 60 * 1000 },
    { ...item('week-blair', { senderCode: 'cmk1.BLAIR', tags: ['Impact', 'econ'] }), receivedAt: NOW - 3 * DAY },
    { ...item('month-alex', {}), receivedAt: NOW - 20 * DAY },
    { ...item('old-blair', { senderCode: 'cmk1.BLAIR', tags: ['impact'] }), receivedAt: NOW - 90 * DAY },
  ];
  const run = (f: Partial<typeof NO_FILTER>): string[] => applyInboxFilter(items, { ...NO_FILTER, ...f }, NOW).map((i) => i.id);

  it('no filter keeps everything', () => {
    expect(run({})).toEqual(['today-alex', 'week-blair', 'month-alex', 'old-blair']);
    expect(filterCount(NO_FILTER)).toBe(0);
  });
  it('by sender', () => {
    expect(run({ senders: ['cmk1.BLAIR'] })).toEqual(['week-blair', 'old-blair']);
  });
  it('by recency', () => {
    expect(run({ recency: 'today' })).toEqual(['today-alex']);
    expect(run({ recency: 'week' })).toEqual(['today-alex', 'week-blair']);
    expect(run({ recency: 'month' })).toEqual(['today-alex', 'week-blair', 'month-alex']);
  });
  it('by tag: any of the chosen tags, ignoring case', () => {
    expect(run({ tags: ['impact'] })).toEqual(['week-blair', 'old-blair']);
    expect(run({ tags: ['econ', 'impact'] })).toEqual(['today-alex', 'week-blair', 'old-blair']);
  });
  it('filters combine', () => {
    expect(run({ senders: ['cmk1.BLAIR'], recency: 'week', tags: ['econ'] })).toEqual(['week-blair']);
    expect(filterCount({ senders: ['x'], recency: 'week', tags: ['y'] })).toBe(3);
  });
});
