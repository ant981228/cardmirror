// @vitest-environment jsdom
/**
 * Which saves write the "unread after the marker" red into the file as
 * real colour (setting on): only a Send Doc, Read Doc or Marked Doc
 * saved to Word. Whole app on a fake disk (see _harness.ts).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';
import { schema, newHeadingId } from '../../src/schema/index.js';
import { fromDocxFull, parseNative } from '../../src/index.js';
import { bootApp, type App } from './_harness.js';

const PATH = '/docs/Speech.cmir';
let app: App;

function markedDoc(): PMNode {
  const n = schema.nodes;
  const m = schema.marks;
  const hl = m['highlight']!.create({ color: 'yellow' });
  return n['doc']!.createChecked(null, [
    n['card']!.createChecked(null, [
      n['tag']!.create({ id: newHeadingId() }, schema.text('Tag')),
      n['card_body']!.create(null, [
        schema.text('read this ', [hl]),
        schema.text('Marked 7:32', [m['font_color']!.create({ color: 'FF0000', role: 'marker' })]),
        schema.text(' unread words', [hl]),
      ]),
    ]),
  ]);
}

beforeAll(async () => {
  app = await bootApp({
    settings: { markUnreadAfterMarker: true },
    open: { path: PATH, doc: markedDoc(), docId: 'doc-id-1' },
  });
}, 60_000);

/** Whether the words after the marker are real red text in the file. */
async function redInFile(path: string): Promise<boolean> {
  const bytes = app.disk.files.get(path);
  if (!bytes) throw new Error(`nothing at ${path}`);
  const doc = path.endsWith('.docx') ? (await fromDocxFull(bytes)).doc : parseNative(bytes).doc;
  let red: boolean | null = null;
  doc.descendants((node) => {
    if (node.isText && (node.text ?? '').includes('unread words')) {
      red = node.marks.some(
        (mk) => mk.type.name === 'font_color' && String(mk.attrs['color']).toUpperCase() === 'FF0000',
      );
    }
    return true;
  });
  if (red === null) throw new Error(`"unread words" not found in ${path}`);
  return red;
}

/** Run Save As through its dialog: pick the format, press `button`. */
async function saveAs(path: string, button: string): Promise<void> {
  app.disk.nextSaveAsPath = path;
  const done = app.mod.runSaveAsFlow();
  await app.until(() => app.dialog()?.className.includes('save-as') ?? false, 'the Save As dialog');
  const format = path.endsWith('.docx') ? 'docx' : 'cmir';
  const radio = app.dialog()!.querySelector<HTMLInputElement>(`input[type="radio"][value="${format}"]`)!;
  radio.checked = true;
  radio.dispatchEvent(new Event('change', { bubbles: true }));
  app.saveAsWithMode(button === 'Save Custom' ? 'Custom Save' : button);
  expect(await done).toBe(true);
  await app.settle();
}

describe('unread red on save (whole app, fake disk)', () => {
  it('Send Doc, Read Doc and Marked Doc saved to Word carry the red', async () => {
    await saveAs('/out/Send.docx', 'Send Doc');
    expect(await redInFile('/out/Send.docx')).toBe(true);
    await saveAs('/out/Read.docx', 'Read Doc');
    expect(await redInFile('/out/Read.docx')).toBe(true);
    await saveAs('/out/Marked.docx', 'Marked Doc');
    expect(await redInFile('/out/Marked.docx')).toBe(true);
    // None of them moved the document.
    expect(document.title).toContain('Speech');
  });

  it('the same three saved to .cmir do not', async () => {
    await saveAs('/out/Send.cmir', 'Send Doc');
    expect(await redInFile('/out/Send.cmir')).toBe(false);
    await saveAs('/out/Marked.cmir', 'Marked Doc');
    expect(await redInFile('/out/Marked.cmir')).toBe(false);
  });

  it('Save Custom to Word does not', async () => {
    await saveAs('/out/Custom.docx', 'Save Custom');
    expect(await redInFile('/out/Custom.docx')).toBe(false);
  });

  it('a full Save As to Word does not — and neither does a Save to that file afterwards', async () => {
    await saveAs('/docs/Speech.docx', 'As-Is');
    expect(document.title).toContain('Speech.docx');
    expect(await redInFile('/docs/Speech.docx')).toBe(false);
    app.type('!');
    expect(await app.mod.runSaveFlow()).toBe(true);
    expect(app.disk.writes.get('/docs/Speech.docx')).toBe(2);
    expect(await redInFile('/docs/Speech.docx')).toBe(false);
  });
});
