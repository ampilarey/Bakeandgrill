import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

/*
 * Wholesale audit, 2026-11-30 (owner: "What are the items I give. How much is sold? Did the shop
 * pay?"): one screen says what each shop has, sold and owes, and a count is done from it.
 */

const fetchShopHoldings = vi.fn();
const fetchTradeDelivery = vi.fn();
const reconcileTradeDelivery = vi.fn();
vi.mock('../api', () => ({
  fetchShopHoldings: (...a: unknown[]) => fetchShopHoldings(...a),
  fetchTradeDelivery: (...a: unknown[]) => fetchTradeDelivery(...a),
  reconcileTradeDelivery: (...a: unknown[]) => reconcileTradeDelivery(...a),
  fetchTradeAccounts: vi.fn().mockResolvedValue({ data: [] }),
  fetchTradeExposure: vi.fn(),
  fetchAdminItems: vi.fn().mockResolvedValue({ data: [] }),
  previewTradePrice: vi.fn(),
  dispatchTradeDelivery: vi.fn(),
  fetchDeliveryNote: vi.fn(),
}));
vi.mock('../hooks/usePermissions', () => ({
  useCurrentUserPermissions: () => ({ user: { role: 'owner' }, loading: false, can: () => true }),
}));
vi.mock('../hooks/usePageTitle', () => ({ usePageTitle: () => undefined }));

import WholesaleWithShopsPage from './WholesaleWithShopsPage';
import { countOf, countPayload } from '../components/wholesale/count';

const shop = {
  trade_account_id: 4, shop_name: 'Corner Shop', is_active: true, settlement_mode: 'sale_or_return', commission_percent: 15,
  items: [{ key: '1:0', item_id: 1, variant_id: null, name: 'Rihaakuru jar', qty: 9, value_laar: 72000, since: null, days: 20 }],
  pieces: 9, at_shop_laar: 72000, sold_unbilled_laar: 32000, owed_laar: 50000, credit_limit_laar: 500000, credit_enabled: true,
  last_counted_at: null, to_count: [{ id: 7, delivery_number: 'TD-1', dispatched_at: null }],
};
const quiet = { ...shop, trade_account_id: 5, shop_name: 'Quiet Mart', items: [], pieces: 0, at_shop_laar: 0, sold_unbilled_laar: 0, owed_laar: 0, to_count: [] };

describe('Wholesale → With shops', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchShopHoldings.mockResolvedValue({ shops: [shop, quiet] });
    fetchTradeDelivery.mockResolvedValue({
      delivery: { id: 7, delivery_number: 'TD-1', shop_name: 'Corner Shop', status: 'dispatched', lines: [{ id: 3, item_id: 1, item_name: 'Rihaakuru jar', variant_name: null, qty_sent: 9 }] },
      exposure: null,
    });
  });

  it('says what each shop has, sold and owes, and hides shops with nothing', async () => {
    render(<MemoryRouter><WholesaleWithShopsPage /></MemoryRouter>);
    const card = await screen.findByTestId('shop-4');
    expect(card.textContent).toContain('9 pcs · MVR 720.00');
    expect(card.textContent).toContain('MVR 320.00');
    expect(card.textContent).toContain('MVR 500.00');
    expect(card.textContent).toContain('Keeps 15%');
    expect(card.textContent).toContain('20 days');
    expect(screen.queryByTestId('shop-5')).toBeNull();
    fireEvent.click(screen.getByText('Show 1 shop with nothing'));
    expect(screen.getByTestId('shop-5')).toBeTruthy();
  });

  it('counts a shop from its card, starting from empty boxes', async () => {
    reconcileTradeDelivery.mockResolvedValue({ delivery: { id: 7, delivery_number: 'TD-1', has_mismatch: false } });
    render(<MemoryRouter><WholesaleWithShopsPage /></MemoryRouter>);
    fireEvent.click(await screen.findByText('Count'));
    const sold = (await screen.findByLabelText('Sold: Rihaakuru jar')) as HTMLInputElement;
    expect(sold.value).toBe('');
    expect((screen.getByText('Save the count') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(sold, { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Back, spoiled: Rihaakuru jar'), { target: { value: '1' } });
    fireEvent.click(screen.getByText('The other 4 are still there'));
    fireEvent.click(screen.getByText('Save the count'));

    await waitFor(() => expect(reconcileTradeDelivery).toHaveBeenCalled());
    expect(reconcileTradeDelivery.mock.calls[0][1][0]).toMatchObject({
      line_id: 3, reported_sold_qty: 4, still_there_qty: 4, returned_good_qty: 0, returned_waste_qty: 1, qty_missing: 0,
    });
    expect(await screen.findByText(/4 still at the shop/)).toBeTruthy();
  });

  it('refuses a line that comes to more than was sent', () => {
    const line = { line_id: 1, item_name: 'x', qty_sent: 5, sold: '4', still: '3', good: '', spoiled: '' };
    expect(countOf(line).over).toBe(true);
    expect(countPayload(7, [{ ...line, still: '0' }])[0].qty_missing).toBe(1);
  });
});
