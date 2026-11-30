/**
 * The platform operations a DocumentHost performs on a file: the pieces
 * with UI or app-data side effects (the slow-save watchdog chip, the
 * disk badge, the version-history store), kept out of document-host.ts
 * so the host itself stays free of DOM code and easy to test.
 *
 * Both shells hand `documentIo` to their hosts.
 */

import { getHost } from './host/index.js';
import { awaitWithSaveWatchdog, warnIfSlow } from './save-watchdog.js';
import { noteSavedInPlace } from './disk-conflict.js';
import { maybeSnapshotVersion, type SnapshotBytes, type SnapshotTrigger } from './version-history.js';
import { isFileChangedOnDiskError } from './error-surface.js';
import { settings } from './settings.js';
import { appVersion } from './install-info.js';
import type { WorkingCopyDocxOptions } from './working-copy.js';

export interface DocumentIo {
  /** Whether this platform can write a file in place at all. */
  supportsInPlaceSave(): boolean;
  /** Offer the bytes about to be written to the version-history
   *  store. Before the write, deliberately: a save whose destination
   *  is wedged still leaves a recoverable version. */
  snapshotVersion(docId: string | null, bytes: SnapshotBytes, trigger: SnapshotTrigger): void;
  /** Write `bytes` to `handle` as a BACKGROUND save: under the
   *  slow-save watchdog without its dialog (never a modal mid-typing;
   *  the 10s chip still turns a hung write on a stalled sync folder
   *  into feedback instead of silence). */
  writeInPlaceQuietly(handle: unknown, bytes: Uint8Array, displayName: string): Promise<void>;
  /** Write `bytes` to `handle` as a save the user ASKED for: under the
   *  full watchdog — a write that hangs (cloud-sync placeholder
   *  hydration stalling) warns at 10s and at 30s offers Save As.
   *  Resolves 'saveAs' when the user took that offer. `force` writes
   *  over a file that changed on disk. */
  writeInPlace(
    handle: unknown,
    bytes: Uint8Array,
    filename: string | null,
    opts?: { force?: boolean },
  ): Promise<'done' | 'saveAs'>;
  /** Ask the user where to put a new file and write `bytes` there (the
   *  platform's Save dialog and the write are one operation). Null
   *  when the user cancelled. `nearPath` opens the dialog beside that
   *  path. */
  saveAs(
    suggestedName: string,
    bytes: Uint8Array,
    opts: { filters: { name: string; extensions: string[] }[]; nearPath?: string },
  ): Promise<{ name: string; handle: unknown } | null>;
  /** Surface a slow step that precedes the write (serializing a big
   *  document) instead of waiting on it silently. */
  warnIfSlow<T>(work: Promise<T>, filename: string | null): Promise<T>;
  /** What a `.docx` working file is written with. */
  docxOptions(): WorkingCopyDocxOptions;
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
  async writeInPlace(handle, bytes, filename, opts) {
    const result = await awaitWithSaveWatchdog(
      getHost().saveExisting(handle, bytes, opts?.force ? { force: true } : undefined),
      filename,
      { escalate: true },
    );
    if (result === 'done' && typeof handle === 'string') noteSavedInPlace(handle);
    return result;
  },
  async saveAs(suggestedName, bytes, opts) {
    const result = await getHost().saveAs(suggestedName, bytes, opts);
    return result ? { name: result.name, handle: result.handle ?? null } : null;
  },
  warnIfSlow: (work, filename) => warnIfSlow(work, filename),
  docxOptions: () => ({
    defaultFont: settings.get('bodyFont'),
    generator: { application: 'CardMirror', version: appVersion },
  }),
  isChangedOnDisk: (err) => isFileChangedOnDiskError(err),
};
