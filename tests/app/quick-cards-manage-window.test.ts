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

beforeAll(async () => {
  // The manager's editor uses the app's own plugins, so the app is running.
  await bootApp({ open: { path: '/docs/File.cmir', doc: sampleDoc('body'), docId: 'd' } });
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
    expect(pm.textContent).toMatch(/causes/);
    if (process.env['CM_DIALOG_SNAPSHOT']) writeFileSync(process.env['CM_DIALOG_SNAPSHOT'], document.body.innerHTML);

    win.querySelector<HTMLElement>('.pmd-qc-manage-header')!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(quickCardsManageUI.isOpen()).toBe(true);

    backdrop.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(quickCardsManageUI.isOpen()).toBe(false);
  });
});
