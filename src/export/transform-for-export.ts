/**
 * Pre-export transforms that strip / filter the doc based on the
 * Save As dialog's checkboxes. Runs BEFORE `toDocx` so the docx
 * output reflects the user's inclusion choices without the exporter
 * itself needing per-feature flags.
 *
 * Five user options drive this:
 *   - includeComments   (no doc transform — gated at the export call
 *                        site, which withholds the doc's comment
 *                        threads from the exporter when off)
 *   - includeAnalytics  (strip analytic_units + in-card analytic)
 *   - includeUndertags  (strip undertag nodes wherever they live)
 *   - readMode          (mutually exclusive — replaces the above
 *                        and saves only what's visible in read mode)
 *   - markedCardsOnly   (mutually exclusive — keep only the cards that
 *                        contain a reading marker, flat)
 *
 * Read-mode export mirrors the read-mode plugin's keep/hide rules, taking
 * each paragraph's read-aloud mark list from the shared
 * `readKeptMarks` (editor/read-mode-rules.ts) so the two cannot drift:
 *   - Headings (pocket / hat / block / tag / analytic): kept whole.
 *   - cite_paragraph: kept, inlines filtered to those carrying
 *     cite_mark or highlight (plus bold under the bold-cite rule).
 *   - card_body / paragraph: kept, inlines filtered to those carrying
 *     the `highlight` mark (plus bold under the bold-cite rule).
 *   - Cards / analytic_units: recursed; container kept iff at least
 *     one survivor child exists.
 *   - Tables: dropped (read mode plugin doesn't model them).
 */

import { Fragment, type Node as PMNode, type Schema } from 'prosemirror-model';
import { Transform } from 'prosemirror-transform';
import {
  READING_MARKER_COLOR,
  containsReadingMarker,
  isMarkerText,
  isReadingMarker,
} from '../schema/reading-marker.js';
import { computeUnreadDecorations } from '../editor/mark-unread-plugin.js';
import { readKeptMarks } from '../editor/read-mode-rules.js';

export interface ExportTransformOptions {
  includeComments: boolean;
  includeAnalytics: boolean;
  includeUndertags: boolean;
  readMode: boolean;
  /** Keep ONLY the cards that contain a reading marker, flat — no headings,
   *  no analytics. Mutually exclusive with the other options (like readMode).
   *  Optional / defaults off so existing callers don't have to opt in. */
  markedCardsOnly?: boolean;
  /** Keep ONLY what's starred in the outline: each starred card whole, and
   *  everything under a starred pocket / hat / block, plus the pocket / hat /
   *  block headings above each (headings only). Mutually exclusive like the rest. */
  starredOnly?: boolean;
  /** Bake the display-only "text after a reading marker is red"
   *  (`markUnreadAfterMarker`) into real `font_color` runs, so the export
   *  matches what's on screen. Mirror the live setting at the call site;
   *  off by default so unrelated callers don't have to opt in. */
  markUnreadAfterMarker?: boolean;
}

export function transformForExport(
  doc: PMNode,
  opts: ExportTransformOptions,
): PMNode {
  let out: PMNode;
  if (opts.readMode) out = applyReadModeTransform(doc);
  else if (opts.markedCardsOnly) out = extractMarkedCards(doc);
  else if (opts.starredOnly) out = extractStarred(doc);
  else {
    out = doc;
    if (!opts.includeAnalytics) out = stripAnalytics(out);
    if (!opts.includeUndertags) out = stripUndertags(out);
    // includeComments needs no doc transform here: the export call site
    // gates it by withholding the doc's comment threads from the
    // exporter when off (notes / AI threads have their own flags there).
  }
  // Last, so it colors whatever survived the transforms above.
  if (opts.markUnreadAfterMarker) out = bakeUnreadRed(out);
  return out;
}

// ------------------- unread-after-marker red -------------------
//
/** Whether a save should bake the "unread after the marker" red into the
 *  bytes as real font colour.
 *
 *  Only a Send Doc, Read Doc or Marked Doc saved to Word: the copies
 *  made to hand to someone else, whose editor cannot draw the red
 *  CardMirror shows on screen.
 *
 *  Never anything else — not Save, autosave, a conflicted copy, a full
 *  Save As (As-Is), a Save Custom, a recovered or converted file, and
 *  never a `.cmir` of any kind. Those are files a document lives in or
 *  will be opened from again, and baked red there is real colour that
 *  outlives the setting and a moved marker. CardMirror redraws the red
 *  from the marker itself, so such a file loses nothing by not carrying
 *  it.
 *
 *  (History: baked red once merged into the marker's own run and was
 *  deleted with the marker on reopen. Since markers became a role on the
 *  run, not its colour, baked red reopens as plain red text; the rule
 *  now rests on the reasons above.) */
export function bakesUnreadRedOnSave(
  format: 'cmir' | 'docx',
  /** The save is one of the three copy-for-others presets. */
  presetCopy: boolean,
  setting: boolean,
): boolean {
  return setting && format === 'docx' && presetCopy;
}

// The `markUnreadAfterMarker` review aid tints body text after a reading
// marker red via a display-only `.pmd-unread` decoration (see
// `mark-unread-plugin.ts`) — it never touches the doc, so the exporter can't
// see it. To make red-on-screen stay red in Word, reuse the plugin's exact
// walk to get the same ranges, then bake them into real `font_color` FF0000
// runs. Reused (not re-implemented) so the two can't drift.

function bakeUnreadRed(doc: PMNode): PMNode {
  const fontColor = doc.type.schema.marks['font_color'];
  if (!fontColor) return doc;
  const decos = computeUnreadDecorations(doc);
  if (decos.length === 0) return doc;
  const tr = new Transform(doc);
  const mark = fontColor.create({ color: READING_MARKER_COLOR });
  for (const d of decos) tr.addMark(d.from, d.to, mark);
  return tr.doc;
}

// --------------------------- read mode ---------------------------
//
// Mirrors the read-mode CSS in `style.css` (search "pmd-read-mode"):
//   - Doc level: only pocket / hat / block / card / analytic_unit are
//     visible. Loose paragraphs, cite_paragraphs, card_bodies, etc.
//     at doc level are `display: none` and so drop on export too.
//   - Inside a card: tag / cite_paragraph / analytic stay block;
//     card_body uses `display: contents` so adjacent bodies flow
//     together as one stream. Undertags are not in the visible-
//     children allowlist → drop.
//   - Inline: every text node carrying the visibility-keep mark gets
//     a `::after { content: ' ' }` separator, so adjacent kept chunks
//     read as separate words. We synthesize the equivalent here as
//     literal space text nodes between consecutive kept inlines.

function applyReadModeTransform(doc: PMNode): PMNode {
  const schema = doc.type.schema;
  const out: PMNode[] = [];
  doc.forEach((child) => {
    const t = transformDocLevelForReadMode(child, schema);
    if (t) out.push(t);
  });
  return schema.nodes['doc']!.create(null, out);
}

function transformDocLevelForReadMode(node: PMNode, schema: Schema): PMNode | null {
  const name = node.type.name;
  if (name === 'pocket' || name === 'hat' || name === 'block') return node;
  if (name === 'card' || name === 'analytic_unit') {
    return transformContainerForReadMode(node, schema);
  }
  // Everything else at doc level is hidden in read mode display
  // (loose paragraphs, cite_paragraphs, card_bodies, undertags,
  // tables) so it drops on export.
  return null;
}

/** Card / analytic_unit children rebuilt for read mode. Block-level
 *  children (tag, analytic, cite_paragraph) keep their own paragraph
 *  position. card_body / paragraph children flow together — their
 *  kept inlines accumulate into a merge buffer that flushes to a
 *  single card_body whenever a real block separates them, or at the
 *  end of the container. Undertags and tables drop without breaking
 *  the merge run (they're invisible in read mode display, so
 *  surrounding bodies stay contiguous). */
function transformContainerForReadMode(container: PMNode, schema: Schema): PMNode | null {
  const out: PMNode[] = [];
  let mergeBuffer: PMNode[] = [];

  const flushMerge = (): void => {
    if (mergeBuffer.length === 0) return;
    out.push(schema.nodes['card_body']!.create(null, mergeBuffer));
    mergeBuffer = [];
  };

  container.forEach((child, _offset, index) => {
    const name = child.type.name;
    const prev = container.maybeChild(index - 1) ?? null;
    // Block-level children: flush the merge buffer first so their
    // position relative to surrounding bodies is preserved.
    if (name === 'tag' || name === 'analytic') {
      flushMerge();
      out.push(child); // structural headings keep all their content
    } else if (name === 'cite_paragraph') {
      flushMerge();
      const marks = readKeptMarks(child, prev);
      const kept = filterInlinesByMarks(child, Array.isArray(marks) ? marks : [], schema);
      if (kept.length > 0) out.push(child.type.create(child.attrs, kept));
    } else if (name === 'card_body' || name === 'paragraph') {
      const marks = readKeptMarks(child, prev);
      const kept = filterInlinesByMarks(child, Array.isArray(marks) ? marks : [], schema);
      for (const inline of kept) appendToMergeBuffer(mergeBuffer, inline, schema);
    }
    // Undertags + tables drop without flushing — bodies on either
    // side remain a single flowing run.
  });
  flushMerge();

  if (out.length === 0) return null;
  return container.type.create(container.attrs, out);
}

/** Walk a paragraph's inline children, keep the ones carrying any of
 *  the given marks — and reading markers, which read mode keeps on screen
 *  (text form via `isReadKept`; the atom form is never hidden) — and
 *  stitch them with separator spaces wherever the CSS
 *  `::after { content: ' ' }` rule would have inserted one. */
function filterInlinesByMarks(node: PMNode, markNames: readonly string[], schema: Schema): PMNode[] {
  const kept: PMNode[] = [];
  node.forEach((child) => {
    if (
      (child.isText && child.marks.some((m) => markNames.includes(m.type.name))) ||
      isReadingMarker(child)
    ) {
      appendToMergeBuffer(kept, child, schema);
    }
  });
  return kept;
}

/** Push `next` onto `buffer`, inserting a separator space first
 *  unless the boundary already has whitespace on either side. */
function appendToMergeBuffer(buffer: PMNode[], next: PMNode, schema: Schema): void {
  if (buffer.length > 0) {
    const last = buffer[buffer.length - 1]!;
    const lastText = last.isText ? (last.text ?? '') : '';
    const nextText = next.isText ? (next.text ?? '') : '';
    if (!/\s$/.test(lastText) && !/^\s/.test(nextText)) {
      buffer.push(schema.text(' '));
    }
  }
  buffer.push(next);
}

// --------------------------- marked cards ---------------------------
//
// A "marked" card is one whose subtree contains a reading-marker run — plain
// red text (the `font_color` mark at the marker red), per reading-marker.ts.
// Save Marked Cards extracts just those cards, flat (cards are doc-level
// siblings; the heading hierarchy is implied by order, so dropping the headings
// leaves a bare list of the cards the user marked). Analytics are never kept.

/** Build a doc of just the doc-level `card` nodes containing a reading marker,
 *  in document order. Kept whole; everything else (headings, unmarked cards,
 *  analytics, loose blocks) drops. */
function extractMarkedCards(doc: PMNode): PMNode {
  const schema = doc.type.schema;
  const out: PMNode[] = [];
  doc.forEach((child) => {
    if (child.type.name === 'card' && containsReadingMarker(child)) out.push(child);
  });
  return schema.nodes['doc']!.create(null, out);
}

// ------------------------ starred (outline) ------------------------
//
// A heading starred in the outline (the `starred` attr on a hat / block / tag
// / analytic) marks what Save As's "Starred Doc" keeps: a starred card or
// analytic whole, and everything under a starred pocket / hat / block (down to
// the next heading of the same or a shallower level). The doc is flat, so each
// starred block is a run of siblings; overlapping stars never repeat a node.
//
// Each kept piece also keeps the headings it sits under, so the copy reads as
// the same outline: a starred block brings its hat and pocket, but ONLY their
// headings. The hat's and pocket's other content, and the sibling blocks and
// hats under them (titles included), stay out. An ancestor heading is written
// once however many starred pieces share it.

const STAR_LEVEL: Record<string, number> = { pocket: 1, hat: 2, block: 3 };

function headStarred(node: PMNode): boolean {
  if (node.attrs['starred'] === true) return true;
  if (node.type.name !== 'card' && node.type.name !== 'analytic_unit') return false;
  const head = node.firstChild;
  return !!head && head.attrs['starred'] === true;
}

function extractStarred(doc: PMNode): PMNode {
  const schema = doc.type.schema;
  const out: PMNode[] = [];
  let keepBelow = 0; // while > 0, keep everything until a heading ≤ this level
  // The pocket / hat / block heading currently in scope at each level
  // (index 0 = pocket), and whether it has been written out yet.
  const scope: (PMNode | null)[] = [null, null, null];
  const written = [false, false, false];
  /** Write the in-scope headings above `belowLevel` (3 = all of them) that
   *  have not been written yet, then `node`. */
  const keep = (node: PMNode, belowLevel: number): void => {
    for (let l = 0; l < belowLevel && l < 3; l++) {
      const heading = scope[l];
      if (heading && !written[l]) {
        out.push(heading);
        written[l] = true;
      }
    }
    out.push(node);
  };
  doc.forEach((child) => {
    const level = STAR_LEVEL[child.type.name];
    if (level !== undefined) {
      // A new heading replaces the one at its level and drops the deeper ones.
      scope[level - 1] = child;
      written[level - 1] = false;
      for (let l = level; l < 3; l++) {
        scope[l] = null;
        written[l] = false;
      }
      if (keepBelow > 0 && level > keepBelow) {
        keep(child, level - 1);
        written[level - 1] = true;
        return;
      }
      keepBelow = 0;
      if (child.attrs['starred'] === true) {
        keepBelow = level;
        keep(child, level - 1);
        written[level - 1] = true;
      }
      return;
    }
    if (keepBelow > 0 || headStarred(child)) keep(child, 3);
  });
  return schema.nodes['doc']!.create(null, out);
}

/** How many headings are starred (cards, analytics, hats, blocks), so the
 *  Save As dialog can say what "Starred Doc" would save. */
export function countStarred(doc: PMNode): number {
  let n = 0;
  doc.forEach((child) => {
    if (child.attrs['starred'] === true) n++;
    else if ((child.type.name === 'card' || child.type.name === 'analytic_unit') && headStarred(child)) n++;
  });
  return n;
}

/** How many doc-level cards contain a reading marker — so callers can warn
 *  before a Save Marked Cards that would produce an empty document. */
export function countMarkedCards(doc: PMNode): number {
  let n = 0;
  doc.forEach((child) => {
    if (child.type.name === 'card' && containsReadingMarker(child)) n++;
  });
  return n;
}

// --------------------------- analytics ---------------------------

function stripAnalytics(doc: PMNode): PMNode {
  const schema = doc.type.schema;
  const out: PMNode[] = [];
  doc.forEach((child) => {
    if (child.type.name === 'analytic_unit') return; // drop wholesale
    if (child.type.name === 'card') {
      out.push(filterChildren(child, (c) => c.type.name !== 'analytic'));
      return;
    }
    out.push(child);
  });
  return schema.nodes['doc']!.create(null, out);
}

// --------------------------- undertags ---------------------------

function stripUndertags(doc: PMNode): PMNode {
  const schema = doc.type.schema;
  const out: PMNode[] = [];
  doc.forEach((child) => {
    if (child.type.name === 'undertag') return; // doc-level undertag
    if (child.type.name === 'card' || child.type.name === 'analytic_unit') {
      out.push(filterChildren(child, (c) => c.type.name !== 'undertag'));
      return;
    }
    out.push(child);
  });
  return schema.nodes['doc']!.create(null, out);
}

// --------------------------- helpers -----------------------------

/** Build a copy of a container node with only the children for which
 *  `predicate` returns true. Both current callers only drop
 *  optional-slot children, so the result is always valid — but this
 *  helper runs on the direct save path, so it verifies rather than
 *  trusts (audit tier 4): a future predicate that dropped a required
 *  head would otherwise export invalid structure silently. On an
 *  invalid filtered result the ORIGINAL node is kept (the un-stripped
 *  child appears in the export — a cosmetic miss, never corruption). */
function filterChildren(node: PMNode, predicate: (child: PMNode) => boolean): PMNode {
  const kept: PMNode[] = [];
  node.forEach((child) => {
    if (predicate(child)) kept.push(child);
  });
  const frag = Fragment.fromArray(kept);
  if (!node.type.validContent(frag)) {
    console.error(
      `[cardmirror export] filterChildren would make ${node.type.name} invalid — keeping it unfiltered`,
    );
    return node;
  }
  return node.type.create(node.attrs, frag);
}
