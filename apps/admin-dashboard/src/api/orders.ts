import { getOrCreateDeviceId } from '@shared/auth';
import { req } from './client';

export type OrderItem = {
  id: number;
  item_name: string;
  variant_name?: string | null;
  quantity: number;
  unit_price: number;
  total_price: number;
};

export type OrderTimelineStep = {
  key: string;
  label: string;
  at: string;
  minutes_from_previous: number | null;
  minutes_from_start: number;
};

export type OrderTimelineData = { steps: OrderTimelineStep[]; total_minutes: number | null; open: boolean };

export type Order = {
  id: number;
  order_number: string;
  status: string;
  type: string;
  total: number;
  subtotal?: number;
  tax_amount?: number;
  discount_amount?: number;
  delivery_fee?: number;
  service_charge_amount?: number;
  service_charge_label?: string | null;
  table_number?: string | null;
  /** Independent of `status` — 'unpaid' | 'partial' | 'paid'. Lets the
   *  manager spot phone-call pickup orders that are cooking but still
   *  owe money, without recomputing payments per row. */
  payment_status?: 'unpaid' | 'partial' | 'paid' | null;
  /** Timestamp the kitchen first saw the chit. NULL = ticket still
   *  parked in Open Tickets (Save without Fire). */
  fired_at?: string | null;
  // Nested customer object returned by the staff list endpoint
  customer?: { id: number; name: string; phone: string; no_show_count?: number } | null;
  /** Why someone sent it to the kitchen before it was paid for (owner, 2026-11-29). */
  unpaid_fire_reason?: string | null;
  /** The customer did not come. */
  no_show?: boolean;
  user?: { id: number; name: string } | null;
  device?: { id: number; name: string; identifier?: string } | null;
  shift?: { id: number; opened_at?: string } | null;
  shift_id?: number | null;
  // Flat fields (may be present in other endpoints)
  customer_name?: string | null;
  customer_phone?: string | null;
  /** The customer's number came from guest checkout and nobody checked it (GuestNumbers). */
  customer_phone_unverified?: boolean;
  customer_unverified_phone?: string | null;
  notes?: string | null;
  paid_at?: string | null;
  /** Every recorded step with the minutes between, on the staff order detail (OrderTimeline, 2026-11-07). */
  timeline?: OrderTimelineData;
  /** Present on staff order detail (`GET /orders/{id}`) — used to hide Void when money exists. */
  payments?: Array<{
    id?: number; method?: string; amount?: number; status?: string | null;
    /** Owner, 2026-10-03: set once a tender was corrected — what it was first rung as. */
    original_method?: string | null; tender_corrected_at?: string | null; tender_correction_reason?: string | null;
  }>;
  created_at: string;
  items?: OrderItem[];
  delivery_address_line1?: string | null;
  delivery_island?: string | null;
  delivery_contact_name?: string | null;
  delivery_contact_phone?: string | null;
  delivery_driver_id?: number | null;
  driver?: { id: number; name: string; phone?: string | null } | null;
  driver_assigned_at?: string | null;
  proof_of_delivery_path?: string | null;
};

export type OrdersResponse = {
  data: Order[];
  meta?: { current_page: number; last_page: number; total: number };
};

export async function fetchOrders(params?: {
  status?: string;
  type?: string;
  page?: number;
  per_page?: number;
  date?: string;
  date_from?: string;
  date_to?: string;
  /** The bill's amount: "419" is 419.00 to 419.99, "419.50" exactly. */
  amount?: string;
  search?: string;
  /** Surface cooking-but-unpaid orders (phone-call pickup tickets
   *  the customer hasn't paid for yet). Manager view for chasing
   *  outstanding balances at end of day. */
  unpaid_only?: boolean;
  /** The till's own Active orders: work still to do (unpaid tickets, online orders until handed over). */
  active_only?: boolean;
  user_id?: number;
  device_id?: number;
}): Promise<OrdersResponse> {
  const qs = new URLSearchParams();
  if (params?.status)      qs.set('status', params.status);
  if (params?.type)        qs.set('type', params.type);
  if (params?.page)        qs.set('page', String(params.page));
  if (params?.per_page)    qs.set('per_page', String(params.per_page));
  if (params?.date)        qs.set('date', params.date);
  if (params?.date_from)   qs.set('date_from', params.date_from);
  if (params?.date_to)     qs.set('date_to', params.date_to);
  if (params?.amount)      qs.set('amount', params.amount);
  if (params?.search)      qs.set('q', params.search);
  if (params?.unpaid_only) qs.set('unpaid_only', '1');
  if (params?.active_only) qs.set('active_only', '1');
  if (params?.user_id)     qs.set('user_id', String(params.user_id));
  if (params?.device_id)   qs.set('device_id', String(params.device_id));
  // The server answers with Laravel's paginator, whose page counts sit beside `data`, not under
  // `meta`: read as `meta` alone, every list had one page and no Next (owner, 2026-11-28).
  const res = await req<OrdersResponse & { current_page?: number; last_page?: number; total?: number }>(`/orders?${qs}`);
  if (!res.meta && typeof res.last_page === 'number') {
    res.meta = { current_page: res.current_page ?? 1, last_page: res.last_page, total: res.total ?? res.data?.length ?? 0 };
  }
  return res;
}

export async function fetchOrder(id: number, signal?: AbortSignal): Promise<{ order: Order }> {
  return req(`/orders/${id}`, { signal });
}

export async function holdOrder(id: number): Promise<{ order: Order }> {
  return req(`/orders/${id}/hold`, { method: 'POST' });
}

export async function resumeOrder(id: number): Promise<{ order: Order }> {
  return req(`/orders/${id}/resume`, { method: 'POST' });
}

export async function addOrderPayments(id: number, data: {
  payments: { method: string; amount: number; reference?: string }[];
}): Promise<{ order: Order }> {
  return req(`/orders/${id}/payments`, { method: 'POST', body: JSON.stringify(data) });
}

/** Tenders a correction may move between. */
export const CORRECTABLE_TENDERS = [
  { value: 'cash', label: 'Cash' },
  { value: 'card', label: 'Card' },
  { value: 'qr', label: 'QR' },
  { value: 'bank_transfer', label: 'Transfer' },
] as const;

/** Fix a wrong tender after the sale (owner, 2026-10-03). The amount stays; the method changes with a reason. */
export async function correctOrderTender(
  orderId: number,
  paymentId: number,
  payload: { method: string; reason: string; reference?: string },
): Promise<{ message: string; order: Order }> {
  return req(`/orders/${orderId}/payments/${paymentId}/correct-tender`, { method: 'POST', body: JSON.stringify(payload) });
}

export async function sendOrderBill(
  id: number,
  phone?: string | null,
): Promise<{
  link?: string;
  sms_status?: string | null;
  bill_total?: number;
}> {
  return req(`/orders/${id}/send-bill`, {
    method: 'POST',
    body: JSON.stringify(phone ? { phone } : {}),
  });
}

export async function sendPayLink(
  id: number,
): Promise<{ message: string; amount: number; sent_to: string }> {
  return req(`/orders/${id}/send-pay-link`, { method: 'POST' });
}

export async function cancelOrder(
  id: number,
  reason: string,
): Promise<{ order: Order; unchanged?: boolean }> {
  return req(`/orders/${id}/cancel`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

// ── KDS ──────────────────────────────────────────────────────────────────────

export type KdsTicket = {
  id: number;
  order_number: string;
  status: string;
  type: string;
  items: Array<{
    id?: number;
    item_id?: number | null;
    parent_order_item_id?: number | null;
    item_name: string;
    variant_name?: string | null;
    quantity: number;
    modifiers?: Array<{ modifier_name: string }>;
  }>;
  started_at?: string | null;
  created_at: string;
  table_number?: string | null;
  delivery_island?: string | null;
};

export async function fetchKdsOrders(): Promise<{ orders: KdsTicket[] }> {
  // Include all active kitchen statuses: paid (online orders), pending, preparing, in_progress, ready
  return req('/kds/orders?status=pending,paid,preparing,in_progress,ready');
}

/*
 * The kitchen actions sit behind `device.active`, which in production wants
 * `X-Device-Identifier` on every call (428 without it). The standalone KDS
 * app sends its own; this board is the same routes from a browser, so it
 * introduces itself the same way, with an id that persists per browser and
 * reads as "ADMIN-…" in Settings → Devices.
 */
const ADMIN_KDS_DEVICE_KEY = 'admin_kds_device_id';

function kdsDeviceHeaders(): Record<string, string> {
  return { 'X-Device-Identifier': getOrCreateDeviceId(ADMIN_KDS_DEVICE_KEY, 'ADMIN') };
}

export async function kdsStart(id: number): Promise<void> {
  await req(`/kds/orders/${id}/start`, { method: 'POST', headers: kdsDeviceHeaders() });
}

export async function kdsBump(id: number): Promise<void> {
  await req(`/kds/orders/${id}/bump`, { method: 'POST', headers: kdsDeviceHeaders() });
}

export async function kdsRecall(id: number): Promise<void> {
  await req(`/kds/orders/${id}/recall`, { method: 'POST', headers: kdsDeviceHeaders() });
}

// ── Refunds ───────────────────────────────────────────────────────────────────

export const REFUND_REASON_CATEGORIES = [
  { value: 'wrong_item', label: 'Wrong item' },
  { value: 'quality_complaint', label: 'Quality complaint' },
  { value: 'order_cancelled', label: 'Order cancelled' },
  { value: 'duplicate_charge', label: 'Duplicate charge' },
  { value: 'other', label: 'Other' },
] as const;

export type RefundReasonCategory = (typeof REFUND_REASON_CATEGORIES)[number]['value'];

export type RefundPhoneFlags = {
  refund_phone?: string | null;
  phone_added_at_refund?: boolean;
  has_prior_order_history?: boolean;
  refunds_last_90_days?: number;
  otp_verified?: boolean;
  otp_owner_override?: boolean;
};

export interface AdminRefund {
  id: number;
  order_id: number;
  order?: { id: number; order_number: string };
  amount: number;
  reason: string | null;
  reason_category?: string | null;
  rejection_reason?: string | null;
  status: string;
  refund_phone?: string | null;
  phone_added_at_refund?: boolean;
  otp_owner_override?: boolean;
  phone_flags?: RefundPhoneFlags;
  requested_at?: string | null;
  approved_at?: string | null;
  created_at: string;
  user?: { id: number; name: string };
  approver?: { id: number; name: string } | null;
  /** Refund audit, 2026-09-25: what was approved, in laari, and the card / online share still to be returned. */
  tender_breakdown?: RefundTenderBreakdown | null;
  drawer_cash_out_laar?: number | null;
  external_tender_laar?: number;
  owed_externally?: boolean;
  paid_out_at?: string | null;
  paid_out_method?: string | null;
  paid_out_reference?: string | null;
  paid_out_by?: { id: number; name: string } | null;
}

export type RefundTenderBreakdown = {
  credit_reversed_laar: number;
  gift_reversed_laar: number;
  wallet_reversed_laar: number;
  external_tender_laar: number;
  drawer_cash_out_laar: number;
  cash_refund_override?: boolean;
};

export type RefundListFilters = { page?: number; status?: string; owed?: boolean; from?: string; to?: string; q?: string };

export async function fetchAdminRefunds(params?: RefundListFilters): Promise<{
  refunds: { data: AdminRefund[]; current_page: number; last_page: number; total: number };
  meta?: {
    approved_amount_total?: number;
    pending_count?: number;
    phone_added_pending?: number;
    otp_override_pending?: number;
    external_owed_count?: number;
    external_owed_total?: number;
  };
}> {
  const qs = new URLSearchParams();
  if (params?.page) qs.set('page', String(params.page));
  if (params?.status) qs.set('status', params.status);
  if (params?.owed) qs.set('owed', '1');
  if (params?.from) qs.set('from', params.from);
  if (params?.to) qs.set('to', params.to);
  if (params?.q) qs.set('q', params.q);
  return req(`/refunds?${qs}`);
}

export const REFUND_PAYOUT_METHODS = [
  { value: 'bank_transfer', label: 'Bank transfer' },
  { value: 'card_terminal', label: 'Card terminal reversal' },
  { value: 'cash', label: 'Cash handed over' },
  // iruali import plan, feature 12: into the customer's wallet, spent on a later order.
  { value: 'store_credit', label: 'Store credit (customer wallet)' },
  { value: 'other', label: 'Other' },
] as const;

/** The card / online share of an approved refund was returned to the customer. */
export async function markRefundPaidOut(id: number, data: { method: string; reference?: string }): Promise<{ refund: AdminRefund; message?: string }> {
  return req(`/refunds/${id}/paid-out`, { method: 'POST', body: JSON.stringify(data) });
}

export async function issueRefund(
  orderId: number,
  data: {
    amount: number;
    reason: string;
    reason_category: RefundReasonCategory;
    cash_refund_override?: boolean;
    refund_phone?: string;
  },
): Promise<{ refund: AdminRefund; auto_approved?: boolean; phone_flags?: RefundPhoneFlags }> {
  return req(`/orders/${orderId}/refunds`, { method: 'POST', body: JSON.stringify(data) });
}

export async function approveRefund(
  id: number,
  data: { otp?: string; owner_override_without_otp?: boolean } = {},
): Promise<{ refund: AdminRefund; phone_flags?: RefundPhoneFlags }> {
  return req(`/refunds/${id}/approve`, { method: 'POST', body: JSON.stringify(data) });
}

export async function resendRefundOtp(id: number): Promise<{ refund: AdminRefund; message?: string }> {
  return req(`/refunds/${id}/resend-otp`, { method: 'POST', body: JSON.stringify({}) });
}

export async function rejectRefund(id: number, rejection_reason: string): Promise<{ refund: AdminRefund }> {
  return req(`/refunds/${id}/reject`, { method: 'POST', body: JSON.stringify({ rejection_reason }) });
}

export async function getRefund(id: number): Promise<{ refund: AdminRefund }> {
  return req(`/refunds/${id}`);
}

// ── Delivery drivers ──────────────────────────────────────────────────────────

export interface DeliveryDriver {
  id: number;
  name: string;
  phone?: string | null;
  is_active?: boolean;
}

export async function fetchDeliveryDrivers(): Promise<{ drivers: DeliveryDriver[] }> {
  return req('/delivery/drivers');
}

export async function assignDeliveryDriver(orderId: number, driverId: number): Promise<{ order: Order }> {
  return req(`/delivery/orders/${orderId}/assign-driver`, { method: 'POST', body: JSON.stringify({ driver_id: driverId }) });
}

export async function getReceiptLinkForOrder(orderId: number): Promise<{ link: string }> {
  return req(`/orders/${orderId}/receipt-link`);
}

export async function sendReceiptForOrder(
  orderId: number,
  data?: { recipient?: string; channel?: 'sms' | 'email' },
): Promise<{ receipt: unknown; link: string }> {
  return req(`/receipts/${orderId}/send`, {
    method: 'POST',
    body: JSON.stringify({
      recipient: data?.recipient,
      channel: data?.channel ?? 'sms',
    }),
  });
}

// ── Order messages (iruali import plan, feature 9) ──────────────────────────

export interface OrderMessage {
  id: number;
  from: 'customer' | 'staff';
  body: string;
  /** Signed link, good for 30 minutes. */
  photo_url: string | null;
  read: boolean;
  created_at: string;
  staff_name: string | null;
  complaint_id: number | null;
}

export async function fetchOrderMessages(orderId: number): Promise<{ messages: OrderMessage[] }> {
  return req(`/admin/orders/${orderId}/messages`);
}

export async function replyToOrderMessage(orderId: number, body: string): Promise<{ message: OrderMessage }> {
  return req(`/admin/orders/${orderId}/messages`, { method: 'POST', body: JSON.stringify({ body }) });
}

export async function orderMessageToComplaint(messageId: number): Promise<{ complaint_id: number; reference?: string }> {
  return req(`/admin/order-messages/${messageId}/complaint`, { method: 'POST' });
}

export async function fetchUnansweredOrderMessages(): Promise<{ data: { order: { id: number; order_number: string; status: string; customer: string | null }; message: OrderMessage }[] }> {
  return req('/admin/order-messages');
}
