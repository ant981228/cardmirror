/**
 * Inbox mirroring — one person's two machines keep the same inbox.
 *
 * Whatever either machine receives, holds, tags, annotates, archives or
 * deletes ends up the same on the other. This module is the whole of
 * that logic and nothing else: no Electron, no network, no files. The
 * main process (pairing-ipc.ts) gives it a way to send a message to the
 * partner, a way to ask the relay whether a machine is on the same
 * account, and the inbox; tests give it two engines and a pretend relay.
 *
 * ── Linking ──────────────────────────────────────────────────────────
 * The user types the OTHER machine's pairing code on one machine. Both
 * machines must be linked to the same Debate Decoded account, which each
 * one asks the relay about independently (the relay answers yes or no
 * about one code; it supplies no key and lists nothing).
 *
 *   A → B  hello   { linkId, half_A }        sealed to B
 *   B → A  accept  { linkId, half_B, proof } sealed to A
 *   A → B  ack     { linkId, proof }
 *
 * The link key is HKDF(half_A ‖ half_B). Pairing messages are sealed to
 * the recipient but carry no proof of who sent them, so the sender code
 * inside one is only a claim. The handshake does not rely on it: each
 * half is readable only by the machine it was sealed to, so only the two
 * real machines can compute the key, and `proof` (an HMAC under it)
 * shows the other side did. Someone who knows both codes can send a
 * hello "from A", but B's accept goes to the real A, which never asked
 * and ignores it; B's half-made link expires.
 *
 * After that every mirror message carries an HMAC under the link key.
 * Without it anyone who knew a pairing code could send "delete item X".
 *
 * A machine has at most one mirror. A hello that arrives while one is
 * active is refused; the existing link must be removed first.
 *
 * ── What is mirrored, and who wins ───────────────────────────────────
 * Items keep the id they were given by the machine that first received
 * them (`rx-<relay message id>`), so both machines name an item the same
 * way and the copy shows the original sender.
 *
 *   delete      always wins (a tombstone outlives the item)
 *   archive     a version per item; archived wins a tie
 *   read        read wins (nothing marks an item unread)
 *   note        a version; two edits made apart are both kept, joined
 *   tags        a version; two edits made apart are combined
 *   subject     a version; of two edits made apart the later one wins
 *
 * "A version" is a counter per machine (a version vector with two
 * entries), so "made apart" is decided by counting, not by the clock.
 * Only the subject's tie-break reads the clock.
 *
 * An item removed because the user JOINED its session invite is hidden
 * on that machine only: not a delete, so the other machine keeps it.
 *
 * ── Catching up ──────────────────────────────────────────────────────
 * The relay keeps a message for three hours, so a notice sent while the
 * partner is off for longer is lost. Mirroring therefore never depends
 * on any one message arriving: each machine sends a SUMMARY (every
 * item's state, the tombstones, and the hidden ids) when the link comes
 * up, when its connection to the relay returns, and on a slow timer.
 * The receiver merges it, answers with its own, asks for the items it
 * lacks and sends the ones the other lacks. Changes are also sent as
 * they happen (the same data, sooner). Every merge is idempotent, so a
 * repeated or reordered message does no harm.
 */

import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

// ── Inbox item, as this module needs it ──────────────────────────────

/** A version: how many times each machine has changed a field. */
export type Version = Record<string, number>;

/** Per-field versions kept on an inbox item once mirroring is in use. */
export interface ItemSync {
  arc?: Version;
  note?: Version;
  tags?: Version;
  subj?: Version;
  /** When the subject was last set (epoch ms): the tie-break for two
   *  subject edits made apart. */
  subjAt?: number;
}

export interface MirrorInboxItem {
  id: string;
  label: string;
  type: string;
  sliceJson: unknown;
  senderName: string;
  senderCode: string;
  via?: string;
  subject?: string;
  note?: string;
  archived?: boolean;
  tags?: string[];
  receivedAt: number;
  read: boolean;
  sync?: ItemSync;
}

export type MirrorField = 'arc' | 'note' | 'tags' | 'subj';

/** Longest note kept. Above the Inbox's own typing limit's old value so
 *  two notes joined by a conflict are not cut. Mirrors
 *  `INBOX_NOTE_MAX_LENGTH` (inbox-store.ts); parity is pinned by
 *  tests/desktop/pairing-mirror.test.ts. */
export const MIRROR_NOTE_MAX_LENGTH = 20000;
const TAG_MAX_LENGTH = 40;
const TAGS_MAX = 30;
const SUBJECT_MAX_LENGTH = 120;

/** The line put between two notes kept side by side. */
export const NOTE_CONFLICT_DIVIDER = '\n\n———\n\n';

/** How long a deleted id is remembered, and a half-made link kept. */
const TOMBSTONE_TTL_MS = 180 * 24 * 60 * 60 * 1000;
export const PENDING_LINK_TTL_MS = 3 * 60 * 60 * 1000;
/** Rough cap on the item content put in one message (the relay refuses
 *  a body over 25 MB decompressed). */
const BATCH_BYTES = 4_000_000;

// ── Versions ─────────────────────────────────────────────────────────

type Order = 'same' | 'local' | 'remote' | 'apart';

export function compareVersions(local: Version | undefined, remote: Version | undefined): Order {
  const a = local ?? {};
  const b = remote ?? {};
  let aAhead = false;
  let bAhead = false;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[k] ?? 0;
    const y = b[k] ?? 0;
    if (x > y) aAhead = true;
    else if (y > x) bAhead = true;
  }
  if (aAhead && bAhead) return 'apart';
  if (aAhead) return 'local';
  if (bAhead) return 'remote';
  return 'same';
}

function joinVersions(a: Version | undefined, b: Version | undefined): Version {
  const out: Version = { ...(a ?? {}) };
  for (const [k, v] of Object.entries(b ?? {})) out[k] = Math.max(out[k] ?? 0, v);
  return out;
}

function cleanVersion(raw: unknown): Version {
  const out: Version = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isInteger(v) && v > 0 && k.length <= 64) out[k] = v;
  }
  return out;
}

/** Record that THIS machine changed `field` of `item`. */
export function bumpVersion<T extends MirrorInboxItem>(item: T, field: MirrorField, me: string, now: number): T {
  const sync: ItemSync = { ...(item.sync ?? {}) };
  const v: Version = { ...(sync[field] ?? {}) };
  v[me] = (v[me] ?? 0) + 1;
  sync[field] = v;
  if (field === 'subj') sync.subjAt = now;
  return { ...item, sync };
}

// ── What goes on the wire ────────────────────────────────────────────

/** One item's changeable state. */
export interface WireMeta {
  id: string;
  read: boolean;
  arc: boolean;
  arcV: Version;
  note: string;
  noteV: Version;
  tags: string[];
  tagsV: Version;
  subj: string;
  subjV: Version;
  subjAt: number;
}

/** The part of an item that never changes after it is received. */
export interface WireContent {
  label: string;
  type: string;
  sliceJson: unknown;
  senderName: string;
  senderCode: string;
  via?: string;
  receivedAt: number;
}

export interface WireItem {
  meta: WireMeta;
  content?: WireContent;
}

type Tomb = [id: string, deletedAt: number];

export type MirrorBody =
  | { kind: 'accept'; half: string; proof: string; label: string }
  | { kind: 'ack'; proof: string }
  | { kind: 'summary'; reply: boolean; metas: WireMeta[]; tombs: Tomb[]; hidden: string[] }
  | { kind: 'need'; ids: string[] }
  | { kind: 'state'; items: WireItem[]; tombs: Tomb[] }
  | { kind: 'unlink' };

/** The `mirror` field of a sealed pairing payload. `hello` and `refuse`
 *  come before a key exists; everything else is `body` (JSON) + `mac`. */
export interface MirrorEnvelope {
  linkId: string;
  hello?: { half: string; label: string };
  refuse?: { reason: 'busy' | 'notSameAccount' };
  body?: string;
  mac?: string;
}

export function metaOf(item: MirrorInboxItem): WireMeta {
  return {
    id: item.id,
    read: item.read === true,
    arc: item.archived === true,
    arcV: item.sync?.arc ?? {},
    note: item.note ?? '',
    noteV: item.sync?.note ?? {},
    tags: item.tags ?? [],
    tagsV: item.sync?.tags ?? {},
    subj: item.subject ?? '',
    subjV: item.sync?.subj ?? {},
    subjAt: item.sync?.subjAt ?? 0,
  };
}

function contentOf(item: MirrorInboxItem): WireContent {
  return {
    label: item.label,
    type: item.type,
    sliceJson: item.sliceJson,
    senderName: item.senderName,
    senderCode: item.senderCode,
    ...(item.via ? { via: item.via } : {}),
    receivedAt: item.receivedAt,
  };
}

function cleanTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    if (typeof r !== 'string') continue;
    const tag = r.replace(/\s+/g, ' ').trim().slice(0, TAG_MAX_LENGTH).trim();
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= TAGS_MAX) break;
  }
  return out;
}

function cleanMeta(raw: unknown): WireMeta | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Partial<WireMeta>;
  if (typeof m.id !== 'string' || !m.id || m.id.length > 200) return null;
  return {
    id: m.id,
    read: m.read === true,
    arc: m.arc === true,
    arcV: cleanVersion(m.arcV),
    note: typeof m.note === 'string' ? m.note.slice(0, MIRROR_NOTE_MAX_LENGTH) : '',
    noteV: cleanVersion(m.noteV),
    tags: cleanTags(m.tags),
    tagsV: cleanVersion(m.tagsV),
    subj: typeof m.subj === 'string' ? m.subj.replace(/\s+/g, ' ').trim().slice(0, SUBJECT_MAX_LENGTH) : '',
    subjV: cleanVersion(m.subjV),
    subjAt: typeof m.subjAt === 'number' && Number.isFinite(m.subjAt) ? m.subjAt : 0,
  };
}

function cleanContent(raw: unknown): WireContent | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Partial<WireContent>;
  if (c.sliceJson === undefined) return null;
  return {
    label: typeof c.label === 'string' ? c.label : 'Card',
    type: typeof c.type === 'string' ? c.type : '',
    sliceJson: c.sliceJson,
    senderName: typeof c.senderName === 'string' ? c.senderName : '',
    senderCode: typeof c.senderCode === 'string' ? c.senderCode : '',
    ...(typeof c.via === 'string' && c.via ? { via: c.via } : {}),
    receivedAt: typeof c.receivedAt === 'number' && Number.isFinite(c.receivedAt) ? c.receivedAt : Date.now(),
  };
}

function cleanTombs(raw: unknown): Tomb[] {
  if (!Array.isArray(raw)) return [];
  const out: Tomb[] = [];
  for (const t of raw) {
    if (Array.isArray(t) && typeof t[0] === 'string' && t[0] && typeof t[1] === 'number' && Number.isFinite(t[1])) {
      out.push([t[0], t[1]]);
    }
  }
  return out;
}

// ── Merging one item ─────────────────────────────────────────────────

function sameTags(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((t, i) => t === b[i]);
}

/** Two notes written apart, both kept. One that already holds the other
 *  is the answer (the user added to it); otherwise the two are joined,
 *  the lower machine id's first, so both machines build the same text. */
export function joinNotes(local: string, remote: string, localFirst: boolean): string {
  if (local === remote) return local;
  if (!local) return remote;
  if (!remote) return local;
  if (local.includes(remote)) return local;
  if (remote.includes(local)) return remote;
  const [first, second] = localFirst ? [local, remote] : [remote, local];
  return `${first}${NOTE_CONFLICT_DIVIDER}${second}`.slice(0, MIRROR_NOTE_MAX_LENGTH);
}

/** Two tag lists changed apart: every tag from both, the lower machine
 *  id's order first. */
function joinTags(local: readonly string[], remote: readonly string[], localFirst: boolean): string[] {
  return cleanTags(localFirst ? [...local, ...remote] : [...remote, ...local]);
}

/**
 * Fold the partner's state for one item into ours. Returns the same
 * object when nothing changed. `me` and `them` are the two machine ids
 * (they order the deterministic tie-breaks, so both machines reach the
 * same result from the same two states).
 */
export function mergeMeta<T extends MirrorInboxItem>(item: T, remote: WireMeta, me: string, them: string): T {
  const localFirst = me < them;
  const local = metaOf(item);
  const next = { ...local };

  next.read = local.read || remote.read;

  const settle = <K extends 'arc' | 'note' | 'tags' | 'subj'>(
    key: K,
    versionKey: `${K}V`,
    equal: boolean,
    onApart: () => WireMeta[K],
  ): void => {
    const order = compareVersions(local[versionKey] as Version, remote[versionKey] as Version);
    if (order === 'local' || (order === 'same' && equal)) return;
    if (order === 'remote') {
      (next[key] as WireMeta[K]) = remote[key];
      if (key === 'subj') next.subjAt = remote.subjAt;
    } else {
      // Changed apart, or (items that predate the link) the same version
      // holding different values.
      (next[key] as WireMeta[K]) = onApart();
    }
    (next[versionKey] as Version) = joinVersions(local[versionKey] as Version, remote[versionKey] as Version);
  };

  settle('arc', 'arcV', local.arc === remote.arc, () => local.arc || remote.arc);
  settle('note', 'noteV', local.note === remote.note, () => joinNotes(local.note, remote.note, localFirst));
  settle('tags', 'tagsV', sameTags(local.tags, remote.tags), () => joinTags(local.tags, remote.tags, localFirst));
  settle('subj', 'subjV', local.subj === remote.subj, () => {
    const remoteWins =
      remote.subjAt > local.subjAt || (remote.subjAt === local.subjAt && !localFirst);
    next.subjAt = remoteWins ? remote.subjAt : local.subjAt;
    return remoteWins ? remote.subj : local.subj;
  });

  if (sameMeta(next, local)) return item;
  return applyMeta(item, next);
}

/** Whether two item states are the same (version key order aside). */
export function sameMeta(a: WireMeta, b: WireMeta): boolean {
  return (
    a.read === b.read &&
    a.arc === b.arc &&
    a.note === b.note &&
    a.subj === b.subj &&
    a.subjAt === b.subjAt &&
    sameTags(a.tags, b.tags) &&
    compareVersions(a.arcV, b.arcV) === 'same' &&
    compareVersions(a.noteV, b.noteV) === 'same' &&
    compareVersions(a.tagsV, b.tagsV) === 'same' &&
    compareVersions(a.subjV, b.subjV) === 'same'
  );
}

function applyMeta<T extends MirrorInboxItem>(item: T, meta: WireMeta): T {
  const { subject: _s, note: _n, archived: _a, tags: _t, sync: _y, ...rest } = item;
  const sync: ItemSync = {};
  if (Object.keys(meta.arcV).length) sync.arc = meta.arcV;
  if (Object.keys(meta.noteV).length) sync.note = meta.noteV;
  if (Object.keys(meta.tagsV).length) sync.tags = meta.tagsV;
  if (Object.keys(meta.subjV).length) sync.subj = meta.subjV;
  if (meta.subjAt) sync.subjAt = meta.subjAt;
  return {
    ...rest,
    read: meta.read,
    ...(meta.subj ? { subject: meta.subj } : {}),
    ...(meta.note ? { note: meta.note } : {}),
    ...(meta.arc ? { archived: true } : {}),
    ...(meta.tags.length ? { tags: meta.tags } : {}),
    ...(Object.keys(sync).length ? { sync } : {}),
  } as T;
}

function itemFromWire(meta: WireMeta, content: WireContent): MirrorInboxItem {
  return applyMeta(
    {
      id: meta.id,
      label: content.label,
      type: content.type,
      sliceJson: content.sliceJson,
      senderName: content.senderName,
      senderCode: content.senderCode,
      ...(content.via ? { via: content.via } : {}),
      receivedAt: content.receivedAt,
      read: meta.read,
    },
    meta,
  );
}

// ── Link key ─────────────────────────────────────────────────────────

const KEY_INFO = Buffer.from('cardmirror-inbox-mirror-v1');

export function deriveLinkKey(halfA: string, halfB: string, linkId: string): string {
  const ikm = Buffer.concat([Buffer.from(halfA, 'base64url'), Buffer.from(halfB, 'base64url')]);
  return Buffer.from(hkdfSync('sha256', ikm, Buffer.from(linkId, 'utf8'), KEY_INFO, 32)).toString('base64url');
}

function hmac(key: string, text: string): string {
  return createHmac('sha256', Buffer.from(key, 'base64url')).update(text, 'utf8').digest('base64url');
}

function macMatches(key: string, text: string, mac: unknown): boolean {
  if (typeof mac !== 'string') return false;
  const want = Buffer.from(hmac(key, text), 'base64url');
  const got = Buffer.from(mac, 'base64url');
  return want.length === got.length && timingSafeEqual(want, got);
}

// ── The engine ───────────────────────────────────────────────────────

export interface MirrorLink {
  partnerCode: string;
  /** The partner's machine name, for the settings row ('' if unknown). */
  partnerLabel: string;
  linkId: string;
  /** 'out' = this machine typed the code; 'in' = it was asked. */
  role: 'out' | 'in';
  status: 'pending' | 'active';
  myHalf: string;
  key?: string;
  since: number;
}

/** What is written to disk (pairing-mirror.json). */
export interface MirrorPersisted {
  link: MirrorLink | null;
  /** Deleted ids, with when. Kept only while a link exists. */
  tombs: Record<string, number>;
  /** Ids removed on this machine only (a joined invite). */
  hidden: Record<string, number>;
}

export function emptyMirrorState(): MirrorPersisted {
  return { link: null, tombs: {}, hidden: {} };
}

export function parseMirrorState(raw: unknown): MirrorPersisted {
  const out = emptyMirrorState();
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Partial<MirrorPersisted>;
  const l = r.link as Partial<MirrorLink> | null | undefined;
  if (
    l &&
    typeof l.partnerCode === 'string' &&
    typeof l.linkId === 'string' &&
    typeof l.myHalf === 'string' &&
    (l.role === 'out' || l.role === 'in') &&
    (l.status === 'pending' || (l.status === 'active' && typeof l.key === 'string'))
  ) {
    out.link = {
      partnerCode: l.partnerCode,
      partnerLabel: typeof l.partnerLabel === 'string' ? l.partnerLabel : '',
      linkId: l.linkId,
      role: l.role,
      status: l.status,
      myHalf: l.myHalf,
      ...(typeof l.key === 'string' ? { key: l.key } : {}),
      since: typeof l.since === 'number' ? l.since : 0,
    };
  }
  for (const key of ['tombs', 'hidden'] as const) {
    const src = r[key];
    if (src && typeof src === 'object') {
      for (const [id, at] of Object.entries(src)) if (typeof at === 'number') out[key][id] = at;
    }
  }
  return out;
}

/** How a send to the partner went. `auth` = the relay would not take it
 *  from this machine (no usable account right now): mirroring pauses.
 *  `notSameAccount` = the relay says the partner is no longer on this
 *  account: the link ends. */
export type MirrorSendResult = 'ok' | 'auth' | 'notSameAccount' | 'fail';
/** The relay's answer about one machine. */
export type SameAccount = 'same' | 'different' | 'unauthorized' | 'error';

export type MirrorEndReason = 'user' | 'partner' | 'account' | 'refusedBusy' | 'refusedAccount' | 'expired';

export type MirrorEvent =
  | { type: 'linked'; partnerLabel: string }
  | { type: 'ended'; reason: MirrorEndReason }
  | { type: 'status' };

export interface MirrorStatus {
  state: 'none' | 'pending' | 'active';
  partnerCode: string;
  partnerLabel: string;
  /** Active, but this machine cannot send right now (account lapsed or
   *  not linked): changes wait and catch up later. */
  paused: boolean;
}

export type MirrorLinkError = 'self' | 'badCode' | 'busy' | 'notSameAccount' | 'account' | 'network';

export interface MirrorDeps {
  now(): number;
  /** This machine's pairing code. */
  myCode(): string;
  /** The relay's routing id for a pairing code. Throws on a bad code. */
  routingId(code: string): string;
  /** This machine's name, shown on the partner's settings row. */
  label(): string;
  randomId(bytes: number): string;
  send(partnerCode: string, envelope: MirrorEnvelope): Promise<MirrorSendResult>;
  sameAccount(routingId: string): Promise<SameAccount>;
  getInbox(): MirrorInboxItem[];
  /** Replace the inbox (the engine added, changed or removed items). */
  setInbox(items: MirrorInboxItem[]): void;
  /** The link, tombstones or hidden ids changed: write them. */
  persist(state: MirrorPersisted): void;
  emit(event: MirrorEvent): void;
}

export class MirrorEngine {
  private state: MirrorPersisted;
  private paused = false;

  constructor(
    private readonly deps: MirrorDeps,
    initial: MirrorPersisted = emptyMirrorState(),
  ) {
    this.state = initial;
  }

  // ── Introspection ──────────────────────────────────────────────────

  status(): MirrorStatus {
    const link = this.state.link;
    return {
      state: link ? link.status : 'none',
      partnerCode: link?.partnerCode ?? '',
      partnerLabel: link?.partnerLabel ?? '',
      paused: !!link && link.status === 'active' && this.paused,
    };
  }

  /** Whether changes to the inbox should be versioned and reported. */
  get tracking(): boolean {
    return this.state.link !== null;
  }

  private get active(): (MirrorLink & { key: string }) | null {
    const l = this.state.link;
    return l && l.status === 'active' && l.key ? (l as MirrorLink & { key: string }) : null;
  }

  private me(): string {
    return this.deps.routingId(this.deps.myCode());
  }

  private save(): void {
    this.deps.persist(this.state);
  }

  // ── Linking ────────────────────────────────────────────────────────

  async requestLink(rawCode: string): Promise<{ ok: true } | { ok: false; error: MirrorLinkError }> {
    const partnerCode = rawCode.trim();
    let partnerRouting: string;
    try {
      partnerRouting = this.deps.routingId(partnerCode);
    } catch {
      return { ok: false, error: 'badCode' };
    }
    if (!partnerCode || !partnerRouting) return { ok: false, error: 'badCode' };
    if (partnerRouting === this.me()) return { ok: false, error: 'self' };
    this.expirePending();
    if (this.state.link) return { ok: false, error: 'busy' };
    const verdict = await this.deps.sameAccount(partnerRouting);
    if (verdict === 'different') return { ok: false, error: 'notSameAccount' };
    if (verdict === 'unauthorized') return { ok: false, error: 'account' };
    if (verdict === 'error') return { ok: false, error: 'network' };
    if (this.state.link) return { ok: false, error: 'busy' };
    const link: MirrorLink = {
      partnerCode,
      partnerLabel: '',
      linkId: this.deps.randomId(16),
      role: 'out',
      status: 'pending',
      myHalf: this.deps.randomId(32),
      since: this.deps.now(),
    };
    this.state.link = link;
    this.save();
    const sent = await this.deps.send(partnerCode, {
      linkId: link.linkId,
      hello: { half: link.myHalf, label: this.deps.label() },
    });
    if (sent !== 'ok') {
      if (this.state.link?.linkId === link.linkId) {
        this.state.link = null;
        this.save();
      }
      return { ok: false, error: sent === 'fail' ? 'network' : sent === 'auth' ? 'account' : 'notSameAccount' };
    }
    this.deps.emit({ type: 'status' });
    return { ok: true };
  }

  /** End the link from this machine. Tells the partner when it can. */
  async unlink(reason: MirrorEndReason = 'user'): Promise<void> {
    const link = this.state.link;
    if (!link) return;
    const active = this.active;
    this.endLink(reason);
    if (active) await this.sendBody(active, { kind: 'unlink' }).catch(() => {});
  }

  /** Drop the link without a word to the partner (this machine can no
   *  longer send: it left the account). */
  drop(reason: MirrorEndReason): void {
    if (this.state.link) this.endLink(reason);
  }

  private endLink(reason: MirrorEndReason): void {
    this.state = emptyMirrorState();
    this.paused = false;
    this.save();
    this.deps.emit({ type: 'ended', reason });
  }

  private expirePending(): void {
    const link = this.state.link;
    if (link && link.status === 'pending' && this.deps.now() - link.since > PENDING_LINK_TTL_MS) {
      this.endLink('expired');
    }
  }

  private activate(link: MirrorLink, key: string, partnerLabel: string): void {
    this.state.link = { ...link, status: 'active', key, partnerLabel, since: this.deps.now() };
    this.paused = false;
    this.save();
    this.deps.emit({ type: 'linked', partnerLabel });
  }

  // ── Receiving ──────────────────────────────────────────────────────

  /** A mirror message arrived (already unsealed). `senderCode` is what
   *  the message CLAIMS; it is used only to pick which key to check and
   *  where to answer. */
  async receive(senderCode: string, raw: unknown): Promise<void> {
    if (!raw || typeof raw !== 'object') return;
    const env = raw as MirrorEnvelope;
    if (typeof env.linkId !== 'string' || !env.linkId || typeof senderCode !== 'string' || !senderCode) return;
    this.expirePending();
    if (env.hello) return this.onHello(senderCode, env.linkId, env.hello);
    if (env.refuse) return this.onRefuse(senderCode, env.linkId, env.refuse.reason);
    if (typeof env.body !== 'string') return;
    let body: MirrorBody;
    try {
      body = JSON.parse(env.body) as MirrorBody;
    } catch {
      return;
    }
    if (!body || typeof body !== 'object') return;
    if (body.kind === 'accept') return this.onAccept(senderCode, env, body);
    if (body.kind === 'ack') return this.onAck(senderCode, env, body);
    const link = this.active;
    if (!link || link.linkId !== env.linkId || link.partnerCode !== senderCode) return;
    if (!macMatches(link.key, env.body, env.mac)) return;
    if (body.kind === 'unlink') return this.endLink('partner');
    if (body.kind === 'summary') return this.onSummary(link, body);
    if (body.kind === 'need') return this.onNeed(link, body);
    if (body.kind === 'state') return this.onState(link, body);
  }

  private async onHello(
    senderCode: string,
    linkId: string,
    hello: { half: string; label: string },
  ): Promise<void> {
    if (typeof hello.half !== 'string' || !hello.half) return;
    let senderRouting: string;
    try {
      senderRouting = this.deps.routingId(senderCode);
    } catch {
      return;
    }
    if (senderRouting === this.me()) return;
    const existing = this.state.link;
    if (existing?.status === 'active') {
      await this.deps.send(senderCode, { linkId, refuse: { reason: 'busy' } });
      return;
    }
    if (existing?.role === 'out') {
      if (existing.partnerCode !== senderCode) {
        await this.deps.send(senderCode, { linkId, refuse: { reason: 'busy' } });
        return;
      }
      // Both machines typed each other's code. The lower id's request
      // stands; the other machine answers it.
      if (this.me() < senderRouting) return;
    }
    const verdict = await this.deps.sameAccount(senderRouting);
    if (verdict !== 'same') {
      if (verdict === 'different') {
        await this.deps.send(senderCode, { linkId, refuse: { reason: 'notSameAccount' } });
      }
      return;
    }
    if (this.state.link?.status === 'active') return;
    const myHalf = this.deps.randomId(32);
    const link: MirrorLink = {
      partnerCode: senderCode,
      partnerLabel: typeof hello.label === 'string' ? hello.label.slice(0, 64) : '',
      linkId,
      role: 'in',
      status: 'pending',
      myHalf,
      since: this.deps.now(),
    };
    const key = deriveLinkKey(hello.half, myHalf, linkId);
    this.state.link = { ...link, key };
    this.save();
    this.deps.emit({ type: 'status' });
    const body = JSON.stringify({
      kind: 'accept',
      half: myHalf,
      proof: hmac(key, `accept:${linkId}`),
      label: this.deps.label(),
    } satisfies MirrorBody);
    await this.deps.send(senderCode, { linkId, body });
  }

  private onRefuse(senderCode: string, linkId: string, reason: unknown): void {
    const link = this.state.link;
    if (!link || link.status !== 'pending' || link.role !== 'out') return;
    if (link.linkId !== linkId || link.partnerCode !== senderCode) return;
    this.endLink(reason === 'notSameAccount' ? 'refusedAccount' : 'refusedBusy');
  }

  private async onAccept(
    senderCode: string,
    env: MirrorEnvelope,
    body: Extract<MirrorBody, { kind: 'accept' }>,
  ): Promise<void> {
    const link = this.state.link;
    if (!link || link.status !== 'pending' || link.role !== 'out') return;
    if (link.linkId !== env.linkId || link.partnerCode !== senderCode) return;
    if (typeof body.half !== 'string' || !body.half) return;
    const key = deriveLinkKey(link.myHalf, body.half, link.linkId);
    if (!macMatches(key, `accept:${link.linkId}`, body.proof)) return;
    this.activate(link, key, typeof body.label === 'string' ? body.label.slice(0, 64) : '');
    const ack = JSON.stringify({ kind: 'ack', proof: hmac(key, `ack:${link.linkId}`) } satisfies MirrorBody);
    await this.deps.send(senderCode, { linkId: link.linkId, body: ack });
    await this.catchUp();
  }

  private async onAck(
    senderCode: string,
    env: MirrorEnvelope,
    body: Extract<MirrorBody, { kind: 'ack' }>,
  ): Promise<void> {
    const link = this.state.link;
    if (!link || link.status !== 'pending' || link.role !== 'in' || !link.key) return;
    if (link.linkId !== env.linkId || link.partnerCode !== senderCode) return;
    if (!macMatches(link.key, `ack:${link.linkId}`, body.proof)) return;
    this.activate(link, link.key, link.partnerLabel);
    await this.catchUp();
  }

  // ── Sending ────────────────────────────────────────────────────────

  private async sendBody(link: MirrorLink & { key: string }, body: MirrorBody): Promise<MirrorSendResult> {
    const text = JSON.stringify(body);
    const result = await this.deps.send(link.partnerCode, {
      linkId: link.linkId,
      body: text,
      mac: hmac(link.key, text),
    });
    if (this.state.link?.linkId !== link.linkId) return result;
    if (result === 'notSameAccount') {
      this.endLink('account');
    } else {
      const paused = result === 'auth';
      if (paused !== this.paused && (result === 'auth' || result === 'ok')) {
        this.paused = paused;
        this.deps.emit({ type: 'status' });
      }
    }
    return result;
  }

  private summary(reply: boolean): MirrorBody {
    this.sweep();
    return {
      kind: 'summary',
      reply,
      metas: this.deps.getInbox().map(metaOf),
      tombs: Object.entries(this.state.tombs),
      hidden: Object.keys(this.state.hidden),
    };
  }

  /** Forget tombstones and hidden ids past their keep time. */
  private sweep(): void {
    const cutoff = this.deps.now() - TOMBSTONE_TTL_MS;
    let changed = false;
    for (const store of [this.state.tombs, this.state.hidden]) {
      for (const [id, at] of Object.entries(store)) {
        if (at < cutoff) {
          delete store[id];
          changed = true;
        }
      }
    }
    if (changed) this.save();
  }

  /**
   * Bring the two machines level: check the partner is still on this
   * account, then send a summary. Called when the link comes up, when
   * the connection to the relay returns, and on a slow timer.
   */
  async catchUp(): Promise<void> {
    this.expirePending();
    const link = this.active;
    if (!link) return;
    let partnerRouting: string;
    try {
      partnerRouting = this.deps.routingId(link.partnerCode);
    } catch {
      return;
    }
    const verdict = await this.deps.sameAccount(partnerRouting);
    if (this.state.link?.linkId !== link.linkId) return;
    if (verdict === 'different') return this.endLink('account');
    if (verdict === 'unauthorized') {
      if (!this.paused) {
        this.paused = true;
        this.deps.emit({ type: 'status' });
      }
      return;
    }
    await this.sendBody(link, this.summary(false));
  }

  private async sendItems(link: MirrorLink & { key: string }, items: MirrorInboxItem[], tombs: Tomb[]): Promise<void> {
    let batch: WireItem[] = [];
    let size = 0;
    let first = true;
    const flush = async (): Promise<void> => {
      if (batch.length === 0 && !(first && tombs.length > 0)) return;
      await this.sendBody(link, { kind: 'state', items: batch, tombs: first ? tombs : [] });
      first = false;
      batch = [];
      size = 0;
    };
    for (const item of items) {
      const wire: WireItem = { meta: metaOf(item), content: contentOf(item) };
      const bytes = JSON.stringify(wire.content).length;
      if (batch.length > 0 && size + bytes > BATCH_BYTES) await flush();
      batch.push(wire);
      size += bytes;
    }
    await flush();
  }

  // ── Local changes (called by the inbox's owner) ────────────────────

  /** Items this machine just received from someone else. */
  async localAdded(ids: readonly string[]): Promise<void> {
    const link = this.active;
    if (!link || ids.length === 0) return;
    const want = new Set(ids);
    await this.sendItems(
      link,
      this.deps.getInbox().filter((it) => want.has(it.id)),
      [],
    );
  }

  /** Items whose tags, note, subject, read or archive state the user
   *  just changed here (already versioned with `bumpVersion`). */
  async localChanged(ids: readonly string[]): Promise<void> {
    const link = this.active;
    if (!link || ids.length === 0) return;
    const want = new Set(ids);
    const items = this.deps
      .getInbox()
      .filter((it) => want.has(it.id))
      .map((it) => ({ meta: metaOf(it) }));
    if (items.length > 0) await this.sendBody(link, { kind: 'state', items, tombs: [] });
  }

  /** Items the user deleted here. Recorded whenever a link exists, even
   *  a paused one, so the delete still wins when contact returns. */
  async localDeleted(ids: readonly string[]): Promise<void> {
    if (!this.state.link || ids.length === 0) return;
    const now = this.deps.now();
    const tombs: Tomb[] = ids.map((id) => [id, now]);
    for (const [id, at] of tombs) {
      this.state.tombs[id] = at;
      delete this.state.hidden[id];
    }
    this.save();
    const link = this.active;
    if (link) await this.sendBody(link, { kind: 'state', items: [], tombs });
  }

  /** An item removed on this machine only (its session invite was
   *  joined). The partner keeps its copy, and this machine does not take
   *  it back. */
  localHidden(id: string): void {
    if (!this.state.link) return;
    this.state.hidden[id] = this.deps.now();
    this.save();
  }

  // ── Applying what the partner sent ─────────────────────────────────

  private applyTombs(tombs: Tomb[]): boolean {
    if (tombs.length === 0) return false;
    const gone = new Set<string>();
    for (const [id, at] of tombs) {
      if (this.state.tombs[id] === undefined) this.state.tombs[id] = at;
      delete this.state.hidden[id];
      gone.add(id);
    }
    const inbox = this.deps.getInbox();
    const kept = inbox.filter((it) => !gone.has(it.id));
    if (kept.length !== inbox.length) this.deps.setInbox(kept);
    this.save();
    return kept.length !== inbox.length;
  }

  /** Merge the partner's metas into items we hold. `need` = the ids we
   *  do not hold (and are not deleted or hidden here); `differ` = held
   *  items whose merged state is not what the partner sent, so the
   *  partner has yet to see it. */
  private applyMetas(link: MirrorLink, metas: WireMeta[]): { need: string[]; differ: string[] } {
    const me = this.me();
    const them = this.deps.routingId(link.partnerCode);
    const incoming = new Map(metas.map((m) => [m.id, m]));
    const inbox = this.deps.getInbox();
    const held = new Set<string>();
    const differ: string[] = [];
    let changed = false;
    const next = inbox.map((it) => {
      held.add(it.id);
      const remote = incoming.get(it.id);
      if (!remote) return it;
      const merged = mergeMeta(it, remote, me, them);
      if (merged !== it) changed = true;
      if (!sameMeta(metaOf(merged), remote)) differ.push(it.id);
      return merged;
    });
    if (changed) this.deps.setInbox(next);
    const need = metas
      .map((m) => m.id)
      .filter((id) => !held.has(id) && this.state.tombs[id] === undefined && this.state.hidden[id] === undefined);
    return { need, differ };
  }

  private async onSummary(
    link: MirrorLink & { key: string },
    body: Extract<MirrorBody, { kind: 'summary' }>,
  ): Promise<void> {
    const metas = (Array.isArray(body.metas) ? body.metas : []).map(cleanMeta).filter((m): m is WireMeta => !!m);
    const tombs = cleanTombs(body.tombs);
    const theirHidden = new Set(Array.isArray(body.hidden) ? body.hidden.filter((h) => typeof h === 'string') : []);
    this.applyTombs(tombs);
    const { need, differ } = this.applyMetas(link, metas);
    // Answer with our own summary first: it carries our tombstones, so
    // the partner drops deleted items before we send it anything. A
    // summary that IS an answer gets only what the partner has not seen.
    if (body.reply !== true) await this.sendBody(link, this.summary(true));
    else await this.localChanged(differ);
    if (need.length > 0) await this.sendBody(link, { kind: 'need', ids: need });
    const theirs = new Set(metas.map((m) => m.id));
    const theirTombs = new Set(tombs.map((t) => t[0]));
    const give = this.deps
      .getInbox()
      .filter((it) => !theirs.has(it.id) && !theirTombs.has(it.id) && !theirHidden.has(it.id));
    if (give.length > 0) await this.sendItems(link, give, []);
  }

  private async onNeed(link: MirrorLink & { key: string }, body: Extract<MirrorBody, { kind: 'need' }>): Promise<void> {
    const want = new Set(Array.isArray(body.ids) ? body.ids.filter((i) => typeof i === 'string') : []);
    const items = this.deps.getInbox().filter((it) => want.has(it.id));
    if (items.length > 0) await this.sendItems(link, items, []);
  }

  private async onState(link: MirrorLink, body: Extract<MirrorBody, { kind: 'state' }>): Promise<void> {
    this.applyTombs(cleanTombs(body.tombs));
    const raw = Array.isArray(body.items) ? body.items : [];
    const metas: WireMeta[] = [];
    const fresh: MirrorInboxItem[] = [];
    const held = new Set(this.deps.getInbox().map((it) => it.id));
    for (const r of raw) {
      const meta = cleanMeta((r as WireItem | null)?.meta);
      if (!meta) continue;
      if (held.has(meta.id)) {
        metas.push(meta);
        continue;
      }
      if (this.state.tombs[meta.id] !== undefined || this.state.hidden[meta.id] !== undefined) continue;
      const content = cleanContent((r as WireItem).content);
      if (!content) continue; // state for an item we lack: the next summary asks for it
      fresh.push(itemFromWire(meta, content));
      held.add(meta.id);
    }
    const differ = metas.length > 0 ? this.applyMetas(link, metas).differ : [];
    if (fresh.length > 0) this.deps.setInbox([...this.deps.getInbox(), ...fresh]);
    // Our merge came out different from what was sent (two edits made
    // apart): the partner needs the result.
    await this.localChanged(differ);
  }
}

/** A fresh random id, base64url. */
export function randomMirrorId(bytes: number): string {
  return randomBytes(bytes).toString('base64url');
}
