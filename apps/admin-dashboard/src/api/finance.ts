import { BASE, req, requestBlob } from './client';
import type { InventoryItem } from './operations';

// ── Invoices ──────────────────────────────────────────────────────────────────

export type InvoiceItem = {
  id: number;
  description: string;
  quantity: number;
  unit: string | null;
  unit_price: number;
  total: number;
  tax_rate_bp: number;
  item: { id: number; name: string } | null;
  inventory_item: { id: number; name: string } | null;
};

export type Invoice = {
  id: number;
  invoice_number: string;
  type: 'sale' | 'purchase' | 'credit_note';
  status: 'draft' | 'sent' | 'paid' | 'overdue' | 'cancelled' | 'void';
  recipient_name: string | null;
  recipient_phone: string | null;
  subtotal: number;
  tax_amount: number;
  discount_amount: number;
  total: number;
  tax_rate_bp: number;
  issue_date: string;
  due_date: string | null;
  paid_at: string | null;
  payment_method: string | null;
  notes: string | null;
  is_tax_invoice?: boolean;
  po_number?: string | null;
  has_po_file?: boolean;
  deliver_to?: string | null;
  delivery_date?: string | null;
  customer_tin?: string | null;
  credit_note_reason?: string | null;
  customer: { id: number; name: string; phone: string } | null;
  supplier: { id: number; name: string } | null;
  order_id: number | null;
  order?: { id: number; order_number: string } | null;
  purchase_id: number | null;
  purchase?: { id: number; purchase_number: string } | null;
  created_by: string | null;
  items: InvoiceItem[];
  created_at: string;
};

export interface CreditNote {
  id: number;
  invoice_number: string;
  total: number;
  status: string;
  created_at: string;
}

export async function getInvoices(params: { type?: string; status?: string; from?: string; to?: string; page?: number; per_page?: number; search?: string } = {}): Promise<{ data: Invoice[]; meta: { total: number; current_page: number; last_page: number } }> {
  const q = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => v !== undefined && q.set(k, String(v)));
  return req(`/invoices?${q}`);
}

export async function getInvoice(id: number): Promise<{ invoice: Invoice }> {
  return req(`/invoices/${id}`);
}

export async function markInvoiceSent(id: number): Promise<{ invoice: Invoice }> {
  return req(`/invoices/${id}/mark-sent`, { method: 'POST' });
}

export async function markInvoicePaid(id: number, method: string, reference?: string): Promise<{ invoice: Invoice }> {
  return req(`/invoices/${id}/mark-paid`, { method: 'POST', body: JSON.stringify({ payment_method: method, payment_reference: reference }) });
}

export async function voidInvoice(id: number): Promise<{ invoice: Invoice }> {
  return req(`/invoices/${id}/void`, { method: 'POST' });
}

export async function sendInvoiceToCustomer(id: number, phone: string): Promise<{ invoice: Invoice; link: string }> {
  return req(`/invoices/${id}/send`, { method: 'POST', body: JSON.stringify({ phone }) });
}

export async function updateInvoice(id: number, data: Partial<{
  recipient_name: string;
  recipient_phone: string;
  due_date: string | null;
  notes: string | null;
  items: { description: string; quantity: number; unit_price: number; tax_rate_bp?: number }[];
}>): Promise<{ invoice: Invoice }> {
  return req(`/invoices/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
}

export async function createCreditNote(invoiceId: number, data: {
  reason: string;
  amount: number;
  items?: { description: string; quantity: number; unit_price: number }[];
}): Promise<{ credit_note: CreditNote }> {
  return req(`/invoices/${invoiceId}/credit-note`, { method: 'POST', body: JSON.stringify(data) });
}

export async function generateInvoicePdf(id: number): Promise<Blob> {
  return requestBlob(`/invoices/${id}/pdf`, {
    headers: { Accept: 'application/pdf' },
  });
}

export async function createInvoiceFromOrder(orderId: number): Promise<{ invoice: Invoice }> {
  return req(`/invoices/from-order/${orderId}`, { method: 'POST' });
}

export async function createInvoiceFromPurchase(purchaseId: number): Promise<{ invoice: Invoice }> {
  return req(`/invoices/from-purchase/${purchaseId}`, { method: 'POST' });
}

export async function pushInvoiceToXero(id: number): Promise<{ message: string }> {
  return req(`/xero/invoices/${id}/push`, { method: 'POST' });
}

export interface ManualInvoiceLineItem {
  description: string;
  quantity: number;
  unit_price: number;
  unit?: string;
  tax_rate_bp?: number;
}

export async function createInvoice(data: {
  type: 'sale' | 'purchase' | 'credit_note';
  recipient_name?: string;
  recipient_phone?: string;
  recipient_email?: string;
  recipient_address?: string;
  issue_date: string;
  due_date?: string;
  tax_rate_bp?: number;
  notes?: string;
  terms?: string;
  is_tax_invoice?: boolean;
  customer_tin?: string;
  /** From a customer's purchase order. */
  po_number?: string;
  po_file?: string;
  deliver_to?: string;
  delivery_date?: string;
  items: ManualInvoiceLineItem[];
}): Promise<{ invoice: Invoice }> {
  return req('/invoices', { method: 'POST', body: JSON.stringify(data) });
}

/** Keep a customer's PO file (PDF or a photo); the path goes on the invoice made from it. */
export async function uploadInvoicePoFile(file: File): Promise<{ path: string }> {
  const body = new FormData();
  body.append('file', file);
  return req('/invoices/po-file', { method: 'POST', body });
}

export type PoInvoicedBefore = { id: number; invoice_number: string; issue_date: string | null; total: number; status: string };

/** Invoices already made for this PO number. */
export async function checkInvoicePo(poNumber: string): Promise<{ invoices: PoInvoicedBefore[] }> {
  return req(`/invoices/po-check?po_number=${encodeURIComponent(poNumber)}`);
}

export async function downloadInvoicePoFile(id: number): Promise<Blob> {
  return requestBlob(`/invoices/${id}/po-file`, {});
}

// ── Expenses ──────────────────────────────────────────────────────────────────

export type ExpenseCategory = {
  id: number;
  name: string;
  icon: string;
  slug: string;
  monthly_budget_laar?: number | null;
  spent_this_month_laar?: number;
  budget_pct?: number | null;
  over_budget?: boolean;
  near_budget?: boolean;
};

export type Expense = {
  id: number;
  expense_number: string;
  description: string;
  amount: number;
  tax_amount: number;
  total: number;
  payment_method: string | null;
  reference_number: string | null;
  expense_date: string;
  status: 'pending' | 'approved' | 'rejected';
  is_recurring: boolean;
  recurrence_interval: string | null;
  next_recurrence_date: string | null;
  receipt_path: string | null;
  notes: string | null;
  supplier_tin?: string | null;
  supplier_invoice_no?: string | null;
  supplier_invoice_date?: string | null;
  amount_excluding_gst_laar?: number | null;
  gst_rate_bp?: number | null;
  gst_laar?: number | null;
  is_input_tax_claimable?: boolean;
  revenue_or_capital?: 'revenue' | 'capital' | null;
  category: { id: number; name: string; icon: string } | null;
  supplier: { id: number; name: string } | null;
  purchase_id?: number | null;
  purchase?: { id: number; purchase_number: string; total?: number } | null;
  logged_by: string | null;
  payment_id?: number | null;
  is_auto?: boolean;
  created_at: string;
};

export async function getExpenses(params: {
  category_id?: number; from?: string; to?: string; status?: string; page?: number; search?: string;
} = {}): Promise<{ data: Expense[]; meta: { total: number; current_page: number; last_page: number }; total_amount: number }> {
  const q = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => v !== undefined && q.set(k, String(v)));
  return req(`/expenses?${q}`);
}

export async function getExpenseCategories(): Promise<{ categories: ExpenseCategory[] }> {
  return req('/expenses/categories');
}

export async function updateExpenseCategoryBudget(
  id: number,
  monthly_budget_laar: number | null,
): Promise<{ category: ExpenseCategory }> {
  return req(`/expenses/categories/${id}/budget`, {
    method: 'PATCH',
    body: JSON.stringify({ monthly_budget_laar }),
  });
}

export async function storeExpense(data: Record<string, unknown>): Promise<{ expense: Expense }> {
  return req('/expenses', { method: 'POST', body: JSON.stringify(data) });
}

export async function updateExpense(id: number, data: Record<string, unknown>): Promise<{ expense: Expense }> {
  return req(`/expenses/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
}

export async function deleteExpense(id: number): Promise<void> {
  return req(`/expenses/${id}`, { method: 'DELETE' });
}

export async function getExpense(id: number): Promise<{ expense: Expense }> {
  return req(`/expenses/${id}`);
}

export async function getExpenseSummary(from: string, to: string): Promise<{ total: number; by_category: { category: string; icon: string; total: number; count: number; pct: number }[] }> {
  return req(`/expenses/summary?from=${from}&to=${to}`);
}

export type PurchaseAutoExpenseSettings = {
  auto_expense_non_stock_purchases: boolean;
};

export async function getPurchaseAutoExpenseSettings(): Promise<{ settings: PurchaseAutoExpenseSettings }> {
  return req('/expenses/settings/purchase-auto');
}

export async function updatePurchaseAutoExpenseSettings(
  data: Partial<PurchaseAutoExpenseSettings>,
): Promise<{ settings: PurchaseAutoExpenseSettings; message: string }> {
  return req('/expenses/settings/purchase-auto', { method: 'PATCH', body: JSON.stringify(data) });
}

export async function uploadExpenseReceipt(id: number, file: File): Promise<{ expense: Expense }> {
  const form = new FormData();
  form.append('receipt', file);
  return req(`/expenses/${id}/receipt`, { method: 'POST', body: form });
}

export async function approveExpense(id: number): Promise<{ expense: Expense }> {
  return req(`/expenses/${id}/approve`, { method: 'POST' });
}

export async function pushExpenseToXero(id: number): Promise<{ message: string }> {
  return req(`/xero/expenses/${id}/push`, { method: 'POST' });
}

// ── P&L / Cash Flow / Daily Summary ──────────────────────────────────────────

export type PnLReport = {
  from: string; to: string;
  revenue: {
    gross: number;
    tax: number;
    refunds?: number;
    /** The GST inside those refunds; already out of the tax line's MIRA figure. */
    refund_tax?: number;
    discounts?: number;
    net: number;
    orders: number;
    wholesale?: number;
    wholesale_tax?: number;
    combined_net?: number;
  };
  cogs: number;
  wholesale_cogs?: number;
  wholesale_waste_cost?: number;
  wholesale?: {
    invoices_count: number;
    revenue_laar: number;
    revenue: number;
    cogs_laar: number;
    cogs: number;
  };
  gross_profit: number;
  gross_margin_pct: number;
  expenses: { total: number; by_category: { category: string; icon: string; total: number }[] };
  waste_cost: number;
  /** Shop credit written off in the period; subtracted from operating profit. */
  bad_debts?: number;
  payment_processing_fees?: number;
  payment_commission?: PaymentCommissionSummary;
  operating_profit: number;
  net_profit_margin_pct: number;
};

export interface MonthlySheetMonth {
  month: string;
  label: string;
  days_covered: number;
  is_current: boolean;
  income: {
    takings_incl_gst: number;
    gst_for_mira: number;
    refunds: number;
    wholesale_net: number;
    orders: number;
    total: number;
  };
  ingredients: number;
  /** GST on this month's purchases that comes back from MIRA — already left out of `ingredients`. */
  gst_back_on_purchases: number;
  /** GST that could come back once the tax invoice is on the order. Still counted as cost. */
  gst_blocked_on_purchases: number;
  expenses: { total: number; by_category: { category: string; icon?: string | null; total: number }[] };
  waste_info: number;
  profit: number;
  stock_change: { opening_value: number; closing_value: number; change: number } | null;
  profit_by_usage: number | null;
}

export interface MonthlySheet extends MonthlySheetMonth {
  previous: MonthlySheetMonth;
}

/** One month the owner's way: income, ingredients, expenses, profit. */
export async function getMonthlySheet(month: string): Promise<MonthlySheet> {
  return req(`/reports/finance/monthly-sheet?month=${encodeURIComponent(month)}`);
}

export async function getProfitAndLoss(from: string, to: string): Promise<PnLReport> {
  return req(`/reports/finance/profit-and-loss?from=${from}&to=${to}`);
}

export type BreakEvenSeed = {
  from: string;
  to: string;
  days_in_window: number;
  revenue_ex_gst: number;
  variable_cost: number;
  fixed_cost: number;
  contribution_margin_ratio: number;
  fixed_cost_monthly: number;
  fixed_cost_lines: { key: string; label: string; monthly: number }[];
  avg_daily_revenue_ex_gst: number;
  break_even_revenue_monthly: number | null;
  break_even_revenue_daily: number | null;
  currently_covers: boolean | null;
  components: {
    retail_revenue_ex_gst: number;
    wholesale_revenue_ex_gst: number;
    purchase_cogs_ex_gst: number;
    wholesale_cogs: number;
    operating_expenses: number;
    waste: number;
    refunds: number;
  };
};

export async function getBreakEvenSeed(from: string, to: string): Promise<BreakEvenSeed> {
  return req(`/reports/finance/break-even?from=${from}&to=${to}`);
}

export async function getCashFlow(from: string, to: string): Promise<{
  total_inflow: number;
  total_wholesale_inflow?: number;
  total_outflow: number;
  net_cash_flow: number;
  days: {
    date: string;
    inflow: number;
    wholesale_inflow?: number;
    outflow: number;
    net: number;
    running_balance: number;
  }[];
}> {
  return req(`/reports/finance/cash-flow?from=${from}&to=${to}`);
}

export type DailySummaryForeignCurrency = {
  shift_id: number;
  user_id: number | null;
  variance: number;
  currency: string;
  denomination: number;
  count: number;
  accepted_mvr: number;
};

export async function getDailySummary(date: string): Promise<{
  date: string;
  revenue: number;
  refunds?: number;
  discounts?: number;
  tax: number;
  orders: number;
  avg_order: number;
  expenses: number;
  purchases: number;
  waste_cost: number;
  wholesale_revenue?: number;
  wholesale_cogs?: number;
  wholesale_waste_cost?: number;
  payment_processing_fees?: number;
  payment_commission?: PaymentCommissionSummary;
  net_profit: number;
  foreign_currency_held?: DailySummaryForeignCurrency[];
  by_type: { type: string; count: number; revenue: number }[];
  top_items: { name: string; qty: number; revenue: number }[];
  wholesale_top_items?: { item_name: string; quantity: number; total: number; channel: string }[];
}> {
  return req(`/reports/finance/daily-summary?date=${date}`);
}

export type SpendHubReport = {
  from: string;
  to: string;
  note: string;
  totals: {
    purchases: number;
    expenses_approved: number;
    expenses_pending: number;
    expenses_rejected: number;
    waste_cost: number;
    waste_count: number;
    combined_outflow: number;
    total_with_waste: number;
    po_count: number;
    expenses_linked_to_po: number;
  };
  purchases: {
    by_supplier: { supplier_id: number | null; supplier_name: string; po_count: number; total: number }[];
    top_items: { inventory_item_id: number | null; item_name: string; unit: string; qty: number; spend: number }[];
  };
  expenses: {
    by_category: { category: string; icon: string | null; total: number; count: number }[];
    by_status: { approved: number; pending: number; rejected: number };
  };
  waste: {
    by_reason: { reason: string; count: number; total: number }[];
  };
  daily: {
    date: string;
    purchases: number;
    expenses: number;
    waste: number;
    total: number;
    total_with_waste: number;
  }[];
};

export async function getSpendHub(from: string, to: string): Promise<SpendHubReport> {
  return req(`/reports/finance/spend-hub?from=${from}&to=${to}`);
}

// ── Reports ───────────────────────────────────────────────────────────────────

export type PaymentCommissionChannel = {
  channel: string;
  label: string;
  gross: number;
  commission: number;
  net: number;
  rate_bp: number;
  rate_percent: number;
};

export type PaymentCommissionSummary = {
  enabled: boolean;
  rates: { pos_card_rate_bp: number; online_gateway_rate_bp: number };
  totals: { gross_commissionable: number; commission_total: number; net_settlement: number };
  by_channel: PaymentCommissionChannel[];
  by_method: { method: string; method_label?: string; channel: string; gross: number; commission: number; net: number }[];
};

export type SalesSummary = {
  total_revenue: number;
  order_count: number;
  average_order_value: number;
  period: string;
  service_charge_total?: number;
  delivery_fee_total?: number;
  payments?: Record<string, number>;
  payment_commission?: PaymentCommissionSummary;
  /** FIX 7 — total of tenders that actually moved money. */
  collected_laar?: number;
  collected?: number;
  /** FIX 7 — total of house_account tenders (a receivable, not real cash). */
  on_credit_laar?: number;
  on_credit?: number;
  /** Stage F — wholesale channel (sibling to retail; not merged into total_revenue). */
  wholesale_revenue?: number;
  wholesale_invoices?: number;
};

export async function fetchSalesSummary(params?: {
  from?: string;
  to?: string;
  user_id?: number;
  shift_id?: number;
  device_id?: number;
}): Promise<SalesSummary> {
  const qs = new URLSearchParams();
  if (params?.from) qs.set('from', params.from);
  if (params?.to) qs.set('to', params.to);
  if (params?.user_id) qs.set('user_id', String(params.user_id));
  if (params?.shift_id) qs.set('shift_id', String(params.shift_id));
  if (params?.device_id) qs.set('device_id', String(params.device_id));
  const res = await req<{
    from: string;
    to: string;
    totals: { orders_count: number; total: number; subtotal: number; service_charge_total?: number; delivery_fee_total?: number };
    payments: Record<string, number>;
    payment_commission?: PaymentCommissionSummary;
    wholesale?: { revenue?: number; invoices_count?: number };
  }>(`/reports/sales-summary?${qs}`);
  const order_count = res.totals?.orders_count ?? 0;
  const total_revenue = res.totals?.total ?? 0;
  return {
    total_revenue,
    order_count,
    average_order_value: order_count > 0 ? total_revenue / order_count : 0,
    period: `${res.from} – ${res.to}`,
    service_charge_total: res.totals?.service_charge_total ?? 0,
    delivery_fee_total: res.totals?.delivery_fee_total ?? 0,
    payments: res.payments,
    payment_commission: res.payment_commission,
    wholesale_revenue: res.wholesale?.revenue ?? 0,
    wholesale_invoices: res.wholesale?.invoices_count ?? 0,
  };
}

export interface SalesBreakdown {
  from: string;
  to: string;
  by_category: { category: string; revenue: number; orders: number }[];
  by_type: { type: string; revenue: number; orders: number }[];
  by_hour: { hour: number; revenue: number; orders: number }[];
  /** Each size is its own product (2026-10-07): "Water (Small)"; `key` is unique per product. */
  top_items: { id: number; key?: string; variant_id?: number | null; name: string; qty: number; revenue: number }[];
  wholesale_items?: { item_id: number | null; key?: string; variant_id?: number | null; item_name: string; quantity: number; total: number; channel: string }[];
}

export async function getSalesBreakdown(params: { from: string; to: string }): Promise<SalesBreakdown> {
  const qs = new URLSearchParams(params);
  return req(`/reports/sales-breakdown?${qs}`);
}

export interface XReport {
  from: string;
  to: string;
  totals: {
    orders_count: number;
    subtotal: number;
    tax_amount: number;
    discount_amount: number;
    service_charge_total: number;
    total: number;
  };
  payments: Record<string, number>;
  refunds?: number;
  payment_commission?: PaymentCommissionSummary;
  /** FIX 7 — total of tenders that actually moved money (all methods except house_account). */
  collected_laar?: number;
  collected?: number;
  /** FIX 7 — total of house_account tenders (a receivable, not real cash). */
  on_credit_laar?: number;
  on_credit?: number;
  /** FIX 4 — cash-in movements tagged as credit_repayment, for the same window. */
  credit_repayments_cash_laar?: number;
  credit_repayments_cash?: number;
}

export async function getXReport(): Promise<XReport> {
  return req('/reports/x-report');
}

export interface ZReport extends XReport {
  shift_id: number | null;
  closed_at: string | null;
}

export async function getZReport(params?: { from: string; to: string }): Promise<ZReport> {
  const qs = params ? `?${new URLSearchParams(params)}` : '';
  return req(`/reports/z-report${qs}`);
}

export interface InventoryValuation {
  total_value: number;
  total_quantity: number;
  negative_stock_count: number;
  negative_stock_value: number;
  items: { id: number; name: string; unit: string; quantity: number; cost_per_unit: number; total_value: number }[];
}

export async function getInventoryValuation(): Promise<InventoryValuation> {
  const res = await req<{
    value: number | string;
    quantity: number | string;
    negative_stock_count?: number;
    negative_stock_value?: number | string;
    items?: InventoryValuation['items'];
  }>('/reports/inventory-valuation');
  return {
    total_value: Number(res.value ?? 0),
    total_quantity: Number(res.quantity ?? 0),
    negative_stock_count: Number(res.negative_stock_count ?? 0),
    negative_stock_value: Number(res.negative_stock_value ?? 0),
    items: (res.items ?? []).map((i) => ({
      id: i.id,
      name: i.name,
      unit: i.unit,
      quantity: Number(i.quantity ?? 0),
      cost_per_unit: Number(i.cost_per_unit ?? 0),
      total_value: Number(i.total_value ?? 0),
    })),
  };
}

export type SpendByItemRow = {
  inventory_item_id: number;
  item_name: string;
  unit: string | null;
  qty_received: number;
  total_spend: number;
  avg_unit_cost: number;
  last_unit_cost: number;
  last_supplier: string | null;
  cheapest_unit_cost: number | null;
  cheapest_supplier: string | null;
  receipts_count: number;
};

export type SpendByItemReport = {
  from: string;
  to: string;
  totals: { items_count: number; qty_received: number; total_spend: number };
  rows: SpendByItemRow[];
};

export async function getSpendByItem(params: { from: string; to: string }): Promise<SpendByItemReport> {
  const qs = new URLSearchParams({ from: params.from, to: params.to });
  const res = await req<SpendByItemReport>(`/reports/spend-by-item?${qs}`);
  return {
    from: res.from,
    to: res.to,
    totals: {
      items_count: Number(res.totals?.items_count ?? 0),
      qty_received: Number(res.totals?.qty_received ?? 0),
      total_spend: Number(res.totals?.total_spend ?? 0),
    },
    rows: (res.rows ?? []).map((r) => ({
      inventory_item_id: r.inventory_item_id,
      item_name: r.item_name,
      unit: r.unit,
      qty_received: Number(r.qty_received ?? 0),
      total_spend: Number(r.total_spend ?? 0),
      avg_unit_cost: Number(r.avg_unit_cost ?? 0),
      last_unit_cost: Number(r.last_unit_cost ?? 0),
      last_supplier: r.last_supplier,
      cheapest_unit_cost: r.cheapest_unit_cost == null ? null : Number(r.cheapest_unit_cost),
      cheapest_supplier: r.cheapest_supplier,
      receipts_count: Number(r.receipts_count ?? 0),
    })),
  };
}

export interface TaxReport {
  from: string;
  to: string;
  total_tax_collected: number;
  by_rate: { rate_bp: number; rate_pct: number; net_sales: number; tax_amount: number }[];
}

export async function getTaxReport(params: { from: string; to: string }): Promise<TaxReport> {
  const qs = new URLSearchParams(params);
  return req(`/reports/finance/tax?${qs}`);
}

// ── AP/AR — backend returns a flat invoice list with a per-row supplier/
// customer object. The admin UI was written against an older grouped
// shape (`{ supplier_id, outstanding_amount, invoices: [...] }` per row).
// Group client-side so the page renders without a backend rewrite.

interface BackendAPItem {
  id: number;
  invoice_number: string;
  total: number | string;
  due_date: string | null;
  days_overdue: number;
  status: string;
  supplier: { id: number; name: string; phone: string | null } | null;
  purchase: { id: number; number: string } | null;
}

interface BackendARItem {
  id: number;
  invoice_number: string;
  total: number | string;
  due_date: string | null;
  days_overdue: number;
  status: string;
  customer: { id: number; name: string; phone: string | null } | null;
}

export interface AccountsPayable {
  supplier_id: number;
  supplier_name: string;
  outstanding_amount: number;
  invoices: { id: number; invoice_number: string; amount: number; due_date: string | null }[];
}

export async function getAccountsPayable(): Promise<{ data: AccountsPayable[]; total: number; overdue_count: number }> {
  const res = await req<{
    total_outstanding: number | string;
    overdue_count: number;
    items: BackendAPItem[];
  }>('/reports/finance/accounts-payable');

  const groups = new Map<string, AccountsPayable>();
  for (const inv of res.items ?? []) {
    const sid = inv.supplier?.id ?? 0;
    const sname = inv.supplier?.name ?? 'Unknown supplier';
    const key = `${sid}:${sname}`;
    const amount = Number(inv.total ?? 0);
    if (!groups.has(key)) {
      groups.set(key, { supplier_id: sid, supplier_name: sname, outstanding_amount: 0, invoices: [] });
    }
    const g = groups.get(key)!;
    g.outstanding_amount += amount;
    g.invoices.push({ id: inv.id, invoice_number: inv.invoice_number, amount, due_date: inv.due_date });
  }
  return {
    data: Array.from(groups.values()).sort((a, b) => b.outstanding_amount - a.outstanding_amount),
    total: Number(res.total_outstanding ?? 0),
    overdue_count: res.overdue_count ?? 0,
  };
}

export interface AccountsReceivable {
  customer_id: number | null;
  customer_name: string | null;
  outstanding_amount: number;
  invoices: { id: number; invoice_number: string; amount: number; due_date: string | null }[];
}

export async function getAccountsReceivable(): Promise<{ data: AccountsReceivable[]; total: number; overdue_count: number }> {
  const res = await req<{
    total_outstanding: number | string;
    overdue_count: number;
    items: BackendARItem[];
  }>('/reports/finance/accounts-receivable');

  const groups = new Map<string, AccountsReceivable>();
  for (const inv of res.items ?? []) {
    const cid = inv.customer?.id ?? null;
    const cname = inv.customer?.name ?? null;
    const key = `${cid ?? 'walkin'}:${cname ?? 'Walk-in / Unassigned'}`;
    const amount = Number(inv.total ?? 0);
    if (!groups.has(key)) {
      groups.set(key, { customer_id: cid, customer_name: cname, outstanding_amount: 0, invoices: [] });
    }
    const g = groups.get(key)!;
    g.outstanding_amount += amount;
    g.invoices.push({ id: inv.id, invoice_number: inv.invoice_number, amount, due_date: inv.due_date });
  }
  return {
    data: Array.from(groups.values()).sort((a, b) => b.outstanding_amount - a.outstanding_amount),
    total: Number(res.total_outstanding ?? 0),
    overdue_count: res.overdue_count ?? 0,
  };
}

// ── Purchase Orders ───────────────────────────────────────────────────────────

export interface Purchase {
  id: number;
  purchase_number: string;
  supplier_id: number;
  supplier?: { id: number; name: string; tin?: string | null } | null;
  /** Typed shop, for a purchase from somewhere with no supplier record. */
  supplier_name_text?: string | null;
  status: string;
  total: number;
  subtotal?: number;
  purchase_date?: string;
  expected_delivery?: string;
  expected_delivery_date?: string;
  actual_delivery_date?: string | null;
  approved_at?: string | null;
  notes?: string;
  supplier_tin?: string | null;
  supplier_invoice_no?: string | null;
  supplier_invoice_date?: string | null;
  amount_excluding_gst_laar?: number | null;
  gst_rate_bp?: number | null;
  gst_laar?: number | null;
  is_tax_invoice_received?: boolean;
  is_input_tax_claimable?: boolean;
  /** Why the GST on this order cannot be claimed yet, when it cannot. */
  claim_block_reason?: string | null;
  revenue_or_capital?: 'revenue' | 'capital' | null;
  /** Money out against this order (owner, 2026-09-21). */
  paid_amount?: number;
  paid_at?: string | null;
  payment_method?: string | null;
  payment_ref?: string | null;
  /** total − paid, never below zero; 0 for a draft or cancelled order. */
  owed?: number;
  payment_status?: 'none' | 'unpaid' | 'partial' | 'paid';
  created_at: string;
  items?: {
    id: number;
    quantity: number;
    received_quantity: number;
    receive_status: string;
    unit_cost: number;
    /** GST on this line: rate (800 = 8%) and the amount inside the typed price. */
    gst_rate_bp?: number | null;
    gst_laar?: number;
    /** What was on the box: "2 Case" of 210 each, kept as it was typed. */
    pack_name?: string | null;
    pack_size?: number | null;
    pack_quantity?: number | null;
    /** A charge, not stock: the line's own words when it has no inventory item. */
    description?: string | null;
    brand?: string | null;
    inventory_item_id?: number | null;
    inventory_item: { id: number; name: string; unit?: string | null; barcode?: string | null; sku?: string | null } | null;
  }[];
  /*
   * What may still be done to this order, decided server-side. The status
   * alone is not enough — an "ordered" PO with one crate already in is not
   * editable, and only the lines know that. The reasons are here so a missing
   * button can say why rather than just be missing.
   */
  can_edit?: boolean;
  can_cancel?: boolean;
  can_delete?: boolean;
  can_undo_receipt?: boolean;
  edit_blocked_reason?: string | null;
  cancel_blocked_reason?: string | null;
  delete_blocked_reason?: string | null;
  undo_receipt_blocked_reason?: string | null;
}

export async function fetchPurchases(params?: {
  status?: string; page?: number; search?: string;
  /** The supplier page (owner, 2026-09-20): one shop's orders, in a date window. */
  supplier_id?: number; from?: string; to?: string;
}): Promise<{
  purchases: { data: Purchase[]; current_page: number; last_page: number; total: number };
}> {
  const qs = new URLSearchParams();
  if (params?.status) qs.set('status', params.status);
  if (params?.page) qs.set('page', String(params.page));
  if (params?.search) qs.set('search', params.search);
  if (params?.supplier_id) qs.set('supplier_id', String(params.supplier_id));
  if (params?.from) qs.set('from', params.from);
  if (params?.to) qs.set('to', params.to);
  const query = qs.toString() ? `?${qs}` : '';
  return req(`/purchases${query}`);
}

export async function approvePurchase(id: number): Promise<void> {
  await req(`/purchases/${id}/approve`, { method: 'POST' });
}

export async function rejectPurchase(id: number, reason: string): Promise<void> {
  await req(`/purchases/${id}/reject`, { method: 'POST', body: JSON.stringify({ reason }) });
}

export async function getPurchase(id: number): Promise<{ purchase: Purchase }> {
  return req(`/purchases/${id}`);
}

export async function updatePurchase(id: number, data: Record<string, unknown>): Promise<{ purchase: Purchase }> {
  return req(`/purchases/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
}

/** One line of an order being edited. Quantity and cost are per pack when one is named. */
export interface PurchaseLineEdit {
  /** Absent on a charge that is not stock, which sends `charge` and `name` instead. */
  inventory_item_id?: number;
  charge?: boolean;
  name?: string;
  quantity: number;
  unit_cost: number;
  purchase_unit_id?: number | null;
  /** A unit name instead of a pack: kg against an item counted in g, converted through Inventory → Unit Conversions. */
  unit?: string;
  brand?: string | null;
  /** 800 = 8% GST inside the price, 0 = none. Omit for the item's default. */
  gst_rate_bp?: number;
}

/**
 * Replace an order's lines. Refused once anything has been received — those
 * lines have already produced stock movements and price history.
 */
/** The header fields an unreceived order can change alongside its lines. */
export interface PurchaseHeaderEdit {
  purchase_date?: string;
  expected_delivery_date?: string | null;
  notes?: string | null;
  /** A shop name; the server matches it to a supplier or makes one. */
  supplier_name_text?: string;
}

export async function updatePurchaseLines(
  id: number,
  items: PurchaseLineEdit[],
  header: PurchaseHeaderEdit = {},
): Promise<{ purchase: Purchase }> {
  return req(`/purchases/${id}`, { method: 'PATCH', body: JSON.stringify({ ...header, items }) });
}

/** Call off an order. Short-closes a part-delivered one; never touches stock. */
export async function cancelPurchase(id: number, reason?: string): Promise<{ purchase: Purchase }> {
  return req(`/purchases/${id}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) });
}

/**
 * Put a delivery back: stock off the shelf, price points and input GST
 * removed, order back to `ordered` where it can be edited, cancelled or
 * deleted. Returns anything it could not put right — an item already used
 * goes negative, and a filed GST period keeps its input tax.
 */
export async function undoPurchaseReceipt(
  id: number,
  reason: string,
): Promise<{ purchase: Purchase; warnings: string[] }> {
  return req(`/purchases/${id}/undo-receipt`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

/** Take it off the list. Soft, so the trail survives; drafts and cancelled only. */
export async function deletePurchase(id: number): Promise<{ message: string }> {
  return req(`/purchases/${id}`, { method: 'DELETE' });
}

export async function receivePurchase(id: number, data: {
  items: { purchase_item_id: number; received_quantity: number }[];
  notes?: string;
}): Promise<void> {
  await req(`/purchases/${id}/receive`, { method: 'POST', body: JSON.stringify(data) });
}

export async function createPurchaseFromSuggest(data: {
  supplier_id: number;
  items: { inventory_item_id: number; quantity: number; unit_cost: number }[];
  expected_delivery_date?: string;
  /** Used when expected_delivery_date is omitted; default lead for items without lead_days. */
  default_lead_days?: number;
  notes?: string;
  /** When true, dismisses open reorder alerts for the PO line items. */
  resolve_reorder_alerts?: boolean;
}): Promise<{ purchase: Purchase; resolved_alerts?: number }> {
  return req('/purchases/from-suggest', { method: 'POST', body: JSON.stringify(data) });
}

export async function createPurchase(data: {
  /** A supplier on file. Omit it and name the shop instead. */
  supplier_id?: number;
  /**
   * Who sold it, as a name. The server finds that supplier or creates it, so
   * the shop on the corner ends up comparable on price like everyone else.
   */
  supplier_name_text?: string;
  purchase_date: string;
  notes?: string;
  /**
   * With `purchase_unit_id`, `quantity` counts packs and `unit_cost` is the
   * price of one pack: one case of eggs at MVR 415. The server converts to the
   * item's own unit, so stock lands as 210 eggs at MVR 1.976190 each. Without
   * it, both are already in the item's unit.
   */
  items: {
    /** Absent on a charge that is not stock (a bag, delivery), which sends `charge` and its name. */
    inventory_item_id?: number;
    charge?: boolean;
    name: string;
    quantity: number;
    unit_cost: number;
    purchase_unit_id?: number;
    /** A unit name instead of a pack, converted through Inventory → Unit Conversions. */
    unit?: string;
    /**
     * Which brand this purchase was. Recorded against the line and carried
     * into price history, so brands can be compared on price without the
     * stock count being split between them.
     */
    brand?: string;
    /** Read from a bill: what the bill called this line, remembered for the next bill. */
    bill_name?: string;
  }[];
  /**
   * Paid when it was bought: in full, part (`paid_amount`) or not yet.
   * Omitted is not yet, so the order shows as owed until a payment is recorded.
   */
  paid?: 'full' | 'part' | 'none';
  paid_amount?: number;
  paid_method?: 'cash' | 'transfer' | 'other';
  /** The bill this order was read from (Read bills): its file becomes the receipt. */
  bill_id?: number;
  supplier_invoice_no?: string;
}): Promise<{ purchase: Purchase }> {
  return req('/purchases', { method: 'POST', body: JSON.stringify(data) });
}

/**
 * One thing a shop usually sells us, with what was bought last time so a tap
 * can fill a purchase line. Owner, 2026-09-14: "when shop is selected, its
 * most frequent item appears for easier selection."
 */
export type SupplierFrequentItem = {
  item: InventoryItem;
  /** How many of this shop's orders it was on. */
  orders: number;
  last_purchase_date: string | null;
  last_brand: string | null;
  last_pack_name: string | null;
  last_pack_size: number | null;
  last_pack_cost: number | null;
  last_unit_cost: number | null;
  /** How many were bought last time, in packs when it came in packs. */
  last_quantity: number | null;
};

/**
 * One line bought, flat: its shop, brand, pack and price. Owner, 2026-09-16:
 * "where i can see all the items purchased from a specific store and
 * specific brand?"
 */
export interface PurchaseLineRow {
  id: number;
  purchase_id: number;
  purchase_number: string;
  purchase_date: string;
  status: string;
  supplier_id: number | null;
  supplier: string | null;
  item_id: number;
  item: string;
  unit: string;
  /** The item's category, for narrowing a period to one kind of thing. */
  category: string | null;
  brand: string | null;
  pack_name: string | null;
  pack_size: number | null;
  pack_quantity: number | null;
  /** In the item's own unit. */
  quantity: number;
  received_quantity: number;
  /** Per item unit. */
  unit_cost: number;
  /** Per pack, as typed; null for a loose line. */
  pack_cost: number | null;
  line_total: number;
  gst_rate_bp: number | null;
}

export async function getPurchaseLines(params: { from?: string; to?: string } = {}): Promise<{
  lines: PurchaseLineRow[];
  window: { from: string; to: string };
  truncated: boolean;
}> {
  const q = new URLSearchParams();
  if (params.from) q.set('from', params.from);
  if (params.to) q.set('to', params.to);
  const qs = q.toString();
  return req(`/purchases/lines${qs ? `?${qs}` : ''}`);
}

export async function getSupplierFrequentItems(params: { supplier_id?: number; supplier_name?: string }): Promise<{
  supplier: { id: number; name: string } | null;
  items: SupplierFrequentItem[];
}> {
  const q = new URLSearchParams();
  if (params.supplier_id != null) q.set('supplier_id', String(params.supplier_id));
  if (params.supplier_name) q.set('supplier_name', params.supplier_name);
  return req(`/purchases/frequent-items?${q.toString()}`);
}

export type SuggestionItem = {
  inventory_item_id: number;
  name: string;
  unit: string;
  current_stock: number;
  reorder_point: number;
  suggested_quantity: number;
  suggestion_reason?: string;
  daily_usage_rate?: number;
  last_unit_cost: number | null;
  suggested_supplier: { id: number; name: string; price: number; source?: string } | null;
};

export type PurchaseSuggestions = {
  items: SuggestionItem[];
  by_supplier: {
    supplier_id: number | null;
    supplier_name: string;
    items: SuggestionItem[];
    estimated_total: number;
  }[];
};

export async function getPurchaseSuggestions(): Promise<PurchaseSuggestions> {
  return req('/purchases/suggest');
}

// ── Forecasts ─────────────────────────────────────────────────────────────────

export async function getSalesTrends(params: { granularity?: string; from?: string; to?: string } = {}): Promise<{ total_revenue: number; total_orders: number; data: { period: string; revenue: number; orders: number; growth_pct: number | null }[] }> {
  const q = new URLSearchParams(params as Record<string, string>);
  return req(`/forecasts/trends?${q}`);
}

export async function getRevenueForecast(weeks = 8, horizon = 4): Promise<{ weighted_moving_avg: number; growth_rate_pct: number; forecast: { week_start: string; projected_revenue: number }[] }> {
  return req(`/forecasts/revenue?weeks=${weeks}&horizon=${horizon}`);
}

export async function getInventoryForecast(): Promise<{ items: { id: number; name: string; unit: string; category: string; current_stock: number; daily_usage_rate: number; days_of_stock: number | null; status: string }[] }> {
  return req('/forecasts/inventory');
}

export type RestockBuyFrequency = {
  purchase_count: number;
  avg_days_between: number | null;
  avg_buy_qty: number;
  last_purchase_date: string | null;
  last_buy_qty: number | null;
};

export type RestockOpenPurchase = {
  id: number;
  purchase_number: string;
  status: string;
  quantity: number;
};

export type RestockOpenAlert = {
  id: number;
  current_stock: number;
  reorder_point: number;
  created_at: string | null;
};

export type RestockPlanItem = {
  id: number;
  name: string;
  unit: string;
  category: string | null;
  current_stock: number;
  reorder_point: number;
  reorder_quantity: number | null;
  daily_usage_rate: number;
  waste_daily_rate?: number;
  waste_daily_rate_clamped?: number;
  waste_pct?: number;
  high_waste?: boolean;
  effective_daily_rate?: number;
  include_waste?: boolean;
  days_of_stock: number | null;
  status: string;
  buy_frequency: RestockBuyFrequency | null;
  suggested_next_order_date: string | null;
  suggested_order_qty: number;
  suggested_reorder_point: number | null;
  reason: string;
  due_soon: boolean;
  /** True when urgency would apply if not snoozed. */
  would_be_due_soon?: boolean;
  snoozed: boolean;
  restock_snoozed_until: string | null;
  /** Permanently hidden from due-soon / draft PO urgency. */
  excluded: boolean;
  /** Effective lead days used for due-soon + suggested ROP. */
  lead_days: number;
  lead_days_source: 'item' | 'default';
  /** Effective cover days used for usage-based order qty. */
  cover_days: number;
  cover_days_source: 'item' | 'default';
  unit_cost: number | null;
  last_purchase_price: number | null;
  /** Percent vs last purchase; null when no baseline. */
  price_change_pct: number | null;
  /** up | down | flat | null */
  price_change: 'up' | 'down' | 'flat' | null;
  suggested_supplier: { id: number; name: string; price: number; source?: string } | null;
  open_purchase: RestockOpenPurchase | null;
  open_alert: RestockOpenAlert | null;
};

export type RestockPlan = {
  lookback_days: number;
  buy_lookback_days: number;
  lead_days: number;
  cover_days: number;
  include_waste?: boolean;
  high_waste_pct?: number;
  totals: {
    items_count: number;
    due_soon: number;
    below_rop: number;
    with_open_po?: number;
    price_up?: number;
    open_alerts?: number;
    snoozed?: number;
    excluded?: number;
  };
  items: RestockPlanItem[];
};

export async function getRestockPlan(params: {
  lookback_days?: number;
  buy_lookback_days?: number;
  lead_days?: number;
  cover_days?: number;
  include_waste?: boolean;
} = {}): Promise<RestockPlan> {
  const q = new URLSearchParams();
  if (params.lookback_days != null) q.set('lookback_days', String(params.lookback_days));
  if (params.buy_lookback_days != null) q.set('buy_lookback_days', String(params.buy_lookback_days));
  if (params.lead_days != null) q.set('lead_days', String(params.lead_days));
  if (params.cover_days != null) q.set('cover_days', String(params.cover_days));
  if (params.include_waste != null) q.set('include_waste', params.include_waste ? '1' : '0');
  const qs = q.toString();
  return req(`/forecasts/restock${qs ? `?${qs}` : ''}`);
}

export type ProcurementReport = {
  from: string;
  to: string;
  spend_by_category: Array<{ category_id: number | null; category: string; amount_laar: number; count: number }>;
  spend_by_supplier: Array<{
    supplier_id: number | null;
    supplier: string;
    expense_laar: number;
    history_spend_mvr: number;
    expense_count: number;
  }>;
  spend_by_buyer: Array<{ buyer_id: number | null; buyer: string; request_count: number; bought_laar: number }>;
  price_trend: Array<{
    inventory_item_id: number;
    item_name: string;
    date: string;
    avg_unit_price: number;
    min_unit_price: number;
    max_unit_price: number;
    samples: number;
  }>;
  savings: {
    total_savings_laar: number;
    quote_picks: number;
    lines: Array<{
      quote_id: number;
      item_id: number;
      item_name: string;
      unit_price_laar: number;
      savings_laar: number;
      actual_qty: number | null;
      selected_at: string;
    }>;
  };
};

export async function getProcurementReport(params: {
  from?: string;
  to?: string;
  inventory_item_id?: number;
} = {}): Promise<ProcurementReport> {
  const q = new URLSearchParams();
  if (params.from) q.set('from', params.from);
  if (params.to) q.set('to', params.to);
  if (params.inventory_item_id != null) q.set('inventory_item_id', String(params.inventory_item_id));
  const qs = q.toString();
  return req(`/reports/procurement${qs ? `?${qs}` : ''}`);
}

export type ApplySuggestedRopResult = {
  updated_count: number;
  skipped_count: number;
  updated: { id: number; name: string; from: number; to: number }[];
  skipped: { id: number; reason: string }[];
};

export async function applySuggestedReorderPoints(data: {
  item_ids: number[];
  lookback_days?: number;
  buy_lookback_days?: number;
  lead_days?: number;
  cover_days?: number;
}): Promise<ApplySuggestedRopResult> {
  return req('/forecasts/restock/apply-rop', { method: 'POST', body: JSON.stringify(data) });
}

export type ApplySuggestedPreferredResult = {
  updated_count: number;
  skipped_count: number;
  updated: { id: number; name: string; supplier_id: number; supplier_name: string }[];
  skipped: { id: number; reason: string }[];
};

export async function applySuggestedPreferredSuppliers(data: {
  item_ids: number[];
  lookback_days?: number;
  buy_lookback_days?: number;
  lead_days?: number;
  cover_days?: number;
}): Promise<ApplySuggestedPreferredResult> {
  return req('/forecasts/restock/apply-preferred', { method: 'POST', body: JSON.stringify(data) });
}

export type GenerateRestockRequestResult = {
  request: {
    id: number;
    request_no: string;
    title: string | null;
    source: string;
    status: string;
    items_count: number;
  } | null;
  preview: Array<{
    inventory_item_id: number;
    name: string;
    requested_qty: number;
    unit: string;
    estimated_unit_cost_laar: number | null;
    reason: string;
  }>;
  skipped: Array<{ id: number; name: string; reason: string }>;
  warning: string | null;
  message?: string;
};

export async function generateRestockPurchaseRequest(data: {
  lookback_days?: number;
  buy_lookback_days?: number;
  lead_days?: number;
  cover_days?: number;
  only_below_rop?: boolean;
} = {}): Promise<GenerateRestockRequestResult> {
  return req('/forecasts/restock/generate-request', { method: 'POST', body: JSON.stringify(data) });
}

export type DeliveryZoneReportRow = {
  zone: string;
  orders_count: number;
  order_total: number;
  fees_total: number;
  avg_fee: number;
};

export type DeliveryZonesReport = {
  from: string;
  to: string;
  zones: DeliveryZoneReportRow[];
  totals: { orders_count: number; order_total: number; fees_total: number };
};

export async function getDeliveryZonesReport(params: { from?: string; to?: string } = {}): Promise<DeliveryZonesReport> {
  const q = new URLSearchParams(params as Record<string, string>);
  return req(`/reports/delivery-zones?${q}`);
}

export type ManagerOverrideRow = {
  id: number;
  action: string;
  user_id: number | null;
  user_name: string;
  model_type: string;
  model_id: number | null;
  meta: Record<string, unknown> | null;
  created_at: string;
};

export type ManagerOverridesReport = {
  from: string;
  to: string;
  rows: ManagerOverrideRow[];
};

export type StockVelocityRow = {
  item_id: number;
  /** Each size is its own product (2026-10-07). */
  variant_id?: number | null;
  key?: string;
  item_name: string;
  qty_sold: number;
  velocity: 'fast' | 'slow' | 'normal';
};

export type StockVelocityReport = {
  from: string;
  to: string;
  rows: StockVelocityRow[];
};

export type DriverSettlementRow = {
  driver_id: number;
  driver_name: string;
  orders_count: number;
  completed_count: number;
  order_total: number;
  delivery_fees: number;
  cash_collected: number;
  card_collected: number;
  qr_collected?: number;
  transfer_collected?: number;
  other_collected?: number;
  prepaid_count: number;
};

export type DriverSettlementReport = {
  from: string;
  to: string;
  rows: DriverSettlementRow[];
  totals: { orders_count: number; cash_collected: number; delivery_fees: number };
};

export type ShiftVarianceRow = {
  id: number;
  user_name: string;
  device_name: string;
  opened_at: string;
  closed_at: string;
  opening_cash: number;
  closing_cash: number | null;
  expected_cash: number | null;
  variance: number | null;
  notes: string | null;
};

export type ShiftVariancesReport = {
  from: string;
  to: string;
  rows: ShiftVarianceRow[];
};

export type CustomerLtvRow = {
  id: number;
  name: string;
  phone: string | null;
  order_count: number;
  total_spent: number;
  last_order: string | null;
};

export type CustomerLtvReport = {
  from?: string;
  to?: string;
  rows: CustomerLtvRow[];
};

export async function getManagerOverridesReport(params: { from?: string; to?: string; limit?: number } = {}): Promise<ManagerOverridesReport> {
  const q = new URLSearchParams(params as Record<string, string>);
  return req(`/reports/manager-overrides?${q}`);
}

export async function getStockVelocityReport(params: { from?: string; to?: string; limit?: number } = {}): Promise<StockVelocityReport> {
  const q = new URLSearchParams(params as Record<string, string>);
  return req(`/reports/stock-velocity?${q}`);
}

export async function getDriverSettlementReport(params: { from?: string; to?: string } = {}): Promise<DriverSettlementReport> {
  const q = new URLSearchParams(params as Record<string, string>);
  return req(`/reports/driver-settlement?${q}`);
}

export async function getShiftVariancesReport(params: { from?: string; to?: string } = {}): Promise<ShiftVariancesReport> {
  const q = new URLSearchParams(params as Record<string, string>);
  return req(`/reports/shift-variances?${q}`);
}

export async function getCustomerLtvReport(params: { from?: string; to?: string; limit?: number } = {}): Promise<CustomerLtvReport> {
  const q = new URLSearchParams(params as Record<string, string>);
  return req(`/reports/customer-ltv?${q}`);
}

export type HourlySalesRow = {
  hour: number;
  label: string;
  count: number;
  revenue: number;
  avg_total: number;
};

export type HourlySalesReport = {
  from: string;
  to: string;
  hours: HourlySalesRow[];
};

export type StationPerformanceRow = {
  menu_group_id: number | null;
  station: string;
  line_count: number;
  qty: number;
  revenue: number;
};

export type StationPerformanceReport = {
  from: string;
  to: string;
  rows: StationPerformanceRow[];
};

export async function getHourlySalesReport(params: { from?: string; to?: string } = {}): Promise<HourlySalesReport> {
  const q = new URLSearchParams(params as Record<string, string>);
  return req(`/reports/hourly-sales?${q}`);
}

export async function getStationPerformanceReport(params: { from?: string; to?: string } = {}): Promise<StationPerformanceReport> {
  const q = new URLSearchParams(params as Record<string, string>);
  return req(`/reports/station-performance?${q}`);
}

export type CashierPerformanceRow = {
  user_id: number | null;
  name: string;
  orders_count: number;
  total: number;
  avg_order: number;
  voids_count: number;
};

export type CashierPerformanceReport = {
  from: string;
  to: string;
  rows: CashierPerformanceRow[];
};

export type ProductMarginRow = {
  item_id: number;
  name: string;
  price: number;
  cost: number | null;
  margin_pct: number | null;
  category: string | null;
};

/*
 * Phase C (owner, 2026-09-21): what each dish made over a period, at
 * today's recipe cost, with how the ingredients moved and what was binned.
 */
export type MarginWasteRow = {
  item_id: number;
  variant_id: number | null;
  name: string;
  category: string | null;
  units: number;
  revenue: number;
  avg_price: number | null;
  unit_cost: number | null;
  cost: number | null;
  profit: number | null;
  margin_pct: number | null;
  cost_change_pct: number | null;
  waste_qty: number;
  waste_cost: number;
  waste_pct: number | null;
  flags: Array<'low_margin' | 'high_waste' | 'cost_up'>;
};

export type MarginWasteReport = {
  from: string;
  to: string;
  thresholds: { low_margin_pct: number; high_waste_pct: number; cost_up_pct: number };
  summary: {
    revenue: number; cost: number; profit: number; margin_pct: number | null; costed_share_pct: number | null;
    dish_waste_cost: number; ingredient_waste_cost: number; low_margin: number; high_waste: number; cost_up: number; dishes: number;
  };
  rows: MarginWasteRow[];
};

export async function getMarginWasteReport(params: { from?: string; to?: string } = {}): Promise<MarginWasteReport> {
  const q = new URLSearchParams(params as Record<string, string>);
  return req(`/reports/margin-waste?${q}`);
}

export type ProductMarginsReport = {
  rows: ProductMarginRow[];
};

export type StockDiscrepancyRow = {
  type: string;
  id: number;
  name: string;
  detail: string;
};

export type StockDiscrepancyReport = {
  rows: StockDiscrepancyRow[];
};

export async function getCashierPerformanceReport(params: { from?: string; to?: string } = {}): Promise<CashierPerformanceReport> {
  const q = new URLSearchParams(params as Record<string, string>);
  return req(`/reports/cashier-performance?${q}`);
}

export async function getProductMarginsReport(params: { limit?: number } = {}): Promise<ProductMarginsReport> {
  const q = new URLSearchParams();
  if (params.limit) q.set('limit', String(params.limit));
  return req(`/reports/product-margins?${q}`);
}

export type CustomerCohortRow = {
  cohort_month: string;
  new_customers: number;
  repeat_customers: number;
  repeat_rate: number;
};

export type CustomerCohortsReport = {
  from: string;
  to: string;
  cohorts: CustomerCohortRow[];
};

export async function getCustomerCohortsReport(params: { from?: string; to?: string } = {}): Promise<CustomerCohortsReport> {
  const q = new URLSearchParams(params as Record<string, string>);
  return req(`/reports/customer-cohorts?${q}`);
}

/**
 * Stock audit 2026-09-03 (S4): what the recipes say we used, against what the
 * counts had to correct. The correction is the unexplained part.
 */
export interface UsageVarianceReport {
  from: string;
  to: string;
  total_loss_mvr: number;
  total_gain_mvr: number;
  net_mvr?: number;
  items: {
    item_id: number;
    name: string;
    unit: string | null;
    received: number;
    recipe_usage: number;
    waste: number;
    manual_adjustments: number;
    counts: number;
    unexplained: number;
    unit_cost: number;
    unexplained_value_mvr: number;
  }[];
}

export async function getUsageVarianceReport(params: { from: string; to: string }): Promise<UsageVarianceReport> {
  return req(`/reports/usage-variance?from=${params.from}&to=${params.to}`);
}

export async function getStockDiscrepancyReport(): Promise<StockDiscrepancyReport> {
  return req('/reports/stock-discrepancy');
}

export interface ItemForecast {
  item_id: number;
  item_name: string;
  forecast: { date: string; predicted_qty: number; predicted_revenue: number }[];
}

export async function getItemForecast(params: { item_id: number; days?: number }): Promise<ItemForecast> {
  const qs = new URLSearchParams({ item_id: String(params.item_id) });
  if (params.days) qs.set('days', String(params.days));
  return req(`/forecasts/items?${qs}`);
}

// ── Supplier Intelligence ─────────────────────────────────────────────────────

export type SupplierPerf = {
  supplier_id: number; supplier_name: string; is_active: boolean;
  purchase_count: number; total_spend: number; overall_rating: number | null;
  avg_quality: number | null; avg_delivery: number | null;
};

export async function getSupplierPerformance(): Promise<{ suppliers: SupplierPerf[] }> {
  return req('/suppliers/performance');
}

export async function rateSupplier(supplierId: number, data: Record<string, unknown>): Promise<{ rating: Record<string, unknown> }> {
  return req(`/suppliers/${supplierId}/ratings`, { method: 'POST', body: JSON.stringify(data) });
}

export async function getPriceComparison(inventoryItemId: number): Promise<{ inventory_item_id: number; prices: { supplier_id: number; supplier_name: string; unit_price: number; unit: string; recorded_at: string }[]; cheapest: { supplier_id: number; supplier_name: string; unit_price: number } | null }> {
  return req(`/suppliers/price-comparison/${inventoryItemId}`);
}

export interface SupplierRating {
  id: number;
  purchase_id: number | null;
  quality_score: number;
  delivery_score: number;
  pricing_score: number;
  overall_score: number;
  comment: string | null;
  rated_by: string | null;
  created_at: string;
}

export async function getSupplierRatings(supplierId: number): Promise<{ data: SupplierRating[] }> {
  return req(`/suppliers/${supplierId}/ratings`);
}

export async function getSupplierPerformanceSingle(supplierId: number): Promise<{
  supplier: { id: number; name: string };
  purchase_count: number;
  total_spend: number;
  avg_quality: number | null;
  avg_delivery: number | null;
  avg_pricing: number | null;
  on_time_rate: number | null;
}> {
  return req(`/suppliers/${supplierId}/performance`);
}

export async function refreshSupplierCache(supplierId: number): Promise<void> {
  await req(`/suppliers/${supplierId}/performance/refresh`, { method: 'POST' });
}

export interface PriceHistory {
  unit_price: number;
  unit: string;
  recorded_at: string;
  purchase_id: number | null;
  purchase_number?: string | null;
}

export async function getSupplierPriceHistory(supplierId: number, itemId: number): Promise<{
  data: PriceHistory[];
  history: PriceHistory[];
}> {
  return req(`/suppliers/${supplierId}/price-history/${itemId}`);
}

// ── Xero Integration ──────────────────────────────────────────────────────────

export interface XeroStatus {
  connected: boolean;
  tenant_name: string | null;
  connected_at: string | null;
  token_expires_at: string | null;
  token_expired: boolean;
}

export async function getXeroStatus(): Promise<XeroStatus> {
  return req('/xero/status');
}

export async function getXeroConnectUrl(): Promise<{ redirect_url: string }> {
  return req('/xero/connect');
}

export async function disconnectXero(): Promise<void> {
  await req('/xero/disconnect', { method: 'POST' });
}

export interface XeroLog {
  id: number;
  action: string;
  entity_type: string;
  entity_id: number | null;
  status: 'success' | 'failed';
  message: string | null;
  created_at: string;
}

export async function getXeroLogs(params?: { page?: number }): Promise<{ data: XeroLog[]; meta: { current_page: number; last_page: number; total: number } }> {
  const qs = new URLSearchParams();
  if (params?.page) qs.set('page', String(params.page));
  return req(`/xero/logs?${qs}`);
}

// ── Promotion Analytics ───────────────────────────────────────────────────────

export interface PromotionReportItem {
  id: number;
  name: string;
  code: string;
  redemptions_count: number;
  total_discount_laar: number;
}

export async function getPromotionReport(params: { from?: string; to?: string } = {}): Promise<{ report: PromotionReportItem[] }> {
  const q = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => v !== undefined && q.set(k, String(v)));
  const qs = q.toString();
  // Under /admin, where the route lives: /reports/promotions was a 404.
  return req(`/admin/reports/promotions${qs ? `?${qs}` : ''}`);
}

// ── Loyalty Analytics ─────────────────────────────────────────────────────────

export interface LoyaltyReport {
  total_outstanding_points: number;
  total_earned_lifetime: number;
  total_accounts: number;
  bronze_count: number;
  silver_count: number;
  gold_count: number;
  platinum_count: number;
}

export async function getLoyaltyReport(params: { from?: string; to?: string } = {}): Promise<{ report: LoyaltyReport }> {
  const q = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => v !== undefined && q.set(k, String(v)));
  const qs = q.toString();
  // Under /admin, where the route lives: /reports/loyalty was a 404, so the
  // Loyalty tab in Reports only ever showed "could not be found".
  return req(`/admin/reports/loyalty${qs ? `?${qs}` : ''}`);
}

// ── Discounts / Voids / Refunds / Credit exposure ───────────────────────────

export interface DiscountsByTypeReport {
  from: string;
  to: string;
  rows: { type: string; amount_laar: number; amount: number; orders_count: number }[];
}

export async function getDiscountsByTypeReport(params: { from: string; to: string }): Promise<DiscountsByTypeReport> {
  const qs = new URLSearchParams(params);
  return req(`/reports/discounts-by-type?${qs}`);
}

export interface VoidsByStaffReport {
  from: string;
  to: string;
  rows: { user_id: number | null; name: string; voids_count: number }[];
}

export async function getVoidsByStaffReport(params: { from: string; to: string }): Promise<VoidsByStaffReport> {
  const qs = new URLSearchParams(params);
  return req(`/reports/voids-by-staff?${qs}`);
}

export interface VoidsByReasonReport {
  from: string;
  to: string;
  rows: { reason: string; voids_count: number }[];
}

export async function getVoidsByReasonReport(params: { from: string; to: string }): Promise<VoidsByReasonReport> {
  const qs = new URLSearchParams(params);
  return req(`/reports/voids-by-reason?${qs}`);
}

export interface RefundsByReasonReport {
  from: string;
  to: string;
  /** Grouped by reason category (refund audit, 2026-09-25); `reason` is the category label, `top_reasons` the free text behind it. */
  rows: {
    reason: string;
    category?: string;
    refunds_count: number;
    amount: number;
    owed_externally?: number;
    top_reasons?: { reason: string; refunds_count: number; amount: number }[];
  }[];
}

export async function getRefundsByReasonReport(params: { from: string; to: string }): Promise<RefundsByReasonReport> {
  const qs = new URLSearchParams(params);
  return req(`/reports/refunds-by-reason?${qs}`);
}

export interface CreditExposureReport {
  total_balance_laar: number;
  total_balance: number;
  customers_count: number;
  top_customers: {
    id: number;
    name: string;
    balance_laar: number;
    balance: number;
    limit_laar: number;
    limit: number;
    available_laar: number;
    available: number;
    status: string;
    credit_enabled: boolean;
    overdue_invoices_count: number;
  }[];
  /** Audit 2026-09-03 (F5): outstanding split by how late it is. */
  aging?: Record<'current' | 'd1_30' | 'd31_60' | 'd60_plus', {
    label: string;
    amount_laar: number;
    amount: number;
    invoices: number;
  }>;
}

export async function getCreditExposureReport(): Promise<CreditExposureReport> {
  return req('/reports/credit-exposure');
}

export interface DepositExposureReport {
  total_balance_laar: number;
  total_balance: number;
  customers_count: number;
  top_customers: { id: number; name: string; balance_laar: number; balance: number; status: string }[];
}

export async function getDepositExposureReport(): Promise<DepositExposureReport> {
  return req('/reports/deposit-exposure');
}

export interface DepositActivityReport {
  from: string;
  to: string;
  received_laar: number;
  received: number;
  used_laar: number;
  used: number;
  payouts_laar: number;
  payouts: number;
  transfers_laar: number;
  transfers: number;
}

export async function getDepositActivityReport(params: { from: string; to: string }): Promise<DepositActivityReport> {
  const qs = new URLSearchParams({ from: params.from, to: params.to });
  return req(`/reports/deposit-activity?${qs}`);
}

// ── System Health ─────────────────────────────────────────────────────────────

/** Component probe from GET /admin/system/health (object shape). */
export type SystemHealthComponent = {
  ok: boolean;
  status: string;
  error?: string | null;
  driver?: string;
  disk?: string;
  failed_jobs_count?: number | null;
  last_run_at?: string | null;
  latency_ms?: number | null;
};

export interface SystemHealth {
  status: string;
  environment: string;
  app_url?: string;
  host?: string;
  staging_host?: boolean;
  env_mismatch?: boolean;
  /** Legacy string or current `{ ok, status }` probe object. */
  database: string | SystemHealthComponent;
  redis?: SystemHealthComponent;
  queue?: SystemHealthComponent;
  scheduler?: SystemHealthComponent;
  storage?: SystemHealthComponent;
  timestamp: string;
}

/** Safe label for dashboard tiles — never return a raw object (React #31). */
export function systemHealthComponentLabel(value: unknown): string {
  if (typeof value === 'string' && value.trim() !== '') return value;
  if (value && typeof value === 'object' && 'status' in value) {
    const status = (value as { status?: unknown }).status;
    if (typeof status === 'string' && status.trim() !== '') return status;
  }
  return '—';
}

export async function getSystemHealth(): Promise<SystemHealth> {
  return req('/admin/system/health');
}

// ── Server-side CSV export URLs (returns URL to navigate to, token-signed) ───

export function getReportCsvUrl(type: 'sales-summary' | 'sales-breakdown' | 'x-report' | 'z-report' | 'inventory-valuation', params?: { from?: string; to?: string }): string {
  const qs = new URLSearchParams();
  if (params?.from) qs.set('from', params.from);
  if (params?.to) qs.set('to', params.to);
  // Same-origin session cookie authenticates the download (no query token).
  return `${BASE}/reports/${type}/csv?${qs}`;
}

// ── Purchase Import & Receipt Upload ─────────────────────────────────────────

export async function importPurchaseCsv(data: {
  file: File;
  supplier_id?: number;
  purchase_date?: string;
  notes?: string;
}): Promise<{ purchase: { id: number; status: string } }> {
  const form = new FormData();
  form.append('file', data.file);
  if (data.supplier_id) form.append('supplier_id', String(data.supplier_id));
  if (data.purchase_date) form.append('purchase_date', data.purchase_date);
  if (data.notes) form.append('notes', data.notes);
  return req('/purchases/import', { method: 'POST', body: form });
}

export async function uploadPurchaseReceipt(purchaseId: number, file: File): Promise<{ receipt: { id: number; file_name: string } }> {
  const form = new FormData();
  form.append('receipt', file);
  return req(`/purchases/${purchaseId}/receipts`, { method: 'POST', body: form });
}

// ── Barcode Label ─────────────────────────────────────────────────────────────

export interface BarcodeLabel {
  item_id: number;
  name: string;
  barcode: string | null;
  sku: string | null;
  price: number;
  generated_at: string;
}

export async function getBarcodeLabel(itemId: number): Promise<{ label: BarcodeLabel }> {
  return req(`/items/${itemId}/barcode-label`);
}

// ── Site stats (dashboard "big numbers") ─────────────────────────────────────

export interface SiteStats {
  orders: {
    total: number;
    this_month: number;
    today: number;
    breakdown: { retail: number; wholesale: number; catering: number };
  };
  customers: { total: number; new_this_month: number };
  revenue: { lifetime: number; this_month: number };
  visits: {
    today: { views: number; uniques: number };
    last_7: { views: number; uniques: number };
    last_30: { views: number; uniques: number };
  };
}

export async function fetchSiteStats(): Promise<SiteStats> {
  return req('/admin/site-stats');
}

/** The visitor report (2026-10-24): a range's totals, the previous range's, and every breakdown. */
export type VisitTotals = {
  views: number; visitors: number; sessions: number; pages_per_session: number;
  avg_session_s: number; avg_view_s: number; bounce_rate: number; returning_rate: number;
};
export type VisitCount = { name: string | null; visitors: number; views: number };
export type SiteAnalytics = {
  range: { from: string; to: string; days: number; surface: VisitSurface };
  totals: VisitTotals;
  previous: VisitTotals;
  live: { visitors: number; views: number; pages: { path: string; visitors: number }[] };
  daily: { date: string; views: number; visitors: number; sessions: number }[];
  /** Views by weekday (0 = Sunday) then hour, business time. */
  hours: number[][];
  pages: { path: string; views: number; visitors: number; avg_s: number }[];
  entries: { path: string; sessions: number }[];
  exits: { path: string; sessions: number }[];
  sources: { name: string; hosts: string[]; sessions: number }[];
  campaigns: { source: string | null; medium: string | null; campaign: string | null; sessions: number }[];
  devices: VisitCount[]; browsers: VisitCount[]; systems: VisitCount[]; countries: VisitCount[]; languages: VisitCount[]; apps: VisitCount[];
  screens: { name: string; visitors: number }[];
  funnel: { key: string; label: string; sessions: number }[];
  recent: { at: string; surface: 'web' | 'order'; visit: string; path: string; source: string | null; device: string; browser: string; os: string; country: string | null; returning: boolean; duration_s: number | null }[];
  storage?: VisitStorage;
};
/** How much visit detail is stored and how long it is kept (0 days = for ever). */
export type VisitStorage = { views: number; oldest: string | null; approx_mb: number; large: boolean; keep_days: number; choices: number[] };

export async function setVisitRetention(keepDays: number): Promise<{ storage: VisitStorage }> {
  return req('/admin/site-analytics/retention', { method: 'PUT', body: JSON.stringify({ keep_days: keepDays }) });
}

export async function deleteVisitDetail(before: string): Promise<{ deleted: number; storage: VisitStorage }> {
  return req('/admin/site-analytics/delete', { method: 'POST', body: JSON.stringify({ before }) });
}
export type VisitSurface = 'all' | 'web' | 'order';

export async function fetchSiteAnalytics(params: { days: number; surface: VisitSurface }): Promise<SiteAnalytics> {
  return req(`/admin/site-analytics?days=${params.days}&surface=${params.surface}`);
}

// ── Dashboard sales section (2026-10-27): a period beside the one before it ──
export type TrendGroup = 'hour' | 'day' | 'week' | 'month';
export type TrendFigures = {
  sales: number; refunds: number; discounts: number; tax: number; net: number;
  orders: number; avg_order: number; items: number;
};
export type TrendPoint = TrendFigures & { key: string; from: string; to: string };
export type SalesTrend = {
  /** The first day with a sale, where the All chip starts. */
  first_day?: string;
  range: { from: string; to: string; days: number; group: TrendGroup };
  previous: { from: string; to: string };
  totals: TrendFigures;
  previous_totals: TrendFigures;
  series: TrendPoint[];
  previous_series: TrendPoint[];
  /** [weekday 0 = Monday][hour 0–23] */
  heatmap: { sales: number; orders: number }[][];
  by_type: { type: string; orders: number; sales: number }[];
  by_payment: { method: string; orders: number; amount: number }[];
  by_staff: { user_id: number | null; name: string; orders: number; sales: number }[];
  top_items: { key: string; name: string; qty: number; sales: number }[];
  staff: { id: number; name: string }[];
};
export type SalesTrendQuery = {
  from: string; to: string; group: TrendGroup;
  user_id?: number | null; type?: string | null; hour_from?: number | null; hour_to?: number | null;
};

export async function fetchSalesTrend(q: SalesTrendQuery): Promise<SalesTrend> {
  const qs = new URLSearchParams({ from: q.from, to: q.to, group: q.group });
  if (q.user_id) qs.set('user_id', String(q.user_id));
  if (q.type) qs.set('type', q.type);
  if (q.hour_from != null && q.hour_to != null) {
    qs.set('hour_from', String(q.hour_from));
    qs.set('hour_to', String(q.hour_to));
  }
  return req(`/reports/sales-trend?${qs.toString()}`);
}

// ── Items sold (2026-10-27): every item in a period, between two times, in a category ──
export type ItemsSoldRow = {
  key: string; item_id: number | null; variant_id: number | null; name: string; category_id: number | null; category: string;
  qty: number; sales: number; avg_price: number; orders: number; share: number;
};
export type ItemsSoldReport = {
  /** The first day with a sale, where the All chip starts. */
  first_day?: string;
  range: { from: string; to: string; time_from: string | null; time_to: string | null };
  totals: { items: number; qty: number; sales: number; orders: number };
  items: ItemsSoldRow[];
  categories: { category: string; category_id: number | null; items: number; qty: number; sales: number; share: number }[];
  category_choices: { id: number; name: string }[];
  staff_choices: { id: number; name: string }[];
};
export type ItemsSoldQuery = {
  from: string; to: string; time_from?: string | null; time_to?: string | null;
  category_id?: number | null; user_id?: number | null; type?: string | null;
};

export async function fetchItemsSold(q: ItemsSoldQuery): Promise<ItemsSoldReport> {
  const qs = new URLSearchParams({ from: q.from, to: q.to });
  if (q.time_from && q.time_to) { qs.set('time_from', q.time_from); qs.set('time_to', q.time_to); }
  if (q.category_id) qs.set('category_id', String(q.category_id));
  if (q.user_id) qs.set('user_id', String(q.user_id));
  if (q.type) qs.set('type', q.type);
  return req(`/reports/items-sold?${qs.toString()}`);
}

// ── One item's sales (2026-10-27): when it sells, over time, by size, type and staff ──
export type ItemSalesCell = { qty: number; sales: number; orders: number };
export type ItemSalesSplit = { key: string; label: string; qty: number; sales: number; orders: number };
export type ItemSalesFigures = { qty: number; sales: number; orders: number; avg_price: number; per_day: number; per_order: number };
export type ItemSalesReport = {
  /** The first day with a sale, where the All chip starts. */
  first_day?: string;
  item: { id: number; name: string; category: string | null; sizes: { id: number; name: string; price: number; active: boolean }[] };
  range: { from: string; to: string; days: number; group: TrendGroup };
  previous: { from: string; to: string };
  totals: ItemSalesFigures;
  previous_totals: ItemSalesFigures;
  series: TrendPoint[];
  previous_series: TrendPoint[];
  by_hour: ItemSalesCell[];
  by_weekday: ItemSalesCell[];
  heatmap: ItemSalesCell[][];
  by_size: ItemSalesSplit[];
  by_type: ItemSalesSplit[];
  by_staff: ItemSalesSplit[];
};

export async function fetchItemSales(itemId: number, q: Omit<ItemsSoldQuery, 'category_id'> & { group: TrendGroup; variant_id?: number | null }): Promise<ItemSalesReport> {
  const qs = new URLSearchParams({ from: q.from, to: q.to, group: q.group });
  if (q.variant_id != null) qs.set('variant_id', String(q.variant_id));
  if (q.time_from && q.time_to) { qs.set('time_from', q.time_from); qs.set('time_to', q.time_to); }
  if (q.user_id) qs.set('user_id', String(q.user_id));
  if (q.type) qs.set('type', q.type);
  return req(`/reports/items-sold/${itemId}?${qs.toString()}`);
}

/** The few figures the item's own pop-up shows (owner, 2026-11-24). */
export type ItemBrief = {
  item_id: number;
  days: number;
  from: string;
  to: string;
  today: string;
  recent: { qty: number; sales: number; orders: number };
  before: { qty: number; sales: number; orders: number };
  all_time: { qty: number; sales: number; orders: number };
  first_sold: string | null;
  last_sold: string | null;
  sizes: Array<{ key: string; label: string; qty: number; all_qty: number }>;
  reviews: { count: number; rating: number | null };
  questions_waiting: number;
  alerts_waiting: number;
};

export async function fetchItemBrief(itemId: number): Promise<ItemBrief> {
  return req(`/reports/items-sold/${itemId}/brief`);
}

// ── Ticket times (owner, 2026-11-07): how long tickets take, stage by stage ──
export type TicketStageKey = 'to_kitchen' | 'cooking' | 'handover' | 'to_pay' | 'total';
export type TicketStageStats = { count: number; avg: number | null; median: number | null; p90: number | null; max: number | null };
export type TicketTimesGroup = { key: string; tickets: number; name?: string } & Record<TicketStageKey, number | null>;
export type TicketTimesSlow = {
  id: number; order_number: string; type: string; at: string; who: string | null; staff: string | null;
} & Record<TicketStageKey, number | null>;
export type TicketTimesReport = {
  /** The first day with a sale, where the All chip starts. */
  first_day?: string;
  range: { from: string; to: string };
  tickets: number;
  stages: Record<TicketStageKey, TicketStageStats>;
  left_out: Record<TicketStageKey, number>;
  max_minutes: number;
  by_day: TicketTimesGroup[];
  by_hour: TicketTimesGroup[];
  by_type: TicketTimesGroup[];
  by_staff: TicketTimesGroup[];
  slowest: TicketTimesSlow[];
  type_choices: string[];
  staff_choices: { id: number; name: string }[];
};
/** The first day with an order, where the Reports page's All chip starts. */
export async function fetchReportsFirstDay(): Promise<{ first_day: string }> {
  return req('/reports/first-day');
}

export async function fetchTicketTimes(q: { from: string; to: string; type?: string | null; user_id?: number | null }): Promise<TicketTimesReport> {
  const qs = new URLSearchParams({ from: q.from, to: q.to });
  if (q.type) qs.set('type', q.type);
  if (q.user_id) qs.set('user_id', String(q.user_id));
  return req(`/reports/ticket-times?${qs.toString()}`);
}
