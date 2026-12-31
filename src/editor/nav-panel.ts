/**
 * Navigation panel — outline view of headings (ARCHITECTURE.md §8).
 *
 * Renders a tree of pocket / hat / block / tag / analytic entries
 * indented by outline level. Click an entry to jump to the heading
 * in the editor; chevrons and double-click toggle collapse; the
 * level buttons filter like Word's "Show Heading N". Also provides
 * level-locked multi-select, drag-reorder via the shared drag
 * controller (long-press on mobile), a heading context menu, and
 * find-hit decorations.
 */

import { normalizeForMatch } from './word-break.js';
import type { EditorView } from 'prosemirror-view';
import { serializeRangesForClipboard } from './clipboard-slice.js';
import { type Node as PMNode } from 'prosemirror-model';
import { NodeSelection, TextSelection, type Transaction } from 'prosemirror-state';
import { type Mappable } from 'prosemirror-transform';
import { settings, SETTINGS_DEFAULTS } from './settings.js';
import { CLIPBOARD_BUSY_MESSAGE, writeClipboardHtml } from './clipboard-write.js';
import { isCutInPlaceDoc, markCutInPlace } from './cut-in-place.js';
import { showToast } from './toast.js';
import { isAnyOverlayOpen } from './overlay-stack.js';
import { setManualShadowSelection } from './similar-selection-plugin.js';
import {
  insertSelfRef,
  insertInDocCopy,
  selfRefSelectionPos,
} from './self-transclusion-commands.js';
import { registerOpenContextMenu, clearOpenContextMenu } from './context-menu-registry.js';
import {
  dragController,
  dropSlotOffered,
  insideDraggedRange,
  type DragItem,
  type DragSurface,
} from './drag-controller.js';
import { alphabetizeSlots, type SectionSlot } from './alphabetize-headings.js';
import { isTransclusionNode, mayHoldTransclusion, zoneIdentity } from './transclusion.js';
import { isSelfRef, resolveSelfProjection, typesHoldingSelfRef } from './self-transclusion.js';
import { transclusionDivergenceKey } from './transclusion-divergence-plugin.js';

/** Outline entries including the content projected by intra-doc live windows
 *  (`self_ref`). A window is an atom with no doc children, so `collectHeadings`
 *  alone misses it; here each window's source projection is resolved and its
 *  headings spliced in at the window's position as READ-ONLY (`windowed`) rows.
 *  Kept in the nav layer so `headings.ts` needn't depend on self-transclusion. */
function collectOutlineWithWindows(doc: PMNode): HeadingEntry[] {
  const base = collectHeadings(doc);
  const projected: HeadingEntry[] = [];
  const holders = typesHoldingSelfRef(doc.type.schema);
  doc.descendants((node, pos) => {
    if (!isSelfRef(node)) return holders.has(node.type);
    const proj = resolveSelfProjection(doc, String(node.attrs['source_heading_id'] ?? ''));
    if (proj.missing || proj.content.size === 0) return false;
    const wrapped = doc.type.create(null, proj.content);
    for (const e of collectHeadings(wrapped)) {
      // Numbering lookup key: the mirrored card's REAL doc position. The
      // projection's coordinate space maps 1:1 onto the self_ref's child
      // content (the content plugin keeps them equal), whose positions
      // start at pos + 1 — the same positions computeNumbering keys the
      // window's cards under, so the nav can show the host-contextual
      // number the editor shows.
      let windowCardPos: number | null = null;
      if (e.type === 'tag' || e.type === 'analytic') {
        const $e = wrapped.resolve(e.pos);
        if ($e.parentOffset === 0) windowCardPos = pos + 1 + $e.before();
      }
      // Point every projected row at the window and mark it windowed: no real
      // doc node backs it, so id must be null and it's read-only in the nav.
      projected.push({ ...e, pos, zonePos: pos, id: null, windowed: true, windowCardPos });
    }
    return false; // atom — nothing to descend into
  });
  if (!projected.length) return base;
  // Stable sort by pos slots each window's projected block at the window's
  // position (no base heading shares a self_ref's pos), preserving inner order.
  return [...base, ...projected].sort((a, b) => a.pos - b.pos);
}
import { preciseScrollIntoView, scrollToHeadingId } from './precise-scroll.js';
import {
  collectHeadings,
  computeHeadingRange,
  zoneRangeForEntry,
  headingInsertPos,
  trHeadingIds,
  trMayAddHeadings,
  TYPE_LABEL,
  type HeadingEntry,
} from './headings.js';
import { setIcon } from './icons';
import { isMobileShellActive } from './mobile-plugin.js';
import { createNumberGlyph, numberingDisplaySig } from './numbering-plugin.js';
import { computeNumbering, type NumberLabel } from './numbering.js';
import { isRightClickContextMenu } from './context-menu-gate.js';

/** Minimum nav-pane width — must fit the 4 level buttons + the
 *  search and close (×) buttons + row padding; anything narrower clips
 *  the ×. */
const NAV_WIDTH_MIN = 210;
const NAV_WIDTH_MAX = 800;

/** Max gap between two plain clicks on the same nav entry to count as a
 *  double-click (collapse toggle). Approximates the OS double-click
 *  window; see `handlePlainClickDouble`. */
const NAV_DOUBLE_CLICK_MS = 500;

/** Mobile long-press window before a row drag arms (movement within
 *  the window cancels — it's a scroll). Below typical browser
 *  context-menu timing so our pickup wins the gesture. */
const NAV_LONG_PRESS_MS = 450;

/** Shared empty set for the no-divergence fast path (avoids per-render alloc). */
const EMPTY_POSITIONS: ReadonlySet<number> = new Set<number>();

/**
 * Whether the user is holding the platform's "copy" modifier during
 * a drag. File-manager convention: Ctrl on Windows/Linux, Option (Alt)
 * on macOS. Treating both as equivalent is harmless — neither has a
 * conflicting drag semantic on its non-native platform.
 */
function isCopyModifier(
  e: { ctrlKey: boolean; altKey: boolean },
): boolean {
  return e.ctrlKey || e.altKey;
}

function applyNavWidthCss(px: number): void {
  const clamped = Math.max(NAV_WIDTH_MIN, Math.min(NAV_WIDTH_MAX, px));
  document.documentElement.style.setProperty('--nav-width', `${clamped}px`);
}

// Nav width is PER-WINDOW: applied once from the `navWidth` setting when
// this window boots (module init — NOT per panel construction, which in
// multi-pane happens per opened doc and would re-pull whatever another
// window persisted since). Drags apply locally and persist the value as
// the DEFAULT for windows opened later; the settings subscriber
// deliberately does not re-apply it, so a drag in one window never
// resizes another (field request 2026-07-15 — same model as the nav
// depth default).
if (typeof document !== 'undefined') {
  applyNavWidthCss(settings.get('navWidth'));
}

/**
 * Attach a draggable resize handle to the right edge of `host`. Width is
 * stored in the `--nav-width` CSS custom property — shared by the single-doc
 * nav panel and the multi-pane rail, so both layouts resize in lockstep
 * WITHIN a window — and persisted as the `navWidth` setting, which is the
 * DEFAULT for windows opened later (never applied live to other windows).
 * While dragging, `host` carries `pmd-nav-resizing` and `<body>` carries
 * `pmd-nav-resize-active`. The host must be a positioned element so the
 * absolutely-positioned handle aligns to its right edge. Returns the
 * handle element.
 */
export function installNavResizeHandle(host: HTMLElement): HTMLElement {
  const handle = document.createElement('div');
  handle.className = 'pmd-nav-resize-handle';
  handle.setAttribute('aria-label', 'Resize outline panel');
  handle.setAttribute('role', 'separator');
  handle.title = 'Drag to resize — double-click to reset';
  host.appendChild(handle);

  // Double-click snaps back to the factory default width. Persisted
  // like a drag: any manual width change is also the default for
  // future windows (one rule, no special cases). The two click/
  // release pairs that precede dblclick each run the drag-end persist
  // with an unchanged width — harmless no-ops.
  handle.addEventListener('dblclick', () => {
    applyNavWidthCss(SETTINGS_DEFAULTS.navWidth);
    settings.set('navWidth', SETTINGS_DEFAULTS.navWidth);
  });

  let dragging = false;
  let startX = 0;
  let startWidth = 0;

  const onMove = (e: MouseEvent) => {
    if (!dragging) return;
    const delta = e.clientX - startX;
    applyNavWidthCss(startWidth + delta);
  };

  const onUp = () => {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove('pmd-nav-resize-active');
    host.classList.remove('pmd-nav-resizing');
    const w = getComputedStyle(host).width;
    const pixels = parseInt(w, 10);
    if (Number.isFinite(pixels)) {
      settings.set('navWidth', pixels);
    }
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
  };

  handle.addEventListener('mousedown', (e) => {
    dragging = true;
    startX = e.clientX;
    startWidth = host.getBoundingClientRect().width;
    document.body.classList.add('pmd-nav-resize-active');
    host.classList.add('pmd-nav-resizing');
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    e.preventDefault();
  });

  return handle;
}

export class NavigationPanel {
  private root: HTMLElement;
  private view: EditorView | null = null;
  /** Removes the editor scroll listener behind `navFollowScroll`. */
  private detachScrollFollow: (() => void) | null = null;
  private readonly readOnly: boolean = false;
  private listEl: HTMLOListElement;
  private emptyEl: HTMLElement;
  private currentDoc: PMNode | null = null;
  /** Set of heading IDs whose subtrees are collapsed. Derived from
   *  maxLevel on attach; ad-hoc chevron clicks update during a session.
   *  Not persisted (heading IDs are doc-specific). */
  private collapsed: Set<string> = new Set();
  private levelButtons: HTMLButtonElement[] = [];
  private unsubscribeSettings: (() => void) | null = null;
  private unsubscribeDrag: (() => void) | null = null;
  private unregisterSurface: (() => void) | null = null;
  private destroyed = false;
  /** Custom handler for the header × button. When set (multi-pane,
   *  where each section is one document's outline) the × closes just
   *  THIS section via the callback; otherwise it falls back to
   *  toggling the global `navPaneVisible` setting (single-doc, where
   *  there's only one pane and × means "hide the nav pane"). */
  private onClose: (() => void) | null = null;

  // ---- Selection state (multi-select) ----
  private selectedIds: Set<string> = new Set();
  private selectionAnchorId: string | null = null;
  /** Doc position of the `self_ref` whose window row(s) carry the caret
   *  highlight, or null. Projected (windowed) rows have `id: null`, so the
   *  id-keyed `selectedIds` can't reach them — a node-selected live view is
   *  tracked here instead and lit by matching `entry.pos`. */
  private selectedWindowPos: number | null = null;
  /** Outline level of currently selected entries; selection is
   *  level-locked (so tags + analytics — both level 4 — can be
   *  selected together, but a tag + a block cannot). */
  private selectionLevel: number | null = null;
  /** When the user plain-clicks on an entry that's part of a multi-
   *  selection, defer the "replace selection with just this entry"
   *  action to pointerup-without-drag (so the drag uses the multi).
   */
  private deferredClickFinalize: HeadingEntry | null = null;
  /** Modifier state captured at pointerdown — drives whether
   *  pointerup-without-drag does a jumpTo (plain click) or just
   *  finalizes selection (Ctrl/Shift click). */
  private pointerDownModifier: 'none' | 'shift' | 'meta' = 'none';
  /** Manual double-click detection. The native `dblclick` is unreliable
   *  here: a plain click jumps the editor, whose transaction schedules a
   *  debounced nav re-render that recreates every `<li>` — and the
   *  browser only fires `dblclick` when both clicks hit the *same* node.
   *  We instead match the entry id + timestamp across two plain clicks,
   *  which is immune to the `<li>` being rebuilt between them. */
  private lastClickId: string | null = null;
  private lastClickTime = 0;
  /** Entry ids that have children (so can be collapse-toggled). Rebuilt
   *  each render; keyed by id so double-click detection survives the
   *  `<li>` being recreated. */
  private collapsibleIds: Set<string> = new Set();

  // ---- Drag-and-drop state ----
  private liEntries: Map<HTMLLIElement, HeadingEntry> = new Map();
  /** Everything the last list build rendered, as one string, plus the
   *  entry index behind each rendered row (render order). `update()`
   *  skips the DOM rebuild when the key is unchanged — typing in a card
   *  body changes no row, and the rebuild cost ~22ms per pause on a
   *  9,600-heading file. */
  private lastRenderKey: string | null = null;
  private renderedEntryIdx: number[] = [];
  private dragStartX = 0;
  private dragStartY = 0;
  private dragStartLi: HTMLLIElement | null = null;
  private dragStartEntry: HeadingEntry | null = null;
  private dragHandlersAttached = false;
  /** A heading drag run by the drag key (`navDragKey`) in place of the
   *  mouse button, from the key's press with the pointer on a row until
   *  the key is let go. `at` is where the pointer first moved: a key
   *  press carries no pointer position, so the drag threshold is
   *  measured from there. */
  private keyDrag: { key: string; at: { x: number; y: number } | null } | null = null;
  private detachDragKey: (() => void) | null = null;
  private pickupPill: HTMLElement | null = null;
  private dropIndicators: HTMLElement[] = [];
  /** True while `renderDropIndicators` un-hid an empty outline's
   *  `listEl` so its end-of-doc slot could hit-test; restored by
   *  `removeDropIndicators`. */
  private listShownForDrag = false;
  /** Heading IDs we expanded automatically during the active drag.
   *  Restored on drag-off / cancel. */
  private autoExpanded: Set<string> = new Set();
  private autoExpandTimer: ReturnType<typeof setTimeout> | null = null;
  private autoExpandTarget: string | null = null;

  /** Find-hit positions to surface as nav decorations. The "hit"
   *  set is just an unordered list of doc positions; each render
   *  pass computes which RENDERED heading is the deepest ancestor
   *  of each hit and marks those headings with a "has-hit"
   *  class. Empty / null = no decoration. */
  private findHitPositions: number[] = [];
  /** Per-id pending re-collapse timers — armed when the pointer
   *  leaves an auto-expanded entry's subtree, cleared if it returns
   *  before the timer fires. Mirrors the auto-expand 400ms hover. */
  private pendingRestoreTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  private boundOnDragMove = (e: PointerEvent) => this.onDragMove(e);
  private boundOnDragUp = (e: PointerEvent) => this.onDragUp(e);
  private boundOnDragKey = (e: KeyboardEvent) => this.onDragKey(e);
  private boundOnDragKeyUp = (e: KeyboardEvent) => this.onDragKey(e);

  // ── Mobile (SPEC-mobile-view.md P3) ──
  /** Long-press pickup: on touch a plain pan must scroll the list, so
   *  a row drag arms only after a still-press of this length. */
  private longPressTimer: number | null = null;
  private longPressLi: HTMLLIElement | null = null;
  /** While a long-press drag lives, swallow touch panning so the
   *  browser can't hijack the gesture into a scroll mid-drag. The
   *  list's `touch-action: pan-y` governs the pre-arm phase. */
  private boundTouchBlocker = (e: TouchEvent): void => {
    if (dragController.isActive()) e.preventDefault();
  };
  /** Destination mode ("Send to…" on mobile): row taps call this
   *  instead of navigating. The anchor rect (the tapped row) lets
   *  the caller position its above/below placement chooser. */
  private destinationCb:
    | ((entry: HeadingEntry, anchor: DOMRect | null) => void)
    | null = null;
  /** Mobile drag-to-scroll: once movement cancels the long-press,
   *  the list pans under the pointer. Owned manually (the list has
   *  `touch-action: none` on mobile) so mouse, emulated touch, and
   *  real touch all behave identically. `panPointer` tracks the
   *  candidate gesture from pointerdown anywhere in the list;
   *  `manualPan` is set once movement commits it to a scroll. */
  private panPointer: { id: number; startX: number; startY: number } | null = null;
  private manualPan: { lastY: number } | null = null;

  /** The outline-level filter for THIS panel. Always per-instance and
   *  TRANSIENT: the 1–4 buttons adjust the open doc's view only, and
   *  every `attach()` (new doc) resets it to the `navMaxLevel` setting
   *  ("Default navigation depth", Settings → General). The buttons
   *  never write the setting. */
  private localMaxLevel: number = settings.get('navMaxLevel');
  /** Heading IDs seen at the last render. Used by
   *  `applyMaxLevelToNewHeadings` (called after cross-view drops in
   *  multi-pane mode) to identify headings that were dropped /
   *  pasted in since the previous render and need to be auto-
   *  collapsed to the current `maxLevel`. Existing user-expanded
   *  parents stay expanded. */
  private lastSeenIds: Set<string> = new Set();
  private get maxLevel(): number {
    return this.localMaxLevel;
  }

  // ---- Search tab ----
  /** True while the search bar is open. The outline itself stays — the
   *  query filters/highlights its rows in place. */
  private searchMode = false;
  private searchRenderTimer: ReturnType<typeof setTimeout> | null = null;
  /** Whether the rows now in the DOM are search results (set by render). */
  private renderedSearchResults = false;
  /** Whether the user's last click landed in this pane. Escape closes an
   *  open search then, wherever typing focus went afterwards (clicking a
   *  result hands focus to the editor). */
  private lastPointerInPane = false;
  private readonly boundTrackPointer = (e: PointerEvent): void => {
    this.lastPointerInPane = e.target instanceof Node && this.root.contains(e.target);
  };
  /** The claim on Escape ends the moment the user does anything outside
   *  the pane: types in the document (or presses any shortcut there), or
   *  focus moves into something else — a dialog, the find bar, a palette. */
  private readonly boundReleaseOnKey = (e: KeyboardEvent): void => {
    if (!this.lastPointerInPane || e.key === 'Escape') return;
    if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') return;
    if (e.target instanceof Node && this.root.contains(e.target)) return;
    this.lastPointerInPane = false;
  };
  private readonly boundReleaseOnFocus = (e: FocusEvent): void => {
    if (!this.lastPointerInPane) return;
    const to = e.target;
    if (!(to instanceof Node) || this.root.contains(to)) return;
    // Clicking a result puts typing focus in this pane's editor: that is
    // part of the click, not the user moving on.
    if (this.view && this.view.dom.contains(to)) return;
    this.lastPointerInPane = false;
  };
  private readonly boundSearchEscape = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || !this.searchMode || !this.lastPointerInPane) return;
    if (e.defaultPrevented || e.isComposing) return;
    // Anything with its own claim on Escape goes first: a dialog, this
    // pane's context menu, a drag in flight, another text field (the find
    // bar). The search box handles its own Escape.
    if (isAnyOverlayOpen() || openContextMenuEl || dragController.isActive()) return;
    // Not every dialog registers with the overlay stack (Clean, Bulk
    // convert, the benchmark…), but every one of them is a `pmd-*-overlay`
    // element: stand down while any is showing. This listener is on the
    // capture phase and would otherwise run before theirs.
    if (anyModalOverlayShowing()) return;
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      !this.root.contains(active) &&
      (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT')
    ) {
      return;
    }
    if (active === this.searchInput) return;
    e.preventDefault();
    e.stopPropagation();
    this.setSearchMode(false);
    this.view?.focus();
  };
  private searchQuery = '';
  private searchInput: HTMLInputElement;
  private searchBtn: HTMLButtonElement;
  private searchBar: HTMLElement;
  private searchLevelSelect: HTMLSelectElement;
  private searchHideBox: HTMLInputElement;
  private searchContentBox: HTMLInputElement;
  private searchStatusEl: HTMLElement;
  private closeBtn: HTMLButtonElement;
  private closeLabel = '';
  /** Rendered match rows in order (skeleton rows excluded) — the
   *  arrow-key stops. */
  private searchHitRows: HTMLLIElement[] = [];
  /** Keyboard-highlighted match, indexing `searchHitRows`. */
  private searchActiveIndex = 0;
  /** Last search computation, reused while the doc, query and options are
   *  unchanged (content search walks the whole doc). */
  private searchCache: { key: string; doc: PMNode; result: SearchResult } | null = null;

  constructor(
    parent: HTMLElement,
    opts?: {
      onClose?: () => void;
      /** Outline-only mode (the recover dialogs' version previews):
       *  navigation, level buttons, and expand/collapse work, but the
       *  panel never starts drags and never registers as a drop
       *  surface — its view is a read-only preview, not a document
       *  anyone may reorder. */
      readOnly?: boolean;
    },
  ) {
    this.onClose = opts?.onClose ?? null;
    this.readOnly = opts?.readOnly === true;
    this.root = document.createElement('aside');
    this.root.className = 'pmd-nav-panel';

    const header = document.createElement('header');

    const levelGroup = document.createElement('div');
    levelGroup.className = 'pmd-nav-level-group';
    levelGroup.title = 'Show heading levels — click N to show levels 1 through N';
    for (let lvl = 1; lvl <= 4; lvl++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pmd-nav-level-btn';
      btn.dataset['level'] = String(lvl);
      btn.textContent = String(lvl);
      btn.title = `Show heading 1${lvl > 1 ? `–${lvl}` : ''}`;
      btn.addEventListener('click', () => this.setMaxLevel(lvl));
      this.levelButtons.push(btn);
      levelGroup.appendChild(btn);
    }
    header.appendChild(levelGroup);

    const actions = document.createElement('div');
    actions.className = 'pmd-nav-header-actions';
    header.appendChild(actions);

    this.searchBtn = document.createElement('button');
    this.searchBtn.type = 'button';
    this.searchBtn.className = 'pmd-nav-close pmd-nav-search-btn';
    setIcon(this.searchBtn, 'search');
    this.searchBtn.title = 'Search headings';
    this.searchBtn.setAttribute('aria-label', 'Search headings');
    this.searchBtn.setAttribute('aria-pressed', 'false');
    this.searchBtn.addEventListener('click', () => this.setSearchMode(!this.searchMode));
    actions.appendChild(this.searchBtn);

    // Close × in the top-right — mirrors the ribbon's nav-pane
    // toggle but lives where the user is already looking when
    // they want to dismiss the outline.
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'pmd-nav-close';
    setIcon(closeBtn, 'close');
    // In multi-pane mode the × closes just this document's outline
    // section (via `onClose`); in single-doc it hides the whole pane.
    // While the Search tab is open the × closes the search instead.
    this.closeLabel = this.onClose ? "Hide this document's outline" : 'Hide navigation pane';
    this.closeBtn = closeBtn;
    closeBtn.title = this.closeLabel;
    closeBtn.setAttribute('aria-label', this.closeLabel);
    closeBtn.addEventListener('click', () => {
      if (this.searchMode) this.setSearchMode(false);
      else if (this.onClose) this.onClose();
      else settings.set('navPaneVisible', false);
    });
    actions.appendChild(closeBtn);

    // Search bar (Word's "Search document" box), shown under the level
    // buttons while the magnifier is on. Inside the header so it stays
    // pinned with it in the multi-pane rail.
    this.searchBar = document.createElement('div');
    this.searchBar.className = 'pmd-nav-search-bar';
    this.searchInput = document.createElement('input');
    this.searchInput.type = 'search';
    this.searchInput.className = 'pmd-nav-search-input';
    this.searchInput.placeholder = 'Search headings';
    this.searchInput.setAttribute('aria-label', 'Search headings');
    this.searchInput.spellcheck = false;
    this.searchInput.addEventListener('input', () => {
      this.searchQuery = this.searchInput.value;
      this.searchActiveIndex = 0;
      // Each render rebuilds the whole list (and a one-letter query on a
      // long file matches thousands of rows): wait for a pause in typing.
      if (this.searchRenderTimer !== null) clearTimeout(this.searchRenderTimer);
      this.searchRenderTimer = setTimeout(() => {
        this.searchRenderTimer = null;
        this.renderForSearch();
      }, SEARCH_INPUT_DEBOUNCE_MS);
    });
    this.searchInput.addEventListener('keydown', (e) => this.onSearchKeyDown(e));
    this.searchBar.appendChild(this.searchInput);

    const optionsRow = document.createElement('div');
    optionsRow.className = 'pmd-nav-search-options';
    this.searchLevelSelect = document.createElement('select');
    this.searchLevelSelect.className = 'pmd-nav-search-level';
    this.searchLevelSelect.title = 'Which heading level to search';
    this.searchLevelSelect.setAttribute('aria-label', 'Heading level to search');
    for (const [value, text] of [
      [1, 'Pocket'],
      [2, 'Hat'],
      [3, 'Block'],
      [4, 'Tag'],
      [0, 'All'],
    ] as const) {
      const o = document.createElement('option');
      o.value = String(value);
      o.textContent = text;
      this.searchLevelSelect.appendChild(o);
    }
    this.searchLevelSelect.addEventListener('change', () =>
      settings.set('navSearchLevel', Number(this.searchLevelSelect.value)),
    );
    optionsRow.appendChild(this.searchLevelSelect);
    const makeBox = (text: string, title: string, onChange: (on: boolean) => void) => {
      const label = document.createElement('label');
      label.className = 'pmd-nav-search-option';
      label.title = title;
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.addEventListener('change', () => onChange(box.checked));
      label.append(box, text);
      optionsRow.appendChild(label);
      return box;
    };
    this.searchHideBox = makeBox(
      'Hide non-matches',
      'Hide outline entries that are neither a match nor above one',
      (on) => settings.set('navSearchHideNonMatches', on),
    );
    this.searchContentBox = makeBox(
      'Search content',
      'Also match headings whose text underneath contains the search',
      (on) => settings.set('navSearchContent', on),
    );
    this.searchBar.appendChild(optionsRow);
    this.searchStatusEl = document.createElement('div');
    this.searchStatusEl.className = 'pmd-nav-search-status';
    this.searchBar.appendChild(this.searchStatusEl);
    header.appendChild(this.searchBar);
    this.syncSearchControls();

    this.root.appendChild(header);
    this.updateLevelButtonsActive();

    this.listEl = document.createElement('ol');
    this.listEl.className = 'pmd-nav-list';
    this.root.appendChild(this.listEl);
    // Mobile drag-to-scroll engages from ANY pointerdown in the list
    // — rows and the blank space below them alike (`touch-action:
    // none` on the list means nothing scrolls unless we do it).
    this.listEl.addEventListener('pointerdown', (e) => {
      if (!isMobileShellActive() || !e.isPrimary) return;
      this.panPointer = {
        id: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
      };
      this.attachDragHandlers();
    });

    this.emptyEl = document.createElement('p');
    this.emptyEl.className = 'pmd-nav-empty';
    this.emptyEl.textContent = 'No headings.';
    this.root.appendChild(this.emptyEl);


    this.installResizeHandle();

    // Re-render only when a setting the outline depends on changes —
    // the cite preview (`showCitePreview`) or the numbering display.
    // An unconditional re-render would rebuild the whole outline (one
    // DOM node per heading — O(doc)) on every unrelated settings
    // toggle. `navMaxLevel` is deliberately NOT in this list: it is
    // the default depth for NEW documents; level changes on the open
    // doc go through `setMaxLevel` (transient, per-panel).
    let lastShowCitePreview = settings.get('showCitePreview');
    // Card numbering bakes into the rows, so any display-affecting
    // numbering setting re-renders too — same signature the editor's
    // NUMBERING_REFRESH subscribers diff.
    let lastNavLongHeadings = settings.get('navLongHeadings');
    let lastNumberingSig = numberingDisplaySig();
    let lastSearchSig = searchOptionsSig();
    this.unsubscribeSettings = settings.subscribe((s) => {
      // `navWidth` deliberately NOT applied here — per-window (see the
      // module-init comment above applyNavWidthCss).
      const numberingSig = numberingDisplaySig();
      const searchSig = searchOptionsSig();
      if (searchSig !== lastSearchSig) {
        lastSearchSig = searchSig;
        this.syncSearchControls();
        if (this.searchMode) this.renderForSearch();
      }
      if (
        this.currentDoc &&
        (s.showCitePreview !== lastShowCitePreview ||
          s.navLongHeadings !== lastNavLongHeadings ||
          numberingSig !== lastNumberingSig)
      ) {
        lastShowCitePreview = s.showCitePreview;
        lastNavLongHeadings = s.navLongHeadings;
        lastNumberingSig = numberingSig;
        this.render(this.currentDoc);
      }
    });

    parent.appendChild(this.root);
  }

  /**
   * Per-section resize handle; hidden in multi-doc mode (the rail
   * carries its own). See {@link installNavResizeHandle}.
   */
  private installResizeHandle(): void {
    installNavResizeHandle(this.root);
  }

  attach(view: EditorView): void {
    this.view = view;
    this.currentDoc = view.state.doc;
    // A new doc opens at the user's configured DEFAULT depth — level
    // clicks on the previous doc were a transient, per-doc view choice.
    this.localMaxLevel = settings.get('navMaxLevel');
    this.updateLevelButtonsActive();
    // On every attach (fresh mount or new doc loaded), establish the
    // initial collapse state from maxLevel. This guarantees the default
    // view is the one promised by maxLevel — heading IDs are doc-specific
    // so any persisted collapsed state from another doc wouldn't apply
    // anyway.
    this.applyMaxLevelToCollapseState();
    this.render(this.currentDoc);
    this.installScrollFollow(view);

    // Register as a drop-target surface and subscribe to drag events
    // so we render indicators regardless of which surface initiated
    // the drag (nav-pane drag → both surfaces show indicators;
    // editor pickup-mode drag → both surfaces show indicators too).
    if (this.unregisterSurface) this.unregisterSurface();
    if (this.unsubscribeDrag) this.unsubscribeDrag();
    if (this.readOnly) return;
    this.unregisterSurface = dragController.registerSurface(this.dragSurfaceImpl);
    this.unsubscribeDrag = dragController.subscribe((event) => {
      if (event === 'begin') {
        const session = dragController.getSession();
        if (session) this.renderDropIndicators(session.items[0]!.level);
      } else if (event === 'refresh') {
        // A doc change landed mid-drag: slots carry doc positions, so
        // rebuild them from the (remapped) rows.
        this.restoreDragChrome();
      } else if (event === 'end') {
        this.removeDropIndicators();
        // Every drag ends here, whichever surface it started from, so
        // this is where entries it opened in this outline are closed.
        if (this.settleAutoExpanded()) {
          const doc = this.view?.state.doc ?? this.currentDoc;
          if (doc) {
            this.currentDoc = doc;
            this.render(doc);
          }
        }
      } else if (event === 'move') {

        // Run auto-expand / auto-restore on every controller move
        // event, so editor-sourced drags get the same
        // hover-driven nav-pane behavior as nav-sourced drags. The
        // nav-source path also triggers this (its setPointer fires
        // 'move'), but the duplicate work is idempotent.
        if (!dragController.isActive()) return;
        const { x, y } = dragController.getPointer();
        const hovered = this.entryUnderPointer(x, y);
        this.maybeAutoExpand(hovered);
        this.maybeRestoreAutoExpanded(hovered);
        // Keep the pickup pill's copy badge in sync with the
        // controller's copy-mode flag. The flag is updated by drag-
        // source pointer/key handlers; this is how the badge picks up
        // a key-only toggle (Ctrl held without pointer movement).
        this.syncPickupPillCopyBadge();
      }
    });
    this.installDragKey();
  }

  /**
   * Tear down subscriptions, timers, and doc/view references. Multi-pane
   * closes panes routinely (tournament sessions open and close many
   * files); without this, the settings/drag closures kept every closed
   * pane's panel — and the full doc snapshot in `currentDoc` — alive
   * for the whole session, each leaked panel still doing O(headings)
   * work on every drag event.
   */
  destroy(): void {
    this.destroyed = true;
    this.removeSearchEscapeListeners();
    if (this.searchRenderTimer !== null) clearTimeout(this.searchRenderTimer);
    this.cancelLongPress();
    this.detachScrollFollow?.();
    this.detachScrollFollow = null;
    this.unsubscribeSettings?.();
    this.unsubscribeSettings = null;
    this.unsubscribeDrag?.();
    this.unsubscribeDrag = null;
    this.unregisterSurface?.();
    this.unregisterSurface = null;
    this.detachDragKey?.();
    // Closed mid-drag: the document-level drag listeners are otherwise
    // only removed when the drag ends.
    if (this.dragHandlersAttached) {
      document.removeEventListener('pointermove', this.boundOnDragMove);
      document.removeEventListener('pointerup', this.boundOnDragUp);
      document.removeEventListener('keydown', this.boundOnDragKey);
      document.removeEventListener('keyup', this.boundOnDragKeyUp);
      this.dragHandlersAttached = false;
    }
    this.cancelAutoExpand();
    this.cancelAllPendingRestore();
    this.liEntries.clear();
    this.currentDoc = null;
    this.view = null;
    this.root.remove();
  }

  /** Cached scroll-gate element — used by hit-test to verify the
   *  cursor is in THIS nav's section, not just somewhere in the
   *  nav-rail column. See the comment in `hitTestDropIndicators`. */
  private navScrollGateEl: HTMLElement | null = null;

  /** Walk up from `this.root` to find the nearest scrolling ancestor
   *  (the multi-doc `.pmd-multi-nav-body`) or fall back to the panel
   *  itself (single-doc, where the panel is position:fixed and its
   *  own rect already gates correctly). Cached per instance. */
  private findNavScrollGate(): HTMLElement {
    // Cache validity needs `contains(this.root)`, not just
    // `isConnected`: the multi-pane shell RE-PARENTS nav sections
    // between containers when panes are rearranged, so a cached gate
    // can remain in the DOM — as some other slot's scroller — while
    // no longer being this panel's ancestor. Hit-testing drags
    // against that stale rect rejected every pointer position, so
    // drops offered no slot anywhere in the affected doc until it
    // was closed and reopened (field report 2026-07-17, three-pane).
    if (
      this.navScrollGateEl &&
      this.navScrollGateEl.isConnected &&
      this.navScrollGateEl.contains(this.root)
    ) {
      return this.navScrollGateEl;
    }
    let cur: HTMLElement | null = this.root;
    while (cur && cur !== document.body) {
      const overflow = getComputedStyle(cur).overflowY;
      if (overflow === 'auto' || overflow === 'scroll') {
        this.navScrollGateEl = cur;
        return cur;
      }
      cur = cur.parentElement;
    }
    this.navScrollGateEl = this.root;
    return this.root;
  }

  private dragSurfaceImpl: DragSurface = {
    hitTest: (clientX, clientY) =>
      dragController.getSession()?.absorbOnly || this.searchResultsShown()
        ? null
        : this.hitTestDropIndicators(clientX, clientY),
    highlight: (el) => this.highlightDropIndicator(el),
  };

  private hitTestDropIndicators(
    clientX: number,
    clientY: number,
  ): { el: HTMLElement; insertPos: number; dy: number; view?: EditorView } | null {
    const session = dragController.getSession();
    if (!session) return null;
    const myView = this.view ?? undefined;

    // Hit-test gate: in single-doc the panel is position:fixed, so
    // its own bounding rect spans the whole nav column and a
    // horizontal-only check is enough. In multi-doc each section
    // has its own panel and the panel's rect can extend past its
    // section (content overflow inside the scrolling section body)
    // — so a cursor in section 2 would still pass the horizontal
    // check on section 1's hit-test and "drop through" to whichever
    // indicator in section 1 happened to share a viewport-y with
    // the cursor. Gate against the nearest scrolling ancestor's
    // rect, which clips correctly to each section's visible area in
    // multi-doc while degenerating to the panel itself in single-doc.
    const gateRect = this.findNavScrollGate().getBoundingClientRect();
    if (clientX < gateRect.left - 8 || clientX > gateRect.right + 8) return null;
    if (clientY < gateRect.top || clientY > gateRect.bottom) return null;

    type Cand = { el: HTMLElement; insertPos: number; centerY: number; dy: number };
    const valid: Cand[] = [];
    // For same-view drops, skip indicators that fall inside the
    // dragged source range (would be a no-op). For cross-view drops
    // every indicator is a valid landing point — the source ranges
    // refer to a different doc.
    const sameDoc = session.view === this.view;
    for (const indicator of this.dropIndicators) {
      const insertPos = parseInt(indicator.dataset['insertPos'] ?? '-1', 10);
      if (sameDoc) {
        const onSelf = session.items.some(
          (it) => insertPos > it.from && insertPos < it.to,
        );
        if (onSelf) continue;
      }
      const rect = indicator.getBoundingClientRect();
      const centerY = (rect.top + rect.bottom) / 2;
      valid.push({ el: indicator, insertPos, centerY, dy: Math.abs(clientY - centerY) });
    }
    if (valid.length === 0) return null;

    // Preferred: closest indicator within a 24px band.
    let best: Cand | null = null;
    for (const v of valid) {
      if (v.dy > 24) continue;
      if (!best || v.dy < best.dy) best = v;
    }
    if (best) return { el: best.el, insertPos: best.insertPos, dy: best.dy, view: myView };

    // Fall-through: pointer is above the topmost or below the
    // bottommost indicator. Snap to that extreme so dragging into
    // the empty space at the top or bottom of the panel still lands
    // a target.
    let topMost = valid[0]!;
    let bottomMost = valid[0]!;
    for (const v of valid) {
      if (v.centerY < topMost.centerY) topMost = v;
      if (v.centerY > bottomMost.centerY) bottomMost = v;
    }
    if (clientY > bottomMost.centerY) {
      return { el: bottomMost.el, insertPos: bottomMost.insertPos, dy: bottomMost.dy, view: myView };
    }
    if (clientY < topMost.centerY) {
      return { el: topMost.el, insertPos: topMost.insertPos, dy: topMost.dy, view: myView };
    }
    return null;
  }

  private highlightDropIndicator(el: HTMLElement | null): void {
    for (const indicator of this.dropIndicators) {
      indicator.classList.toggle(
        'pmd-nav-drop-indicator-active',
        indicator === el,
      );
    }
  }

  /** Re-render given a new doc. Doc-change callers debounce (~200ms);
   *  `remapPositions` keeps cached positions current in between. */
  update(doc: PMNode): void {
    if (this.destroyed) return; // a late debounced call must not re-pin the doc
    this.currentDoc = doc;
    this.renderList(doc, true);
    if (dragController.isActive()) this.restoreDragChrome();
  }

  /** Map the cached heading positions forward through a doc change so they stay
   *  current between the debounced `update()` rebuilds. Without this, the
   *  cached positions are pre-edit while the caret is post-edit, so
   *  `setCaretHeading` briefly highlights the next heading while you type just
   *  above it (and nav click-to-jump targets a stale spot). Cheap:
   *  O(visible headings), called once per doc-changing transaction. */
  remapPositions(mapping: Mappable): void {
    for (const [li, entry] of this.liEntries) {
      const mapped = mapping.map(entry.pos);
      if (mapped === entry.pos) continue;
      entry.pos = mapped;
      li.dataset['pos'] = String(mapped);
    }
  }

  /** Sync the collapsed set to a maxLevel: every parent at level ≥ N
   *  is collapsed, every shallower parent is expanded.
   *
   *  When called with no argument, uses the current setting. When called
   *  with an explicit level, uses that — needed by `setMaxLevel`, which
   *  must update collapsed state for the new level *before* the settings
   *  store change fires the render-on-subscribe.
   */
  private applyMaxLevelToCollapseState(level?: number): void {
    if (!this.currentDoc) return;
    const maxLevel = level ?? this.maxLevel;
    const entries = collectHeadings(this.currentDoc);
    this.collapsed = new Set();
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      if (entry.id == null) continue;
      const next = entries[i + 1];
      const hasChildren = next != null && next.level > entry.level;
      if (!hasChildren) continue;
      if (entry.level >= maxLevel) {
        this.collapsed.add(entry.id);
      }
    }
  }

  /** Scroll the outline back to the top. Called by the editor on
   *  doc load so a freshly-opened doc doesn't inherit the previous
   *  doc's nav-pane scroll offset. */
  scrollToTop(): void {
    this.listEl.scrollTop = 0;
  }

  /** "Send to…" (mobile Move mode): while on, a tap on any row calls
   *  `cb` with that entry instead of navigating; drags don't arm.
   *  The caller owns exiting the mode (including on cancel). */
  enterDestinationMode(cb: (entry: HeadingEntry, anchor: DOMRect | null) => void): void {
    this.destinationCb = cb;
    this.root.classList.add('pmd-nav-destination');
  }

  exitDestinationMode(): void {
    this.destinationCb = null;
    this.root.classList.remove('pmd-nav-destination');
  }

  /** Receive the current find-bar hit positions. The nav panel
   *  marks each heading whose subtree contains at least one hit
   *  with a "has-hit" indicator — the deepest currently-rendered
   *  ancestor wins (a hit under a collapsed Pocket lights up the
   *  Pocket; expanding the Pocket lets a deeper Hat take over).
   *  Pass `null` or an empty array to clear all decorations. */
  setFindHitPositions(positions: number[] | null): void {
    this.findHitPositions = positions ? positions.slice() : [];
    // Which rows carry a hit is part of the render key, so a query
    // that lights the same rows as the last one rebuilds nothing.
    if (this.currentDoc) this.update(this.currentDoc);
  }

  /**
   * Apply the current `maxLevel` collapse rule to headings whose IDs
   * weren't present at the last render. Used by the multi-pane shell
   * after a cross-view drop: dropped content gets fresh heading IDs
   * via `rewriteHeadingIds`, so the diff identifies exactly the new
   * entries. Existing user-expanded parents are preserved.
   *
   * Also triggers a synchronous re-render and updates the latest doc
   * snapshot — call after the transaction has applied but BEFORE any
   * other render of the post-drop doc: every render refreshes
   * `lastSeenIds`, so an intervening render (a flushed debounce, a
   * settings repaint) makes the new headings look already-seen and
   * this becomes a silent no-op.
   *
   * `render: false` folds without painting, for a caller that already
   * has a debounced `update()` queued (see `foldSyncedHeadings`).
   * `only` limits the fold to those ids (null = every new heading).
   */
  applyMaxLevelToNewHeadings(
    opts: { render?: boolean; only?: ReadonlySet<string> | null } = {},
  ): void {
    const view = this.view;
    if (!view) return;
    const doc = view.state.doc;
    this.currentDoc = doc;
    const maxLevel = this.maxLevel;
    const entries = collectHeadings(doc, { skipCite: true }); // cite unused here
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      if (entry.id == null) continue;
      if (this.lastSeenIds.has(entry.id)) continue; // not new
      if (opts.only && !opts.only.has(entry.id)) continue;
      const next = entries[i + 1];
      const hasChildren = next != null && next.level > entry.level;
      if (!hasChildren) continue;
      if (entry.level >= maxLevel) {
        this.collapsed.add(entry.id);
      }
    }
    if (opts.render === false) {
      // Mark them seen now, as the skipped render would have, so a second
      // call before the queued render doesn't treat them as new again.
      for (const entry of entries) if (entry.id != null) this.lastSeenIds.add(entry.id);
      return;
    }
    this.render(doc);
  }

  /** Fold the headings a sync-origin transaction (a partner's edit, a
   *  joined session's fill) brought in to this pane's depth. Called from
   *  dispatchTransaction, which also queues the debounced `update()` — so
   *  this only folds, never paints: rendering here too rebuilt the whole
   *  outline synchronously for every received batch, then again in the
   *  debounced update. A transaction that can't have added a heading (a
   *  partner's typing) skips even the heading walk.
   *
   *  Only the headings `tr` itself carried fold: the user's own paste
   *  since the last render is unseen too (renders wait for a pause in
   *  the edits), so a partner's batch can land in between. */
  foldSyncedHeadings(tr: Transaction): void {
    if (!trMayAddHeadings(tr)) return;
    this.applyMaxLevelToNewHeadings({ render: false, only: trHeadingIds(tr) });
  }

  /** Positions (in `doc`) of the live zones the divergence plugin has flagged.
   *  The plugin keys divergence by zone IDENTITY, so we walk the doc's zones and
   *  map any whose identity is in the diverged set to their current position. */
  private divergedZonePositions(doc: PMNode): ReadonlySet<number> {
    const diverged = this.view
      ? transclusionDivergenceKey.getState(this.view.state)?.diverged
      : undefined;
    if (!diverged || diverged.size === 0) return EMPTY_POSITIONS;
    const out = new Set<number>();
    doc.descendants((node, pos) => {
      if (!isTransclusionNode(node)) return mayHoldTransclusion(node);
      if (diverged.has(zoneIdentity(node))) out.add(pos);
      return false; // zones never nest
    });
    return out;
  }

  private render(doc: PMNode): void {
    this.renderList(doc);
    // The rebuild clears the list — drop slots and the dragged rows' grey
    // included. A rebuild mid-drag is routine in a shared document (every
    // partner edit), and it left the drag hit-testing detached slots, so
    // headers could not be dropped anywhere. Put the drag chrome back.
    if (dragController.isActive()) this.restoreDragChrome();
  }

  /** Re-render this panel's drop slots and re-grey the rows being dragged
   *  (no-op for a read-only panel, which is never a drop surface). */
  private restoreDragChrome(): void {
    const session = dragController.getSession();
    if (!session || this.readOnly || !this.unregisterSurface) return;
    this.renderDropIndicators(session.items[0]!.level);
    this.markDraggingRows();
  }

  /** Grey every row the active drag carries: its headings by id, a live
   *  view's window rows, and every row of a dragged live zone. */
  private markDraggingRows(): void {
    const session = dragController.getSession();
    if (!session || session.view !== this.view) return;
    const ids = new Set(
      session.items.map((it) => it.id).filter((id): id is string => id != null),
    );
    const doc = session.view.state.doc;
    const unitStarts = new Set(
      session.items
        .filter((it) => {
          const n = doc.nodeAt(it.from);
          return !!n && (isTransclusionNode(n) || isSelfRef(n));
        })
        .map((it) => it.from),
    );
    for (const [li, entry] of this.liEntries) {
      if (
        (entry.id != null && ids.has(entry.id)) ||
        (entry.windowed === true && unitStarts.has(entry.pos)) ||
        (entry.zonePos != null && unitStarts.has(entry.zonePos))
      ) {
        li.classList.add('pmd-nav-item-dragging');
      }
    }
  }

  private renderList(doc: PMNode, skipIfUnchanged = false): void {
    const entries = collectOutlineWithWindows(doc);

    // Refresh the `lastSeenIds` set so `applyMaxLevelToNewHeadings`
    // (called by the multi-pane shell after cross-view drops) can
    // diff future renders against it.
    const seen = new Set<string>();
    for (const entry of entries) {
      if (entry.id != null) seen.add(entry.id);
    }
    this.lastSeenIds = seen;

    // Find-hit nav decoration: for each pending hit position, work
    // out which RENDERED heading entry will be its deepest visible
    // ancestor (entries hidden under a collapsed parent don't
    // count, but the collapsed parent itself does). Stored by
    // entry index so the rendering loop below can light up the
    // right `<li>` cheaply.
    const hitEntryIndices = this.computeFindHitAncestorEntries(entries);

    // Positions of live zones whose source has diverged (the divergence plugin's
    // set, mapped from zone identity to position in THIS doc) — so the run's
    // first nav row can carry a "source updated" dot, mirroring the editor badge.
    const divergedZones = this.divergedZonePositions(doc);

    // Card numbers, mirroring the editor's numbering pass: wrapping
    // card/analytic_unit position → computed label, gated on the same
    // display toggle. O(top-level children) — cheap next to the DOM
    // rebuild below.
    const numberLabels = settings.get('showCardNumbering') ? computeNumbering(doc).cards : null;
    // Per-entry card number label. Windowed (live-view projection) rows
    // carry the mirrored card's REAL position precomputed at projection
    // time — computeNumbering keys a live view's cards by those positions
    // (host-contextual, the same numbers the editor renders in the
    // window), so projected rows number like everything else. Only the
    // wrapper's FIRST heading row carries a label, matching the editor,
    // which decorates the tag line. A heading at `pos` is its wrapper's
    // first child exactly when a wrapper starts at `pos - 1`, so look that
    // key up directly: `doc.resolve` scans the top-level children
    // linearly, ~85ms for every tag of a 9,600-section file.
    const labels: (NumberLabel | undefined)[] = entries.map((entry) => {
      if (!numberLabels || (entry.type !== 'tag' && entry.type !== 'analytic')) return undefined;
      const cardPos = entry.windowed ? (entry.windowCardPos ?? null) : entry.pos - 1;
      return cardPos != null ? numberLabels.get(cardPos) : undefined;
    });

    // Search: matches (and their ancestors, `keep`) are revealed even under
    // a collapsed parent or past the level filter; "Hide non-matches"
    // shows ONLY those rows.
    const search = this.currentSearch(doc, entries);
    const hideNonMatches = search != null && settings.get('navSearchHideNonMatches');

    // Everything the rows below read, minus positions (an edit shifts
    // every later heading's pos without changing any row). Zones are
    // keyed by ordinal for the same reason.
    const showCite = settings.get('showCitePreview');
    const parts: string[] = [
      `${[...this.collapsed].join(',')}|${this.selectedWindowPos}|${showCite}|${hideNonMatches}|${this.searchActiveIndex}`,
    ];
    let zoneOrd = 0;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!;
      if (e.zonePos != null && entries[i - 1]?.zonePos !== e.zonePos) zoneOrd++;
      parts.push(
        `${e.type}\u0001${e.level}\u0001${e.id}\u0001${e.text}\u0001${e.cite}\u0001${e.zonePos == null ? '' : zoneOrd}` +
          `\u0001${e.windowed ? 1 : 0}\u0001${labels[i] ? `${labels[i]!.kind}:${labels[i]!.text}` : ''}\u0001${hitEntryIndices.has(i) ? 1 : 0}` +
          `\u0001${e.zonePos != null && divergedZones.has(e.zonePos) ? 1 : 0}` +
          `\u0001${search?.matchAt.get(i) ?? ''}\u0001${search?.keep.has(i) ? 1 : 0}`,
      );
    }
    const key = parts.join('\u0002');
    if (skipIfUnchanged && key === this.lastRenderKey) {
      // Same rows: refresh the rendered entries in place (pos, zonePos,
      // windowCardPos shift with edits; the row listeners hold these
      // same objects) instead of rebuilding.
      const rows = [...this.liEntries];
      for (let r = 0; r < rows.length; r++) {
        const [li, old] = rows[r]!;
        Object.assign(old, entries[this.renderedEntryIdx[r]!]);
        // Usually already current (remapPositions runs per edit); an
        // attribute write invalidates style even when the value is equal.
        const p = String(old.pos);
        if (li.dataset['pos'] !== p) li.dataset['pos'] = p;
      }
      return;
    }
    this.lastRenderKey = key;
    this.renderedEntryIdx = [];

    // Clear and re-build.
    this.listEl.innerHTML = '';
    this.liEntries.clear();
    this.collapsibleIds.clear();

    if (entries.length === 0) {
      this.listEl.style.display = 'none';
      this.emptyEl.style.display = '';
      return;
    }

    this.emptyEl.style.display = 'none';
    this.listEl.style.display = '';

    this.renderedSearchResults = search != null;
    this.searchHitRows = [];
    this.searchStatusEl.textContent = !search
      ? ''
      : search.matchAt.size === 0
        ? 'No matches'
        : `${search.matchAt.size} ${search.matchAt.size === 1 ? 'match' : 'matches'}`;
    if (search && this.searchActiveIndex >= search.matchAt.size) this.searchActiveIndex = 0;

    // Skip-tracking: when we encounter a collapsed heading, we hide
    // every following entry whose level is deeper than it, until we
    // hit one at the same or shallower level.
    let skipBelowLevel: number | null = null;
    // Middle truncation needs the label split into a shrinking head and
    // a fixed tail (see fillNavLabel). Not on mobile, whose outline
    // clamps to three lines instead.
    const splitTail = settings.get('navLongHeadings') === 'middle' && !isMobileShellActive();

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;

      let shownByOutline = true;
      if (skipBelowLevel != null) {
        if (entry.level > skipBelowLevel) shownByOutline = false;
        else skipBelowLevel = null;
      }

      const next = entries[i + 1];
      // Windowed (projected) rows are read-only leaves — never collapsible.
      const hasChildren = !entry.windowed && next != null && next.level > entry.level;
      const collapsed = entry.id != null && this.collapsed.has(entry.id);
      if (hasChildren && entry.id != null) this.collapsibleIds.add(entry.id);
      if (shownByOutline && hasChildren && collapsed) skipBelowLevel = entry.level;

      const kept = search != null && search.keep.has(i);
      if (hideNonMatches ? !kept : !(shownByOutline || kept)) continue;
      const matchAt = search?.matchAt.get(i);

      const li = document.createElement('li');
      li.className = `pmd-nav-item pmd-nav-level-${entry.level} pmd-nav-type-${entry.type}`;
      if (entry.windowed) li.classList.add('pmd-nav-item-window');
      if (entry.id) li.dataset['id'] = entry.id;
      li.dataset['pos'] = String(entry.pos);
      if (
        (entry.id != null && this.selectedIds.has(entry.id)) ||
        (entry.windowed && entry.pos === this.selectedWindowPos)
      ) {
        li.classList.add('pmd-nav-item-selected');
      }
      if (hitEntryIndices.has(i)) {
        li.classList.add('pmd-nav-item-find-hit');
      }
      // Transcluded run: a faint green rail marks headings that live inside a
      // live zone, mirroring the editor's zone rail. `next` is entries[i+1].
      if (entry.zonePos != null) {
        li.classList.add('pmd-nav-item-zone');
        const prev = entries[i - 1];
        const isZoneStart = !prev || prev.zonePos !== entry.zonePos;
        const isZoneEnd = !next || next.zonePos !== entry.zonePos;
        if (isZoneStart) li.classList.add('pmd-nav-item-zone-start');
        if (isZoneEnd) li.classList.add('pmd-nav-item-zone-end');
        // Diverged run: a second "source updated" rail (configurable muted red)
        // that runs flush to the RIGHT of the green transclusion rail, spanning
        // the whole zone like it — echoing the editor's glyph badge.
        if (divergedZones.has(entry.zonePos)) {
          li.classList.add('pmd-nav-item-diverged');
          if (isZoneStart) li.classList.add('pmd-nav-item-diverged-start');
          if (isZoneEnd) li.classList.add('pmd-nav-item-diverged-end');
          const rail = document.createElement('span');
          rail.className = 'pmd-nav-diverged-rail';
          li.appendChild(rail);
        }
      }

      const chevron = document.createElement('span');
      chevron.className = 'pmd-nav-chevron';
      if (hasChildren) {
        setIcon(chevron, collapsed ? 'chevron-right' : 'chevron-down');
        chevron.classList.add('pmd-nav-chevron-active');
        chevron.addEventListener('click', (e) => {
          e.stopPropagation();
          this.toggleCollapsed(entry);
        });
      } else {
        // Leaf — keep a placeholder for indent alignment.
        chevron.classList.add('pmd-nav-chevron-leaf');
      }
      li.appendChild(chevron);

      // Card number glyph — the editor's computed label for this row's
      // wrapping card/analytic_unit (an in-card analytic under a
      // numbered tag stays bare; see `labels` above).
      const numLabel = labels[i];
      if (numLabel) {
        const glyph = createNumberGlyph(numLabel);
        glyph.classList.add('pmd-nav-card-number');
        li.appendChild(glyph);
      }

      const label = document.createElement('span');
      label.className = 'pmd-nav-label';
      // Whitespace-only headings must render exactly like empty ones: a
      // space-filled text node defeats the `:empty::before` NBSP rule
      // that holds an empty row at full height, yet still collapses to
      // zero width — yielding a squashed row. Normalize to truly empty
      // so the CSS fallback applies.
      const labelText = entry.text.trim() === '' ? '' : entry.text;
      let labelRange: { from: number; to: number } | null = null;
      if (matchAt != null) {
        li.classList.add('pmd-nav-search-hit');
        this.searchHitRows.push(li);
        const text = entry.text;
        const qLen = normalizeForSearch(this.searchQuery.trim()).length;
        const range = matchAt >= 0 ? searchMatchRange(text, matchAt, qLen) : null;
        if (range) {
          labelRange = range;
        } else if (matchAt < 0) {
          // Matched in the text under the heading, not its own text.
          li.classList.add('pmd-nav-search-content-hit');
          const dot = document.createElement('span');
          dot.className = 'pmd-nav-search-content-dot';
          dot.title = 'Match in the text under this heading';
          li.appendChild(dot);
        }
      }
      fillNavLabel(label, labelText, labelRange, splitTail && NAV_LONG_HEADING_TYPES.has(entry.type));
      li.appendChild(label);

      if (entry.cite && settings.get('showCitePreview')) {
        const citePreview = document.createElement('span');
        citePreview.className = 'pmd-nav-cite-preview';
        citePreview.textContent = entry.cite;
        citePreview.title = entry.cite;
        li.appendChild(citePreview);
      }

      if (entry.windowed) {
        // Read-only projected row: a plain click scrolls to the window; a
        // pickup-drag moves the WHOLE live view (the `self_ref`). Routed through
        // the same pointer handler as headings so it reuses the drag machinery —
        // it just has no id-selection or context menu (nothing real to act on).
        li.addEventListener('pointerdown', (e) => this.onLiPointerDown(e, entry, li));
      } else {
        // Pointer-based handler: distinguishes click (jump-to) from drag
        // (move heading), and detects double-clicks (collapse toggle) in
        // `onDragUp` rather than via the native `dblclick`, which a plain
        // click's nav re-render would invalidate.
        li.addEventListener('pointerdown', (e) => this.onLiPointerDown(e, entry, li));
        li.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          if (!isRightClickContextMenu(e)) return; // Ctrl+click is not a right-click
          // On mobile the browser synthesizes contextmenu from the same
          // long-press that arms row pickup — suppress the menu there.
          if (isMobileShellActive()) return;
          this.openContextMenu(e.clientX, e.clientY, entry);
        });
      }

      this.liEntries.set(li, entry);
      this.renderedEntryIdx.push(i);
      this.listEl.appendChild(li);
    }
    this.syncSearchActiveRow(false);
  }

  /** Run the same skip/stack logic the render loop uses, but
   *  return the set of entry indices that should be marked as
   *  "contains a find hit somewhere in its rendered subtree".
   *
   *  For each hit position, the matching entry is the deepest
   *  one currently on the render stack at the time the iteration
   *  reaches the hit's position — i.e., the deepest visible
   *  ancestor. Entries under a collapsed parent never enter the
   *  stack so a hit inside them surfaces on the collapsed parent
   *  instead. */
  private computeFindHitAncestorEntries(
    entries: HeadingEntry[],
  ): Set<number> {
    const hits = this.findHitPositions;
    const out = new Set<number>();
    if (hits.length === 0 || entries.length === 0) return out;
    const sortedHits = hits.slice().sort((a, b) => a - b);

    // Render stack of CURRENTLY-VISIBLE entries (indices into
    // `entries`), maintaining strictly-increasing levels — same
    // shape as the render loop's view of "what ancestors are
    // currently shown above each line".
    const stack: number[] = [];
    let skipBelowLevel: number | null = null;
    let hitIdx = 0;

    const consumePendingHitsUpTo = (posExclusive: number): void => {
      while (hitIdx < sortedHits.length && sortedHits[hitIdx]! < posExclusive) {
        if (stack.length > 0) out.add(stack[stack.length - 1]!);
        hitIdx++;
      }
    };

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      // Any hits with position < this entry's position belong to
      // whichever entry is currently on top of the stack.
      consumePendingHitsUpTo(entry.pos);
      if (skipBelowLevel !== null) {
        if (entry.level > skipBelowLevel) continue;
        skipBelowLevel = null;
      }
      // Pop entries from the stack whose level is at-or-deeper
      // than this entry's level (this entry will replace them at
      // its slot in the outline).
      while (
        stack.length > 0 &&
        entries[stack[stack.length - 1]!]!.level >= entry.level
      ) {
        stack.pop();
      }
      stack.push(i);
      // If this entry is collapsed AND has children, hide every
      // deeper entry until a sibling-or-shallower one shows up.
      const next = entries[i + 1];
      const hasChildren = next != null && next.level > entry.level;
      const collapsed = entry.id != null && this.collapsed.has(entry.id);
      if (hasChildren && collapsed) {
        skipBelowLevel = entry.level;
      }
    }
    // Hits past the last heading attribute to the deepest stack
    // entry still in scope.
    consumePendingHitsUpTo(Infinity);

    return out;
  }

  private toggleCollapsed(entry: HeadingEntry): void {
    if (entry.id == null) return;
    if (this.collapsed.has(entry.id)) {
      this.collapsed.delete(entry.id);
    } else {
      this.collapsed.add(entry.id);
    }
    if (this.currentDoc) this.render(this.currentDoc);
  }

  // ---------------------------------------------- Search tab ----

  /** True while the outline is showing SEARCH RESULTS: the bar is open
   *  with something typed. Result rows are for finding and collecting, not
   *  for editing the outline: a click jumps, Cmd/Shift-click selects (among
   *  the rows shown), the arrows fold, and a drag can only end on the
   *  dropzone or the Send pill. Rearranging, Cut and Delete wait for the
   *  search to be cleared — the rows are not neighbours in the document,
   *  so "between these two" is not a place, and a range across them would
   *  take headings the user cannot see. */
  private searchResultsShown(): boolean {
    return this.searchMode && normalizeForSearch(this.searchQuery.trim()) !== '';
  }

  /** Re-render for a search change (typing, opening, closing, options) and
   *  put the selection and the caret highlight back on rows that exist. */
  private renderForSearch(): void {
    if (!this.currentDoc) return;
    // Results → full outline (search closed or cleared): everything the
    // search hid comes back above the row the user was on, so the same
    // scroll offset would show somewhere else entirely. Keep that row
    // where it sits on screen.
    const anchor = this.renderedSearchResults ? this.captureScrollAnchor() : null;
    this.render(this.currentDoc);
    if (anchor && !this.renderedSearchResults) this.restoreScrollAnchor(anchor);
    this.pruneSelectionToShownRows();
    // A deliberate multi-selection of results stands; otherwise the single
    // highlight follows the caret, as after any other re-render.
    if (this.selectedIds.size <= 1) this.resyncCaretHighlight();
  }

  /** The element that scrolls the outline: the list itself in the
   *  single-window layout, the section body in the three-pane rail. */
  private navScroller(): HTMLElement {
    const list = this.listEl;
    return list.scrollHeight > list.clientHeight
      ? list
      : (list.closest<HTMLElement>('.pmd-multi-nav-body') ?? list);
  }

  /** The row to hold in place across a re-render, and where it is on
   *  screen: the selected row, else the keyboard-active match, else the
   *  first row in view. */
  private captureScrollAnchor(): { id: string | null; pos: number; top: number } | null {
    const view = this.navScroller().getBoundingClientRect();
    const rows = [...this.liEntries.keys()];
    const inView = (li: HTMLLIElement): boolean => {
      const r = li.getBoundingClientRect();
      return r.bottom > view.top && r.top < view.bottom;
    };
    const li =
      rows.find((r) => r.classList.contains('pmd-nav-item-selected') && inView(r)) ??
      rows.find((r) => r.classList.contains('pmd-nav-search-active') && inView(r)) ??
      rows.find((r) => r.classList.contains('pmd-nav-item-selected')) ??
      rows.find(inView);
    const entry = li && this.liEntries.get(li);
    if (!li || !entry) return null;
    return { id: entry.id, pos: entry.pos, top: li.getBoundingClientRect().top };
  }

  /** Scroll so the anchor row is back at its captured screen position. If
   *  the row is no longer rendered (a match the level filter hides once the
   *  search is closed), the nearest rendered row above it stands in. */
  private restoreScrollAnchor(anchor: { id: string | null; pos: number; top: number }): void {
    let target: HTMLLIElement | null = null;
    let nearest: { li: HTMLLIElement; pos: number } | null = null;
    for (const [li, entry] of this.liEntries) {
      if (anchor.id != null && entry.id === anchor.id) {
        target = li;
        break;
      }
      if (entry.pos <= anchor.pos && (!nearest || entry.pos >= nearest.pos)) nearest = { li, pos: entry.pos };
    }
    const li = target ?? nearest?.li;
    if (!li) return;
    const scroller = this.navScroller();
    const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const next = scroller.scrollTop + (li.getBoundingClientRect().top - anchor.top);
    scroller.scrollTop = Math.max(0, Math.min(next, max));
  }

  /** Drop selected ids whose rows are not shown — a selection must never
   *  carry a heading the search has hidden into a drag or a Copy. */
  private pruneSelectionToShownRows(): void {
    if (!this.searchResultsShown() || this.selectedIds.size === 0) return;
    const shown = new Set<string>();
    for (const entry of this.liEntries.values()) if (entry.id != null) shown.add(entry.id);
    let changed = false;
    for (const id of [...this.selectedIds]) {
      if (!shown.has(id)) {
        this.selectedIds.delete(id);
        changed = true;
      }
    }
    if (!changed) return;
    if (this.selectedIds.size === 0) {
      this.selectionAnchorId = null;
      this.selectionLevel = null;
    } else if (this.selectionAnchorId && !this.selectedIds.has(this.selectionAnchorId)) {
      this.selectionAnchorId = this.selectedIds.values().next().value ?? null;
    }
    this.applySelectionClasses();
  }

  /** Open (true) or close (false) the search bar. Opening focuses and
   *  selects the field so typing replaces the last query; the query
   *  survives closing, like Word's pane, but only applies while open. */
  setSearchMode(on: boolean): void {
    if (on === this.searchMode) {
      if (on) this.focusSearchInput();
      return;
    }
    this.searchMode = on;
    // Pane-wide Escape, only while the search is open. Capture phase: the
    // editor's own Escape handling must not see a press that closed this.
    if (on) {
      this.lastPointerInPane = true; // opened from this pane's button
      document.addEventListener('pointerdown', this.boundTrackPointer, true);
      document.addEventListener('keydown', this.boundSearchEscape, true);
      document.addEventListener('keydown', this.boundReleaseOnKey, true);
      document.addEventListener('focusin', this.boundReleaseOnFocus, true);
    } else {
      this.removeSearchEscapeListeners();
    }
    this.root.classList.toggle('pmd-nav-searching', on);
    this.searchBtn.classList.toggle('pmd-nav-search-btn-active', on);
    this.searchBtn.setAttribute('aria-pressed', String(on));
    const label = on ? 'Close search' : this.closeLabel;
    this.closeBtn.title = label;
    this.closeBtn.setAttribute('aria-label', label);
    this.searchActiveIndex = 0;
    this.flushSearchRender();
    this.renderForSearch();
    if (on) this.focusSearchInput();
    // Closing from the × or the magnifier: typing goes back to the editor.
    else if (this.root.contains(document.activeElement)) this.view?.focus();
  }

  private removeSearchEscapeListeners(): void {
    document.removeEventListener('pointerdown', this.boundTrackPointer, true);
    document.removeEventListener('keydown', this.boundSearchEscape, true);
    document.removeEventListener('keydown', this.boundReleaseOnKey, true);
    document.removeEventListener('focusin', this.boundReleaseOnFocus, true);
  }

  /** Apply a pending (debounced) query now. */
  private flushSearchRender(): void {
    if (this.searchRenderTimer === null) return;
    clearTimeout(this.searchRenderTimer);
    this.searchRenderTimer = null;
  }

  private focusSearchInput(): void {
    this.searchInput.focus();
    this.searchInput.select();
  }

  /** Mirror the persisted search options into the bar's controls. */
  private syncSearchControls(): void {
    this.searchLevelSelect.value = String(settings.get('navSearchLevel'));
    this.searchHideBox.checked = settings.get('navSearchHideNonMatches');
    this.searchContentBox.checked = settings.get('navSearchContent');
  }

  private onSearchKeyDown(e: KeyboardEvent): void {
    if (e.isComposing) return;
    // Arrows / Enter act on the results for what is typed NOW.
    if (this.searchRenderTimer !== null && e.key !== 'Escape') {
      this.flushSearchRender();
      this.renderForSearch();
    }
    const hits = this.searchHitRows;
    if (e.key === 'Escape') {
      // Escape closes the search outright (the query is kept for the next
      // open, selected, so typing replaces it).
      e.preventDefault();
      e.stopPropagation();
      this.setSearchMode(false);
      this.view?.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (hits.length === 0) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      this.searchActiveIndex = (this.searchActiveIndex + step + hits.length) % hits.length;
      this.syncSearchActiveRow(true);
      // Preview: scroll the editor to the highlighted heading but keep
      // typing focus in the field (Word's pane does the same).
      const entry = this.liEntries.get(hits[this.searchActiveIndex]!);
      if (entry) this.jumpTo(entry, { focus: false });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const li = hits[this.searchActiveIndex] ?? hits[0];
      const entry = li && this.liEntries.get(li);
      if (entry) this.jumpTo(entry);
    }
  }

  /** Light the keyboard-active match row (skeleton rows are skipped). */
  private syncSearchActiveRow(scroll: boolean): void {
    this.searchHitRows.forEach((li, i) => {
      const active = i === this.searchActiveIndex;
      li.classList.toggle('pmd-nav-search-active', active);
      if (active && scroll) li.scrollIntoView?.({ block: 'nearest' });
    });
  }

  /** The active search over `entries`, or null when the bar is closed or
   *  the query is empty. Cached per doc + query + options. */
  private currentSearch(doc: PMNode, entries: HeadingEntry[]): SearchResult | null {
    const query = normalizeForSearch(this.searchQuery.trim());
    if (!this.searchMode || !query) return null;
    const level = settings.get('navSearchLevel');
    const content = settings.get('navSearchContent');
    const key = `${level}|${content}|${query}`;
    if (this.searchCache && this.searchCache.doc === doc && this.searchCache.key === key) {
      return this.searchCache.result;
    }
    const result = computeSearch(doc, entries, query, level, content);
    this.searchCache = { key, doc, result };
    return result;
  }

  // ---------------------------------------------- Drag-and-drop ----

  private onLiPointerDown(
    e: PointerEvent,
    entry: HeadingEntry,
    li: HTMLLIElement,
  ): void {
    if (e.button !== 0) return; // primary button only
    // Ignore clicks that originated on the chevron — it has its own
    // handler and shouldn't initiate a drag.
    const target = e.target as HTMLElement;
    if (target.closest('.pmd-nav-chevron')) return;

    // Window (read-only projected) row: no id-selection. A plain release jumps to
    // the window (onDragUp's click path handles id:null); a drag moves the whole
    // live view (startDrag). Inert as a "send to…" destination.
    if (entry.windowed) {
      if (this.destinationCb) return;
      this.pointerDownModifier = 'none';
      this.deferredClickFinalize = null;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.dragStartLi = li;
      this.dragStartEntry = entry;
      this.attachDragHandlers();
      return;
    }

    // Capture modifier state so pointerup-without-drag knows whether
    // it's a plain click (jumpTo) or a Ctrl/Shift click (selection-only).
    this.pointerDownModifier = e.shiftKey
      ? 'shift'
      : e.metaKey || e.ctrlKey
        ? 'meta'
        : 'none';

    // Apply the selection update for Shift/Ctrl right away.
    // Plain clicks defer the "replace selection with this entry" if
    // the entry is part of a multi-selection — drag should use the
    // existing multi, but a plain click without drag should single-
    // select.
    this.deferredClickFinalize = null;
    if (this.pointerDownModifier === 'shift') {
      this.handleShiftClick(entry);
    } else if (this.pointerDownModifier === 'meta') {
      this.handleCtrlClick(entry);
    } else {
      // plain
      if (
        entry.id != null &&
        this.selectedIds.has(entry.id) &&
        this.selectedIds.size > 1
      ) {
        this.deferredClickFinalize = entry;
      } else {
        this.selectSingle(entry);
      }
    }

    this.dragStartX = e.clientX;
    this.dragStartY = e.clientY;
    this.dragStartLi = li;
    this.dragStartEntry = entry;

    // Mobile: arm the drag by long-press, never by movement (movement
    // is a scroll). Destination mode is tap-only — no pickup at all —
    // and read mode disables mobile pickup entirely.
    if (
      isMobileShellActive() &&
      !this.readOnly &&
      !this.destinationCb &&
      !settings.get('readMode') &&
      settings.get('dragInteractions')
    ) {
      this.cancelLongPress();
      this.longPressLi = li;
      this.longPressTimer = window.setTimeout(() => {
        this.longPressTimer = null;
        li.classList.add('pmd-nav-longpress-armed');
        if (typeof navigator.vibrate === 'function') navigator.vibrate(15);
        this.startDrag();
        document.addEventListener('touchmove', this.boundTouchBlocker, {
          passive: false,
        });
      }, NAV_LONG_PRESS_MS);
    }

    this.attachDragHandlers();
  }

  /** Attach the document-level gesture handlers (idempotent). Used by
   *  both row pointerdowns (click / drag / long-press) and list-level
   *  pointerdowns (mobile pan). Detached in `cleanupDrag`. */
  private attachDragHandlers(): void {
    if (this.dragHandlersAttached) return;
    document.addEventListener('pointermove', this.boundOnDragMove);
    document.addEventListener('pointerup', this.boundOnDragUp);
    document.addEventListener('keydown', this.boundOnDragKey);
    // keyup so the copy-modifier indicator clears the moment the
    // user releases Ctrl/Option mid-drag without moving the pointer.
    document.addEventListener('keyup', this.boundOnDragKeyUp);
    this.dragHandlersAttached = true;
  }

  private cancelLongPress(): void {
    if (this.longPressTimer !== null) {
      window.clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
    this.longPressLi?.classList.remove('pmd-nav-longpress-armed');
    this.longPressLi = null;
    document.removeEventListener('touchmove', this.boundTouchBlocker);
  }

  // ---- Selection helpers ----

  private selectSingle(entry: HeadingEntry): void {
    if (entry.id == null) {
      this.clearSelection();
      return;
    }
    const wasSize = this.selectedIds.size;
    const onlyMember = wasSize === 1 && this.selectedIds.has(entry.id);
    this.selectedIds = new Set([entry.id]);
    this.selectionAnchorId = entry.id;
    this.selectionLevel = entry.level;
    if (!onlyMember) this.applySelectionClasses();
  }

  private clearSelection(): void {
    if (
      this.selectedIds.size === 0 &&
      this.selectionAnchorId === null &&
      this.selectedWindowPos === null
    ) {
      return;
    }
    this.selectedIds.clear();
    this.selectionAnchorId = null;
    this.selectionLevel = null;
    this.selectedWindowPos = null;
    this.applySelectionClasses();
  }

  /**
   * Caret-tracking entry point. Called from the editor's
   * `dispatchTransaction` whenever the caret position changes. Finds
   * the heading whose section contains `pos` (= largest
   * `entry.pos <= pos`) and updates the nav-pane highlight to point
   * at it. No-op if the resulting selection would match the current
   * one. Always sets a single selection — explicit multi-select via
   * Ctrl/Shift-click is intentionally collapsed on the next caret
   * movement, matching user intuition that the nav-pane reflects
   * "where the cursor is."
   *
   * Iterates `liEntries` (the currently-rendered nav items) rather
   * than walking the doc — cheap (O(N_visible_headings), typically a
   * few hundred at most) and uses the positions that are already
   * cached alongside the DOM. Positions can drift slightly between
   * doc edits and the next debounced `update()` (~200ms); the
   * highlight may briefly point at a stale neighbor in that window,
   * which is acceptable for a visual indicator.
   *
   * Auto-scrolling the pane to bring the highlight into view is opt-in
   * (`navFollowCursor`, default off) — unconditional scrolling would
   * dominate scroll behavior for users who scroll the editor freely,
   * which is why this stayed highlight-only until asked for. The
   * following mode only moves the pane when the highlight actually
   * CHANGES rows and the new row is off-screen; see
   * `scrollCaretRowIntoView`.
   *
   * `opts.preserveMultiSelect`: set by the POSITIONAL RESYNC callers
   * (post-rebuild / divergence refresh), where the caret didn't move —
   * the doc changed under it. An explicit Shift/Ctrl-click multi-select
   * survives those as long as the caret's heading is still one of its
   * members: the numbering toggles edit the very cards the group
   * covers, and users run them repeatedly on one selection. Real caret
   * movement (the gated dispatchTransaction path) omits the flag and
   * collapses as documented above.
   */
  setCaretHeading(
    pos: number,
    selfRefPos: number | null = null,
    opts?: { preserveMultiSelect?: boolean },
  ): void {
    // A node-selected live view carries the caret onto ITS window row(s) rather
    // than the heading above it. The projected rows share the `self_ref`'s
    // position and have `id: null`, so track the window by position and light
    // those rows directly (the id-keyed selection can't reach them).
    if (selfRefPos !== null) {
      const changed = this.selectedWindowPos !== selfRefPos || this.selectedIds.size > 0;
      this.selectedIds.clear();
      this.selectionAnchorId = null;
      this.selectionLevel = null;
      this.selectedWindowPos = selfRefPos;
      if (changed) this.applySelectionClasses();
      return;
    }
    const hadWindow = this.selectedWindowPos !== null;
    this.selectedWindowPos = null;
    let best: HeadingEntry | null = null;
    for (const entry of this.liEntries.values()) {
      if (entry.id == null) continue;
      if (entry.pos > pos) continue;
      if (best === null || entry.pos > best.pos) best = entry;
    }
    // Search results: the nearest row above the caret is no longer
    // necessarily a heading the caret is INSIDE (its real heading may be
    // hidden). Light a row only when it truly contains the caret.
    if (best !== null && this.searchResultsShown() && this.view) {
      const range = computeHeadingRange(this.view.state.doc, best);
      if (!range || pos < range.from || pos > range.to) {
        // Leave a deliberate multi-selection of results alone.
        if (opts?.preserveMultiSelect === true && this.selectedIds.size > 1) {
          if (hadWindow) this.applySelectionClasses();
          return;
        }
        best = null;
      }
    }
    if (best === null) {
      this.clearSelection();
      if (hadWindow) this.applySelectionClasses();
      return;
    }
    if (
      opts?.preserveMultiSelect === true &&
      this.selectedIds.size > 1 &&
      best.id != null &&
      this.selectedIds.has(best.id)
    ) {
      // Resync with the caret still inside the group — keep it.
      if (hadWindow) this.applySelectionClasses();
      return;
    }
    if (!hadWindow && this.selectedIds.size === 1 && this.selectedIds.has(best.id!)) return;
    this.selectSingle(best);
    // Reached only when the highlight moved to a DIFFERENT row (every
    // no-change path returned above), which is what keeps following from
    // fighting the user: typing inside one section can't scroll the pane.
    //
    // Positional resyncs are excluded. `preserveMultiSelect` marks exactly
    // those callers (see the opts docs above): the caret did NOT move, the
    // doc changed under it — a drag-reorder, a debounced rebuild, a level
    // change. Scrolling there would yank the pane for something the user
    // didn't do with the cursor, and the level-change caller wants the
    // 'top' anchoring instead, which it applies itself.
    if (opts?.preserveMultiSelect !== true && settings.get('navFollowCursor')) {
      this.scrollCaretRowIntoView('nearest');
    }
  }

  /**
   * `navFollowScroll`: on editor scroll, light the section at the top of
   * the viewport, as if the caret were there. A caret move re-lights the
   * caret's own section through the usual `setCaretHeading` path.
   * Skipped mid-drag and while a Shift/Ctrl multi-select stands, so
   * scrolling never throws away a deliberate selection.
   */
  private installScrollFollow(view: EditorView): void {
    this.detachScrollFollow?.();
    this.detachScrollFollow = null;
    // Scroll doesn't bubble, so catch it in the capture phase. Resolving
    // the scroller up front would break in multi-pane, which mounts the
    // editor after `attach` and moves it between slots.
    let scroller: Element | null = null;
    let frame = 0;
    const sync = (): void => {
      frame = 0;
      if (this.view !== view || !settings.get('navFollowScroll')) return;
      if (dragController.isActive() || this.selectedIds.size > 1) return;
      const dom = view.dom.getBoundingClientRect();
      const box = scroller?.getBoundingClientRect();
      const top = Math.max(box?.top ?? 0, dom.top);
      const bottom = Math.min(box?.bottom ?? window.innerHeight, dom.bottom);
      // The caret wins while it's on screen: the scroll may be the editor
      // keeping the caret in view (typing, arrowing past the bottom), and
      // the section at the top of the window isn't the one being edited.
      const { state } = view;
      const caret = view.coordsAtPos(state.selection.head);
      if (caret.bottom > top && caret.top < bottom) {
        this.setCaretHeading(state.selection.from, selfRefSelectionPos(state));
      } else {
        // A few px down so a heading `scrollToHeadingId` aligned to the
        // top edge counts as on screen.
        const hit = view.posAtCoords({ left: dom.left + dom.width / 2, top: top + 8 });
        if (!hit) return;
        this.setCaretHeading(hit.pos);
      }
      // Pane scrolling stays `navFollowCursor`'s call: `setCaretHeading`
      // already brings the lit row into view when that is on, and a user
      // who turned it off asked the pane to hold still.
    };
    const onScroll = (e: Event): void => {
      const t = e.target;
      if (t instanceof Element) {
        if (!t.contains(view.dom)) return;
        scroller = t;
      } else {
        scroller = null; // document / viewport scroll
      }
      if (!frame) frame = requestAnimationFrame(sync);
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    this.detachScrollFollow = () => {
      document.removeEventListener('scroll', onScroll, { capture: true });
      if (frame) cancelAnimationFrame(frame);
    };
  }

  private handleShiftClick(entry: HeadingEntry): void {
    if (entry.id == null) return;
    if (!this.currentDoc) {
      this.selectSingle(entry);
      return;
    }
    if (!this.selectionAnchorId || this.selectionLevel == null) {
      this.selectSingle(entry);
      return;
    }
    // Search results: the range runs over the rows SHOWN. The document
    // order would sweep in every heading the search hid between the two
    // clicks, and a drag or Copy would then carry blocks the user can't see.
    const all = this.searchResultsShown()
      ? [...this.liEntries.values()]
      : collectHeadings(this.currentDoc);
    const aIdx = all.findIndex((e) => e.id === this.selectionAnchorId);
    const bIdx = all.findIndex((e) => e.id === entry.id);
    if (aIdx < 0 || bIdx < 0) {
      this.selectSingle(entry);
      return;
    }
    const lo = Math.min(aIdx, bIdx);
    const hi = Math.max(aIdx, bIdx);
    const next = new Set<string>();
    // Filter the range to the anchor's outline level. Mixed-level
    // ranges quietly resolve to the level-consistent subset (e.g. a
    // shift-click range over a hat keeps just the cards on either
    // side, dropping the hat). Same level = OK regardless of type:
    // a tag and an analytic at level 4 group together.
    for (let i = lo; i <= hi; i++) {
      const e = all[i]!;
      if (e.id != null && e.level === this.selectionLevel) next.add(e.id);
    }
    this.selectedIds = next;
    // Anchor stays where it was so subsequent shift-clicks keep
    // ranging from the same starting point.
    this.applySelectionClasses();
  }

  private handleCtrlClick(entry: HeadingEntry): void {
    if (entry.id == null) return;
    // Empty selection or level mismatch → replace with just this entry.
    if (
      this.selectedIds.size === 0 ||
      (this.selectionLevel !== null && this.selectionLevel !== entry.level)
    ) {
      this.selectSingle(entry);
      return;
    }
    // Toggle entry in/out.
    if (this.selectedIds.has(entry.id)) {
      this.selectedIds.delete(entry.id);
      if (this.selectedIds.size === 0) {
        this.selectionAnchorId = null;
        this.selectionLevel = null;
      } else if (this.selectionAnchorId === entry.id) {
        // Anchor was the deselected entry; pick another to be the new
        // anchor (the next remaining one).
        this.selectionAnchorId = this.selectedIds.values().next().value ?? null;
      }
    } else {
      this.selectedIds.add(entry.id);
      this.selectionAnchorId = entry.id;
      this.selectionLevel = entry.level;
    }
    this.applySelectionClasses();
  }

  /** The numbering commands' nav-selection scope ("apply to these
   *  units as if selected"), from the current EXPLICIT multi-selection:
   *
   *   - level-4 rows (tags/analytics) → the wrapping card/
   *     analytic_unit positions (`kind: 'cards'`) — number/sub role
   *     toggles AND per-card restart flags;
   *   - level-3 rows (blocks) → the block node positions
   *     (`kind: 'blocks'`) — the restart/continue toggle, e.g. flipping
   *     every block separating a consecutively-numbered run to
   *     "continue" in one press;
   *   - anything else → null.
   *
   *  Null unless ≥2 rows are selected: a single selection is just the
   *  caret-tracking mirror (the highlight follows the editor caret),
   *  so the editor's own selection scope must win there. A moved caret
   *  collapses multi-selects (`setCaretHeading`), so a surviving
   *  multi-select is always a deliberate Shift/Ctrl-click.
   *
   *  Resolved against the live doc via `collectHeadings` (NOT the
   *  rendered rows — a shift-click range includes rows hidden under
   *  collapsed parents). Deduped: a card's tag and its in-card
   *  analytic both map to the same wrapper. */
  selectedNumberingScope(): { kind: 'blocks' | 'cards'; positions: number[] } | null {
    if (!this.view) return null;
    if (this.selectedIds.size < 2) return null;
    if (this.selectionLevel !== 3 && this.selectionLevel !== 4) return null;
    const doc = this.view.state.doc;
    const out = new Set<number>();
    if (this.selectionLevel === 3) {
      for (const e of collectHeadings(doc, { skipCite: true })) {
        if (e.id == null || !this.selectedIds.has(e.id)) continue;
        if (e.type !== 'block') continue;
        out.add(e.pos); // the block node itself carries numRestart
      }
      return out.size > 0 ? { kind: 'blocks', positions: [...out] } : null;
    }
    for (const e of collectHeadings(doc, { skipCite: true })) {
      if (e.id == null || !this.selectedIds.has(e.id)) continue;
      if (e.type !== 'tag' && e.type !== 'analytic') continue;
      const $pos = doc.resolve(e.pos);
      if ($pos.depth === 0) continue; // malformed — a bare heading has no wrapper
      out.add($pos.before());
    }
    return out.size > 0 ? { kind: 'cards', positions: [...out] } : null;
  }

  private applySelectionClasses(): void {
    for (const [li, entry] of this.liEntries) {
      // `=== true` (not just `entry.windowed`) so a non-windowed row yields
      // `false`, never `undefined` — `classList.toggle(cls, undefined)` FLIPS
      // rather than forcing off, which would spuriously light unrelated rows.
      const selected =
        (entry.id != null && this.selectedIds.has(entry.id)) ||
        (entry.windowed === true && entry.pos === this.selectedWindowPos);
      li.classList.toggle('pmd-nav-item-selected', selected);
    }
  }

  private onDragMove(e: PointerEvent): void {
    // Mobile pans engage from anywhere in the list — they have a
    // panPointer but no drag-start row.
    if (!this.dragStartEntry && !this.panPointer) return;

    if (this.keyDrag && !this.keyDrag.at) {
      this.keyDrag.at = { x: e.clientX, y: e.clientY };
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      return;
    }

    if (!dragController.isActive()) {
      const dx = e.clientX - this.dragStartX;
      const dy = e.clientY - this.dragStartY;
      // Mobile: movement never arms a drag — it cancels the pending
      // long-press and becomes a manual list pan.
      if (isMobileShellActive()) {
        const pan = this.panPointer;
        if (!pan || e.pointerId !== pan.id) return;
        if (this.manualPan) {
          const panDy = e.clientY - this.manualPan.lastY;
          this.manualPan.lastY = e.clientY;
          this.listEl.scrollTop -= panDy;
          return;
        }
        const px = e.clientX - pan.startX;
        const py = e.clientY - pan.startY;
        if (px * px + py * py > 64) {
          this.cancelLongPress();
          this.manualPan = { lastY: e.clientY };
          // Keep the stream alive even if the starting row re-renders
          // out from under the gesture.
          try {
            this.listEl.setPointerCapture(e.pointerId);
          } catch {
            /* capture is best-effort */
          }
        }
        return;
      }
      // 5px threshold — below this, count as a click, not a drag.
      if (dx * dx + dy * dy < 25) return;
      // Drag-to-rearrange disabled (touch devices where a scrolling
      // finger reads as a drag): the movement stays inert; releasing
      // still counts as a click below the threshold path.
      if (this.readOnly || !settings.get('dragInteractions')) return;
      // Drag-reorder is allowed even in read mode: the drop is position-
      // validated and the resulting transaction is read-mode-permitted (see
      // READ_MODE_DRAG_META). A click below the threshold still just navigates.
      this.startDrag();
    }

    if (!dragController.isActive()) return;

    dragController.setPointer(e.clientX, e.clientY);
    dragController.setCopyMode(this.copyHeld(e));
    this.updatePickupPill(e.clientX, e.clientY);
    dragController.dispatchHit(e.clientX, e.clientY);

    const hovered = this.entryUnderPointer(e.clientX, e.clientY);
    this.maybeAutoExpand(hovered);
    this.maybeRestoreAutoExpanded(hovered);
  }

  private onDragUp(e: PointerEvent): void {
    let committed = false;
    if (dragController.isActive()) {
      // Read the modifier off the pointerup event so the user's final
      // intent at release time is what matters (Ctrl/Option held →
      // copy; otherwise → move).
      committed = this.commitDrag(this.copyHeld(e));
    } else if (this.dragStartEntry) {
      // No drag occurred. Finalize the click action:
      // - Plain click on a multi-selected entry (deferred): single-select
      //   it, then jump to it.
      // - Plain click otherwise: jump to the entry (selection already
      //   updated at pointerdown).
      // - Ctrl/Shift click: selection was already updated; don't navigate.
      if (this.manualPan) {
        // The gesture was a scroll, not a click — no navigation.
        this.manualPan = null;
      } else if (this.pointerDownModifier === 'none') {
        if (this.destinationCb) {
          // Destination mode: the tap picks a "Send to…" target
          // instead of navigating. The callback owns mode exit.
          this.destinationCb(
            this.dragStartEntry,
            this.dragStartLi?.getBoundingClientRect() ?? null,
          );
        } else {
          if (this.deferredClickFinalize) {
            this.selectSingle(this.deferredClickFinalize);
          }
          this.jumpTo(this.dragStartEntry);
          this.handlePlainClickDouble(this.dragStartEntry);
        }
      }
    }
    this.deferredClickFinalize = null;
    this.pointerDownModifier = 'none';
    this.manualPan = null;
    this.panPointer = null;
    this.cancelLongPress();
    this.cleanupDrag();
  }

  /** Manual double-click → collapse toggle. Runs after the click's
   *  jump, so a double-click both navigates and toggles (matching the
   *  old native-`dblclick` behavior) — but reliable, because it keys on
   *  the entry id rather than the `<li>` node the jump's re-render
   *  replaces. The second click of a double resets `lastClickId` so a
   *  third click starts a fresh single (no triple-click chaining). */
  private handlePlainClickDouble(entry: HeadingEntry): void {
    if (entry.id == null) {
      this.lastClickId = null;
      return;
    }
    const now = Date.now();
    const isDouble =
      this.lastClickId === entry.id && now - this.lastClickTime < NAV_DOUBLE_CLICK_MS;
    if (isDouble) {
      this.lastClickId = null;
      if (this.collapsibleIds.has(entry.id)) this.toggleCollapsed(entry);
      return;
    }
    this.lastClickId = entry.id;
    this.lastClickTime = now;
  }

  private onDragKey(e: KeyboardEvent): void {
    if (e.key === 'Escape' && dragController.isActive()) {
      e.preventDefault();
      dragController.cancel();
      this.cleanupDrag();
      return;
    }
    // Any other key event (down or up) while dragging: refresh the
    // copy-mode flag so the pickup pill reflects whether Ctrl/Option
    // is currently held. KeyboardEvent's ctrlKey/altKey reflect the
    // post-event state, which is what we want for both directions.
    if (dragController.isActive()) {
      dragController.setCopyMode(this.copyHeld(e));
    }
  }

  /** Drop the active drag where the pointer is. Returns whether
   *  anything was dropped. */
  private commitDrag(copy: boolean): boolean {
    const absorbOnly = dragController.getSession()?.absorbOnly === true;
    const committed = dragController.commit({ copy });
    // Released over a document or an outline while showing search
    // results: say why nothing moved.
    if (!committed && absorbOnly) {
      showToast('Clear the search to rearrange headings. Search results can go to the dropzone or Send.');
    }
    return committed;
  }

  /** Whether the copy modifier (Ctrl or Alt) is held. The drag key is
   *  not counted while it is the thing holding the drag, or a drag run
   *  by Ctrl or Alt could only ever copy. */
  private copyHeld(e: { ctrlKey: boolean; altKey: boolean }): boolean {
    const held = this.keyDrag?.key;
    return isCopyModifier({ ctrlKey: e.ctrlKey && held !== 'Control', altKey: e.altKey && held !== 'Alt' });
  }

  // ── Drag key ─────────────────────────────────────────────────────
  // `navDragKey` stands in for the mouse button for heading drags: the
  // key going down with the pointer on a row is the press, moving the
  // pointer is the drag, the key coming up is the release. It is the
  // press for dragging only; a key let go without a drag does not
  // navigate or select the way a click does.

  /** Listen for the drag key for as long as this panel is attached. */
  private installDragKey(): void {
    this.detachDragKey?.();
    const down = (e: KeyboardEvent): void => this.onHoldKeyDown(e);
    const up = (e: KeyboardEvent): void => {
      if (this.keyDrag && e.key === this.keyDrag.key) this.endKeyDrag(true, e);
    };
    // A real press takes over: the mouse button has its own gesture.
    const press = (): void => {
      if (this.keyDrag && !dragController.isActive()) this.endKeyDrag(false);
    };
    // The key's release never arrives once the window loses focus.
    const blur = (): void => {
      if (this.keyDrag) this.endKeyDrag(false);
    };
    document.addEventListener('keydown', down, true);
    document.addEventListener('keyup', up, true);
    document.addEventListener('pointerdown', press, true);
    window.addEventListener('blur', blur);
    this.detachDragKey = () => {
      document.removeEventListener('keydown', down, true);
      document.removeEventListener('keyup', up, true);
      document.removeEventListener('pointerdown', press, true);
      window.removeEventListener('blur', blur);
      this.detachDragKey = null;
    };
  }

  private onHoldKeyDown(e: KeyboardEvent): void {
    if (this.keyDrag) {
      // Another key before the drag has begun: the modifier was the
      // start of a shortcut, not of a drag.
      if (e.key !== this.keyDrag.key && !dragController.isActive()) this.endKeyDrag(false);
      return;
    }
    const key = settings.get('navDragKey');
    if (key === '' || e.key !== key || e.repeat) return;
    const held = { Shift: e.shiftKey, Control: e.ctrlKey, Alt: e.altKey, Meta: e.metaKey };
    if (Object.entries(held).some(([name, down]) => down && name !== key)) return;
    if (dragController.isActive() || this.dragStartEntry || this.panPointer) return;
    if (this.readOnly || this.destinationCb || isMobileShellActive() || !settings.get('dragInteractions')) return;
    const li = this.rowUnderPointer();
    const entry = li && this.liEntries.get(li);
    if (!li || !entry) return;
    this.keyDrag = { key, at: null };
    this.pointerDownModifier = 'none';
    this.deferredClickFinalize = null;
    this.dragStartLi = li;
    this.dragStartEntry = entry;
    this.attachDragHandlers();
  }

  /** The row the pointer is resting on, as the browser reports it: a
   *  key press has no coordinates to hit-test with, and a row covered
   *  by a dialog is not hovered. */
  private rowUnderPointer(): HTMLLIElement | null {
    return this.listEl.querySelector<HTMLLIElement>('.pmd-nav-item:hover');
  }

  /** End a drag-key gesture: drop the drag in progress (`drop`), or
   *  call it off. With no drag in progress there is nothing to do but
   *  forget the press. */
  private endKeyDrag(drop: boolean, e?: { ctrlKey: boolean; altKey: boolean }): void {
    if (dragController.isActive()) {
      if (drop) this.commitDrag(e ? this.copyHeld(e) : false);
      else dragController.cancel();
    }
    this.keyDrag = null;
    this.deferredClickFinalize = null;
    this.pointerDownModifier = 'none';
    this.cleanupDrag();
  }

  private startDrag(): void {
    const startEntry = this.dragStartEntry;
    if (!startEntry || !this.view) return;

    // A window row drags the WHOLE live view (`self_ref`) as one doc-level unit
    // (like a live zone), never the projected content it shows.
    if (startEntry.windowed) {
      const node = this.view.state.doc.nodeAt(startEntry.pos);
      if (!node || !isSelfRef(node)) return;
      const item: DragItem = {
        from: startEntry.pos,
        to: startEntry.pos + node.nodeSize,
        id: null,
        type: 'self_ref',
        level: 0,
        label: String(node.attrs['source_label'] || startEntry.text || 'Live view').replace(
          /^↳\s*/,
          '',
        ),
      };
      this.createPickupPill([item]);
      dragController.begin({ view: this.view, items: [item], absorbOnly: this.searchResultsShown() });
      // Grey every window row of this live view so the whole projection reads as
      // the drag source.
      for (const [li, entry] of this.liEntries) {
        if (entry.windowed && entry.pos === startEntry.pos) {
          li.classList.add('pmd-nav-item-dragging');
        }
      }
      return;
    }

    // Decide which entries to drag: the multi-selection (if the drag
    // origin is part of one) or just the start entry.
    let entriesToDrag: HeadingEntry[];
    if (
      startEntry.id != null &&
      this.selectedIds.has(startEntry.id) &&
      this.selectedIds.size > 1 &&
      this.currentDoc
    ) {
      // Multi-drag: walk all entries in document order and keep the
      // selected ones. This preserves their original relative order
      // in the source-items list.
      const all = collectHeadings(this.currentDoc);
      entriesToDrag = all.filter(
        (e) => e.id != null && this.selectedIds.has(e.id),
      );
    } else {
      entriesToDrag = [startEntry];
    }

    const items: DragItem[] = [];
    for (const entry of entriesToDrag) {
      const e = this.liveEntry(entry); // the row may predate the last edits
      if (!e) continue;
      // Dragging a transcluded heading moves the WHOLE zone as one unit (with a
      // visual indicator); other nav ops act on the single heading.
      const range =
        (this.view && zoneRangeForEntry(this.view.state.doc, e)) || this.computeHeadingRange(e);
      if (!range) continue;
      items.push({
        from: range.from,
        to: range.to,
        id: e.id,
        type: e.type,
        level: e.level,
        label: e.text,
      });
    }
    if (items.length === 0) return;

    // Pickup pill is created BEFORE begin so the visual lands as soon
    // as the drag fires. Drop indicators on both surfaces are
    // rendered by their respective subscriptions reacting to the
    // controller's 'begin' event.
    this.createPickupPill(items);
    dragController.begin({ view: this.view, items, absorbOnly: this.searchResultsShown() });

    // Mark all dragged source <li>s. If the drag is a whole live zone, grey the
    // ENTIRE transcluded run (every entry with the zone's pos), not just the
    // grabbed heading — so it reads as a multi-select of all the zone's headings.
    const idsBeingDragged = new Set(
      items.map((it) => it.id).filter((id): id is string => id != null),
    );
    const doc = this.view.state.doc;
    const zoneItem = items.find((it) => isTransclusionNode(doc.nodeAt(it.from)));
    const draggedZonePos = zoneItem ? zoneItem.from : null;
    for (const [li, entry] of this.liEntries) {
      if (
        (entry.id != null && idsBeingDragged.has(entry.id)) ||
        (draggedZonePos != null && entry.zonePos === draggedZonePos)
      ) {
        li.classList.add('pmd-nav-item-dragging');
      }
    }
  }

  private cleanupDrag(): void {
    let needsRerender = false;

    // Entries the drag opened are closed by the controller's 'end'
    // event (`settleAutoExpanded`), which has normally run by now. This
    // covers an end that never reached the controller.
    if (this.settleAutoExpanded()) needsRerender = true;

    // Drop indicators are cleaned up by the surface subscriptions
    // reacting to the 'end' event; we just clean up our pickup pill.
    this.removePickupPill();
    // Clear dragging class from every <li> that had it (multi-drag
    // can mark several at once).
    this.listEl
      .querySelectorAll<HTMLElement>('.pmd-nav-item-dragging')
      .forEach((el) => {
        el.classList.remove('pmd-nav-item-dragging');
      });
    this.cancelAutoExpand();

    if (this.dragHandlersAttached) {
      document.removeEventListener('pointermove', this.boundOnDragMove);
      document.removeEventListener('pointerup', this.boundOnDragUp);
      document.removeEventListener('keydown', this.boundOnDragKey);
      document.removeEventListener('keyup', this.boundOnDragKeyUp);
      this.dragHandlersAttached = false;
    }
    this.dragStartLi = null;
    this.dragStartEntry = null;
    this.keyDrag = null;

    // After a successful drop the underlying doc has changed —
    // force-refresh now instead of waiting for the debounced heavy-
    // update tick (which would leave the nav out of sync for ~200ms).
    const newDoc = this.view ? this.view.state.doc : this.currentDoc;
    if (newDoc && newDoc !== this.currentDoc) {
      this.currentDoc = newDoc;
      needsRerender = true;
    }

    // Only re-render if something actually changed: a plain click (no
    // drag, no doc change) shouldn't tear down and rebuild the <li>s.
    // (Our double-click detection keys on entry id so it survives a
    // rebuild — but a needless rebuild on every click still flickers.)
    if (needsRerender && this.currentDoc) {
      this.render(this.currentDoc);
    }
  }

  private entryUnderPointer(x: number, y: number): HeadingEntry | null {
    const target = document.elementFromPoint(x, y);
    if (!target) return null;
    const li = (target as Element).closest?.('.pmd-nav-item') as HTMLLIElement | null;
    if (!li) return null;
    return this.liEntries.get(li) ?? null;
  }

  private renderDropIndicators(draggedLevel: number): void {
    this.removeDropIndicators();
    if (!this.view) return;
    // No slots for a drag that may only be absorbed, and none in a panel
    // showing search results (for ANY drag, including one from another
    // pane): its rows are not neighbours in the document.
    if (dragController.getSession()?.absorbOnly || this.searchResultsShown()) return;
    const doc = this.view.state.doc;

    // An empty outline hides `listEl` in favor of the "No headings."
    // placeholder — which also hid the always-valid end-of-doc drop
    // slot appended below, so an empty pane's nav offered NO drop
    // targets at all (field bug 2026-07-27, three-pane: dragging onto
    // an empty doc's nav section showed only the placeholder). Surface
    // the (zero-height) list for the drag's duration so the end slot
    // has a real hit-test rect — the extreme-snap fall-through in
    // hitTestDropIndicators then makes the whole section droppable.
    // The placeholder stays visible alongside; removeDropIndicators
    // restores the empty state (a successful drop re-renders anyway).
    if (this.listEl.style.display === 'none') {
      this.listEl.style.display = '';
      this.listShownForDrag = true;
    }

    const items = Array.from(this.listEl.children).filter(
      (el): el is HTMLLIElement => el instanceof HTMLLIElement,
    );

    // Indicators are ZERO-HEIGHT anchors (see .pmd-nav-drop-indicator):
    // they take no layout space, so opening drop slots doesn't spread
    // the outline or shift the items below. (The previous design
    // inserted 4px spacers, which accumulated down a long outline and
    // visibly displaced everything near the bottom; the hovered slot's
    // bar now paints as an overlay on the boundary instead.)

    // Is the drag source a doc-level opaque unit — a whole live zone (linked
    // copy) OR a live view (`self_ref`)? Then it drops as a doc-level unit (not
    // level-scoped) at any doc boundary, and offers no targets inside any zone.
    // Must match the editor surface's test: a self_ref is picked up at level 0,
    // so omitting it here made `entry.level > 0` skip EVERY heading, leaving only
    // the end-of-doc slot as a drop target for a live view.
    // Checked across ALL items, not items[0]: a mixed multi-select (a promoted
    // whole zone + a plain heading) must scope its slots the same way
    // regardless of which item sits first in doc order.
    const session = dragController.getSession();
    const srcIsZone =
      !!session &&
      session.items.some((it) => {
        const n = session.view.state.doc.nodeAt(it.from);
        return !!n && (isTransclusionNode(n) || isSelfRef(n));
      });

    for (const li of items) {
      const entry = this.liEntries.get(li);
      if (!entry) continue;

      let insertPos: number | null;
      if (entry.zonePos != null) {
        // A live zone is opaque to drops: only the run's FIRST transcluded entry
        // yields a slot, remapped to BEFORE the zone (doc level) so a top-of-zone
        // drop lands outside it. Inner transcluded slots are dropped entirely — so
        // nothing lands between transcluded cards, and a zone can't nest.
        if (!li.classList.contains('pmd-nav-item-zone-start')) continue;
        insertPos = entry.zonePos;
      } else {
        // Which headings take a slot is `dropSlotOffered`'s call. A whole-
        // zone drag isn't level-scoped, so it may drop at any doc-level boundary.
        // `headingInsertPos` computes just the (cheap) start position.
        if (!srcIsZone && !dropSlotOffered(entry.level, draggedLevel, 'nav')) continue;
        insertPos = headingInsertPos(doc, entry);
      }
      if (insertPos == null) continue;
      if (insideDraggedRange(session, this.view, insertPos)) continue;

      const indicator = document.createElement('div');
      indicator.className = 'pmd-nav-drop-indicator';
      indicator.dataset['insertPos'] = String(insertPos);
      this.listEl.insertBefore(indicator, li);
      this.dropIndicators.push(indicator);
    }

    // End-of-doc slot: always valid.
    const endIndicator = document.createElement('div');
    endIndicator.className = 'pmd-nav-drop-indicator';
    endIndicator.dataset['insertPos'] = String(doc.content.size);
    this.listEl.appendChild(endIndicator);
    this.dropIndicators.push(endIndicator);
  }

  private removeDropIndicators(): void {
    for (const el of this.dropIndicators) el.remove();
    this.dropIndicators = [];
    if (this.listShownForDrag) {
      this.listShownForDrag = false;
      // Still no headings (drag aborted or dropped elsewhere) → put
      // the empty state back. A drop INTO this doc re-renders with
      // headings, so the list stays visible via the normal path.
      if (!this.listEl.querySelector('li')) this.listEl.style.display = 'none';
    }
  }

  private maybeAutoExpand(hoveredEntry: HeadingEntry | null): void {
    const session = dragController.getSession();
    if (!session || session.items.length === 0) return;
    const draggedLevel = session.items[0]!.level;

    if (!hoveredEntry || !hoveredEntry.id) {
      this.cancelAutoExpand();
      return;
    }
    // Only auto-expand a collapsed entry that can hold a drop target:
    // one whose children would be offered a slot. By default that is
    // an entry shallower than the dragged level (the user is drilling
    // into a parent); with drops allowed between any two headings it
    // is any entry, since a block may then land among another block's
    // tags.
    if (!dropSlotOffered(hoveredEntry.level + 1, draggedLevel, 'nav')) {
      this.cancelAutoExpand();
      return;
    }
    // Never the dragged section itself: nothing can be dropped inside it.
    if (
      this.view &&
      session.view === this.view &&
      session.items.some((it) => hoveredEntry.pos >= it.from && hoveredEntry.pos < it.to)
    ) {
      this.cancelAutoExpand();
      return;
    }
    if (!this.collapsed.has(hoveredEntry.id)) {
      this.cancelAutoExpand();
      return;
    }

    if (this.autoExpandTarget === hoveredEntry.id) return; // already pending

    this.cancelAutoExpand();
    this.autoExpandTarget = hoveredEntry.id;
    this.autoExpandTimer = setTimeout(() => {
      this.autoExpandTimer = null;
      if (this.autoExpandTarget !== hoveredEntry.id) return;
      if (!this.collapsed.has(hoveredEntry.id!)) return;
      this.collapsed.delete(hoveredEntry.id!);
      this.autoExpanded.add(hoveredEntry.id!);
      if (this.currentDoc) {
        this.render(this.currentDoc);
        this.renderDropIndicators(draggedLevel);
      }
    }, 400);
  }

  /**
   * Maintain per-id pending re-collapse timers for auto-expanded
   * entries the pointer has left. An entry is "left" when the
   * pointer's current entry is some other entry outside that entry's
   * outline subtree. While outside, a 400ms timer counts down; if the
   * pointer comes back into the subtree before the timer fires, the
   * timer is cancelled — no flicker for quick passes through
   * neighboring areas. If the pointer is over a non-entry slot (e.g.
   * a drop indicator) or off the nav entirely, neither schedule nor
   * cancel — leave the existing pending state alone.
   */
  private maybeRestoreAutoExpanded(currentEntry: HeadingEntry | null): void {
    if (this.autoExpanded.size === 0) return;
    if (!this.currentDoc) return;
    if (!currentEntry) return;

    const allEntries = collectHeadings(this.currentDoc);

    for (const expandedId of this.autoExpanded) {
      const expandedIdx = allEntries.findIndex((e) => e.id === expandedId);
      if (expandedIdx < 0) {
        // Entry no longer exists (doc edited under us). Restore now.
        this.cancelPendingRestore(expandedId);
        this.executeRestore(expandedId);
        continue;
      }
      const expandedEntry = allEntries[expandedIdx]!;
      let inside = currentEntry.id === expandedId;
      if (!inside) {
        for (let i = expandedIdx + 1; i < allEntries.length; i++) {
          const e = allEntries[i]!;
          if (e.level <= expandedEntry.level) break;
          if (e.id === currentEntry.id) {
            inside = true;
            break;
          }
        }
      }
      if (inside) {
        this.cancelPendingRestore(expandedId);
      } else {
        this.schedulePendingRestore(expandedId);
      }
    }
  }

  private schedulePendingRestore(id: string): void {
    if (this.pendingRestoreTimers.has(id)) return; // already pending
    const timer = setTimeout(() => {
      this.pendingRestoreTimers.delete(id);
      this.executeRestore(id);
    }, 400);
    this.pendingRestoreTimers.set(id, timer);
  }

  private cancelPendingRestore(id: string): void {
    const timer = this.pendingRestoreTimers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.pendingRestoreTimers.delete(id);
    }
  }

  private cancelAllPendingRestore(): void {
    for (const timer of this.pendingRestoreTimers.values()) {
      clearTimeout(timer);
    }
    this.pendingRestoreTimers.clear();
  }

  /** Re-collapse a single auto-expanded entry. Safe to call when the
   *  entry isn't actually in autoExpanded anymore (no-op).
   *
   *  Closing an entry ABOVE the pointer takes its rows out from above
   *  the row the pointer is on, which would slide that row away and
   *  start closing whatever the user is holding the drag over. So the
   *  pane is scrolled back by the height removed and the pointer's row
   *  stays where it is. When the pane is not scrolled far enough for
   *  that, the entry is left open: a later pointer move tries again,
   *  and the end of the drag closes it. */
  private executeRestore(id: string): void {
    if (!this.autoExpanded.has(id)) return;
    const hold = this.rowToHoldWhileClosing(id);
    if (hold === 'cannot') return;
    this.autoExpanded.delete(id);
    this.collapsed.add(id);
    if (this.currentDoc) {
      this.render(this.currentDoc);
      const session = dragController.getSession();
      if (session) this.renderDropIndicators(session.items[0]!.level);
      if (hold) this.restoreScrollAnchor(hold);
    }
  }

  /** For `executeRestore`: the row under the drag pointer, with its
   *  place on screen, when closing entry `id` would move it; null when
   *  nothing under the pointer would move; `'cannot'` when it would
   *  move and the pane cannot be scrolled to make up for it. */
  private rowToHoldWhileClosing(
    id: string,
  ): { id: string | null; pos: number; top: number } | 'cannot' | null {
    if (!dragController.isActive()) return null;
    const rows = [...this.liEntries];
    const at = rows.findIndex(([, entry]) => entry.id === id);
    if (at < 0) return null;
    const level = rows[at]![1].level;
    let end = at + 1;
    while (end < rows.length && rows[end]![1].level > level) end++;
    if (end === at + 1) return null; // no rows showing under it
    const { x, y } = dragController.getPointer();
    const scroller = this.navScroller();
    const pane = scroller.getBoundingClientRect();
    // A pointer outside this outline is holding nothing in it.
    if (x < pane.left || x > pane.right || y < pane.top || y > pane.bottom) return null;
    const removedTop = rows[at + 1]![0].getBoundingClientRect().top;
    const removedBottom = rows[end - 1]![0].getBoundingClientRect().bottom;
    // Rows at or above the closing entry do not move.
    if (y < removedBottom) return null;
    const under = rows.slice(end).find(([li]) => li.getBoundingClientRect().bottom > y);
    if (!under) return null; // below the last row
    if (scroller.scrollTop < removedBottom - removedTop - 0.5) return 'cannot';
    return { id: under[1].id, pos: under[1].pos, top: under[0].getBoundingClientRect().top };
  }

  /** At the end of a drag, close every entry the drag opened, except
   *  one the content was dropped into: the user opened that one to put
   *  something in it and will want to see it there. Returns whether
   *  the collapse state changed. */
  private settleAutoExpanded(): boolean {
    this.cancelAutoExpand();
    this.cancelAllPendingRestore();
    if (this.autoExpanded.size === 0) return false;
    const drop = dragController.getLastDrop();
    const keep = new Set<string>();
    if (drop && this.view && drop.view === this.view) {
      const entries = collectHeadings(drop.doc, { skipCite: true });
      entries.forEach((entry, i) => {
        if (entry.id == null || !this.autoExpanded.has(entry.id)) return;
        const start = headingInsertPos(drop.doc, entry);
        const next = entries.slice(i + 1).find((e) => e.level <= entry.level);
        const stop = (next && headingInsertPos(drop.doc, next)) ?? drop.doc.content.size;
        if (start == null) return;
        // Dropped among its contents, or at their end as something that
        // belongs under it (a card after a block's last card).
        const inside = drop.insertPos > start && drop.insertPos < stop;
        const atEnd = drop.insertPos === stop && drop.level > entry.level;
        if (inside || atEnd) keep.add(entry.id);
      });
    }
    let changed = false;
    for (const id of this.autoExpanded) {
      if (keep.has(id)) continue;
      this.collapsed.add(id);
      changed = true;
    }
    this.autoExpanded.clear();
    return changed;
  }

  private cancelAutoExpand(): void {
    if (this.autoExpandTimer) {
      clearTimeout(this.autoExpandTimer);
      this.autoExpandTimer = null;
    }
    this.autoExpandTarget = null;
  }

  private createPickupPill(items: DragItem[]): void {
    this.removePickupPill();
    const pill = document.createElement('div');
    pill.className = 'pmd-nav-pickup-pill';
    // Wrap the text in an inner span so text-overflow / ellipsis can
    // clip JUST the text. The copy-mode `+` badge attaches to the
    // pill itself via `::after` and overflows past its bounds — if
    // the clip lived on the pill, the badge would get cropped too.
    const text = document.createElement('span');
    text.className = 'pmd-nav-pickup-pill-text';
    if (items.length === 1) {
      const label = items[0]!.label.trim() || `(empty ${items[0]!.type})`;
      text.textContent = label.length > 40 ? label.slice(0, 38) + '…' : label;
    } else {
      // Use a uniform-type label when all items share a type; fall
      // back to a generic count when types are mixed (e.g. a level-4
      // selection mixing tags and analytics).
      const allSameType = items.every((i) => i.type === items[0]!.type);
      if (allSameType) {
        const t = items[0]!.type;
        const typeLabel = TYPE_LABEL[t] ?? t;
        text.textContent = `${items.length} ${typeLabel}s`;
      } else {
        text.textContent = `${items.length} headings`;
      }
    }
    pill.appendChild(text);
    document.body.appendChild(pill);
    this.pickupPill = pill;
  }

  private updatePickupPill(x: number, y: number): void {
    if (!this.pickupPill) return;
    this.pickupPill.style.left = `${x + 12}px`;
    this.pickupPill.style.top = `${y + 12}px`;
    this.syncPickupPillCopyBadge();
  }

  private syncPickupPillCopyBadge(): void {
    if (!this.pickupPill) return;
    this.pickupPill.classList.toggle(
      'pmd-nav-pickup-pill-copy',
      dragController.isCopyMode(),
    );
  }

  private removePickupPill(): void {
    if (this.pickupPill) {
      this.pickupPill.remove();
      this.pickupPill = null;
    }
  }

  /**
   * Click handler for the level buttons. Behaves like Word's "Show
   * Heading N" — collapses every heading at level ≥ N (and expands
   * every heading at level < N). Acts as a bulk reset; the user can
   * still selectively expand/collapse individual entries via the
   * chevrons afterwards.
   */
  /** Level buttons: a TRANSIENT, per-panel view change — never written
   *  to settings. The "Default navigation depth" setting (General tab)
   *  governs what NEW documents open at; clicking the already-active
   *  level re-collapses any manual chevron expansions. Public so the
   *  `setNavDepth1`–`4` commands can drive it from a keybinding. */
  setMaxLevel(level: number): void {
    if (level < 1 || level > 4) return;
    this.applyMaxLevelToCollapseState(level);
    this.localMaxLevel = level;
    this.updateLevelButtonsActive();
    if (this.currentDoc) this.render(this.currentDoc);
    // `render` rebuilt `liEntries`, so the caret highlight has to be
    // re-resolved against the rows that now exist — the same positional
    // resync the editor runs after its debounced `update()`. Without it
    // the highlight simply VANISHES whenever the new depth collapses the
    // caret's heading away: `selectedIds` still holds that heading's id,
    // but no rendered row carries it, so nothing lights up. (Pre-existing
    // on main, where it hid behind the scroll jumping to the top too.)
    // Positional resync, not a caret move → an explicit multi-select
    // survives, matching the other resync callers.
    this.resyncCaretHighlight();
    // Then keep the user's place: the rebuild dropped `scrollTop` to 0,
    // so the outline would otherwise snap to the top of the document.
    if (settings.get('navFollowCursor')) this.scrollCaretRowIntoView('top');
  }

  /**
   * Fold or unfold the path to the caret: the heading the caret is in
   * or under, and each heading that one sits under, up to the top
   * level. Every other heading keeps the state it has.
   *
   *   - `expand` opens each of them, so the caret's own heading has a
   *     row, and that row is scrolled into view.
   *   - `collapse` folds each of them, which leaves the top one's row.
   *   - `reset` gives each the state the pane's current depth gives it:
   *     folded at that level and deeper, open above it.
   *
   * Transient and per-panel, like the level buttons and the chevrons.
   * Public for the `navExpandToCursor`, `navCollapseAroundCursor` and
   * `navResetAroundCursor` commands.
   */
  foldCaretPath(how: 'expand' | 'collapse' | 'reset'): void {
    const view = this.view;
    if (!view) return;
    const doc = view.state.doc;
    const entries = collectHeadings(doc, { skipCite: true });
    const caret = view.state.selection.from;
    let at = -1;
    for (let i = 0; i < entries.length && entries[i]!.pos <= caret; i++) at = i;
    if (at < 0) return;
    // Sections are implied by order: walking back from the caret's
    // heading, each heading of a higher level than any met so far is
    // the next one up.
    let changed = false;
    let above = Infinity;
    for (let i = at; i >= 0 && above > 1; i--) {
      const entry = entries[i]!;
      if (entry.level >= above) continue;
      above = entry.level;
      const next = entries[i + 1];
      if (entry.id == null || !next || next.level <= entry.level) continue;
      const fold = how === 'collapse' || (how === 'reset' && entry.level >= this.maxLevel);
      if (fold === this.collapsed.has(entry.id)) continue;
      if (fold) this.collapsed.add(entry.id);
      else this.collapsed.delete(entry.id);
      changed = true;
    }
    if (changed) {
      const anchor = this.captureScrollAnchor();
      this.currentDoc = doc;
      this.render(doc);
      this.resyncCaretHighlight();
      if (anchor) this.restoreScrollAnchor(anchor);
    }
    // The point of expanding is to see where the caret is, whether or
    // not the pane otherwise follows it.
    if (how === 'expand') this.scrollCaretRowIntoView('nearest');
  }

  /** Re-resolve the caret highlight against the currently-rendered rows.
   *  Call after any `render()` that wasn't driven by a caret move. */
  private resyncCaretHighlight(): void {
    const view = this.view;
    if (!view) return;
    this.setCaretHeading(view.state.selection.from, selfRefSelectionPos(view.state), {
      preserveMultiSelect: true,
    });
  }

  /**
   * The rendered row carrying the caret highlight — what the outline
   * currently says "you are here" about. Null when nothing is
   * highlighted (empty outline, or a caret ahead of the first heading).
   *
   * Deliberately reads the DOM class rather than re-deriving the caret's
   * heading from the doc: `setCaretHeading` already owns that resolution
   * (largest rendered `entry.pos <= caret pos`, which lands on the
   * deepest rendered ancestor when the exact heading is collapsed away),
   * and scrolling to a row the highlight DISAGREES with would be worse
   * than not scrolling at all.
   */
  private caretRow(): HTMLLIElement | null {
    for (const li of this.liEntries.keys()) {
      if (li.classList.contains('pmd-nav-item-selected')) return li;
    }
    return null;
  }

  /**
   * Scroll the outline to the highlighted row, so the pane keeps up with
   * where the caret is in the document.
   *
   * Two modes, and the difference is the whole reason this doesn't
   * "dominate scroll behavior for users who scroll the editor freely"
   * (the concern `setCaretHeading` documents):
   *
   *   - `'nearest'` — the caret-following case. Does NOTHING when the row
   *     is already visible, so ordinary typing and cursor movement inside
   *     one section never move the pane, and a nav pane the user scrolled
   *     by hand is left alone until the caret actually leaves the visible
   *     span. Only an off-screen row scrolls, and only just far enough.
   *   - `'top'` — the level-change case, where `render()` has already
   *     destroyed the scroll offset. There is no position left to
   *     preserve, so the row is pinned to the top of the viewport and the
   *     section the user was reading heads the list.
   *
   * Scroll only: the editor selection, the nav selection, and the
   * collapsed set are all left exactly as they were.
   */
  private scrollCaretRowIntoView(mode: 'nearest' | 'top'): void {
    const target = this.caretRow();
    if (!target) return;
    const list = this.listEl;
    // WHICH element scrolls differs by layout: single-doc scrolls the
    // list itself, but three-pane scrolls the section BODY
    // (`.pmd-multi-nav-body`) so the panel header can stick to its top
    // — there the list is never its own scroller and writing its
    // `scrollTop` is a silent no-op (and its unclipped `clientHeight`
    // makes every row look "already visible"). Prefer the list when it
    // actually scrolls, else the enclosing body.
    const scroller =
      list.scrollHeight > list.clientHeight
        ? list
        : (list.closest<HTMLElement>('.pmd-multi-nav-body') ?? list);
    // `offsetTop` is measured from the nearest POSITIONED ancestor —
    // the fixed panel in single-doc, the `position: relative` section
    // in three-pane. Row and scroller share it either way, so the
    // difference is a scroller-content-relative coordinate.
    const top = target.offsetTop - scroller.offsetTop;
    // In three-pane the panel header is `position: sticky` INSIDE the
    // scroller and masks the top of its viewport: rows under it count
    // as hidden, and 'top' pins just below it. Single-doc's header
    // sits outside the list, so the allowance is zero there.
    const headerEl = this.root.querySelector<HTMLElement>(':scope > header');
    const headerH =
      scroller !== list && headerEl && scroller.contains(headerEl) ? headerEl.offsetHeight : 0;
    const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    if (mode === 'nearest') {
      const viewTop = scroller.scrollTop + headerH;
      const viewBottom = scroller.scrollTop + scroller.clientHeight;
      const bottom = top + target.offsetHeight;
      if (top >= viewTop && bottom <= viewBottom) return; // already visible
      // Off the bottom → bring its bottom edge just inside; off the top →
      // its top edge. Either way the pane moves the minimum distance.
      const next = top < viewTop ? top - headerH : bottom - scroller.clientHeight;
      scroller.scrollTop = Math.max(0, Math.min(next, max));
      return;
    }
    scroller.scrollTop = Math.max(0, Math.min(top - headerH, max));
  }

  private updateLevelButtonsActive(): void {
    for (const btn of this.levelButtons) {
      const lvl = parseInt(btn.dataset['level'] ?? '0', 10);
      btn.classList.toggle('pmd-nav-level-btn-active', lvl === this.maxLevel);
    }
  }

  // ---------------------------------------------- Context menu ----

  private openContextMenu(x: number, y: number, entry: HeadingEntry): void {
    closeAnyOpenContextMenu();

    const menu = document.createElement('div');
    menu.className = 'pmd-nav-context-menu';

    // Right-click on a row that's part of the multi-selection → the
    // menu acts on ALL selected rows; on any other row → just that one.
    const n = this.contextTargets(entry).length;
    const what = n > 1 ? `${n} headings` : 'heading';
    // Search results: only what leaves the document as it is.
    const items: ContextMenuItem[] = this.searchResultsShown()
      ? [
          {
            kind: 'item',
            label: `Select ${what} and contents`,
            action: () => this.selectHeadingAndContents(entry),
          },
          {
            kind: 'item',
            label: `Copy ${what} and contents`,
            action: () => { void this.copyHeadingAndContents(entry); },
          },
        ]
      : [
      {
        kind: 'item',
        label: `Select ${what} and contents`,
        action: () => this.selectHeadingAndContents(entry),
      },
      {
        kind: 'item',
        label: `Cut ${what} and contents`,
        action: () => { void this.cutHeadingAndContents(entry); },
      },
      {
        kind: 'item',
        label: `Copy ${what} and contents`,
        action: () => { void this.copyHeadingAndContents(entry); },
      },
      {
        kind: 'item',
        label: `Delete ${what} and contents`,
        action: () => this.deleteHeadingAndContents(entry),
      },
      // Only meaningful for a multi-selection: sorts the selected sections
      // into the slots they occupy (see `alphabetizeSelection`).
      ...(n > 1
        ? ([
            { kind: 'separator' },
            {
              kind: 'item',
              label: `Alphabetize ${what}`,
              action: () => void this.alphabetizeSelection(),
            },
          ] as ContextMenuItem[])
        : []),
      // Creators — deliberately NOT multi-select aware: a live view or
      // linked copy mirrors ONE section, so these always act on the
      // clicked row alone, whatever the selection is.
      ...(entry.id != null && !entry.windowed
        ? ([
            { kind: 'separator' },
            {
              kind: 'item',
              label: 'Create live view of heading',
              action: () => this.createLiveViewFrom(entry),
            },
            {
              kind: 'item',
              label: 'Create linked copy of heading',
              action: () => this.createLinkedCopyFrom(entry),
            },
          ] as ContextMenuItem[])
        : []),
      { kind: 'separator' },
      ...[1, 2, 3, 4].map((lvl): ContextMenuItem => ({
        kind: 'item',
        label: `Show heading level ${lvl}`,
        checked: lvl === this.maxLevel,
        action: () => this.setMaxLevel(lvl),
      })),
    ];

    for (const item of items) {
      if (item.kind === 'separator') {
        const sep = document.createElement('div');
        sep.className = 'pmd-nav-context-separator';
        menu.appendChild(sep);
        continue;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pmd-nav-context-item';
      if (item.checked) btn.classList.add('pmd-nav-context-item-checked');
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        item.action();
        closeAnyOpenContextMenu();
      });
      menu.appendChild(btn);
    }

    document.body.appendChild(menu);

    // Position the menu, clamping to viewport.
    const rect = menu.getBoundingClientRect();
    const maxX = window.innerWidth - rect.width - 4;
    const maxY = window.innerHeight - rect.height - 4;
    menu.style.left = `${Math.min(x, Math.max(0, maxX))}px`;
    menu.style.top = `${Math.min(y, Math.max(0, maxY))}px`;

    openContextMenuEl = menu;
    registerOpenContextMenu(closeAnyOpenContextMenu);
    setTimeout(() => {
      window.addEventListener('mousedown', maybeCloseContextMenu, { capture: true });
      window.addEventListener('keydown', maybeCloseContextMenu, { capture: true });
    });
  }

  /**
   * Compute the doc range covering a heading and everything "below" it
   * in the outline. Returns null if it can't be resolved.
   *
   * - Tag (always inside a card) → the parent card.
   * - Analytic inside an analytic_unit → the unit.
   * - Analytic inside a card (cite-position) → the card.
   * - Pocket / Hat / Block → from the heading to just before the next
   *   equal-or-shallower heading (or end of doc).
   */
  private computeHeadingRange(
    entry: HeadingEntry,
  ): { from: number; to: number; useNodeSelection: boolean } | null {
    if (!this.view) return null;
    const live = this.liveEntry(entry);
    return live ? computeHeadingRange(this.view.state.doc, live) : null;
  }

  /** `entry` as it stands in the live doc, or null once its heading is
   *  gone. A rendered row's entry is only remapped (`remapPositions`)
   *  until the debounced rebuild, so after a heading is deleted or moved
   *  (a partner's edit) its row's `pos` points at whatever followed —
   *  and Delete / Cut / drag would act on that section instead. Trust
   *  `pos` only while the heading there still carries the row's id;
   *  otherwise find the id again. Zone rows always re-read, since
   *  `zonePos` is never remapped. Window rows (no id) pass through. */
  private liveEntry(entry: HeadingEntry): HeadingEntry | null {
    if (!this.view || entry.id == null || entry.windowed) return entry;
    const doc = this.view.state.doc;
    if (entry.zonePos == null && entry.pos <= doc.content.size) {
      if (doc.nodeAt(entry.pos)?.attrs['id'] === entry.id) return entry;
    }
    return collectHeadings(doc, { skipCite: true }).find((h) => h.id === entry.id) ?? null;
  }

  /** The entries a context-menu action should act on: the whole
   *  multi-selection when the clicked row belongs to it, else just the
   *  clicked row (matching every OS file manager). Re-collected from
   *  the live doc so positions are current at action time, not
   *  right-click time. */
  private contextTargets(entry: HeadingEntry): HeadingEntry[] {
    if (
      !this.view ||
      entry.id == null ||
      !this.selectedIds.has(entry.id) ||
      this.selectedIds.size < 2
    ) {
      return [entry];
    }
    const picked = collectOutlineWithWindows(this.view.state.doc).filter(
      (e) => e.id != null && this.selectedIds.has(e.id),
    );
    return picked.length > 0 ? picked : [entry];
  }

  /** Doc-order, overlap-merged subtree ranges for a set of headings.
   *  Merging is a belt (multi-select is same-level, so subtrees are
   *  disjoint), but a parent+child pair must never double-copy or
   *  double-delete. */
  private headingRanges(entries: HeadingEntry[]): { from: number; to: number }[] {
    const ranges = entries
      .map((e) => this.computeHeadingRange(e))
      .filter((r): r is NonNullable<ReturnType<NavigationPanel['computeHeadingRange']>> => r != null)
      .sort((a, b) => a.from - b.from);
    const merged: { from: number; to: number }[] = [];
    for (const r of ranges) {
      const last = merged[merged.length - 1];
      if (last && r.from <= last.to) last.to = Math.max(last.to, r.to);
      else merged.push({ from: r.from, to: r.to });
    }
    return merged;
  }

  /** The self-containment guard the section picker enforces via
   *  guardPos, for the menu creators: the EDITOR cursor is the
   *  insertion point, and it must sit outside the mirrored section —
   *  a window can't live inside what it mirrors. Null = fine;
   *  otherwise the toast to show. */
  private creatorGuardMessage(entry: HeadingEntry, what: string): string | null {
    if (!this.view) return 'No document.';
    const range = this.computeHeadingRange(entry);
    if (!range || range.to <= range.from) return `This heading has no content to ${what}.`;
    const at = this.view.state.selection.from;
    if (at >= range.from && at <= range.to) {
      return `Put the cursor where the ${what} should go — outside this section — first.`;
    }
    return null;
  }

  /** Insert a read-only live view of this heading's section at the
   *  editor cursor (same insertion the picker command performs; the
   *  clicked nav row replaces the pick). */
  private createLiveViewFrom(entry: HeadingEntry): void {
    if (!this.view || entry.id == null) return;
    const blocked = this.creatorGuardMessage(entry, 'live view');
    if (blocked) {
      showToast(blocked);
      return;
    }
    if (!insertSelfRef(this.view, entry.id)) {
      showToast('Couldn\u2019t create a live view of this heading.');
    }
  }

  /** Insert an editable in-doc linked copy of this heading's section
   *  at the editor cursor. */
  private createLinkedCopyFrom(entry: HeadingEntry): void {
    if (!this.view || entry.id == null) return;
    const blocked = this.creatorGuardMessage(entry, 'linked copy');
    if (blocked) {
      showToast(blocked);
      return;
    }
    // insertInDocCopy surfaces its own error toasts (shared zone
    // error messages) on failure.
    insertInDocCopy(this.view, entry.id);
  }

  private selectHeadingAndContents(entry: HeadingEntry): void {
    if (!this.view) return;
    const targets = this.contextTargets(entry);
    if (targets.length > 1) {
      const ranges = this.headingRanges(targets);
      const first = ranges[0];
      if (!first) return;
      if (ranges.length === 1) {
        // A shift-click run merges into one contiguous span (adjacent
        // subtrees abut) — a plain native selection is exact.
        const tr = this.view.state.tr;
        tr.setSelection(TextSelection.create(this.view.state.doc, first.from, first.to));
        tr.scrollIntoView();
        this.view.dispatch(tr);
        this.view.focus();
        return;
      }
      // Scattered ⌘-click set → the app's discontinuous shadow selection
      // (same machinery as the manual Ctrl/Cmd selection and Select
      // Similar): each subtree selected exactly, nothing in between.
      // Format commands, copy, etc. consume it via getOperatingRanges.
      setManualShadowSelection(this.view, ranges);
      this.view.dispatch(this.view.state.tr.scrollIntoView());
      this.view.focus();
      return;
    }
    const range = this.computeHeadingRange(entry);
    if (!range) return;
    const doc = this.view.state.doc;
    const tr = this.view.state.tr;
    tr.setSelection(
      range.useNodeSelection
        ? NodeSelection.create(doc, range.from)
        : TextSelection.create(doc, range.from, range.to),
    );
    tr.scrollIntoView();
    this.view.dispatch(tr);
    this.view.focus();
  }

  /** Delete the heading subtree(s) — all targets in ONE transaction
   *  (one undo step), applied back-to-front so earlier positions never
   *  need remapping. Undo via Cmd+Z. */
  /**
   * Alphabetize the multi-selected headings: their sections are sorted by
   * heading text and written back into the slots the selection occupies
   * (alphabetize-headings.ts) — unselected headings never move, and a
   * discontinuous selection stays discontinuous. Needs two or more real
   * (non-windowed) selected headings; the selection survives, now in its
   * new order. Returns whether anything changed.
   */
  alphabetizeSelection(): boolean {
    if (!this.view || this.selectedIds.size < 2) return false;
    const doc = this.view.state.doc;
    const slots: SectionSlot[] = [];
    for (const e of collectHeadings(doc)) {
      if (e.id == null || e.windowed || !this.selectedIds.has(e.id)) continue;
      const range = computeHeadingRange(doc, e);
      if (range) slots.push({ from: range.from, to: range.to, text: e.text });
    }
    const tr = this.view.state.tr;
    if (!alphabetizeSlots(tr, slots)) return false;
    this.view.dispatch(tr.scrollIntoView());
    return true;
  }

  private deleteHeadingAndContents(entry: HeadingEntry): void {
    if (!this.view) return;
    const ranges = this.headingRanges(this.contextTargets(entry));
    if (ranges.length === 0) return;
    const tr = this.view.state.tr;
    for (let i = ranges.length - 1; i >= 0; i--) {
      const r = ranges[i]!;
      tr.delete(r.from, r.to);
    }
    this.view.dispatch(tr);
  }

  /** HTML + plain-text clipboard payload for one or more heading
   *  ranges, concatenated in doc order — a discontinuous ⌘-click set
   *  pastes exactly as if the sections had been dragged together. */
  private rangeClipboardPayload(...ranges: { from: number; to: number }[]): {
    html: string;
    text: string;
  } {
    // The shared clipboard path: live views materialize (a bare serializer
    // pasted them as dangling views into the speech doc — field reports
    // 2026-09-09), same-doc pastes keep their links.
    return serializeRangesForClipboard(this.view!, ranges);
  }

  /**
   * Copy the heading + subtree to the clipboard as both HTML and plain
   * text. Doesn't move focus or change the selection.
   */
  private async copyHeadingAndContents(entry: HeadingEntry): Promise<void> {
    if (!this.view) return;
    const ranges = this.headingRanges(this.contextTargets(entry));
    if (ranges.length === 0) return;
    const { html, text } = this.rangeClipboardPayload(...ranges);

    // Shared host-first / retrying path; every outcome surfaces —
    // the silent version of this taught a user that copy buttons
    // "need five clicks" (see clipboard-write.ts).
    if (await writeClipboardHtml(html, text)) showToast('Copied!');
    else showToast(CLIPBOARD_BUSY_MESSAGE);
  }

  /**
   * Cut = copy, then delete — and the delete happens only after the
   * clipboard write SUCCEEDS, so a busy clipboard can never destroy
   * content. The write is async (host-first, retrying): if any
   * transaction lands meanwhile (a collab peer's edit, typing during a
   * retry cycle), the captured range is stale — the delete is aborted
   * rather than removing a shifted span. Undo via Cmd+Z as with Delete.
   */
  private async cutHeadingAndContents(entry: HeadingEntry): Promise<void> {
    if (!this.view) return;
    const ranges = this.headingRanges(this.contextTargets(entry));
    if (ranges.length === 0) return;
    // A shared document: whole units are cut IN PLACE — marked and copied,
    // moved by the paste (cut-in-place.ts). Nothing is deleted here.
    if (isCutInPlaceDoc(this.view)) {
      await markCutInPlace(this.view, ranges);
      return;
    }
    const docAtCopy = this.view.state.doc;
    const { html, text } = this.rangeClipboardPayload(...ranges);

    if (!(await writeClipboardHtml(html, text))) {
      showToast(CLIPBOARD_BUSY_MESSAGE);
      return;
    }
    if (!this.view || this.view.state.doc !== docAtCopy) {
      showToast('Document changed while cutting — copied, but nothing was deleted.');
      return;
    }
    // One transaction, back-to-front (see deleteHeadingAndContents).
    const tr = this.view.state.tr;
    for (let i = ranges.length - 1; i >= 0; i--) {
      const r = ranges[i]!;
      tr.delete(r.from, r.to);
    }
    this.view.dispatch(tr);
    showToast('Cut!');
  }

  /**
   * Jump to a heading: place the cursor at the start of its content,
   * focus the editor, and scroll it into view. Headings carry a
   * `data-id` attr (per their toDOM); scrolling targets that element,
   * falling back to `domAtPos` when it isn't in the rendered DOM.
   */
  private jumpTo(entry: HeadingEntry, opts?: { focus?: boolean }): void {
    if (!this.view) return;
    const focus = opts?.focus !== false;

    // A windowed (projected) row is backed by the `self_ref` atom at entry.pos —
    // there's no real heading node inside. Select the atom and scroll to its OWN
    // DOM element (`domAtPos(pos)` lands just before it, which would scroll to
    // the previous node — the "jumps above" bug).
    if (entry.windowed) {
      try {
        this.view.dispatch(
          this.view.state.tr.setSelection(NodeSelection.create(this.view.state.doc, entry.pos)),
        );
        if (focus) this.view.focus();
      } catch {
        /* stale position — still try to scroll */
      }
      let el: Node | null = this.view.nodeDOM(entry.pos);
      while (el && el.nodeType !== Node.ELEMENT_NODE) el = el.parentNode;
      if (el instanceof HTMLElement) preciseScrollIntoView(this.view, el);
      return;
    }

    // Place the cursor at the start of the heading's content. entry.pos
    // is the position right before the heading node; +1 steps inside
    // its content. Wrap in try/catch in case the doc has shifted out
    // from under the entry (e.g., after rapid edits).
    try {
      const tr = this.view.state.tr.setSelection(
        TextSelection.create(this.view.state.doc, entry.pos + 1),
      );
      this.view.dispatch(tr);
      if (focus) this.view.focus();
    } catch {
      // Fall through to scroll-only behavior if the position is stale.
    }

    if (entry.id && scrollToHeadingId(this.view, entry.id)) return;

    // Fallback: resolve the doc position and scroll the editor's
    // closest containing element into view.
    const domAtPos = this.view.domAtPos(entry.pos);
    let el: Node | null = domAtPos.node;
    while (el && el.nodeType !== Node.ELEMENT_NODE) el = el.parentNode;
    if (el && el instanceof HTMLElement) {
      preciseScrollIntoView(this.view, el);
    }
  }
}

// ---------------------------------------------- Context menu plumbing

/** A nav search: entry index → offset of the match in the heading's own
 *  text (-1 when it matched only in the text under it), plus `keep` —
 *  every match and all its ancestors (the clickable skeleton). */
interface SearchResult {
  matchAt: Map<number, number>;
  keep: Set<number>;
}

/** Is any modal overlay on screen? Every dialog's backdrop carries a class
 *  ending in `-overlay` (`pmd-settings-overlay`, `pmd-route-overlay`,
 *  `pmd-bulk-overlay`, …), whether or not it uses the overlay stack. */
/** How many non-blank characters of a heading stay visible at the end
 *  of a row that cuts out the middle. */
export const NAV_LABEL_TAIL_CHARS = 7;

/** The rows the `navLongHeadings` setting applies to: the section
 *  headings. Tags and analytics always cut off at the end. */
const NAV_LONG_HEADING_TYPES: ReadonlySet<string> = new Set(['pocket', 'hat', 'block']);

/** Where the tail of a middle-truncated label starts: the shortest
 *  suffix of `text` holding `NAV_LABEL_TAIL_CHARS` non-blank characters
 *  (spaces inside it and after it ride along but do not count). 0 when
 *  the heading has no more than that, so there is nothing to cut. */
export function navLabelTailStart(text: string): number {
  let seen = 0;
  let i = text.length;
  while (i > 0) {
    // Step back one character, a surrogate pair as one.
    const low = text.charCodeAt(i - 1);
    const pair = i > 1 && low >= 0xdc00 && low <= 0xdfff;
    const from = pair ? i - 2 : i - 1;
    if (/\S/.test(text.slice(from, i)) && ++seen === NAV_LABEL_TAIL_CHARS) return from;
    i = from;
  }
  return 0;
}

/** Fill a nav row's label with `text`, wrapping `match` (a find hit) in
 *  a `<mark>`.
 *
 *  With `splitTail`, a heading longer than the tail is laid out as two
 *  spans: a head that shrinks and ends in an ellipsis, and a tail of the
 *  last `NAV_LABEL_TAIL_CHARS` non-blank characters that never shrinks. CSS
 *  (`html.pmd-nav-long-middle`) does the truncation, so a heading that
 *  fits shows whole and nothing is measured here. The label's
 *  `textContent` is the heading either way. */
export function fillNavLabel(
  label: HTMLElement,
  text: string,
  match: { from: number; to: number } | null,
  splitTail: boolean,
): void {
  const piece = (from: number, to: number): (string | HTMLElement)[] => {
    if (to <= from) return [];
    if (!match || match.to <= from || match.from >= to) return [text.slice(from, to)];
    const a = Math.max(from, match.from);
    const b = Math.min(to, match.to);
    const mark = document.createElement('mark');
    mark.className = 'pmd-nav-search-match';
    mark.textContent = text.slice(a, b);
    const out: (string | HTMLElement)[] = [];
    if (a > from) out.push(text.slice(from, a));
    out.push(mark);
    if (b < to) out.push(text.slice(b, to));
    return out;
  };
  const cut = splitTail ? navLabelTailStart(text) : 0;
  if (cut <= 0) {
    label.replaceChildren(...piece(0, text.length));
    return;
  }
  const head = document.createElement('span');
  head.className = 'pmd-nav-label-head';
  head.append(...piece(0, cut));
  const tail = document.createElement('span');
  tail.className = 'pmd-nav-label-tail';
  tail.append(...piece(cut, text.length));
  label.replaceChildren(head, tail);
}

function anyModalOverlayShowing(): boolean {
  for (const el of document.querySelectorAll<HTMLElement>('[class$="-overlay"], [class*="-overlay "]')) {
    if (el.hidden) continue;
    if (getComputedStyle(el).display === 'none') continue;
    return true;
  }
  return false;
}

/** Pause in typing before the outline re-renders for a search. */
const SEARCH_INPUT_DEBOUNCE_MS = 90;

function searchOptionsSig(): string {
  return [
    settings.get('navSearchLevel'),
    settings.get('navSearchHideNonMatches'),
    settings.get('navSearchContent'),
  ].join('|');
}

/** Match `query` (already normalized) against the outline. `level` limits
 *  the searched headings to one outline level (0 = every level). With
 *  `content`, a non-heading paragraph — or a heading outside the searched
 *  level — that contains the query credits the nearest searched heading
 *  above it. */
function computeSearch(
  doc: PMNode,
  entries: HeadingEntry[],
  query: string,
  level: number,
  content: boolean,
): SearchResult {
  const searched = (e: HeadingEntry): boolean => level === 0 || e.level === level;
  const matchAt = new Map<number, number>();
  entries.forEach((e, i) => {
    if (!searched(e)) return;
    const at = normalizeForSearch(e.text).indexOf(query);
    if (at >= 0) matchAt.set(i, at);
  });

  if (content) {
    // Text credits the nearest searched heading ABOVE it that actually
    // CONTAINS it: a heading's section ends at the next heading of its
    // level or shallower, searched or not. (Crediting the nearest searched
    // heading regardless lit the last Block of one Hat for text sitting
    // under the NEXT Hat.)
    const real = entries.map((e, i) => ({ e, i })).filter(({ e }) => !e.windowed);
    let next = 0;
    let owner: { i: number; level: number } | null = null;
    doc.descendants((node, pos) => {
      if (!node.isTextblock) return true;
      let ownText = false;
      while (next < real.length && real[next]!.e.pos <= pos) {
        const { e, i } = real[next]!;
        if (owner && e.level <= owner.level) owner = null;
        if (searched(e)) {
          owner = { i, level: e.level };
          // A searched heading's own text was matched above.
          if (e.pos === pos) ownText = true;
        }
        next++;
      }
      // (A heading OUTSIDE the searched level — a tag under a searched
      // block — is content of the heading that contains it.)
      if (ownText || !owner) return false;
      if (!matchAt.has(owner.i) && normalizeForSearch(node.textContent).includes(query)) {
        matchAt.set(owner.i, -1);
      }
      return false;
    });
  }

  const keep = new Set<number>();
  const stack: number[] = [];
  entries.forEach((e, i) => {
    while (stack.length > 0 && entries[stack[stack.length - 1]!]!.level >= e.level) stack.pop();
    if (matchAt.has(i)) {
      keep.add(i);
      for (const a of stack) keep.add(a);
    }
    stack.push(i);
  });
  return { matchAt, keep };
}

/** Search key: case-insensitive, and with the SAME typography folding
 *  as the find bar (`normalizeForMatch`): curly and straight quotes
 *  match each other, every kind of dash matches a hyphen, and `...`
 *  matches `…`. Offsets into the result are NOT offsets into `text`
 *  (the ellipsis collapse and the rare case fold change length) — use
 *  `searchMatchRange` to mark a match in the original. */
function normalizeForSearch(text: string): string {
  return normalizeForMatch(text.toLowerCase()).text;
}

/** Where a match at `at` (an offset into `normalizeForSearch(text)`),
 *  `length` normalized characters long, sits in `text` itself. Null
 *  when lower-casing changed the text's length, so offsets cannot be
 *  carried back (the row is still a hit; it just is not marked). */
export function searchMatchRange(text: string, at: number, length: number): { from: number; to: number } | null {
  const lower = text.toLowerCase();
  if (lower.length !== text.length) return null;
  const { map } = normalizeForMatch(lower);
  const from = map[at];
  const to = map[at + length];
  return from === undefined || to === undefined ? null : { from, to };
}

interface ContextMenuItemBase {
  kind: 'item';
  label: string;
  action: () => void;
  checked?: boolean;
}
interface ContextMenuSeparator { kind: 'separator' }
type ContextMenuItem = ContextMenuItemBase | ContextMenuSeparator;

let openContextMenuEl: HTMLElement | null = null;

function closeAnyOpenContextMenu(): void {
  if (openContextMenuEl) {
    openContextMenuEl.remove();
    openContextMenuEl = null;
    window.removeEventListener('mousedown', maybeCloseContextMenu, { capture: true });
    window.removeEventListener('keydown', maybeCloseContextMenu, { capture: true });
  }
  clearOpenContextMenu(closeAnyOpenContextMenu);
}

function maybeCloseContextMenu(e: MouseEvent | KeyboardEvent): void {
  if (e instanceof KeyboardEvent) {
    if (e.key === 'Escape') closeAnyOpenContextMenu();
    return;
  }
  if (!openContextMenuEl) return;
  if (!openContextMenuEl.contains(e.target as Node)) {
    closeAnyOpenContextMenu();
  }
}

/** Minimal CSS.escape polyfill for jsdom-style environments. */

