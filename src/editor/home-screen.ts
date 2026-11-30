/**
 * App home / start screen.
 *
 * A full-window view shown when the app launches without a
 * document, when the last open doc is closed, or via the Home
 * affordance in the chrome. Offers the primary entry points —
 * New document, Open, Compare documents — plus recently opened
 * files, utility groups (Clean / Convert / Compress / Quick
 * Cards), and the Learn section (spaced-repetition review).
 *
 * Visibility is driven by the `pmd-home-active` class on
 * `documentElement`: CSS hides the ribbon / nav pane / editor /
 * status bar while it's set, and reveals `.pmd-home-screen`.
 * The screen itself is mounted once and toggled.
 *
 * All actions are host-agnostic callbacks supplied by the
 * renderer (index.ts), which owns the actual new-doc / open /
 * load-in-place logic.
 */

import { appVersion } from './install-info.js';
import {
  listRecents,
  subscribeRecents,
  clearRecents,
  type RecentFile,
} from './recents-store.js';
import {
  lastWorkspace,
  savedLayout,
  clearSavedLayout,
  subscribeLastWorkspace,
  clearLastWorkspace,
  type WorkspaceSnapshot,
  type WorkspaceWindow,
} from './workspace-store.js';
import {
  listRecentWorkspaces,
  removeRecentWorkspace,
  clearRecentWorkspaces,
  subscribeRecentWorkspaces,
  type RecentWorkspace,
} from './recent-workspaces-store.js';
import { learnStore, localToday } from './learn-store-host.js';
import { getElectronHost } from './host/index.js';
import { displayFilename } from './platform.js';
import { openLearnSession } from './learn-session-ui.js';
import { openLearnManage } from './learn-manage-ui.js';
import type { Scope } from './learn-store.js';
import { isAnyOverlayOpen } from './overlay-stack.js';
import { isEditableTarget } from './editable-target.js';
import { collabEnabled } from './collab/collab-gate.js';
import {
  listSessionRecords,
  deleteSessionRecord,
  deleteRecentRoom,
  subscribeSessionRecords,
  type PersistedSessionRecord,
} from './collab/collab-store.js';
import { endRoomOnRelay } from './collab/collab-relay.js';
import { promptForRouteChoice } from './text-prompt.js';
import { showToast } from './toast.js';

export interface HomeScreenCallbacks {
  newDoc: () => void;
  open: () => void;
  /** Reopen a recent file in-place. The renderer reads the
   *  handle, mounts the doc, and prunes the entry on failure. */
  openRecent: (recent: RecentFile) => void;
  /** Reopen the ticked windows of the last saved workspace: each one's
   *  documents, in the layout it had. Omitted on hosts that can't reopen by
   *  path (the web edition), in which case the Last workspace section isn't
   *  rendered. */
  reopenWorkspaceWindows?: (wins: WorkspaceWindow[]) => void;
  /** Reopen a recently closed multi-pane workspace, offered inline in
   *  the unified Recent list alongside plain recent files. Omitted on
   *  hosts that can't reopen by path (the web edition), in which case
   *  no workspace rows are rendered there. */
  reopenRecentWorkspace?: (ws: RecentWorkspace) => void;
  /** Open the Quick Cards manage overlay. */
  manageQuickCards: () => void;
  /** Open the Settings panel. Rendered as its own labeled group in the
   *  slot beside Learn (the last tile, so number key 9 in the normal
   *  desktop layout); omitted → no tile. Until 2026-09-21 the home screen
   *  reached Settings only through the command bar. */
  openSettings?: () => void;
  /** Wire the home screen's update button (same states and click
   *  action as the status-bar update chip, which home covers). Called
   *  once at mount with the hidden button; omitted → it stays hidden. */
  mountUpdateChip?: (el: HTMLButtonElement) => void;
  /** Open the .docx style cleaner. Electron-only (recursive folder I/O +
   *  write-to-path), like bulkConvert; omitted on the web edition. */
  clean?: () => void;
  /** Open the bulk .docx↔.cmir converter. Omitted (undefined) on
   *  hosts that can't do recursive folder I/O (the web edition), in
   *  which case the button isn't shown. */
  bulkConvert?: () => void;
  /** Open "Compare documents" — a line-by-line text diff of two picked
   *  files. Host-agnostic (just `openFile()` twice), unlike Clean/
   *  Convert/Compress, so always present rather than optional. */
  compareDocuments: () => void;
  /** Open the (temporary) bulk-compress migration tool. Electron-only,
   *  same as bulkConvert. */
  bulkCompress?: () => void;
  /** Resume a persisted collaboration session in this window (M3).
   *  Only consulted while the collab gate is open. */
  resumeSession?: (roomId: string) => void;
}

class HomeScreen {
  private root!: HTMLDivElement;
  private recentsEl!: HTMLDivElement;
  private workspaceSection!: HTMLElement;
  private workspaceHeader!: HTMLElement;
  private workspaceEl!: HTMLDivElement;
  /** The saved layout, under the actual last workspace in the same section. */
  private layoutEl!: HTMLDivElement;
  /** Which windows of the Last workspace are ticked (indexes into the
   *  snapshot's windows). Lives on the screen, not in the store: it starts
   *  all ticked for every new snapshot (`for`) and survives a re-render of the
   *  same one. The saved layout keeps its own. */
  private workspaceTicks: { ticked: Set<number>; for: number | null } = { ticked: new Set(), for: null };
  private layoutTicks: { ticked: Set<number>; for: number | null } = { ticked: new Set(), for: null };
  private sessionsSection!: HTMLElement;
  private sessionsEl!: HTMLDivElement;
  private learnEl!: HTMLDivElement;
  private backBtn!: HTMLButtonElement;
  private callbacks: HomeScreenCallbacks | null = null;
  private unsubscribe: (() => void) | null = null;
  private visible = false;
  /** Whether the current showing was opened over a live document
   *  (Home button) vs. over a blank starter (launch / close-doc).
   *  Drives the "Back to document" affordance + Esc dismissal. */
  private canReturnToDoc = false;
  /** Index-aligned action runners for the 1 / 2 / 3 shortcuts. */
  private actionRunners: Array<() => void> = [];
  private pillDockEl: HTMLDivElement | null = null;
  private visibilityListeners: Array<(visible: boolean) => void> = [];

  /** Bottom-centered strip on the home overlay that hosts the receive
   *  pill while home is visible (the pill is re-parented in, so its
   *  position is the hub's own layout — not wherever the editor layer
   *  underneath happened to anchor the pill tray). Null before mount. */
  pillDock(): HTMLElement | null {
    return this.pillDockEl;
  }

  /** Notified on every show/hide TRANSITION (not on redundant calls).
   *  Used to move the receive pill between the editor tray and the
   *  home dock without home-screen knowing about pairing. */
  onVisibilityChange(cb: (visible: boolean) => void): void {
    this.visibilityListeners.push(cb);
  }

  private notifyVisibility(visible: boolean): void {
    for (const cb of this.visibilityListeners) cb(visible);
  }

  mount(parent: HTMLElement, callbacks: HomeScreenCallbacks): void {
    this.callbacks = callbacks;

    this.root = document.createElement('div');
    this.root.className = 'pmd-home-screen';
    this.root.hidden = true;

    this.pillDockEl = document.createElement('div');
    this.pillDockEl.className = 'pmd-home-pill-dock';
    this.root.appendChild(this.pillDockEl);

    const inner = document.createElement('div');
    inner.className = 'pmd-home-inner';
    this.root.appendChild(inner);

    const header = document.createElement('header');
    header.className = 'pmd-home-header';
    const headerNav = document.createElement('div');
    headerNav.className = 'pmd-home-header-nav';
    // "Back to document" — only meaningful when home was opened
    // over a live doc (Home button). Hidden otherwise.
    this.backBtn = document.createElement('button');
    this.backBtn.type = 'button';
    this.backBtn.className = 'pmd-home-back';
    this.backBtn.textContent = '← Back to document';
    this.backBtn.hidden = true;
    this.backBtn.addEventListener('click', () => this.hide());
    headerNav.appendChild(this.backBtn);
    const settingsBtn = document.createElement('button');
    settingsBtn.type = 'button';
    settingsBtn.className = 'pmd-home-settings';
    settingsBtn.textContent = 'Settings';
    settingsBtn.title = 'Open settings';
    settingsBtn.addEventListener('click', () => {
      void import('./settings-ui.js').then((m) => m.openSettings());
    });
    headerNav.appendChild(settingsBtn);
    header.appendChild(headerNav);
    const title = document.createElement('h1');
    title.className = 'pmd-home-title';
    title.textContent = 'CardMirror';
    // The version, small and grey, right after the name.
    const version = document.createElement('span');
    version.className = 'pmd-home-version';
    version.textContent = `v${appVersion}`;
    version.title = `CardMirror version ${appVersion}`;
    title.appendChild(version);
    header.appendChild(title);
    const tagline = document.createElement('p');
    tagline.className = 'pmd-home-tagline';
    tagline.textContent = 'Open a document to start, or pick up where you left off.';
    header.appendChild(tagline);
    // Update button — the status-bar chip is under the overlay, so an
    // update would otherwise need a document open to install. Hidden
    // until the host reports one.
    const updateBtn = document.createElement('button');
    updateBtn.type = 'button';
    updateBtn.className = 'pmd-home-update';
    updateBtn.hidden = true;
    header.appendChild(updateBtn);
    callbacks.mountUpdateChip?.(updateBtn);
    inner.appendChild(header);

    // Number-key actions: the 1..N shortcuts (see onKeyDown), in reading
    // order down the page — 1-3 primary action cards, then the utilities
    // that are actually present. The array is built to MATCH the rendered
    // tiles below (same conditions), so the shortcuts REFLOW with them:
    // e.g. with Bulk Compress gated off, Manage quick cards is 6 (not 7)
    // and the tiles close the gap. The top three keep stable indices 0-2
    // (referenced just below when building their cards).
    const runners: Array<() => void> = [
      () => this.callbacks?.newDoc(),
      () => this.callbacks?.open(),
      () => this.callbacks?.compareDocuments(),
    ];
    if (callbacks.clean) runners.push(() => this.callbacks?.clean?.());
    if (callbacks.bulkConvert) runners.push(() => this.callbacks?.bulkConvert?.());
    if (callbacks.bulkCompress) runners.push(() => this.callbacks?.bulkCompress?.());
    runners.push(() => this.callbacks?.manageQuickCards());
    runners.push(() => {
      if (learnStore.totalCount({ kind: 'all' }) > 0) {
        openLearnSession({ kind: 'all' }, { title: 'Review — all' });
      }
    });
    // Manage is always reachable — even with zero cards, the user may
    // want to import flashcards from a file.
    runners.push(() => openLearnManage());
    // Settings — the last tile (9 in the normal layout).
    if (callbacks.openSettings) runners.push(() => this.callbacks?.openSettings?.());
    this.actionRunners = runners;
    const actions = document.createElement('div');
    actions.className = 'pmd-home-actions';
    actions.appendChild(
      this.actionCard('New document', 'Create a new document.', this.actionRunners[0]!),
    );
    actions.appendChild(
      this.actionCard('Open…', 'Browse for a .cmir or .docx file.', this.actionRunners[1]!),
    );
    // Compare — line-by-line text diff of two picked files. Works the same on
    // every host (no folder-recursive I/O involved), so it's always rendered,
    // unlike Clean/Convert/Compress below.
    actions.appendChild(
      this.actionCard(
        'Compare documents',
        'See a line-by-line diff between two .cmir or .docx files.',
        this.actionRunners[2]!,
      ),
    );
    inner.appendChild(actions);

    // Last workspace — "pick up where you left off", above Recent
    // because it restores a whole working set in one click where
    // Recent reopens one file. Hidden when there's no snapshot, and
    // omitted entirely on hosts that can't reopen by path.
    this.workspaceSection = document.createElement('section');
    this.workspaceSection.className = 'pmd-home-workspace-section';
    this.workspaceSection.hidden = true;
    const wsHeader = document.createElement('div');
    wsHeader.className = 'pmd-home-recents-header';
    const wsTitle = document.createElement('h2');
    wsTitle.className = 'pmd-home-section-title';
    wsTitle.textContent = 'Last workspace';
    wsHeader.appendChild(wsTitle);
    const wsForget = document.createElement('button');
    wsForget.type = 'button';
    wsForget.className = 'pmd-home-recents-clear';
    wsForget.textContent = 'Forget';
    wsForget.title = 'Forget the saved workspace';
    wsForget.addEventListener('click', () => clearLastWorkspace());
    wsHeader.appendChild(wsForget);
    this.workspaceHeader = wsHeader;
    this.workspaceSection.appendChild(wsHeader);
    this.workspaceEl = document.createElement('div');
    this.workspaceEl.className = 'pmd-home-workspace';
    this.workspaceSection.appendChild(this.workspaceEl);
    // The layout the user saved on purpose (Save Current Layout in the ribbon's
    // right-click menu): always listed, at the bottom, under the actual last workspace.
    this.layoutEl = document.createElement('div');
    this.layoutEl.className = 'pmd-home-workspace pmd-home-layout';
    this.layoutEl.hidden = true;
    this.workspaceSection.appendChild(this.layoutEl);
    inner.appendChild(this.workspaceSection);

    // Recent — unified list of recently opened single files AND recently
    // closed multi-pane workspaces (2+ docs), interleaved newest-first by
    // timestamp (renderRecents()). A workspace entry gets the same-sized
    // row as a file, instead of being pushed into its own cramped
    // secondary section, so a 1.10.0-era "reopen this workspace"
    // suggestion is exactly as visible as a plain recent file.
    const recentsSection = document.createElement('section');
    recentsSection.className = 'pmd-home-recents-section';
    const recentsHeader = document.createElement('div');
    recentsHeader.className = 'pmd-home-recents-header';
    const recentsTitle = document.createElement('h2');
    recentsTitle.className = 'pmd-home-section-title';
    recentsTitle.textContent = 'Recent';
    recentsHeader.appendChild(recentsTitle);
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'pmd-home-recents-clear';
    clearBtn.textContent = 'Clear';
    clearBtn.title = 'Clear recent files and workspaces';
    clearBtn.addEventListener('click', () => {
      clearRecents();
      clearRecentWorkspaces();
    });
    recentsHeader.appendChild(clearBtn);
    recentsSection.appendChild(recentsHeader);

    this.recentsEl = document.createElement('div');
    this.recentsEl.className = 'pmd-home-recents';
    recentsSection.appendChild(this.recentsEl);
    inner.appendChild(recentsSection);

    // Collaboration sessions — a DEDICATED section right below Recent,
    // deliberately NOT merged into the recents list: normal doc churn
    // caps recents at 6 and would displace a shared session, and a
    // session someone shared with you must never get lost. The list
    // scrolls when long (CSS max-height). Hidden entirely when the
    // collab gate is closed or no session records exist.
    this.sessionsSection = document.createElement('section');
    this.sessionsSection.className = 'pmd-home-sessions-section';
    this.sessionsSection.hidden = true;
    const sessionsTitle = document.createElement('h2');
    sessionsTitle.className = 'pmd-home-section-title';
    sessionsTitle.textContent = 'Sessions';
    this.sessionsSection.appendChild(sessionsTitle);
    this.sessionsEl = document.createElement('div');
    this.sessionsEl.className = 'pmd-home-sessions';
    this.sessionsSection.appendChild(this.sessionsEl);
    inner.appendChild(this.sessionsSection);

    // Utilities — below Recent. Each is its own labeled group (heading
    // + button) sitting side by side in a card-width grid. Order:
    // Clean, Convert, Compress (gated), Quick Cards, Learn — the same order
    // as the number-key runners above, so the two stay in sync and reflow
    // together: with Compress gated off, the shortcuts renumber.
    const qcSection = document.createElement('section');
    qcSection.className = 'pmd-home-qc-section';
    const qcGrid = document.createElement('div');
    qcGrid.className = 'pmd-home-qc-actions';
    // Electron does folder-recursive batches; the web edition does one file at a
    // time, so the copy differs. Both surfaces share the same card.
    const desktop = getElectronHost() !== null;
    // Clean — .docx style cleaner.
    if (callbacks.clean) {
      qcGrid.appendChild(
        labeledGroup(
          'Clean',
          this.actionCard(
            'Clean styles',
            desktop
              ? 'Clean a .docx file or folder’s styles to the Verbatim standard.'
              : 'Clean a .docx file’s styles to the Verbatim standard.',
            () => this.callbacks?.clean?.(),
          ),
        ),
      );
    }
    // Bulk convert — its own labeled group.
    if (callbacks.bulkConvert) {
      qcGrid.appendChild(
        labeledGroup(
          'Convert',
          this.actionCard(
            desktop ? 'Bulk convert' : 'Convert',
            desktop
              ? 'Batch-convert a file or folder between .docx and .cmir.'
              : 'Convert a file between .docx and .cmir.',
            () => this.callbacks?.bulkConvert?.(),
          ),
        ),
      );
    }
    // Bulk compress — retired early-alpha migration tool, present only
    // when the console gate is open (callbacks.bulkCompress supplied).
    if (callbacks.bulkCompress) {
      qcGrid.appendChild(
        labeledGroup(
          'Compress',
          this.actionCard(
            desktop ? 'Bulk compress' : 'Compress',
            desktop
              ? 'Shrink every .cmir in a folder (~10× smaller), in place.'
              : 'Shrink a .cmir file (~10× smaller).',
            () => this.callbacks?.bulkCompress?.(),
          ),
        ),
      );
    }
    qcGrid.appendChild(
      labeledGroup(
        'Quick Cards',
        this.actionCard(
          'Manage quick cards',
          'Browse, edit, import, and export your reusable snippets.',
          () => this.callbacks?.manageQuickCards(),
        ),
      ),
    );
    // Learn — spaced-repetition review, a two-column group to the right
    // of Quick Cards so the utilities fill two rows: Clean / Convert /
    // Compress, then Quick Cards / Learn. Content is rebuilt from the
    // learn store (due counts per scope) on store changes + each show.
    this.learnEl = document.createElement('div');
    this.learnEl.className = 'pmd-home-learn';
    const learnGroup = labeledGroup('Learn', this.learnEl);
    learnGroup.classList.add('pmd-home-labeled-learn');
    qcGrid.appendChild(learnGroup);
    // Settings — its own labeled group in the third column of the Learn
    // row (Learn spans two), so the panel is one click from home.
    if (callbacks.openSettings) {
      qcGrid.appendChild(
        labeledGroup(
          'Settings',
          this.actionCard(
            'Settings',
            'Appearance, keyboard shortcuts, files, and everything else.',
            () => this.callbacks?.openSettings?.(),
          ),
        ),
      );
    }
    qcSection.appendChild(qcGrid);
    inner.appendChild(qcSection);

    parent.appendChild(this.root);

    this.unsubscribe = subscribeRecents(() => this.renderRecents());
    subscribeRecentWorkspaces(() => this.renderRecents());
    subscribeLastWorkspace(() => this.renderWorkspace());
    this.renderWorkspace();
    learnStore.subscribe(() => this.renderLearn());
    subscribeSessionRecords(() => void this.renderSessions());
    this.renderRecents();
    void this.renderSessions();
    this.renderLearn();
  }

  /** Show the home screen. `canReturnToDoc` (default false) is set
   *  when invoked over a live document (the Home button) so the
   *  user can dismiss back to that doc via the Back button or Esc.
   *  On launch / close-doc there's nothing behind home, so it's
   *  left false and home is the only way forward. */
  show(opts: { canReturnToDoc?: boolean } = {}): void {
    // No-op when never mounted (multi-pane mode doesn't mount the
    // home screen). Lets the goHome ribbon command be a safe
    // no-op there rather than throwing on an undefined root.
    if (!this.root) return;
    this.canReturnToDoc = !!opts.canReturnToDoc;
    this.backBtn.hidden = !this.canReturnToDoc;
    if (this.visible) return;
    this.visible = true;
    this.root.hidden = false;
    document.documentElement.classList.add('pmd-home-active');
    document.addEventListener('keydown', this.onKeyDown);
    // Recents may have changed since last shown (another window
    // opened a file); re-read. Same for the learn counts (cards may
    // have been created while a doc was open).
    this.renderRecents();
    this.renderWorkspace();
    void this.renderSessions();
    this.renderLearn();
    this.notifyVisibility(true);
  }

  hide(): void {
    if (!this.visible) return;
    this.visible = false;
    this.root.hidden = true;
    document.documentElement.classList.remove('pmd-home-active');
    document.removeEventListener('keydown', this.onKeyDown);
    this.notifyVisibility(false);
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    // Stand down when a modal is layered over the home screen (the shared
    // overlay stack) or focus is in a text field (the command bar, a dialog
    // input). Otherwise the Esc / 1-9 shortcuts fire over the modal and swallow
    // number input the user meant for it.
    if (isAnyOverlayOpen() || isEditableTarget(e.target)) return;
    // Esc dismisses back to the document only when there's one to
    // return to. Otherwise Esc does nothing (home is the hub).
    if (e.key === 'Escape' && this.canReturnToDoc) {
      e.preventDefault();
      this.hide();
      return;
    }
    // Number keys trigger the actions in `actionRunners`, in the order the
    // tiles appear — so the mapping reflows when a gated tile (e.g. Bulk
    // Compress) is absent. Bare keys only — the home screen has no text
    // inputs to conflict with, but still ignore the chord variants so a
    // stray modifier doesn't fire an action unexpectedly.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // 0 is the tenth runner (it follows 9 on the number row), kept for any
    // layout that grows past nine tiles.
    const idx = { '1': 0, '2': 1, '3': 2, '4': 3, '5': 4, '6': 5, '7': 6, '8': 7, '9': 8, '0': 9 }[e.key];
    if (idx === undefined) return;
    const run = this.actionRunners[idx];
    if (run) {
      e.preventDefault();
      run();
    }
  };

  isVisible(): boolean {
    return this.visible;
  }

  // ---- Rendering ----------------------------------------------------

  private actionCard(
    title: string,
    sub: string,
    onClick: () => void,
    opts?: { disabled?: boolean },
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pmd-home-action';
    const t = document.createElement('span');
    t.className = 'pmd-home-action-title';
    t.textContent = title;
    btn.appendChild(t);
    const s = document.createElement('span');
    s.className = 'pmd-home-action-sub';
    s.textContent = sub;
    btn.appendChild(s);
    if (opts?.disabled) {
      btn.classList.add('pmd-home-action-disabled');
      btn.disabled = true;
    } else {
      btn.addEventListener('click', onClick);
    }
    return btn;
  }

  private workspaceRow(ws: RecentWorkspace): HTMLDivElement {
    const wrap = document.createElement('div');
    wrap.className = 'pmd-home-recent-workspace';

    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'pmd-home-workspace-open';
    const names = ws.docs.map((d) => stripKnownExt(displayFilename(d.filename)));
    row.title = names.join(' + ');

    const count = document.createElement('span');
    count.className = 'pmd-home-recent-format';
    count.textContent = `${ws.docs.length} DOCS`;
    row.appendChild(count);

    const name = document.createElement('span');
    name.className = 'pmd-home-recent-name';
    name.textContent = names.join('  +  ');
    row.appendChild(name);

    const meta = document.createElement('span');
    meta.className = 'pmd-home-recent-path';
    meta.textContent = `closed ${relativeTime(ws.closedAt)}`;
    row.appendChild(meta);

    row.addEventListener('click', () => this.callbacks?.reopenRecentWorkspace?.(ws));
    wrap.appendChild(row);

    const forget = document.createElement('button');
    forget.type = 'button';
    forget.className = 'pmd-home-session-forget';
    forget.textContent = '✕';
    forget.title = 'Remove this workspace suggestion';
    forget.setAttribute('aria-label', 'Remove this workspace suggestion');
    forget.addEventListener('click', (e) => {
      e.stopPropagation();
      removeRecentWorkspace(ws.id);
    });
    wrap.appendChild(forget);

    return wrap;
  }

  /** Rebuild the unified Recent list: recently opened single files and
   *  recently closed multi-pane workspaces (2+ docs), interleaved
   *  newest-first by timestamp so a workspace suggestion sits exactly
   *  where its recency puts it instead of being confined to its own
   *  section. Workspaces are omitted when the host can't reopen one
   *  (reopenRecentWorkspace undefined, e.g. the web edition). */
  private renderRecents(): void {
    const recents = listRecents();
    const workspaces = this.callbacks?.reopenRecentWorkspace ? listRecentWorkspaces() : [];
    this.recentsEl.innerHTML = '';
    if (recents.length === 0 && workspaces.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'pmd-home-recents-empty';
      empty.textContent = 'Nothing recent yet.';
      this.recentsEl.appendChild(empty);
      return;
    }
    const rows: Array<{ ts: number; el: HTMLElement }> = [
      ...recents.map((r) => ({ ts: r.lastOpenedAt, el: this.recentRow(r) })),
      ...workspaces.map((ws) => ({ ts: ws.closedAt, el: this.workspaceRow(ws) })),
    ];
    rows.sort((a, b) => b.ts - a.ts);
    for (const row of rows) this.recentsEl.appendChild(row.el);
  }

  /** Rebuild the Sessions section from the collab store. Hidden when
   *  the gate is closed or no records exist; otherwise one row per
   *  persisted session, newest first (the list scrolls via CSS). */
  private async renderSessions(): Promise<void> {
    if (!this.sessionsSection) return;
    if (!collabEnabled()) {
      this.sessionsSection.hidden = true;
      return;
    }
    const records = await listSessionRecords();
    this.sessionsSection.hidden = records.length === 0;
    this.sessionsEl.innerHTML = '';
    for (const r of records) {
      this.sessionsEl.appendChild(this.sessionRow(r));
    }
  }

  private sessionRow(record: PersistedSessionRecord): HTMLDivElement {
    const wrap = document.createElement('div');
    wrap.className = 'pmd-home-session';

    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'pmd-home-session-open';
    row.title = record.role === 'spectator' ? 'Watch this session again' : 'Resume this collaboration session';

    const chip = document.createElement('span');
    chip.className = 'pmd-home-recent-format pmd-home-session-role';
    chip.textContent = record.role === 'host' ? 'HOST' : record.role === 'spectator' ? 'WATCHING' : 'JOINED';
    row.appendChild(chip);

    const name = document.createElement('span');
    name.className = 'pmd-home-recent-name';
    name.textContent = record.docTitle || 'Collaboration session';
    name.title = name.textContent;
    row.appendChild(name);

    const meta = document.createElement('span');
    meta.className = 'pmd-home-recent-path';
    // "saved", not "synced": updatedAt is the local persist-write time, which
    // advances while fully offline.
    meta.textContent = `saved ${relativeTime(record.updatedAt)}`;
    row.appendChild(meta);

    row.addEventListener('click', () => this.callbacks?.resumeSession?.(record.roomId));
    wrap.appendChild(row);

    const forget = document.createElement('button');
    forget.type = 'button';
    forget.className = 'pmd-home-session-forget';
    forget.textContent = '✕';
    forget.title =
      record.role === 'host'
        ? 'End this session (or just forget your copy)'
        : 'Forget this session (your partner is unaffected)';
    forget.setAttribute(
      'aria-label',
      record.role === 'host' ? 'End or forget this session' : 'Forget this session',
    );
    forget.addEventListener('click', (e) => {
      e.stopPropagation();
      // Participant: purely local — abandoning your copy leaves the room (and
      // everyone in it) untouched.
      if (record.role !== 'host') {
        // Forget means forget: the remembered room key goes too, or the
        // session would reappear under "left" in the Join list.
        void deleteSessionRecord(record.roomId);
        void deleteRecentRoom(record.roomId).catch(() => {});
        return;
      }
      // Host: X should be able to actually END the session. Just deleting the
      // record left the room alive on the relay — previously-invited partners
      // could silently rejoin a session the host thought was gone (field bug,
      // 2026-07-10) — and threw away the host's only handle for ending it.
      void (async (): Promise<void> => {
        const title = record.docTitle || 'this session';
        const choice = await promptForRouteChoice({
          message: `End the session for “${title}”?`,
          choices: [
            {
              value: 'end',
              label: 'End Session',
              description:
                'Ends it for every participant — they keep their current copies but can no longer sync or rejoin.',
            },
            {
              value: 'forget',
              label: 'Forget My Copy',
              description: 'Removes it from this list only. Others in the session can keep editing.',
            },
          ],
        });
        if (choice === 'end') {
          try {
            await endRoomOnRelay(record.roomId);
          } catch (err) {
            // Keep the record so the host can retry — deleting it without the
            // tombstone would recreate the silent-rejoin bug.
            showToast(
              `Couldn't end the session — check your connection and try again. (${err instanceof Error ? err.message : err})`,
            );
            return;
          }
          await deleteSessionRecord(record.roomId);
          await deleteRecentRoom(record.roomId); // ended: nothing left to rejoin
          showToast('Session ended for everyone');
        } else if (choice === 'forget') {
          await deleteSessionRecord(record.roomId);
          // And the remembered key: left in place, the Join list offered
          // the room again as "You hosted", and picking it rejoined as a
          // plain participant with no way to End.
          await deleteRecentRoom(record.roomId);
        }
      })();
    });
    wrap.appendChild(forget);

    return wrap;
  }

  /** Rebuild the Learn section from the local store: an "all due"
   *  action card plus a per-file / per-deck breakdown of anything with
   *  cards due today. Empty when no flashcards exist yet. */
  private renderLearn(): void {
    if (!this.learnEl) return;
    const today = localToday();
    this.learnEl.innerHTML = '';

    const totalAll = learnStore.totalCount({ kind: 'all' });
    if (totalAll === 0) {
      // No cards yet: there's nothing to review, but Manage is still
      // reachable so the user can import flashcards from a file. Grey
      // out Review all only — keep Manage live.
      const actions = document.createElement('div');
      actions.className = 'pmd-home-learn-actions';
      actions.appendChild(
        this.actionCard(
          'Review all',
          'No flashcards yet — select text in a document and choose Create Flashcard.',
          () => {},
          { disabled: true },
        ),
      );
      actions.appendChild(
        this.actionCard(
          'Manage flashcards',
          'Import flashcards from a file, or browse once you have some.',
          () => openLearnManage(),
        ),
      );
      this.learnEl.appendChild(actions);
      return;
    }

    const dueAll = learnStore.dueCount({ kind: 'all' }, today);
    const actions = document.createElement('div');
    actions.className = 'pmd-home-learn-actions';
    actions.appendChild(
      this.actionCard(
        dueAll > 0 ? `Review all due (${dueAll})` : 'Review all',
        dueAll > 0
          ? `${dueAll} due · ${totalAll} total`
          : `All caught up · ${totalAll} total`,
        () => openLearnSession({ kind: 'all' }, { title: 'Review — all' }),
      ),
    );
    actions.appendChild(
      this.actionCard(
        'Manage flashcards',
        'Browse, edit, suspend, and delete your flashcards by file.',
        () => openLearnManage(),
      ),
    );
    this.learnEl.appendChild(actions);

    // Per-scope breakdown — only scopes with something due today, to
    // keep the list short and actionable.
    const rows: Array<{ label: string; due: number; scope: Scope }> = [];
    for (const doc of learnStore.listDocs()) {
      const due = learnStore.dueCount({ kind: 'file', docId: doc.docId }, today);
      if (due > 0) rows.push({ label: doc.lastName, due, scope: { kind: 'file', docId: doc.docId } });
    }
    for (const deck of learnStore.listDecks()) {
      const due = learnStore.dueCount({ kind: 'deck', deckId: deck.deckId }, today);
      if (due > 0) rows.push({ label: deck.name, due, scope: { kind: 'deck', deckId: deck.deckId } });
    }
    if (rows.length > 0) {
      rows.sort((a, b) => b.due - a.due);
      const list = document.createElement('div');
      list.className = 'pmd-home-learn-rows';
      for (const r of rows) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'pmd-home-learn-row';
        const badge = document.createElement('span');
        badge.className = 'pmd-home-learn-badge';
        badge.textContent = String(r.due);
        const name = document.createElement('span');
        name.className = 'pmd-home-learn-name';
        name.textContent = stripKnownExt(r.label);
        name.title = r.label;
        row.append(badge, name);
        row.addEventListener('click', () => openLearnSession(r.scope, { title: `Review — ${stripKnownExt(r.label)}` }));
        list.appendChild(row);
      }
      this.learnEl.appendChild(list);
    }
  }

  /** Rebuild the Last-workspace section from the store: one row per
   *  window that was open when the app last closed, in the order the
   *  windows were opened, each with a tick box. A row is titled with the
   *  window's name, or "3 docs" when it has none, and the window's
   *  documents are listed under it, slightly indented, so what comes back
   *  is visible before anything opens. The Open button above the list
   *  reopens the ticked windows. The list scrolls past ~34rem so a big
   *  workspace can't push the rest of the home screen off the page. */
  private renderWorkspace(): void {
    if (!this.workspaceSection) return;
    const canReopen = !!this.callbacks?.reopenWorkspaceWindows;
    const last = canReopen ? lastWorkspace() : null;
    const layout = canReopen ? savedLayout() : null;
    this.workspaceSection.hidden = last === null && layout === null;
    // With no last workspace the section's own title would sit over nothing;
    // the saved layout then carries its own heading.
    this.workspaceHeader.hidden = last === null;
    this.workspaceEl.replaceChildren();
    this.layoutEl.replaceChildren();
    this.layoutEl.hidden = layout === null;
    if (last) this.fillSnapshot(this.workspaceEl, last, this.workspaceTicks, null);
    if (layout) {
      this.fillSnapshot(this.layoutEl, layout, this.layoutTicks, {
        title: 'Saved layout',
        forgetTitle: 'Forget the saved layout',
        onForget: () => clearSavedLayout(),
      });
    }
  }

  /** One snapshot's block: an Open button over a row per window (tick box, name
   *  or doc count, the documents under it). `heading` adds a small title row with
   *  its own Forget, for the saved layout. */
  private fillSnapshot(
    host: HTMLElement,
    snapshot: WorkspaceSnapshot,
    ticks: { ticked: Set<number>; for: number | null },
    heading: { title: string; forgetTitle: string; onForget: () => void } | null,
  ): void {
    // A new snapshot starts with every window ticked; the same one keeps
    // the ticks the user has made.
    if (ticks.for !== snapshot.savedAt) {
      ticks.for = snapshot.savedAt;
      ticks.ticked = new Set(snapshot.windows.map((_, i) => i));
    }
    const ticked = ticks.ticked;

    if (heading) {
      const head = document.createElement('div');
      head.className = 'pmd-home-layout-header';
      const title = document.createElement('h3');
      title.className = 'pmd-home-layout-title';
      title.textContent = heading.title;
      const forget = document.createElement('button');
      forget.type = 'button';
      forget.className = 'pmd-home-recents-clear';
      forget.textContent = 'Forget';
      forget.title = heading.forgetTitle;
      forget.addEventListener('click', () => heading.onForget());
      head.append(title, forget);
      host.appendChild(head);
    }

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'pmd-home-workspace-open pmd-home-ws-open';
    openBtn.title = `Saved ${relativeTime(snapshot.savedAt)}`;
    const syncOpen = (): void => {
      const n = ticked.size;
      openBtn.disabled = n === 0;
      openBtn.textContent = n === 0 ? 'Open (no windows ticked)' : `Open ${n} ${n === 1 ? 'window' : 'windows'}`;
    };
    openBtn.addEventListener('click', () => {
      const wins = snapshot.windows.filter((_, i) => ticked.has(i));
      if (wins.length > 0) this.callbacks?.reopenWorkspaceWindows?.(wins);
    });
    syncOpen();

    const list = document.createElement('div');
    list.className = 'pmd-home-ws-list';
    snapshot.windows.forEach((win, i) => {
      list.appendChild(
        this.workspaceWindowRow(win, ticked.has(i), (on) => {
          if (on) ticked.add(i);
          else ticked.delete(i);
          syncOpen();
        }),
      );
    });
    host.append(openBtn, list);
  }

  private workspaceWindowRow(win: WorkspaceWindow, ticked: boolean, onTick: (on: boolean) => void): HTMLDivElement {
    const wrap = document.createElement('div');
    wrap.className = 'pmd-home-ws-window';
    const countLabel = `${win.docs.length} ${win.docs.length === 1 ? 'doc' : 'docs'}`;

    // The whole title row is a label, so a click anywhere on it ticks the window.
    const head = document.createElement('label');
    head.className = 'pmd-home-workspace-open pmd-home-ws-head';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = ticked;
    box.addEventListener('change', () => onTick(box.checked));
    const title = document.createElement('span');
    title.className = 'pmd-home-recent-name';
    title.textContent = win.name ?? countLabel;
    head.append(box, title);
    if (win.name) {
      // A named window shows its count to the side, so the name can be the title.
      const meta = document.createElement('span');
      meta.className = 'pmd-home-recent-path';
      // LRM guards: the cell is right-to-left (so long paths truncate on the left).
      meta.textContent = `\u{200e}${countLabel}\u{200e}`;
      head.appendChild(meta);
    }
    wrap.appendChild(head);

    const list = document.createElement('div');
    list.className = 'pmd-home-ws-window-docs';
    for (const doc of win.docs) {
      const item = document.createElement('div');
      item.className = 'pmd-home-ws-window-doc';
      item.title = doc.path;
      const fmt = document.createElement('span');
      fmt.className = `pmd-home-recent-format pmd-home-recent-format-${doc.format ?? 'unknown'}`;
      fmt.textContent = (doc.format ?? '?').toUpperCase();
      const label = document.createElement('span');
      label.className = 'pmd-home-recent-name';
      label.textContent = stripKnownExt(displayFilename(doc.filename));
      const path = document.createElement('span');
      path.className = 'pmd-home-recent-path';
      // Left-truncating path cell, same LRM guards as the recent rows.
      path.textContent = `\u{200e}${doc.path}\u{200e}`;
      item.append(fmt, label, path);
      list.appendChild(item);
    }
    wrap.appendChild(list);
    return wrap;
  }

  private recentRow(recent: RecentFile): HTMLButtonElement {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'pmd-home-recent';
    // Web entries (handle === null) can't be reopened directly —
    // dim them and disable the click.
    const reopenable = recent.handle != null;
    if (!reopenable) {
      row.classList.add('pmd-home-recent-unavailable');
      row.disabled = true;
      row.title = 'This file was opened in the browser edition and can\'t be reopened from here.';
    } else {
      row.title = recent.handle ?? displayFilename(recent.filename);
    }

    const fmt = document.createElement('span');
    fmt.className = `pmd-home-recent-format pmd-home-recent-format-${recent.format ?? 'unknown'}`;
    fmt.textContent = (recent.format ?? '?').toUpperCase();
    row.appendChild(fmt);

    const name = document.createElement('span');
    name.className = 'pmd-home-recent-name';
    // The format chip already shows .cmir / .docx, so drop the
    // extension from the displayed name to reduce redundancy.
    name.textContent = stripKnownExt(displayFilename(recent.filename));
    name.title = displayFilename(recent.filename);
    row.appendChild(name);

    const path = document.createElement('span');
    path.className = 'pmd-home-recent-path';
    // The cell truncates on the LEFT (CSS direction: rtl) so the tail —
    // the folders that actually distinguish the file — stays visible;
    // LRM guards pin the leading separator, which bidi would otherwise
    // float to the visual right end. Full path in the row tooltip above.
    path.textContent = recent.handle ? `\u{200e}${recent.handle}\u{200e}` : '';
    row.appendChild(path);

    if (reopenable) {
      row.addEventListener('click', () => this.callbacks?.openRecent(recent));
    }
    return row;
  }
}

/** Compact "3m ago" / "2h ago" / "5d ago" for session rows. */
function relativeTime(ts: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** A heading stacked above a single action card — used for the
 *  side-by-side Quick Cards / Convert groups so each gets its own
 *  label (like the Quick Cards heading above its button). */
function labeledGroup(title: string, card: HTMLElement): HTMLDivElement {
  const group = document.createElement('div');
  group.className = 'pmd-home-labeled';
  const h = document.createElement('h2');
  h.className = 'pmd-home-section-title';
  h.textContent = title;
  group.append(h, card);
  return group;
}

/** Drop a trailing `.cmir` / `.docx` extension for display. */
function stripKnownExt(name: string): string {
  return name.replace(/\.(cmir|docx)$/i, '');
}

export const homeScreen = new HomeScreen();
