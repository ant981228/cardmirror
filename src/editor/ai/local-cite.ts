/**
 * Cite formatting with the downloadable local model.
 *
 * The cloud cite prompt asks a large model to follow a page of style
 * rules. The local model is a small (2B-parameter) one that cannot do
 * that from instructions; it was fine-tuned on pairs of the same
 * article cited two ways until it writes the built-in style directly.
 * `LOCAL_CITE_PROMPT` is the instruction it was trained under — it is
 * part of the model, not a place to add rules — so a custom cite prompt
 * does not apply to this path.
 *
 * The model writes the cite; `finishLocalCite` does the parts that are
 * better done exactly than learned:
 *   - the URL is copied from the input (a model retyping a long URL
 *     changes a character often enough to break the link);
 *   - honorifics are dropped from the author lead;
 *   - a cite published within the last month gets a month/day short
 *     date, which depends on today and so cannot be learned;
 *   - the reply is REFUSED when it names an author or a year the input
 *     never contained, leaving the user's cite untouched instead of
 *     replacing it with an invention.
 *
 * Pure: no settings, no DOM, no network.
 */

export interface LocalCiteResult {
  cite: string;
  tokens: string[];
}

export const LOCAL_CITE_PROMPT =
  'Rewrite the debate citation in the standard format: Full Name YY, qualifications, "Title," publication, date, URL. Use only text that is in the citation.';

// ─── Authors ──────────────────────────────────────────────────────

const HONORIFIC = /^(?:(?:dr|prof|professor|mr|mrs|ms|sen|rep|gen|lt|col|adm|amb|hon|sir|rev)\.?\s+)+(?=\S+\s+\S)/i;
const NAME_SUFFIX = /^(jr\.?|sr\.?|ii|iii|iv|ph\.?d\.?|m\.?d\.?|j\.?d\.?|esq\.?)$/i;
const NAME_PARTICLE = /^(van|von|de|del|della|der|den|di|da|dos|du|la|le|bin|ibn|al|el|ter|ten|st\.?)$/i;
/** An "author" that is an organization keeps its whole name in the mark
 *  ("Congressional Budget Office 24"), not its last word. */
const ORG_WORD =
  /\b(office|department|dept|institute|institution|university|college|center|centre|council|committee|commission|board|agency|association|foundation|bank|news|times|post|press|group|staff|editorial|administration|bureau|ministry|service|society|network|project|initiative|corporation|company|inc|llc|house|senate|congress|government|organization|organisation|fund|union|forum|program|programme|team|journal|review|magazine|tribune|reuters|bloomberg|politico|economist|guardian|brookings|rand|csis|cbo|gao|crs|nato|oecd|imf|who|un)\b/i;

/** Index in `name` where the marked surname starts: the last word that
 *  isn't a suffix, widened back over particles (van Evera, de Mesquita).
 *  An organization, or a one-word name, is marked whole. */
function surnameStart(name: string): number {
  if (ORG_WORD.test(name)) return 0;
  const words = name.split(' ');
  let i = words.length - 1;
  while (i > 0 && NAME_SUFFIX.test(words[i]!)) i--;
  while (i > 0 && NAME_PARTICLE.test(words[i - 1]!)) i--;
  return words.slice(0, i).join(' ').length + (i > 0 ? 1 : 0);
}

// ─── Dates ────────────────────────────────────────────────────────

interface ParsedDate {
  y: number;
  m: number | null;
  d: number | null;
}

function validDate(y: number, m: number | null, d: number | null): ParsedDate | null {
  if (!(y >= 1000 && y <= 2999)) return null;
  if (m !== null && !(m >= 1 && m <= 12)) return null;
  if (d !== null && (m === null || !(d >= 1 && d <= 31))) return null;
  return { y, m, d };
}

/** The short date after the author block: month/day for something
 *  published within the last month, otherwise the year as
 *  the model wrote it (two digits, four before 1950). */
export function shortCiteDate(date: ParsedDate, now: Date, year: string): string {
  if (date.m !== null && date.d !== null) {
    const published = new Date(date.y, date.m - 1, date.d);
    const monthAgo = new Date(now.getFullYear(), now.getMonth() - 1, now.getDate());
    if (published >= monthAgo && published <= now) return `${date.m}/${date.d}`;
  }
  return year;
}

// ─── Checks against the input ─────────────────────────────────────

function fold(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** The year must be visible in the input, as four digits or as a
 *  two-digit year the way debate cites write it ('26, 26, 3/26/26). */
function yearInInput(y: number, raw: string): boolean {
  if (raw.includes(String(y))) return true;
  const yy = String(y % 100).padStart(2, '0');
  return new RegExp(`(^|[^0-9])${yy}([^0-9]|$)`).test(raw);
}

const URL_IN_TEXT = /\bhttps?:\/\/[^\s<>"'”’\])}]+|\bdoi:\s*10\.\d{4,9}\/[^\s<>"'”’\])}]+|\b10\.\d{4,9}\/[^\s<>"'”’\])}]+/gi;

/** URLs and DOIs copied straight from the input. A model retyping a
 *  URL changes a character often enough to break the link, and never
 *  needs to: the text is right there. Exported for testing. */
export function urlsInInput(raw: string): string[] {
  const found: string[] = [];
  for (const m of raw.matchAll(URL_IN_TEXT)) {
    const u = m[0].replace(/[.,;:!?]+$/, '');
    if (!found.some((f) => f.includes(u) || u.includes(f))) found.push(u);
  }
  return found;
}


// ─── Assembly ─────────────────────────────────────────────────────

const ET_AL = /\s+et\.? ?al\.?$/i;
const REFUSED = 'The local cite model could not format this cite';

/** The last full date written in the cite body (the publication date
 *  sits just before the URL), when it agrees with the lead's year. */
function bodyDate(body: string, y: number): ParsedDate | null {
  let found: ParsedDate | null = null;
  for (const m of body.matchAll(/(?<![\d/])(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?![\d/])/g)) {
    const yr = m[3]!.length === 4 ? +m[3]! : Math.floor(y / 100) * 100 + +m[3]!;
    const d = validDate(yr, +m[1]!, +m[2]!);
    if (d && d.y === y) found = d;
  }
  return found;
}

/** Put the input's own URL in the cite. With exactly one URL in the
 *  input, whatever the model typed is replaced by it (or it is appended
 *  when the model dropped it). With none, a URL in the reply is an
 *  invention and is removed. With several, the reply is left alone. */
function restoreUrl(body: string, raw: string): string {
  const source = urlsInInput(raw);
  const typed = [...body.matchAll(URL_IN_TEXT)];
  if (source.length === 0) {
    let out = body;
    for (const m of typed) out = out.split(m[0]).join('');
    return out.replace(/[\s,;]+$/, '').replace(/,\s*,/g, ',');
  }
  if (source.length !== 1) return body;
  const url = source[0]!;
  if (typed.length === 0) return `${body.replace(/[\s,;.]+$/, '')}, ${url}`;
  const last = typed[typed.length - 1]!;
  return body.slice(0, last.index) + url + body.slice(last.index! + last[0].length);
}

/**
 * Check and finish the model's cite, and derive its cite-mark tokens.
 * Throws (leaving the caller's cite untouched) when the reply isn't a
 * cite in the expected form or names an author or year that is not in
 * the input.
 */
export function finishLocalCite(raw: string, reply: string, now: Date = new Date()): LocalCiteResult {
  const line = reply
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  const m = line ? /^(.+?) (\d{4}|\d{1,2}), (.+)$/.exec(line.replace(/\s+/g, ' ')) : null;
  if (!m) throw new Error(`${REFUSED}.`);
  const year = m[2]!;
  let body = m[3]!;

  let lead = m[1]!;
  const etAl = ET_AL.test(lead);
  lead = lead.replace(ET_AL, '');
  const authors = lead
    .split(/\s+&\s+/)
    // Honorifics aren't part of the name in a cite ("Dr. Gilbert
    // Metcalf 20" is written "Gilbert Metcalf 20").
    .map((a) => a.trim().replace(HONORIFIC, ''))
    .filter(Boolean);
  if (authors.length === 0) throw new Error(`${REFUSED}.`);
  const rawFolded = ` ${fold(raw)} `;
  for (const a of authors) {
    const surname = fold(a.slice(surnameStart(a)));
    if (surname && !rawFolded.includes(` ${surname} `)) {
      throw new Error(`${REFUSED}: it named an author ("${a}") that is not in the selected text.`);
    }
  }

  // Two digits are this century unless that would be the future.
  const nowY = now.getFullYear();
  let y = +year;
  if (year.length < 4) {
    y += Math.floor(nowY / 100) * 100;
    if (y > nowY + 1) y -= 100;
  }
  if (!yearInInput(y, raw)) {
    throw new Error(`${REFUSED}: it gave a year (${y}) that is not in the selected text.`);
  }

  body = restoreUrl(body, raw);
  const published = bodyDate(body, y);
  const short = published ? shortCiteDate(published, now, year) : year;

  const first = authors[0]!;
  const names = authors.join(' & ') + (etAl ? ' et al.' : '');
  let tokens: string[];
  if (authors.length === 2 && !etAl) {
    const second = authors[1]!;
    tokens = [`${first.slice(surnameStart(first))} & `, `${second.slice(surnameStart(second))} ${short}`];
  } else {
    tokens = [`${names} ${short}`.slice(surnameStart(first))];
  }
  return { cite: `${names} ${short}, ${body}`, tokens };
}
