import type { Reservation, ReservationSettings as SharedReservationSettings } from '@shared/types';
import { req, requestBlob } from './client';
import type { Order } from './orders';

export interface AdminCustomer {
  id: number;
  name: string | null;
  phone: string;
  email: string | null;
  tier: string | null;
  loyalty_points: number;
  is_active: boolean;
  is_profile_complete: boolean;
  sms_opt_out: boolean;
  internal_notes: string | null;
  preferred_language: string | null;
  orders_count: number;
  last_login_at: string | null;
  last_order_at: string | null;
  created_at: string;
  credit_enabled?: boolean;
  credit_status?: 'active' | 'on_hold' | 'blocked';
  credit_limit_laar?: number;
  credit_balance_laar?: number;
  tin?: string | null;
  is_gst_registered?: boolean;
  billing_address?: string | null;
  badges?: string[];
  /** The customer asked to be erased; an owner still completes it. */
  erasure_requested?: boolean;
  /** A guest checkout number nobody has checked with a code (GuestNumbers). */
  phone_unverified?: boolean;
  phone_verified_at?: string | null;
  /** Set on a guest account set aside when the number's owner verified it: the number typed. */
  unverified_phone?: string | null;
  set_aside_at?: string | null;
  set_aside_for_customer_id?: number | null;
}

export type GuestAccount = { id: number; name: string | null; orders_count: number; set_aside_at: string | null };

export type CustomerCreditInfo = {
  customer_id: number;
  enabled: boolean;
  status: 'active' | 'on_hold' | 'blocked';
  limit_laar: number;
  balance_laar: number;
  available_laar: number;
  can_charge: boolean;
  credit_notes?: string | null;
  approved_by?: number | null;
  approved_at?: string | null;
  approved_by_name?: string | null;
  payment_terms_days: number;
  reminder_sms_enabled: boolean;
  /** The account paid from the wallet every night (phase 4, 2026-10-21). */
  settle_from_wallet?: boolean;
  next_payment_due_date?: string | null;
  limit_mvr: number;
  balance_mvr: number;
  available_mvr: number;
  limit_max_laar?: number;
  limit_max_mvr?: number;
};

export type CustomerCreditLedgerRow = {
  id: number;
  type: string;
  amount_laar: number;
  amount_mvr: number;
  balance_after_laar: number;
  balance_after_mvr: number;
  order_id?: number | null;
  invoice_id?: number | null;
  method?: string | null;
  notes?: string | null;
  created_at?: string | null;
};

export type CustomerCreditInvoice = {
  id: number;
  invoice_number: string;
  order_id?: number | null;
  total_laar: number;
  amount_paid_laar: number;
  balance_due_laar: number;
  issue_date?: string | null;
  due_date?: string | null;
  status: string;
};

/** The till's own quick-create: the customer on that phone, made if new. */
export async function quickCreateCustomer(
  payload: { phone: string; name?: string; email?: string } | { no_phone: true; name: string; email?: string },
): Promise<{ customer: { id: number }; created: boolean }> {
  return req('/customers/quick', { method: 'POST', body: JSON.stringify(payload) });
}

export const CREDIT_PAYMENT_TERMS_OPTIONS = [7, 14, 30, 45, 60] as const;

export async function fetchCustomerCredit(customerId: number): Promise<{
  credit: CustomerCreditInfo;
  ledger: CustomerCreditLedgerRow[];
  open_invoices: CustomerCreditInvoice[];
}> {
  return req(`/admin/customers/${customerId}/credit`);
}

export async function updateCustomerCredit(
  customerId: number,
  data: {
    action: 'approve' | 'disable' | 'update_limit' | 'set_status' | 'update_terms' | 'set_reminder_sms' | 'set_settle_from_wallet';
    credit_limit_mvr?: number;
    credit_notes?: string;
    credit_status?: 'active' | 'on_hold' | 'blocked';
    credit_payment_terms_days?: number;
    credit_reminder_sms?: boolean;
    credit_settle_from_wallet?: boolean;
    override_limit?: boolean;
    /** FIX 6: required for update_limit; also required when the new
     *  limit exceeds credit_limit_max_mvr on approve. */
    reason?: string;
  },
): Promise<{ customer: CustomerCreditInfo }> {
  return req(`/admin/customers/${customerId}/credit`, { method: 'PATCH', body: JSON.stringify(data) });
}

export async function recordCustomerCreditRepayment(
  customerId: number,
  data: {
    amount_mvr: number;
    /** owner_cash: cash the owner holds away from the till, owner only (phase 4). */
    method: 'cash' | 'card' | 'bank_transfer' | 'owner_cash';
    reference?: string;
    notes?: string;
    invoice_ids?: number[];
    /** More than is owed goes into the wallet in the same step (phase 4). */
    surplus_to_wallet?: boolean;
  },
): Promise<{ credit: CustomerCreditInfo; ledger: CustomerCreditLedgerRow; surplus_to_wallet_laar?: number }> {
  return req(`/admin/customers/${customerId}/credit/repayments`, { method: 'POST', body: JSON.stringify(data) });
}

/**
 * FIX 9a — write-off. Owner-only endpoint. Records a bad-debt adjustment
 * against the credit balance; never touches cash movements.
 */
export async function writeOffCustomerCredit(
  customerId: number,
  data: { amount_mvr: number; reason: string },
): Promise<{ credit: CustomerCreditInfo; ledger: CustomerCreditLedgerRow }> {
  return req(`/admin/customers/${customerId}/credit/write-off`, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

/**
 * FIX 9b — CSV download URL for a customer's credit ledger.
 * The Content-Disposition header on the response makes the browser save
 * the CSV rather than render it inline.
 */
export function customerCreditLedgerCsvUrl(customerId: number): string {
  return `/api/admin/customers/${customerId}/credit/ledger.csv`;
}

/**
 * FIX 9b — CSV download URL for the credit-exposure snapshot.
 */
export function creditExposureCsvUrl(): string {
  return '/api/reports/credit-exposure/csv';
}

export type CustomerDepositInfo = {
  customer_id: number;
  has_account: boolean;
  status: 'active' | 'frozen' | 'closed';
  balance_laar: number;
  balance_mvr: number;
  can_use: boolean;
  notes?: string | null;
  total_received_laar?: number;
  total_used_laar?: number;
  total_received_mvr?: number;
  total_used_mvr?: number;
  credit_balance_laar?: number;
  credit_balance_mvr?: number;
  /** The family wallet (phase 4): who shares their wallet with this customer, when someone does. */
  shares_wallet_of?: string | null;
  /** Who this customer shares their wallet with. */
  shared_with?: Array<{ id: number; name: string; phone: string }>;
};

export type CustomerDepositLedgerRow = {
  id: number;
  type: string;
  method?: string | null;
  amount_laar: number;
  amount_mvr: number;
  balance_before_laar?: number | null;
  balance_after_laar: number;
  balance_after_mvr: number;
  order_id?: number | null;
  order_number?: string | null;
  payment_id?: number | null;
  refund_id?: number | null;
  reference?: string | null;
  actor_name?: string | null;
  notes?: string | null;
  created_at?: string | null;
};

export async function fetchCustomerDeposit(customerId: number): Promise<{
  deposit: CustomerDepositInfo;
  ledger: CustomerDepositLedgerRow[];
}> {
  return req(`/admin/customers/${customerId}/deposit`);
}

export async function updateCustomerDeposit(
  customerId: number,
  data: {
    action: 'set_status';
    status: 'active' | 'frozen' | 'closed';
  },
): Promise<{ deposit: CustomerDepositInfo }> {
  return req(`/admin/customers/${customerId}/deposit`, { method: 'PATCH', body: JSON.stringify(data) });
}

export async function topUpCustomerDeposit(
  customerId: number,
  data: {
    amount_mvr?: number;
    amount_laar?: number;
    method: 'cash' | 'card' | 'bank_transfer';
    reference?: string;
    notes?: string;
  },
): Promise<{ deposit: CustomerDepositInfo; ledger: CustomerDepositLedgerRow }> {
  return req(`/admin/customers/${customerId}/deposit/top-up`, { method: 'POST', body: JSON.stringify(data) });
}

export async function adjustCustomerDeposit(
  customerId: number,
  data: {
    amount_laar: number;
    notes: string;
  },
): Promise<{ deposit: CustomerDepositInfo; ledger: CustomerDepositLedgerRow }> {
  return req(`/admin/customers/${customerId}/deposit/adjust`, { method: 'POST', body: JSON.stringify(data) });
}

export async function fetchCustomerDepositLedger(
  customerId: number,
  params?: { page?: number; per_page?: number },
): Promise<{ data: CustomerDepositLedgerRow[]; meta: { current_page: number; last_page: number; per_page: number; total: number } }> {
  const qs = new URLSearchParams();
  if (params?.page) qs.set('page', String(params.page));
  if (params?.per_page) qs.set('per_page', String(params.per_page));
  const suffix = qs.toString() ? `?${qs}` : '';
  return req(`/admin/customers/${customerId}/deposit/ledger${suffix}`);
}

export async function refundCustomerDeposit(
  customerId: number,
  data: {
    amount_mvr: number;
    method: 'cash' | 'card' | 'bank_transfer';
    reason: string;
    reference?: string;
  },
): Promise<{ deposit: CustomerDepositInfo; ledger: CustomerDepositLedgerRow }> {
  return req(`/admin/customers/${customerId}/deposit/refund`, { method: 'POST', body: JSON.stringify(data) });
}

export async function transferCustomerDepositToCredit(
  customerId: number,
  data: { amount_mvr: number; notes?: string },
): Promise<{ deposit: CustomerDepositInfo; amount_laar: number; credit_balance_laar: number }> {
  return req(`/admin/customers/${customerId}/deposit/transfer-to-credit`, { method: 'POST', body: JSON.stringify(data) });
}

export type DepositTopUpLink = {
  id: number;
  number: string;
  token: string;
  url: string;
  amount_mvr: number | null;
  expires_at: string | null;
  link_sent_at: string | null;
};

/**
 * Text the customer a link to add money to their wallet by card (owner,
 * 2026-10-21). With an amount, or open so they pick one on the page. The link
 * comes back for copying whether or not the text went.
 */
export async function sendCustomerDepositTopUpLink(
  customerId: number,
  data: { amount_mvr?: number; note?: string },
): Promise<{ top_up: DepositTopUpLink; message: string }> {
  return req(`/admin/customers/${customerId}/deposit/top-up-link`, { method: 'POST', body: JSON.stringify(data) });
}

export async function fetchAdminCustomers(params?: {
  search?: string;
  is_active?: boolean;
  segment?: string;
  page?: number;
  /** 'unverified': guest numbers not checked, and guest accounts set aside. */
  phone?: 'unverified';
  /** Customers who asked to be erased and are still waiting. */
  erasure?: boolean;
}): Promise<{ data: AdminCustomer[]; meta: { current_page: number; last_page: number; total: number } }> {
  const qs = new URLSearchParams();
  if (params?.phone)                   qs.set('phone', params.phone);
  if (params?.erasure)                 qs.set('erasure', '1');
  if (params?.search)                  qs.set('search', params.search);
  if (params?.is_active !== undefined) qs.set('is_active', String(params.is_active));
  if (params?.segment)                 qs.set('segment', params.segment);
  if (params?.page)                    qs.set('page', String(params.page));
  return req(`/admin/customers?${qs}`);
}

export async function getAdminCustomer(id: number): Promise<{ customer: AdminCustomer; orders: Order[]; guest_accounts?: GuestAccount[] }> {
  return req(`/admin/customers/${id}`);
}

export async function updateAdminCustomer(
  id: number,
  data: Partial<Pick<AdminCustomer, 'name' | 'email' | 'internal_notes' | 'is_active' | 'sms_opt_out' | 'tin' | 'is_gst_registered' | 'billing_address'>> & { date_of_birth?: string | null },
): Promise<{ customer: AdminCustomer }> {
  return req(`/admin/customers/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
}

export async function deleteAdminCustomer(id: number): Promise<void> {
  await req(`/admin/customers/${id}`, { method: 'DELETE' });
}

/**
 * Erase a customer's personal data on request (owner only, cannot be undone).
 * With check, only reports what would stop it.
 */
export async function eraseAdminCustomer(id: number, check = false): Promise<{ message?: string; blockers?: string[] }> {
  return req(`/admin/customers/${id}/erase${check ? '?check=1' : ''}`, { method: 'POST' });
}

export async function changeAdminCustomerPhone(
  id: number,
  phone: string,
): Promise<{ customer: AdminCustomer; revoked_tokens: number; message: string }> {
  return req(`/admin/customers/${id}/phone`, { method: 'PATCH', body: JSON.stringify({ phone }) });
}

export async function mergeAdminCustomers(
  primaryId: number,
  sourceCustomerIds: number[],
): Promise<{ customer: AdminCustomer; merged: Array<{ id: number; phone: string }>; message: string }> {
  return req(`/admin/customers/${primaryId}/merge`, {
    method: 'POST',
    body: JSON.stringify({ source_customer_ids: sourceCustomerIds }),
  });
}

// ── Loyalty ──────────────────────────────────────────────────────────────────

export type LoyaltyAccountAdmin = {
  id: number;
  customer_id: number;
  customer_name?: string | null;
  customer_phone: string;
  points_balance: number;
  points_held: number;
  lifetime_points: number;
  tier: string;
  updated_at: string;
};

export async function fetchLoyaltyAccounts(params?: {
  page?: number;
  search?: string;
}): Promise<{ data: LoyaltyAccountAdmin[]; meta?: { total: number } }> {
  const qs = new URLSearchParams();
  if (params?.page)   qs.set('page', String(params.page));
  if (params?.search) qs.set('search', params.search);
  return req(`/admin/loyalty/accounts?${qs}`);
}

export async function adjustLoyaltyPoints(
  customerId: number,
  delta: number,
  reason: string
): Promise<void> {
  await req(`/admin/loyalty/accounts/${customerId}/adjust`, {
    method: 'POST',
    body: JSON.stringify({ delta, reason }),
  });
}

export async function fetchLoyaltyLedger(
  customerId: number
): Promise<{ data: Array<{ id: number; delta: number; reason: string; order_id?: number | null; order_number?: string | null; created_at: string }> }> {
  return req(`/admin/loyalty/accounts/${customerId}/ledger`);
}

export type LoyaltySettings = {
  enabled: boolean;
  earn_rate_per_mvr: number;
  redeem_rate_points_per_mvr: number;
  min_redeem_points: number;
  max_redeem_points: number;
  max_redeem_percent: number;
  hold_ttl_minutes: number;
  tiers_enabled: boolean;
  points_expiry_days: number;
  earn_on_delivery_fee: boolean;
  program_starts_at: string | null;
  program_ends_at: string | null;
  customer_message: string;
};

export type LoyaltyTierRow = {
  id: number;
  name: string;
  slug: string;
  min_lifetime_points: number;
  earn_multiplier: number;
  sort_order: number;
};

export async function fetchLoyaltySettings(): Promise<{ settings: LoyaltySettings; tiers: LoyaltyTierRow[] }> {
  return req('/admin/loyalty/settings');
}

export async function updateLoyaltySettings(data: Partial<LoyaltySettings>): Promise<{ settings: LoyaltySettings; message: string }> {
  return req('/admin/loyalty/settings', { method: 'PUT', body: JSON.stringify(data) });
}

export async function updateLoyaltyTiers(tiers: LoyaltyTierRow[]): Promise<{ tiers: LoyaltyTierRow[]; message: string }> {
  return req('/admin/loyalty/tiers', { method: 'PUT', body: JSON.stringify({ tiers }) });
}

// ── Gift Cards ────────────────────────────────────────────────────────────────

export interface GiftCard {
  id: number;
  code?: string;
  masked_code: string;
  initial_balance: number;
  current_balance: number;
  available_balance?: number;
  held_balance?: number;
  status: 'active' | 'depleted' | 'expired' | 'cancelled';
  expires_at: string | null;
  issued_to: { id: number; name: string } | null;
  purchased_by: { id: number; name: string } | null;
  created_at?: string;
}

/** How an admin-issued card or top-up was paid for (gift card audit, 2026-10-01). */
export type GiftCardPaidBy = 'cash' | 'card' | 'bank_transfer' | 'complimentary';

export interface GiftCardTransaction {
  id: number;
  type: 'load' | 'redeem' | 'refund' | 'void';
  amount: number;
  balance_after: number;
  paid_by?: GiftCardPaidBy | null;
  reference?: string | null;
  order_id: number | null;
  created_at: string | null;
}

export async function fetchGiftCards(params?: { page?: number; status?: string; q?: string }): Promise<{ data: GiftCard[]; meta: { current_page: number; last_page: number; total: number; active_count?: number; active_balance?: number } }> {
  const qs = new URLSearchParams();
  if (params?.page) qs.set('page', String(params.page));
  if (params?.status) qs.set('status', params.status);
  if (params?.q) qs.set('q', params.q);
  return req(`/admin/gift-cards?${qs}`);
}

export type GiftCardSmsResult = {
  ok: boolean;
  phone?: string | null;
  error?: string | null;
};

export type GiftCardEmailResult = {
  ok: boolean;
  email?: string | null;
  error?: string | null;
};

export async function issueGiftCard(data: {
  amount: number;
  paid_by: GiftCardPaidBy;
  reference?: string | null;
  customer_id?: number | null;
  expires_at?: string | null;
  send_sms?: boolean;
  recipient_phone?: string | null;
  sms_note?: string | null;
  send_email?: boolean;
  recipient_email?: string | null;
  email_note?: string | null;
}): Promise<{ gift_card: GiftCard; sms?: GiftCardSmsResult | null; email?: GiftCardEmailResult | null }> {
  return req('/admin/gift-cards', { method: 'POST', body: JSON.stringify(data) });
}

export async function sendGiftCardSms(data: {
  code: string;
  recipient_phone: string;
  sms_note?: string | null;
}): Promise<{ message: string; sms: GiftCardSmsResult }> {
  return req('/admin/gift-cards/send-sms', { method: 'POST', body: JSON.stringify(data) });
}

export async function sendGiftCardEmail(data: {
  code: string;
  recipient_email: string;
  email_note?: string | null;
}): Promise<{ message: string; email: GiftCardEmailResult }> {
  return req('/admin/gift-cards/send-email', { method: 'POST', body: JSON.stringify(data) });
}

export async function checkGiftCardBalance(code: string): Promise<{
  masked_code: string;
  current_balance: number;
  available_balance: number;
  held_balance: number;
  expires_at: string | null;
}> {
  return req('/gift-cards/balance', { method: 'POST', body: JSON.stringify({ code: code.trim().toUpperCase() }) });
}

export async function cancelGiftCard(id: number): Promise<{ gift_card: GiftCard }> {
  return req(`/admin/gift-cards/${id}/cancel`, { method: 'POST' });
}

export async function topUpGiftCard(
  id: number,
  amount: number,
  paidBy: GiftCardPaidBy,
  reference?: string | null,
): Promise<{ gift_card: GiftCard }> {
  return req(`/admin/gift-cards/${id}/top-up`, {
    method: 'POST',
    body: JSON.stringify({ amount, paid_by: paidBy, reference: reference || null }),
  });
}

export async function extendGiftCardExpiry(
  id: number,
  expiresAt: string | null,
): Promise<{ gift_card: GiftCard }> {
  return req(`/admin/gift-cards/${id}/expiry`, {
    method: 'PATCH',
    body: JSON.stringify({ expires_at: expiresAt }),
  });
}

export async function fetchGiftCardTransactions(id: number): Promise<{ gift_card: GiftCard; transactions: GiftCardTransaction[] }> {
  return req(`/admin/gift-cards/${id}/transactions`);
}

// ── Reviews ───────────────────────────────────────────────────────────────────

export interface Review {
  id: number;
  rating: number;
  comment: string | null;
  type: string;
  status: 'pending' | 'approved' | 'rejected';
  is_anonymous: boolean;
  author: string;
  item: { id: number; name: string } | null;
  order: { id: number; order_number: string } | null;
  created_at: string;
  /** From a real order (iruali import plan, feature 6). */
  verified?: boolean;
  photos?: { url: string; thumb_url: string }[];
  /** The assistant's line on the photo, for staff: what it shows, and "Check before showing" when it needs care. */
  photo_note?: string | null;
  helpful_count?: number;
  reply?: { text: string; at: string | null } | null;
}

export async function fetchAdminReviews(params?: { status?: string; page?: number }): Promise<{ data: Review[]; meta: { current_page: number; last_page: number; total: number } }> {
  const qs = new URLSearchParams();
  if (params?.status) qs.set('status', params.status);
  if (params?.page)   qs.set('page', String(params.page));
  return req(`/admin/reviews?${qs}`);
}

export async function moderateReview(id: number, status: 'approved' | 'rejected'): Promise<{ review: Review }> {
  return req(`/admin/reviews/${id}/moderate`, { method: 'PATCH', body: JSON.stringify({ status }) });
}

/** The restaurant's reply under a review; null removes it. The customer is told on the first one. */
export async function replyToReview(id: number, reply: string | null): Promise<{ review: Review }> {
  return req(`/admin/reviews/${id}/reply`, { method: 'POST', body: JSON.stringify({ reply }) });
}

/** A review's photo, pending ones too (staff route). */
export async function fetchReviewPhoto(id: number, n: number, thumb = false): Promise<Blob> {
  return requestBlob(`/admin/reviews/${id}/photos/${n}${thumb ? '?thumb=1' : ''}`);
}

// ── Referrals ─────────────────────────────────────────────────────────────────
//
// Backend (`ReferralController::adminIndex`) returns one row per
// **referral code**, not per redemption event:
//   { id, code, customer, uses_count, max_uses,
//     referrer_reward_mvr, referee_discount_mvr, is_active }
// The old admin page was modelled on "referral events" (a redemption per row)
// which never matched reality. The type below now mirrors the backend shape
// exactly and the page renders accordingly.

export interface ReferralCode {
  id: number;
  code: string;
  customer: { id: number; name: string } | null;
  uses_count: number;
  max_uses: number | null;
  referrer_reward_mvr: number;
  referee_discount_mvr: number;
  is_active: boolean;
}

export async function fetchAdminReferrals(params?: {
  page?: number;
}): Promise<{ data: ReferralCode[]; meta: { current_page: number; last_page: number; total: number } }> {
  const qs = new URLSearchParams();
  if (params?.page) qs.set('page', String(params.page));
  return req(`/admin/referrals${qs.toString() ? '?' + qs : ''}`);
}

export async function setReferralCodeActive(
  id: number,
  isActive: boolean,
): Promise<{ code: ReferralCode }> {
  return req(`/admin/referrals/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ is_active: isActive }),
  });
}

export async function validateReferralCode(
  code: string,
): Promise<{ valid: boolean; referee_discount_mvr?: number; message?: string }> {
  return req('/referrals/validate', { method: 'POST', body: JSON.stringify({ code }) });
}

// ── Reservations ──────────────────────────────────────────────────────────────

export type AdminReservation = Reservation;
export type ReservationSettings = SharedReservationSettings;

export async function getReservations(params: { date?: string; status?: string; page?: number } = {}): Promise<{ data: AdminReservation[]; meta: { total: number; current_page: number; last_page: number } }> {
  const q = new URLSearchParams();
  if (params.date)   q.set('date',   params.date);
  if (params.status) q.set('status', params.status);
  if (params.page)   q.set('page',   String(params.page));
  return req(`/admin/reservations?${q}`);
}

export async function updateReservationStatus(id: number, status: string): Promise<{ reservation: AdminReservation }> {
  return req(`/admin/reservations/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) });
}

/** Seat a booking; for prepaid dine-in this claims the table for the paid order. */
export async function seatReservation(id: number, tableId?: number): Promise<{ reservation: AdminReservation; order_id: number | null }> {
  return req(`/admin/reservations/${id}/seat`, {
    method: 'POST',
    body: JSON.stringify(tableId ? { table_id: tableId } : {}),
  });
}

/** Staff booking taken by phone (ops audit, 2026-09-25): confirmed on the spot, linked to the customer by number. */
export async function createAdminReservation(data: {
  customer_name: string;
  customer_phone: string;
  party_size: number;
  date: string;
  time_slot: string;
  notes?: string;
  customer_id?: number;
  confirmed?: boolean;
}): Promise<{ reservation: AdminReservation }> {
  return req('/admin/reservations', { method: 'POST', body: JSON.stringify(data) });
}

export async function getReservationSettings(): Promise<{ settings: ReservationSettings }> {
  return req('/admin/reservations/settings');
}

export async function updateReservationSettings(data: Partial<ReservationSettings>): Promise<{ settings: ReservationSettings }> {
  return req('/admin/reservations/settings', { method: 'PATCH', body: JSON.stringify(data) });
}

// ── Credit accounts page (owner, 2026-10-05: "Is there any place to manage
// credit accounts" → Customers → Credit accounts) ───────────────────────────

export type CreditAccountFilter = 'all' | 'active' | 'on_hold' | 'blocked' | 'overdue' | 'with_balance';

export type CreditAccountRow = {
  id: number;
  name: string;
  phone: string | null;
  sms_opt_out: boolean;
  reminder_sms: boolean;
  enabled: boolean;
  status: 'active' | 'on_hold' | 'blocked';
  limit_mvr: number;
  balance_mvr: number;
  available_mvr: number;
  terms_days: number;
  open_invoices: number;
  overdue_invoices: number;
  overdue_mvr: number;
  oldest_due_date: string | null;
  last_paid_at: string | null;
  last_charged_at: string | null;
  approved_at: string | null;
};

/** On a credit account row: a wholesale shop, managed under Wholesale. */
export type CreditAccountShop = { is_shop?: boolean; trade_account_id?: number | null };

export type CreditAccountsTotals = {
  accounts: number;
  active: number;
  on_hold: number;
  blocked: number;
  with_balance: number;
  overdue: number;
  balance_mvr: number;
  overdue_mvr: number;
};

export type CreditAccountsResponse = {
  data: Array<CreditAccountRow & CreditAccountShop>;
  total: number;
  page: number;
  per_page: number;
  totals: CreditAccountsTotals;
};

export async function fetchCreditAccounts(
  filter: CreditAccountFilter = 'all',
  q = '',
  page = 1,
): Promise<CreditAccountsResponse> {
  const params = new URLSearchParams({ filter, page: String(page) });
  if (q.trim()) params.set('q', q.trim());
  return req(`/admin/customers/credit-accounts?${params.toString()}`);
}

/** Text the customer what they owe: the oldest open invoice, or the balance. A custom message replaces the template. */
export async function sendCreditReminder(
  customerId: number,
  message?: string,
): Promise<{ message: string; sms_log: { id: number; status: string } }> {
  return req(`/admin/customers/${customerId}/credit/remind`, {
    method: 'POST',
    body: JSON.stringify(message?.trim() ? { message: message.trim() } : {}),
  });
}

/** Text a link to pay the oldest open credit invoice online by card. */
export async function sendCreditPayLink(
  customerId: number,
): Promise<{ message: string; sms_log: { id: number; status: string } }> {
  return req(`/admin/customers/${customerId}/credit/pay-link`, { method: 'POST', body: '{}' });
}

// ── Credit repayments list (owner, 2026-10-06: a daily list of repayments by
// method, for matching card and transfer money against the bank) ───────────

export type CreditRepaymentMethod = 'all' | 'cash' | 'card' | 'bank_transfer' | 'online';

export type CreditRepaymentRow = {
  id: number;
  at: string;
  date: string;
  customer_id: number;
  customer: string;
  phone: string | null;
  channel: 'retail' | 'wholesale';
  method: Exclude<CreditRepaymentMethod, 'all'>;
  method_label: string;
  amount_mvr: number;
  balance_after_mvr: number;
  reference: string | null;
  invoices: string[];
  recorded_by: string | null;
  shift_id: number | null;
};

export type CreditRepaymentsResponse = {
  from: string;
  to: string;
  method: CreditRepaymentMethod;
  rows: CreditRepaymentRow[];
  totals: {
    count: number;
    total_mvr: number;
    not_cash_mvr: number;
    by_method: { method: Exclude<CreditRepaymentMethod, 'all'>; label: string; count: number; total_mvr: number }[];
  };
  truncated: boolean;
  /** The first repayment on record, for the All chip. */
  first_day?: string;
};

export type CreditRepaymentFilters = { from: string; to: string; method?: CreditRepaymentMethod; q?: string };

function creditRepaymentQuery(f: CreditRepaymentFilters): string {
  const p = new URLSearchParams({ from: f.from, to: f.to });
  if (f.method && f.method !== 'all') p.set('method', f.method);
  if (f.q?.trim()) p.set('q', f.q.trim());
  return p.toString();
}

export async function fetchCreditRepayments(f: CreditRepaymentFilters): Promise<CreditRepaymentsResponse> {
  return req(`/admin/customers/credit-repayments?${creditRepaymentQuery(f)}`);
}

export async function exportCreditRepayments(f: CreditRepaymentFilters): Promise<Blob> {
  return requestBlob(`/admin/customers/credit-repayments.csv?${creditRepaymentQuery(f)}`);
}

// ── Dish questions (iruali import plan, feature 7) ──────────────────────────

export interface ItemQuestion {
  id: number;
  question: string;
  answer: string | null;
  answered_at: string | null;
  allergy_note: string | null;
  status: 'pending' | 'answered' | 'hidden';
  created_at: string;
  item: { id: number; name: string } | null;
  customer: { id: number; name: string | null } | null;
}

export async function fetchItemQuestions(params: { status: string; page?: number }): Promise<{ data: ItemQuestion[]; meta: { current_page: number; last_page: number; total: number }; pending: number }> {
  const qs = new URLSearchParams({ status: params.status });
  if (params.page) qs.set('page', String(params.page));
  return req(`/admin/item-questions?${qs}`);
}

/** Answer a question; add_to_details also puts the answer in the dish's description. */
export async function answerItemQuestion(id: number, answer: string, addToDetails: boolean): Promise<{ question: ItemQuestion }> {
  return req(`/admin/item-questions/${id}/answer`, { method: 'POST', body: JSON.stringify({ answer, add_to_details: addToDetails }) });
}

export async function hideItemQuestion(id: number): Promise<{ question: ItemQuestion }> {
  return req(`/admin/item-questions/${id}/hide`, { method: 'POST' });
}
