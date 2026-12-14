/**
 * Deterministic pre- and post-processor for the downloadable local cite
 * adapter (`adapter-3.lora.gguf`).
 *
 * `adapter-3.lora.gguf` was trained with SFT + hardened-verifier GRPO
 * directly under `LOCAL_CITE_PROMPT` (~190 tokens) so it keeps local
 * latency low while emitting the exact `[[CITE]]` / `[[TOKENS]]` /
 * `[[END]]` block parsed by `parseCiteResponse` in `cite-creator.ts`.
 *
 * This module handles the parts better done deterministically than
 * learned by a 2B model:
 *   - `cleanLocalCiteInput` decodes HTML entities, strips PDF soft
 *     hyphens (rejoining split words), zero-width/control chars, and
 *     NBSP variants before sending raw text to the model;
 *   - `finishLocalCiteBlock` strips honorifics from the author lead,
 *     normalizes unambiguous full dates in the body to `MM/DD/YYYY`
 *     (never touching quoted titles or URLs and never inventing days),
 *     fixes ALL-CAPS quoted titles while preserving acronyms, restores
 *     the input's verbatim URL/DOI and trims bare trailing cutter
 *     initials, repairs 1-edit copy typos / dropped double initials
 *     directly from the input, enforces the `<1 month` / `y` / `yy` /
 *     `yyyy` short-date cutoff in lead + tokens, verifies every token
 *     is a verbatim substring, and refuses replies that invent an
 *     author name or 4-digit year absent from the input.
 *
 * Pure: no settings, no DOM, no network.
 */

export interface LocalCiteResult {
  cite: string;
  tokens: string[];
}

export const LOCAL_CITE_PROMPT = `Today's date is {DATE}.
Reformat the citation into standard debate house style and list F8 mark tokens:

[[CITE]]
FirstName LastName ShortDate, qualifications, "Title," Publication, vol./no./pp., MM/DD/YYYY, URL
[[TOKENS]]
Lastname ShortDate
[[END]]

Rules:
- ShortDate: m/d if published within 30 days of today (same year); yyyy if before 1950; y for 2001-2009; yy otherwise; No Date if undated.
- Authors: drop honorifics (Dr./Prof.); use "&" for 2 authors ("Last1 & " and "Last2 Date" tokens) and "et al." for 3+ ("Last1 et al. Date"); mark organization names whole. Copy every name and initial verbatim from input. Do not repeat the lead author's name in qualifications.
- Normalize full dates to MM/DD/YYYY (keep month-only/season/year as given; never invent days). Place date after publication, keep access dates before URL, keep editorial notes, and strip debate bracket shells and trailing cutter initials.
- Quote the full title verbatim (fix ALL-CAPS; preserve acronyms). Translate non-English titles/venues/quals to English. Keep URL/DOI verbatim at the end. Never drop or invent facts.`;

export function resolveLocalCitePrompt(now: Date = new Date()): string {
  const today = `${now.getMonth() + 1}-${now.getDate()}-${now.getFullYear()}`;
  return LOCAL_CITE_PROMPT.replace('{DATE}', today);
}

// ─── Input cleaning ───────────────────────────────────────────────

const SOFT_HYPHEN = /\u00AD\s*/g;
// eslint-disable-next-line no-control-regex
const INVISIBLE_KEEP_NEWLINE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF\uFFFC]/g;
const NBSP_VARIANTS = /[\u00A0\u2009\u202F]/g;

const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
  '&nbsp;': ' ',
  '&ndash;': '–',
  '&mdash;': '—',
  '&lsquo;': "'",
  '&rsquo;': "'",
  '&ldquo;': '"',
  '&rdquo;': '"',
  '&hellip;': '...',
};

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp|ndash|mdash|lsquo|rsquo|ldquo|rdquo|hellip);/gi, (m) => HTML_ENTITIES[m.toLowerCase()] ?? m)
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _m;
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => {
      const code = parseInt(h, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _m;
    });
}

/** Clean HTML entities, smart quotes, and invisible PDF/clipboard junk
 *  from raw selection text before sending it to the local model, while
 *  preserving line structure. */
export function cleanLocalCiteInput(raw: string): string {
  if (!raw) return '';
  const cleaned = decodeHtmlEntities(raw)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(SOFT_HYPHEN, '')
    .replace(INVISIBLE_KEEP_NEWLINE, '')
    .replace(NBSP_VARIANTS, ' ');
  return cleaned
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

// ─── Honorific stripping ──────────────────────────────────────────

const HONORIFIC = /^(?:(?:dr|prof|professor|mr|mrs|ms|sen|rep|gen|lt|col|adm|amb|hon|sir|rev)\.?\s+)+(?=\S+\s+\S)/i;

function stripLeadHonorifics(cite: string): string {
  const m = /^([^,"“]+?)\s+(\d{1,2}\/\d{1,2}|\d{1,2}|19[0-4]\d|No Date)(,\s*.*)$/.exec(cite);
  if (!m) return cite;
  const names = m[1]!;
  const sdate = m[2]!;
  const rest = m[3]!;
  const hasEtAl = /\s+et\.?\s*al\.?$/i.test(names);
  const core = names.replace(/\s+et\.?\s*al\.?$/i, '');
  const parts = core
    .split(/\s*&\s*/)
    .map((p) => p.trim().replace(HONORIFIC, '').trim())
    .filter(Boolean);
  if (parts.length === 0) return cite;
  const rebuilt = parts.join(' & ') + (hasEtAl ? ' et al.' : '');
  return `${rebuilt} ${sdate}${rest}`;
}

// ─── Body date normalization ──────────────────────────────────────

const MONTH_MAP: Record<string, number> = {
  january: 1, jan: 1,
  february: 2, feb: 2,
  march: 3, mar: 3,
  april: 4, apr: 4,
  may: 5,
  june: 6, jun: 6,
  july: 7, jul: 7,
  august: 8, aug: 8,
  september: 9, sept: 9, sep: 9,
  october: 10, oct: 10,
  november: 11, nov: 11,
  december: 12, dec: 12,
};
const MONTH_PAT = Object.keys(MONTH_MAP)
  .sort((a, b) => b.length - a.length)
  .join('|');
const PROSE_MDY_RE = new RegExp(
  `\\b(?:published:?\\s+)?(${MONTH_PAT})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(1[5-9]\\d{2}|20\\d{2})\\b`,
  'gi',
);
// "No. 3 March 2019" is an issue number and a month, not March 3rd.
const NOT_A_DAY = '(?<!\\b(?:nos?|vol|volume|iss|issue|number|num|pp?|pages?|ch|chapter|part|§)\\.?\\s*)';
const PROSE_DMY_RE = new RegExp(
  `${NOT_A_DAY}\\b(?:published:?\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\.?\\s+(${MONTH_PAT})\\.?,?\\s+(1[5-9]\\d{2}|20\\d{2})\\b`,
  'gi',
);
const ISO_YMD_RE = /\b(?:published:?\s+)?(1[5-9]\d{2}|20\d{2})-(\d{1,2})-(\d{1,2})\b/gi;
const HYPHEN_MDY_RE = /(?<![\d/-])(\d{1,2})-(\d{1,2})-(1[5-9]\d{2}|20\d{2})(?![\d/-])/g;
const SLASH_MDY_RE = /(?<![\d/])(\d{1,2})\/(\d{1,2})\/(1[5-9]\d{2}|20\d{2})(?![\d/])/g;

function fmtMdy(mo: number, dy: number, yr: number, orig: string): string {
  if (mo >= 1 && mo <= 12 && dy >= 1 && dy <= 31 && yr >= 1500 && yr <= 2099) {
    return `${String(mo).padStart(2, '0')}/${String(dy).padStart(2, '0')}/${yr}`;
  }
  return orig;
}

function normalizeDatesInSegment(seg: string): string {
  return seg
    .replace(PROSE_MDY_RE, (m, mo: string, dy: string, yr: string) => fmtMdy(MONTH_MAP[mo.toLowerCase()] ?? 0, Number(dy), Number(yr), m))
    .replace(PROSE_DMY_RE, (m, dy: string, mo: string, yr: string) => fmtMdy(MONTH_MAP[mo.toLowerCase()] ?? 0, Number(dy), Number(yr), m))
    .replace(ISO_YMD_RE, (m, yr: string, mo: string, dy: string) => fmtMdy(Number(mo), Number(dy), Number(yr), m))
    .replace(HYPHEN_MDY_RE, (m, mo: string, dy: string, yr: string) => fmtMdy(Number(mo), Number(dy), Number(yr), m))
    .replace(SLASH_MDY_RE, (m, mo: string, dy: string, yr: string) => fmtMdy(Number(mo), Number(dy), Number(yr), m))
    .replace(/\bpublished:?\s+(?=\d{2}\/\d{2}\/\d{4}\b)/gi, '');
}

/** Normalize full dates to MM/DD/YYYY outside quoted titles and URLs. */
function normalizeBodyDates(cite: string): string {
  const parts = cite.split(/("[^"]*"|“[^”]*”|https?:\/\/[^\s<>"')\]}]+)/gi);
  return parts.map((p, i) => (i % 2 === 1 ? p : normalizeDatesInSegment(p))).join('');
}

// ─── ALL-CAPS quoted title normalization ──────────────────────────

const KNOWN_ACRONYMS = new Set([
  'NATO', 'SSEE', 'POLITICO', 'UN', 'EU', 'UK', 'US', 'USA', 'MIT', 'IMF', 'WTO', 'WHO',
  'OECD', 'GDP', 'AI', 'AGI', 'LLM', 'NSF', 'NIH', 'DARPA', 'NASA', 'DOD', 'DOJ', 'EPA',
  'FDA', 'FTC', 'SEC', 'FED', 'FBI', 'CIA', 'NSA', 'CSIS', 'RAND', 'CNAS', 'AEI', 'CATO',
  'NBER', 'MDPI', 'IEEE', 'ACM', 'SSRN', 'IPCC', 'UNFCCC', 'ASEAN', 'BRICS', 'CISA', 'DHS',
  'GOP', 'DNC', 'RNC', 'PAC', 'LLC', 'INC', 'NGO', 'CEO', 'CFO', 'CTO', 'COO', 'VP',
  'IDC', 'UCLA', 'NYU', 'USC', 'UNC', 'UCSD', 'UCSF', 'LSE', 'ETH', 'CERN', 'NDAA', 'FISA',
  'CHIPS', 'IRA', 'NLRB', 'OSHA', 'FERC', 'FCC', 'FAA', 'CDC', 'CBO', 'GAO', 'CRS', 'FDD',
  'ICJ', 'ICC', 'ECHR', 'OSCE', 'OPCW', 'IAEA', 'COVID', 'HIV', 'DNA', 'RNA', 'CRISPR',
  'STEM', 'HVAC', 'EV', 'EVS', 'LNG', 'ESG', 'DEI', 'BBC', 'CNN', 'NPR', 'PBS', 'SBS', 'FCW',
  'WSJ', 'NYT', 'FT', 'AP', 'AFP', 'UPI', 'ABC', 'CBS', 'NBC', 'FOX', 'MSNBC', 'CNBC',
  'II', 'III', 'IV', 'VI', 'VII', 'VIII', 'IX', 'XI', 'XII', 'USAID', 'UNESCO', 'UNICEF',
  'UNHCR', 'FEMA', 'NOAA', 'NIST', 'OMB', 'OPM', 'USTR', 'CFPB', 'FDIC', 'FINRA', 'NHTSA',
  'TSMC', 'ASML', 'NVIDIA', 'AMD', 'IBM', 'HP', 'GE', 'GM', 'OPEC', 'PLA', 'CCP', 'PRC',
  'ROC', 'DPRK', 'ROK', 'IDF', 'UAE', 'KSA', 'ECB', 'BOE', 'OTCC', 'PHD', 'MD', 'JD', 'MBA',
]);
const MINOR_TITLE_WORDS = new Set([
  'a', 'an', 'the', 'and', 'but', 'or', 'for', 'nor', 'on', 'at', 'to', 'from',
  'by', 'in', 'of', 'with', 'as', 'into', 'over', 'per', 'vs', 'via',
]);

function hasAllCapsRun(s: string): boolean {
  const words = s.match(/[A-Za-z][A-Za-z'.-]*/g) ?? [];
  let run = 0;
  for (const w of words) {
    const bare = w.replace(/[^A-Za-z]/g, '');
    if (bare.length >= 4 && bare === bare.toUpperCase() && !KNOWN_ACRONYMS.has(bare)) {
      run++;
      if (run >= 3) return true;
    } else {
      run = 0;
    }
  }
  return false;
}

function smartTitleCase(title: string): string {
  const words = title.split(' ');
  return words
    .map((w, i) => {
      const bare = w.replace(/[^A-Za-z]/g, '');
      if (bare.length >= 2 && KNOWN_ACRONYMS.has(bare.toUpperCase())) return w.toUpperCase();
      if (w.includes('-')) {
        return w
          .split('-')
          .map((sw) => {
            const sb = sw.replace(/[^A-Za-z]/g, '');
            if (sb.length >= 2 && KNOWN_ACRONYMS.has(sb.toUpperCase())) return sw.toUpperCase();
            return sw ? sw[0]!.toUpperCase() + sw.slice(1).toLowerCase() : sw;
          })
          .join('-');
      }
      const low = w.toLowerCase();
      const prev = i > 0 ? words[i - 1]! : '';
      if (
        i > 0 &&
        i < words.length - 1 &&
        MINOR_TITLE_WORDS.has(low.replace(/[^a-z]/g, '')) &&
        !/[:?!—–]$/.test(prev)
      ) {
        return low;
      }
      const m = /^([^A-Za-z]*)([A-Za-z])(.*)$/.exec(w);
      return m ? `${m[1]}${m[2]!.toUpperCase()}${m[3]!.toLowerCase()}` : w;
    })
    .join(' ');
}

function fixAllCapsQuotedTitles(cite: string): string {
  return cite.replace(/"([^"]{8,})"/g, (m, inner: string) =>
    hasAllCapsRun(inner) ? `"${smartTitleCase(inner)}"` : m,
  );
}

// ─── Dates ────────────────────────────────────────────────────────

export interface ParsedDate {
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

/** The short date after the author block:
 *  - `m/d` for publications within the last month of the current year;
 *  - `yyyy` before 1950;
 *  - `y` (single digit) for 2001–2009;
 *  - `yy` (two digits) otherwise (e.g. `00`, `10`–`99`). */
export function shortCiteDate(date: ParsedDate, now: Date, fallback?: string): string {
  if (date.m !== null && date.d !== null && date.y === now.getFullYear()) {
    const published = new Date(date.y, date.m - 1, date.d);
    const monthAgo = new Date(now.getFullYear(), now.getMonth() - 1, now.getDate());
    if (published >= monthAgo && published <= now) return `${date.m}/${date.d}`;
  }
  if (fallback !== undefined && date.m === null) return fallback;
  if (date.y < 1950) return String(date.y);
  if (date.y >= 2001 && date.y <= 2009) return String(date.y % 100);
  return String(date.y % 100).padStart(2, '0');
}

const LEAD_RE = /^([^,"“]+?)\s+(\d{1,2}\/\d{1,2}|\d{1,2}|19[0-4]\d)(,\s*.*)$/;
const BODY_MDY_RE = /(?<![\d/])(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?![\d/])/g;

function yearFromShortDate(short: string, nowYear: number): number | null {
  if (short.includes('/')) return nowYear;
  if (!/^\d+$/.test(short)) return null;
  if (short.length === 4) return Number(short);
  if (short.length === 1) return 2000 + Number(short);
  const v = Number(short);
  return v >= 50 ? 1900 + v : 2000 + v;
}

function enforceDateCutoff(cite: string, tokens: string[], now: Date): LocalCiteResult {
  const lead = LEAD_RE.exec(cite);
  if (!lead) return { cite, tokens };
  const leadNames = lead[1]!;
  const curShort = lead[2]!;
  const rest = lead[3]!;

  // Ignore URLs and access dates when locating the publication date
  const restPub = rest
    .replace(URL_IN_TEXT, ' ')
    .replace(/\baccessed:?\s*\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/gi, ' ');

  let lastDate: ParsedDate | null = null;
  for (const m of restPub.matchAll(BODY_MDY_RE)) {
    const yrStr = m[3]!;
    const yr =
      yrStr.length === 4
        ? Number(yrStr)
        : Number(yrStr) >= 50
          ? 1900 + Number(yrStr)
          : 2000 + Number(yrStr);
    const parsed = validDate(yr, Number(m[1]!), Number(m[2]!));
    if (parsed) lastDate = parsed;
  }
  if (!lastDate) return { cite, tokens };

  const expected = shortCiteDate(lastDate, now);
  if (expected === curShort) return { cite, tokens };

  const curYear = yearFromShortDate(curShort, now.getFullYear());
  if (curYear !== null && curYear !== lastDate.y) return { cite, tokens };

  const newCite = `${leadNames} ${expected}${rest}`;
  const newTokens = tokens.map((t) =>
    t.endsWith(` ${curShort}`) ? `${t.slice(0, -curShort.length)}${expected}` : t,
  );
  if (newTokens.every((t) => newCite.includes(t))) {
    return { cite: newCite, tokens: newTokens };
  }
  return { cite, tokens };
}

// ─── URLs, DOIs, and trailing cutter initials ─────────────────────

const URL_IN_TEXT =
  /\bhttps?:\/\/[^\s<>"'”’\]}]+|\bdoi:\s*10\.\d{4,9}\/[^\s<>"'”’\]\},;]+|\b10\.\d{4,9}\/[^\s<>"'”’\]\},;]+/gi;

function trimLinkPunct(u: string): string {
  let out = u.replace(/[.,;:!?>\]]+$/, '');
  while (out.endsWith(')') && (out.match(/\)/g)?.length ?? 0) > (out.match(/\(/g)?.length ?? 0)) {
    out = out.slice(0, -1);
  }
  return out;
}

/** URLs and DOIs copied straight from the input. Exported for testing. */
export function urlsInInput(raw: string): string[] {
  const found: string[] = [];
  for (const m of raw.matchAll(URL_IN_TEXT)) {
    const u = trimLinkPunct(m[0]);
    const low = u.toLowerCase();
    if (!found.some((f) => f.toLowerCase().includes(low) || low.includes(f.toLowerCase()))) {
      found.push(u);
    }
  }
  return found;
}

function restoreUrlAndTrimInitials(cite: string, raw: string): string {
  const source = urlsInInput(raw);
  const typed = [...cite.matchAll(URL_IN_TEXT)];
  if (source.length === 0) {
    if (typed.length === 0) return cite;
    let out = cite;
    for (let i = typed.length - 1; i >= 0; i--) {
      const m = typed[i]!;
      out = out.slice(0, m.index!) + out.slice(m.index! + m[0].length);
    }
    return out.replace(/,\s*,/g, ',').replace(/[\s,;]+$/, '').trim();
  }
  if (source.length !== 1) return cite;
  const srcLink = source[0]!;
  if (typed.length === 0) {
    return `${cite.replace(/[\s,;.]+$/, '')}, ${srcLink}`;
  }
  const last = typed[typed.length - 1]!;
  const gotStr = trimLinkPunct(last[0]);
  let endIdx = last.index! + gotStr.length;
  if (!gotStr.toLowerCase().includes(srcLink.toLowerCase())) {
    cite = cite.slice(0, last.index!) + srcLink + cite.slice(endIdx);
    endIdx = last.index! + srcLink.length;
  }
  // Strip bare trailing cutter initials after URL (preserve accessed/editorial notes)
  const tail = cite.slice(endIdx);
  if (
    tail &&
    !/\b(?:accessed|edited|sic|emphasis)\b/i.test(tail) &&
    /^[\s,;.]*(?:\[[A-Za-z0-9_-]{1,16}\]|(?:\/\/)?[A-Za-z0-9_-]{1,14}(?:\s+[A-Za-z]{1,10})?)\s*\.?$/.test(tail)
  ) {
    cite = cite.slice(0, endIdx);
  }
  return cite;
}

// ─── Conservative 1-edit typo repair & faithfulness guard ─────────

function fold(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function isEditDistance1(a: string, b: string): boolean {
  if (a === b) return false;
  let s1 = a;
  let s2 = b;
  if (Math.abs(s1.length - s2.length) > 1) return false;
  if (s1.length === s2.length) {
    let diff = 0;
    for (let i = 0; i < s1.length; i++) {
      if (s1[i] !== s2[i] && ++diff > 1) return false;
    }
    return diff === 1;
  }
  if (s1.length > s2.length) [s1, s2] = [s2, s1];
  let i = 0;
  let j = 0;
  let diff = 0;
  while (i < s1.length && j < s2.length) {
    if (s1[i] === s2[j]) {
      i++;
      j++;
    } else {
      if (++diff > 1) return false;
      j++;
    }
  }
  return true;
}

function repairCopyTypos(cite: string, tokens: string[], rawClean: string): LocalCiteResult {
  const rawWords = rawClean.match(/[A-Za-zÀ-ÖØ-öø-ÿ]{5,}/g) ?? [];
  const rawByLow = new Map<string, string>();
  for (const w of rawWords) {
    const low = w.toLowerCase();
    if (!rawByLow.has(low)) rawByLow.set(low, w);
  }

  // Restore dropped double initial at start of lead ("S. Hans" -> "G.S. Hans")
  const initM = /^([A-Z]\.)\s+([A-Z][A-Za-zÀ-ÖØ-öø-ÿ'-]+)/.exec(cite);
  if (initM) {
    const init1 = initM[1]!;
    const ln = initM[2]!;
    const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rawInit = new RegExp(`\\b([A-Z]\\.\\s*${esc(init1)})\\s+${esc(ln)}\\b`).exec(rawClean);
    if (rawInit && !cite.startsWith(rawInit[1]!)) {
      cite = rawInit[1]! + cite.slice(init1.length);
    }
  }

  const fixSegment = (seg: string, preserveCase: boolean): string =>
    seg.replace(/[A-Za-zÀ-ÖØ-öø-ÿ]{5,}/g, (w) => {
      const wl = w.toLowerCase();
      if (rawByLow.has(wl)) return w;
      const cands: string[] = [];
      for (const [rl, rw] of rawByLow) {
        if (rl.length >= 5 && isEditDistance1(wl, rl)) cands.push(rw);
      }
      if (cands.length !== 1) return w;
      const cand = cands[0]!;
      if (preserveCase) {
        if (w === w.toUpperCase()) return cand.toUpperCase();
        if (w[0] === w[0]!.toUpperCase() && w.slice(1) === w.slice(1).toLowerCase()) {
          return cand[0]!.toUpperCase() + cand.slice(1).toLowerCase();
        }
        if (w === w.toLowerCase()) return cand.toLowerCase();
      }
      return cand;
    });

  const leadM = /^([^,"“]+)(.*)$/.exec(cite);
  if (leadM) {
    const oldLead = leadM[1]!;
    const rest = leadM[2]!;
    const newLead = fixSegment(oldLead, false);
    if (newLead !== oldLead) {
      cite = newLead + rest;
      tokens = tokens.map((t) => {
        if (cite.includes(t)) return t;
        const nt = fixSegment(t, false);
        return cite.includes(nt) ? nt : t;
      });
    }
  }

  cite = cite.replace(/"([^"]{6,})"/g, (_m, inner: string) => `"${fixSegment(inner, true)}"`);
  return { cite, tokens };
}

const REFUSED = 'The local cite model could not format this cite';
const LEAD_STOP = new Set(['et', 'al', 'no', 'date', 'the', 'and', 'of', 'for']);

/** Reject replies that invent an author name token or 4-digit year completely
 *  absent from the cleaned input so hallucinations never silently overwrite
 *  the user's citation. */
function assertFaithfulToInput(cite: string, rawClean: string, now: Date): void {
  // A name has to be in the words of the input, not inside its link:
  // "forbes.com/sites/ritanumerof/" is not an author called Ritanumerof.
  const rawWords = fold(rawClean.replace(URL_IN_TEXT, ' '));
  const rawFolded = ` ${rawWords} `;
  const rawTokens = new Set(rawWords.split(' ').filter(Boolean));
  const leadM = /^([^,"“]+?)\s+(\d{1,2}\/\d{1,2}|\d{1,2}|1[5-9]\d{2}|No Date)(?:,|\s|$)/.exec(cite);
  // Not "Name Date, …" at all: prose, an apology, an empty shell.
  if (!leadM) throw new Error(`${REFUSED}.`);
  {
    const short = leadM[2]!;
    if (/^\d+$/.test(short)) {
      let y = Number(short);
      if (short.length < 4) {
        // Two digits are this century unless that would be the future.
        y += Math.floor(now.getFullYear() / 100) * 100;
        if (y > now.getFullYear() + 1) y -= 100;
      }
      if (!yearInInput(y, rawClean)) {
        throw new Error(`${REFUSED}: it gave a year (${y}) that is not in the selected text.`);
      }
    }
    const authorBlock = leadM[1]!;
    const authorWords = fold(authorBlock)
      .split(' ')
      .filter((w) => w.length >= 3 && !LEAD_STOP.has(w));
    for (const w of authorWords) {
      if (!rawFolded.includes(` ${w} `) && !Array.from(rawTokens).some((rt) => rt.length >= 3 && isEditDistance1(w, rt))) {
        throw new Error(`${REFUSED}: it named an author token ("${w}") that is not in the selected text.`);
      }
    }
  }

  // Verify every 4-digit publication year in the body (outside URLs) exists in raw input
  const bodyNoUrl = cite.replace(URL_IN_TEXT, ' ');
  for (const m of bodyNoUrl.matchAll(/\b(1[5-9]\d{2}|20\d{2})\b/g)) {
    const y = Number(m[1]!);
    if (!yearInInput(y, rawClean)) {
      throw new Error(`${REFUSED}: it gave a year (${y}) that is not in the selected text.`);
    }
  }
}

/** The year must be visible in the input, as four digits or as a
 *  two-digit year the way debate cites write it ('26, 26, 3/26/26). */
function yearInInput(y: number, raw: string): boolean {
  if (raw.includes(String(y))) return true;
  const yy = String(y % 100).padStart(2, '0');
  return new RegExp(`(^|[^0-9])${yy}([^0-9]|$)`).test(raw);
}

/** The model sometimes writes "accessed <today>" on a cite that never
 *  said when it was accessed (today's date is in its instruction).
 *  An access date is kept only when the input mentions one. */
function dropInventedAccessDate(cite: string, rawClean: string): string {
  if (/\b(?:accessed|retrieved|visited|access date|date of access)\b/i.test(rawClean)) return cite;
  return cite.replace(/,?\s*\(?\baccessed:?\s+\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\)?/gi, '');
}

/** A title with single quotes inside it can come back with one of them
 *  doubled ("'Goldilocks zone''"). The input never has that. */
function undoubleApostrophes(cite: string, rawClean: string): string {
  return rawClean.includes("''") ? cite : cite.replace(/''+/g, "'");
}

// ─── Post-processing entry point ──────────────────────────────────

/** Deterministically verify and repair a parsed `[[CITE]]` / `[[TOKENS]]`
 *  reply from the local cite model. Throws on unrepairable author/year
 *  hallucinations rather than silently overwriting the user's cite. */
export function finishLocalCiteBlock(
  raw: string,
  parsed: LocalCiteResult,
  now: Date = new Date(),
): LocalCiteResult {
  const rawClean = cleanLocalCiteInput(raw);
  let cite = stripLeadHonorifics(parsed.cite);
  cite = undoubleApostrophes(cite, rawClean || raw);
  cite = dropInventedAccessDate(cite, rawClean || raw);
  cite = normalizeBodyDates(cite);
  cite = fixAllCapsQuotedTitles(cite);
  cite = restoreUrlAndTrimInitials(cite, rawClean || raw);
  let tokens = [...parsed.tokens];
  ({ cite, tokens } = repairCopyTypos(cite, tokens, rawClean || raw));
  ({ cite, tokens } = enforceDateCutoff(cite, tokens, now));
  assertFaithfulToInput(cite, rawClean || raw, now);

  // A mark is found by searching the cite for its text. One that is not
  // there marks nothing, and a cite with no mark left is not usable.
  const validTokens = tokens.filter((t) => t.trim() !== '' && cite.includes(t));
  if (validTokens.length === 0) throw new Error(`${REFUSED}.`);
  return { cite, tokens: validTokens };
}
