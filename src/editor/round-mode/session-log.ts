/**
 * Round Mode's record of a co-editing session open on this device:
 * that it is open, who its participants say they are, and what other
 * people change in it. Your own edits are never recorded.
 *
 * Identity. A session knows each participant only by a session id that
 * is new on every join. Each client therefore declares itself once per
 * join, inside the encrypted session data (the `meta` map, key
 * `who:<session id>`): the machine id its personal code hashes to, and
 * its display name. The relay sees none of it. A declaration is a
 * claim, not a proof, and any participant can write to `meta`, so a
 * declaration that changes is recorded as a change.
 *
 * Edits. The binding renders a partner's change as a transaction
 * carrying its sync meta; Loro's event tells an import from a local
 * undo. Which participants it came from is read off the version
 * vector: whoever's counter advanced since the last change this module
 * saw. A document open in several views renders the change once per
 * view; only the first finds an advance, so it is recorded once.
 * A burst of edits by the same people in the same place is one record.
 */

import { Plugin, type EditorState, type Transaction } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { AddMarkStep, AddNodeMarkStep, RemoveMarkStep, RemoveNodeMarkStep } from 'prosemirror-transform';
import { loroSyncPluginKey } from 'loro-prosemirror';
import type { LoroDoc } from 'loro-crdt';
import { logRoundEntry, roundModeActive, subscribeRoundMode } from './round-mode.js';
import { roundExcerpt } from './round-store.js';
import type { RoundAuthor } from './round-report.js';

export const WHO_PREFIX = 'who:';
/** A burst is written this long after its last edit, or at this age. */
const BURST_IDLE_MS = 3000;
const BURST_MAX_MS = 15000;

/** The value stored under `who:<session id>`. */
export function encodeDeclaration(rid: string, name: string): string {
  return `${rid}\n${name.replace(/\s+/g, ' ').trim().slice(0, 80)}`;
}
export function decodeDeclaration(value: unknown): { rid: string; name: string } | null {
  if (typeof value !== 'string') return null;
  const at = value.indexOf('\n');
  return at < 0 ? { rid: '', name: value } : { rid: value.slice(0, at), name: value.slice(at + 1) };
}

export interface RoundSessionInfo {
  loroDoc: LoroDoc;
  /** Short id of the room, to tell sessions apart in the log. */
  session: string;
  role: string;
  title: () => string;
  /** The file this document is saved as on this device, if any. */
  file: () => string | null;
  /** The display name a participant is showing right now, if known. */
  presenceName: (peer: string) => string;
}

export interface RoundSessionLog {
  plugin: Plugin;
  dispose(): void;
}

interface Burst {
  key: string;
  by: RoundAuthor[];
  where: string;
  ins: number;
  del: number;
  insText: string;
  delText: string;
  fmt: Set<string>;
  fmtText: string;
  started: number;
  timer: ReturnType<typeof setTimeout> | null;
}

const HEADINGS = new Set(['pocket', 'hat', 'block', 'tag', 'analytic']);

/** The nearest heading at or above `pos`: the enclosing card's tag, or
 *  the closest heading before it. */
export function headingAbove(doc: PMNode, pos: number): string {
  const $pos = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)));
  for (let d = $pos.depth; d > 0; d--) {
    const first = $pos.node(d).firstChild;
    if (first && HEADINGS.has(first.type.name) && first.textContent.trim()) return first.textContent.trim();
  }
  const top = $pos.index(0);
  for (let i = Math.min(top, doc.childCount - 1); i >= 0 && i > top - 400; i--) {
    const node = doc.child(i);
    if (HEADINGS.has(node.type.name) && node.textContent.trim()) return node.textContent.trim();
    const first = node.firstChild;
    if (first && HEADINGS.has(first.type.name) && first.textContent.trim()) return first.textContent.trim();
  }
  return '';
}

/** Drop what two strings share at their start and end, so a change the
 *  binding rendered as "replace this span with that one" shows only
 *  what differs. */
function trimCommon(a: string, b: string): [string, string] {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  return [a.slice(s, a.length - e), b.slice(s, b.length - e)];
}

export interface TransactionChange {
  ins: number;
  del: number;
  insText: string;
  delText: string;
  fmt: string[];
  fmtText: string;
  /** A position in the new document near the first change. */
  pos: number;
}

/** What a transaction added, removed and reformatted, as text. */
export function describeTransaction(tr: Transaction): TransactionChange {
  const out: TransactionChange = { ins: 0, del: 0, insText: '', delText: '', fmt: [], fmtText: '', pos: -1 };
  const added: string[] = [];
  const removed: string[] = [];
  const fmt = new Set<string>();
  tr.steps.forEach((step, i) => {
    const before = tr.docs[i]!;
    const after = tr.docs[i + 1] ?? tr.doc;
    let touched = false;
    step.getMap().forEach((oldStart, oldEnd, newStart, newEnd) => {
      touched = true;
      const [gone, came] = trimCommon(
        before.textBetween(oldStart, oldEnd, ' ', ' '),
        after.textBetween(newStart, newEnd, ' ', ' '),
      );
      if (gone) {
        out.del += gone.length;
        removed.push(gone);
      }
      if (came) {
        out.ins += came.length;
        added.push(came);
      }
      if ((gone || came) && out.pos < 0) out.pos = tr.mapping.slice(i + 1).map(newStart);
    });
    if (touched) return;
    // A step that moves nothing: marks or node attributes.
    const s = step as unknown as { from?: number; to?: number; pos?: number; mark?: { type: { name: string } } };
    const removing = step instanceof RemoveMarkStep || step instanceof RemoveNodeMarkStep;
    const adding = step instanceof AddMarkStep || step instanceof AddNodeMarkStep;
    if (s.mark && (adding || removing)) {
      fmt.add(`${removing ? 'removed' : 'added'} ${s.mark.type.name.replace(/_mark$|_direct$/, '')}`);
    }
    else fmt.add('structure');
    if (typeof s.from === 'number' && typeof s.to === 'number' && !out.fmtText) {
      out.fmtText = roundExcerpt(after.textBetween(s.from, Math.min(s.to, after.content.size), ' ', ' '));
      if (out.pos < 0) out.pos = tr.mapping.slice(i + 1).map(s.from);
    } else if (typeof s.pos === 'number' && out.pos < 0) {
      out.pos = tr.mapping.slice(i + 1).map(s.pos);
    }
  });
  // Raw, so a burst can join typing as it was typed (leading spaces and
  // all); the record's excerpt is cut when the burst is written.
  out.insText = added.join(' … ').slice(0, 600);
  out.delText = removed.join(' … ').slice(0, 600);
  out.fmt = [...fmt];
  return out;
}

export function attachRoundSessionLog(info: RoundSessionInfo): RoundSessionLog {
  const { loroDoc } = info;
  const own = String(loroDoc.peerIdStr);
  const meta = loroDoc.getMap('meta');

  // ── Declarations ──
  const declared = new Map<string, string>();
  const readDeclarations = (): Map<string, string> => {
    const out = new Map<string, string>();
    for (const [key, value] of Object.entries(meta.toJSON() as Record<string, unknown>)) {
      if (key.startsWith(WHO_PREFIX) && typeof value === 'string') out.set(key.slice(WHO_PREFIX.length), value);
    }
    return out;
  };
  const noteDeclaration = (peer: string, value: string, was?: string): void => {
    if (peer === own) return;
    const d = decodeDeclaration(value);
    if (!d) return;
    const prev = was !== undefined ? decodeDeclaration(was) : null;
    logRoundEntry({
      k: 'declare',
      session: info.session,
      title: info.title(),
      peer,
      rid: d.rid,
      name: d.name,
      ...(prev ? { was: prev } : {}),
    });
  };
  const syncDeclarations = (): void => {
    for (const [peer, value] of readDeclarations()) {
      const was = declared.get(peer);
      if (was === value) continue;
      declared.set(peer, value);
      noteDeclaration(peer, value, was);
    }
  };
  for (const [peer, value] of readDeclarations()) declared.set(peer, value);
  const metaUnsub = meta.subscribe(() => syncDeclarations());

  const author = (peer: string): RoundAuthor => {
    const d = decodeDeclaration(declared.get(peer));
    return { peer, name: d?.name || info.presenceName(peer), rid: d?.rid ?? '' };
  };

  // ── Open / closed ──
  const noteOpen = (): void => {
    logRoundEntry({ k: 'session-open', session: info.session, title: info.title(), file: info.file() ?? '', role: info.role });
    for (const [peer, value] of declared) noteDeclaration(peer, value);
  };
  let wasActive = roundModeActive();
  if (wasActive) noteOpen();
  const roundUnsub = subscribeRoundMode(() => {
    const active = roundModeActive();
    if (active && !wasActive) noteOpen();
    if (!active) dropBurst();
    wasActive = active;
  });

  // ── Edits ──
  let lastBy = 'local';
  const eventUnsub = loroDoc.subscribe((e) => {
    lastBy = e.by;
  });
  let seen = new Map<string, number>(loroDoc.version().toJSON() as Map<string, number>);
  /** Participants whose counters moved since the last look. */
  const advanced = (): string[] => {
    const nowVv = loroDoc.version().toJSON() as Map<string, number>;
    const out: string[] = [];
    for (const [peer, counter] of nowVv) {
      if ((seen.get(peer) ?? 0) < counter && String(peer) !== own) out.push(String(peer));
    }
    seen = new Map(nowVv);
    return out;
  };

  let burst: Burst | null = null;
  const dropBurst = (): void => {
    if (burst?.timer) clearTimeout(burst.timer);
    burst = null;
  };
  const flush = (): void => {
    const b = burst;
    if (!b) return;
    dropBurst();
    logRoundEntry({
      k: 'edit',
      session: info.session,
      title: info.title(),
      file: info.file() ?? '',
      by: b.by,
      where: b.where,
      ins: b.ins,
      del: b.del,
      insText: roundExcerpt(b.insText),
      delText: roundExcerpt(b.delText),
      ...(b.fmt.size ? { fmt: [...b.fmt], fmtText: b.fmtText } : {}),
    });
  };
  const join = (a: string, b: string): string => (a && b ? `${a} … ${b}` : a || b);
  const record = (tr: Transaction, state: EditorState): void => {
    const peers = advanced();
    if (peers.length === 0 || !roundModeActive()) return;
    const change = describeTransaction(tr);
    if (!change.ins && !change.del && change.fmt.length === 0) return;
    const where = change.pos >= 0 ? headingAbove(state.doc, change.pos) : '';
    const key = `${[...peers].sort().join(',')}|${where}`;
    const now = Date.now();
    if (burst && (burst.key !== key || now - burst.started > BURST_MAX_MS)) flush();
    if (!burst) {
      burst = { key, by: peers.map(author), where, ins: 0, del: 0, insText: '', delText: '', fmt: new Set(), fmtText: '', started: now, timer: null };
    }
    burst.ins += change.ins;
    burst.del += change.del;
    // Typing arrives a few characters at a time: join the pieces as typed.
    burst.insText = change.ins && burst.insText.length < 400 ? burst.insText + change.insText : burst.insText;
    burst.delText = change.del && burst.delText.length < 400 ? join(burst.delText, change.delText) : burst.delText;
    for (const f of change.fmt) burst.fmt.add(f);
    if (!burst.fmtText) burst.fmtText = change.fmtText;
    if (burst.timer) clearTimeout(burst.timer);
    burst.timer = setTimeout(flush, BURST_IDLE_MS);
  };

  const plugin = new Plugin({
    state: {
      init: () => null,
      apply: (tr: Transaction, value: null, _old: EditorState, next: EditorState) => {
        if (!tr.docChanged) return value;
        const sync = tr.getMeta(loroSyncPluginKey) as { type?: string } | undefined;
        if (sync?.type !== 'non-local-updates' || lastBy !== 'import') return value;
        try {
          record(tr, next);
        } catch (err) {
          console.warn('Round Mode: an edit was not recorded:', err);
        }
        return value;
      },
    },
  });

  const onHide = (): void => flush();
  window.addEventListener('pagehide', onHide);

  return {
    plugin,
    dispose() {
      flush();
      window.removeEventListener('pagehide', onHide);
      eventUnsub();
      metaUnsub();
      roundUnsub();
      logRoundEntry({ k: 'session-close', session: info.session, title: info.title() });
    },
  };
}
