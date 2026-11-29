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

import type { EditorView } from 'prosemirror-view';
import type { Node as PMNode } from 'prosemirror-model';
import { popOverlay, pushOverlay } from '../overlay-stack.js';
import { isBackdropClick } from '../backdrop-click.js';
import { armDialogFocus, captureFocusForDialog, installModalKeys } from '../text-prompt.js';
import { mountVersionPreview as mountDocPreview } from '../version-history.js';
import { readModePlugin, PMD_READ_MODE_TOGGLE } from '../read-mode-plugin.js';
import { serializeRangesForClipboard } from '../clipboard-slice.js';
import { writeClipboardHtml, CLIPBOARD_BUSY_MESSAGE } from '../clipboard-write.js';
import { showToast } from '../toast.js';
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
import { inboxStore, INBOX_NOTE_MAX_LENGTH, type InboxItem } from './inbox-store.js';
import { SUBJECT_MAX_LENGTH } from './send-subject.js';
import { parseRoomInvite } from './room-invite.js';
import { appendInviteRowContent, appendReceiveRowContent, inviteRowLabel } from './receive-row.js';

/** How long after the last keystroke a note is saved. */
const NOTE_SAVE_DELAY_MS = 500;

export interface InboxModalDeps {
  /** "sender · when" for an item, as the Receive pill writes it. */
  metaFor(item: InboxItem): string;
  /** The session invite chip's text. */
  sessionBadge: string;
}

let openInbox: { close(): void; select(id: string): void; el: HTMLElement } | null = null;

/** Open the Inbox. `selectId` opens it ON that item (the Receive pill's
 *  Preview button); without it, on the newest. If the Inbox is already
 *  open, it just moves to that item. */
export function openInboxModal(deps: InboxModalDeps, selectId?: string): void {
  // Something else took its element out of the page: it is not open.
  if (openInbox && !openInbox.el.isConnected) openInbox.close();
  if (openInbox) {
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
  const subjectInput = document.createElement('input');
  subjectInput.type = 'text';
  subjectInput.className = 'pmd-inbox-subject';
  subjectInput.placeholder = 'Add a name…';
  subjectInput.maxLength = SUBJECT_MAX_LENGTH;
  subjectInput.title = 'Name this item (only you see the change)';
  subjectInput.setAttribute('aria-label', 'Subject');
  const detailTitle = document.createElement('div');
  detailTitle.className = 'pmd-inbox-detail-title';
  const detailSub = document.createElement('div');
  detailSub.className = 'pmd-inbox-detail-sub';
  detailHead.append(subjectInput, detailTitle, detailSub);
  const pane = document.createElement('div');
  pane.className = 'pmd-recover-preview-pane pmd-card-preview-pane pmd-inbox-pane';
  const notesWrap = document.createElement('div');
  notesWrap.className = 'pmd-inbox-notes';
  const notesLabel = document.createElement('label');
  notesLabel.className = 'pmd-inbox-notes-label';
  notesLabel.textContent = 'Notes';
  const notesHint = document.createElement('span');
  notesHint.className = 'pmd-inbox-notes-hint';
  notesHint.textContent = 'Only you see these. Saved with this item on this machine.';
  notesLabel.appendChild(notesHint);
  const notes = document.createElement('textarea');
  notes.className = 'pmd-inbox-notes-input';
  notes.rows = 3;
  notes.maxLength = INBOX_NOTE_MAX_LENGTH;
  notes.placeholder = 'Write a note about this…';
  notes.setAttribute('aria-label', 'Notes about this item');
  notesWrap.append(notesLabel, notes);
  detail.append(detailHead, pane, notesWrap);
  body.append(listEl, detail);
  dialog.appendChild(body);

  // ── Actions ───────────────────────────────────────────────────────
  const actions = document.createElement('div');
  actions.className = 'pmd-bulk-actions pmd-card-preview-actions';
  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'pmd-bulk-btn pmd-inbox-remove';
  removeBtn.textContent = 'Remove';
  removeBtn.title = 'Remove this item from your inbox';
  const spacer = document.createElement('span');
  spacer.className = 'pmd-inbox-actions-spacer';
  const readBtn = document.createElement('button');
  readBtn.type = 'button';
  readBtn.className = 'pmd-bulk-btn pmd-card-preview-readmode';
  readBtn.textContent = 'Read mode';
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'pmd-bulk-btn pmd-card-preview-copy';
  copyBtn.textContent = 'Copy to clipboard';
  copyBtn.title = 'Copy these cards; paste them wherever you like';
  const doneBtn = document.createElement('button');
  doneBtn.type = 'button';
  doneBtn.className = 'pmd-bulk-btn pmd-bulk-btn-primary pmd-card-preview-close';
  doneBtn.textContent = 'Close';
  actions.append(removeBtn, spacer, readBtn, copyBtn, doneBtn);
  dialog.appendChild(actions);

  /** Newest first. By arrival time rather than by the store's order:
   *  the desktop and web stores keep their lists in opposite orders. */
  const items = (): InboxItem[] => {
    const stored = inboxStore.list();
    return stored
      .map((item, index) => ({ item, index }))
      .sort((a, b) => b.item.receivedAt - a.item.receivedAt || b.index - a.index)
      .map((e) => e.item);
  };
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
  subjectInput.addEventListener('input', () => {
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
    destroyPreview();
    const cardControls = (on: boolean): void => {
      readBtn.hidden = !on;
      copyBtn.hidden = !on;
    };
    if (!item) {
      detail.classList.add('pmd-inbox-detail-empty');
      detailTitle.textContent = '';
      detailSub.textContent = '';
      pane.appendChild(message("You haven't received anything yet."));
      notesWrap.hidden = true;
      removeBtn.hidden = true;
      cardControls(false);
      delete notes.dataset['for'];
      delete subjectInput.dataset['for'];
      return;
    }
    detail.classList.remove('pmd-inbox-detail-empty');
    notesWrap.hidden = false;
    removeBtn.hidden = false;
    notes.dataset['for'] = item.id;
    notes.value = item.note ?? '';
    subjectInput.dataset['for'] = item.id;
    subjectInput.value = item.subject ?? '';
    detailSub.textContent = deps.metaFor(item);
    const invite = parseRoomInvite(item);
    if (invite) {
      // No document to preview: say what it is and offer to join.
      detailTitle.textContent = inviteRowLabel(invite);
      cardControls(false);
      const box = document.createElement('div');
      box.className = 'pmd-inbox-invite';
      box.appendChild(message(inviteRowLabel(invite)));
      const joiner = collabEnabled() ? collabInviteJoiner() : null;
      if (joiner) {
        const view = invite.shareCode.startsWith('cmview');
        const join = document.createElement('button');
        join.type = 'button';
        join.className = 'pmd-bulk-btn pmd-bulk-btn-primary pmd-inbox-join';
        join.textContent = view ? 'Watch' : 'Join';
        join.title = view ? 'Watch the session live (view only — no editing)' : 'Join the collaboration session';
        join.addEventListener('click', () => {
          flushNote();
          flushSubject();
          close();
          // Consumed only when the join lands (as in the Receive pill).
          void joiner(invite.shareCode).then((joined) => {
            if (joined) void inboxStore.remove(item.id);
          });
        });
        box.appendChild(join);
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
    previewView = mountDocPreview(pane, doc, { plugins: [readModePlugin] });
    applyReadMode(previewReadModeOn());
  };

  // ── List ──────────────────────────────────────────────────────────
  const renderList = (): void => {
    const all = items();
    countEl.textContent =
      all.length === 0 ? '' : `${all.length} item${all.length === 1 ? '' : 's'}`;
    listEl.replaceChildren();
    for (const item of all) {
      const row = document.createElement('li');
      row.className = 'pmd-receive-row pmd-inbox-row';
      row.setAttribute('role', 'option');
      row.dataset['id'] = item.id;
      if (!item.read) row.classList.add('pmd-receive-row-unread');
      const isSelected = item.id === selectedId;
      row.classList.toggle('pmd-inbox-row-selected', isSelected);
      row.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      const invite = parseRoomInvite(item);
      if (invite) appendInviteRowContent(row, invite, deps.metaFor(item), deps.sessionBadge, item.subject);
      else appendReceiveRowContent(row, item, deps.metaFor(item));
      if (item.note) {
        const flag = document.createElement('span');
        flag.className = 'pmd-inbox-row-note';
        flag.title = 'Has a note';
        setIcon(flag, 'note', { label: 'Has a note' });
        row.appendChild(flag);
      }
      row.addEventListener('click', () => select(item.id));
      listEl.appendChild(row);
    }
  };

  const select = (id: string | null): void => {
    if (id === selectedId) return;
    selectedId = id;
    renderList();
    showDetail(selected());
    if (id) void inboxStore.markRead(id);
    listEl.querySelector<HTMLElement>('.pmd-inbox-row-selected')?.scrollIntoView?.({ block: 'nearest' });
  };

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

  removeBtn.addEventListener('click', () => {
    const item = selected();
    if (!item) return;
    // The note box belongs to the item being removed: nothing to save.
    if (noteTimer !== null) window.clearTimeout(noteTimer);
    noteTimer = null;
    delete notes.dataset['for'];
    if (subjectTimer !== null) window.clearTimeout(subjectTimer);
    subjectTimer = null;
    delete subjectInput.dataset['for'];
    const invite = parseRoomInvite(item);
    void inboxStore.remove(item.id);
    if (invite) {
      const roomId = invite.shareCode.split('.')[1];
      if (roomId) void deletePrefetch(roomId);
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
    // being typed in the note box) stays as it is.
    renderList();
  });

  const close = (): void => {
    if (closed) return;
    flushNote();
    flushSubject();
    closed = true;
    openInbox = null;
    unsubscribe();
    removeKeys?.();
    popOverlay(token);
    destroyPreview();
    overlay.remove();
    restoreFocus();
  };
  closeBtn.addEventListener('click', close);
  doneBtn.addEventListener('click', close);
  overlay.addEventListener('click', (e) => {
    if (isBackdropClick(e, overlay)) close();
  });
  removeKeys = installModalKeys(dialog, token, (e) => {
    if (e.key === 'Escape') {
      close();
      return true;
    }
    return false;
  });

  document.body.appendChild(overlay);
  openInbox = {
    el: overlay,
    close,
    select: (id) => {
      if (items().some((it) => it.id === id)) select(id);
    },
  };
  armDialogFocus(dialog, 'dialog', 'Inbox');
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
