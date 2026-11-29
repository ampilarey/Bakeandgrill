import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { OrdersPage } from '../pages/OrdersPage';
import { renderWithRouter } from './testUtils';
import { fetchOrders } from '../api';

const { heldOrder } = vi.hoisted(() => ({
  heldOrder: {
    id: 42,
    order_number: 'ORD-42',
    status: 'held',
    type: 'dine_in',
    total: 100,
    created_at: new Date().toISOString(),
  },
}));

vi.mock('../hooks/useSse', () => ({
  useSse: () => ({ connected: true }),
}));

vi.mock('../hooks/usePermissions', () => ({
  useCurrentUserPermissions: () => ({
    can: (slug?: string) => slug === 'orders.receipts' || slug === 'pos.hold_resume' || slug === 'orders.manage' || slug === 'orders.view',
    user: null,
    loading: false,
  }),
}));

vi.mock('../api', () => ({
  fetchOrders: vi.fn().mockResolvedValue({
    data: [heldOrder],
    meta: { last_page: 1 },
  }),
  fetchOrder: vi.fn().mockResolvedValue({ order: heldOrder }),
  fetchPosStaffOptions: vi.fn().mockResolvedValue({ staff: [] }),
  fetchDevices: vi.fn().mockResolvedValue({ data: [] }),
  fetchDeliveryDrivers: vi.fn().mockResolvedValue({ drivers: [] }),
  resumeOrder: vi.fn(),
  sendOrderBill: vi.fn(),
  addOrderPayments: vi.fn(),
  getReceiptLinkForOrder: vi.fn(),
  sendReceiptForOrder: vi.fn(),
  createInvoiceFromOrder: vi.fn(),
  sendInvoiceToCustomer: vi.fn(),
  assignDeliveryDriver: vi.fn(),
}));

const lastAsk = () => { const c = vi.mocked(fetchOrders).mock.calls; return c[c.length - 1]?.[0]; };

describe('OrdersPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('removes kitchen execution and hold actions', async () => {
    renderWithRouter(<OrdersPage />);
    await screen.findByText('#ORD-42');
    expect(screen.queryByRole('button', { name: /Start Preparing/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Mark Ready/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Hold$/i })).toBeNull();
  });

  it('shows POS/KDS pointer and Export CSV', async () => {
    renderWithRouter(<OrdersPage />);
    expect(screen.getByText(/Kitchen prep and register actions run on the/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Export CSV/i })).toBeTruthy();
  });

  it('shows Resume for held order in drawer', async () => {
    renderWithRouter(<OrdersPage />);
    await screen.findByText('#ORD-42');
    fireEvent.click(screen.getByRole('button', { name: /View/i }));
    expect(await screen.findByRole('button', { name: /Resume Order/i })).toBeTruthy();
  });

  it('shows the filters on a computer and asks by day and by amount', async () => {
    renderWithRouter(<OrdersPage />);
    await screen.findByText('#ORD-42');
    const fold = screen.getByTestId('orders-days').closest('details') as HTMLDetailsElement;
    expect(fold.open).toBe(true);

    fireEvent.click(screen.getByTestId('orders-days-yesterday'));
    await waitFor(() => {
      const last = lastAsk();
      expect(last?.date_from).toBeTruthy();
      expect(last?.date_from).toBe(last?.date_to);
    });
    expect(screen.getByTestId('orders-days-yesterday').getAttribute('aria-pressed')).toBe('true');

    fireEvent.change(screen.getByTestId('orders-amount'), { target: { value: '419' } });
    await waitFor(() => expect(lastAsk()?.amount).toBe('419'), { timeout: 2000 });

    fireEvent.click(screen.getByTestId('orders-days-all'));
    await waitFor(() => expect(lastAsk()?.date_from).toBeUndefined());
  });

  it('offers the PDF, the link and a number to send to on an order with no customer', async () => {
    const { getReceiptLinkForOrder } = await import('../api');
    vi.mocked(getReceiptLinkForOrder).mockResolvedValue({ link: 'https://shop.test/receipts/abc' });
    const tab = { location: { href: '' }, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    renderWithRouter(<OrdersPage />);
    await screen.findByText('#ORD-42');
    fireEvent.click(screen.getByRole('button', { name: /View/i }));
    await screen.findByTestId('order-receipt-actions');
    expect(screen.getByTestId('order-receipt-phone')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Download PDF/i }));
    await waitFor(() => expect(tab.location.href).toBe('https://shop.test/receipts/abc/pdf'));
    open.mockRestore();
  });

  it('keeps Resume off the list: it is inside View only', async () => {
    // Owner, 2026-11-29: "whats the use of resume?" On the list it only changed Held to Pending, a tap away from View.
    renderWithRouter(<OrdersPage />);
    await screen.findByText('#ORD-42');
    expect(screen.queryByRole('button', { name: /^Resume$/i })).toBeNull();
  });

  it('shows how each order was paid', async () => {
    vi.mocked(fetchOrders).mockResolvedValueOnce({
      data: [
        { id: 7, order_number: 'ORD-7', status: 'paid', type: 'takeaway', total: 155, created_at: new Date().toISOString(),
          payments: [{ id: 1, method: 'card', status: 'paid' }, { id: 2, method: 'cash', status: 'paid' }, { id: 3, method: 'qr', status: 'failed' }] },
        heldOrder,
      ],
      meta: { last_page: 1 },
    } as never);
    renderWithRouter(<OrdersPage />);
    expect(await screen.findByTestId('order-paid-by-7')).toHaveTextContent('Card + Cash');
    expect(screen.getByTestId('order-paid-by-42')).toHaveTextContent('—');
  });

  it('keeps the list on screen when a refresh fails', async () => {
    // Owner, 2026-10-29: the list blinked between the orders and "The server took too long to answer".
    renderWithRouter(<OrdersPage />);
    await screen.findByText('#ORD-42');
    vi.mocked(fetchOrders).mockRejectedValueOnce(new Error('The server took too long to answer.'));
    fireEvent.click(screen.getByRole('button', { name: /Refresh/i }));
    expect(await screen.findByText(/took too long/)).toBeInTheDocument();
    expect(screen.getByText('#ORD-42')).toBeInTheDocument();
  });
});
