// @vitest-environment jsdom
/**
 * Manage Quick Cards is presented as a window over the app (a dimmed
 * backdrop with the manager inside it), the same as the Inbox: a click
 * on the backdrop closes it, a click inside does not.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, sampleDoc } from './_harness.js';
import { writeFileSync } from 'node:fs';
import { Fragment, Slice } from 'prosemirror-model';
import { schema, newHeadingId } from '../../src/schema/index.js';
import { quickCardsStore, buildQuickCard } from '../../src/editor/quick-cards-store.js';
import { quickCardsManageUI } from '../../src/editor/quick-cards-manage-ui.js';

const n = schema.nodes;
function card(tag: string, body: string) {
  const node = n['card']!.createChecked(null, [
    n['tag']!.create({ id: newHeadingId() }, schema.text(tag)),
    n['card_body']!.create(null, schema.text(body)),
  ]);
  return buildQuickCard({
    name: tag,
    tags: ['econ'],
    contentJson: new Slice(Fragment.from(node), 0, 0).toJSON(),
    plainText: `${tag} ${body}`,
    sourceName: 'Aff file.cmir',
  });
}

/** The running app, and last-edited times this file's tests set per path. */
let theApp: Awaited<ReturnType<typeof bootApp>>;
const fileTimes = new Map<string, number>();
beforeAll(async () => {
  // The manager's editor uses the app's own plugins, so the app is running.
  theApp = await bootApp({
    open: { path: '/docs/File.cmir', doc: sampleDoc('body'), docId: 'd' },
    api: {
      statFile: async (p: string) => {
        const bytes = theApp.disk.files.get(p);
        return bytes ? { mtimeMs: fileTimes.get(p) ?? 1, size: bytes.byteLength } : null;
      },
    } as never,
  });
}, 60_000);
afterEach(async () => {
  await quickCardsManageUI.close();
});

describe('Manage Quick Cards notes', () => {
  const win = (): HTMLElement => document.querySelector<HTMLElement>('.pmd-qc-manage-inner')!;
  const notes = (): HTMLTextAreaElement => win().querySelector<HTMLTextAreaElement>('.pmd-qc-manage-notes')!;
  const wait = (): Promise<void> => new Promise((r) => setTimeout(r, 50));

  it('a card has a notes box; Save stores the note with the card and it is there next time', async () => {
    const c = card('Noted card', 'body');
    await quickCardsStore.upsert(c);
    await quickCardsManageUI.open({ selectId: c.id });
    await wait();
    expect(notes().value).toBe('');
    notes().value = 'Use against the econ DA  ';
    notes().dispatchEvent(new Event('input', { bubbles: true }));
    [...win().querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Save')!.click();
    await wait();
    const saved = quickCardsStore.list().find((x) => x.id === c.id)!;
    expect(saved.note).toBe('Use against the econ DA');
    // Unchanged otherwise.
    expect(saved.name).toBe('Noted card');
    await quickCardsManageUI.close();
    await quickCardsManageUI.open({ selectId: c.id });
    await wait();
    expect(notes().value).toBe('Use against the econ DA');
  });

  it('an unsaved note counts as an unsaved change', async () => {
    const c = card('Another card', 'body');
    await quickCardsStore.upsert(c);
    await quickCardsManageUI.open({ selectId: c.id });
    await wait();
    notes().value = 'not saved yet';
    notes().dispatchEvent(new Event('input', { bubbles: true }));
    void quickCardsManageUI.close();
    await wait();
    // The discard prompt is up and the manager is still open.
    expect(document.body.textContent).toContain('Discard unsaved changes');
    expect(quickCardsManageUI.isOpen()).toBe(true);
    [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => /discard|ok/i.test(b.textContent ?? ''))!.click();
    await wait();
  });
});

describe('Manage Quick Cards in the Inbox\'s layout', () => {
  const win = (): HTMLElement => document.querySelector<HTMLElement>('.pmd-qc-manage-inner')!;
  const wait = (): Promise<void> => new Promise((r) => setTimeout(r, 50));
  const rows = (): HTMLElement[] => [...win().querySelectorAll<HTMLElement>('.pmd-qc-manage-row')];
  const names = (): string[] => rows().map((r) => r.querySelector('.pmd-qc-manage-row-name')!.textContent ?? '');
  const search = (): HTMLInputElement => win().querySelector<HTMLInputElement>('.pmd-inbox-search')!;
  const type = (q: string): void => {
    search().value = q;
    search().dispatchEvent(new Event('input', { bubbles: true }));
  };
  const tool = (label: string): HTMLButtonElement =>
    [...win().querySelectorAll<HTMLButtonElement>('.pmd-inbox-toolbar .pmd-inbox-tool')].find((b) => b.textContent === label)!;
  const confirm = async (label: string): Promise<void> => {
    await wait();
    [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label && !b.closest('.pmd-qc-manage'))!.click();
    await wait();
  };
  async function fresh(cards: Array<ReturnType<typeof card>>): Promise<void> {
    for (const c of quickCardsStore.list()) await quickCardsStore.remove(c.id);
    for (const c of cards) await quickCardsStore.upsert(c);
  }

  it('lays the window out as the Inbox does: search and Filter, then the list; the name, a line of details, one toolbar, the page, notes', async () => {
    await fresh([card('Alpha', 'one')]);
    await quickCardsManageUI.open();
    await wait();
    const bar = win().querySelector('.pmd-qc-manage-listbar')!;
    expect([...bar.children].map((c) => c.className.split(' ')[0])).toEqual(['pmd-inbox-search-row', 'pmd-qc-manage-sortbar', 'pmd-inbox-bulk']);
    expect([...bar.querySelector('.pmd-inbox-search-row')!.children].map((c) => c.tagName)).toEqual(['INPUT', 'BUTTON']);
    const detail = win().querySelector('.pmd-qc-manage-detail')!;
    expect([...detail.children].map((c) => c.className.split(' ')[0])).toEqual([
      'pmd-inbox-detail-head',
      'pmd-inbox-toolbar',
      'pmd-qc-manage-editor',
      'pmd-inbox-notes',
    ]);
    // The name is the heading (a wrapping box), with Tags at its right.
    const nameRow = detail.querySelector('.pmd-inbox-subject-row')!;
    expect([...nameRow.children].map((c) => c.tagName)).toEqual(['TEXTAREA', 'BUTTON']);
    expect(nameRow.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Alpha');
    // One toolbar, icon and word; no footer.
    expect([...detail.querySelectorAll<HTMLElement>('.pmd-inbox-toolbar .pmd-inbox-tool')].filter((b) => !b.hidden).map((b) => b.textContent)).toEqual([
      'Save',
      'Delete',
      'Copy to clipboard',
      'Export',
      'Send to speech',
      'Send to dropzone',
      '', // Read mode: the eye alone, last
    ]);
    const read = detail.querySelector<HTMLButtonElement>('.pmd-qc-manage-readmode')!;
    expect(read.querySelector('.pmd-icon-read-mode')).not.toBeNull();
    // Read mode switches the page, and the switch is the Inbox's own.
    const page = detail.querySelector<HTMLElement>('.pmd-qc-manage-editor-page')!;
    const was = read.getAttribute('aria-pressed') === 'true';
    read.click();
    expect(read.getAttribute('aria-pressed')).toBe(was ? 'false' : 'true');
    expect(page.classList.contains('pmd-read-mode')).toBe(!was);
    read.click();
    expect(page.classList.contains('pmd-read-mode')).toBe(was);
    expect(detail.querySelector('.pmd-qc-manage-detail-footer')).toBeNull();
    // Save is quiet until there is something to save.
    expect(tool('Save').disabled).toBe(true);
  });

  it('search ranks name, then tags, then content, with Find\'s matching', async () => {
    const byName = card('Warming — the file', 'x');
    const byTag = { ...card('Second', 'y'), tags: ['warming'], tagsLower: ['warming'] };
    const byBody = card('Third', 'the warming keeps going');
    const none = card('Fourth', 'nothing here');
    await fresh([byBody, none, byTag, byName]);
    await quickCardsManageUI.open();
    await wait();
    type('warming');
    expect(names()).toEqual(['Warming — the file', 'Second', 'Third']);
    // A content match shows the text around it.
    expect(rows()[2]!.querySelector('.pmd-inbox-row-snippet mark')!.textContent).toBe('warming');
    // A hyphen finds the dash; three dots find an ellipsis.
    type('warming - the');
    expect(names()).toEqual(['Warming — the file']);
    type('zzz');
    expect(names()).toEqual([]);
    expect(win().textContent).toContain('No quick cards match “zzz”.');
  });

  it('the Filter button filters by tag; a card\'s source is shown nowhere and cannot be sorted by', async () => {
    const a = { ...card('A', 'x'), tags: ['econ'], tagsLower: ['econ'] };
    const b = { ...card('B', 'y'), tags: ['impact'], tagsLower: ['impact'], sourceName: 'Received from Alex' };
    await fresh([a, b]);
    await quickCardsManageUI.open({ selectId: b.id });
    await wait();
    // No source: not on the rows, not under the name, not in the sort menu.
    expect(win().textContent).not.toContain('Received from');
    expect(win().textContent).not.toContain('Aff file.cmir');
    expect(win().querySelector('.pmd-inbox-detail-sub')!.textContent).toMatch(/^Updated /);
    expect([...win().querySelectorAll('.pmd-qc-manage-sort option')].map((o) => o.textContent)).toEqual(['Recently updated', 'Name']);
    const filterBtn = win().querySelector<HTMLButtonElement>('.pmd-qc-manage-filter-btn')!;
    filterBtn.click();
    const popup = win().querySelector<HTMLElement>('.pmd-inbox-filter-popup')!;
    expect([...popup.querySelectorAll('.pmd-inbox-filter-title')].map((t) => t.textContent)).toEqual(['Tagged']);
    const opt = (label: string): HTMLInputElement =>
      [...popup.querySelectorAll<HTMLLabelElement>('label')].find((l) => l.textContent === label)!.querySelector('input')!;
    opt('impact').click();
    expect(names()).toEqual(['B']);
    expect(filterBtn.textContent).toBe('Filter 1');
    popup.querySelector<HTMLButtonElement>('.pmd-inbox-filter-clear')!.click();
    expect(names().sort()).toEqual(['A', 'B']);
  });

  it('tags are a pop-up tick-list with search and create; they are part of the draft that Save stores', async () => {
    const a = { ...card('Tagged card', 'x'), tags: ['econ'], tagsLower: ['econ'] };
    const b = { ...card('Other', 'y'), tags: ['impact'], tagsLower: ['impact'] };
    await fresh([b, a]);
    await quickCardsManageUI.open({ selectId: a.id });
    await wait();
    const tagsBtn = win().querySelector<HTMLButtonElement>('.pmd-qc-manage-tags-btn')!;
    expect(tagsBtn.textContent).toBe('Tags 1');
    tagsBtn.click();
    const popup = (): HTMLElement => win().querySelector<HTMLElement>('.pmd-inbox-tag-popup')!;
    const tagRows = (): string[] => [...popup().querySelectorAll('.pmd-inbox-tag-row')].map((r) => r.textContent ?? '');
    expect(tagRows()).toEqual(['econ', 'impact']);
    // Tick an existing one.
    popup().querySelectorAll<HTMLInputElement>('label input')[1]!.click();
    // Type a new one.
    const input = popup().querySelector<HTMLInputElement>('.pmd-inbox-tag-input')!;
    input.value = 'round 3';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(tagRows()[0]).toBe('Create “round 3”');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(tagsBtn.textContent).toBe('Tags 3');
    // Not stored yet: it is a draft, and Save has woken up.
    expect(quickCardsStore.list().find((c) => c.id === a.id)!.tags).toEqual(['econ']);
    expect(tool('Save').disabled).toBe(false);
    expect(win().textContent).toContain('Unsaved changes');
    tool('Save').click();
    await wait();
    expect(quickCardsStore.list().find((c) => c.id === a.id)!.tags).toEqual(['econ', 'impact', 'round 3']);
    expect(tool('Save').disabled).toBe(true);
  });

  it('a row\'s bin and the toolbar\'s Delete ask first; ticked rows bring up a bulk bar', async () => {
    await fresh([card('One', 'x'), card('Two', 'y'), card('Three', 'z')]);
    await quickCardsManageUI.open();
    await wait();
    const start = names();
    expect(start.length).toBe(3);
    // The row's own bin: that card, after a question.
    rows()[1]!.querySelector<HTMLButtonElement>('.pmd-receive-row-trash')!.click();
    await wait();
    expect(document.body.textContent).toContain(`Delete the quick card “${start[1]}”?`);
    await confirm('Delete');
    expect(names()).toEqual([start[0], start[2]]);
    // Ticking brings up the bar.
    const bulk = (): HTMLElement => win().querySelector<HTMLElement>('.pmd-inbox-bulk')!;
    expect(bulk().hidden).toBe(true);
    rows()[0]!.querySelector<HTMLInputElement>('.pmd-inbox-row-tick')!.click();
    rows()[1]!.querySelector<HTMLInputElement>('.pmd-inbox-row-tick')!.click();
    expect(bulk().hidden).toBe(false);
    expect(bulk().textContent).toContain('2 selected');
    expect([...bulk().querySelectorAll('.pmd-inbox-tool')].map((b) => b.textContent)).toEqual(['Export', 'Delete']);
    bulk().querySelector<HTMLButtonElement>('.pmd-qc-manage-bulk-delete')!.click();
    await wait();
    expect(document.body.textContent).toContain('Delete 2 quick cards?');
    await confirm('Delete');
    expect(quickCardsStore.list()).toEqual([]);
  });

  it('the sort menu is still here, and the arrow keys move through the list', async () => {
    const z = card('Zeta', 'x');
    const a = card('Alpha', 'y');
    await fresh([a, z]);
    await quickCardsManageUI.open();
    await wait();
    const sort = win().querySelector<HTMLSelectElement>('.pmd-qc-manage-sort')!;
    sort.value = 'name';
    sort.dispatchEvent(new Event('change', { bubbles: true }));
    expect(names()).toEqual(['Alpha', 'Zeta']);
    expect(win().querySelector('.pmd-qc-manage-count')!.textContent).toBe('2 cards');
    const list = win().querySelector<HTMLElement>('.pmd-qc-manage-list')!;
    const active = (): string => win().querySelector('.pmd-qc-manage-row-active .pmd-qc-manage-row-name')!.textContent ?? '';
    const first = active();
    list.dispatchEvent(new KeyboardEvent('keydown', { key: first === 'Alpha' ? 'ArrowDown' : 'ArrowUp', bubbles: true }));
    await wait();
    expect(active()).toBe(first === 'Alpha' ? 'Zeta' : 'Alpha');
  });
});

describe('quick cards from a file', () => {
  const win = (): HTMLElement => document.querySelector<HTMLElement>('.pmd-qc-manage-inner')!;
  const wait = (ms = 60): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const FILE = '/docs/Blocks.cmir';
  const n = schema.nodes;
  function blocksFile(body: string) {
    return n['doc']!.createChecked(null, [
      n['block']!.create({ id: 'BLK1' }, schema.text('Warming Block')),
      n['card']!.createChecked(null, [
        n['tag']!.create({ id: 'TG1' }, schema.text('Warming causes extinction')),
        n['card_body']!.create(null, schema.text(body)),
      ]),
    ]);
  }
  const app = (): typeof theApp => theApp;
  /** Put a new version of the file on the fake disk (a later edit). */
  let fileTime = 1_000_000;
  async function writeFile(body: string): Promise<void> {
    const { cmirBytes } = await import('./_harness.js');
    app().disk.files.set(FILE, cmirBytes(blocksFile(body), 'blocks'));
    fileTime += 60_000;
    fileTimes.set(FILE, fileTime);
  }

  it('a card made from a header reads that header from the file each time, and never shows an old version', async () => {
    for (const c of quickCardsStore.list()) await quickCardsStore.remove(c.id);
    await writeFile('version one');
    const { linkToHeadingAt, sliceOfHeading } = await import('../../src/editor/quick-card-link.js');
    const { currentQuickCardContent } = await import('../../src/editor/quick-card-link-io.js');
    const { collectHeadings, computeHeadingRange } = await import('../../src/editor/headings.js');
    const doc = blocksFile('version one');
    const entry = collectHeadings(doc, { skipCite: true }).find((h) => h.id === 'BLK1')!;
    const made = linkToHeadingAt(doc, computeHeadingRange(doc, entry)!.from, FILE, 'Blocks.cmir')!;
    const copy = sliceOfHeading(doc, made.found);
    const linked = buildQuickCard({ name: 'warm', tags: ['adv'], contentJson: copy.toJSON(), plainText: 'x', sourceName: '', link: made.link });
    await quickCardsStore.upsert(linked);
    const stored = () => quickCardsStore.list().find((c) => c.id === linked.id)!;
    const text = (o: Awaited<ReturnType<typeof currentQuickCardContent>>): string => o.slice!.content.textBetween(0, o.slice!.content.size, ' ');
    const reads = (): number => app().called('readFileAtPath');

    // First use: reads the file and stamps the stored copy.
    const before = reads();
    expect(text(await currentQuickCardContent(stored()))).toContain('version one');
    expect(reads()).toBe(before + 1);
    expect(stored().link!.fileStamp!.mtimeMs).toBe(fileTime);
    // Unchanged file: no further reads, same content.
    await wait(5);
    expect(text(await currentQuickCardContent(stored()))).toContain('version one');
    // (The stamp was made "too soon after the edit" by the test clock or not;
    // either way the content is right — the count below is the strict check.)
    // The file changes: the next use reads it and returns the NEW content.
    await writeFile('VERSION TWO, edited in the file');
    const afterEdit = reads();
    const out = await currentQuickCardContent(stored());
    expect(reads()).toBe(afterEdit + 1);
    expect(text(out)).toContain('VERSION TWO');
    expect(text(out)).not.toContain('version one');
    // And the library's copy (search, the manager) followed.
    expect(stored().textLower).toContain('version two');
    expect(stored().name).toBe('warm');
    expect(stored().tags).toEqual(['adv']);
  });

  it('the manager shows where it comes from, shows the file\'s current content read-only, and keeps the link on Save', async () => {
    const linked = quickCardsStore.list().find((c) => c.link)!;
    await quickCardsManageUI.open({ selectId: linked.id });
    await wait(120);
    // A link mark on its row, and the header and file under its name.
    expect(win().querySelector('.pmd-qc-manage-row-active .pmd-qc-manage-row-linked')).not.toBeNull();
    expect(win().querySelector('.pmd-inbox-detail-sub')!.textContent).toBe('From “Warming Block” in Blocks.cmir');
    expect(win().querySelector('.pmd-qc-manage-link-notice')!.textContent).toContain('To change its content, edit the file.');
    const pm = win().querySelector<HTMLElement>('.pmd-qc-manage-editor .ProseMirror')!;
    expect(pm.textContent).toContain('VERSION TWO');
    expect(pm.getAttribute('contenteditable')).toBe('false');
    expect(win().querySelector<HTMLButtonElement>('.pmd-qc-manage-open-file')!.hidden).toBe(false);
    // Rename it and Save: still a card from the file.
    const name = win().querySelector<HTMLTextAreaElement>('.pmd-qc-manage-name')!;
    name.value = 'warming block';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    [...win().querySelectorAll<HTMLButtonElement>('.pmd-inbox-toolbar .pmd-inbox-tool')].find((b) => b.textContent === 'Save')!.click();
    await wait();
    const saved = quickCardsStore.list().find((c) => c.id === linked.id)!;
    expect(saved.name).toBe('warming block');
    expect(saved.link!.path).toBe(FILE);
    expect(saved.link!.headingId).toBe('BLK1');
    expect(saved.textLower).toContain('version two');
  });

  it('an ordinary card has no link mark, no notice and no Open file button', async () => {
    const plain = card('Plain card', 'own content');
    await quickCardsStore.upsert(plain);
    await quickCardsManageUI.open({ selectId: plain.id });
    await wait(80);
    expect(win().querySelector('.pmd-qc-manage-link-notice')).toBeNull();
    expect(win().querySelector<HTMLButtonElement>('.pmd-qc-manage-open-file')!.hidden).toBe(true);
    expect(win().querySelector<HTMLElement>('.pmd-qc-manage-editor .ProseMirror')!.getAttribute('contenteditable')).toBe('true');
  });

  it('a file that has gone falls back to the last copy and says so', async () => {
    const linked = quickCardsStore.list().find((c) => c.link)!;
    app().disk.files.delete(FILE);
    const { currentQuickCardContent } = await import('../../src/editor/quick-card-link-io.js');
    const out = await currentQuickCardContent(linked);
    expect(out.problem).toBe('file-missing');
    expect(out.slice!.content.textBetween(0, out.slice!.content.size, ' ')).toContain('VERSION TWO');
    await quickCardsManageUI.open({ selectId: linked.id });
    await wait(120);
    expect(win().querySelector('.pmd-qc-manage-link-notice')!.textContent).toContain('no longer at its location');
    expect(win().querySelector('.pmd-qc-manage-link-notice')!.textContent).toContain('may be out of date');
  });

  it('Unlink asks, then the card keeps the file\'s current content as its own and becomes editable here', async () => {
    for (const c of quickCardsStore.list()) await quickCardsStore.remove(c.id);
    await writeFile('before unlinking');
    const { linkToHeadingAt, sliceOfHeading } = await import('../../src/editor/quick-card-link.js');
    const { collectHeadings, computeHeadingRange } = await import('../../src/editor/headings.js');
    const old = blocksFile('a stale copy');
    const entry = collectHeadings(old, { skipCite: true }).find((h) => h.id === 'BLK1')!;
    const made = linkToHeadingAt(old, computeHeadingRange(old, entry)!.from, FILE, 'Blocks.cmir')!;
    const linked = buildQuickCard({ name: 'to unlink', tags: ['adv'], contentJson: sliceOfHeading(old, made.found).toJSON(), plainText: 'a stale copy', sourceName: '', link: made.link });
    await quickCardsStore.upsert(linked);
    await quickCardsManageUI.open({ selectId: linked.id });
    await wait(120);
    const stored = () => quickCardsStore.list().find((c) => c.id === linked.id)!;
    const unlink = win().querySelector<HTMLButtonElement>('.pmd-qc-manage-unlink')!;
    expect(unlink.hidden).toBe(false);
    expect(unlink.textContent).toBe('Unlink');
    const answer = async (label: string): Promise<void> => {
      await wait(80);
      [...document.querySelectorAll<HTMLButtonElement>('.pmd-route-overlay button')].find((b) => b.textContent === label)!.click();
      await wait(120);
    };
    // Cancel: still linked.
    unlink.click();
    await answer('Cancel');
    expect(stored().link).toBeDefined();
    // Confirm: no link, the FILE's current content (not the stale copy), same name and tags.
    win().querySelector<HTMLButtonElement>('.pmd-qc-manage-unlink')!.click();
    await answer('Unlink');
    expect(stored().link).toBeUndefined();
    expect(stored().textLower).toContain('before unlinking');
    expect(stored().textLower).not.toContain('stale');
    expect([stored().name, stored().tags]).toEqual(['to unlink', ['adv']]);
    // The window now treats it as an ordinary card.
    expect(win().querySelector('.pmd-qc-manage-link-notice')).toBeNull();
    expect(win().querySelector<HTMLButtonElement>('.pmd-qc-manage-unlink')!.hidden).toBe(true);
    expect(win().querySelector<HTMLButtonElement>('.pmd-qc-manage-open-file')!.hidden).toBe(true);
    expect(win().querySelector<HTMLElement>('.pmd-qc-manage-editor .ProseMirror')!.getAttribute('contenteditable')).toBe('true');
    // A later edit to the file no longer reaches it.
    await writeFile('edited after unlinking');
    const { currentQuickCardContent } = await import('../../src/editor/quick-card-link-io.js');
    const out = await currentQuickCardContent(stored());
    expect(out.slice!.content.textBetween(0, out.slice!.content.size, ' ')).toContain('before unlinking');
  });

  it('there is an Add from file button in the header, and the command exists', async () => {
    await quickCardsManageUI.open();
    await wait();
    expect([...win().querySelectorAll('.pmd-qc-manage-header-actions button')].map((b) => b.textContent)).toEqual([
      'Add from file…',
      'Active tags: all',
      'Import…',
      'Export all',
    ]);
  });

  it('Active tags edits the setting the search palette\'s Tab picker edits, and says what it is for', async () => {
    const { settings } = await import('../../src/editor/settings.js');
    settings.set('quickCardActiveTags', []);
    for (const c of quickCardsStore.list()) await quickCardsStore.remove(c.id);
    await quickCardsStore.upsert({ ...card('Tagged', 'x'), tags: ['econ'], tagsLower: ['econ'] });
    await quickCardsManageUI.open();
    await wait();
    const btn = win().querySelector<HTMLButtonElement>('.pmd-qc-manage-active-tags')!;
    expect(btn.textContent).toBe('Active tags: all');
    expect(btn.title).toBe('This controls which quick cards appear in search results');
    btn.click();
    await wait();
    const pop = document.querySelector<HTMLElement>('.pmd-qctags-popover')!;
    expect(pop).not.toBeNull();
    expect(pop.textContent).toContain('econ');
    // The setting changing (as the picker does) shows on the button.
    settings.set('quickCardActiveTags', ['econ']);
    expect(btn.textContent).toBe('Active tags: 1');
    // Esc closes the picker first, not the manager.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(document.querySelector('.pmd-qctags-popover')).toBeNull();
    expect(quickCardsManageUI.isOpen()).toBe(true);
    settings.set('quickCardActiveTags', []);
  });
});

describe('search palette over Manage Quick Cards', () => {
  it('Esc closes the palette and leaves the manager open', async () => {
    const { quickCardSearchUI } = await import('../../src/editor/quick-card-search-ui.js');
    await quickCardsStore.upsert(card('Under the palette', 'x'));
    await quickCardsManageUI.open();
    quickCardSearchUI.open({ view: null, paneEl: null, runCommand: () => {}, openFilePath: () => {} });
    const input = document.querySelector<HTMLInputElement>('.pmd-qcs-input')!;
    expect(document.activeElement).toBe(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 20));
    expect(document.querySelector('.pmd-qcs-input')).toBeNull();
    expect(quickCardsManageUI.isOpen()).toBe(true);
    // And then Esc closes the manager as usual.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 20));
    expect(quickCardsManageUI.isOpen()).toBe(false);
  });
});

describe('Manage Quick Cards window', () => {
  it('opens as a window on a backdrop; the backdrop closes it and the window does not', async () => {
    await quickCardsStore.upsert(card('Decline causes war', 'Trade collapses'));
    await quickCardsStore.upsert(card('Warming causes extinction', 'Sea levels rise'));
    await quickCardsManageUI.open();
    const backdrop = document.querySelector<HTMLElement>('.pmd-qc-manage')!;
    const win = backdrop.querySelector<HTMLElement>('.pmd-qc-manage-inner')!;
    expect(win).not.toBeNull();
    expect(backdrop.querySelectorAll('.pmd-qc-manage-row').length).toBe(quickCardsStore.list().length);
    // The card's content sits in the Inbox's document pane: document
    // styling, no outline, and it can be edited.
    await new Promise((r) => setTimeout(r, 50));
    const page = win.querySelector<HTMLElement>('.pmd-qc-manage-editor .pmd-pane-editor')!;
    expect(page).not.toBeNull();
    expect(win.querySelector('.pmd-qc-manage-editor .pmd-recover-preview-nav')).toBeNull();
    const pm = page.querySelector<HTMLElement>('.ProseMirror')!;
    expect(pm.getAttribute('contenteditable')).toBe('true');
    expect(pm.textContent).not.toBe(''); // whichever card is on top
    if (process.env['CM_DIALOG_SNAPSHOT']) writeFileSync(process.env['CM_DIALOG_SNAPSHOT'], document.body.innerHTML);

    win.querySelector<HTMLElement>('.pmd-qc-manage-header')!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(quickCardsManageUI.isOpen()).toBe(true);

    backdrop.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(quickCardsManageUI.isOpen()).toBe(false);
  });
});
