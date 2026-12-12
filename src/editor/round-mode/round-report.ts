/**
 * The Round Mode report: one readable text file built from the ledger
 * (round-store.ts). People first, then the files they touched, then the
 * full timeline; the raw chained records and the result of checking
 * them go in a verification block, and the record of past rounds comes
 * last because it only grows.
 */

import {
  formatElapsed,
  genesisSeed,
  type RoundActive,
  type RoundAppInfo,
  type RoundPast,
  type RoundVerdict,
} from './round-store.js';

/** Someone who edited, as the log recorded them. */
export interface RoundAuthor {
  /** Their id within the session (new on each join). */
  peer: string;
  /** The display name they typed. */
  name: string;
  /** The machine id they declared ('' when they declared none). */
  rid: string;
}

export interface RoundContact {
  name: string;
  code: string;
}

export interface RoundReportInput {
  active: RoundActive;
  lines: readonly string[];
  verdict: RoundVerdict;
  past: readonly RoundPast[];
  now: number;
  app: RoundAppInfo;
  /** A contact on this device whose personal code hashes to `rid`. */
  contactForRid: (rid: string) => RoundContact | null;
  /** A contact on this device with this personal code. */
  contactForCode: (code: string) => RoundContact | null;
}

type Rec = Record<string, unknown> & { n: number; t: number; k: string };

const two = (n: number): string => String(n).padStart(2, '0');

/** Local time with its UTC offset, so the file reads the same anywhere. */
export function formatRoundTime(ms: number): string {
  const d = new Date(ms);
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return (
    `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ` +
    `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())} ` +
    `UTC${sign}${two(Math.floor(abs / 60))}:${two(abs % 60)}`
  );
}
const clock = (ms: number): string => {
  const d = new Date(ms);
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function authors(v: unknown): RoundAuthor[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((a): a is Record<string, unknown> => !!a && typeof a === 'object')
    .map((a) => ({ peer: str(a['peer']), name: str(a['name']), rid: str(a['rid']) }));
}

export function renderRoundReport(input: RoundReportInput): string {
  const { active, lines, verdict, past, now, app } = input;
  const recs: Rec[] = [];
  for (const line of lines) {
    try {
      const r = JSON.parse(line) as Rec;
      if (r && typeof r === 'object' && typeof r.k === 'string') recs.push(r);
    } catch {
      /* counted by the verdict */
    }
  }

  const who = (a: RoundAuthor): string => {
    const name = a.name || 'No name given';
    if (!a.rid) return `"${name}" — declared no machine id (session id ${a.peer})`;
    const c = input.contactForRid(a.rid);
    return c
      ? `"${name}" — your contact "${c.name}", personal code ${c.code} (machine id ${a.rid})`
      : `"${name}" — machine id ${a.rid} (not in this device's contacts)`;
  };
  const short = (a: RoundAuthor): string => {
    const c = a.rid ? input.contactForRid(a.rid) : null;
    return c ? `${a.name || c.name} (${c.name})` : a.name || `session id ${a.peer}`;
  };
  const sender = (name: string, code: string): string => {
    const c = code ? input.contactForCode(code) : null;
    if (c) return `"${name || c.name}" — your contact "${c.name}", personal code ${code}`;
    return code ? `"${name || 'No name given'}" — personal code ${code} (not in this device's contacts)` : `"${name || 'No name given'}" — gave no personal code`;
  };

  // People and files, from the edit records.
  const people = new Map<string, { author: RoundAuthor; edits: number; files: Set<string> }>();
  const files = new Map<string, { edits: number; people: Set<string> }>();
  for (const r of recs) {
    if (r.k !== 'edit') continue;
    const file = str(r['file']) || str(r['title']) || 'Untitled session';
    const f = files.get(file) ?? { edits: 0, people: new Set<string>() };
    f.edits++;
    for (const a of authors(r['by'])) {
      const key = a.rid || `peer:${a.peer}`;
      const p = people.get(key) ?? { author: a, edits: 0, files: new Set<string>() };
      p.edits++;
      p.files.add(file);
      people.set(key, p);
      f.people.add(short(a));
    }
    files.set(file, f);
  }
  const received = recs.filter((r) => r.k === 'card-in');
  const sent = recs.filter((r) => r.k === 'card-out');
  const launches = recs.filter((r) => r.k === 'launch');

  const out: string[] = [];
  const rule = (title: string): void => {
    out.push('', title, '-'.repeat(title.length));
  };
  out.push('CardMirror Round Mode report');
  out.push('============================');
  out.push(`Exported:       ${formatRoundTime(now)}`);
  out.push(`Round Mode on:  ${formatRoundTime(active.startedAt)}  (${formatElapsed(now - active.startedAt)} before this export)`);
  out.push(`This device:    CardMirror ${app.version}, ${app.edition}, ${app.platform}`);
  out.push('');
  out.push('While Round Mode is on, this copy of CardMirror blocks these AI features:');
  out.push('Ask AI, Repair Text, AI translation, generating alt text or a table from an');
  out.push('image, and drafting flashcards. It also records the outside contributions');
  out.push('listed below. The log stays on this');
  out.push('device; this file exists because its owner chose to export it.');
  out.push('');
  out.push('What this report cannot show: anything done outside this copy of CardMirror,');
  out.push('and whether names and machine ids are truthful. Each person supplies their');
  out.push('own. A machine id is matched to a personal code only when that person is in');
  out.push("this device's contacts.");

  rule('People who edited sessions open on this device');
  if (people.size === 0) out.push('Nobody else edited a session open on this device.');
  for (const p of people.values()) {
    out.push(`- ${who(p.author)}`);
    out.push(`    ${p.edits} ${p.edits === 1 ? 'entry' : 'entries'} in: ${[...p.files].join('; ')}`);
  }

  rule('Files that received those edits');
  if (files.size === 0) out.push('None.');
  for (const [file, f] of files) {
    out.push(`- ${file}`);
    out.push(`    ${f.edits} ${f.edits === 1 ? 'entry' : 'entries'} by: ${[...f.people].join(', ') || 'unknown'}`);
  }

  rule('Cards sent and received');
  out.push(`Received: ${received.length}. Sent: ${sent.length}.`);
  out.push('Names and personal codes on cards are supplied by the sender.');

  rule('Launches');
  out.push(
    launches.length === 0
      ? 'CardMirror was not restarted during the round.'
      : `CardMirror was started ${launches.length} more ${launches.length === 1 ? 'time' : 'times'} during the round: ${launches.map((r) => clock(r.t)).join(', ')}.`,
  );
  out.push('Time between launches when the app was closed is not recorded.');

  rule('Timeline');
  let day = '';
  for (const r of recs) {
    const d = new Date(r.t);
    const thisDay = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
    if (thisDay !== day) {
      day = thisDay;
      out.push(`[${day}]`);
    }
    const at = `  ${clock(r.t)}  #${r.n}  `;
    const title = str(r['title']) || 'Untitled session';
    switch (r.k) {
      case 'start':
        out.push(`${at}Round Mode turned on. CardMirror ${str(r['version'])}, ${str(r['edition'])}, ${str(r['platform'])}.`);
        break;
      case 'launch':
        out.push(`${at}CardMirror started (${str(r['version'])}, ${str(r['edition'])}).`);
        break;
      case 'session-open':
        out.push(`${at}Session open: "${title}"${str(r['file']) ? `, saved as ${str(r['file'])}` : ', not saved to a file'} (${str(r['role']) || 'participant'}).`);
        break;
      case 'session-close':
        out.push(`${at}Session closed on this device: "${title}".`);
        break;
      case 'declare': {
        const a: RoundAuthor = { peer: str(r['peer']), name: str(r['name']), rid: str(r['rid']) };
        const was = r['was'] as { name?: unknown; rid?: unknown } | undefined;
        out.push(`${at}In "${title}", session id ${a.peer} is ${who(a)}.`);
        if (was) {
          out.push(`${' '.repeat(at.length)}CHANGED: it was previously declared as "${str(was.name)}", machine id ${str(was.rid) || 'none'}.`);
        }
        break;
      }
      case 'edit': {
        const by = authors(r['by']).map(short).join(' and ') || 'someone not identified';
        const ins = num(r['ins']);
        const del = num(r['del']);
        const parts: string[] = [];
        if (ins) parts.push(`added ${ins} ${ins === 1 ? 'character' : 'characters'}`);
        if (del) parts.push(`removed ${del} ${del === 1 ? 'character' : 'characters'}`);
        const fmt = Array.isArray(r['fmt']) ? (r['fmt'] as unknown[]).filter((x): x is string => typeof x === 'string') : [];
        if (fmt.length) parts.push(`changed formatting (${fmt.join(', ')})`);
        const where = str(r['where']);
        out.push(`${at}${by} ${parts.join(', ') || 'changed the document'} in "${title}"${where ? `, under “${where}”` : ''}.`);
        const pad = ' '.repeat(at.length);
        if (str(r['insText'])) out.push(`${pad}Added:   ${str(r['insText'])}`);
        if (str(r['delText'])) out.push(`${pad}Removed: ${str(r['delText'])}`);
        if (str(r['fmtText'])) out.push(`${pad}On:      ${str(r['fmtText'])}`);
        break;
      }
      case 'card-in':
        out.push(`${at}Received ${str(r['type']) || 'an item'} "${str(r['label'])}" from ${sender(str(r['name']), str(r['code']))}.`);
        break;
      case 'card-out': {
        const to = Array.isArray(r['to']) ? (r['to'] as Record<string, unknown>[]) : [];
        out.push(`${at}Sent ${str(r['type']) || 'an item'} "${str(r['label'])}" to ${to.map((x) => sender(str(x['name']), str(x['code']))).join('; ') || 'nobody'}.`);
        break;
      }
      default:
        out.push(`${at}${r.k}`);
    }
  }

  rule('Verification');
  out.push(verdict.ok ? 'Log check: PASSED. Every record is present and in sequence.' : `Log check: FAILED. ${verdict.problem ?? ''}`);
  out.push(`Records: ${lines.length} present, ${active.count} written. Latest chain value: ${active.head}`);
  out.push('');
  out.push('To check by hand: start from the SHA-256 (hex) of the seed line below. For');
  out.push('each record in order, take the SHA-256 of the previous value, a newline, and');
  out.push('the record exactly as printed. The last value must equal the latest chain');
  out.push('value above. A passing check shows the records were not cut or edited after');
  out.push('they were written; it cannot rule out a modified copy of the app.');
  out.push(`Seed: ${genesisSeed(active.id, active.startedAt)}`);
  out.push('Records:');
  for (const line of lines) out.push(line);

  rule('Past rounds on this device');
  if (past.length === 0) out.push('None recorded.');
  for (const p of [...past].reverse()) {
    out.push(`- ${formatRoundTime(p.startedAt)}  to  ${formatRoundTime(p.endedAt)}  (${formatElapsed(p.endedAt - p.startedAt)})`);
  }
  out.push('');
  return out.join('\n');
}
