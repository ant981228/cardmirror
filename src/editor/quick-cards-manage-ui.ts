/**
 * Quick Cards — Manage window.
 *
 * Browse and edit the quick-card library (see
 * `reference-docs/SPEC-quick-cards.md`). It speaks the Inbox's design
 * language (pairing/inbox-modal.ts) — the same window, the same parts
 * in the same places — while keeping what is its own:
 *
 *   Left   Search (Find's matching) with a Filter button beside it; a
 *          sort menu; the list, each row with a tick-box and its own
 *          bin; a bulk bar that appears while rows are ticked.
 *   Right  The card's name as an editable heading with a Tags pop-up at
 *          its right; a line of source, date and tags; one toolbar
 *          (Save, Delete, Copy, Export); the card's content on a
 *          document page; notes.
 *
 * What is distinctive here, and kept: the content is EDITABLE, so a
 * card is a draft until **Save** (name, tags, content and note
 * together; leaving with unsaved changes asks first); the list can be
 * **sorted**; the library can be **imported and exported**; and a
 * card's name-plus-tags must be unique.
 *
 * Opens over everything via the `pmd-qc-manage-active` root class; the
 * editor stays mounted underneath. Live-updates from the store while
 * open (another window editing the library re-renders the list).
 */

import { attachNotesResize } from './notes-resize.js';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { Slice } from 'prosemirror-model';
import type { Node as PMNode } from 'prosemirror-model';
import { schema } from '../schema/index.js';
import { checkedSliceFromJSON, sliceJsonIsValid } from '../schema/slice-check.js';
import { getHost } from './host/index.js';
import {
  quickCardsStore,
  buildQuickCard,
  distinctTags,
  findDuplicate,
  normalizeTag,
  cleanQuickCardNote,
  QUICK_CARD_NOTE_MAX_LENGTH,
  type QuickCard,
} from './quick-cards-store.js';
import { setIcon } from './icons';
import { pushOverlay, popOverlay, isTopOverlay } from './overlay-stack.js';
import { alertDialog, confirmDialog } from './text-prompt.js';
import { isBackdropClick } from './backdrop-click.js';
import { showToast } from './toast.js';
import { serializeRangesForClipboard } from './clipboard-slice.js';
import { writeClipboardHtml, CLIPBOARD_BUSY_MESSAGE } from './clipboard-write.js';
import { findIn, searchKey, sliceContentText } from './pairing/inbox-search.js';
import { relTime } from './relative-time.js';
import { settings } from './settings.js';
import { readModePlugin, PMD_READ_MODE_TOGGLE } from './read-mode-plugin.js';
import { previewReadModeOn, setPreviewReadMode } from './card-preview-modal.js';
import { buildCardSendButtons, type CardSendButtons } from './card-send-buttons.js';
import { currentQuickCardContent } from './quick-card-link-io.js';
import { linkProblemMessage } from './quick-card-link.js';

type SortMode = 'updated' | 'name';

class QuickCardsManageUI {
  private root: HTMLDivElement | null = null;
  private listEl!: HTMLDivElement;
  private detailEl!: HTMLDivElement;
  private unsubscribe: (() => void) | null = null;

  private cards: QuickCard[] = [];
  private selectedId: string | null = null;
  private checked = new Set<string>();
  private sortMode: SortMode = 'updated';
  /** What is typed in the search box. */
  private filter = '';
  /** The Filter button's choices. */
  private filters: CardFilter = { tags: [] };
  private closePopup: (() => void) | null = null;

  // Detail draft + embedded editor. `renderSeq` guards the async
  // editor mount against re-entrant renders (Electron fires the store
  // subscription twice per mutation — optimistic + broadcast echo).
  private renderSeq = 0;
  private editor: EditorView | null = null;
  private draftName = '';
  private draftTags: string[] = [];
  private draftNote = '';
  private contentDirty = false;

  isOpen(): boolean {
    return !!this.root;
  }

  async open(opts: { selectId?: string } = {}): Promise<void> {
    if (this.root) {
      if (opts.selectId) this.select(opts.selectId);
      return;
    }
    this.cards = quickCardsStore.list();
    // Each opening starts clean, as the Inbox does: no search, no
    // filters, nothing ticked. (The sort order is a preference and stays.)
    this.filter = '';
    this.filters = { tags: [] };
    this.checked.clear();
    this.selectedId = opts.selectId ?? this.sortedFiltered()[0]?.id ?? null;

    this.root = document.createElement('div');
    this.root.className = 'pmd-qc-manage';
    this.root.innerHTML = `
      <div class="pmd-qc-manage-inner">
        <header class="pmd-qc-manage-header">
          <h1>Quick Cards</h1>
          <div class="pmd-qc-manage-header-actions"></div>
          <button type="button" class="pmd-bulk-close pmd-qc-manage-close" title="Close" aria-label="Close">×</button>
        </header>
        <div class="pmd-qc-manage-cols">
          <div class="pmd-qc-manage-list-pane pmd-inbox-list-col">
            <div class="pmd-qc-manage-listbar"></div>
            <div class="pmd-qc-manage-list" tabindex="0" role="listbox" aria-label="Quick cards"></div>
          </div>
          <div class="pmd-qc-manage-detail"></div>
        </div>
      </div>`;
    document.body.appendChild(this.root);
    document.documentElement.classList.add('pmd-qc-manage-active');

    this.listEl = this.root.querySelector('.pmd-qc-manage-list')!;
    this.detailEl = this.root.querySelector('.pmd-qc-manage-detail')!;
    this.root.querySelector('.pmd-qc-manage-close')!
      .addEventListener('click', () => void this.close());
    // A click on the dimmed backdrop closes, as in the Inbox (through
    // `close`, so unsaved changes to a card still ask first).
    this.root.addEventListener('click', (e) => {
      if (this.root && isBackdropClick(e, this.root)) void this.close();
    });
    // On `document` (capture) — not `this.root` — so Esc closes from
    // anywhere, including before the user has focused any control in
    // the overlay (focus is still on the doc underneath on open).
    this.overlayToken = pushOverlay();
    document.addEventListener('keydown', this.onKeyDown, true);

    this.renderHeaderActions();
    this.renderListBar();
    await this.renderAll();

    this.unsubscribe = quickCardsStore.subscribe((cards) => {
      const wasDirty = this.isDirty();
      this.cards = cards;
      const selectionGone =
        this.selectedId && !cards.some((c) => c.id === this.selectedId);
      if (selectionGone) {
        // The open card was deleted (here or in another window) — reset.
        this.selectedId = this.sortedFiltered()[0]?.id ?? null;
        this.renderList();
        void this.renderDetail();
        return;
      }
      this.renderList();
      // Preserve an in-progress edit: only rebuild the detail (which
      // tears down the embedded editor) when there's nothing unsaved.
      if (!wasDirty) void this.renderDetail();
    });
  }

  async close(): Promise<void> {
    if (!this.root) return;
    // In-DOM confirm — native window.confirm on Windows/Linux never returns
    // keyboard focus to the editor (untypeable-editor field-bug class).
    if (this.isDirty() && !(await confirmDialog('Discard unsaved changes to this quick card?'))) {
      return;
    }
    this.closePopup?.();
    document.querySelector('.pmd-qctags-popover')?.remove();
    this.unsubActiveTags?.();
    this.unsubActiveTags = null;
    this.sendButtons?.dispose();
    this.sendButtons = null;
    this.teardownEditor();
    this.unsubscribe?.();
    this.unsubscribe = null;
    document.removeEventListener('keydown', this.onKeyDown, true);
    if (this.overlayToken) popOverlay(this.overlayToken);
    this.root.remove();
    this.root = null;
    document.documentElement.classList.remove('pmd-qc-manage-active');
  }

  private overlayToken: symbol | null = null;

  private onKeyDown = (e: KeyboardEvent): void => {
    // Esc always closes the overlay (like the × button), even from
    // inside the embedded editor or a text field. Capture-phase (see
    // the listener registration) so it wins over the editor's keymap.
    if (e.key === 'Escape') {
      // Only the topmost overlay reacts, so a stacked dialog doesn't
      // collapse the whole stack on one Escape.
      if (this.overlayToken && !isTopOverlay(this.overlayToken)) return;
      e.preventDefault();
      e.stopPropagation();
      // A pop-up first; then the window.
      const activeTagsPopup = document.querySelector('.pmd-qctags-popover');
      if (activeTagsPopup) activeTagsPopup.remove();
      else if (this.closePopup) this.closePopup();
      else void this.close();
    }
  };

  // ── Data shaping ──────────────────────────────────────────────────

  /** The cards the list shows, in order, each with the text around a
   *  search match when the row would not otherwise show why it matched.
   *
   *  Searching uses Find's matching (any dash for a hyphen, `...` for
   *  an ellipsis, quotes, case) and ranks as the Inbox does: the name
   *  first, then tags, then content (a heading, a cite, the body), then
   *  the note. Not searching, the sort menu decides the order. */
  private shown(): Array<{ card: QuickCard; snippet: CardSnippet }> {
    const wantTags = new Set(this.filters.tags.map(normalizeTag));
    const pool = this.cards.filter((c) => {
      if (wantTags.size > 0 && !c.tagsLower.some((t) => wantTags.has(t))) return false;
      return true;
    });
    const cmp: Record<SortMode, (a: QuickCard, b: QuickCard) => number> = {
      updated: (a, b) => b.updatedAt - a.updatedAt,
      name: (a, b) => a.nameLower.localeCompare(b.nameLower),
    };
    const query = searchKey(this.filter.trim());
    if (!query) return [...pool].sort(cmp[this.sortMode]).map((card) => ({ card, snippet: null }));
    const hits: Array<{ card: QuickCard; rank: number; snippet: CardSnippet }> = [];
    for (const card of pool) {
      const content = sliceContentText(card.contentJson);
      const fields: Array<[string[], boolean]> = [
        [[card.name], false],
        [card.tags, false],
        [content.headings, true],
        [content.cites, true],
        [content.body, true],
        [[card.note ?? ''], true],
      ];
      for (let rank = 0; rank < fields.length; rank++) {
        const [texts, showSnippet] = fields[rank]!;
        const found = findIn(texts, query);
        if (found === undefined) continue;
        hits.push({ card, rank, snippet: showSnippet ? found : null });
        break;
      }
    }
    return hits
      .sort((a, b) => a.rank - b.rank || cmp[this.sortMode](a.card, b.card))
      .map(({ card, snippet }) => ({ card, snippet }));
  }

  private sortedFiltered(): QuickCard[] {
    return this.shown().map((row) => row.card);
  }

  private filterCount(): number {
    return this.filters.tags.length > 0 ? 1 : 0;
  }

  // ── Rendering ─────────────────────────────────────────────────────

  private renderHeaderActions(): void {
    const host = this.root!.querySelector('.pmd-qc-manage-header-actions')!;
    host.innerHTML = '';
    // A quick card that points at a header in a file (quick-card-link.ts).
    const fromFileBtn = button('Add from file…', () => {
      void import('./index.js').then((m) => m.runAddQuickCardFromFile());
    });
    fromFileBtn.title = 'Make a quick card that points at a header in a file: using it inserts whatever is under that header at the time';
    host.append(fromFileBtn);
    // Active tags: which quick cards the SEARCH PALETTE offers. The same
    // setting, and the same picker, as Tab on an empty palette. (Not a
    // filter on this window's list — that is the Filter button's.)
    const activeBtn = button('', () => {
      void import('./quick-card-search-ui.js').then((m) => m.openQuickCardTagPicker(activeBtn));
    });
    activeBtn.classList.add('pmd-qc-manage-active-tags');
    activeBtn.title = 'This controls which quick cards appear in search results';
    const labelActive = (): void => {
      const n = settings.get('quickCardActiveTags').length;
      activeBtn.textContent = n > 0 ? `Active tags: ${n}` : 'Active tags: all';
    };
    labelActive();
    this.unsubActiveTags?.();
    this.unsubActiveTags = settings.subscribe(labelActive);
    host.append(activeBtn);
    const importBtn = button('Import…', () => void this.doImport());
    const exportAllBtn = button('Export all', () => void this.doExport(this.cards));
    host.append(importBtn, exportAllBtn);
  }

  private renderListBar(): void {
    const bar = this.root!.querySelector('.pmd-qc-manage-listbar')!;
    bar.innerHTML = '';

    // Search, with the Filter button on the same row (as in the Inbox).
    const searchRow = document.createElement('div');
    searchRow.className = 'pmd-inbox-search-row';
    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'pmd-inbox-search pmd-qc-manage-filter';
    search.placeholder = 'Search quick cards';
    search.spellcheck = false;
    search.autocomplete = 'off';
    search.setAttribute('aria-label', 'Search quick cards');
    search.value = this.filter;
    search.addEventListener('input', () => {
      this.filter = search.value;
      this.renderList();
    });
    search.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown') return;
      e.preventDefault();
      this.listEl.focus();
    });
    const filterBtn = toolButton('pmd-inbox-filter-btn pmd-qc-manage-filter-btn', 'filter', 'Filter');
    filterBtn.el.setAttribute('aria-haspopup', 'true');
    filterBtn.el.addEventListener('click', () => {
      if (this.closePopup) this.closePopup();
      else this.openFilterPopup(filterBtn.el);
    });
    searchRow.append(search, filterBtn.el);
    bar.appendChild(searchRow);

    // Sort: this window's own. Under the search row, where the Inbox has
    // its tabs.
    const sortRow = document.createElement('div');
    sortRow.className = 'pmd-qc-manage-sortbar';
    const sort = document.createElement('select');
    sort.className = 'pmd-qc-manage-sort';
    sort.setAttribute('aria-label', 'Sort quick cards');
    for (const [val, label] of [
      ['updated', 'Recently updated'],
      ['name', 'Name'],
    ] as const) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = label;
      if (val === this.sortMode) opt.selected = true;
      sort.appendChild(opt);
    }
    sort.addEventListener('change', () => {
      this.sortMode = sort.value as SortMode;
      this.renderList();
    });
    const count = document.createElement('span');
    count.className = 'pmd-qc-manage-count';
    sortRow.append(sort, count);
    bar.appendChild(sortRow);

    // Bulk bar (shown only while rows are ticked).
    const bulk = document.createElement('div');
    bulk.className = 'pmd-inbox-bulk pmd-qc-manage-bulk';
    bar.appendChild(bulk);
    this.renderBulkBar(bulk);

    // Up / Down in the list move through the cards.
    this.listEl.onkeydown = (e): void => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const rows = this.sortedFiltered();
      if (rows.length === 0) return;
      const at = rows.findIndex((c) => c.id === this.selectedId);
      const next = rows[Math.max(0, Math.min(rows.length - 1, (at < 0 ? 0 : at) + (e.key === 'ArrowDown' ? 1 : -1)))]!;
      void this.select(next.id);
    };
  }

  /** The Filter pop-up: by tag. Ticks apply at once. (The Inbox also
   *  filters by sender and by when a message arrived; a quick card has
   *  neither, and the sort menu already orders by date.) */
  private openFilterPopup(anchor: HTMLElement): void {
    this.closePopup?.();
    const el = document.createElement('div');
    el.className = 'pmd-inbox-filter-popup';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Filter quick cards');
    const group = (title: string): HTMLElement => {
      const head = document.createElement('div');
      head.className = 'pmd-inbox-filter-title';
      head.textContent = title;
      el.appendChild(head);
      const box = document.createElement('div');
      el.appendChild(box);
      return box;
    };
    const option = (host: HTMLElement, type: 'checkbox' | 'radio', label: string, checked: boolean, onChange: (on: boolean) => void): void => {
      const row = document.createElement('label');
      row.className = 'pmd-inbox-tag-row';
      const box = document.createElement('input');
      box.type = type;
      box.checked = checked;
      box.addEventListener('change', () => onChange(box.checked));
      const name = document.createElement('span');
      name.textContent = label;
      row.append(box, name);
      host.appendChild(row);
    };
    const none = (host: HTMLElement, text: string): void => {
      const empty = document.createElement('div');
      empty.className = 'pmd-inbox-tag-empty';
      empty.textContent = text;
      host.appendChild(empty);
    };
    const toggleIn = (list: string[], value: string, on: boolean): string[] =>
      on ? [...list.filter((v) => v !== value), value] : list.filter((v) => v !== value);

    const tagsBox = group('Tagged');
    const tags = distinctTags(this.cards);
    if (tags.length === 0) none(tagsBox, 'No tags yet.');
    for (const tag of tags) {
      option(tagsBox, 'checkbox', tag, this.filters.tags.some((t) => normalizeTag(t) === normalizeTag(tag)), (on) => {
        this.filters = { ...this.filters, tags: toggleIn(this.filters.tags, tag, on) };
        this.renderList();
      });
    }
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'pmd-inbox-filter-clear';
    clear.textContent = 'Clear filters';
    clear.addEventListener('click', () => {
      this.filters = { tags: [] };
      this.renderList();
      this.closePopup?.();
    });
    el.appendChild(clear);
    this.showPopup(el, anchor, this.root!.querySelector<HTMLElement>('.pmd-qc-manage-list-pane')!);
  }

  /** Put a pop-up in `host`, closing on a click elsewhere (Esc is
   *  handled by the window's key handler). */
  private showPopup(el: HTMLElement, anchor: HTMLElement, host: HTMLElement): void {
    const onDocDown = (e: PointerEvent): void => {
      const t = e.target as Node | null;
      if (t && (el.contains(t) || anchor.contains(t))) return;
      this.closePopup?.();
    };
    document.addEventListener('pointerdown', onDocDown, true);
    this.closePopup = (): void => {
      this.closePopup = null;
      document.removeEventListener('pointerdown', onDocDown, true);
      el.remove();
      anchor.removeAttribute('aria-expanded');
    };
    host.appendChild(el);
    anchor.setAttribute('aria-expanded', 'true');
  }

  private renderBulkBar(bulk?: HTMLElement): void {
    const el = bulk ?? this.root?.querySelector<HTMLElement>('.pmd-qc-manage-bulk');
    if (!el) return;
    el.innerHTML = '';
    const n = this.checked.size;
    el.hidden = n === 0;
    if (n === 0) return;
    const count = document.createElement('span');
    count.className = 'pmd-inbox-bulk-count pmd-qc-manage-bulk-count';
    count.textContent = `${n} selected`;
    const exportBtn = toolButton('pmd-qc-manage-bulk-export', 'download', 'Export');
    exportBtn.el.addEventListener('click', () => void this.doExport(this.cards.filter((c) => this.checked.has(c.id))));
    const deleteBtn = toolButton('pmd-inbox-bulk-delete pmd-qc-manage-bulk-delete', 'trash', 'Delete');
    deleteBtn.el.addEventListener('click', () => {
      // Several at once, and for good: ask first.
      void confirmDialog(`Delete ${n} quick card${n === 1 ? '' : 's'}? This cannot be undone.`, { okLabel: 'Delete' }).then((ok) => {
        if (ok) void this.deleteChecked();
      });
    });
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'pmd-inbox-bulk-clear';
    clear.textContent = 'Clear';
    clear.title = 'Untick every card';
    clear.addEventListener('click', () => {
      this.checked.clear();
      this.renderList();
    });
    el.append(count, exportBtn.el, deleteBtn.el, clear);
  }

  private async renderAll(): Promise<void> {
    this.renderList();
    await this.renderDetail();
  }

  private renderList(): void {
    const rows = this.shown();
    // Only a listed card can be ticked: one a search or filter hides is
    // unticked, so a bulk action never reaches something out of sight.
    const listed = new Set(rows.map((r) => r.card.id));
    for (const id of [...this.checked]) if (!listed.has(id)) this.checked.delete(id);
    const root = this.root;
    if (root) {
      const count = root.querySelector<HTMLElement>('.pmd-qc-manage-count');
      if (count) count.textContent = `${rows.length} card${rows.length === 1 ? '' : 's'}`;
      const filterBtn = root.querySelector<HTMLElement>('.pmd-qc-manage-filter-btn');
      if (filterBtn) {
        const n = this.filterCount();
        filterBtn.lastElementChild!.textContent = n > 0 ? `Filter ${n}` : 'Filter';
        filterBtn.classList.toggle('pmd-inbox-filter-on', n > 0);
        filterBtn.title = n > 0 ? 'Filters are on: click to change or clear them' : 'Filter by tag';
      }
    }
    this.listEl.innerHTML = '';
    if (rows.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'pmd-qc-manage-empty';
      const q = this.filter.trim();
      empty.textContent =
        this.cards.length === 0
          ? 'No quick cards yet. Select text in a document and use Add Quick Card.'
          : q
            ? `No quick cards match “${q}”${this.filterCount() > 0 ? ' with these filters' : ''}.`
            : 'No quick cards match these filters.';
      this.listEl.appendChild(empty);
      this.renderBulkBar();
      return;
    }
    for (const { card, snippet } of rows) {
      this.listEl.appendChild(this.renderRow(card, snippet));
    }
    this.renderBulkBar();
  }

  private renderRow(card: QuickCard, snippet: CardSnippet): HTMLElement {
    const row = document.createElement('div');
    row.className = 'pmd-receive-row pmd-inbox-row pmd-qc-manage-row';
    row.setAttribute('role', 'option');
    row.dataset['id'] = card.id;
    const active = card.id === this.selectedId;
    row.classList.toggle('pmd-inbox-row-selected', active);
    row.classList.toggle('pmd-qc-manage-row-active', active);
    row.setAttribute('aria-selected', active ? 'true' : 'false');

    // Tick-box, in a generous target, at the row's left.
    const lead = document.createElement('span');
    lead.className = 'pmd-inbox-row-lead pmd-qc-manage-row-lead';
    const hit = document.createElement('label');
    hit.className = 'pmd-inbox-row-tick-hit';
    hit.addEventListener('click', (e) => e.stopPropagation()); // not a click on the row
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.className = 'pmd-inbox-row-tick pmd-qc-manage-row-check';
    check.checked = this.checked.has(card.id);
    check.setAttribute('aria-label', 'Select this card');
    check.addEventListener('change', () => {
      if (check.checked) this.checked.add(card.id);
      else this.checked.delete(card.id);
      this.renderBulkBar();
    });
    hit.appendChild(check);
    lead.appendChild(hit);
    row.appendChild(lead);

    const main = document.createElement('span');
    main.className = 'pmd-receive-row-main pmd-qc-manage-row-main';
    const name = document.createElement('span');
    name.className = 'pmd-receive-row-subject pmd-qc-manage-row-name';
    name.textContent = card.name;
    main.appendChild(name);
    const meta = document.createElement('span');
    meta.className = 'pmd-receive-row-meta pmd-qc-manage-row-meta';
    // When it was last changed. (A card's source is not shown anywhere
    // in this window.)
    meta.textContent = relTime(card.updatedAt);
    main.appendChild(meta);
    if (snippet) {
      const line = document.createElement('span');
      line.className = 'pmd-inbox-row-snippet';
      const mark = document.createElement('mark');
      mark.className = 'pmd-nav-search-match';
      mark.textContent = snippet.match;
      line.append(snippet.before, mark, snippet.after);
      main.appendChild(line);
    }
    if (card.tags.length > 0) {
      const chips = document.createElement('span');
      chips.className = 'pmd-inbox-tag-chips pmd-inbox-row-tags pmd-qc-manage-row-tags';
      for (const tag of card.tags) chips.appendChild(tagChip(tag));
      main.appendChild(chips);
    }
    row.appendChild(main);
    if (card.link) {
      const flag = document.createElement('span');
      flag.className = 'pmd-inbox-row-note pmd-qc-manage-row-linked';
      flag.title = `From a file: “${card.link.headingText}” in ${card.link.fileName}`;
      setIcon(flag, 'link', { label: 'From a file' });
      row.appendChild(flag);
    }
    if (card.note) {
      const flag = document.createElement('span');
      flag.className = 'pmd-inbox-row-note';
      flag.title = 'Has a note';
      setIcon(flag, 'note', { label: 'Has a note' });
      row.appendChild(flag);
    }
    // The row's own bin: this card alone, whatever is ticked.
    const actions = document.createElement('span');
    actions.className = 'pmd-inbox-row-actions';
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'pmd-dropzone-row-delete pmd-receive-row-trash';
    del.title = 'Delete';
    del.setAttribute('aria-label', 'Delete');
    setIcon(del, 'trash');
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.confirmDelete(card);
    });
    actions.appendChild(del);
    row.appendChild(actions);

    row.addEventListener('click', () => void this.select(card.id));
    return row;
  }

  /** Delete one card after asking (a quick card is a kept thing; the
   *  Inbox's bin does not ask, this one does). */
  private async confirmDelete(card: QuickCard): Promise<void> {
    if (!(await confirmDialog(`Delete the quick card “${card.name}”? This cannot be undone.`, { okLabel: 'Delete' }))) return;
    await this.deleteCard(card);
  }

  private async select(id: string): Promise<void> {
    if (id === this.selectedId) return;
    if (this.isDirty() && !(await confirmDialog('Discard unsaved changes to this quick card?'))) {
      return;
    }
    this.selectedId = id;
    this.renderList();
    void this.renderDetail();
    this.listEl.querySelector<HTMLElement>('.pmd-qc-manage-row-active')?.scrollIntoView?.({ block: 'nearest' });
  }

  /** Called on every edit to the open card: the Save button shows
   *  whether there is anything to save. */
  private unsubActiveTags: (() => void) | null = null;
  private linkNotice: HTMLElement | null = null;
  private refreshDirty: () => void = () => {};
  private applyReadMode: (on: boolean) => void = () => {};
  private sendButtons: CardSendButtons | null = null;

  private async renderDetail(): Promise<void> {
    const seq = ++this.renderSeq;
    this.closePopup?.();
    this.teardownEditor();
    this.detailEl.innerHTML = '';
    this.refreshDirty = () => {};
    const card = this.cards.find((c) => c.id === this.selectedId);
    if (!card) {
      const empty = document.createElement('p');
      empty.className = 'pmd-qc-manage-empty';
      empty.textContent = this.cards.length === 0 ? 'No quick cards yet.' : 'Select a quick card to edit.';
      this.detailEl.appendChild(empty);
      return;
    }

    this.draftName = card.name;
    this.draftTags = [...card.tags];
    this.draftNote = card.note ?? '';
    this.contentDirty = false;

    // ── Heading: the name (editable, wrapping) with Tags at its right;
    //    then the source, the date and the tags. ──
    const head = document.createElement('div');
    head.className = 'pmd-inbox-detail-head pmd-qc-manage-head';
    const nameRow = document.createElement('div');
    nameRow.className = 'pmd-inbox-subject-row';
    const nameInput = document.createElement('textarea');
    nameInput.rows = 1;
    nameInput.className = 'pmd-inbox-subject pmd-qc-manage-name';
    nameInput.placeholder = 'Name this quick card…';
    nameInput.title = 'The card\'s name: what you search for to insert it';
    nameInput.setAttribute('aria-label', 'Name');
    nameInput.value = card.name;
    const fitName = (): void => {
      nameInput.style.height = 'auto';
      const h = nameInput.scrollHeight;
      if (h > 0) nameInput.style.height = `${h}px`;
    };
    nameInput.addEventListener('input', () => {
      // One line of text: a pasted line break becomes a space.
      this.draftName = nameInput.value.replace(/\s+/g, ' ');
      fitName();
      this.refreshDirty();
    });
    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') e.preventDefault(); // a name has no lines
    });
    const tagsBtn = toolButton('pmd-inbox-tags-btn pmd-qc-manage-tags-btn', 'tag', 'Tags');
    tagsBtn.el.title = 'Tag this quick card';
    tagsBtn.el.setAttribute('aria-haspopup', 'true');
    nameRow.append(nameInput, tagsBtn.el);
    const meta = document.createElement('div');
    meta.className = 'pmd-inbox-detail-meta';
    const source = document.createElement('div');
    source.className = 'pmd-inbox-detail-sub';
    source.textContent = card.link
      ? `From “${card.link.headingText}” in ${card.link.fileName}`
      : `Updated ${relTime(card.updatedAt)}`;
    if (card.link) source.title = card.link.path;
    const chips = document.createElement('span');
    chips.className = 'pmd-inbox-tag-chips';
    meta.append(source, chips);
    head.append(nameRow, meta);
    this.detailEl.appendChild(head);

    const renderTags = (): void => {
      tagsBtn.label.textContent = this.draftTags.length > 0 ? `Tags ${this.draftTags.length}` : 'Tags';
      chips.replaceChildren(...this.draftTags.map(tagChip));
    };
    renderTags();
    tagsBtn.el.addEventListener('click', () => {
      if (this.closePopup) this.closePopup();
      else this.openTagPopup(tagsBtn.el, head, () => {
        renderTags();
        this.refreshDirty();
      });
    });

    // The page the content is edited on (created now: Read mode, in the
    // toolbar, switches its classes).
    const editorHost = document.createElement('div');
    editorHost.className = 'pmd-pane-editor pmd-recover-preview-editor pmd-qc-manage-editor-page';

    // ── Toolbar: everything you can do to this card. ──
    const toolbar = document.createElement('div');
    toolbar.className = 'pmd-inbox-toolbar pmd-qc-manage-toolbar';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', 'Quick card actions');
    const saveBtn = toolButton('pmd-qc-manage-save', 'save', 'Save');
    saveBtn.el.addEventListener('click', () => void this.saveCard(card));
    const deleteBtn = toolButton('pmd-inbox-remove pmd-qc-manage-delete', 'trash', 'Delete');
    deleteBtn.el.title = 'Delete this quick card for good';
    deleteBtn.el.addEventListener('click', () => void this.confirmDelete(card));
    const copyBtn = toolButton('pmd-qc-manage-copy', 'copy', 'Copy to clipboard');
    copyBtn.el.title = 'Copy the card; paste it wherever you like';
    copyBtn.el.addEventListener('click', () => {
      const view = this.editor;
      if (!view || copyBtn.el.disabled) return;
      copyBtn.el.disabled = true;
      const { html, text } = serializeRangesForClipboard(view, [{ from: 0, to: view.state.doc.content.size }]);
      void writeClipboardHtml(html, text).then((ok) => {
        copyBtn.el.disabled = false;
        showToast(ok ? 'Copied to the clipboard' : CLIPBOARD_BUSY_MESSAGE);
      });
    });
    const exportBtn = toolButton('pmd-qc-manage-export-one', 'download', 'Export');
    exportBtn.el.title = 'Save this quick card to a file';
    exportBtn.el.addEventListener('click', () => void this.doExport([card]));
    // A card from a file: open that file (its content is edited there).
    const openFileBtn = toolButton('pmd-qc-manage-open-file', 'open', 'Open file');
    openFileBtn.el.hidden = !card.link;
    if (card.link) {
      const link = card.link;
      openFileBtn.el.title = `Open ${link.fileName}, where this card's content is kept`;
      openFileBtn.el.addEventListener('click', () => {
        void this.close().then(() => {
          if (!this.isOpen()) void import('./index.js').then((m) => m.openDocumentAtPath(link.path, link.fileName));
        });
      });
    }
    // A card from a file: cut it loose, so it keeps its own copy and is
    // edited here like any other quick card.
    const unlinkBtn = toolButton('pmd-qc-manage-unlink', 'link-broken', 'Unlink');
    unlinkBtn.el.hidden = !card.link;
    if (card.link) {
      unlinkBtn.el.title = `Stop reading this card from ${card.link.fileName} and edit it here instead`;
      unlinkBtn.el.addEventListener('click', () => void this.unlinkCard(card));
    }
    // Send the card AS SHOWN (unsaved edits included) to the speech
    // document / the dropzone shelf; each is live only while its
    // destination exists (card-send-buttons.ts).
    this.sendButtons?.dispose();
    const sendButtons = buildCardSendButtons(() => {
      const view = this.editor;
      if (!view) return null;
      try {
        return checkedSliceFromJSON(extractContent(view.state.doc).json);
      } catch {
        return null;
      }
    });
    this.sendButtons = sendButtons;
    // Read mode: the eye alone, last in the row, as in the Inbox. The
    // same switch as the Inbox's, so it stays as you left it.
    const readBtn = toolButton('pmd-card-preview-readmode pmd-inbox-tool-icon-only pmd-qc-manage-readmode', 'read-mode', '');
    readBtn.label.remove();
    readBtn.el.setAttribute('aria-label', 'Read mode');
    this.applyReadMode = (on: boolean): void => {
      editorHost.classList.toggle('pmd-read-mode', on);
      editorHost.classList.toggle('pmd-rm-no-emphasis-borders', on && settings.get('hideEmphasisBordersInReadMode'));
      editorHost.classList.toggle('pmd-rm-para-integrity', on && settings.get('readModeParagraphIntegrity'));
      editorHost.classList.toggle('pmd-rm-show-undertags', on && settings.get('readModeShowUndertags'));
      const view = this.editor;
      if (view && (readModePlugin.getState(view.state)?.on ?? false) !== on) {
        view.dispatch(view.state.tr.setMeta(PMD_READ_MODE_TOGGLE, on));
      }
      readBtn.el.setAttribute('aria-pressed', on ? 'true' : 'false');
      readBtn.el.title = on ? 'Show everything (read mode is on)' : 'Read mode: show only the marked text';
    };
    readBtn.el.addEventListener('click', () => {
      const on = readBtn.el.getAttribute('aria-pressed') !== 'true';
      setPreviewReadMode(on);
      this.applyReadMode(on);
    });
    const status = document.createElement('span');
    status.className = 'pmd-qc-manage-status';
    toolbar.append(saveBtn.el, deleteBtn.el, openFileBtn.el, unlinkBtn.el, copyBtn.el, exportBtn.el, sendButtons.speech, sendButtons.dropzone, readBtn.el, status);
    this.detailEl.appendChild(toolbar);
    this.refreshDirty = (): void => {
      const dirty = this.isDirty();
      saveBtn.el.classList.toggle('pmd-qc-manage-save-dirty', dirty);
      saveBtn.el.disabled = !dirty;
      saveBtn.el.title = dirty ? 'Save your changes to this quick card' : 'Nothing to save';
      status.textContent = dirty ? 'Unsaved changes' : '';
    };
    this.refreshDirty();

    // ── Content: the Inbox's document pane (the framed, scrolling page
    //    wearing the document stylesheet), editable, with no outline. ──
    const editorPane = document.createElement('div');
    editorPane.className = 'pmd-qc-manage-editor pmd-recover-preview-pane pmd-inbox-pane';
    const editorWrap = document.createElement('div');
    editorWrap.className = 'pmd-recover-preview-wrap';
    const editorScroll = document.createElement('div');
    editorScroll.className = 'pmd-recover-preview-scroll';
    editorScroll.appendChild(editorHost);
    editorWrap.appendChild(editorScroll);
    editorPane.appendChild(editorWrap);
    // A click in the empty space below the card still lands in it.
    editorScroll.addEventListener('mousedown', (e) => {
      if (e.target !== editorScroll && e.target !== editorHost) return;
      e.preventDefault();
      this.editor?.focus();
    });
    this.linkNotice = null;
    if (card.link) {
      // What this card is, and why its content cannot be edited here.
      const notice = document.createElement('div');
      notice.className = 'pmd-qc-manage-link-notice';
      notice.textContent = `This quick card is read from “${card.link.headingText}” in ${card.link.fileName} each time you use it. To change its content, edit the file.`;
      this.linkNotice = notice;
      this.detailEl.appendChild(notice);
      editorPane.classList.add('pmd-qc-manage-editor-linked');
    }
    this.detailEl.appendChild(editorPane);

    // ── Notes: the user's own, about the card. Part of the draft. ──
    const notesWrap = document.createElement('div');
    notesWrap.className = 'pmd-inbox-notes pmd-qc-manage-field-notes';
    const notesLabel = document.createElement('label');
    notesLabel.className = 'pmd-inbox-notes-label';
    notesLabel.textContent = 'Notes';
    const notesHint = document.createElement('span');
    notesHint.className = 'pmd-inbox-notes-hint';
    notesHint.textContent = 'Only you see these. Not inserted with the card.';
    notesLabel.appendChild(notesHint);
    const notesInput = document.createElement('textarea');
    notesInput.className = 'pmd-inbox-notes-input pmd-qc-manage-notes';
    notesInput.rows = 3;
    notesInput.maxLength = QUICK_CARD_NOTE_MAX_LENGTH;
    notesInput.placeholder = 'Write a note about this card…';
    notesInput.setAttribute('aria-label', 'Notes about this card');
    notesInput.value = this.draftNote;
    notesInput.addEventListener('input', () => {
      this.draftNote = notesInput.value;
      this.refreshDirty();
    });
    notesWrap.append(notesLabel, notesInput);
    // The box grows upward, so its resize grip is at the top-right.
    attachNotesResize(notesLabel, notesInput, 'pmd-qc-notes-height');
    this.detailEl.appendChild(notesWrap);

    fitName();
    await this.mountEditor(editorHost, card, seq);
    // The editor exists now: put it in the remembered Read mode.
    if (seq === this.renderSeq) this.applyReadMode(previewReadModeOn());
  }

  /** The Tags pop-up (the Inbox's): every tag in the library as a
   *  tick-list; typing narrows it, and offers to create what is typed
   *  when it is not a tag yet. Ticks change the DRAFT — saved by Save. */
  private openTagPopup(anchor: HTMLElement, host: HTMLElement, onChange: () => void): void {
    this.closePopup?.();
    const el = document.createElement('div');
    el.className = 'pmd-inbox-tag-popup';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Tags');
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'pmd-inbox-tag-input';
    input.placeholder = 'Find or create a tag…';
    input.setAttribute('aria-label', 'Find or create a tag');
    const listBox = document.createElement('div');
    listBox.className = 'pmd-inbox-tag-list';
    el.append(input, listBox);
    const has = (tag: string): boolean => this.draftTags.some((t) => normalizeTag(t) === normalizeTag(tag));
    const toggle = (tag: string): void => {
      this.draftTags = has(tag)
        ? this.draftTags.filter((t) => normalizeTag(t) !== normalizeTag(tag))
        : [...this.draftTags, tag];
      onChange();
      render();
    };
    /** Every tag in the library, plus this card's unsaved ones. */
    const all = (): string[] => {
      const seen = new Map<string, string>();
      for (const t of [...distinctTags(this.cards), ...this.draftTags]) {
        if (!seen.has(normalizeTag(t))) seen.set(normalizeTag(t), t);
      }
      return [...seen.values()].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    };
    const render = (): void => {
      const typed = input.value.replace(/\s+/g, ' ').trim().replace(/,+$/, '').trim();
      const q = normalizeTag(typed);
      const tags = all();
      listBox.replaceChildren();
      if (typed && !tags.some((t) => normalizeTag(t) === q)) {
        const create = document.createElement('button');
        create.type = 'button';
        create.className = 'pmd-inbox-tag-row pmd-inbox-tag-create';
        create.textContent = `Create “${typed}”`;
        create.addEventListener('click', () => {
          input.value = '';
          toggle(typed);
          input.focus();
        });
        listBox.appendChild(create);
      }
      for (const tag of tags.filter((t) => normalizeTag(t).includes(q))) {
        const row = document.createElement('label');
        row.className = 'pmd-inbox-tag-row';
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = has(tag);
        box.addEventListener('change', () => toggle(tag));
        const name = document.createElement('span');
        name.textContent = tag;
        row.append(box, name);
        listBox.appendChild(row);
      }
      if (listBox.childElementCount === 0) {
        const empty = document.createElement('div');
        empty.className = 'pmd-inbox-tag-empty';
        empty.textContent = 'No tags yet. Type one to create it.';
        listBox.appendChild(empty);
      }
    };
    input.addEventListener('input', render);
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const typed = input.value.replace(/\s+/g, ' ').trim().replace(/,+$/, '').trim();
      if (!typed) return;
      const exact = all().find((t) => normalizeTag(t) === normalizeTag(typed));
      input.value = '';
      toggle(exact ?? typed);
    });
    this.showPopup(el, anchor, host);
    render();
    input.focus();
  }

  private async mountEditor(host: HTMLElement, card: QuickCard, seq: number): Promise<void> {
    const { buildEditorPlugins } = await import('./index.js');
    // Guard: a newer render started (or the user navigated away) while
    // the dynamic import resolved — discard this stale mount.
    if (!this.root || seq !== this.renderSeq || this.selectedId !== card.id) return;
    // A card from a file shows what its header holds in the file NOW
    // (checked against the file first), read-only: it is edited there.
    let shown = card;
    if (card.link) {
      const out = await currentQuickCardContent(card);
      if (!this.root || seq !== this.renderSeq || this.selectedId !== card.id) return;
      if (out.refreshed) shown = out.refreshed;
      if (out.problem && this.linkNotice) {
        this.linkNotice.classList.add('pmd-qc-manage-link-notice-problem');
        this.linkNotice.textContent = `${linkProblemMessage(out.problem, card.link)} Showing the last copy, which may be out of date.`;
      }
    }
    const doc = docFromCard(shown);
    const state = EditorState.create({ doc, schema, plugins: buildEditorPlugins() });
    const self = this;
    const linked = !!card.link;
    const view: EditorView = new EditorView(host, {
      state,
      editable: () => !linked,
      dispatchTransaction(tx) {
        // Read-only for a card from a file (Read mode's own switch is
        // not a document change and still goes through).
        if (linked && tx.docChanged) return;
        const next = view.state.apply(tx);
        view.updateState(next);
        if (tx.docChanged) {
          self.contentDirty = true;
          self.refreshDirty();
        }
      },
    });
    this.editor = view;
  }

  private teardownEditor(): void {
    this.editor?.destroy();
    this.editor = null;
  }

  private isDirty(): boolean {
    const card = this.cards.find((c) => c.id === this.selectedId);
    if (!card) return false;
    if (this.contentDirty) return true;
    if (this.draftName !== card.name) return true;
    if (cleanQuickCardNote(this.draftNote) !== (card.note ?? '')) return true;
    return JSON.stringify(this.draftTags) !== JSON.stringify(card.tags);
  }

  // ── Mutations ─────────────────────────────────────────────────────

  /** Unlink a card from its file: it keeps the content the file has NOW
   *  (read fresh, so the copy it is left with is current) as its own,
   *  and from then on is edited here. The file is not touched. */
  private async unlinkCard(card: QuickCard): Promise<void> {
    const link = card.link;
    if (!link) return;
    // Read the file first, so the question can say what will be kept.
    const out = await currentQuickCardContent(card);
    const keeping = out.problem
      ? `${linkProblemMessage(out.problem, link)} The card will keep the last copy it has, which may be out of date.`
      : 'The card will keep the content the file has right now.';
    const ok = await confirmDialog(
      `Unlink “${card.name}” from “${link.headingText}” in ${link.fileName}?\n\n` +
        `${keeping} After that it no longer follows the file: you edit it here, and changes to the file do not reach it. ` +
        'The file itself is not changed. This cannot be undone.',
      { title: 'Unlink this quick card?', okLabel: 'Unlink' },
    );
    if (!ok || this.selectedId !== card.id) return;
    // The freshest copy: what was just read, else what the library holds.
    const latest = out.refreshed ?? quickCardsStore.list().find((c) => c.id === card.id) ?? card;
    // Unsaved name, tags and notes come along when they are valid.
    const draftName = this.draftName.trim();
    const name = draftName && !findDuplicate(this.cards, draftName, this.draftTags, card.id) ? draftName : latest.name;
    const unlinked = buildQuickCard({
      id: card.id,
      createdAt: card.createdAt,
      name,
      tags: name === draftName ? this.draftTags : latest.tags,
      contentJson: latest.contentJson,
      plainText: latest.textLower,
      sourceName: card.sourceName,
      note: this.draftNote,
      // no `link`: the card owns its content from here on
    });
    this.contentDirty = false;
    this.draftName = unlinked.name;
    this.draftTags = [...unlinked.tags];
    this.draftNote = unlinked.note ?? '';
    await quickCardsStore.upsert(unlinked);
    this.renderList();
    await this.renderDetail();
    showToast(`Unlinked “${unlinked.name}”. It now keeps its own copy.`);
  }

  private async saveCard(card: QuickCard): Promise<void> {
    const name = this.draftName.trim();
    if (!name) {
      void alertDialog('Give the quick card a name.');
      return;
    }
    const dup = findDuplicate(this.cards, name, this.draftTags, card.id);
    if (dup) {
      void alertDialog(
        this.draftTags.length
          ? `Another quick card named “${name}” with those tags already exists.`
          : `Another quick card named “${name}” (no tags) already exists.`,
      );
      return;
    }
    // A card from a file keeps the copy last read from the file (the
    // page here is read-only); Save stores its name, tags and note.
    const latest = this.cards.find((c) => c.id === card.id) ?? card;
    const { json, plainText } =
      this.editor && !card.link
        ? extractContent(this.editor.state.doc)
        : { json: latest.contentJson, plainText: latest.textLower };
    const updated = buildQuickCard({
      id: card.id,
      createdAt: card.createdAt,
      name,
      tags: this.draftTags,
      contentJson: json,
      plainText,
      sourceName: card.sourceName,
      note: this.draftNote,
      link: latest.link,
    });
    await quickCardsStore.upsert(updated);
    this.contentDirty = false;
    this.draftName = updated.name;
    this.draftTags = [...updated.tags];
    this.draftNote = updated.note ?? '';
    this.refreshDirty();
  }

  private async deleteCard(card: QuickCard): Promise<void> {
    // Confirmation is the Delete button's two-click arm (see confirmButton).
    this.contentDirty = false; // skip the dirty guard during re-render
    this.draftName = card.name;
    this.draftTags = [...card.tags];
    this.draftNote = card.note ?? '';
    await quickCardsStore.remove(card.id);
    this.checked.delete(card.id);
  }

  private async deleteChecked(): Promise<void> {
    const n = this.checked.size;
    if (n === 0) return;
    // Confirmation is the Delete button's two-click arm (see confirmButton).
    const ids = [...this.checked];
    this.checked.clear();
    // Drop the dirty guard if the open card is among the deleted.
    if (this.selectedId && ids.includes(this.selectedId)) this.contentDirty = false;
    for (const id of ids) await quickCardsStore.remove(id);
  }

  // ── Export / Import (plain JSON via the host file pickers) ─────────

  private async doExport(cards: QuickCard[]): Promise<void> {
    if (cards.length === 0) {
      void alertDialog('No quick cards to export.');
      return;
    }
    const payload = JSON.stringify({ version: 1, cards }, null, 2);
    const bytes = new TextEncoder().encode(payload);
    await getHost().saveAs('quick-cards.json', bytes, {
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
  }

  private async doImport(): Promise<void> {
    const opened = await getHost().openFile({
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (!opened) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(opened.bytes));
    } catch {
      void alertDialog(`Couldn't read “${opened.name}” as JSON.`);
      return;
    }
    const incoming = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { cards?: unknown }).cards)
        ? (parsed as { cards: unknown[] }).cards
        : null;
    if (!incoming) {
      void alertDialog(`“${opened.name}” doesn't look like a quick-cards export.`);
      return;
    }
    // Import as NEW (fresh ids) so an import never overwrites an
    // existing card; rebuild via buildQuickCard to recompute keys.
    // Structural gate (audit tier 2): contentJson is arbitrary external
    // JSON, and the insert path splices closed nodes past ProseMirror's
    // frontier-only validation — refuse records whose slice doesn't
    // validate rather than persist a payload that would re-inject
    // invalid structure on every future use.
    const cards: QuickCard[] = [];
    let skippedInvalid = 0;
    for (const raw of incoming) {
      const r = raw as Partial<QuickCard>;
      if (typeof r.name !== 'string' || r.contentJson === undefined) continue;
      if (!sliceJsonIsValid(r.contentJson)) {
        skippedInvalid++;
        continue;
      }
      cards.push(
        buildQuickCard({
          name: r.name,
          tags: Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === 'string') : [],
          contentJson: r.contentJson,
          plainText: typeof r.textLower === 'string' ? r.textLower : '',
          sourceName: typeof r.sourceName === 'string' ? r.sourceName : '',
          // A card's note travels in an export and comes back on import.
          note: typeof r.note === 'string' ? r.note : undefined,
        }),
      );
    }
    if (cards.length === 0) {
      void alertDialog(
        skippedInvalid > 0
          ? `No importable quick cards — ${skippedInvalid} record${skippedInvalid === 1 ? ' was' : 's were'} skipped as structurally invalid.`
          : 'No importable quick cards found in that file.',
      );
      return;
    }
    await quickCardsStore.importMany(cards);
    void alertDialog(
      `Imported ${cards.length} quick card${cards.length === 1 ? '' : 's'}.` +
        (skippedInvalid > 0
          ? ` Skipped ${skippedInvalid} structurally invalid record${skippedInvalid === 1 ? '' : 's'}.`
          : ''),
    );
  }
}

// ── Module helpers ───────────────────────────────────────────────────

/** The Filter button's choices (see `shown`). */
interface CardFilter {
  /** A card needs at least one of these; empty = any. */
  tags: string[];
}
/** The text around a search match, for a row. */
type CardSnippet = { before: string; match: string; after: string } | null;

/** An icon-and-word button, as in the Inbox's toolbars. */
function toolButton(cls: string, iconName: Parameters<typeof setIcon>[1], label: string): { el: HTMLButtonElement; label: HTMLElement } {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = `pmd-inbox-tool ${cls}`;
  const icon = document.createElement('span');
  icon.className = 'pmd-inbox-tool-icon';
  setIcon(icon, iconName);
  const text = document.createElement('span');
  text.textContent = label;
  el.append(icon, text);
  return { el, label: text };
}

function tagChip(tag: string): HTMLElement {
  const chip = document.createElement('span');
  chip.className = 'pmd-inbox-tag-chip';
  chip.textContent = tag;
  return chip;
}

function button(label: string, onClick: () => void, extraClass = ''): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `pmd-qc-manage-btn ${extraClass}`.trim();
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}

/** A two-click confirm button: the first click arms it (label → "<label>?"),
 *  a second click within 3s runs `onConfirm`; otherwise it disarms. Mirrors the
 *  learn manager's two-click delete — avoids the native confirm(), which
 *  Electron disables. */
function confirmButton(
  label: string,
  onConfirm: () => void,
  extraClass = '',
): HTMLButtonElement {
  const b = button(label, () => {}, extraClass);
  let armed = false;
  let armTimer: number | null = null;
  const disarm = (): void => {
    armed = false;
    b.textContent = label;
    b.classList.remove('is-armed');
    if (armTimer !== null) {
      window.clearTimeout(armTimer);
      armTimer = null;
    }
  };
  b.addEventListener('click', () => {
    if (!armed) {
      armed = true;
      b.textContent = `${label}?`;
      b.classList.add('is-armed');
      armTimer = window.setTimeout(disarm, 3000);
      return;
    }
    disarm();
    onConfirm();
  });
  return b;
}

function field(label: string): HTMLLabelElement {
  const wrap = document.createElement('label');
  wrap.className = 'pmd-qc-manage-field';
  const span = document.createElement('span');
  span.className = 'pmd-qc-manage-field-label';
  span.textContent = label;
  wrap.appendChild(span);
  return wrap;
}

/** Build an editable doc seeded with a card's stored slice. Inserting
 *  the slice into an empty doc (replaceSelection) handles open/inline
 *  slices the way paste does, so any captured content is editable.
 *  A stored payload that fails validation (see slice-check.ts) yields
 *  a placeholder doc instead of an exception — the manage UI must
 *  keep working around one corrupt record. */
function docFromCard(card: QuickCard): PMNode {
  const empty = schema.topNodeType.createAndFill();
  let st = EditorState.create({ doc: empty ?? schema.topNodeType.create(), schema });
  try {
    const slice = checkedSliceFromJSON(card.contentJson);
    st = st.apply(st.tr.replaceSelection(slice));
    return st.doc;
  } catch {
    st = st.apply(
      st.tr.insertText("This quick card's stored content is invalid and can't be edited."),
    );
    return st.doc;
  }
}

/** Extract the edited content back to a slice JSON + plain-text key,
 *  trimming a single trailing empty paragraph the seed/edits may leave. */
function extractContent(doc: PMNode): { json: unknown; plainText: string } {
  let end = doc.content.size;
  const last = doc.lastChild;
  if (last && last.isTextblock && last.content.size === 0 && doc.childCount > 1) {
    end -= last.nodeSize;
  }
  const slice = doc.slice(0, end);
  return {
    json: slice.toJSON(),
    plainText: doc.textBetween(0, end, '\n', '\n'),
  };
}

export const quickCardsManageUI = new QuickCardsManageUI();
