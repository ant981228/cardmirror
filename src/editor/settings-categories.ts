/**
 * Settings dialog category metadata + deep-link target shape.
 *
 * Split out of `settings-ui.ts` so the command palette's `s`-prefix
 * search (main chunk) can list/filter categories without pulling the
 * whole Settings subtree in with it — `settings-ui.ts` is loaded
 * lazily on first open (see the dynamic imports in `index.ts` /
 * `quick-card-search-ui.ts`).
 */

import { getHost } from './host/index.js';
import { collabEnabled } from './collab/collab-gate.js';
import { isLiteBuild } from './lite.js';
import type { Settings, SettingsCategory } from './settings.js';

/** Tab labels shown in the settings dialog, in display order. */
export const CATEGORY_TABS: {
  id: SettingsCategory;
  label: string;
  /** Desktop-only category — all its settings are `electronOnly`, so on web it
   *  would render as an empty tab. Dropped off Electron (see
   *  `visibleCategoryTabs`). */
  electronOnly?: boolean;
}[] = [
  { id: 'general', label: 'General' },
  { id: 'files', label: 'Files' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'editing', label: 'Editing' },
  { id: 'shortcuts', label: 'Keyboard' },
  { id: 'comments-ai', label: 'Comments & AI' },
  // Collaboration (card sharing + co-editing) is desktop-only — the relay
  // send/receive and co-editing sessions run in the Electron main process — so
  // its settings are all electronOnly. Hide the whole tab on web rather than
  // show it empty. (Kept `id: 'pairing'` so stored settings/routes don't churn.)
  { id: 'pairing', label: 'Collaboration', electronOnly: true },
  // Plugins are installed/loaded by the Electron main process, so the whole
  // tab is desktop-only (hidden on web rather than shown empty).
  { id: 'plugins', label: 'Plugins', electronOnly: true },
  // Accessibility intentionally lives at the far right — its
  // override-anything panel is a "last-resort" customization
  // surface, separated from the everyday tabs.
  { id: 'accessibility', label: 'Accessibility' },
];

/** The category tabs visible on the current host — `electronOnly` categories are
 *  dropped off Electron so they don't surface as empty tabs (or empty command-
 *  palette results). */
export function visibleCategoryTabs(): { id: SettingsCategory; label: string }[] {
  const hostKind = getHost().kind;
  return CATEGORY_TABS.filter((t) => {
    // Lite: no collaboration, no plugins — the tabs vanish wholesale.
    if (isLiteBuild() && (t.id === 'pairing' || t.id === 'plugins')) return false;
    if (!t.electronOnly || hostKind === 'electron') return true;
    // Web-collab: the Collaboration tab surfaces on a browser host once
    // the collab gate is open — it shows only the non-electronOnly rows
    // (account linking + self-host relay), not the card-sharing set.
    return t.id === 'pairing' && collabEnabled();
  }).map((t) =>
    // The AI rows are gone in Lite; the tab that remains is Comments.
    isLiteBuild() && t.id === 'comments-ai' ? { ...t, label: 'Comments' } : t,
  );
}

/** The `data-anchor` of a section heading inside a tab, for
 *  `SettingsTarget.anchor`: `sectionAnchor('Selecting without dragging')`. */
export function sectionAnchor(section: string): string {
  return `section-${section.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
}

/** Deep-link target for `openSettings(target)` — jump to a tab and
 *  (optionally) scroll to one setting or a named non-setting section. */
export interface SettingsTarget {
  category?: SettingsCategory;
  settingKey?: keyof Settings;
  /** `data-anchor` value of a non-setting section to scroll to + flash. */
  anchor?: string;
}
