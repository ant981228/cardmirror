/**
 * Putting a slice on the dropzone shelf — one shelf row per piece (each
 * heading with its section, each loose card), which is what dragging
 * the same content onto the shelf does. Shared by Send to Dropzone (a
 * document's selection) and the "Send to dropzone" buttons in the Inbox
 * and Manage Quick Cards (a whole stored card).
 */

import type { Slice } from 'prosemirror-model';
import { dropzoneStore, deriveDropzoneLabel } from './dropzone-store.js';
import { splitSendSlice } from './speech-doc-send.js';
import { settings } from './settings.js';

/** Whether the shelf is switched on (Settings). The buttons that send
 *  to it are live only then. */
export function dropzoneEnabled(): boolean {
  return settings.get('showDropzonePill') === true;
}

/** Add already-split pieces to the shelf. */
export async function addPiecesToDropzone(pieces: readonly Slice[]): Promise<number> {
  for (const slice of pieces) {
    const first = slice.content.firstChild;
    const type = first ? first.type.name : 'text';
    await dropzoneStore.add({
      id: `dz-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      label: deriveDropzoneLabel(slice, type),
      type,
      sliceJson: slice.toJSON(),
      createdAt: Date.now(),
    });
  }
  return pieces.length;
}

/** Split `slice` into its pieces and add them to the shelf. Returns how
 *  many rows were added. */
export function sendSliceToDropzone(slice: Slice): Promise<number> {
  return addPiecesToDropzone(splitSendSlice(slice));
}
