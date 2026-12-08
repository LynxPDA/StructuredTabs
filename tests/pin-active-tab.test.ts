/**
 * The pin button is kept on screen in every state, so its `disabled` flag is the
 * only thing that tells the user why it does nothing. That decision is a pure
 * function, and these are its three ways to say no.
 */
import { describe, expect, it } from 'vitest';
import { canPinActiveTab } from '@/lib/types';

describe('canPinActiveTab', () => {
  it('allows a live tab that is not filed yet', () => {
    expect(canPinActiveTab(7, new Set(), 'ws-1')).toBe(true);
  });

  it('refuses when the active tab is already in the structure', () => {
    expect(canPinActiveTab(7, new Set([7]), 'ws-1')).toBe(false);
  });

  it('refuses without an active tab', () => {
    expect(canPinActiveTab(null, new Set(), 'ws-1')).toBe(false);
  });

  it('refuses without a workspace', () => {
    expect(canPinActiveTab(7, new Set(), null)).toBe(false);
  });

  it('does not care about other tabs being filed', () => {
    expect(canPinActiveTab(7, new Set([1, 2, 3]), 'ws-1')).toBe(true);
  });
});
