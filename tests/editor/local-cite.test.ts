/**
 * Pre- and post-processing for the local cite adapter (`adapter-3.lora.gguf`):
 * HTML entity decoding, PDF soft-hyphen & invisible-char scrubbing, honorific
 * stripping, prose/ISO/hyphen date normalization to MM/DD/YYYY (never touching
 * quoted titles or inventing days), ALL-CAPS title normalization preserving
 * acronyms, verbatim URL/DOI restoration & cutter-initial trimming, 1-edit typo
 * and double-initial repair, exact `<1 month` / `y` / `yy` / `yyyy` short-date
 * enforcement, and hallucination refusals. Pure — no network or model process.
 */
import { describe, it, expect } from 'vitest';
import {
  LOCAL_CITE_PROMPT,
  resolveLocalCitePrompt,
  cleanLocalCiteInput,
  finishLocalCiteBlock,
  shortCiteDate,
  urlsInInput,
} from '../../src/editor/ai/local-cite.js';
import { parseCiteResponse } from '../../src/editor/ai/cite-creator.js';

const NOW = new Date(2026, 11, 13); // 2026-12-13
const URL_A = 'https://www.brookings.edu/articles/most-consequential-relationship/';
const RAW = `Allison ’24 [Graham; February 6; Professor of Government at Harvard University; Brookings, “The most consequential relationship in the world?” ${URL_A}]`;
const CITE = `Graham Allison 24, Professor of Government at Harvard University, "The most consequential relationship in the world?" Brookings, 02/06/2024, ${URL_A}`;

describe('cleanLocalCiteInput', () => {
  it('decodes HTML entities, normalizes quotes, strips PDF soft hyphens and NBSPs while keeping lines', () => {
    const raw =
      'Ines\u00A0Men\u00ADdoza\u200B\nWhy Democrats won&#8217;t move September 7&ndash;11\nBio\u00AD\nsecu\u00ADrity   Review\uFEFF\n\n  01/23/2025  ';
    expect(cleanLocalCiteInput(raw)).toBe(
      "Ines Mendoza\nWhy Democrats won't move September 7–11\nBiosecurity Review\n01/23/2025",
    );
  });

  it('returns empty string for empty input', () => {
    expect(cleanLocalCiteInput('')).toBe('');
  });
});

describe('finishLocalCiteBlock — ordinary cases & token preservation', () => {
  it('passes through a clean parsed [[CITE]] / [[TOKENS]] reply untouched', () => {
    const reply = `[[CITE]]\n${CITE}\n[[TOKENS]]\nAllison 24\n[[END]]`;
    const r = finishLocalCiteBlock(RAW, parseCiteResponse(reply), NOW);
    expect(r.cite).toBe(CITE);
    expect(r.tokens).toEqual(['Allison 24']);
    for (const t of r.tokens) expect(r.cite).toContain(t);
  });

  it('preserves two-author trailing-space "& " token and updates short date after normalizing prose date', () => {
    const raw = `Adrien Rose & Christian Wilson, November 25, 2026, "Climate Transition Plans," Oxford, ${URL_A}`;
    const parsed = {
      cite: `Adrien Rose & Christian Wilson 26, "Climate Transition Plans," Oxford, November 25, 2026, ${URL_A}`,
      tokens: ['Rose & ', 'Wilson 26'],
    };
    const r = finishLocalCiteBlock(raw, parsed, NOW);
    expect(r.cite.startsWith('Adrien Rose & Christian Wilson 11/25, ')).toBe(true);
    expect(r.cite).toContain('11/25/2026');
    expect(r.tokens).toEqual(['Rose & ', 'Wilson 11/25']);
    for (const t of r.tokens) expect(r.cite).toContain(t);
  });

  it('preserves et al. tokens and No Date leads', () => {
    const etAl = finishLocalCiteBlock(
      `Emily Hardy et al. 2024, ${URL_A}`,
      { cite: `Emily Hardy et al. 24, fellow at Carnegie, "Minerals," Carnegie, 06/26/2024, ${URL_A}`, tokens: ['Hardy et al. 24'] },
      NOW,
    );
    expect(etAl.tokens).toEqual(['Hardy et al. 24']);

    const noDate = finishLocalCiteBlock(
      `Kieran Kaczmarek, "Biosecurity," Financial Times, ${URL_A}`,
      { cite: `Kieran Kaczmarek No Date, "Biosecurity," Financial Times, ${URL_A}`, tokens: ['Kaczmarek No Date'] },
      NOW,
    );
    expect(noDate.cite).toContain('Kieran Kaczmarek No Date,');
    expect(noDate.tokens).toEqual(['Kaczmarek No Date']);
  });
});

describe('finishLocalCiteBlock — deterministic repairs', () => {
  it('strips honorifics from the author lead', () => {
    const raw = `Dr. August H. Nimtz 25, Professor, "Lessons of Los Angeles," 06/16/2025, ${URL_A}`;
    const r = finishLocalCiteBlock(
      raw,
      { cite: `Dr. August H. Nimtz 25, Professor, "Lessons of Los Angeles," 06/16/2025, ${URL_A}`, tokens: ['Nimtz 25'] },
      NOW,
    );
    expect(r.cite.startsWith('August H. Nimtz 25, ')).toBe(true);
    expect(r.tokens).toEqual(['Nimtz 25']);
  });

  it('normalizes prose, DMY, ISO, and hyphen dates to MM/DD/YYYY without touching quoted titles or seasons', () => {
    const raw = `Estefano Gomez\nKalshi traders see 24% chance of shutdown on December 12\nNovember 26, 2026\n${URL_A}`;
    const r = finishLocalCiteBlock(
      raw,
      {
        cite: `Estefano Gomez 26, "Kalshi traders see 24% chance of shutdown on December 12," November 26, 2026, ${URL_A}`,
        tokens: ['Gomez 26'],
      },
      NOW,
    );
    expect(r.cite.startsWith('Estefano Gomez 11/26, ')).toBe(true);
    expect(r.cite).toContain('"Kalshi traders see 24% chance of shutdown on December 12,"');
    expect(r.cite).toContain('11/26/2026');
    expect(r.tokens).toEqual(['Gomez 11/26']);

    const seasonRaw = `Emily Buchler 25, "Are we ready?" JHU, Spring 2025, accessed 09-11-2025, ${URL_A}`;
    const sr = finishLocalCiteBlock(
      seasonRaw,
      { cite: `Emily Buchler 25, "Are we ready?" JHU, Spring 2025, accessed 09-11-2025, ${URL_A}`, tokens: ['Buchler 25'] },
      NOW,
    );
    expect(sr.cite).toContain('Spring 2025');
    expect(sr.cite).toContain('accessed 09/11/2025');
  });

  it('fixes ALL-CAPS quoted titles while preserving acronyms', () => {
    const raw = `Wajiha Arshad\nUKRAINE CONFLICT'S IMPACT ON NATO FOREIGN POLICY\nPublished 2023-06-20\n${URL_A}`;
    const r = finishLocalCiteBlock(
      raw,
      {
        cite: `Wajiha Arshad 23, "UKRAINE CONFLICT'S IMPACT ON NATO FOREIGN POLICY," Journal, Published 2023-06-20, ${URL_A}`,
        tokens: ['Arshad 23'],
      },
      NOW,
    );
    expect(r.cite).toContain('"Ukraine Conflict\'s Impact on NATO Foreign Policy,"');
    expect(r.cite).toContain('06/20/2023');
    expect(r.cite).not.toContain('Published');
  });

  it('restores verbatim URLs, strips hallucinated URLs, and trims bare trailing cutter initials', () => {
    const rawWithInit = `${RAW} JM`;
    const typo = `${CITE.replace('most-consequential', 'most-consequentail')}, JM`;
    const r = finishLocalCiteBlock(rawWithInit, { cite: typo, tokens: ['Allison 24'] }, NOW);
    expect(r.cite).toBe(CITE);

    const noUrlRaw = 'Graham Allison 24, Harvard, "The most consequential relationship in the world?" Brookings, 02/06/2024';
    const rNoUrl = finishLocalCiteBlock(noUrlRaw, { cite: CITE, tokens: ['Allison 24'] }, NOW);
    expect(rNoUrl.cite).not.toMatch(/https?:/);
  });

  it('repairs 1-edit copy typos in author/title and restores dropped double initials', () => {
    const raw = `Kanishka Singh\nGeoengineering Governance Risks\n05/10/2024\n${URL_A}`;
    const r = finishLocalCiteBlock(
      raw,
      { cite: `Kanisika Singh 24, "Geengineering Governance Risks," 05/10/2024, ${URL_A}`, tokens: ['Singh 24'] },
      NOW,
    );
    expect(r.cite).toContain('Kanishka Singh 24,');
    expect(r.cite).toContain('"Geoengineering Governance Risks,"');

    const rawInit = `G.S. Hans, Cornell Law, "Free Speech," 11/01/2024, ${URL_A}`;
    const rInit = finishLocalCiteBlock(
      rawInit,
      { cite: `S. Hans 24, Cornell Law, "Free Speech," 11/01/2024, ${URL_A}`, tokens: ['Hans 24'] },
      NOW,
    );
    expect(rInit.cite.startsWith('G.S. Hans 24, ')).toBe(true);

    const rawPoss = `Caitlyn Clark 23, "The Strike is One of Workers’ Most Powerful Weapons," Jacobin, 07/27/2023, ${URL_A}`;
    const rPoss = finishLocalCiteBlock(
      rawPoss,
      { cite: `Caitlyn Clark 23, "The Strike is One of Workers' Most Powerful Weapons," Jacobin, 07/27/2023, ${URL_A}`, tokens: ['Clark 23'] },
      NOW,
    );
    expect(rPoss.cite).toContain("Workers' Most");
    expect(rPoss.cite).not.toContain("Workers''");
  });

  it('ignores accessed dates when enforcing publication short-date cutoff', () => {
    const raw = `Ashley Roque 25, reporter, "Weapon sales," 04/10/2025, accessed 12/03/2026, ${URL_A}`;
    const r = finishLocalCiteBlock(
      raw,
      { cite: `Ashley Roque 25, reporter, "Weapon sales," 04/10/2025, accessed 12/03/2026, ${URL_A}`, tokens: ['Roque 25'] },
      NOW,
    );
    expect(r.cite.startsWith('Ashley Roque 25, ')).toBe(true);
    expect(r.tokens).toEqual(['Roque 25']);
  });
});

describe('finishLocalCiteBlock — hallucination refusals', () => {
  it('refuses an invented author given name (Seth -> Ethan, Paul -> Joseph)', () => {
    const rawSeth = `Seth Baum 24, GCRI, "Geoengineering Risks," 05/10/2024, ${URL_A}`;
    expect(() =>
      finishLocalCiteBlock(
        rawSeth,
        { cite: `Ethan Baum 24, GCRI, "Geoengineering Risks," 05/10/2024, ${URL_A}`, tokens: ['Baum 24'] },
        NOW,
      ),
    ).toThrow(/author token \("ethan"\)/);

    const rawPaul = `Krugman 22, Nobel laureate. (Paul, 03-01-2022, "War," NYT, ${URL_A})`;
    expect(() =>
      finishLocalCiteBlock(
        rawPaul,
        { cite: `Joseph Krugman 22, Nobel laureate, "War," NYT, 03/01/2022, ${URL_A}`, tokens: ['Krugman 22'] },
        NOW,
      ),
    ).toThrow(/author token \("joseph"\)/);
  });

  it('refuses a hallucinated 4-digit year absent from input', () => {
    expect(() =>
      finishLocalCiteBlock(
        RAW,
        { cite: CITE.replace('02/06/2024', '02/06/2019').replace('24,', '19,'), tokens: ['Allison 19'] },
        NOW,
      ),
    ).toThrow(/year \(2019\)/);
  });
});

describe('helpers', () => {
  it('resolveLocalCitePrompt embeds M-D-YYYY date into compact LOCAL_CITE_PROMPT', () => {
    expect(LOCAL_CITE_PROMPT).toContain('{DATE}');
    const resolved = resolveLocalCitePrompt(NOW);
    expect(resolved).toContain("Today's date is 12-13-2026.");
    expect(resolved).toContain('[[CITE]]');
  });

  it('shortCiteDate: m/d inside last month of current year, y for 2001-2009, yyyy pre-1950, yy otherwise', () => {
    expect(shortCiteDate({ y: 2026, m: 11, d: 20 }, NOW)).toBe('11/20');
    expect(shortCiteDate({ y: 2026, m: 11, d: 10 }, NOW)).toBe('26');
    expect(shortCiteDate({ y: 2026, m: 12, d: 25 }, NOW)).toBe('26');
    expect(shortCiteDate({ y: 2025, m: 12, d: 20 }, new Date(2026, 0, 5))).toBe('25');
    expect(shortCiteDate({ y: 2005, m: 3, d: 1 }, NOW)).toBe('5');
    expect(shortCiteDate({ y: 2000, m: 3, d: 1 }, NOW)).toBe('00');
    expect(shortCiteDate({ y: 1936, m: 2, d: 4 }, NOW)).toBe('1936');
    expect(shortCiteDate({ y: 2005, m: null, d: null }, NOW, '05')).toBe('05');
  });

  it('urlsInInput: finds URLs and DOIs, trims trailing punctuation, drops duplicates', () => {
    expect(urlsInInput(`see ${URL_A}. and ${URL_A}`)).toEqual([URL_A]);
    expect(urlsInInput('doi: 10.1038/s41586-024-07236-z, 2024')).toEqual(['doi: 10.1038/s41586-024-07236-z']);
    expect(urlsInInput('no link here')).toEqual([]);
  });
});

describe('finishLocalCiteBlock — replies it will not put in the document', () => {
  const U = 'https://example.org/a/b';
  const finish = (raw: string, cite: string, tokens: string[]) => finishLocalCiteBlock(raw, { cite, tokens }, NOW);

  it('refuses a reply that is not a cite', () => {
    expect(() =>
      finish('Graham Allison, Harvard, "Title Here," Brookings, 2024', 'I cannot format this citation because it is unclear.', ['Allison 24']),
    ).toThrow(/could not format/);
  });

  it('refuses a lead year the input never gave, even with no full date in the cite', () => {
    expect(() =>
      finish(`Graham Allison, Harvard, "Title Here," Brookings, 2024, ${U}`, `Graham Allison 19, Harvard, "Title Here," Brookings, ${U}`, ['Allison 19']),
    ).toThrow(/year \(2019\)/);
    // The same year written the debate way is in the input.
    expect(finish(`Allison '24 [Graham; Harvard; "Title Here," Brookings, ${U}]`, `Graham Allison 24, Harvard, "Title Here," Brookings, ${U}`, ['Allison 24']).tokens).toEqual(['Allison 24']);
  });

  it('refuses an author who only appears inside the link', () => {
    const raw = 'Numerof, R.; (2025, May 2). Consultant; Rural Deserts; Forbes; https://www.forbes.com/sites/ritanumerof/2025/05/02/rural-deserts/';
    expect(() =>
      finish(raw, 'Ritanumerof 25, Consultant, "Rural Deserts," Forbes, 05/02/2025, https://www.forbes.com/sites/ritanumerof/2025/05/02/rural-deserts/', ['Numerof 25']),
    ).toThrow(/ritanumerof/);
  });

  it('drops a mark that is not in the cite, and refuses when none is left', () => {
    const raw = 'Graham Allison and Jane Roe, Harvard, "Title Here," Brookings, 2024';
    const cite = 'Graham Allison & Jane Roe 24, Harvard, "Title Here," Brookings, 2024';
    expect(finish(raw, cite, ['Allison & ', 'Row 24']).tokens).toEqual(['Allison & ']);
    expect(() => finish(raw, cite, ['Alison & ', 'Row 24'])).toThrow(/could not format/);
  });

  it('does not turn an issue or page number before a month into a day', () => {
    const raw = `Jane Roe, "Title Here," Energy Policy Vol. 12 No. 3 March 2019, ${U}`;
    const r = finish(raw, `Jane Roe 19, "Title Here," Energy Policy, Vol. 12 No. 3 March 2019, ${U}`, ['Roe 19']);
    expect(r.cite).toContain('No. 3 March 2019');
    // A real day-month-year date is still normalized.
    const r2 = finish(`Jane Roe, "Title Here," Le Monde, 12 March 2019, ${U}`, `Jane Roe 19, "Title Here," Le Monde, 12 March 2019, ${U}`, ['Roe 19']);
    expect(r2.cite).toContain('Le Monde, 03/12/2019');
  });

  it('removes an access date the input never mentioned, and keeps one it did', () => {
    const cite = `Jane Roe 24, "Title Here," Reuters, 10/29/2024, accessed 12/13/2026, ${U}`;
    expect(finish(`Jane Roe, "Title Here," Reuters, 10-29-2024, 2026 outlook, ${U}`, cite, ['Roe 24']).cite).toBe(
      `Jane Roe 24, "Title Here," Reuters, 10/29/2024, ${U}`,
    );
    expect(finish(`Jane Roe, "Title Here," Reuters, 10-29-2024, ${U}, Accessed 12-13-2026`, cite, ['Roe 24']).cite).toBe(cite);
    // "Accessible at" is where to find it, not when it was read.
    expect(finish(`Jane Roe, "Title Here," Reuters, 10-29-2024, 2026 outlook, Accessible at: ${U}`, cite, ['Roe 24']).cite).not.toContain('accessed');
  });

  it('undoes a doubled apostrophe the input does not have', () => {
    const raw = `Thomas Lane, "Compacts are a 'Goldilocks zone'," Bulletin, 1-4-2024, ${U}`;
    const r = finish(raw, `Thomas Lane 24, "Compacts are a 'Goldilocks zone''," Bulletin, 01/04/2024, ${U}`, ['Lane 24']);
    expect(r.cite).toContain(`'Goldilocks zone',"`);
  });
});
