/**
 * Select Speech Doc modal — lists every open document across every
 * CardMirror window, indicates which one is currently the speech
 * doc (gold accent matching the `--pmd-c-speech-*` tokens), and
 * lets the user pick a different one or clear the designation
 * entirely.
 *
 * The modal does NOT focus the picked doc's window; the user
 * stays where they are. The speech designation flows through the
 * existing `host:speech-set` IPC, which broadcasts to every
 * window via `speech:changed`.
 *
 * Electron-only — no-op on web.
 */

import { getElectronHost } from './host/index.js';
import { captureFocusForDialog, installModalKeys, armDialogFocus } from './text-prompt.js';
import { showToast } from './toast.js';
import { setIcon } from './icons';
import { pushOverlay, popOverlay } from './overlay-stack.js';
import { isBackdropClick } from './backdrop-click.js';
import { renderSpeechName, renderWindowPills, windowPillKinds } from './window-pills.js';

let openOverlay: HTMLDivElement | null = null;
let overlayToken: symbol | null = null;

interface DocRow {
  uid: string;
  filename: string | null;
  windowId: number;
  windowTitle: string;
  /** The name the user gave the window, if any. */
  windowName?: string | null;
  isSpeech: boolean;
  isOwnWindow: boolean;
  isFocusedWindow: boolean;
  isMinimized?: boolean;
}

/** What names a row's window: the name the user gave it, else its title
 *  minus the app suffix (a home-screen or untitled window is just
 *  "CardMirror"). */
export function windowCaption(row: Pick<DocRow, 'windowName' | 'windowTitle'>): string {
  if (row.windowName) return row.windowName;
  const title = row.windowTitle.replace(/\s+—\s+CardMirror$/, '').trim();
  return title && title !== 'CardMirror' ? title : 'Untitled window';
}

/** Focus restorer captured when the modal opened — closing an in-DOM overlay
 *  otherwise leaves the caret on <body> (selection visible, keystrokes dead
 *  until a click). */
let restoreFocusOnClose: (() => void) | null = null;

let removeModalKeys: (() => void) | null = null;

/** One view of a document that is open in several (New Window). */
export interface SpeechDocView {
  /** `Name:1`, `Name:2`, … */
  label: string;
  /** Whether speech sends to this document currently land in this view. */
  isSpeechView: boolean;
  /** Make this the view speech sends land in. */
  select(): void;
}
/** Views of a document in THIS window, by uid; null when it has one
 *  view (the usual case) or lives in another window. Installed by the
 *  three-pane shell. */
let viewsResolver: ((uid: string) => SpeechDocView[] | null) | null = null;
export function setSpeechDocViewsResolver(fn: ((uid: string) => SpeechDocView[] | null) | null): void {
  viewsResolver = fn;
}

function closeModal(): void {
  if (!openOverlay) return;
  if (overlayToken) popOverlay(overlayToken);
  overlayToken = null;
  openOverlay.remove();
  openOverlay = null;
  removeModalKeys?.();
  removeModalKeys = null;
  restoreFocusOnClose?.();
  restoreFocusOnClose = null;
}

async function setSpeechAndClose(host: NonNullable<ReturnType<typeof getElectronHost>>, uid: string | null): Promise<void> {
  try {
    await host.speechSet(uid);
  } catch (err) {
    showToast(`Couldn't update speech doc: ${err instanceof Error ? err.message : String(err)}`);
  }
  closeModal();
}

function renderRow(
  host: NonNullable<ReturnType<typeof getElectronHost>>,
  source: DocRow,
  /** When the document is open in several views, the one this row is for. */
  docView?: SpeechDocView,
): HTMLButtonElement {
  // A view's row is "current" only when the document is the speech doc
  // AND sends land in that view.
  const row: DocRow = docView
    ? { ...source, filename: docView.label, isSpeech: source.isSpeech && docView.isSpeechView }
    : source;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'pmd-select-speech-row';
  if (row.isSpeech) btn.classList.add('pmd-select-speech-row-current');


  const text = document.createElement('span');
  text.className = 'pmd-select-speech-row-text';
  const name = document.createElement('span');
  name.className = 'pmd-select-speech-row-name';
  // The speech doc's own name: amber, with the mic at its left (the same look
  // the "which window?" chooser gives it); no pill, no mic column on the others.
  if (row.isSpeech) name.appendChild(renderSpeechName(row.filename ?? 'Untitled'));
  else name.textContent = row.filename ?? 'Untitled';
  text.appendChild(name);

  // The window's name under the document: left out when it only repeats the
  // document's own name (a one-document window is titled after it).
  const caption = windowCaption(row);
  if (caption !== row.filename) {
    const sub = document.createElement('span');
    sub.className = 'pmd-select-speech-row-sub';
    sub.textContent = caption;
    text.appendChild(sub);
  }

  btn.appendChild(text);

  const pills = renderWindowPills(
    windowPillKinds({
      thisWindow: row.isOwnWindow,
      minimized: row.isMinimized === true,
    }),
  );
  if (pills) {
    pills.classList.add('pmd-select-speech-row-pills');
    btn.appendChild(pills);
  }

  btn.addEventListener('click', () => {
    // Clicking the current speech doc unsets it (toggle off);
    // clicking a different doc sets that one. For a view, first make it
    // the view the document's speech sends land in.
    if (!row.isSpeech) docView?.select();
    void setSpeechAndClose(host, row.isSpeech ? null : row.uid);
  });

  return btn;
}

/** Open the modal. Lists every open doc across every window;
 *  clicking a row sets that doc as the speech doc (or unsets if
 *  the row was already speech), and the modal closes. Esc / click
 *  outside also closes. */
export async function openSelectSpeechDocModal(): Promise<void> {
  if (openOverlay) {
    closeModal();
    return;
  }
  const host = getElectronHost();
  if (!host) {
    showToast('Select Speech Doc is only available in the desktop app.');
    return;
  }

  const rows = await host.listDocs();

  restoreFocusOnClose = captureFocusForDialog();
  const overlay = document.createElement('div');
  overlay.className = 'pmd-select-speech-overlay';
  overlay.addEventListener('click', (e) => {
    if (isBackdropClick(e, overlay)) closeModal();
  });

  const dialog = document.createElement('div');
  dialog.className = 'pmd-select-speech-dialog';
  overlay.appendChild(dialog);

  const header = document.createElement('header');
  header.className = 'pmd-select-speech-header';
  const title = document.createElement('h2');
  title.textContent = 'Select Speech Document';
  header.appendChild(title);
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'pmd-select-speech-close';
  setIcon(closeBtn, 'close');
  closeBtn.title = 'Close';
  closeBtn.addEventListener('click', () => closeModal());
  header.appendChild(closeBtn);
  dialog.appendChild(header);

  const intro = document.createElement('p');
  intro.className = 'pmd-select-speech-intro';
  intro.textContent =
    'Pick a doc to receive content sent via the speech commands. Click the current speech doc to unset it.';
  dialog.appendChild(intro);

  const list = document.createElement('div');
  list.className = 'pmd-select-speech-list';
  dialog.appendChild(list);

  if (rows.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'pmd-select-speech-empty';
    empty.textContent = 'No open documents found.';
    list.appendChild(empty);
  } else {
    // Stable order: current speech doc first, then own window's
    // docs, then other windows. Within each group, sort by
    // filename (Untitled docs land last in their group).
    const sorted = [...rows].sort((a, b) => {
      if (a.isSpeech !== b.isSpeech) return a.isSpeech ? -1 : 1;
      if (a.isOwnWindow !== b.isOwnWindow) return a.isOwnWindow ? -1 : 1;
      if (a.windowId !== b.windowId) return a.windowId - b.windowId;
      const aName = a.filename ?? '￿';
      const bName = b.filename ?? '￿';
      return aName.localeCompare(bName);
    });
    for (const row of sorted) {
      const docViews = row.isOwnWindow ? viewsResolver?.(row.uid) ?? null : null;
      if (docViews) for (const v of docViews) list.appendChild(renderRow(host, row, v));
      else list.appendChild(renderRow(host, row));
    }
  }

  // Always-visible "Clear speech doc" footer button — explicit
  // even though clicking the current row also clears, because
  // discoverability of the toggle behavior is low.
  const footer = document.createElement('footer');
  footer.className = 'pmd-select-speech-footer';
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'pmd-select-speech-clear';
  const hasSpeech = rows.some((r) => r.isSpeech);
  clearBtn.textContent = hasSpeech ? 'Clear speech doc designation' : 'No speech doc designated';
  clearBtn.disabled = !hasSpeech;
  clearBtn.addEventListener('click', () => {
    if (hasSpeech) void setSpeechAndClose(host, null);
  });
  footer.appendChild(clearBtn);
  dialog.appendChild(footer);

  document.body.appendChild(overlay);
  openOverlay = overlay;
  const token = pushOverlay();
  overlayToken = token;
  removeModalKeys = installModalKeys(dialog, token, (e) => {
    if (e.key === 'Escape') {
      closeModal();
      return true;
    }
    return false;
  });
  armDialogFocus(dialog, 'dialog', 'Select Speech Document');
}
