/**
 * Inbox — everything you have been sent, in one window (the Receive
 * pill's "Inbox" button).
 *
 * The card preview (card-preview-modal.ts) shows ONE received card at
 * full size. This is that preview with a list beside it: every received
 * card and every session invite, newest first; click through them (or
 * use the arrow keys) and the right side shows the selected one — the
 * same read-only document view with its outline, Read mode and Copy —
 * plus a notes box. A note is the user's own, kept with the item on
 * this machine and never sent anywhere.
 *
 * A session invite has no document to preview: selecting one shows who
 * invited you to what, a Join / Watch button, and the same notes box.
 *
 * Selecting an item marks it read. The list follows the inbox live
 * (something arriving, or being removed elsewhere, shows up at once).
 */

import { normalizePairingCode } from './pairing-ids.js';
import { attachNotesResize } from '../notes-resize.js';
import type { EditorView } from 'prosemirror-view';
import type { Node as PMNode } from 'prosemirror-model';
import { popOverlay, pushOverlay } from '../overlay-stack.js';
import { isBackdropClick } from '../backdrop-click.js';
import { armDialogFocus, captureFocusForDialog, confirmDialog, installModalKeys } from '../text-prompt.js';
import { mountVersionPreview as mountDocPreview } from '../version-history.js';
import { readModePlugin, PMD_READ_MODE_TOGGLE } from '../read-mode-plugin.js';
import { serializeRangesForClipboard } from '../clipboard-slice.js';
import { writeClipboardHtml, CLIPBOARD_BUSY_MESSAGE } from '../clipboard-write.js';
import { showToast } from '../toast.js';
import { checkedSliceFromJSON } from '../../schema/slice-check.js';
import { buildCardSendButtons } from '../card-send-buttons.js';
import { settings } from '../settings.js';
import { setIcon } from '../icons';
import {
  CARD_PREVIEW_UNREADABLE_MESSAGE,
  copiedLabel,
  countCards,
  docFromSliceJson,
  previewReadModeOn,
  setPreviewReadMode,
} from '../card-preview-modal.js';
import { collabEnabled } from '../collab/collab-gate.js';
import { collabInviteJoiner } from '../collab/collab-hooks.js';
import { deletePrefetch } from '../collab/collab-store.js';
import { quickCardsStore } from '../quick-cards-store.js';
import { quickCardFromInboxItem } from './inbox-to-quick-card.js';
import { cleanSubject } from './send-subject.js';
import {
  cleanInboxNote,
  cleanInboxTag,
  inboxStore,
  INBOX_NOTE_MAX_LENGTH,
  INBOX_TAG_MAX_LENGTH,
  type InboxItem,
} from './inbox-store.js';
import { SUBJECT_MAX_LENGTH } from './send-subject.js';
import {
  applyInboxFilter,
  filterCount,
  filterIsActive,
  NO_FILTER,
  RECENCY_LABEL,
  searchInbox,
  type InboxFilter,
  type InboxSearchHit,
  type RecencyFilter,
} from './inbox-search.js';
import { parseRoomInvite } from './room-invite.js';
import { appendInviteRowContent, appendReceiveRowContent, inviteRowLabel } from './receive-row.js';

/** How long after the last keystroke a note is saved. */
const NOTE_SAVE_DELAY_MS = 500;

export interface InboxModalDeps {
  /** "sender · when" for an item, as the Receive pill writes it. */
  metaFor(item: InboxItem): string;
  /** The sender's name as the user knows them (their contact name for
   *  the code, else the sender's own display name). Search matches it,
   *  and the From filter lists it. */
  senderOf(item: InboxItem): string;
  /** Show a quick card in Manage Quick Cards (after the Inbox has
   *  closed). Absent = the "Make quick card" button is not offered. */
  openQuickCard?(id: string): void;
  /** The session invite chip's text. */
  sessionBadge: string;
}

export type InboxView = 'inbox' | 'archive';

// The preview's outline (the nav pane beside the card).
//  - Whether it is showing is remembered PER MESSAGE: it starts
//    collapsed, and a message whose outline you opened has it open the
//    next time you come to that message (this opening of the Inbox, a
//    later one, or after a restart).
//  - Its width is one setting for the whole Inbox.
const NAV_WIDTH_KEY = 'pmd-inbox-nav-width';
/** JSON array of the ids of messages whose outline is open. */
const NAV_OPEN_KEY = 'pmd-inbox-nav-open';
const NAV_WIDTH_DEFAULT = 240;
const NAV_WIDTH_MIN = 120;
const NAV_WIDTH_MAX = 600;
function readNavWidth(): number {
  try {
    const n = Number(localStorage.getItem(NAV_WIDTH_KEY));
    return Number.isFinite(n) && n > 0 ? Math.min(NAV_WIDTH_MAX, Math.max(NAV_WIDTH_MIN, n)) : NAV_WIDTH_DEFAULT;
  } catch {
    return NAV_WIDTH_DEFAULT;
  }
}
function readNavOpenIds(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(NAV_OPEN_KEY) ?? '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []);
  } catch {
    return new Set();
  }
}
function remember(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: lasts this opening only */
  }
}

let openInbox: { close(): void; select(id: string): void; show(view: InboxView): void; el: HTMLElement } | null = null;

/** Open the Inbox. `selectId` opens it ON that item (the Receive pill's
 *  Preview button); without it, on the newest. `showView` opens it on
 *  that tab (the Open Inbox / Open Archive commands). If the Inbox is
 *  already open, it just moves to that tab or item. */
export function openInboxModal(deps: InboxModalDeps, selectId?: string, showView?: InboxView): void {
  // Something else took its element out of the page: it is not open.
  if (openInbox && !openInbox.el.isConnected) openInbox.close();
  if (openInbox) {
    if (showView) openInbox.show(showView);
    if (selectId) openInbox.select(selectId);
    return;
  }

  const overlay = document.createElement('div');
  overlay.className = 'pmd-bulk-overlay pmd-card-preview-overlay';
  const dialog = document.createElement('div');
  dialog.className =
    'pmd-bulk-dialog pmd-recover-dialog pmd-recover-dialog-wide pmd-card-preview-dialog pmd-inbox-dialog';
  overlay.appendChild(dialog);

  const token = pushOverlay();
  const restoreFocus = captureFocusForDialog();
  let closed = false;
  let previewView: EditorView | null = null;
  let previewDoc: PMNode | null = null;
  let removeKeys: (() => void) | null = null;
  let selectedId: string | null = null;
  let noteTimer: number | null = null;
  /** Which of the two lists is showing (when not searching). */
  let view: InboxView = 'inbox';
  /** What is typed in the search box. Non-blank = searching: the list
   *  is then the matches from the inbox AND the Archive. */
  let query = '';
  /** The Filter button's choices; they narrow whatever is listed. */
  let filter: InboxFilter = { ...NO_FILTER };
  const searching = (): boolean => query.trim() !== '';
  /** Ids of the messages ticked in the list (for the bulk bar). Only
   *  messages currently listed can be ticked: one that drops out of the
   *  list (a search, a filter, another tab) is unticked, so a bulk
   *  action never touches something the user cannot see. */
  const ticked = new Set<string>();

  // ── Header ────────────────────────────────────────────────────────
  const header = document.createElement('header');
  header.className = 'pmd-bulk-header';
  const heading = document.createElement('div');
  heading.className = 'pmd-card-preview-heading';
  const h = document.createElement('h2');
  h.className = 'pmd-card-preview-title';
  h.textContent = 'Inbox';
  heading.appendChild(h);
  const countEl = document.createElement('span');
  countEl.className = 'pmd-card-preview-subtitle';
  heading.appendChild(countEl);
  header.appendChild(heading);
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'pmd-bulk-close';
  closeBtn.textContent = '×';
  closeBtn.title = 'Close';
  header.appendChild(closeBtn);
  dialog.appendChild(header);

  // ── Body: list | detail ───────────────────────────────────────────
  const body = document.createElement('div');
  body.className = 'pmd-bulk-body pmd-recover-body pmd-recover-body-wide pmd-inbox-body';
  // Left column: the Inbox / Archive switch over the list.
  const listCol = document.createElement('div');
  listCol.className = 'pmd-inbox-list-col';
  const tabs = document.createElement('div');
  tabs.className = 'pmd-inbox-tabs';
  tabs.setAttribute('role', 'tablist');
  const mkTab = (which: InboxView): HTMLButtonElement => {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'pmd-inbox-tab';
    tab.setAttribute('role', 'tab');
    tab.dataset['view'] = which;
    tab.addEventListener('click', () => setView(which));
    tabs.appendChild(tab);
    return tab;
  };
  const inboxTab = mkTab('inbox');
  const archiveTab = mkTab('archive');
  // Above the tabs: search, and the Filter button on the same row.
  const searchRow = document.createElement('div');
  searchRow.className = 'pmd-inbox-search-row';
  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'pmd-inbox-search';
  searchInput.placeholder = 'Search messages';
  searchInput.spellcheck = false;
  searchInput.autocomplete = 'off';
  searchInput.setAttribute('aria-label', 'Search messages');
  const filterBtn = document.createElement('button');
  filterBtn.type = 'button';
  filterBtn.className = 'pmd-inbox-tool pmd-inbox-filter-btn';
  filterBtn.setAttribute('aria-haspopup', 'true');
  const filterIcon = document.createElement('span');
  filterIcon.className = 'pmd-inbox-tool-icon';
  setIcon(filterIcon, 'filter');
  const filterLabel = document.createElement('span');
  filterBtn.append(filterIcon, filterLabel);
  searchRow.append(searchInput, filterBtn);
  const listEl = document.createElement('ul');
  listEl.className = 'pmd-inbox-list';
  listEl.setAttribute('role', 'listbox');
  listEl.setAttribute('aria-label', 'Received items');
  listEl.tabIndex = 0;
  const detail = document.createElement('div');
  detail.className = 'pmd-inbox-detail';
  const detailHead = document.createElement('div');
  detailHead.className = 'pmd-inbox-detail-head';
  // The subject, editable: this is how the user NAMES something they
  // received. It starts as whatever the sender put (often nothing) and
  // what is typed replaces it on this machine only.
  // A textarea, not an <input>: a long subject WRAPS onto as many lines
  // as it needs (an input can only scroll sideways). It is still one
  // line of text — Enter means "done", and a pasted line break becomes
  // a space when it is saved.
  const subjectInput = document.createElement('textarea');
  subjectInput.rows = 1;
  subjectInput.className = 'pmd-inbox-subject';
  subjectInput.placeholder = 'Add a name…';
  subjectInput.maxLength = SUBJECT_MAX_LENGTH;
  subjectInput.title = 'Name this item (only you see the change)';
  subjectInput.setAttribute('aria-label', 'Subject');
  const detailTitle = document.createElement('div');
  detailTitle.className = 'pmd-inbox-detail-title';
  const detailSub = document.createElement('div');
  detailSub.className = 'pmd-inbox-detail-sub';
  // Two lines: the subject on its own, then the card's name with who
  // sent it and when.
  const detailMeta = document.createElement('div');
  detailMeta.className = 'pmd-inbox-detail-meta';
  detailMeta.append(detailTitle, detailSub);
  // First line: the subject, with the Tags button at its right.
  const subjectRow = document.createElement('div');
  subjectRow.className = 'pmd-inbox-subject-row';
  const tagsBtn = document.createElement('button');
  tagsBtn.type = 'button';
  tagsBtn.className = 'pmd-inbox-tool pmd-inbox-tags-btn';
  tagsBtn.title = 'Tag this message';
  tagsBtn.setAttribute('aria-haspopup', 'true');
  const tagsBtnIcon = document.createElement('span');
  tagsBtnIcon.className = 'pmd-inbox-tool-icon';
  setIcon(tagsBtnIcon, 'tag');
  const tagsBtnLabel = document.createElement('span');
  tagsBtn.append(tagsBtnIcon, tagsBtnLabel);
  subjectRow.append(subjectInput, tagsBtn);
  // The message's tags, shown after who sent it and when.
  const tagChips = document.createElement('span');
  tagChips.className = 'pmd-inbox-tag-chips';
  detailMeta.appendChild(tagChips);
  detailHead.append(subjectRow, detailMeta);
  // The message's own toolbar: under the heading, above the message.
  const toolbar = document.createElement('div');
  toolbar.className = 'pmd-inbox-toolbar';
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', 'Message actions');
  const pane = document.createElement('div');
  pane.className = 'pmd-recover-preview-pane pmd-card-preview-pane pmd-inbox-pane';
  const notesWrap = document.createElement('div');
  notesWrap.className = 'pmd-inbox-notes';
  const notesLabel = document.createElement('label');
  notesLabel.className = 'pmd-inbox-notes-label';
  notesLabel.textContent = 'Notes';
  const notesHint = document.createElement('span');
  notesHint.className = 'pmd-inbox-notes-hint';
  notesHint.textContent = 'Only you see these. They are never sent to anyone else.';
  notesLabel.appendChild(notesHint);
  const notes = document.createElement('textarea');
  notes.className = 'pmd-inbox-notes-input';
  notes.rows = 3;
  notes.maxLength = INBOX_NOTE_MAX_LENGTH;
  notes.placeholder = 'Write a note about this…';
  notes.setAttribute('aria-label', 'Notes about this item');
  notesWrap.append(notesLabel, notes);
  // The box grows upward, so its resize grip is at the top-right.
  attachNotesResize(notesLabel, notes, 'pmd-inbox-notes-height');
  detail.append(detailHead, toolbar, pane, notesWrap);
  // The bar that appears at the top of the list while any message is
  // ticked: what to do with the ticked ones.
  const bulkBar = document.createElement('div');
  bulkBar.className = 'pmd-inbox-bulk';
  bulkBar.hidden = true;
  const bulkCount = document.createElement('span');
  bulkCount.className = 'pmd-inbox-bulk-count';
  const bulkButton = (cls: string, iconName: Parameters<typeof setIcon>[1], label: string): HTMLButtonElement => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `pmd-inbox-tool ${cls}`;
    const icon = document.createElement('span');
    icon.className = 'pmd-inbox-tool-icon';
    setIcon(icon, iconName);
    const text = document.createElement('span');
    text.textContent = label;
    btn.append(icon, text);
    return btn;
  };
  const bulkArchive = bulkButton('pmd-inbox-bulk-archive', 'archive', 'Archive');
  const bulkRestore = bulkButton('pmd-inbox-bulk-restore', 'reset', 'Move to inbox');
  const bulkDelete = bulkButton('pmd-inbox-bulk-delete', 'trash', 'Delete');
  const bulkClear = document.createElement('button');
  bulkClear.type = 'button';
  bulkClear.className = 'pmd-inbox-bulk-clear';
  bulkClear.textContent = 'Clear';
  bulkClear.title = 'Untick every message';
  bulkBar.append(bulkCount, bulkArchive, bulkRestore, bulkDelete, bulkClear);
  listCol.append(searchRow, tabs, bulkBar, listEl);
  body.append(listCol, detail);
  dialog.appendChild(body);

  // ── The message's toolbar ─────────────────────────────────────────
  // Everything you can do to the open message is here, under its
  // heading: Archive, Delete and Copy on the left, Read mode on the
  // right. (There is no bottom bar and no Close button: the × in the
  // corner and Esc close the Inbox.)
  // Archive and Delete live in two places, both on the message:
  // as icon buttons on each row of the list (as in the Receive pill),
  // and — icon plus word — in the toolbar under the heading.
  /** An icon + label toolbar button. */
  const toolButton = (cls: string, iconName: Parameters<typeof setIcon>[1]): { el: HTMLButtonElement; label: HTMLElement; icon: HTMLElement } => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `pmd-inbox-tool ${cls}`;
    const icon = document.createElement('span');
    icon.className = 'pmd-inbox-tool-icon';
    setIcon(icon, iconName);
    const label = document.createElement('span');
    el.append(icon, label);
    return { el, label, icon };
  };
  const archiveTool = toolButton('pmd-inbox-archive', 'archive');
  const archiveBtn = archiveTool.el;
  const removeTool = toolButton('pmd-inbox-remove', 'trash');
  removeTool.label.textContent = 'Delete';
  const removeBtn = removeTool.el;
  removeBtn.title = 'Delete this item for good';
  const copyTool = toolButton('pmd-card-preview-copy', 'copy');
  copyTool.label.textContent = 'Copy to clipboard';
  const copyBtn = copyTool.el;
  copyBtn.title = 'Copy these cards; paste them wherever you like';
  // Make quick card: the message becomes a quick card (its subject the
  // name, its tags and note carried over), and Manage Quick Cards opens
  // on it in place of the Inbox.
  const quickTool = toolButton('pmd-inbox-make-quick-card', 'add');
  quickTool.label.textContent = 'Make quick card';
  const quickBtn = quickTool.el;
  quickBtn.title = 'Save this message as a quick card and open it in Manage Quick Cards';
  // Send the card to the speech document / the dropzone shelf (each
  // live only while its destination exists: card-send-buttons.ts).
  const sendButtons = buildCardSendButtons(() => {
    const item = selected();
    if (!item || parseRoomInvite(item)) return null;
    try {
      return checkedSliceFromJSON(item.sliceJson);
    } catch {
      showToast(CARD_PREVIEW_UNREADABLE_MESSAGE);
      return null;
    }
  });
  // Block sender: adds the sender's code to the blocked list (Settings →
  // Collaboration → Blocked senders, where it can be undone). Their
  // messages are hidden, not deleted.
  const blockTool = toolButton('pmd-inbox-block', 'block');
  blockTool.label.textContent = 'Block sender';
  const blockBtn = blockTool.el;
  blockBtn.title = 'Stop showing messages from this sender';
  blockBtn.addEventListener('click', () => {
    const item = selected();
    const code = normalizePairingCode(item?.senderCode ?? '');
    if (!item || !code) return;
    const who = deps.senderOf(item);
    const theirs = [...inboxStore.list(), ...inboxStore.archivedList()].filter(
      (it) => normalizePairingCode(it.senderCode ?? '') === code,
    ).length;
    void confirmDialog(
      `Block ${who}? ${theirs === 1 ? 'Their message' : `Their ${theirs} messages`} will be hidden, and anything they send from now on will not appear. ` +
        'Nothing is deleted: you can unblock them under Settings → Collaboration → Blocked senders.',
      { okLabel: 'Block', cancelLabel: 'Cancel' },
    ).then((ok) => {
      if (!ok) return;
      const cur = settings.get('pairingBlockedCodes');
      if (!cur.some((c) => normalizePairingCode(c) === code)) settings.set('pairingBlockedCodes', [...cur, code]);
      showToast(`Blocked ${who}.`);
    });
  });
  // Read mode: the ribbon's eye, alone (no word), last in the row and
  // right against the buttons before it; filled while it is on.
  const readTool = toolButton('pmd-card-preview-readmode pmd-inbox-tool-icon-only', 'read-mode');
  readTool.label.remove();
  const readBtn = readTool.el;
  readBtn.setAttribute('aria-label', 'Read mode');
  toolbar.append(archiveBtn, removeBtn, quickBtn, copyBtn, sendButtons.speech, sendButtons.dropzone, blockBtn, readBtn);

  /** One row of the list. */
  interface Shown {
    item: InboxItem;
    /** Which list it came from (matters while searching: both show). */
    section: InboxView;
    /** Search only: the text around the match, when the row would not
     *  otherwise show why it matched. */
    snippet: InboxSearchHit['snippet'];
  }
  /** Newest first. By arrival time rather than by the store's order:
   *  the desktop and web stores keep their lists in opposite orders. */
  const newestFirst = (stored: InboxItem[]): InboxItem[] =>
    stored
      .map((item, index) => ({ item, index }))
      .sort((a, b) => b.item.receivedAt - a.item.receivedAt || b.index - a.index)
      .map((e) => e.item);
  /** What the list shows, in order.
   *  - Not searching: the current tab's messages, newest first.
   *  - Searching: matches from the inbox, then matches from the Archive,
   *    each best match first (inbox-search.ts).
   *  Either way narrowed by the filter. */
  const shown = (): Shown[] => {
    if (searching()) {
      const from = (section: InboxView, stored: InboxItem[]): Shown[] =>
        searchInbox(applyInboxFilter(stored, filter), query, deps.senderOf).map((h) => ({
          item: h.item,
          section,
          snippet: h.snippet,
        }));
      return [...from('inbox', inboxStore.list()), ...from('archive', inboxStore.archivedList())];
    }
    const stored = view === 'archive' ? inboxStore.archivedList() : inboxStore.list();
    return newestFirst(applyInboxFilter(stored, filter)).map((item) => ({ item, section: view, snippet: null }));
  };
  const items = (): InboxItem[] => shown().map((row) => row.item);
  const selected = (): InboxItem | null => items().find((it) => it.id === selectedId) ?? null;

  // ── Notes ─────────────────────────────────────────────────────────
  /** Write the note box to the item it belongs to, now. */
  const flushNote = (): void => {
    if (noteTimer !== null) {
      window.clearTimeout(noteTimer);
      noteTimer = null;
    }
    const id = notes.dataset['for'];
    if (id) void inboxStore.setNote(id, notes.value);
  };
  notes.addEventListener('input', () => {
    if (noteTimer !== null) window.clearTimeout(noteTimer);
    noteTimer = window.setTimeout(flushNote, NOTE_SAVE_DELAY_MS);
  });
  notes.addEventListener('blur', flushNote);

  // ── Subject (the item's name) ─────────────────────────────────────
  let subjectTimer: number | null = null;
  const flushSubject = (): void => {
    if (subjectTimer !== null) {
      window.clearTimeout(subjectTimer);
      subjectTimer = null;
    }
    const id = subjectInput.dataset['for'];
    if (id) void inboxStore.setSubject(id, subjectInput.value);
  };
  /** Make the subject box as tall as its text. */
  const fitSubject = (): void => {
    subjectInput.style.height = 'auto';
    const h = subjectInput.scrollHeight;
    if (h > 0) subjectInput.style.height = `${h}px`;
  };
  subjectInput.addEventListener('input', () => {
    fitSubject();
    if (subjectTimer !== null) window.clearTimeout(subjectTimer);
    subjectTimer = window.setTimeout(flushSubject, NOTE_SAVE_DELAY_MS);
  });
  subjectInput.addEventListener('blur', flushSubject);
  subjectInput.addEventListener('keydown', (e) => {
    // Enter is "done naming": save and hand the keyboard back to the list.
    if (e.key !== 'Enter') return;
    e.preventDefault();
    flushSubject();
    listEl.focus();
  });

  // ── Tags ──────────────────────────────────────────────────────────
  /** The open tag pop-up, if any. */
  let tagPopup: { el: HTMLElement; close(): void } | null = null;
  const tagsOf = (id: string | null): string[] =>
    [...inboxStore.list(), ...inboxStore.archivedList()].find((it) => it.id === id)?.tags ?? [];
  /** Small chips for a tag list (the heading's second line, list rows). */
  const chipsInto = (host: HTMLElement, tags: readonly string[]): void => {
    host.replaceChildren();
    for (const tag of tags) {
      const chip = document.createElement('span');
      chip.className = 'pmd-inbox-tag-chip';
      chip.textContent = tag;
      host.appendChild(chip);
    }
  };
  /** The Tags button's label and the heading's chips, for the open message. */
  const refreshTags = (): void => {
    const tags = tagsOf(selectedId);
    tagsBtnLabel.textContent = tags.length > 0 ? `Tags ${tags.length}` : 'Tags';
    chipsInto(tagChips, tags);
  };
  const closeTagPopup = (): void => tagPopup?.close();
  /** The pop-up under the Tags button: a box to type in, and every tag
   *  in use as a tick-list. Typing narrows the list; if what is typed
   *  is not a tag yet, the first row offers to create it. Ticking
   *  applies at once — there is nothing to confirm. */
  const openTagPopup = (): void => {
    closeTagPopup();
    const id = selectedId;
    if (!id) return;
    const el = document.createElement('div');
    el.className = 'pmd-inbox-tag-popup';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Tags');
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'pmd-inbox-tag-input';
    input.placeholder = 'Find or create a tag…';
    input.maxLength = INBOX_TAG_MAX_LENGTH;
    input.setAttribute('aria-label', 'Find or create a tag');
    const listBox = document.createElement('div');
    listBox.className = 'pmd-inbox-tag-list';
    el.append(input, listBox);

    const has = (tag: string): boolean => tagsOf(id).some((t) => t.toLowerCase() === tag.toLowerCase());
    const toggle = (tag: string): void => {
      const mine = tagsOf(id);
      const next = has(tag) ? mine.filter((t) => t.toLowerCase() !== tag.toLowerCase()) : [...mine, tag];
      void inboxStore.setTags(id, next);
    };
    const render = (): void => {
      const typed = cleanInboxTag(input.value);
      const q = typed.toLowerCase();
      // Every tag in use, plus this message's own (always, so a tag
      // just created is there to untick).
      const all = inboxStore.allTags();
      const matches = all.filter((t) => t.toLowerCase().includes(q));
      listBox.replaceChildren();
      const exact = all.some((t) => t.toLowerCase() === q);
      if (typed && !exact) {
        const create = document.createElement('button');
        create.type = 'button';
        create.className = 'pmd-inbox-tag-row pmd-inbox-tag-create';
        create.textContent = `Create “${typed}”`;
        create.addEventListener('click', () => {
          toggle(typed);
          input.value = '';
          input.focus();
        });
        listBox.appendChild(create);
      }
      for (const tag of matches) {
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
      // Enter takes the first row: create what was typed, or tick/untick
      // the first match.
      const typed = cleanInboxTag(input.value);
      if (!typed) return;
      const all = inboxStore.allTags();
      const exact = all.find((t) => t.toLowerCase() === typed.toLowerCase());
      // An existing tag by that name is ticked or unticked; anything
      // else is created (the "Create" row is first when there is no
      // exact match).
      toggle(exact ?? typed);
      input.value = '';
      render();
    });
    const onDocDown = (e: PointerEvent): void => {
      const t = e.target as Node | null;
      if (t && (el.contains(t) || tagsBtn.contains(t))) return;
      closeTagPopup();
    };
    document.addEventListener('pointerdown', onDocDown, true);
    // Ticks land through the store; redraw the ticks when they do.
    const unsub = inboxStore.subscribe(() => render());
    tagPopup = {
      el,
      close: () => {
        tagPopup = null;
        document.removeEventListener('pointerdown', onDocDown, true);
        unsub();
        el.remove();
        tagsBtn.removeAttribute('aria-expanded');
      },
    };
    detailHead.appendChild(el);
    tagsBtn.setAttribute('aria-expanded', 'true');
    render();
    input.focus();
  };
  tagsBtn.addEventListener('click', () => {
    if (tagPopup) closeTagPopup();
    else openTagPopup();
  });

  // ── Read mode (the preview's own switch, shared with Preview) ─────
  const applyReadMode = (on: boolean): void => {
    const editorHost = pane.querySelector<HTMLElement>('.pmd-recover-preview-editor');
    editorHost?.classList.toggle('pmd-read-mode', on);
    editorHost?.classList.toggle('pmd-rm-no-emphasis-borders', on && settings.get('hideEmphasisBordersInReadMode'));
    editorHost?.classList.toggle('pmd-rm-para-integrity', on && settings.get('readModeParagraphIntegrity'));
    editorHost?.classList.toggle('pmd-rm-show-undertags', on && settings.get('readModeShowUndertags'));
    if (previewView && (readModePlugin.getState(previewView.state)?.on ?? false) !== on) {
      previewView.dispatch(previewView.state.tr.setMeta(PMD_READ_MODE_TOGGLE, on));
    }
    readBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    readBtn.title = on ? 'Show everything (read mode is on)' : 'Show only the marked text';
  };
  readBtn.addEventListener('click', () => {
    const on = readBtn.getAttribute('aria-pressed') !== 'true';
    setPreviewReadMode(on);
    applyReadMode(on);
  });

  copyBtn.addEventListener('click', () => {
    if (!previewView || !previewDoc || copyBtn.disabled) return;
    copyBtn.disabled = true;
    const doc = previewDoc;
    const { html, text } = serializeRangesForClipboard(previewView, [
      { from: 0, to: previewView.state.doc.content.size },
    ]);
    void writeClipboardHtml(html, text).then((ok) => {
      if (closed) return;
      copyBtn.disabled = false;
      showToast(ok ? copiedLabel(countCards(doc)) : CLIPBOARD_BUSY_MESSAGE);
    });
  });

  // ── The preview's outline: collapse + width ───────────────────────
  // Messages whose outline is open. Ids of messages that no longer
  // exist are dropped here, so the record cannot grow without bound.
  const navOpenIds = readNavOpenIds();
  {
    const live = new Set([...inboxStore.list(), ...inboxStore.archivedList()].map((it) => it.id));
    let pruned = false;
    for (const id of [...navOpenIds]) {
      if (!live.has(id)) {
        navOpenIds.delete(id);
        pruned = true;
      }
    }
    if (pruned) remember(NAV_OPEN_KEY, JSON.stringify([...navOpenIds]));
  }
  let navWidth = readNavWidth();
  /** Apply the outline's state to the preview currently mounted (each
   *  item mounts a fresh one). Adds the divider the first time. */
  const applyNav = (): void => {
    const nav = pane.querySelector<HTMLElement>('.pmd-recover-preview-nav');
    // The selected message's own setting; collapsed unless it was opened.
    const navCollapsed = selectedId === null || !navOpenIds.has(selectedId);
    if (!nav) return;
    // The pull tab: the main editor's way back to a hidden outline — a
    // small tab on the pane's left edge, there only while it is hidden.
    let tab = pane.querySelector<HTMLButtonElement>('.pmd-inbox-nav-pull-tab');
    if (!tab) {
      tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'pmd-inbox-nav-pull-tab';
      tab.title = 'Show the outline';
      tab.setAttribute('aria-label', 'Show the outline');
      setIcon(tab, 'chevron-right');
      tab.addEventListener('click', () => setNavOpen(true));
      pane.querySelector('.pmd-recover-preview-wrap')?.appendChild(tab);
    }
    tab.hidden = !navCollapsed;
    nav.hidden = navCollapsed;
    nav.style.width = `${navWidth}px`;
    let divider = pane.querySelector<HTMLElement>('.pmd-inbox-nav-divider');
    if (!divider) {
      divider = document.createElement('div');
      divider.className = 'pmd-inbox-nav-divider';
      divider.setAttribute('role', 'separator');
      divider.setAttribute('aria-orientation', 'vertical');
      divider.title = 'Drag to resize the outline';
      nav.after(divider);
      divider.addEventListener('pointerdown', (down) => {
        if (down.button !== 0) return;
        down.preventDefault();
        const startX = down.clientX;
        const startWidth = navWidth;
        const paneWidth = pane.getBoundingClientRect().width;
        // Leave the card at least 200px however wide the outline goes.
        const max = Math.max(NAV_WIDTH_MIN, Math.min(NAV_WIDTH_MAX, paneWidth > 0 ? paneWidth - 200 : NAV_WIDTH_MAX));
        document.documentElement.classList.add('pmd-inbox-nav-resizing');
        const onMove = (e: PointerEvent): void => {
          navWidth = Math.round(Math.min(max, Math.max(NAV_WIDTH_MIN, startWidth + e.clientX - startX)));
          nav.style.width = `${navWidth}px`;
        };
        const onUp = (): void => {
          document.removeEventListener('pointermove', onMove, true);
          document.removeEventListener('pointerup', onUp, true);
          document.removeEventListener('pointercancel', onUp, true);
          document.documentElement.classList.remove('pmd-inbox-nav-resizing');
          remember(NAV_WIDTH_KEY, String(navWidth));
        };
        document.addEventListener('pointermove', onMove, true);
        document.addEventListener('pointerup', onUp, true);
        document.addEventListener('pointercancel', onUp, true);
      });
      // Double-click puts the width back to the default.
      divider.addEventListener('dblclick', () => {
        navWidth = NAV_WIDTH_DEFAULT;
        remember(NAV_WIDTH_KEY, null);
        nav.style.width = `${navWidth}px`;
      });
    }
    divider.hidden = navCollapsed;
  };
  /** Open or close the selected message's outline, and remember it.
   *  (The × on the outline closes it; the pull tab opens it.) */
  const setNavOpen = (open: boolean): void => {
    if (selectedId === null) return;
    if (open) navOpenIds.add(selectedId);
    else navOpenIds.delete(selectedId);
    remember(NAV_OPEN_KEY, navOpenIds.size > 0 ? JSON.stringify([...navOpenIds]) : null);
    applyNav();
  };

  // ── Detail ────────────────────────────────────────────────────────
  const destroyPreview = (): void => {
    previewView?.destroy();
    previewView = null;
    previewDoc = null;
    pane.replaceChildren();
  };

  const message = (text: string): HTMLElement => {
    const el = document.createElement('div');
    el.className = 'pmd-inbox-message';
    el.textContent = text;
    return el;
  };

  /** Show `item` on the right (null = the inbox is empty). */
  const showDetail = (item: InboxItem | null): void => {
    flushNote();
    flushSubject();
    closeTagPopup();
    destroyPreview();
    const cardControls = (on: boolean): void => {
      quickBtn.hidden = !on || !deps.openQuickCard;
      sendButtons.speech.hidden = !on;
      sendButtons.dropzone.hidden = !on;
      readBtn.hidden = !on;
      copyBtn.hidden = !on;
    };
    if (!item) {
      detail.classList.add('pmd-inbox-detail-empty');
      detailTitle.textContent = '';
      detailSub.textContent = '';
      pane.appendChild(
        message(
          searching()
            ? `No messages match “${query.trim()}”${filterIsActive(filter) ? ' with these filters' : ''}.`
            : filterIsActive(filter)
              ? 'No messages match these filters.'
              : view === 'archive'
                ? 'Nothing archived. Archive an item to keep it without it showing in your inbox or the Receive pill.'
                : inboxStore.archivedList().length > 0
                  ? 'Your inbox is empty.'
                  : "You haven't received anything yet.",
        ),
      );
      notesWrap.hidden = true;
      toolbar.hidden = true;
      cardControls(false);
      delete notes.dataset['for'];
      delete subjectInput.dataset['for'];
      return;
    }
    detail.classList.remove('pmd-inbox-detail-empty');
    notesWrap.hidden = false;
    toolbar.hidden = false;
    // By the message itself, not the tab: a search lists both kinds.
    const isArchived = item.archived === true;
    archiveTool.label.textContent = isArchived ? 'Move to inbox' : 'Archive';
    setIcon(archiveTool.icon, isArchived ? 'reset' : 'archive');
    archiveBtn.title =
      isArchived
        ? 'Put this item back in your inbox'
        : 'Keep this item, but take it out of your inbox and the Receive pill';
    notes.dataset['for'] = item.id;
    notes.value = item.note ?? '';
    subjectInput.dataset['for'] = item.id;
    subjectInput.value = item.subject ?? '';
    fitSubject();
    refreshTags();
    // "sender · when": the sender is a button that copies their pairing
    // code (what you'd add them as a contact with).
    const meta = deps.metaFor(item);
    const who = deps.senderOf(item);
    detailSub.textContent = '';
    if (item.senderCode && who && meta.startsWith(who)) {
      const senderBtn = document.createElement('button');
      senderBtn.type = 'button';
      senderBtn.className = 'pmd-inbox-sender';
      senderBtn.textContent = who;
      senderBtn.title = 'Copy this sender’s pairing code';
      const code = item.senderCode;
      senderBtn.addEventListener('click', () => {
        void navigator.clipboard.writeText(code).then(
          () => showToast(`Copied ${who}’s pairing code.`),
          () => showToast(CLIPBOARD_BUSY_MESSAGE),
        );
      });
      detailSub.append(senderBtn, meta.slice(who.length));
    } else {
      detailSub.textContent = meta;
    }
    const invite = parseRoomInvite(item);
    if (invite) {
      // No document to preview: a card in the middle of the pane says
      // what the invitation is for, who sent it, and offers to join. The
      // header line above already carries the one-line summary, so the
      // card does not repeat it.
      detailTitle.textContent = inviteRowLabel(invite);
      cardControls(false);
      const view = invite.shareCode.startsWith('cmview');
      const box = document.createElement('div');
      box.className = 'pmd-inbox-invite';
      const card = document.createElement('div');
      card.className = 'pmd-inbox-invite-card';
      const kind = document.createElement('div');
      kind.className = 'pmd-inbox-invite-kind';
      kind.textContent = view ? 'View-only session invitation' : 'Co-editing session invitation';
      const name = document.createElement('div');
      name.className = 'pmd-inbox-invite-title';
      name.textContent = invite.title || 'Untitled document';
      name.title = name.textContent;
      const from = document.createElement('div');
      from.className = 'pmd-inbox-invite-from';
      from.textContent = who ? `From ${who}` : '';
      const blurb = document.createElement('div');
      blurb.className = 'pmd-inbox-invite-blurb';
      blurb.textContent = view
        ? 'You will see every edit live. Editing is off.'
        : 'You and everyone else in the session edit the same document live.';
      card.append(kind, name, from, blurb);
      box.appendChild(card);
      const joiner = collabEnabled() ? collabInviteJoiner() : null;
      if (joiner) {
        const join = document.createElement('button');
        join.type = 'button';
        join.className = 'pmd-bulk-btn pmd-bulk-btn-primary pmd-inbox-join';
        join.textContent = view ? 'Watch session' : 'Join session';
        join.title = view ? 'Watch the session live (view only — no editing)' : 'Join the collaboration session';
        join.addEventListener('click', () => {
          flushNote();
          flushSubject();
          close();
          // Consumed only when the join lands (as in the Receive pill).
          void joiner(invite.shareCode).then((joined) => {
            if (joined) void inboxStore.remove(item.id, { localOnly: true });
          });
        });
        card.appendChild(join);
      }
      pane.appendChild(box);
      return;
    }
    detailTitle.textContent = item.label;
    let doc: PMNode;
    try {
      doc = docFromSliceJson(item.sliceJson);
    } catch {
      cardControls(false);
      pane.appendChild(message(CARD_PREVIEW_UNREADABLE_MESSAGE));
      return;
    }
    cardControls(true);
    previewDoc = doc;
    previewView = mountDocPreview(pane, doc, { plugins: [readModePlugin], onNavClose: () => setNavOpen(false) });
    applyReadMode(previewReadModeOn());
    applyNav();
  };

  // ── List ──────────────────────────────────────────────────────────
  const renderList = (): void => {
    const all = items();
    countEl.textContent =
      all.length === 0 ? '' : `${all.length} item${all.length === 1 ? '' : 's'}`;
    const nInbox = inboxStore.list().length;
    const nArchive = inboxStore.archivedList().length;
    inboxTab.textContent = nInbox > 0 ? `Inbox ${nInbox}` : 'Inbox';
    archiveTab.textContent = nArchive > 0 ? `Archive ${nArchive}` : 'Archive';
    for (const tab of [inboxTab, archiveTab]) {
      // While searching neither tab is "the" list: both are searched.
      const on = !searching() && tab.dataset['view'] === view;
      tab.classList.toggle('pmd-inbox-tab-on', on);
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
    }
    tabs.classList.toggle('pmd-inbox-tabs-searching', searching());
    const nFilters = filterCount(filter);
    filterLabel.textContent = nFilters > 0 ? `Filter ${nFilters}` : 'Filter';
    filterBtn.classList.toggle('pmd-inbox-filter-on', nFilters > 0);
    filterBtn.title = nFilters > 0 ? 'Filters are on: click to change or clear them' : 'Filter by sender, date or tag';
    listEl.replaceChildren();
    const rowsShown = shown();
    {
      const listed = new Set(rowsShown.map((r) => r.item.id));
      for (const id of [...ticked]) if (!listed.has(id)) ticked.delete(id);
      const picked = rowsShown.filter((r) => ticked.has(r.item.id)).map((r) => r.item);
      bulkBar.hidden = picked.length === 0;
      bulkCount.textContent = `${picked.length} selected`;
      // A search lists inbox and archived messages together, so both
      // moves can apply to one selection.
      bulkArchive.hidden = !picked.some((it) => it.archived !== true);
      bulkRestore.hidden = !picked.some((it) => it.archived === true);
    }
    let lastSection: InboxView | null = null;
    for (const { item, section, snippet } of rowsShown) {
      // Searching: the inbox's matches first, then the Archive's, each
      // under its own heading so it is plain which is which.
      if (searching() && section !== lastSection) {
        lastSection = section;
        const head = document.createElement('li');
        head.className = `pmd-inbox-section pmd-inbox-section-${section}`;
        head.setAttribute('role', 'presentation');
        const n = rowsShown.filter((r) => r.section === section).length;
        head.textContent = `${section === 'archive' ? 'Archive' : 'Inbox'} · ${n}`;
        listEl.appendChild(head);
      }
      const row = document.createElement('li');
      if (searching() && section === 'archive') row.classList.add('pmd-inbox-row-archived');
      row.classList.add('pmd-receive-row', 'pmd-inbox-row');
      row.setAttribute('role', 'option');
      row.dataset['id'] = item.id;
      if (!item.read) row.classList.add('pmd-receive-row-unread');
      const isSelected = item.id === selectedId;
      row.classList.toggle('pmd-inbox-row-selected', isSelected);
      row.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      const invite = parseRoomInvite(item);
      if (invite) appendInviteRowContent(row, invite, deps.metaFor(item), deps.sessionBadge, item.subject);
      else appendReceiveRowContent(row, item, deps.metaFor(item));
      // A tick-box under the type chip: ticking messages brings up the
      // bulk bar. (Each row's own Archive and Delete still act on that
      // row alone.)
      const chip = row.firstElementChild;
      if (chip) {
        const lead = document.createElement('span');
        lead.className = 'pmd-inbox-row-lead';
        chip.replaceWith(lead);
        const tick = document.createElement('input');
        tick.type = 'checkbox';
        tick.className = 'pmd-inbox-row-tick';
        tick.checked = ticked.has(item.id);
        tick.title = 'Select for archiving or deleting several at once';
        tick.setAttribute('aria-label', 'Select this message');
        tick.addEventListener('change', () => {
          if (tick.checked) ticked.add(item.id);
          else ticked.delete(item.id);
          renderList();
        });
        // The box sits in a larger target: a click anywhere in this
        // padded area ticks it (and never opens the message).
        const hit = document.createElement('label');
        hit.className = 'pmd-inbox-row-tick-hit';
        hit.addEventListener('click', (e) => e.stopPropagation()); // not a click on the row
        hit.appendChild(tick);
        lead.append(chip, hit);
      }
      if (snippet) {
        const line = document.createElement('span');
        line.className = 'pmd-inbox-row-snippet';
        const mark = document.createElement('mark');
        mark.className = 'pmd-nav-search-match';
        mark.textContent = snippet.match;
        line.append(snippet.before, mark, snippet.after);
        row.querySelector('.pmd-receive-row-main')?.appendChild(line);
      }
      if (item.tags && item.tags.length > 0) {
        const chips = document.createElement('span');
        chips.className = 'pmd-inbox-tag-chips pmd-inbox-row-tags';
        chipsInto(chips, item.tags);
        row.querySelector('.pmd-receive-row-main')?.appendChild(chips);
      }
      if (item.note) {
        const flag = document.createElement('span');
        flag.className = 'pmd-inbox-row-note';
        flag.title = 'Has a note';
        setIcon(flag, 'note', { label: 'Has a note' });
        row.appendChild(flag);
      }
      // Archive and Delete on the row itself, stacked at its right end:
      // Archive on top, the bin under it.
      const rowActions = document.createElement('span');
      rowActions.className = 'pmd-inbox-row-actions';
      row.appendChild(rowActions);
      const rowButton = (cls: string, iconName: Parameters<typeof setIcon>[1], label: string, act: () => void): void => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `pmd-dropzone-row-delete ${cls}`;
        btn.title = label;
        btn.setAttribute('aria-label', label);
        setIcon(btn, iconName);
        btn.addEventListener('click', (e) => {
          e.stopPropagation(); // not a click on the row: do not select it
          act();
        });
        rowActions.appendChild(btn);
      };
      if (item.archived === true) {
        rowButton('pmd-receive-row-archive', 'reset', 'Move to inbox', () => toggleArchived(item));
      } else {
        rowButton('pmd-receive-row-archive', 'archive', 'Archive: keep it, out of your inbox', () => toggleArchived(item));
      }
      rowButton('pmd-receive-row-trash', 'trash', 'Delete', () => removeItem(item));
      row.addEventListener('click', () => select(item.id));
      listEl.appendChild(row);
    }
  };

  /** Open a message. `auto`: the list changed under the selection (a
   *  search, a filter) and this one was picked for the user — it is
   *  shown, but not marked read as a message they chose to open is. */
  const select = (id: string | null, auto = false): void => {
    if (id === selectedId) return;
    selectedId = id;
    renderList();
    showDetail(selected());
    if (id && !auto) void inboxStore.markRead(id);
    listEl.querySelector<HTMLElement>('.pmd-inbox-row-selected')?.scrollIntoView?.({ block: 'nearest' });
  };

  /** The search box or the filter changed: redraw the list, and if the
   *  open message is no longer in it, open the first one that is. */
  const listChanged = (): void => {
    const all = items();
    if (selectedId !== null && all.some((it) => it.id === selectedId)) {
      renderList();
      return;
    }
    flushNote();
    flushSubject();
    selectedId = null;
    renderList();
    if (all[0]) select(all[0].id, true);
    else showDetail(null);
  };
  searchInput.addEventListener('input', () => {
    query = searchInput.value;
    listChanged();
  });
  searchInput.addEventListener('keydown', (e) => {
    // Down from the box goes into the results.
    if (e.key !== 'ArrowDown') return;
    e.preventDefault();
    listEl.focus();
  });

  // ── Filter pop-up ─────────────────────────────────────────────────
  let filterPopup: { close(): void } | null = null;
  const closeFilterPopup = (): void => filterPopup?.close();
  const openFilterPopup = (): void => {
    closeFilterPopup();
    const el = document.createElement('div');
    el.className = 'pmd-inbox-filter-popup';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Filter messages');
    const group = (title: string): HTMLElement => {
      const head = document.createElement('div');
      head.className = 'pmd-inbox-filter-title';
      head.textContent = title;
      el.appendChild(head);
      const box = document.createElement('div');
      box.className = 'pmd-inbox-filter-group';
      el.appendChild(box);
      return box;
    };
    const option = (
      host: HTMLElement,
      type: 'checkbox' | 'radio',
      label: string,
      checked: boolean,
      onChange: (on: boolean) => void,
    ): void => {
      const row = document.createElement('label');
      row.className = 'pmd-inbox-tag-row';
      const box = document.createElement('input');
      box.type = type;
      if (type === 'radio') box.name = 'pmd-inbox-recency';
      box.checked = checked;
      box.addEventListener('change', () => onChange(box.checked));
      const name = document.createElement('span');
      name.textContent = label;
      row.append(box, name);
      host.appendChild(row);
    };
    const toggleIn = (list: string[], value: string, on: boolean): string[] =>
      on ? [...list.filter((v) => v !== value), value] : list.filter((v) => v !== value);
    const everything = (): InboxItem[] => [...inboxStore.list(), ...inboxStore.archivedList()];

    // From: everyone who has sent something, by the name the user knows.
    const from = group('From');
    const senders = new Map<string, string>();
    for (const it of everything()) if (it.senderCode && !senders.has(it.senderCode)) senders.set(it.senderCode, deps.senderOf(it));
    const sorted = [...senders].sort((a, b) => a[1].toLowerCase().localeCompare(b[1].toLowerCase()));
    if (sorted.length === 0) from.appendChild(Object.assign(document.createElement('div'), { className: 'pmd-inbox-tag-empty', textContent: 'No senders yet.' }));
    for (const [code, name] of sorted) {
      option(from, 'checkbox', name, filter.senders.includes(code), (on) => {
        filter = { ...filter, senders: toggleIn(filter.senders, code, on) };
        listChanged();
      });
    }
    // When
    const when = group('Received');
    for (const key of Object.keys(RECENCY_LABEL) as RecencyFilter[]) {
      option(when, 'radio', RECENCY_LABEL[key], filter.recency === key, (on) => {
        if (!on) return;
        filter = { ...filter, recency: key };
        listChanged();
      });
    }
    // Tags
    const tagsBox = group('Tagged');
    const allTags = inboxStore.allTags();
    if (allTags.length === 0) tagsBox.appendChild(Object.assign(document.createElement('div'), { className: 'pmd-inbox-tag-empty', textContent: 'No tags yet.' }));
    for (const tag of allTags) {
      option(tagsBox, 'checkbox', tag, filter.tags.some((t) => t.toLowerCase() === tag.toLowerCase()), (on) => {
        filter = { ...filter, tags: toggleIn(filter.tags, tag, on) };
        listChanged();
      });
    }
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'pmd-inbox-filter-clear';
    clear.textContent = 'Clear filters';
    clear.addEventListener('click', () => {
      filter = { ...NO_FILTER };
      listChanged();
      closeFilterPopup();
    });
    el.appendChild(clear);

    const onDocDown = (e: PointerEvent): void => {
      const t = e.target as Node | null;
      if (t && (el.contains(t) || filterBtn.contains(t))) return;
      closeFilterPopup();
    };
    document.addEventListener('pointerdown', onDocDown, true);
    filterPopup = {
      close: () => {
        filterPopup = null;
        document.removeEventListener('pointerdown', onDocDown, true);
        el.remove();
        filterBtn.removeAttribute('aria-expanded');
      },
    };
    listCol.appendChild(el);
    filterBtn.setAttribute('aria-expanded', 'true');
  };
  filterBtn.addEventListener('click', () => {
    if (filterPopup) closeFilterPopup();
    else openFilterPopup();
  });

  /** Switch between the inbox and the Archive. A tab clicked while
   *  searching ends the search and goes to that tab. */
  const setView = (next: InboxView): void => {
    const wasSearching = searching();
    if (wasSearching) {
      query = '';
      searchInput.value = '';
    }
    if (next === view && !wasSearching) return;
    flushNote();
    flushSubject();
    view = next;
    selectedId = null;
    renderList();
    const first = items()[0] ?? null;
    if (first) select(first.id);
    else showDetail(null);
    listEl.focus();
  };

  /** Archive `item` (or, in the Archive, move it back to the inbox). */
  const toggleArchived = (item: InboxItem): void => {
    // Save what is typed first if it is the open message: it is about
    // to leave this list.
    if (item.id === selectedId) {
      flushNote();
      flushSubject();
    }
    void inboxStore.setArchived(item.id, item.archived !== true);
  };
  /** Delete `item` for good. */
  const removeItem = (item: InboxItem): void => {
    if (item.id === selectedId) {
      // The boxes belong to the item being removed: nothing to save.
      if (noteTimer !== null) window.clearTimeout(noteTimer);
      noteTimer = null;
      delete notes.dataset['for'];
      if (subjectTimer !== null) window.clearTimeout(subjectTimer);
      subjectTimer = null;
      delete subjectInput.dataset['for'];
    }
    const invite = parseRoomInvite(item);
    void inboxStore.remove(item.id);
    if (invite) {
      // A declined invite: drop its prefetched seed too.
      const roomId = invite.shareCode.split('.')[1];
      if (roomId) void deletePrefetch(roomId);
    }
  };
  archiveBtn.addEventListener('click', () => {
    const item = selected();
    if (item) toggleArchived(item);
  });
  /** The ticked messages, as they are now. */
  const tickedItems = (): InboxItem[] => items().filter((it) => ticked.has(it.id));
  bulkArchive.addEventListener('click', () => {
    for (const item of tickedItems()) if (item.archived !== true) toggleArchived(item);
    ticked.clear();
    renderList();
  });
  bulkRestore.addEventListener('click', () => {
    for (const item of tickedItems()) if (item.archived === true) toggleArchived(item);
    ticked.clear();
    renderList();
  });
  bulkDelete.addEventListener('click', () => {
    const doomed = tickedItems();
    if (doomed.length === 0) return;
    // Several at once, and for good: ask first (one message's own bin
    // does not, as before).
    void confirmDialog(`Delete ${doomed.length} message${doomed.length === 1 ? '' : 's'}? This cannot be undone.`, {
      okLabel: 'Delete',
    }).then((ok) => {
      if (!ok || closed) return;
      for (const item of doomed) removeItem(item);
      ticked.clear();
      renderList();
    });
  });
  bulkClear.addEventListener('click', () => {
    ticked.clear();
    renderList();
  });
  quickBtn.addEventListener('click', () => {
    if (!selectedId || !deps.openQuickCard) return;
    // What is typed in the subject and note boxes is part of the card.
    const id = selectedId;
    const typedSubject = subjectInput.dataset['for'] === id ? cleanSubject(subjectInput.value) : null;
    const typedNote = notes.dataset['for'] === id ? cleanInboxNote(notes.value) : null;
    flushNote();
    flushSubject();
    const stored = selected();
    if (!stored) return;
    const item: InboxItem = {
      ...stored,
      ...(typedSubject !== null ? { subject: typedSubject || undefined } : {}),
      ...(typedNote !== null ? { note: typedNote || undefined } : {}),
    };
    const made = quickCardFromInboxItem(item, quickCardsStore.list());
    if (made.kind === 'unreadable') {
      showToast(CARD_PREVIEW_UNREADABLE_MESSAGE);
      return;
    }
    const open = deps.openQuickCard;
    const show = (): void => {
      close();
      open(made.card.id);
    };
    if (made.kind === 'existing') {
      showToast(`Already a quick card: “${made.card.name}”.`);
      show();
      return;
    }
    void quickCardsStore.upsert(made.card).then(() => {
      showToast(`Saved quick card “${made.card.name}”.`);
      show();
    });
  });
  removeBtn.addEventListener('click', () => {
    const item = selected();
    if (item) removeItem(item);
  });

  /** Move the selection by `step` rows. */
  const move = (step: number): void => {
    const all = items();
    if (all.length === 0) return;
    const at = all.findIndex((it) => it.id === selectedId);
    const next = all[Math.max(0, Math.min(all.length - 1, (at < 0 ? 0 : at) + step))]!;
    select(next.id);
  };
  listEl.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      move(e.key === 'ArrowDown' ? 1 : -1);
    }
  });

  // The inbox changed (arrival, removal, read state, a note saved).
  const unsubscribe = inboxStore.subscribe(() => {
    if (closed) return;
    const all = items();
    if (selectedId !== null && !all.some((it) => it.id === selectedId)) {
      // The selected item went away: show its neighbour (or nothing).
      selectedId = null;
      renderList();
      select(all[0]?.id ?? null);
      if (all.length === 0) showDetail(null);
      return;
    }
    if (selectedId === null && all.length > 0) {
      select(all[0]!.id);
      return;
    }
    // Same selection: redraw the list only — the detail (and whatever is
    // being typed in the note box) stays as it is. Its tags are not typed
    // into the detail, so they follow the store.
    renderList();
    refreshTags();
  });

  const close = (): void => {
    if (closed) return;
    flushNote();
    flushSubject();
    closed = true;
    openInbox = null;
    window.removeEventListener('resize', onResize);
    sendButtons.dispose();
    closeTagPopup();
    closeFilterPopup();
    unsubscribe();
    removeKeys?.();
    popOverlay(token);
    destroyPreview();
    overlay.remove();
    restoreFocus();
  };
  closeBtn.addEventListener('click', close);
  overlay.addEventListener('click', (e) => {
    if (isBackdropClick(e, overlay)) close();
  });
  removeKeys = installModalKeys(dialog, token, (e) => {
    if (e.key === 'Escape') {
      // A pop-up first; then a search in progress; then the Inbox.
      if (tagPopup) {
        closeTagPopup();
        tagsBtn.focus();
      } else if (filterPopup) {
        closeFilterPopup();
        filterBtn.focus();
      } else if (searching() && document.activeElement === searchInput) {
        query = '';
        searchInput.value = '';
        listChanged();
      } else close();
      return true;
    }
    return false;
  });

  document.body.appendChild(overlay);
  openInbox = {
    el: overlay,
    close,
    show: (next) => setView(next),
    select: (id) => {
      if (items().some((it) => it.id === id)) select(id);
    },
  };
  armDialogFocus(dialog, 'dialog', 'Inbox');
  // The subject's height depends on the pane's width.
  const onResize = (): void => fitSubject();
  window.addEventListener('resize', onResize);
  renderList();
  if (showView) view = showView;
  // Asked to open on an archived item: open the Archive.
  if (selectId && inboxStore.archivedList().some((it) => it.id === selectId)) view = 'archive';
  renderList();
  const first = items().find((it) => it.id === selectId) ?? items()[0] ?? null;
  if (first) select(first.id);
  else showDetail(null);
  listEl.focus();
}

/** Test seam: close the Inbox if it is open. */
export function closeInboxModalForTests(): void {
  openInbox?.close();
}
