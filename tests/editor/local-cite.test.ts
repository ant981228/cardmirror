/**
 * Finishing the local model's cite: the checks that refuse an invented
 * author or year, the URL copied from the input, honorifics dropped,
 * the month/day short date for a recent article, and the cite-mark
 * tokens. Pure — the model's reply is a fixture string.
 */
import { describe, it, expect } from 'vitest';
import {
  LOCAL_CITE_PROMPT,
  finishLocalCite,
  shortCiteDate,
  urlsInInput,
} from '../../src/editor/ai/local-cite.js';

const NOW = new Date(2026, 11, 11);
const URL_A = 'https://www.brookings.edu/articles/most-consequential-relationship/';
const RAW = `Allison ’24 [Graham; February 6; Professor of Government at Harvard University; Brookings, “The most consequential relationship in the world?” ${URL_A}]`;
const REPLY = `Graham Allison 24, Professor of Government at Harvard University, "The most consequential relationship in the world?" Brookings, 02/06/2024, ${URL_A}`;

describe('finishLocalCite — the ordinary case', () => {
  it('returns the cite and marks the surname and year', () => {
    const r = finishLocalCite(RAW, REPLY, NOW);
    expect(r.cite).toBe(REPLY);
    expect(r.tokens).toEqual(['Allison 24']);
    for (const t of r.tokens) expect(r.cite).toContain(t);
  });

  it('takes the first line and ignores anything the model adds after it', () => {
    const r = finishLocalCite(RAW, `\n${REPLY}\n\nNote: formatted as requested.`, NOW);
    expect(r.cite).toBe(REPLY);
  });

  it('marks both surnames for two authors', () => {
    const raw = `Bivens ’22 [Josh and Asha Banerjee; May 24; chief economist at EPI; "Inflation," EPI, ${URL_A}]`;
    const r = finishLocalCite(raw, `Josh Bivens & Asha Banerjee 22, chief economist at EPI, "Inflation," EPI, 05/24/2022, ${URL_A}`, NOW);
    expect(r.tokens).toEqual(['Bivens & ', 'Banerjee 22']);
    for (const t of r.tokens) expect(r.cite).toContain(t);
  });

  it('marks surname through "et al."', () => {
    const raw = `Hardy et al ’24 [Emily; 26 June 2024; fellow at Carnegie; "Minerals," Carnegie, ${URL_A}]`;
    const r = finishLocalCite(raw, `Emily Hardy et al. 24, fellow at Carnegie, "Minerals," Carnegie, 06/26/2024, ${URL_A}`, NOW);
    expect(r.cite.startsWith('Emily Hardy et al. 24, ')).toBe(true);
    expect(r.tokens).toEqual(['Hardy et al. 24']);
  });

  it('marks a particle surname whole and an organization whole', () => {
    const raw = `Van Evera 99, professor at MIT, "Causes of War," Cornell, 1999, ${URL_A}`;
    expect(finishLocalCite(raw, `Stephen Van Evera 99, professor at MIT, "Causes of War," Cornell, 1999, ${URL_A}`.replace('Stephen ', ''), NOW).tokens).toEqual(['Van Evera 99']);
    const org = `CBO 24 - Congressional Budget Office, "The Budget Outlook," 2024, ${URL_A}`;
    expect(finishLocalCite(org, `Congressional Budget Office 24, nonpartisan agency, "The Budget Outlook," 2024, ${URL_A}`, NOW).tokens).toEqual(['Congressional Budget Office 24']);
  });

  it('keeps a four-digit year for an old source', () => {
    const raw = `Keynes 1936, economist, "The General Theory," Macmillan, ${URL_A}`;
    const r = finishLocalCite(raw, `John Keynes 1936, economist, "The General Theory," Macmillan, 1936, ${URL_A}`.replace('John ', ''), NOW);
    expect(r.tokens).toEqual(['Keynes 1936']);
  });
});

describe('finishLocalCite — repairs', () => {
  it('drops honorifics from the lead, for one author or two', () => {
    const raw = `Dr. Gilbert Metcalf 20. Professor Emeritus, Tufts. "Carbon Taxes." 2020. ${URL_A}`;
    const r = finishLocalCite(raw, `Dr. Gilbert Metcalf 20, Professor Emeritus, Tufts, "Carbon Taxes," 2020, ${URL_A}`, NOW);
    expect(r.cite.startsWith('Gilbert Metcalf 20, ')).toBe(true);
    const raw2 = `Dr. Hal Brands and Dr. Eric Edelman 17. Professors. "Strategy." 2017. ${URL_A}`;
    const r2 = finishLocalCite(raw2, `Dr. Hal Brands & Dr. Eric Edelman 17, Professors, "Strategy," 2017, ${URL_A}`, NOW);
    expect(r2.cite.startsWith('Hal Brands & Eric Edelman 17, ')).toBe(true);
    expect(r2.tokens).toEqual(['Brands & ', 'Edelman 17']);
  });

  it("replaces a URL the model retyped wrongly with the input's", () => {
    const r = finishLocalCite(RAW, REPLY.replace('most-consequential', 'most-consequentail'), NOW);
    expect(r.cite).toBe(REPLY);
  });

  it('appends the URL when the model dropped it', () => {
    const r = finishLocalCite(RAW, REPLY.replace(`, ${URL_A}`, ''), NOW);
    expect(r.cite.endsWith(`02/06/2024, ${URL_A}`)).toBe(true);
  });

  it('removes a URL the model invented when the input has none', () => {
    const raw = 'Allison 24, Professor of Government at Harvard University, "The most consequential relationship in the world?" Brookings, February 6';
    const r = finishLocalCite(raw, REPLY, NOW);
    expect(r.cite).not.toMatch(/https?:/);
    expect(r.cite.endsWith('02/06/2024')).toBe(true);
  });

  it('leaves the URLs alone when the input has more than one', () => {
    const raw = `${RAW} archived at https://archive.org/x`;
    expect(finishLocalCite(raw, REPLY, NOW).cite).toBe(REPLY);
  });

  it('uses month/day for something published within the last month', () => {
    const raw = `Roque 26 [Ashley; 12/03/2026; reporter; "Weapon sales," Breaking Defense, ${URL_A}]`;
    const r = finishLocalCite(raw, `Ashley Roque 26, reporter, "Weapon sales," Breaking Defense, 12/03/2026, ${URL_A}`, NOW);
    expect(r.cite.startsWith('Ashley Roque 12/3, ')).toBe(true);
    expect(r.tokens).toEqual(['Roque 12/3']);
  });

  it('keeps the year when the body date disagrees with the lead', () => {
    const raw = `Roque 25 [Ashley; reporter; "Weapon sales," accessed 12/03/2026, ${URL_A}]`;
    const r = finishLocalCite(raw, `Ashley Roque 25, reporter, "Weapon sales," 12/03/2026, ${URL_A}`, NOW);
    expect(r.cite.startsWith('Ashley Roque 25, ')).toBe(true);
  });
});

describe('finishLocalCite — refusals', () => {
  it('refuses an author who is not in the input', () => {
    expect(() => finishLocalCite(RAW, REPLY.replace('Graham Allison', 'Graham Ellison'), NOW)).toThrow(/author \("Graham Ellison"\)/);
  });

  it('refuses a scrambled second author', () => {
    const raw = `Koruzhde & Lob 26, Ph.D. (Eric, "Saudi Inaction," ${URL_A})`;
    expect(() => finishLocalCite(raw, `Eric Koruzhde & Mazaher 26, Ph.D., "Saudi Inaction," 2026, ${URL_A}`, NOW)).toThrow(/Mazaher/);
  });

  it('refuses a year that is not in the input', () => {
    expect(() => finishLocalCite(RAW, REPLY.replace('Allison 24', 'Allison 23'), NOW)).toThrow(/year \(2023\)/);
  });

  it('refuses a reply that is not a cite in the expected form', () => {
    expect(() => finishLocalCite(RAW, 'I cannot format this citation.', NOW)).toThrow(/could not format/);
    expect(() => finishLocalCite(RAW, '', NOW)).toThrow(/could not format/);
    expect(() => finishLocalCite(RAW, `Graham Allison 24; Professor; "Title" ${URL_A}`, NOW)).toThrow(/could not format/);
  });

  it('reads a two-digit year as last century when this century would be the future', () => {
    const raw = `Waltz 79, professor, "Theory of International Politics," 1979, ${URL_A}`;
    expect(finishLocalCite(raw, `Kenneth Waltz 79, professor, "Theory of International Politics," 1979, ${URL_A}`.replace('Kenneth ', ''), NOW).tokens).toEqual(['Waltz 79']);
  });
});

describe('helpers', () => {
  it('the prompt is the one the model was trained under', () => {
    expect(LOCAL_CITE_PROMPT).toBe(
      'Rewrite the debate citation in the standard format: Full Name YY, qualifications, "Title," publication, date, URL. Use only text that is in the citation.',
    );
  });

  it('shortCiteDate: month/day inside the last month, the given year otherwise', () => {
    expect(shortCiteDate({ y: 2026, m: 11, d: 20 }, NOW, '26')).toBe('11/20');
    expect(shortCiteDate({ y: 2026, m: 11, d: 10 }, NOW, '26')).toBe('26');
    expect(shortCiteDate({ y: 2026, m: 12, d: 25 }, NOW, '26')).toBe('26');
    expect(shortCiteDate({ y: 2005, m: null, d: null }, NOW, '05')).toBe('05');
  });

  it('urlsInInput: finds URLs and DOIs, trims trailing punctuation, drops duplicates', () => {
    expect(urlsInInput(`see ${URL_A}. and ${URL_A}`)).toEqual([URL_A]);
    expect(urlsInInput('doi: 10.1038/s41586-024-07236-z, 2024')).toEqual(['doi: 10.1038/s41586-024-07236-z']);
    expect(urlsInInput('no link here')).toEqual([]);
  });
});
