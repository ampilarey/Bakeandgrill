import { describe, expect, it, vi } from 'vitest';

vi.mock('./client', () => ({
  req: vi.fn().mockResolvedValue({ data: [{ id: 1 }], current_page: 2, last_page: 7, total: 640 }),
  requestBlob: vi.fn(),
}));

import { fetchOrders } from './orders';

// Owner, 2026-11-28: "only 100 seen, no next". The server's page counts sit beside `data`.
describe('fetchOrders', () => {
  it('reads the page counts the server sends beside the list', async () => {
    const res = await fetchOrders({ page: 2, per_page: 100 });
    expect(res.meta).toEqual({ current_page: 2, last_page: 7, total: 640 });
  });
});
