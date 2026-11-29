import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WholesaleReconcilePanel, countOf, countPayload } from './WholesaleReconcilePanel';

const reconcile = vi.fn();
vi.mock('../api/trade', () => ({
  posFetchDispatchedDeliveries: vi.fn(async () => ({
    data: [{ id: 7, delivery_number: 'TD-1', status: 'dispatched', shop_name: 'Corner Shop', has_mismatch: false, self_reconciled: false, stamped_value_laar: 0 }],
  })),
  posFetchTradeDelivery: vi.fn(async () => ({
    delivery: {
      id: 7, delivery_number: 'TD-1', status: 'dispatched', has_mismatch: false, self_reconciled: false, stamped_value_laar: 0,
      lines: [{ id: 3, item_id: 1, item_name: 'Rihaakuru', variant_name: 'Large', qty_sent: 10, unit_price_laar: 8000 }],
    },
  })),
  posReconcileTradeDelivery: (...a: unknown[]) => reconcile(...a),
}));

const line = { line_id: 3, item_name: 'Rihaakuru', qty_sent: 10, sold: '4', still: '5', good: '', spoiled: '1' };

describe('a count at a shop', () => {
  beforeEach(() => reconcile.mockReset());

  it('splits what was sent four ways', () => {
    expect(countOf(line)).toMatchObject({ sold: 4, still: 5, good: 0, spoiled: 1, left: 0, over: false, touched: true });
    expect(countOf({ ...line, still: '9' }).over).toBe(true);
    expect(countOf({ ...line, sold: '', still: '', spoiled: '' }).touched).toBe(false);
    expect(countPayload(7, [{ ...line, still: '3' }])[0]).toMatchObject({
      reported_sold_qty: 4, still_there_qty: 3, returned_good_qty: 0, returned_waste_qty: 1, counted_return_qty: 1, qty_missing: 2,
    });
  });

  it('starts empty, never all sold, and saves what is typed', async () => {
    reconcile.mockResolvedValue({ delivery: { delivery_number: 'TD-1', has_mismatch: false } });
    render(<WholesaleReconcilePanel onClose={() => undefined} />);
    fireEvent.click(await screen.findByText('Corner Shop'));
    const sold = (await screen.findByLabelText('Sold: Rihaakuru (Large)')) as HTMLInputElement;
    expect(sold.value).toBe('');
    const save = screen.getByText('Save the count') as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(sold, { target: { value: '4' } });
    fireEvent.click(screen.getByText('The other 6 are still there'));
    expect(screen.getByText('Adds up.')).toBeTruthy();
    fireEvent.click(save);
    await waitFor(() => expect(reconcile).toHaveBeenCalled());
    expect(reconcile.mock.calls[0][1][0]).toMatchObject({ reported_sold_qty: 4, still_there_qty: 6, qty_missing: 0 });
    expect(await screen.findByText(/6 still at the shop/)).toBeTruthy();
  });
});
