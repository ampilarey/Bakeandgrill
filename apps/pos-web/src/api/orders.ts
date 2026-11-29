import { ApiRequestError, request } from "./client";
import type { PosCustomer } from "./customers";

/**
 * A platter's picks, or a fixed bundle's optional extras, as child order
 * lines. Quantity and surcharge are re-read from the definition server-side —
 * what goes up here only says *which*.
 */
export type PosOrderLineChild = {
  item_id: number;
  quantity: number;
  group_id?: number;
  /** The size picked, when the definition offers the item in sizes. */
  variant_id?: number;
  surcharge?: number;
};

export async function createOrder(payload: {
  type: string;
  print?: boolean;
  device_identifier?: string;
  restaurant_table_id?: number | null;
  customer_id?: number | null;
  discount_amount?: number;
  discount_reason?: string;
  discount_reason_note?: string;
  /** Per-charge UUID — server returns the existing order on retry. */
  idempotency_key?: string;
  ticket_name?: string;
  ticket_note?: string;
  items: Array<{
    item_id?: number | null;
    name: string;
    quantity: number;
    variant_id?: number | null;
    modifiers?: Array<{
      modifier_id?: number | null;
      name: string;
      price: number;
    }>;
    notes?: string;
    children?: PosOrderLineChild[];
  }>;
}): Promise<{ order: { id: number; total: number; promo_discount_laar?: number } }> {
  return request("/orders", { method: "POST", body: JSON.stringify(payload) });
}

export async function createDeliveryOrder(payload: {
  print?: boolean;
  device_identifier?: string;
  customer_id?: number | null;
  discount_amount?: number;
  discount_reason?: string;
  discount_reason_note?: string;
  idempotency_key?: string;
  ticket_name?: string;
  ticket_note?: string;
  delivery_address_line1: string;
  delivery_address_line2?: string;
  delivery_island: string;
  delivery_contact_name: string;
  delivery_contact_phone: string;
  delivery_notes?: string;
  delivery_location_link?: string;
  items: Array<{
    item_id?: number | null;
    name: string;
    quantity: number;
    variant_id?: number | null;
    modifiers?: Array<{
      modifier_id?: number | null;
      name: string;
      price: number;
    }>;
    notes?: string;
    children?: PosOrderLineChild[];
  }>;
}): Promise<{ order: { id: number; total: number; delivery_fee?: number; promo_discount_laar?: number } }> {
  return request("/orders/delivery", { method: "POST", body: JSON.stringify(payload) });
}
/** Minimal "incoming online order" record used by the new-order toast.
 *  Only the fields the cashier actually needs in the corner toast — full
 *  order detail is fetched on demand when they click through. */
export type IncomingOnlineOrder = {
  id: number;
  order_number: string;
  type: string;
  status: string;
  total: number;
  customer_name: string | null;
  customer_phone: string | null;
  created_at: string;
};

/**
 * Fetch recent online orders (pickup + delivery) for the toast watcher.
 * After BML payment, online orders move to `pending` with
 * payment_status=paid — not status=paid.
 */
export async function fetchRecentOnlineOrders(limit = 10): Promise<IncomingOnlineOrder[]> {
  const res = await request<{
    data: Array<{
      id: number;
      order_number: string;
      type: string;
      status: string;
      total: number | string;
      created_at: string;
      customer?: { name?: string | null; phone?: string | null } | null;
    }>;
  }>(
    `/orders?online_only=1&status=pending,in_progress,preparing,ready&per_page=${limit}`,
  );
  return (res.data ?? []).map((o) => ({
    id: o.id,
    order_number: o.order_number,
    type: o.type,
    status: o.status,
    total: Number(o.total),
    customer_name: o.customer?.name ?? null,
    customer_phone: o.customer?.phone ?? null,
    created_at: o.created_at,
  }));
}
export async function createOrderBatch(payload: {
  orders: Array<{
    type: string;
    print?: boolean;
    device_identifier?: string;
    restaurant_table_id?: number | null;
    items: Array<{
      item_id?: number | null;
      name: string;
      quantity: number;
      variant_id?: number | null;
      modifiers?: Array<{
        modifier_id?: number | null;
        name: string;
        price: number;
      }>;
    }>;
  }>;
}): Promise<{ processed: number; failed: Array<{ index: number; error: string }> }> {
  return request("/orders/sync", { method: "POST", body: JSON.stringify(payload) });
}

export async function createOrderPayments(
  orderId: number,
  payload: {
    payments: Array<{
      method: string;
      amount: number;
      /** FIX 11: cash overpay — optional, must be ≥ amount on cash rows. */
      tendered_amount?: number;
      status?: string;
      reference_number?: string;
      idempotency_key?: string;
    }>;
    print_receipt?: boolean;
  }
): Promise<{
  order: { id: number; total: number };
  paid_total: number;
  /**
   * FIX 9e — optional post-settle credit balance for the ticket's
   * attached customer, in whole MVR. Present when the payment rows
   * include a `house_account` leg and the backend has been updated
   * to echo the new balance. Older backends omit the field; callers
   * must treat it as best-effort.
   */
  credit_balance_mvr?: number | null;
}> {
  return request(`/orders/${orderId}/payments`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function getOrder(orderId: number): Promise<{
  order: {
    id: number;
    order_number?: string | null;
    // Server-authoritative totals — see POS-004. We surface `total`
    // here so handleResumeTicket can snapshot the figure the kitchen
    // and accounting already agreed on, instead of re-deriving it
    // from local cart math.
    total?: number;
    subtotal?: number;
    tax_amount?: number;
    /** The saved order's own service charge and packaging, shown on a saved ticket in place of the till's sums. */
    service_charge_amount?: number | string | null;
    packaging_fee_laar?: number | null;
    status?: string;
    /** Ringing channel ("dine_in" | "takeaway" | "online_pickup" | ...).
     *  Surfaced here so handleResumeTicket can restore the cashier's
     *  pill selection on resume — otherwise a held Dine-in ticket
     *  came back as the default Takeaway/Dine-in and the Charge step
     *  silently re-routed it. */
    type?: string;
    /** Same story for the table the ticket was rung against. */
    restaurant_table_id?: number | null;
    /** Financial state — independent of `status`. Set to 'paid' the
     *  moment payments cover the total (either via /payments or
     *  via the BML webhook for an online pay-link redemption). The
     *  resume flow checks this to detect "customer paid online
     *  while ticket was open" and short-circuits Charge → Receipt. */
    payment_status?: "unpaid" | "partial" | "paid" | null;
    /** Manual cashier-applied discount (MVR amount). Hydrated on resume
     *  so the cart sidebar shows the same discount line the cashier
     *  applied when the ticket was held. */
    discount_amount?: number | string | null;
    /** Manual discount in laari — preferred for resume dirty-check baseline. */
    manual_discount_laar?: number | null;
    /** Gift card code applied to the ticket + the laari value redeemed.
     *  Surface both so resume can re-paint the rewards row without an
     *  extra round-trip to validate the code. */
    gift_card_code?: string | null;
    /** Masked gift card code returned after hashing migration (no plaintext). */
    gift_card_masked?: string | null;
    gift_card_discount_laar?: number | null;
    /** Loyalty laari held against the ticket — non-null when the
     *  cashier redeemed points before holding. Used to repaint the
     *  rewards strip without re-requesting a fresh hold. */
    loyalty_discount_laar?: number | null;
    /** Promo discount applied (laari) — surfaces same as above for
     *  the promo row. The promo CODE itself isn't stored on the order
     *  (lives in the redemption table), so the cart shows "Promo: -MVR x"
     *  without the code text. */
    promo_discount_laar?: number | null;
    /** Customer linked to the ticket when it was held, so the picker
     *  re-attaches them on resume and the bill SMS still goes to the
     *  right phone. Null/undefined for walk-in tickets. */
    customer?: PosCustomer | null;
    /** Staff cashier who rang the ticket — null for customer-app orders. */
    user_id?: number | null;
    user?: { id: number; name?: string | null } | null;
    items: Array<{
      item_id: number | null;
      item_name: string;
      variant_id?: number | null;
      variant_name?: string | null;
      unit_price: number;
      quantity: number;
      /** Legacy percent snapshot — POS GST math prefers tax_code. */
      tax_rate?: number | string | null;
      tax_code?: string | null;
      packaging_fee?: number | null;
      packaging_fee_mode?: "per_unit" | "per_line" | null;
      packaging_option_id?: number | null;
      packaging_option_name?: string | null;
      /** Free-form kitchen note (e.g. "No salt · Extra spicy"). The
       *  POS joins selected quick-note chips with " · " before saving;
       *  on resume we split back on " · " so the chip picker shows
       *  the same selections the cashier originally made. */
      notes?: string | null;
      modifiers?: Array<{
        modifier_id: number | null;
        modifier_name: string;
        modifier_price: number;
      }>;
    }>;
  };
}> {
  return request(`/orders/${orderId}`);
}

export async function holdOrder(
  orderId: number,
  payload?: { ticket_name?: string; ticket_note?: string },
): Promise<void> {
  await request(`/orders/${orderId}/hold`, {
    method: "POST",
    body: JSON.stringify(payload ?? {}),
  });
}

export async function resumeOrder(orderId: number): Promise<void> {
  await request(`/orders/${orderId}/resume`, { method: "POST" });
}

/**
 * Phone-call pickup workflow: cashier picks "Save & Fire" in the
 * Save modal → POS creates the order normally (kitchen prints
 * because print:true is the default), but for held tickets the
 * cashier later wants to fire we hit this endpoint instead of
 * resume + charge. Transitions held → pending, fires kitchen
 * print, sends "Order received" SMS to the customer.
 *
 * Idempotent — calling on an already-fired order just refreshes
 * the kitchen print (cashier asked for a reprint).
 */
export async function fireOrderToKitchen(orderId: number, unpaidReason?: string): Promise<void> {
  await request(`/orders/${orderId}/fire-to-kitchen`, {
    method: "POST",
    ...(unpaidReason ? { body: JSON.stringify({ unpaid_reason: unpaidReason }) } : {}),
  });
}

/**
 * Pay first (owner, 2026-11-29): the server's refusal to send an unpaid till pickup or
 * delivery to the kitchen. `canOverride` says this person may send it anyway, with a reason.
 */
export function payFirstRefusal(e: unknown): { message: string; canOverride: boolean } | null {
  const body = e instanceof ApiRequestError ? e.body : undefined;
  if (!body || typeof body !== "object" || (body as { code?: unknown }).code !== "pay_first") return null;
  const b = body as { message?: unknown; can_override?: unknown };
  return {
    message: typeof b.message === "string" ? b.message : "This order is not paid yet.",
    canOverride: b.can_override === true,
  };
}

/**
 * Send the customer a BML Connect pay link by SMS for the remaining
 * balance on this order. Powers the "Send pay link" button on the
 * Open Tickets row. The backend computes the outstanding amount
 * (order total minus any cash/card already taken) so it works for
 * split-tender scenarios too.
 *
 * Returns the amount that was charged on the link so the toast
 * can confirm "Pay link sent for MVR X.XX to +9607...".
 */
export async function sendPayLink(
  orderId: number,
  phone?: string,
): Promise<{ message: string; amount: number; sent_to: string }> {
  const body = phone ? { phone } : {};
  return request(`/orders/${orderId}/send-pay-link`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/**
 * Cashier-callable lifecycle bumps — let a cashier-only setup move a
 * pickup order through "ready → completed" without needing a KDS
 * terminal in the kitchen. The backend reuses the same state
 * transitions KDS uses, so the existing "Ready for pickup!" SMS
 * still fires once on transition to ready, and OrderCompleted +
 * loyalty awards still fire on transition to completed.
 *
 * `markPickedUp` is guarded server-side: it refuses to close an
 * unpaid order. Take payment first (cash, card, transfer, QR, or Send pay link)
 * before tapping "Picked up".
 *
 * The {unchanged: true} return flag distinguishes a real transition
 * from a no-op (e.g. cashier double-tapped) so the UI can suppress
 * a duplicate toast.
 */
/** POS "Start cooking" — pending/paid → in_progress (KDS Pending → Cooking). */
export async function startOrderCooking(
  orderId: number,
  unpaidReason?: string,
): Promise<{ order: { id: number; status: string }; unchanged: boolean }> {
  return request(`/orders/${orderId}/start-cooking`, {
    method: "POST",
    ...(unpaidReason ? { body: JSON.stringify({ unpaid_reason: unpaidReason }) } : {}),
  });
}

export async function markOrderReady(
  orderId: number,
): Promise<{ order: { id: number; status: string }; unchanged: boolean }> {
  return request(`/orders/${orderId}/mark-ready`, { method: "POST" });
}

export async function markOrderPickedUp(
  orderId: number,
): Promise<{ order: { id: number; status: string }; unchanged: boolean }> {
  return request(`/orders/${orderId}/mark-picked-up`, { method: "POST" });
}

/**
 * Void a non-terminal ticket from the POS Active Orders panel.
 *
 * Backend:
 *  - refuses paid / completed / refunded / partially_refunded (use refund flow)
 *  - returns deducted POS stock to the shelves (idempotent)
 *  - releases promo / loyalty / gift-card holds via OrderCancelled event
 *  - frees the dine-in table if no other active order sits on it
 *  - audit-logs the cashier + reason
 *
 * `reason` is a short free-form note ("Customer changed mind", "Walked
 * out", "Wrong items") capped at 255 chars on the server. Required.
 */
export async function cancelOrder(
  orderId: number,
  reason: string,
  noShow = false,
): Promise<{ order: { id: number; status: string }; unchanged: boolean }> {
  return request(`/orders/${orderId}/cancel`, {
    method: "POST",
    body: JSON.stringify(noShow ? { reason, no_show: true } : { reason }),
  });
}

/**
 * Replace the line items on an existing (non-completed) order. Used by
 * the POS "Save changes" button when the cashier edited a resumed
 * active ticket. Backend wipes existing items, re-adds the payload,
 * recalculates totals via OrderTotalsCalculator, and optionally
 * reprints the kitchen chit.
 *
 * Refuses paid / completed / cancelled / refunded orders server-side.
 */
export async function updateOrderItems(
  orderId: number,
  payload: {
    items: Array<{
      item_id?: number | null;
      name: string;
      quantity: number;
      variant_id?: number | null;
      packaging_option_id?: number | null;
      notes?: string;
      modifiers?: Array<{
        modifier_id?: number | null;
        name: string;
        price: number;
      }>;
    }>;
    reprint_kitchen?: boolean;
    /** Persist fulfillment change (e.g. dine_in → takeaway) with Save changes. */
    type?: "dine_in" | "takeaway" | "online_pickup" | "delivery";
    restaurant_table_id?: number | null;
    delivery_address_line1?: string | null;
    delivery_address_line2?: string | null;
    delivery_island?: string | null;
    delivery_contact_name?: string | null;
    delivery_contact_phone?: string | null;
    delivery_notes?: string | null;
    delivery_location_link?: string | null;
    /** Manual cashier discount in MVR — persisted as manual_discount_laar. */
    discount_amount?: number;
    discount_reason?: string;
    discount_reason_note?: string;
  },
): Promise<{
  order: {
    id: number;
    total: number;
    subtotal: number;
    tax_amount: number;
    service_charge_amount?: number | string | null;
    packaging_fee_laar?: number | null;
    type?: string;
    restaurant_table_id?: number | null;
    delivery_address_line1?: string | null;
    delivery_island?: string | null;
    promo_discount_laar?: number;
  };
  /** A discount this save re-measured or dropped (an offer that ended), in words. */
  discount_notes?: string[];
}> {
  return request(`/orders/${orderId}/items`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

/** Request an SMS OTP for a manual discount (when approval_required). */
export async function requestDiscountApproval(
  orderId: number,
  payload: {
    discount_amount: number;
    discount_reason?: string;
    discount_reason_note?: string;
  },
): Promise<{ approval_id: number }> {
  return request(`/orders/${orderId}/discount/request-approval`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/** Confirm a discount approval OTP and apply the discount. */
/**
 * While the code screen is open the till asks whether the approver has
 * answered on Telegram (owner, 2026-10-07). "granted" means apply now with
 * no code; "declined" and "expired" end the wait.
 */
export async function getDiscountApprovalStatus(
  orderId: number,
  approvalId: number,
): Promise<{ status: "pending" | "granted" | "approved" | "declined" | "expired" | "failed" | string; decided_by_name: string | null }> {
  return request(`/orders/${orderId}/discount/approval/${approvalId}`);
}

export async function confirmDiscountApproval(
  orderId: number,
  payload: {
    approval_id: number;
    /** Omitted when the approver tapped Approve on Telegram. */
    code?: string;
    discount_amount?: number;
  },
): Promise<{ order: { id: number; total: number; subtotal?: number; tax_amount?: number } }> {
  return request(`/orders/${orderId}/discount/confirm`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/**
 * Merge a source ticket into a target ticket. Items from `source_id`
 * are reparented onto `targetOrderId`; source is cancelled. Use when
 * the cashier consolidates two phone-call tickets or joins two table
 * parties. Server refuses if either order is paid/completed.
 */
export async function mergeOpenTickets(
  targetOrderId: number,
  payload: { source_id: number },
): Promise<{ order: { id: number; total: number } }> {
  return request(`/orders/${targetOrderId}/merge`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/**
 * Split selected item ids off the source ticket into a brand-new
 * ticket. Useful when a customer wants to pay for only part of an
 * order (split bill on a phone-call pickup, or a dine-in party
 * splitting). Server returns both the slimmed-down source and the
 * brand-new split.
 */
export async function splitOpenTicket(
  sourceOrderId: number,
  payload: { item_ids: number[] },
): Promise<{
  source: { id: number; total: number };
  split: { id: number; total: number };
}> {
  return request(`/orders/${sourceOrderId}/split`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}
export async function fetchReceipts(params: {
  q?: string;
  date?: string;
  /** Business-day range (Y-m-d, inclusive). Use instead of `date` when
   *  looking back over more than one day — the POS refund picker's
   *  "last 7 / 30 days / custom" scopes. Bounds are Maldives business
   *  days server-side, same as `date`. */
  date_from?: string;
  date_to?: string;
  current_shift?: boolean;
  held_only?: boolean;
  /** Held OR fired-but-unpaid. Legacy — kept for callers that
   *  specifically want the narrower view (e.g. an end-of-shift
   *  "what's still owed me" check). */
  open_only?: boolean;
  /** Active Orders feed — non-terminal tickets that still need cashier
   *  action. Paid dine-in/takeaway are excluded (Receipts only); paid
   *  pickup/delivery stay until picked up or delivered. */
  active_only?: boolean;
  /** Manager view — surface anything cooking with a balance. */
  unpaid_only?: boolean;
  /** Settled sales only: paid, and not cancelled or refunded. The "Paid"
   *  half of the till's All tills view (owner, 2026-10-03). */
  paid_only?: boolean;
  /** Narrow to one cashier or one till. Needs pos.view_all_station_orders;
   *  a cashier asking for another cashier is refused. */
  user_id?: number;
  device_id?: number;
  /** Active orders created by the logged-in cashier only. */
  created_by_me?: boolean;
  /** Active orders from the online ordering app (pickup + delivery). */
  online_only?: boolean;
  device_identifier?: string;
  per_page?: number;
  page?: number;
  status?: string;
  /** Restrict receipts to a specific shift. Used by ReceiptsPanel's
   *  "current shift" scope so the cashier sees only their own
   *  shift's sales, not the previous staffer's. Bug-046: this was
   *  previously cast through `unknown` to bypass the missing prop
   *  on this type — now properly declared. */
  shift_id?: number | string;
  /** Skip per-row payment_settlement on list polls. */
  slim?: boolean;
} = {}): Promise<{
  data: Array<{
    id: number;
    order_number: string;
    type: string;
    status: string;
    /** New: 'unpaid' | 'partial' | 'paid'. Independent of `status`,
     *  set by addPayments / BML webhook. Lets Open Tickets show an
     *  UNPAID badge without recomputing payments per row. */
    payment_status?: "unpaid" | "partial" | "paid" | null;
    /** New: timestamp the kitchen first saw the chit. NULL means
     *  the ticket is still parked (Save Ticket without Fire). */
    fired_at?: string | null;
    /** Collect-tomorrow date (Y-m-d). Null = same-day / legacy. */
    fulfil_date?: string | null;
    /** Pickup slot / prepaid dine-in arrival time (ISO). */
    pickup_slot_at?: string | null;
    /** Set when cashier parks the ticket (status held). */
    held_at?: string | null;
    total: number;
    subtotal: number;
    discount_amount: number;
    /** Money lines the Receipts pane breaks out. Absent on older servers. */
    tax_amount?: number | null;
    service_charge_amount?: number | null;
    service_charge_label?: string | null;
    packaging_fee?: number | null;
    delivery_fee?: number | null;
    /** Packaging, small-order and delivery fees as the receipt page shows them (2026-10-15). */
    fee_lines?: Array<{ label: string; amount: number }>;
    paid_at?: string | null;
    is_customer_placed?: boolean;
    /** The customer paid online, by pay link or invoice (2026-10-15). */
    paid_online?: boolean;
    /** Pay first: an unpaid till pickup or delivery the kitchen does not have yet (2026-11-29). */
    pay_first?: boolean;
    /** The customer's unread "Message us" lines (feature 9): how many and the newest. */
    customer_message?: { count: number; latest: string } | null;
    /** A gift for someone else (feature 10): the slip prints GIFT and no prices. */
    is_gift?: boolean;
    gift_to_name?: string | null;
    created_at: string;
    customer?: { id: number; name?: string; phone?: string; no_show_count?: number } | null;
    user?: { id: number; name?: string } | null;
    device?: { id: number; name?: string | null; identifier?: string | null } | null;
    items?: Array<{
      id: number;
      item_name: string;
      variant_name?: string | null;
      notes?: string | null;
      quantity: number;
      unit_price: number;
      total_price: number;
      /** "Packaging fee · 5.00 × 2 = 10.00" when the order charged packaging. */
      packaging_note?: string | null;
    }>;
    payments?: Array<{
      id: number;
      method: string;
      amount: number;
      amount_laar?: number | null;
      tendered_amount?: number | null;
      change_given?: number | null;
      status?: string | null;
      created_at?: string | null;
      /** The shift it was taken in. */
      shift_id?: number | null;
      /** Set once a tender was corrected (owner, 2026-10-03): what it was first rung as. */
      original_method?: string | null;
      tender_corrected_at?: string | null;
    }>;
    refunds?: Array<{
      id: number;
      amount: number;
      status: string;
      reason_category?: string | null;
      created_at?: string | null;
    }>;
    payment_settlement?: {
      settlement: string;
      paid_on_credit: boolean;
      label: string;
      short_label: string;
    } | null;
    ticket_name?: string | null;
    ticket_note?: string | null;
    /** Restaurant table the dine-in ticket was rung against. Surfaced
     *  here so the POS Active orders search can match on table name
     *  (e.g. cashier types "T4" → Table T4's open ticket bubbles
     *  up). Null/undefined for non-dine-in tickets. Relation method
     *  on the Order model is `table()`, so Laravel serialises it
     *  here as `table`. */
    restaurant_table_id?: number | null;
    table?: { id: number; name: string; location?: string | null } | null;
    delivery_island?: string | null;
    kitchen_done_at?: string | null;
    kitchen_handover_status?: string | null;
    pos_received_at?: string | null;
  }>;
  /** Laravel paginator fields — present on GET /orders list responses. */
  total?: number;
  last_page?: number;
  current_page?: number;
  per_page?: number;
}> {
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v === undefined || v === null || v === "") return;
    qs.set(k, typeof v === "boolean" ? (v ? "1" : "0") : String(v));
  });
  return request(`/orders?${qs.toString()}`);
}

/**
 * Who and where the All tills receipts view can be narrowed by: every
 * active staff member and every POS device. Owners and managers only
 * (pos.view_all_station_orders).
 */
export async function fetchReceiptFilters(): Promise<{
  cashiers: Array<{ id: number; name: string }>;
  tills: Array<{ id: number; name: string | null; identifier?: string | null; is_active?: boolean }>;
}> {
  return request(`/orders/receipt-filters`);
}

/** Venue-wide active order count — matches OpenTicketsPanel default scope. */
export async function countActiveOrders(): Promise<number> {
  const res = await fetchReceipts({ active_only: true, slim: true, per_page: 1, page: 1 });
  return res.total ?? res.data?.length ?? 0;
}

/** Slim page of active orders for badge count + aging signals. */
export async function fetchActiveOrdersBadgeSample(): Promise<{
  count: number;
  rows: Awaited<ReturnType<typeof fetchReceipts>>["data"];
}> {
  const res = await fetchReceipts({ active_only: true, slim: true, per_page: 50, page: 1 });
  const rows = res.data ?? [];
  return { count: res.total ?? rows.length, rows };
}

async function fetchActiveOrderPages(
  baseParams: Record<string, string | number | boolean | undefined>,
): Promise<{
  data: Awaited<ReturnType<typeof fetchReceipts>>["data"];
  total: number;
}> {
  const perPage = 100;
  const first = await fetchReceipts({ ...baseParams, active_only: true, slim: true, per_page: perPage, page: 1 });
  const out: Awaited<ReturnType<typeof fetchReceipts>>["data"] = [...(first.data ?? [])];
  const total = first.total ?? out.length;
  const lastPage = Math.min(first.last_page ?? 1, 20);
  if (lastPage > 1) {
    const rest = await Promise.all(
      Array.from({ length: lastPage - 1 }, (_, i) =>
        fetchReceipts({ ...baseParams, active_only: true, slim: true, per_page: perPage, page: i + 2 }),
      ),
    );
    for (const res of rest) out.push(...(res.data ?? []));
  }
  return { data: out, total };
}

/** Active orders venue-wide (every station). Manager/owner scope. */
export async function fetchActiveOrdersVenueWide(): Promise<{
  data: Awaited<ReturnType<typeof fetchReceipts>>["data"];
  total: number;
}> {
  return fetchActiveOrderPages({});
}

/** Active orders created by the logged-in cashier only. */
export async function fetchActiveOrdersMine(): Promise<{
  data: Awaited<ReturnType<typeof fetchReceipts>>["data"];
  total: number;
}> {
  return fetchActiveOrderPages({ created_by_me: true });
}

/** Active online orders (ordering-app pickup + delivery). */
export async function fetchActiveOrdersOnline(): Promise<{
  data: Awaited<ReturnType<typeof fetchReceipts>>["data"];
  total: number;
}> {
  return fetchActiveOrderPages({ online_only: true });
}

/** Active orders for all in-flight venue tickets (staff default). */
export async function fetchActiveOrdersForCashier(): Promise<{
  data: Awaited<ReturnType<typeof fetchReceipts>>["data"];
  total: number;
}> {
  return fetchActiveOrdersVenueWide();
}

/** @deprecated Device scope removed — use fetchActiveOrdersMine instead. */
export async function fetchActiveOrdersForStation(
  _deviceIdentifier: string,
): Promise<{ data: Awaited<ReturnType<typeof fetchReceipts>>["data"]; total: number }> {
  return fetchActiveOrdersVenueWide();
}

export async function getReceiptLink(orderId: number): Promise<{ link: string }> {
  return request(`/orders/${orderId}/receipt-link`);
}

export async function sendReceipt(
  orderId: number,
  payload: { channel: "sms" | "email"; recipient: string },
): Promise<{ receipt: unknown; link: string }> {
  return request(`/receipts/${orderId}/send`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}
export async function sendBill(
  orderId: number,
  phone?: string,
): Promise<{ order: unknown; invoice: unknown; link: string }> {
  const body = phone ? { phone } : {};
  return request(`/orders/${orderId}/send-bill`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** Link, change, or remove customer on an open order (paid pickup handover). */
export async function updateOrderCustomer(
  orderId: number,
  customerId: number | null,
): Promise<{ order: { customer?: PosCustomer | null } }> {
  return request(`/orders/${orderId}/customer`, {
    method: "PATCH",
    body: JSON.stringify({ customer_id: customerId }),
  });
}

/** Tenders a correction may move between (the ones without a ledger of their own). */
export const CORRECTABLE_TENDERS = ["cash", "card", "qr", "digital_wallet"] as const;
export type CorrectableTender = (typeof CORRECTABLE_TENDERS)[number];

/**
 * Fix a wrong tender after the sale (owner, 2026-10-03: "for a QR payment he
 * selected card"). The amount stays; the method changes with a reason.
 */
export async function correctTender(
  orderId: number,
  paymentId: number,
  payload: { method: CorrectableTender; reason: string; reference?: string },
): Promise<{ message: string }> {
  return request(`/orders/${orderId}/payments/${paymentId}/correct-tender`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}
