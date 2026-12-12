// @vitest-environment node
/**
 * Inbox mirroring (apps/desktop/src/pairing-mirror.ts): two engines and
 * a pretend relay. Pinned:
 *  - linking needs both machines on one account, completes only between
 *    the two real machines, and refuses a third;
 *  - a spoofed hello or a forged notice changes nothing;
 *  - items, tags, notes, subjects, read and archive state converge;
 *  - the conflict rules: delete wins, archive wins a tie, notes are both
 *    kept, tags are combined, the later subject wins;
 *  - catch-up repairs what was lost while a machine was out of contact;
 *  - a joined invite hidden on one machine stays on the other;
 *  - leaving the account ends the link; a refused send only pauses it.
 */
import { describe, it, expect } from 'vitest';
import {
  MirrorEngine,
  bumpVersion,
  compareVersions,
  joinNotes,
  mergeMeta,
  metaOf,
  parseMirrorState,
  MIRROR_NOTE_MAX_LENGTH,
  NOTE_CONFLICT_DIVIDER,
  PENDING_LINK_TTL_MS,
  type MirrorEnvelope,
  type MirrorEvent,
  type MirrorField,
  type MirrorInboxItem,
  type MirrorPersisted,
  type MirrorSendResult,
  type SameAccount,
} from '../../apps/desktop/src/pairing-mirror.js';
import { INBOX_NOTE_MAX_LENGTH } from '../../src/editor/pairing/inbox-store.js';

interface Machine {
  code: string;
  engine: MirrorEngine;
  inbox: MirrorInboxItem[];
  events: MirrorEvent[];
  saved: MirrorPersisted | null;
  /** Messages waiting on the relay for this machine. */
  mailbox: { from: string; env: MirrorEnvelope }[];
  online: boolean;
  /** What the relay says when THIS machine sends. */
  sendVerdict: MirrorSendResult;
  account: string;
}

class World {
  now = 1_800_000_000_000;
  machines = new Map<string, Machine>();
  private seq = 0;

  add(code: string, account = 'acct-1'): Machine {
    const m: Machine = {
      code,
      inbox: [],
      events: [],
      saved: null,
      mailbox: [],
      online: true,
      sendVerdict: 'ok',
      account,
      engine: null as unknown as MirrorEngine,
    };
    m.engine = new MirrorEngine({
      now: () => this.now,
      myCode: () => code,
      routingId: (c) => {
        if (!c.startsWith('cmk1.')) throw new Error('bad code');
        return `r-${c.slice(5)}`;
      },
      label: () => `${code} machine`,
      randomId: (n) => `rnd${n}-${++this.seq}`.padEnd(8, 'x'),
      send: async (to, env) => {
        if (m.sendVerdict !== 'ok') return m.sendVerdict;
        const dest = this.machines.get(to);
        if (!dest) return 'fail';
        if (env.body && dest.account !== m.account && !env.body.includes('"accept"') && !env.body.includes('"ack"')) {
          return 'notSameAccount';
        }
        dest.mailbox.push({ from: code, env: JSON.parse(JSON.stringify(env)) as MirrorEnvelope });
        return 'ok';
      },
      sameAccount: async (routing): Promise<SameAccount> => {
        if (m.sendVerdict === 'auth') return 'unauthorized';
        const other = [...this.machines.values()].find((x) => `r-${x.code.slice(5)}` === routing);
        return other && other.account === m.account ? 'same' : 'different';
      },
      getInbox: () => m.inbox,
      setInbox: (items) => {
        m.inbox = items;
      },
      persist: (s) => {
        m.saved = JSON.parse(JSON.stringify(s)) as MirrorPersisted;
      },
      emit: (e) => m.events.push(e),
    });
    this.machines.set(code, m);
    return m;
  }

  /** Deliver waiting messages to every online machine until quiet. */
  async settle(): Promise<void> {
    for (let round = 0; round < 50; round++) {
      let moved = false;
      for (const m of this.machines.values()) {
        if (!m.online) continue;
        const batch = m.mailbox.splice(0);
        for (const { from, env } of batch) {
          moved = true;
          await m.engine.receive(from, env);
        }
      }
      if (!moved) return;
    }
    throw new Error('messages never settled');
  }
}

let nextId = 0;
const card = (over: Partial<MirrorInboxItem> = {}): MirrorInboxItem => ({
  id: `rx-${++nextId}`,
  label: 'Card',
  type: 'card',
  sliceJson: { content: [{ n: nextId }] },
  senderName: 'Sam',
  senderCode: 'cmk1.sam',
  receivedAt: 1_700_000_000_000 + nextId,
  read: false,
  ...over,
});

async function linked(): Promise<{ w: World; a: Machine; b: Machine }> {
  const w = new World();
  const a = w.add('cmk1.aaa');
  const b = w.add('cmk1.bbb');
  expect(await a.engine.requestLink(b.code)).toEqual({ ok: true });
  await w.settle();
  expect(a.engine.status().state).toBe('active');
  expect(b.engine.status().state).toBe('active');
  return { w, a, b };
}

/** What the inbox owner does for a user edit: change, version, report. */
async function edit(
  w: World,
  m: Machine,
  id: string,
  field: MirrorField | 'read',
  change: (it: MirrorInboxItem) => MirrorInboxItem,
): Promise<void> {
  const me = `r-${m.code.slice(5)}`;
  m.inbox = m.inbox.map((it) => {
    if (it.id !== id) return it;
    const next = change(it);
    return field === 'read' || !m.engine.tracking ? next : bumpVersion(next, field, me, w.now);
  });
  await m.engine.localChanged([id]);
}
async function receiveCard(m: Machine, item: MirrorInboxItem): Promise<void> {
  m.inbox = [...m.inbox, item];
  await m.engine.localAdded([item.id]);
}
async function remove(m: Machine, id: string): Promise<void> {
  m.inbox = m.inbox.filter((it) => it.id !== id);
  await m.engine.localDeleted([id]);
}
const view = (m: Machine): unknown[] =>
  [...m.inbox]
    .sort((x, y) => x.id.localeCompare(y.id))
    .map((it) => {
      const meta = metaOf(it);
      return [it.id, it.senderCode, it.receivedAt, meta.read, meta.arc, meta.note, meta.tags, meta.subj];
    });
const level = (a: Machine, b: Machine): void => expect(view(a)).toEqual(view(b));

describe('linking', () => {
  it('links two machines on one account and names the partner', async () => {
    const { a, b } = await linked();
    expect(a.engine.status()).toMatchObject({ state: 'active', partnerCode: b.code, partnerLabel: 'cmk1.bbb machine' });
    expect(b.engine.status()).toMatchObject({ state: 'active', partnerCode: a.code, partnerLabel: 'cmk1.aaa machine' });
    expect(a.events.some((e) => e.type === 'linked')).toBe(true);
    expect(b.events.some((e) => e.type === 'linked')).toBe(true);
    expect(parseMirrorState(a.saved).link?.status).toBe('active');
    expect(parseMirrorState(a.saved).link?.key).toBe(parseMirrorState(b.saved).link?.key);
  });

  it('refuses a machine on another account, itself, a bad code and a second mirror', async () => {
    const w = new World();
    const a = w.add('cmk1.aaa');
    const b = w.add('cmk1.bbb');
    const other = w.add('cmk1.zzz', 'acct-2');
    expect(await a.engine.requestLink(other.code)).toEqual({ ok: false, error: 'notSameAccount' });
    expect(await a.engine.requestLink(a.code)).toEqual({ ok: false, error: 'self' });
    expect(await a.engine.requestLink('nonsense')).toEqual({ ok: false, error: 'badCode' });
    expect(a.engine.status().state).toBe('none');
    await a.engine.requestLink(b.code);
    await w.settle();
    const c = w.add('cmk1.ccc');
    expect(await a.engine.requestLink(c.code)).toEqual({ ok: false, error: 'busy' });
    expect(await c.engine.requestLink(a.code)).toEqual({ ok: true });
    await w.settle();
    expect(c.engine.status().state).toBe('none');
    expect(c.events.at(-1)).toEqual({ type: 'ended', reason: 'refusedBusy' });
    expect(a.engine.status().partnerCode).toBe(b.code);
  });

  it('the asked machine checks the account for itself', async () => {
    const w = new World();
    const a = w.add('cmk1.aaa');
    const b = w.add('cmk1.bbb', 'acct-2');
    // A's own check is skipped by sending the hello by hand.
    b.mailbox.push({ from: a.code, env: { linkId: 'L1', hello: { half: 'aGFsZg', label: 'A' } } });
    await w.settle();
    expect(b.engine.status().state).toBe('none');
  });

  it('a hello that only claims to be from a machine never completes', async () => {
    const w = new World();
    const a = w.add('cmk1.aaa');
    const b = w.add('cmk1.bbb');
    b.mailbox.push({ from: a.code, env: { linkId: 'forged', hello: { half: 'aGFsZg', label: 'A' } } });
    await w.settle();
    // B answered the real A, which never asked.
    expect(a.engine.status().state).toBe('none');
    expect(b.engine.status().state).toBe('pending');
    w.now += PENDING_LINK_TTL_MS + 1;
    await b.engine.catchUp();
    expect(b.engine.status().state).toBe('none');
    expect(b.events.at(-1)).toEqual({ type: 'ended', reason: 'expired' });
  });

  it('both machines typing each other at once still ends in one link', async () => {
    const w = new World();
    const a = w.add('cmk1.aaa');
    const b = w.add('cmk1.bbb');
    await a.engine.requestLink(b.code);
    await b.engine.requestLink(a.code);
    await w.settle();
    expect(a.engine.status().state).toBe('active');
    expect(b.engine.status().state).toBe('active');
    expect(parseMirrorState(a.saved).link?.key).toBe(parseMirrorState(b.saved).link?.key);
  });

  it('ignores notices that lack the link key', async () => {
    const { w, a, b } = await linked();
    await receiveCard(a, card({ id: 'rx-keep' }));
    await w.settle();
    const linkId = parseMirrorState(b.saved).link!.linkId;
    const body = JSON.stringify({ kind: 'state', items: [], tombs: [['rx-keep', w.now]] });
    b.mailbox.push({ from: a.code, env: { linkId, body, mac: 'AAAA' } });
    b.mailbox.push({ from: a.code, env: { linkId, body } });
    b.mailbox.push({ from: 'cmk1.zzz', env: { linkId, body: JSON.stringify({ kind: 'unlink' }), mac: 'AAAA' } });
    await w.settle();
    expect(b.inbox.map((i) => i.id)).toEqual(['rx-keep']);
    expect(b.engine.status().state).toBe('active');
  });

  it('unlinking tells the partner and keeps both inboxes', async () => {
    const { w, a, b } = await linked();
    await receiveCard(a, card());
    await w.settle();
    await a.engine.unlink();
    await w.settle();
    expect(a.engine.status().state).toBe('none');
    expect(b.engine.status().state).toBe('none');
    expect(b.events.at(-1)).toEqual({ type: 'ended', reason: 'partner' });
    expect(a.inbox).toHaveLength(1);
    expect(b.inbox).toHaveLength(1);
  });
});

describe('mirroring', () => {
  it('merges the two inboxes when the link comes up, keeping the original sender', async () => {
    const w = new World();
    const a = w.add('cmk1.aaa');
    const b = w.add('cmk1.bbb');
    a.inbox = [card({ senderCode: 'cmk1.sam', note: 'from before' }), card({ archived: true, read: true })];
    b.inbox = [card({ senderCode: 'cmk1.pat', tags: ['neg'] })];
    await a.engine.requestLink(b.code);
    await w.settle();
    expect(a.inbox).toHaveLength(3);
    level(a, b);
    expect(b.inbox.find((i) => i.note === 'from before')?.senderCode).toBe('cmk1.sam');
  });

  it('forwards a new card, then tags, note, subject, read and archive', async () => {
    const { w, a, b } = await linked();
    const c = card();
    await receiveCard(a, c);
    await w.settle();
    expect(b.inbox).toHaveLength(1);
    expect(b.inbox[0]).toMatchObject({ id: c.id, senderCode: c.senderCode, receivedAt: c.receivedAt, read: false });
    await edit(w, b, c.id, 'tags', (it) => ({ ...it, tags: ['aff', 'T'] }));
    await edit(w, b, c.id, 'note', (it) => ({ ...it, note: 'read this first' }));
    await edit(w, a, c.id, 'subj', (it) => ({ ...it, subject: 'Renamed' }));
    await edit(w, a, c.id, 'read', (it) => ({ ...it, read: true }));
    await edit(w, b, c.id, 'arc', (it) => ({ ...it, archived: true }));
    await w.settle();
    level(a, b);
    expect(a.inbox[0]).toMatchObject({ tags: ['aff', 'T'], note: 'read this first', subject: 'Renamed', read: true, archived: true });
    await edit(w, a, c.id, 'arc', (it) => {
      const { archived: _drop, ...rest } = it;
      return rest;
    });
    await edit(w, a, c.id, 'tags', (it) => ({ ...it, tags: ['aff'] }));
    await w.settle();
    level(a, b);
    expect(b.inbox[0]!.archived).toBeUndefined();
    expect(b.inbox[0]!.tags).toEqual(['aff']);
  });

  it('a delete reaches the partner and is not undone by a late copy', async () => {
    const { w, a, b } = await linked();
    const c = card();
    await receiveCard(a, c);
    await w.settle();
    await remove(b, c.id);
    await w.settle();
    expect(a.inbox).toHaveLength(0);
    // A stale state message for the deleted item changes nothing.
    await a.engine.catchUp();
    await b.engine.catchUp();
    await w.settle();
    expect(a.inbox).toHaveLength(0);
    expect(b.inbox).toHaveLength(0);
  });

  it('an invite hidden on the machine that joined stays on the other', async () => {
    const { w, a, b } = await linked();
    const invite = card({ type: 'room-invite' });
    await receiveCard(a, invite);
    await w.settle();
    a.inbox = a.inbox.filter((i) => i.id !== invite.id);
    a.engine.localHidden(invite.id);
    await a.engine.catchUp();
    await b.engine.catchUp();
    await w.settle();
    expect(a.inbox).toHaveLength(0);
    expect(b.inbox.map((i) => i.id)).toEqual([invite.id]);
    await remove(b, invite.id);
    await w.settle();
    expect(parseMirrorState(a.saved).hidden[invite.id]).toBeUndefined();
  });
});

describe('out of contact', () => {
  /** Both machines keep working while nothing gets through, then meet. */
  async function apart(
    setup: (w: World, a: Machine, b: Machine, id: string) => Promise<void>,
  ): Promise<{ a: Machine; b: Machine; id: string }> {
    const { w, a, b } = await linked();
    const c = card();
    await receiveCard(a, c);
    await w.settle();
    a.online = false;
    b.online = false;
    await setup(w, a, b, c.id);
    // Everything sent meanwhile outlived the relay's three hours.
    a.mailbox = [];
    b.mailbox = [];
    a.online = true;
    b.online = true;
    await a.engine.catchUp();
    await w.settle();
    level(a, b);
    return { a, b, id: c.id };
  }

  it('delete beats archive, whichever came last', async () => {
    const one = await apart(async (w, a, b, id) => {
      await remove(a, id);
      w.now += 60_000;
      await edit(w, b, id, 'arc', (it) => ({ ...it, archived: true }));
    });
    expect(one.a.inbox).toHaveLength(0);
    expect(one.b.inbox).toHaveLength(0);
    const two = await apart(async (w, a, b, id) => {
      await edit(w, b, id, 'note', (it) => ({ ...it, note: 'kept?' }));
      w.now += 60_000;
      await remove(a, id);
    });
    expect(two.b.inbox).toHaveLength(0);
  });

  it('archive beats an unarchive made apart', async () => {
    const { w, a, b } = await linked();
    const c = card();
    await receiveCard(a, c);
    await edit(w, a, c.id, 'arc', (it) => ({ ...it, archived: true }));
    await w.settle();
    a.online = b.online = false;
    await edit(w, a, c.id, 'arc', (it) => {
      const { archived: _d, ...rest } = it;
      return rest;
    });
    await edit(w, a, c.id, 'arc', (it) => ({ ...it, archived: true }));
    await edit(w, b, c.id, 'arc', (it) => {
      const { archived: _d, ...rest } = it;
      return rest;
    });
    a.mailbox = [];
    b.mailbox = [];
    a.online = b.online = true;
    await b.engine.catchUp();
    await w.settle();
    level(a, b);
    expect(a.inbox[0]!.archived).toBe(true);
  });

  it('keeps both notes, in the same order on both machines', async () => {
    const { a, b } = await apart(async (w, a, b, id) => {
      await edit(w, a, id, 'note', (it) => ({ ...it, note: 'laptop thought' }));
      await edit(w, b, id, 'note', (it) => ({ ...it, note: 'desktop thought' }));
    });
    expect(a.inbox[0]!.note).toBe(`laptop thought${NOTE_CONFLICT_DIVIDER}desktop thought`);
    expect(b.inbox[0]!.note).toBe(a.inbox[0]!.note);
  });

  it('a note that already holds the other is kept as it is', () => {
    expect(joinNotes('abc', 'abc and more', true)).toBe('abc and more');
    expect(joinNotes('abc and more', 'abc', false)).toBe('abc and more');
    expect(joinNotes('', 'x', true)).toBe('x');
    expect(joinNotes('x', 'x', true)).toBe('x');
  });

  it('combines tags changed apart', async () => {
    const { a, b } = await apart(async (w, a, b, id) => {
      await edit(w, a, id, 'tags', (it) => ({ ...it, tags: ['aff', 'econ'] }));
      await edit(w, b, id, 'tags', (it) => ({ ...it, tags: ['Econ', 'neg'] }));
    });
    expect(a.inbox[0]!.tags).toEqual(['aff', 'econ', 'neg']);
    expect(b.inbox[0]!.tags).toEqual(['aff', 'econ', 'neg']);
  });

  it('the later subject wins', async () => {
    const { a, b } = await apart(async (w, a, b, id) => {
      await edit(w, b, id, 'subj', (it) => ({ ...it, subject: 'Earlier' }));
      w.now += 5_000;
      await edit(w, a, id, 'subj', (it) => ({ ...it, subject: 'Later' }));
    });
    expect(a.inbox[0]!.subject).toBe('Later');
    expect(b.inbox[0]!.subject).toBe('Later');
  });

  it('one machine editing twice still beats nothing, and read wins', async () => {
    const { a, b } = await apart(async (w, a, b, id) => {
      await edit(w, a, id, 'note', (it) => ({ ...it, note: 'one' }));
      await edit(w, a, id, 'note', (it) => ({ ...it, note: 'two' }));
      await edit(w, b, id, 'read', (it) => ({ ...it, read: true }));
    });
    expect(b.inbox[0]!.note).toBe('two');
    expect(a.inbox[0]!.read).toBe(true);
  });

  it('cards that arrived on each machine while apart reach the other', async () => {
    const { a, b } = await apart(async (_w, a, b) => {
      await receiveCard(a, card());
      await receiveCard(b, card());
      await receiveCard(b, card());
    });
    expect(a.inbox).toHaveLength(4);
    expect(b.inbox).toHaveLength(4);
  });

  it('repeating every message changes nothing', async () => {
    const { w, a, b } = await linked();
    const c = card();
    await receiveCard(a, c);
    await edit(w, a, c.id, 'note', (it) => ({ ...it, note: 'n' }));
    const replay = b.mailbox.map((m) => ({ from: m.from, env: JSON.parse(JSON.stringify(m.env)) as MirrorEnvelope }));
    await w.settle();
    const before = JSON.stringify(view(b));
    b.mailbox.push(...replay.reverse(), ...replay);
    await w.settle();
    expect(JSON.stringify(view(b))).toBe(before);
    level(a, b);
  });
});

describe('leaving the account', () => {
  it('a refused send pauses the link and it catches up afterwards', async () => {
    const { w, a, b } = await linked();
    a.sendVerdict = 'auth';
    await receiveCard(a, card());
    expect(a.engine.status()).toMatchObject({ state: 'active', paused: true });
    await w.settle();
    expect(b.inbox).toHaveLength(0);
    a.sendVerdict = 'ok';
    await a.engine.catchUp();
    await w.settle();
    expect(a.engine.status().paused).toBe(false);
    expect(b.inbox).toHaveLength(1);
  });

  it('ends the link when the partner is no longer on the account', async () => {
    const { w, a, b } = await linked();
    b.account = 'acct-2';
    await receiveCard(a, card());
    expect(a.engine.status().state).toBe('none');
    expect(a.events.at(-1)).toEqual({ type: 'ended', reason: 'account' });
    await w.settle();
    expect(b.inbox).toHaveLength(0);
    // The machine that left finds out at its next catch-up.
    await b.engine.catchUp();
    expect(b.engine.status().state).toBe('none');
  });

  it('a machine that leaves drops the link without sending', async () => {
    const { a, b } = await linked();
    a.engine.drop('account');
    expect(a.engine.status().state).toBe('none');
    expect(b.mailbox).toHaveLength(0);
  });
});

describe('pieces', () => {
  it('orders versions', () => {
    expect(compareVersions({}, {})).toBe('same');
    expect(compareVersions(undefined, { a: 1 })).toBe('remote');
    expect(compareVersions({ a: 2 }, { a: 1 })).toBe('local');
    expect(compareVersions({ a: 1 }, { b: 1 })).toBe('apart');
    expect(compareVersions({ a: 1, b: 1 }, { b: 1, a: 1 })).toBe('same');
  });

  it('merging is the same from either side and settles in one step', () => {
    const base = card();
    const mine = bumpVersion({ ...base, note: 'mine', tags: ['x'] }, 'note', 'r-a', 5);
    const theirs = bumpVersion({ ...base, note: 'theirs', archived: true }, 'note', 'r-b', 9);
    const atA = mergeMeta(mine, metaOf(theirs), 'r-a', 'r-b');
    const atB = mergeMeta(theirs, metaOf(mine), 'r-b', 'r-a');
    expect(metaOf(atA)).toEqual(metaOf(atB));
    expect(mergeMeta(atA, metaOf(atB), 'r-a', 'r-b')).toBe(atA);
    expect(mergeMeta(atA, metaOf(mine), 'r-a', 'r-b')).toBe(atA);
  });

  it('the note limit matches the Inbox and holds two full notes', () => {
    expect(MIRROR_NOTE_MAX_LENGTH).toBe(INBOX_NOTE_MAX_LENGTH);
    const joined = joinNotes('a'.repeat(8000), 'b'.repeat(8000), true);
    expect(joined.length).toBe(16000 + NOTE_CONFLICT_DIVIDER.length);
  });

  it('reads back only a well-formed saved link', () => {
    expect(parseMirrorState(null)).toEqual({ link: null, tombs: {}, hidden: {} });
    expect(parseMirrorState({ link: { partnerCode: 'x', status: 'active' } }).link).toBeNull();
    const ok = parseMirrorState({
      link: { partnerCode: 'cmk1.b', linkId: 'L', myHalf: 'h', role: 'out', status: 'active', key: 'k', since: 3 },
      tombs: { 'rx-1': 7, bad: 'x' },
    });
    expect(ok.link?.partnerCode).toBe('cmk1.b');
    expect(ok.tombs).toEqual({ 'rx-1': 7 });
  });
});
