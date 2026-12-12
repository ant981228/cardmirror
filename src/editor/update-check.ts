/**
 * The manual "is there a newer CardMirror?" check, shared by the
 * Settings button and the Check for CardMirror Updates command. Asks
 * the desktop host and says what it found in a toast. Desktop only; the
 * web edition and Lite never check.
 */

import { getElectronHost } from './host/index.js';
import { isLiteBuild } from './lite.js';
import { showToast } from './toast.js';

export function canCheckForUpdates(): boolean {
  return getElectronHost() !== null && !isLiteBuild();
}

let checking: Promise<void> | null = null;

/** Run one check and report it. A second call while one is running
 *  joins it rather than starting another. */
export function checkForUpdatesNow(): Promise<void> {
  const host = getElectronHost();
  if (!host || isLiteBuild()) {
    showToast('Update checks are only available in the desktop app.');
    return Promise.resolve();
  }
  return (checking ??= host
    .checkForUpdates()
    .then((result) => {
      if (result.status === 'latest') {
        showToast("You're on the latest version.");
      } else if (result.status === 'updating') {
        // Every platform stages in the background; the chip appears when
        // the update is ready.
        showToast('Update available — downloading in the background; watch for the status-bar chip.');
      } else if (result.status === 'dev') {
        showToast('Update checks are only active in packaged builds.');
      } else {
        showToast(`Update check failed: ${result.message ?? 'unknown error'}`);
      }
    })
    // The main process can be older than this window (a renderer
    // hot-reload without an Electron restart leaves no handler), in
    // which case the call rejects.
    .catch((err: unknown) => {
      showToast(`Update check failed: ${err instanceof Error ? err.message : String(err)}`);
    })
    .finally(() => {
      checking = null;
    }));
}
