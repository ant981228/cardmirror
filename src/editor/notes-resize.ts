/**
 * The notes box at the bottom of the Inbox and of Manage Quick Cards
 * sits against the window's bottom edge, so it can only grow UPWARD.
 * A textarea's own resize grip is at its bottom-right corner and pulls
 * downward — the wrong corner and the wrong direction here. This puts a
 * grip at the TOP-right of the notes area instead: drag it up to make
 * the box taller, down to make it shorter.
 *
 * The height is remembered (per `storageKey`) across messages / cards
 * and across openings.
 */

const MIN_HEIGHT = 52;

function readHeight(key: string): number | null {
  try {
    const n = Number(localStorage.getItem(key));
    return Number.isFinite(n) && n >= MIN_HEIGHT ? n : null;
  } catch {
    return null;
  }
}

/** Add the top-right grip to `labelRow` (the notes area's heading row)
 *  and make it resize `textarea`. Returns the grip. */
export function attachNotesResize(labelRow: HTMLElement, textarea: HTMLTextAreaElement, storageKey: string): HTMLElement {
  textarea.style.resize = 'none';
  const saved = readHeight(storageKey);
  if (saved !== null) textarea.style.height = `${saved}px`;

  const grip = document.createElement('span');
  grip.className = 'pmd-notes-resize';
  grip.title = 'Drag up or down to resize the notes box';
  grip.setAttribute('role', 'separator');
  grip.setAttribute('aria-orientation', 'horizontal');
  grip.setAttribute('aria-label', 'Resize the notes box');
  labelRow.appendChild(grip);

  grip.addEventListener('pointerdown', (down) => {
    if (down.button !== 0) return;
    down.preventDefault(); // not a click on the label (which would focus the box)
    down.stopPropagation();
    const startY = down.clientY;
    const startHeight = textarea.getBoundingClientRect().height || MIN_HEIGHT;
    // Never more than 60% of the window: the message stays visible.
    const max = Math.max(MIN_HEIGHT, Math.round(window.innerHeight * 0.6));
    document.documentElement.classList.add('pmd-notes-resizing');
    let height = startHeight;
    const onMove = (e: PointerEvent): void => {
      // Up (a smaller clientY) is taller.
      height = Math.round(Math.min(max, Math.max(MIN_HEIGHT, startHeight + (startY - e.clientY))));
      textarea.style.height = `${height}px`;
    };
    const onUp = (): void => {
      document.removeEventListener('pointermove', onMove, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('pointercancel', onUp, true);
      document.documentElement.classList.remove('pmd-notes-resizing');
      try {
        localStorage.setItem(storageKey, String(height));
      } catch {
        /* storage unavailable: the size lasts this opening */
      }
    };
    document.addEventListener('pointermove', onMove, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onUp, true);
  });
  // The grip lives inside the <label>: a click on it must not focus the box.
  grip.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  return grip;
}
