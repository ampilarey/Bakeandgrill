import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

/* Owner, 2026-11-30: "Can u enhance this page. Search option. Category ect" (Rates by item). */

const fetchResolvedTradePrices = vi.fn();
const createTradePrice = vi.fn();
const deleteTradePrice = vi.fn();
vi.mock('../../api', () => ({
  fetchResolvedTradePrices: (...a: unknown[]) => fetchResolvedTradePrices(...a),
  createTradePrice: (...a: unknown[]) => createTradePrice(...a),
  deleteTradePrice: (...a: unknown[]) => deleteTradePrice(...a),
}));

import { ItemRates } from './ItemRates';

const row = (over: Record<string, unknown>) => ({
  item_id: 1, item_name: 'Momo pack', sku: null, variant_id: null, variant_name: null,
  category_id: 5, category_name: 'Frozen › Momo', found: true, price_laar: 6000, price_mvr: '60.00',
  source: 'retail_discount', commission_percent: 10, commission_laar: null, retail_laar: 6500,
  has_account_entry: false, entry_id: null, entry: null, from_dish_entry: false, ...over,
});

describe('Rates by item', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchResolvedTradePrices.mockResolvedValue({ data: [
      row({}),
      row({ item_id: 2, item_name: 'Rihaakuru', variant_id: 21, variant_name: 'Small', category_id: 6, category_name: 'Sauces',
        source: 'account_list', commission_laar: 500, commission_percent: null, entry_id: 9, entry: { commission_bp: null, commission_laar: 500, price_laar: 5500 } }),
      row({ item_id: 3, item_name: 'Bajiya', category_id: 7, category_name: 'Short eats', found: false, price_laar: null, source: 'none', commission_percent: null }),
    ] });
  });

  it('finds by name and section and narrows to what is set or has no price', async () => {
    render(<ItemRates accountId={4} canManage usualPercent={10} />);
    expect(await screen.findByText('Momo pack')).toBeTruthy();
    expect(screen.getByText('Rihaakuru (Small)')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Search rates'), { target: { value: 'riha' } });
    expect(screen.queryByText('Momo pack')).toBeNull();
    expect(screen.getByText('Rihaakuru (Small)')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Search rates'), { target: { value: '' } });

    fireEvent.change(screen.getByLabelText('Section'), { target: { value: '7' } });
    expect(screen.getByText('Bajiya')).toBeTruthy();
    expect(screen.queryByText('Momo pack')).toBeNull();
    fireEvent.change(screen.getByLabelText('Section'), { target: { value: '' } });

    fireEvent.click(screen.getByText('Set for this shop · 1'));
    expect(screen.getByText('Rihaakuru (Small)')).toBeTruthy();
    expect(screen.queryByText('Momo pack')).toBeNull();
    expect(screen.getByText('MVR 5.00 each')).toBeTruthy();
  });

  it('sets a size its own rate from its row', async () => {
    createTradePrice.mockResolvedValue({});
    render(<ItemRates accountId={4} canManage usualPercent={10} />);
    fireEvent.click(await screen.findByText('Change'));
    expect((screen.getByLabelText('What the shop keeps on each one (MVR)') as HTMLInputElement).value).toBe('5.00');
    fireEvent.click(screen.getByText('A commission (%)'));
    fireEvent.change(screen.getByLabelText('Commission the shop keeps (%)'), { target: { value: '20' } });
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(createTradePrice).toHaveBeenCalledWith(4, { item_id: 2, variant_id: 21, commission_bp: 2000 }));
  });
});
