/**
 * The Send pill's recent-senders flyout in a narrow window: it keeps
 * its width and slides back over the panel instead of running off the
 * window's right edge.
 */
import { describe, expect, it } from 'vitest';
import { recentFlyoutLeft } from '../../src/editor/pairing/send-pill-ui.js';

describe('recent senders flyout position', () => {
  it('sits beside the panel when there is room', () => {
    expect(recentFlyoutLeft(430, 200, 1200)).toBe(430);
    expect(recentFlyoutLeft(430, 200, 638)).toBe(430); // exactly fits: 430 + 200 + 8
  });
  it('slides left, width unchanged, when it would pass the window\'s right edge', () => {
    expect(recentFlyoutLeft(430, 200, 500)).toBe(292); // right edge 8px inside the window
    expect(recentFlyoutLeft(430, 200, 637)).toBe(429);
  });
  it('never goes past the window\'s left edge', () => {
    expect(recentFlyoutLeft(430, 260, 200)).toBe(8);
  });
});
