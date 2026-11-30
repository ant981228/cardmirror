/**
 * External-replace primitive - backs the `POST /replace` endpoint, the
 * write-back half of provenance flow: a flowing app that received an
 * item via `/extract` hands the token plus edited text back, and the
 * named textblock's content becomes that text.
 *
 * Two invariants make this a separate route rather than a `/jump` +
 * `/insert` composition:
 *
 *   - It is SILENT. No `scrollIntoView`, no selection change, no
 *     stored marks, no focus. A settled keystroke in another app must
 *     never move this reader's caret or viewport, so the write goes in
 *     as one bare content change and nothing else.
 *
 *   - It re-mints the token. This is not decoration: the stored
 *     descriptor QUOTES the old text (`learn-anchor.ts`), so the
 *     instant this call succeeds the caller's token stops resolving.
 *     `resolveDescriptor` finds no occurrence of a quote that no longer
 *     exists and the context gate rejects any coincidental hit. A
 *     caller that keeps the old token gets exactly one successful edit
 *     and `not-found` forever after, so the fresh `source` in the
 *     success result MUST be stored in its place.
 *
 * One transaction per call, so a single Cmd-Z undoes the whole write and
 * `LoroSyncPlugin` mirrors it into the collab CRDT as one step batch.
 *
 * Card bodies and loose paragraphs are REFUSED (`body-text`). `/extract`
 * never emits them (`plugin-extract.ts`: "spec rule, no override"), so a
 * token naming one can only come from a stale anchor that drifted onto
 * quoted source text - and quoted source text is the one thing in the
 * document an outside app must never rewrite. The gate is a whitelist of
 * the kinds that do leave the doc, so a schema addition is refused until
 * someone decides it may travel.
 */

import { type EditorState, type Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { HEADING_TYPE_NAMES } from '../schema/ids.js';
import { buildDescriptor } from './learn-anchor.js';
import { resolveSourceRange } from './plugin-source-range.js';
import { mintSourceToken, parseSourceToken } from './plugin-source-token.js';

export interface ExternalReplaceOpts {
  /** Content-range start, as `resolveSourceRange` reports it. */
  from: number;
  to: number;
  /** One line of plain text. Newlines are rejected: the route names a
   *  single textblock, and splitting it into more would change the
   *  document's structure behind the reader's back. */
  text: string;
}

/** Length of the longest common prefix of `a` and `b`, never ending
 *  between the two halves of a surrogate pair. */
function commonPrefix(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let n = 0;
  while (n < max && a.charCodeAt(n) === b.charCodeAt(n)) n++;
  if (n > 0 && n < a.length) {
    const c = a.charCodeAt(n - 1);
    if (c >= 0xd800 && c <= 0xdbff) n--; // high surrogate left dangling
  }
  return n;
}

/** Length of the longest common suffix of `a` and `b`, never starting
 *  between the two halves of a surrogate pair. */
function commonSuffix(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let n = 0;
  while (n < max && a.charCodeAt(a.length - 1 - n) === b.charCodeAt(b.length - 1 - n)) n++;
  if (n > 0 && n < a.length) {
    const c = a.charCodeAt(a.length - n);
    if (c >= 0xdc00 && c <= 0xdfff) n--; // low surrogate left dangling
  }
  return n;
}

/**
 * Make the content of `[from, to)` read `text`, changing as little as
 * possible. Returns `null` for input this primitive refuses: empty text
 * (an external app never deletes document text), a newline (see
 * `ExternalReplaceOpts.text`), or a range outside `state.doc`.
 *
 * Only the span that actually differs is replaced: the text the line
 * and `text` share at the start and at the end is left alone. An
 * outside app sends plain text, so swapping the whole line would strip
 * every mark the caller never meant to touch - a highlighted phrase in
 * a tag, a comment, a link, and above all the styled/unstyled split of
 * a cite line, where one inherited mark would turn the whole line into
 * cite text. Typing in the middle of a line doesn't do that, and
 * neither does this.
 *
 * The comparison is over the line's TEXT, with each character mapped
 * back to its document position, so an inline non-text node (an image,
 * a footnote reference) is simply stepped over: it survives unless the
 * text on both sides of it changed.
 *
 * Text that is inserted takes the marks typing there would: the marks
 * of the first character it replaces when it replaces something, else
 * the marks at that position - in both cases minus marks the schema
 * declares non-inclusive (a link, a comment range, the pilcrow marker),
 * which were drawn over an exact run and not over what comes next.
 */
export function buildExternalReplaceTransaction(
  state: EditorState,
  opts: ExternalReplaceOpts,
): Transaction | null {
  const { from, to, text } = opts;
  if (text === '' || /[\r\n]/.test(text)) return null;
  if (from < 0 || to < from || to > state.doc.content.size) return null;

  // The line's text, and where each of its characters sits in the doc.
  let old = '';
  const posOf: number[] = [];
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText) return !node.isInline; // descend to the inline level, skip inline nodes
    const t = node.text ?? '';
    const lo = Math.max(0, from - pos);
    const hi = Math.min(t.length, to - pos);
    for (let k = lo; k < hi; k++) posOf.push(pos + k);
    old += t.slice(lo, hi);
    return false;
  });
  const prefix = commonPrefix(old, text);
  // The shared end may not reach back into what the shared start already
  // claimed: "aa" -> "aaa" shares two characters, not four.
  let suffix = Math.min(commonSuffix(old, text), old.length - prefix, text.length - prefix);
  if (suffix > 0) {
    const c = text.charCodeAt(text.length - suffix);
    if (c >= 0xdc00 && c <= 0xdfff) suffix--; // the cap split a surrogate pair
  }
  const middle = text.slice(prefix, text.length - suffix);
  // Document positions of the changed span: just after the last shared
  // leading character, to the first shared trailing character.
  const a = prefix > 0 ? posOf[prefix - 1]! + 1 : from;
  let b = suffix > 0 ? posOf[old.length - suffix]! : to;
  // Nothing of the old text is being removed: a pure insertion. Any
  // inline node sitting between `a` and `b` stays - insert before it.
  if (prefix + suffix === old.length) b = a;

  // No `scrollIntoView`, no `setSelection`, no `setStoredMarks`: an
  // external write must leave the local caret and viewport exactly where
  // the reader left them.
  const tr = state.tr;
  if (middle === '') {
    if (b > a) tr.delete(a, b);
    return tr; // identical text: an empty transaction, nothing to change
  }
  const $a = state.doc.resolve(a);
  const source = b > a ? ($a.nodeAfter?.marks ?? []) : $a.marks();
  const marks = source.filter((m) => m.type.spec.inclusive !== false);
  return tr.replaceWith(a, b, state.schema.text(middle, marks));
}

/** Textblock types an outside app may write into, or beside: exactly
 *  what `/extract` emits - the heading kinds (`headings.ts`
 *  TYPE_TO_LEVEL) plus undertags and cites. `card_body` and doc-level
 *  `paragraph` are absent on purpose (see the header). Shared with
 *  `/insert-after` (`external-insert-after.ts`), so the two write-back
 *  routes cannot come to disagree about which text in the document an
 *  outside app is allowed to author. */
export const EXTERNAL_WRITABLE_TYPES: Record<string, true> = {
  pocket: true,
  hat: true,
  block: true,
  tag: true,
  analytic: true,
  undertag: true,
  cite_paragraph: true,
};

export type ReplaceResult =
  | { ok: true; source: string }
  | {
      ok: false;
      error: 'bad-request' | 'not-found' | 'doc-readonly' | 'body-text';
      docTitle?: string;
    };

/** Resolve a token against THIS window's doc and rewrite the textblock it
 *  names. 'not-mine' = valid token for a different docId (the caller
 *  escalates to the main-process broadcast), mirroring
 *  `jumpToTokenInView`. */
export function replaceTokenInView(
  view: EditorView,
  currentDocId: string | null,
  token: string,
  text: string,
): ReplaceResult | 'not-mine' {
  const payload = parseSourceToken(token);
  if (!payload) return { ok: false, error: 'bad-request' };
  if (!currentDocId || currentDocId !== payload.docId) return 'not-mine';
  if (!view.editable) return { ok: false, error: 'doc-readonly' };
  const range = resolveSourceRange(view.state.doc, payload);
  if (!range) return { ok: false, error: 'not-found', docTitle: payload.docTitle };
  // `from` is a content position, so its parent IS the named textblock.
  const target = view.state.doc.resolve(range.from).parent;
  if (!EXTERNAL_WRITABLE_TYPES[target.type.name]) {
    return { ok: false, error: 'body-text', docTitle: payload.docTitle };
  }
  // Which line the token turned out to name decides the shape of the
  // re-mint below: only a heading names itself.
  const namesAHeading = HEADING_TYPE_NAMES.has(target.type.name);
  const tr = buildExternalReplaceTransaction(view.state, {
    from: range.from,
    to: range.to,
    text,
  });
  if (!tr) return { ok: false, error: 'bad-request' };
  // Dispatch ONCE: the view's own `dispatchTransaction` override is the
  // single choke point for undo history, collab sync and autosave.
  const before = view.state.doc;
  view.dispatch(tr);
  // `view.editable` does not cover every lock: read mode, reader view and
  // AI edit leases keep the view editable and drop edits in
  // `filterTransaction`. A dropped edit leaves the doc untouched, and
  // answering ok would hand back a token minted over the old text.
  if (tr.docChanged && view.state.doc === before) {
    return { ok: false, error: 'doc-readonly' };
  }
  // Re-anchor over the line as it now stands in the doc that just
  // landed - its whole content, read back rather than computed, since
  // an inline node that survived the edit is part of it. See the header
  // on why the caller has to keep this token.
  const $line = view.state.doc.resolve(range.from);
  // The id the landed heading actually carries. A token that found its
  // heading by text (the id it carried is gone) comes back with the
  // right one, so the next call resolves by id again.
  const landedId = namesAHeading
    ? ((target.attrs['id'] as string | null | undefined) ?? payload.headingId)
    : null;
  return {
    ok: true,
    source: mintSourceToken({
      docId: payload.docId,
      docTitle: payload.docTitle,
      // A heading names itself and is its own scope. Anything else names no
      // heading: the governing heading is scope only, so a legacy token that
      // carried it as a target comes back corrected rather than promoted.
      headingId: landedId,
      scopeId: namesAHeading ? landedId : (payload.scopeId ?? payload.headingId),
      anchor: buildDescriptor(view.state.doc, $line.start(), $line.end()),
    }),
  };
}
