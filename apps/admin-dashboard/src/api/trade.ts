import { req } from './client';

export type TradeSettlementMode = 'sale_or_return' | 'firm_sale';
export type TradeBillingCycle = 'weekly' | 'fortnightly' | 'monthly' | 'per_delivery';
export type TradeMissingPolicy = 'charge' | 'write_off' | 'dispute';
export type TradePriceSource = 'account_list' | 'item_wholesale' | 'retail_discount' | 'none';

export type TradeAccountCustomer = {
  id: number;
  name: string | null;
  phone: string;
  /** The record is this shop and nothing else: it is not in the customer screens. */
  is_shop?: boolean;
  credit_enabled: boolean;
  credit_status: string | null;
  credit_limit_laar: number | null;
  credit_balance_laar: number | null;
  credit_in_hand_laar?: number;
  credit_payment_terms_days?: number | null;
};

export type TradeAccount = {
  id: number;
  customer_id: number;
  shop_name: string;
  contact_name: string | null;
  contact_phone: string | null;
  settlement_mode: TradeSettlementMode;
  billing_cycle: TradeBillingCycle;
  payment_terms_days: number | null;
  resolved_payment_terms_days: number;
  missing_policy: TradeMissingPolicy;
  default_discount_bp: number | null;
  delivery_days: string[] | null;
  delivers_today?: boolean;
  is_active: boolean;
  notes: string | null;
  credit_warning?: string | null;
  customer: TradeAccountCustomer | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type TradePriceEntry = {
  id: number;
  trade_account_id: number;
  item_id: number;
  variant_id: number | null;
  price_laar: number;
  /** This shop's commission on the item, in hundredths of a percent; null for a fixed price. */
  commission_bp?: number | null;
  price_mvr: string;
  is_active: boolean;
  source: TradePriceSource;
  item: { id: number; name: string; sku: string | null; wholesale_price_laar: number | null } | null;
  variant: { id: number; name: string } | null;
};

export type ResolvedTradePriceRow = {
  item_id: number;
  item_name: string;
  sku: string | null;
  variant_id: number | null;
  found: boolean;
  price_laar: number | null;
  price_mvr: string | null;
  source: TradePriceSource;
  /** The commission the price was worked out from; null when it is a fixed price. */
  commission_percent?: number | null;
  /** The amount the shop keeps on each one, in laari, when that is how it was set. */
  commission_laar?: number | null;
  retail_laar?: number | null;
  has_account_entry: boolean;
  variant_name?: string | null;
  category_id?: number | null;
  /** "Frozen › Momo" */
  category_name?: string | null;
  /** The shop's own row for exactly this dish or size. */
  entry_id?: number | null;
  entry?: { commission_bp: number | null; commission_laar: number | null; price_laar: number } | null;
  /** A size priced by the dish's own row for this shop. */
  from_dish_entry?: boolean;
  item_wholesale_price_laar: number | null;
};

export type TradeAccountPayload = {
  customer_id?: number;
  shop_name?: string;
  contact_name?: string | null;
  contact_phone?: string | null;
  settlement_mode?: TradeSettlementMode;
  billing_cycle?: TradeBillingCycle;
  payment_terms_days?: number | null;
  missing_policy?: TradeMissingPolicy;
  default_discount_bp?: number | null;
  delivery_days?: string[] | null;
  is_active?: boolean;
  notes?: string | null;
  /** On create only: a shop with no customer record yet gets one from its phone. */
  new_customer_phone?: string;
  /** Approves credit up to this limit, on create or later (needs customers.credit.manage). */
  credit_limit_mvr?: number;
};

export async function fetchTradeAccounts(params?: {
  search?: string;
  active?: boolean;
  page?: number;
}): Promise<{ data: TradeAccount[]; meta: { current_page: number; last_page: number; total: number } }> {
  const qs = new URLSearchParams();
  if (params?.search) qs.set('search', params.search);
  if (params?.active !== undefined) qs.set('active', params.active ? '1' : '0');
  if (params?.page) qs.set('page', String(params.page));
  const suffix = qs.toString() ? `?${qs}` : '';
  return req(`/admin/trade-accounts${suffix}`);
}

export async function fetchTradeAccount(id: number): Promise<{ trade_account: TradeAccount }> {
  return req(`/admin/trade-accounts/${id}`);
}

export async function createTradeAccount(data: TradeAccountPayload): Promise<{ trade_account: TradeAccount }> {
  return req('/admin/trade-accounts', { method: 'POST', body: JSON.stringify(data) });
}

export async function updateTradeAccount(
  id: number,
  data: TradeAccountPayload,
): Promise<{ trade_account: TradeAccount }> {
  return req(`/admin/trade-accounts/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
}

/**
 * Refused with `needs_force` while the shop owes money or holds stock
 * (wholesale audit, 2026-09-26); `force` closes it anyway.
 */
export async function deactivateTradeAccount(id: number, force = false): Promise<{ trade_account: TradeAccount }> {
  return req(`/admin/trade-accounts/${id}/deactivate`, { method: 'POST', body: JSON.stringify({ force }) });
}

export async function fetchTradePrices(accountId: number): Promise<{ data: TradePriceEntry[] }> {
  return req(`/admin/trade-accounts/${accountId}/prices`);
}

export async function fetchResolvedTradePrices(
  accountId: number,
): Promise<{ data: ResolvedTradePriceRow[] }> {
  return req(`/admin/trade-accounts/${accountId}/resolved-prices`);
}

export async function createTradePrice(
  accountId: number,
  data: { item_id: number; variant_id?: number | null; price_laar?: number; commission_bp?: number; commission_laar?: number; is_active?: boolean },
): Promise<{ price_entry: TradePriceEntry }> {
  return req(`/admin/trade-accounts/${accountId}/prices`, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateTradePrice(
  accountId: number,
  entryId: number,
  data: { price_laar?: number; is_active?: boolean },
): Promise<{ price_entry: TradePriceEntry }> {
  return req(`/admin/trade-accounts/${accountId}/prices/${entryId}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

export async function deleteTradePrice(accountId: number, entryId: number): Promise<{ ok: boolean }> {
  return req(`/admin/trade-accounts/${accountId}/prices/${entryId}`, { method: 'DELETE' });
}

export async function previewTradePrice(
  accountId: number,
  itemId: number,
  variantId?: number | null,
): Promise<{
  found: boolean;
  price_laar: number | null;
  price_mvr: string | null;
  source: TradePriceSource;
}> {
  const qs = new URLSearchParams({ item_id: String(itemId) });
  if (variantId != null) qs.set('variant_id', String(variantId));
  return req(`/admin/trade-accounts/${accountId}/price-preview?${qs}`);
}
