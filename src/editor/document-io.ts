/**
 * The platform operations a DocumentHost performs on a file: the pieces
 * with UI or app-data side effects (the slow-save watchdog chip, the
 * disk badge, the version-history store), kept out of document-host.ts
 * so the host itself stays free of DOM code and easy to test.
 *
 * Both shells hand `documentIo` to their hosts.
 */

import { getHost } from './host/index.js';
import { awaitWithSaveWatchdog } from './save-watchdog.js';
import { noteSavedInPlace } from './disk-conflict.js';
import { maybeSnapshotVersion, type SnapshotTrigger } from './version-history.js';
import { isFileChangedOnDiskError } from './error-surface.js';

export interface DocumentIo {
  /** Whether this platform can write a file in place at all. */
  supportsInPlaceSave(): boolean;
  /** Offer the bytes about to be written to the version-history
   *  store. Before the write, deliberately: a save whose destination
   *  is wedged still leaves a recoverable version. */
  snapshotVersion(docId: string | null, bytes: Uint8Array, trigger: SnapshotTrigger): void;
  /** Write `bytes` to `handle` as a BACKGROUND save: under the
   *  slow-save watchdog without its dialog (never a modal mid-typing;
   *  the 10s chip still turns a hung write on a stalled sync folder
   *  into feedback instead of silence). */
  writeInPlaceQuietly(handle: unknown, bytes: Uint8Array, displayName: string): Promise<void>;
  /** The write was refused because the file changed on disk under us
   *  (or this window holds no baseline for it). */
  isChangedOnDisk(err: unknown): boolean;
}

export const documentIo: DocumentIo = {
  supportsInPlaceSave: () => getHost().supportsInPlaceSave,
  snapshotVersion: (docId, bytes, trigger) => maybeSnapshotVersion(docId, bytes, trigger),
  async writeInPlaceQuietly(handle, bytes, displayName) {
    await awaitWithSaveWatchdog(getHost().saveExisting(handle, bytes), displayName, {
      escalate: false,
    });
    if (typeof handle === 'string') noteSavedInPlace(handle);
  },
  isChangedOnDisk: (err) => isFileChangedOnDiskError(err),
};
