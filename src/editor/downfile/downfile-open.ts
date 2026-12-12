/**
 * Starting a Downfile: pick the canon ("Downfile from") and your copy
 * ("Downfile to"), then open a Downfile window on the pair
 * (downfile-window.ts). Desktop only.
 *
 * Neither file may be open already, in this window or any other: the
 * Downfile window takes both for itself until it closes.
 */

import { getElectronHost, getHost } from '../host/index.js';
import { isFileOpenInAnotherWindow } from '../window-coordination.js';
import { captureFocusForDialog, installModalKeys, armDialogFocus } from '../text-prompt.js';
import { pushOverlay, popOverlay } from '../overlay-stack.js';
import { isBackdropClick } from '../backdrop-click.js';
import { showToast } from '../toast.js';

const FILTERS = [{ name: 'CardMirror or Word document', extensions: ['cmir', 'docx'] }];

interface Picked {
  name: string;
  path: string;
  bytes: Uint8Array;
}

const formatOf = (name: string): 'cmir' | 'docx' | null =>
  /\.cmir$/i.test(name) ? 'cmir' : /\.docx$/i.test(name) ? 'docx' : null;

let open = false;

/** `ownHandles`: the files this window has open right now. */
export async function openDownfileDialog(ownHandles: () => unknown[]): Promise<void> {
  const electron = getElectronHost();
  if (!electron) {
    showToast('Downfile is only available in the desktop app.');
    return;
  }
  if (open) return;
  open = true;

  const restoreFocus = captureFocusForDialog();
  const token = pushOverlay();
  const overlay = document.createElement('div');
  overlay.className = 'pmd-route-overlay';
  const dialog = document.createElement('div');
  dialog.className = 'pmd-route-dialog pmd-text-prompt-dialog pmd-choice-prompt-prose pmd-df-open';
  overlay.appendChild(dialog);

  const header = document.createElement('div');
  header.className = 'pmd-route-header';
  header.textContent = 'Downfile';
  const intro = document.createElement('div');
  intro.className = 'pmd-choice-prompt-detail-inline';
  intro.textContent =
    'Bring changes from a canon file into your own copy. The two open side by side in a window of their own: ' +
    'the canon on the left, read-only, and your copy on the right, where you accept the differences you want. ' +
    'Neither file can be open anywhere else while that window is up.';
  dialog.append(header, intro);

  let from: Picked | null = null;
  let to: Picked | null = null;
  const error = document.createElement('div');
  error.className = 'pmd-df-open-error';
  error.hidden = true;

  let removeKeys = (): void => {};
  const close = (): void => {
    if (!open) return;
    open = false;
    popOverlay(token);
    overlay.remove();
    removeKeys();
    restoreFocus();
  };

  const go = document.createElement('button');
  go.type = 'button';
  go.className = 'pmd-text-prompt-ok';
  go.textContent = 'Open Downfile window';
  const refresh = (): void => {
    const same = from && to && from.path === to.path;
    error.hidden = !same;
    if (same) error.textContent = 'Choose two different files.';
    go.disabled = !from || !to || !!same;
  };

  const row = (label: string, hint: string, set: (p: Picked | null) => void): HTMLElement => {
    const wrap = document.createElement('div');
    wrap.className = 'pmd-df-open-row';
    const text = document.createElement('div');
    text.className = 'pmd-df-open-text';
    const title = document.createElement('div');
    title.className = 'pmd-df-open-label';
    title.textContent = label;
    const name = document.createElement('div');
    name.className = 'pmd-df-open-name';
    name.textContent = hint;
    text.append(title, name);
    const pick = document.createElement('button');
    pick.type = 'button';
    pick.className = 'pmd-route-cancel pmd-df-open-pick';
    pick.textContent = 'Choose…';
    pick.addEventListener('click', () => {
      void (async () => {
        let opened;
        try {
          opened = await getHost().openFile({ filters: FILTERS });
        } catch (err) {
          showToast(`Couldn't read that file: ${err instanceof Error ? err.message : String(err)}`);
          return;
        }
        if (!opened) return;
        const path = typeof opened.handle === 'string' ? opened.handle : '';
        if (!path || !formatOf(opened.name)) {
          showToast('Choose a .cmir or .docx file.');
          return;
        }
        if (ownHandles().includes(path) || (await isFileOpenInAnotherWindow(path))) {
          set(null);
          name.textContent = `“${opened.name}” is open in a CardMirror window. Close it there first.`;
          name.classList.add('pmd-df-open-name-bad');
          refresh();
          return;
        }
        set({ name: opened.name, path, bytes: opened.bytes });
        name.textContent = path;
        name.title = path;
        name.classList.remove('pmd-df-open-name-bad');
        refresh();
      })();
    });
    wrap.append(text, pick);
    return wrap;
  };
  dialog.append(
    row('Downfile from', 'The canon file. It is only read, never changed.', (p) => (from = p)),
    row('Downfile to', 'Your copy. Accepted differences are made here; save it as you would any document.', (p) => (to = p)),
    error,
  );

  const buttons = document.createElement('div');
  buttons.className = 'pmd-text-prompt-buttons';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'pmd-route-cancel';
  cancel.textContent = 'Cancel';
  cancel.addEventListener('click', close);
  go.addEventListener('click', () => {
    if (!from || !to) return;
    const canon = from;
    const mine = to;
    close();
    void getHost()
      .spawnWindow({
        filename: mine.name,
        bytes: mine.bytes,
        handle: mine.path,
        format: formatOf(mine.name),
        uid: null,
        downfile: { fromPath: canon.path, fromName: canon.name },
      })
      .catch((err: unknown) => showToast(`Couldn't open the Downfile window: ${err instanceof Error ? err.message : String(err)}`));
  });
  buttons.append(cancel, go);
  dialog.appendChild(buttons);

  overlay.addEventListener('click', (e) => {
    if (isBackdropClick(e, overlay)) close();
  });
  document.body.appendChild(overlay);
  removeKeys = installModalKeys(dialog, token, (e) => {
    if (e.key === 'Escape') {
      close();
      return true;
    }
    return false;
  });
  refresh();
  armDialogFocus(dialog, 'dialog', 'Downfile');
}
