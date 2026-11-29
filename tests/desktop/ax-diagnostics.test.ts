import { describe, expect, it } from 'vitest';
import { assistiveProcessesIn, describeAxState } from '../../apps/desktop/src/ax-diagnostics.js';

describe('accessibility crash diagnostics', () => {
  it('picks the programs that use the accessibility interface out of a process listing', () => {
    const ps = ['COMM', 'Finder', 'yabai', 'Raycast', 'Raycast Accessibility', 'AltTab', 'Electron', 'logioptionsplus_agent'].join('\n');
    expect(assistiveProcessesIn(ps)).toEqual(['AltTab', 'logioptionsplus', 'Raycast', 'yabai']);
    expect(assistiveProcessesIn('Finder\nSafari\n')).toEqual([]);
  });

  it('describes the state on one line', () => {
    const now = 1_000_000;
    expect(
      describeAxState(
        { supportActive: true, lastChange: { enabled: true, at: now - 42_000 }, treeDisabled: true, suppressorInstalled: true },
        now,
        ['Raycast', 'yabai'],
      ),
    ).toBe('ax-state support-active=true last-change=on@42s-ago tree-disabled=true suppressor=true running=[Raycast, yabai]');
    expect(
      describeAxState({ supportActive: false, lastChange: null, treeDisabled: true, suppressorInstalled: false }, now, null),
    ).toBe('ax-state support-active=false last-change=none tree-disabled=true suppressor=false running=unknown');
  });
});
