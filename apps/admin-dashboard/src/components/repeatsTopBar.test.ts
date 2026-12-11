import { describe, expect, it } from 'vitest';
import { repeatsTopBar } from './SharedUI';

/** Admin audit, 2026-12-11: a phone's top bar names the page, so a title that says the same is not drawn twice. */
describe('repeatsTopBar', () => {
  it('is true on the menu page itself, whatever the page calls itself', () => {
    expect(repeatsTopBar('Menu Management', '/admin/menu')).toBe(true);
    expect(repeatsTopBar('Inventory', '/admin/inventory/')).toBe(true);
  });
  it('is true inside a hub when the title is the hub\'s own name', () => {
    expect(repeatsTopBar('Labels', '/admin/labels/mine')).toBe(true);
  });
  it('keeps a title that says more than the bar does', () => {
    expect(repeatsTopBar('Hotel Lagoon', '/admin/wholesale/shops/12')).toBe(false);
  });
  it('keeps a title on an address the menu does not know', () => {
    expect(repeatsTopBar('Somewhere', '/admin/no-such-page')).toBe(false);
  });
});
