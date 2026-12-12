/**
 * One Downfile comparison in progress: the canon document (fixed), the
 * editor holding your copy, the current list of changes, and the
 * actions on them. The window (downfile-ui.ts) draws from this and the
 * two decoration plugins (downfile-plugin.ts) read it.
 *
 * The comparison is recomputed shortly after every edit to your copy,
 * whether the edit was an accepted change or your own typing.
 * Dismissing a change hides it until the window closes; nothing about a
 * comparison is remembered afterwards.
 */

import type { Node as PMNode } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';
import { acceptChange, type AcceptMode } from './downfile-apply.js';
import {
  diffItems,
  extractItems,
  wordDiff,
  wordsOf,
  type DiffItem,
  type DownfileChange,
  type DownfileChangeKind,
  type DownfileDiff,
  type WordDiff,
} from './downfile-diff.js';

/** Kinds an "accept all" may apply. What only you have is never among
 *  them: deleting your own work is always one deliberate click. */
export const BULK_KINDS: readonly DownfileChangeKind[] = ['added', 'changed', 'moved', 'format'];

const RECOMPUTE_MS = 350;

export class DownfileSession {
  readonly fromItems: DiffItem[];
  private diff: DownfileDiff;
  private diffDoc: PMNode;
  private readonly dismissed = new Set<string>();
  private showFormat = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly words = new Map<string, WordDiff>();

  constructor(
    readonly fromDoc: PMNode,
    private readonly toView: () => EditorView | null,
  ) {
    this.fromItems = extractItems(fromDoc);
    const doc = toView()?.state.doc ?? fromDoc;
    this.diffDoc = doc;
    this.diff = diffItems(this.fromItems, extractItems(doc));
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private fire(): void {
    for (const fn of [...this.listeners]) fn();
  }

  /** The comparison against your copy as it is right now. */
  current(): DownfileDiff {
    const doc = this.toView()?.state.doc;
    // Quietly: this is read while markers are being drawn, where telling
    // listeners would have them redraw in the middle of a redraw.
    if (doc && doc !== this.diffDoc) this.recompute(false);
    return this.diff;
  }

  private recompute(announce = true): void {
    const doc = this.toView()?.state.doc;
    if (!doc) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.diffDoc = doc;
    this.diff = diffItems(this.fromItems, extractItems(doc));
    this.words.clear();
    if (announce) this.fire();
  }

  /** Your copy changed: compare again once the edits pause. */
  noteEdit(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.recompute(), RECOMPUTE_MS);
  }

  formattingShown(): boolean {
    return this.showFormat;
  }
  setFormattingShown(on: boolean): void {
    if (this.showFormat === on) return;
    this.showFormat = on;
    this.fire();
  }

  /** The changes on show: not dismissed, and formatting-only ones only
   *  when asked for. In document order of your copy where they have a
   *  place in it, canon order otherwise. */
  visible(): DownfileChange[] {
    return this.current().changes.filter(
      (c) => !this.dismissed.has(c.key) && (c.kind !== 'format' || this.showFormat),
    );
  }

  counts(): Record<DownfileChangeKind, number> {
    const out: Record<DownfileChangeKind, number> = { added: 0, removed: 0, changed: 0, format: 0, moved: 0 };
    for (const c of this.visible()) out[c.kind]++;
    return out;
  }

  /** Words that differ in a changed pair (cached per comparison). */
  wordsFor(change: DownfileChange): WordDiff | null {
    if (change.kind !== 'changed') return null;
    const hit = this.words.get(change.key);
    if (hit) return hit;
    const f = this.diff.from[change.from[0]!]!;
    const t = this.diff.to[change.to[0]!]!;
    const d = wordDiff(wordsOf(this.fromDoc, f.pos, f.end), wordsOf(this.diffDoc, t.pos, t.end));
    this.words.set(change.key, d);
    return d;
  }

  /** Apply one change to your copy. False when it could not be applied. */
  accept(change: DownfileChange, mode: AcceptMode = 'replace'): boolean {
    const view = this.toView();
    if (!view) return false;
    const diff = this.current();
    const live = diff.changes.find((c) => c.key === change.key);
    if (!live) return false;
    const tr = acceptChange(view.state, this.fromDoc, diff, live, mode);
    if (!tr) return false;
    view.dispatch(tr);
    this.recompute();
    return true;
  }

  /** Hide a change for the rest of this comparison. */
  dismiss(change: DownfileChange): void {
    this.dismissed.add(change.key);
    this.fire();
  }

  /** Apply every visible change of the given kinds whose place in your
   *  copy (or, for canon-only content, in the canon) falls inside the
   *  given range of the canon. Returns how many were applied. */
  acceptAll(kinds: readonly DownfileChangeKind[] = BULK_KINDS, fromRange?: { from: number; to: number }): number {
    const allowed = new Set<DownfileChangeKind>(kinds.filter((k) => k !== 'removed'));
    let done = 0;
    const tried = new Set<string>();
    for (let guard = 0; guard < 5000; guard++) {
      const next = this.visible().find((c) => {
        if (!allowed.has(c.kind) || tried.has(c.key)) return false;
        if (!fromRange) return true;
        const at = this.diff.from[c.from[0]!]!.pos;
        return at >= fromRange.from && at < fromRange.to;
      });
      if (!next) break;
      tried.add(next.key);
      if (this.accept(next)) done++;
    }
    return done;
  }

  destroy(): void {
    if (this.timer) clearTimeout(this.timer);
    this.listeners.clear();
  }
}
