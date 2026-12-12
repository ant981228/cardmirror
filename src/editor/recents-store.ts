/**
 * Recent files store for the home screen.
 *
 * "Recent" means most recently OPENED OR SAVED. Opening a file, Save
 * As, an export and (since 2026-12) an ordinary save all move a file to
 * the top; so does an autosave, at most once every few minutes per file
 * (`recordRecentSave`). Before that only opens and Save As counted, so
 * a file edited and saved all day sat wherever it was when it was
 * opened, and sank as other files were opened.
 *
 * Persisted to `localStorage` (survives restarts; shared across
 * same-session Electron windows). Each entry records the file's
 * path handle (a string path on Electron), filename, format, and the
 * time it last moved to the top (`lastOpenedAt`; the name predates
 * saves counting).
 *
 * Reopen support is host-dependent:
 *   - Electron: `handle` is an absolute path string → the home
 *     screen reads it back via `host.readFileAtPath`.
 *   - Web: the File System Access API hands back a
 *     `FileSystemFileHandle` that can't be JSON-serialized, so web
 *     entries are recorded with `handle: null` — they show in the
 *     list (filename + timestamp) but can't be reopened directly.
 *     (A future pass could persist handles via IndexedDB.)
 *
 * The store is deliberately tiny — capped at MAX_RECENTS, newest
 * first, de-duplicated by handle (or by filename when handle is
 * null).
 *
 * EXPORTS HAVE THEIR OWN LIST. A send version, read version, marked
 * version or custom copy is a second file written from the working
 * document. They used to go on the recents list "so they are
 * reachable", which meant every send pushed a working file off a list
 * of ten. They now go to a separate list of MAX_RECENT_EXPORTS, shown
 * as "Recent exports" below Sessions on the home screen: still
 * reachable, no longer competing with the files being worked on.
 * Opening an export from there makes it an ordinary recent, like any
 * opened file.
 */

const STORAGE_KEY = 'pmd-recent-files';
const MAX_RECENTS = 10;
const EXPORTS_STORAGE_KEY = 'pmd-recent-exports';
export const MAX_RECENT_EXPORTS = 5;

export interface RecentFile {
  /** Absolute path on Electron; null on web (unserializable
   *  FileSystemFileHandle). */
  handle: string | null;
  filename: string;
  format: 'cmir' | 'docx' | null;
  /** When the file last moved to the top: opened, saved, or exported. */
  lastOpenedAt: number;
}

/** How often an AUTOSAVE may move its file back to the top. Autosave
 *  runs every few seconds while typing; rewriting the list (and the
 *  native Open Recent menu) that often would be noise. A save the user
 *  asked for always counts. */
export const AUTOSAVE_RECENT_INTERVAL_MS = 5 * 60 * 1000;

type Listener = (items: RecentFile[]) => void;

const listeners = new Set<Listener>();
const exportListeners = new Set<Listener>();

function read(key: string = STORAGE_KEY): RecentFile[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is RecentFile =>
        e &&
        typeof e === 'object' &&
        typeof e.filename === 'string' &&
        typeof e.lastOpenedAt === 'number',
    );
  } catch {
    return [];
  }
}

function write(items: RecentFile[], key: string = STORAGE_KEY): void {
  try {
    localStorage.setItem(key, JSON.stringify(items));
  } catch {
    // Storage disabled / quota — the in-memory list still drives
    // the current window; we just lose cross-restart persistence.
  }
  for (const fn of key === EXPORTS_STORAGE_KEY ? exportListeners : listeners) fn(items);
}

const sameFile = (a: RecentFile, b: RecentFile): boolean =>
  a.handle != null && b.handle != null
    ? a.handle === b.handle
    : a.handle == null && b.handle == null && a.filename === b.filename;

/** Current recents, newest first. */
export function listRecents(): RecentFile[] {
  return read();
}

/** Record a file as recently opened. De-dups by handle (falling
 *  back to filename when handle is null), moves the entry to the
 *  front, and trims to MAX_RECENTS. No-op for unsaved docs
 *  (filename empty). */
export function recordRecent(file: {
  handle: string | null;
  filename: string | null;
  format: 'cmir' | 'docx' | null;
}): void {
  if (!file.filename) return;
  const entry: RecentFile = {
    handle: file.handle,
    filename: file.filename,
    format: file.format,
    lastOpenedAt: Date.now(),
  };
  const next = [entry, ...read().filter((e) => !sameFile(e, entry))].slice(
    0,
    MAX_RECENTS,
  );
  write(next);
}

/** Current recent exports, newest first. */
export function listRecentExports(): RecentFile[] {
  return read(EXPORTS_STORAGE_KEY);
}

/** Record a file written as an EXPORT of the working document (a send,
 *  read, marked or custom copy). Same rules as `recordRecent`, on the
 *  exports list. */
export function recordRecentExport(file: {
  handle: unknown;
  filename: string | null;
  format: 'cmir' | 'docx' | null;
}): void {
  if (!file.filename) return;
  const entry: RecentFile = {
    handle: typeof file.handle === 'string' && file.handle ? file.handle : null,
    filename: file.filename,
    format: file.format,
    lastOpenedAt: Date.now(),
  };
  write(
    [entry, ...read(EXPORTS_STORAGE_KEY).filter((e) => !sameFile(e, entry))].slice(0, MAX_RECENT_EXPORTS),
    EXPORTS_STORAGE_KEY,
  );
}

export function clearRecentExports(): void {
  write([], EXPORTS_STORAGE_KEY);
}

export function subscribeRecentExports(fn: Listener): () => void {
  exportListeners.add(fn);
  return () => exportListeners.delete(fn);
}

/**
 * A file was saved in place: move it to the top of recents. A manual
 * save always does; an autosave (`auto`) does at most once per
 * `AUTOSAVE_RECENT_INTERVAL_MS`, and never when the file is already on
 * top (nothing would change, so nothing is written).
 */
export function recordRecentSave(
  file: { handle: unknown; filename: string | null; format: 'cmir' | 'docx' | null },
  opts: { auto: boolean },
): void {
  if (!file.filename) return;
  const handle = typeof file.handle === 'string' && file.handle ? file.handle : null;
  if (opts.auto) {
    const items = read();
    const at = items.findIndex((e) =>
      handle != null ? e.handle === handle : e.handle == null && e.filename === file.filename,
    );
    if (at === 0) return;
    if (at > 0 && Date.now() - items[at]!.lastOpenedAt < AUTOSAVE_RECENT_INTERVAL_MS) return;
  }
  recordRecent({ handle, filename: file.filename, format: file.format });
}

/** Drop a recent entry by handle (used to prune a stale entry the
 *  home screen failed to reopen). */
export function removeRecent(handle: string | null): void {
  if (handle == null) return;
  write(read().filter((e) => e.handle !== handle));
  // The same file may be listed as an export; it is just as gone there.
  const exports = read(EXPORTS_STORAGE_KEY);
  if (exports.some((e) => e.handle === handle)) {
    write(
      exports.filter((e) => e.handle !== handle),
      EXPORTS_STORAGE_KEY,
    );
  }
}

/** Take one entry off the Recent list (the user's ✕ on its row). Only
 *  that list: the same file under Recent exports stays. */
export function forgetRecent(entry: RecentFile): void {
  write(read().filter((e) => !sameFile(e, entry)));
}

/** Take one entry off the Recent exports list. */
export function forgetRecentExport(entry: RecentFile): void {
  write(
    read(EXPORTS_STORAGE_KEY).filter((e) => !sameFile(e, entry)),
    EXPORTS_STORAGE_KEY,
  );
}

export function clearRecents(): void {
  write([]);
}

export function subscribeRecents(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Cross-window sync: a write from ANOTHER window arrives as a DOM
// `storage` event (it never fires in the writing window, which already
// notified its own listeners in write()) — the same mechanism settings
// rely on to sync across windows. Without this, a home screen sitting
// visible while a second window opens files shows a stale list until
// re-shown. A null key is a wholesale localStorage.clear(): recents
// were part of it, so re-read then too.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY || e.key === null) {
      const items = read();
      for (const fn of listeners) fn(items);
    }
    if (e.key === EXPORTS_STORAGE_KEY || e.key === null) {
      const items = read(EXPORTS_STORAGE_KEY);
      for (const fn of exportListeners) fn(items);
    }
  });
}
