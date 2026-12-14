// @vitest-environment jsdom
/**
 * Pills for updates to downloaded models: none with nothing to offer,
 * one per model after the app's update chip and with its look, a click
 * asks for that model's download, and the percent shows while it runs.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  initModelUpdateChips,
  mountModelUpdateChipsAfter,
  renderModelUpdateChip,
  type ModelUpdateChip,
  type ModelUpdateChipHost,
} from '../../src/editor/model-update-chip.js';

function makeHost(initial: ModelUpdateChip[]): ModelUpdateChipHost & {
  actions: string[];
  push: (chips: ModelUpdateChip[]) => void;
} {
  let handler: ((chips: ModelUpdateChip[]) => void) | null = null;
  const host = {
    actions: [] as string[],
    push: (chips: ModelUpdateChip[]) => handler?.(chips),
    modelUpdateChips: async () => initial,
    modelUpdateChipAction: async (id: string) => {
      host.actions.push(id);
    },
    onModelUpdateChips: (h: (chips: ModelUpdateChip[]) => void) => {
      handler = h;
      return () => {
        handler = null;
      };
    },
  };
  return host;
}

function makeAnchor(): HTMLButtonElement {
  const el = document.createElement('button');
  el.id = 'update-chip';
  el.className = 'status-segment';
  el.hidden = true;
  document.body.appendChild(el);
  return el;
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const pills = (): HTMLButtonElement[] => [...document.querySelectorAll<HTMLButtonElement>('.pmd-model-chip')];
const CITE: ModelUpdateChip = { id: 'cite', label: 'cite model', state: 'available', sizeMB: 13 };

afterEach(() => {
  document.body.innerHTML = '';
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
});

describe('model update chips', () => {
  it('says what a click does, and shows the percent while downloading', () => {
    const el = document.createElement('button');
    renderModelUpdateChip(el, CITE);
    expect(el.textContent).toBe('Cite model update available');
    expect(el.title).toContain('about 13 MB');
    expect(el.title).toContain('keeps working');
    renderModelUpdateChip(el, { id: 'cite', label: 'cite model', state: 'downloading', percent: 41 });
    expect(el.textContent).toBe('Downloading cite model update… 41%');
  });

  it('shows nothing with no update, then a pill after the update chip with its look', async () => {
    const anchor = makeAnchor();
    const host = makeHost([]);
    initModelUpdateChips(anchor, host);
    await settle();
    expect(pills()).toHaveLength(0);
    host.push([CITE]);
    expect(pills()).toHaveLength(1);
    expect(anchor.nextElementSibling).toBe(pills()[0]);
    expect(pills()[0]!.className).toBe('status-segment pmd-model-chip');
    expect(pills()[0]!.hidden).toBe(false);
  });

  it('a window opened later picks up the pill already showing', async () => {
    const anchor = makeAnchor();
    initModelUpdateChips(anchor, makeHost([CITE]));
    await settle();
    expect(pills().map((p) => p.textContent)).toEqual(['Cite model update available']);
  });

  it('a click asks for that model, and the same button follows the download to its end', async () => {
    const anchor = makeAnchor();
    const host = makeHost([CITE]);
    initModelUpdateChips(anchor, host);
    await settle();
    const pill = pills()[0]!;
    pill.click();
    expect(host.actions).toEqual(['cite']);
    host.push([{ id: 'cite', label: 'cite model', state: 'downloading', percent: 60 }]);
    expect(pills()).toEqual([pill]);
    expect(pill.textContent).toBe('Downloading cite model update… 60%');
    host.push([]);
    expect(pills()).toHaveLength(0);
  });

  it('keeps one pill per model, in order', async () => {
    const anchor = makeAnchor();
    const host = makeHost([]);
    initModelUpdateChips(anchor, host);
    await settle();
    const other: ModelUpdateChip = { id: 'other', label: 'other model', state: 'available', sizeMB: 2 };
    host.push([CITE, other]);
    expect(pills().map((p) => p.textContent)).toEqual(['Cite model update available', 'Other model update available']);
    host.push([other]);
    expect(pills().map((p) => p.textContent)).toEqual(['Other model update available']);
    pills()[0]!.click();
    expect(host.actions).toEqual(['other']);
  });

  it('mounts nothing where the host has no model pills', () => {
    const anchor = makeAnchor();
    mountModelUpdateChipsAfter(anchor);
    expect(pills()).toHaveLength(0);
    expect(anchor.nextElementSibling).toBeNull();
  });
});
