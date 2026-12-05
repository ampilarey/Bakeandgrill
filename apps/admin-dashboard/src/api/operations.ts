import { req } from './client';

// ── Inventory ─────────────────────────────────────────────────────────────────

/**
 * Admin-facing inventory row. The backend `InventoryItem` model uses
 * `current_stock`, `reorder_point`, `unit_cost`, and `inventory_category_id`,
 * but the admin page (and a handful of legacy callers) refer to
 * `quantity_on_hand`, `reorder_level`, and `cost_per_unit`. Rather
 * than rename every reference in the UI, the fetch helpers below
 * normalise the response into this shape — the admin pages keep their
 * existing field names and the backend stays untouched.
 *
 * Also: `fetchInventoryItems` previously read `res.data` but the
 * controller returns `{ items: paginator }`, so the table was always
 * empty regardless of the field-name mismatch. We unwrap both.
 */
export interface InventoryItem {
  id: number;
  name: string;
  sku: string | null;
  /** Supplier barcode (EAN/UPC) as printed on the packet, when known. */
  barcode: string | null;
  unit: string;
  quantity_on_hand: number;
  reorder_level: number | null;
  cost_per_unit: number | null;
  category: { id: number; name: string } | null;
  is_active: boolean;
  /** Whether the floor may ask for this item from the POS request list. */
  requestable: boolean;
  /** Listed in a recipe's ingredient line on pack stickers (off for packaging). */
  is_label_ingredient: boolean;
  /** Bought with GST that comes back: 800 = 8%. null = nothing to claim. */
  gst_rate_bp: number | null;
  last_counted_at: string | null;
  created_at: string;
  /** The item's own picture, not a brand's (owner, 2026-09-18). */
  photo_url?: string | null;
  /* Setup fields, editable from Inventory. Present on the list payload
     because the backend paginates whole models. */
  lead_days: number | null;
  cover_days: number | null;
  storage_location: string | null;
  notes: string | null;
  preferred_supplier_id: number | null;
  /** Consumption over the last 30 days, per day — sales and waste. */
  usage_per_day?: number | null;
  /** How fast it is bought in, per day, same window. */
  bought_per_day?: number | null;
  /** Which rate days_left stands on: tracked usage, or the buying rate. */
  usage_source?: 'used' | 'bought' | null;
  /** Stock ÷ rate — roughly how many days before it runs out. */
  days_left?: number | null;
  /**
   * How this item is bought, as opposed to how it is counted — ghee counted
   * in ml, bought as a 100 ml tin or a 500 ml tin. Comes with the list so a
   * row can show them without opening anything.
   */
  purchase_units?: InventoryPurchaseUnit[];
}

export interface InventoryCategory {
  id: number;
  name: string;
  slug: string | null;
  created_at: string;
}

type BackendInventoryRow = {
  id: number;
  name: string;
  photo_url?: string | null;
  sku: string | null;
  barcode?: string | null;
  unit: string;
  current_stock: number | string | null;
  reorder_point: number | string | null;
  unit_cost: number | string | null;
  category?: { id: number; name: string } | null;
  inventory_category_id?: number | null;
  is_active: boolean;
  requestable?: boolean;
  is_label_ingredient?: boolean;
  gst_rate_bp?: number | string | null;
  last_counted_at?: string | null;
  created_at: string;
  lead_days?: number | string | null;
  cover_days?: number | string | null;
  storage_location?: string | null;
  notes?: string | null;
  preferred_supplier_id?: number | string | null;
  purchase_units?: InventoryPurchaseUnit[];
  usage_per_day?: number | string | null;
  bought_per_day?: number | string | null;
  usage_source?: 'used' | 'bought' | null;
  days_left?: number | null;
};

function mapInventoryRow(row: BackendInventoryRow): InventoryItem {
  return {
    id: row.id,
    name: row.name,
    photo_url: row.photo_url ?? null,
    sku: row.sku ?? null,
    barcode: row.barcode ?? null,
    unit: row.unit,
    quantity_on_hand: Number(row.current_stock ?? 0),
    reorder_level: row.reorder_point != null ? Number(row.reorder_point) : null,
    cost_per_unit: row.unit_cost != null ? Number(row.unit_cost) : null,
    category: row.category ?? null,
    is_active: row.is_active,
    // Absent on older payloads; an item nobody has ruled out is requestable,
    // which is also the column default.
    requestable: row.requestable ?? true,
    is_label_ingredient: row.is_label_ingredient ?? true,
    gst_rate_bp: row.gst_rate_bp != null && Number(row.gst_rate_bp) > 0 ? Number(row.gst_rate_bp) : null,
    last_counted_at: row.last_counted_at ?? null,
    created_at: row.created_at,
    lead_days: row.lead_days != null ? Number(row.lead_days) : null,
    cover_days: row.cover_days != null ? Number(row.cover_days) : null,
    storage_location: row.storage_location ?? null,
    notes: row.notes ?? null,
    preferred_supplier_id: row.preferred_supplier_id != null ? Number(row.preferred_supplier_id) : null,
    /*
     * Was silently dropped here, which meant the "Buys as 500 ml tin" line on
     * the stock list — and everything else that reads packs off a row — never
     * saw them on the live site while the tests mocked this very function.
     */
    purchase_units: row.purchase_units ?? [],
    usage_per_day: row.usage_per_day != null ? Number(row.usage_per_day) : null,
    bought_per_day: row.bought_per_day != null ? Number(row.bought_per_day) : null,
    usage_source: row.usage_source ?? null,
    days_left: row.days_left ?? null,
  };
}

export async function fetchInventoryItems(params?: {
  search?: string; category_id?: number; low_stock?: boolean; page?: number;
  /** Rows per page, 10–500 (server clamps). Default 50. */
  per_page?: number;
}): Promise<{
  data: InventoryItem[];
  meta: { current_page: number; last_page: number; total: number };
  /** Every unit already in use across the store, for the item form's list. */
  units: string[];
}> {
  const qs = new URLSearchParams();
  if (params?.search)      qs.set('search',      params.search);
  if (params?.category_id) qs.set('category_id', String(params.category_id));
  if (params?.low_stock)   qs.set('low_stock',   '1');
  if (params?.page)        qs.set('page',        String(params.page));
  if (params?.per_page)    qs.set('per_page',    String(params.per_page));
  const res = await req<{
    items: {
      data: BackendInventoryRow[];
      current_page: number;
      last_page: number;
      total: number;
    };
    units?: string[];
  }>(`/inventory?${qs}`);
  return {
    data: (res.items?.data ?? []).map(mapInventoryRow),
    meta: {
      current_page: res.items?.current_page ?? 1,
      last_page:    res.items?.last_page ?? 1,
      total:        res.items?.total ?? 0,
    },
    units: res.units ?? [],
  };
}

export async function fetchLowStockItems(): Promise<{ data: InventoryItem[] }> {
  const res = await req<{ items: BackendInventoryRow[] }>('/inventory/low-stock');
  return { data: (res.items ?? []).map(mapInventoryRow) };
}

/**
 * Adjust stock by a signed delta. The backend `AdjustInventoryRequest`
 * expects `{ type: 'adjustment'|'waste'|'correction', quantity: <signed>,
 * notes? }` and does `current_stock + quantity`. The legacy UI shape
 * (`add`/`remove`/`set` with positive quantity + `reason`) is mapped
 * here so the page can keep its existing modal semantics.
 *
 * For `'set'` mode the caller supplies the target and the current stock
 * so we can compute the delta — without that the backend has no way to
 * "set to N" because all moves are delta-based.
 */
export async function adjustInventoryStock(
  id: number,
  data: { delta: number; notes?: string; type?: 'adjustment' | 'waste' | 'correction' },
): Promise<{ item: InventoryItem; movement: unknown }> {
  const res = await req<{ item: BackendInventoryRow; movement: unknown }>(
    `/inventory/${id}/adjust`,
    {
      method: 'POST',
      body: JSON.stringify({
        type: data.type ?? 'adjustment',
        quantity: data.delta,
        notes: data.notes,
      }),
    },
  );
  return { item: mapInventoryRow(res.item), movement: res.movement };
}

export async function fetchInventoryCategories(): Promise<{ categories: InventoryCategory[] }> {
  return req('/inventory-categories');
}

export async function createInventoryCategory(data: { name: string }): Promise<{ category: InventoryCategory }> {
  return req('/inventory-categories', { method: 'POST', body: JSON.stringify(data) });
}

export async function updateInventoryCategory(id: number, data: { name: string }): Promise<{ category: InventoryCategory }> {
  return req(`/inventory-categories/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
}

// ── Tables ────────────────────────────────────────────────────────────────────

/**
 * Schema mirror of `restaurant_tables` (see StoreTableRequest +
 * RestaurantTable model on the backend). Field names match the DB:
 *   - `name` is the human-facing label (e.g. "1", "A1", "VIP-3");
 *     the backend treats it as unique-per-restaurant.
 *   - `location` is the zone/area (e.g. "Indoor", "Terrace").
 * Earlier this file aliased these to `number` / `zone`, which made
 * every Add/Edit Table request fail validation ("name field is
 * required") and made the list look empty because the response key
 * is `tables`, not `data`.
 */
export interface RestaurantTable {
  id: number;
  name: string;
  /** "stand": a number stand for self-seating dine-in (owner, 2026-10-22), no seat and no QR card. */
  kind?: 'table' | 'stand';
  capacity: number | null;
  location: string | null;
  status: 'available' | 'occupied' | 'reserved' | 'closed';
  current_order_id: number | null;
  current_order_number: string | null;
  current_order_total: number | null;
  current_order_label?: string | null;
  is_active: boolean;
}

export async function fetchTables(): Promise<{ tables: RestaurantTable[] }> {
  return req('/tables');
}

/** How many number stands the business has: "No. 1" to "No. N" are made, the rest retired. */
export async function setNumberStands(count: number): Promise<{ tables: RestaurantTable[] }> {
  return req('/tables/stands', { method: 'PUT', body: JSON.stringify({ count }) });
}

export async function createTable(data: { name: string; capacity?: number; location?: string }): Promise<{ table: RestaurantTable }> {
  return req('/tables', { method: 'POST', body: JSON.stringify(data) });
}

export async function updateTable(id: number, data: Partial<{ name: string; capacity: number; location: string; is_active: boolean }>): Promise<{ table: RestaurantTable }> {
  return req(`/tables/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
}

/**
 * The QR for one table: the URL it encodes, and the token behind it.
 *
 * The token is minted on first ask, so a table created before the QR feature
 * gets one the moment somebody opens its card.
 */
export interface TableQr {
  table: { id: number; name: string; location: string | null };
  token: string;
  url: string;
}

export async function fetchTableQr(id: number): Promise<TableQr> {
  return req(`/tables/${id}/qr`);
}

/**
 * A new token for one table. Whatever is printed on that table stops working
 * immediately — which is the point, when a card is photographed or walks off —
 * and the rest of the floor is undisturbed.
 */
export async function rotateTableQr(id: number): Promise<TableQr> {
  return req(`/tables/${id}/qr/rotate`, { method: 'POST' });
}

export async function openTable(id: number): Promise<{ table: RestaurantTable }> {
  return req(`/tables/${id}/open`, { method: 'POST' });
}

export async function closeTable(id: number): Promise<{ table: RestaurantTable }> {
  return req(`/tables/${id}/close`, { method: 'POST' });
}

/**
 * Merge two tables. The backend (`MergeTablesRequest`) requires explicit
 * `source_table_id` and `target_table_id` — the source's active ticket is
 * moved onto the target. The earlier `table_ids` payload didn't match
 * any validation rule and merge silently 422'd.
 */
export async function mergeTables(
  sourceTableId: number,
  targetTableId: number,
): Promise<{ target_order: unknown; source_table: RestaurantTable; target_table: RestaurantTable }> {
  return req('/tables/merge', {
    method: 'POST',
    body: JSON.stringify({ source_table_id: sourceTableId, target_table_id: targetTableId }),
  });
}

/**
 * Split a table's open ticket. Backend supports two modes via
 * `SplitTableBillRequest`:
 *   - by amount  → `{ order_id, amount }`
 *   - by item    → `{ order_id, item_ids: [...] }`
 * Both produce a sibling order on the same table that the cashier can
 * settle independently. The "split into N tables" UI of the old client
 * never existed on the backend.
 */
export async function splitTableByAmount(
  tableId: number,
  orderId: number,
  amount: number,
): Promise<{ order: unknown; split_order: { id: number; total: number } }> {
  return req(`/tables/${tableId}/split`, {
    method: 'POST',
    body: JSON.stringify({ order_id: orderId, amount }),
  });
}

export async function splitTableByItems(
  tableId: number,
  orderId: number,
  itemIds: number[],
): Promise<{ order: unknown; split_order: { id: number; total: number } }> {
  return req(`/tables/${tableId}/split`, {
    method: 'POST',
    body: JSON.stringify({ order_id: orderId, item_ids: itemIds }),
  });
}

// ── Shifts & Cash Drawer ──────────────────────────────────────────────────────

export interface CashMovement {
  id: number;
  type: 'cash_in' | 'cash_out' | 'paid_in' | 'paid_out';
  amount: number;
  reason: string;
  created_at: string;
  user?: { name: string };
}

/**
 * The backend Shift model has NO `status` column — open vs closed is
 * derived from `closed_at` being null. The UI used to do
 * `shift.status === 'closed'` which always evaluated false against the
 * raw API response, so a freshly-closed shift looked permanently
 * open and the cashier could not start a new one. `status` is kept
 * here as an optional/derived convenience but the UI should rely on
 * `closed_at` for state checks.
 */
export interface Shift {
  id: number;
  status?: 'open' | 'closed';
  opening_cash: number;
  closing_cash: number | null;
  total_cash_in: number;
  total_cash_out: number;
  expected_cash: number | null;
  variance: number | null;
  notes: string | null;
  opened_at: string;
  closed_at: string | null;
  opened_by: string | null;
  closed_by: string | null;
  cash_movements: CashMovement[];
}

export async function getCurrentShift(): Promise<{ shift: Shift | null }> {
  return req('/shifts/current');
}

export async function openShift(data: { opening_cash: number }): Promise<{ shift: Shift }> {
  return req('/shifts/open', { method: 'POST', body: JSON.stringify(data) });
}

export async function closeShift(id: number, data: { closing_cash: number; notes?: string }): Promise<{ shift: Shift }> {
  return req(`/shifts/${id}/close`, { method: 'POST', body: JSON.stringify(data) });
}

export async function addCashMovement(
  shiftId: number,
  data: { type: 'cash_in' | 'cash_out' | 'paid_in' | 'paid_out'; amount: number; reason: string },
): Promise<{ movement: CashMovement }> {
  return req(`/shifts/${shiftId}/cash-movements`, { method: 'POST', body: JSON.stringify(data) });
}

// ── Devices ───────────────────────────────────────────────────────────────────

export interface Device {
  id: number;
  name: string;
  identifier?: string;
  type: 'pos' | 'kds' | 'display' | string;
  token: string | null;
  is_active: boolean;
  status: 'pending' | 'approved' | 'rejected';
  last_seen_at: string | null;
  registered_by?: string | null;
  open_shift_id?: number | null;
  user?: { id: number; name: string } | null;
  created_at: string;
}

export async function fetchDevices(): Promise<{ data: Device[] }> {
  return req('/devices');
}

export async function fetchPendingDevices(): Promise<{ devices: Device[] }> {
  return req('/devices/pending');
}

export async function registerDevice(
  data: { name: string; type: string; identifier?: string },
): Promise<{ device: Device; identifier: string }> {
  return req('/devices/register', { method: 'POST', body: JSON.stringify(data) });
}

export async function disableDevice(id: number): Promise<{ device: Device }> {
  return req(`/devices/${id}`, { method: 'PATCH', body: JSON.stringify({ is_active: false }) });
}

export async function enableDevice(id: number): Promise<{ device: Device }> {
  return req(`/devices/${id}`, { method: 'PATCH', body: JSON.stringify({ is_active: true }) });
}

export async function approveDevice(id: number, name?: string): Promise<{ device: Device }> {
  return req(`/devices/${id}/approve`, { method: 'PATCH', body: JSON.stringify({ name }) });
}

export async function rejectDevice(id: number): Promise<{ device: Device }> {
  return req(`/devices/${id}/reject`, { method: 'PATCH' });
}

export async function deleteDevice(id: number): Promise<void> {
  return req(`/devices/${id}`, { method: 'DELETE' });
}

// ── Order boards ──────────────────────────────────────────────────────────────
//
// The wall screens at /board. These are not Devices: a Device is a till or a
// KDS that a person signs in to, while a board is an unattended screen with
// its own read-only credential. Same page, separate concept — see
// App\Http\Controllers\Api\BoardController.

export interface OrderBoard {
  id: number;
  name: string;
  last_used_at: string | null;
  expires_at: string | null;
  created_at: string | null;
}

export async function fetchOrderBoards(): Promise<{ boards: OrderBoard[] }> {
  return req('/admin/boards');
}

/** The plaintext key comes back once, here, and is never retrievable again. */
export async function createOrderBoard(
  name: string,
): Promise<{ id: number; name: string; expires_at: string | null; token: string }> {
  return req('/admin/boards', { method: 'POST', body: JSON.stringify({ name }) });
}

export async function revokeOrderBoard(id: number): Promise<{ message: string }> {
  return req(`/admin/boards/${id}`, { method: 'DELETE' });
}

/**
 * Approve the six characters a screen is showing.
 *
 * The normal way to set up a television: nothing is typed on the TV, and no
 * key is ever displayed here — the screen collects its own within seconds.
 */
export async function claimOrderBoard(
  code: string,
  name: string,
): Promise<{ message: string; id: number; name: string }> {
  return req('/admin/boards/claim', { method: 'POST', body: JSON.stringify({ code, name }) });
}

// ── Waste Logs ────────────────────────────────────────────────────────────────

export interface WasteLog {
  id: number;
  item: { id: number; name: string } | null;
  inventory_item: { id: number; name: string } | null;
  quantity: number;
  unit: string | null;
  cost_estimate: number | null;
  reason: string;
  notes: string | null;
  logged_by: string | null;
  created_at: string;
}

export async function fetchWasteLogs(params?: { from?: string; to?: string; page?: number; per_page?: number }): Promise<{ data: WasteLog[]; meta: { current_page: number; last_page: number; total: number }; total_cost: number }> {
  const qs = new URLSearchParams();
  if (params?.from)     qs.set('from',     params.from);
  if (params?.to)       qs.set('to',       params.to);
  if (params?.page)     qs.set('page',     String(params.page));
  if (params?.per_page) qs.set('per_page', String(params.per_page));
  return req(`/waste-logs?${qs}`);
}

export async function createWasteLog(data: { item_id?: number; inventory_item_id?: number; quantity: number; unit?: string; cost_estimate?: number; reason: string; notes?: string }): Promise<{ waste_log: WasteLog }> {
  return req('/waste-logs', { method: 'POST', body: JSON.stringify(data) });
}

export interface WasteSummary {
  from: string | null;
  to: string | null;
  total_cost: number;
  total_entries: number;
  by_reason: Array<{ reason: string; entries: number; cost: number }>;
  daily_trend: Array<{ date: string; cost: number }>;
  top_items: Array<{ key: string; name: string; entries: number; cost: number }>;
}

export async function fetchWasteSummary(params: { from: string; to: string }): Promise<WasteSummary> {
  const qs = new URLSearchParams({ from: params.from, to: params.to });
  return req(`/waste-logs/summary?${qs}`);
}

// ── Print Jobs ────────────────────────────────────────────────────────────────

/**
 * UI-facing print job shape. Backend `PrintJob` model uses
 * `last_error` and `attempts`; we expose them as `error_message` and
 * `retry_count` (the UI's vocabulary) via the mapper below. The
 * controller also wraps the paginator as `{ jobs: {...} }` not
 * `{ data: [...] }`, which is why the Print Queue page used to render
 * permanently empty even when jobs existed.
 */
export interface PrintJob {
  id: number;
  order_id: number | null;
  order_number: string | null;
  type: string;
  status: 'queued' | 'pending' | 'printed' | 'failed' | string;
  printer_name: string | null;
  copies: number;
  payload: Record<string, unknown>;
  error_message: string | null;
  created_at: string;
  printed_at: string | null;
  retry_count: number;
}

type BackendPrintJobRow = {
  id: number;
  order_id?: number | null;
  order?: { id?: number; order_number?: string | null } | null;
  type: string;
  status: string;
  printer?: { name?: string | null } | null;
  printer_name?: string | null;
  attempts?: number | null;
  last_error?: string | null;
  payload?: Record<string, unknown> | null;
  created_at: string;
  printed_at?: string | null;
  copies?: number | null;
};

function mapPrintJob(row: BackendPrintJobRow): PrintJob {
  return {
    id: row.id,
    order_id: row.order_id ?? row.order?.id ?? null,
    order_number: row.order?.order_number ?? null,
    type: row.type,
    status: row.status as PrintJob['status'],
    printer_name: row.printer?.name ?? row.printer_name ?? null,
    copies: row.copies ?? 1,
    payload: row.payload ?? {},
    error_message: row.last_error ?? null,
    created_at: row.created_at,
    printed_at: row.printed_at ?? null,
    retry_count: row.attempts ?? 0,
  };
}

export async function fetchPrintJobs(params?: {
  status?: string;
  page?: number;
}): Promise<{ data: PrintJob[]; meta: { current_page: number; last_page: number; total: number } }> {
  const qs = new URLSearchParams();
  if (params?.status) qs.set('status', params.status);
  if (params?.page)   qs.set('page', String(params.page));
  const res = await req<{
    jobs: {
      data: BackendPrintJobRow[];
      current_page: number;
      last_page: number;
      total: number;
    };
  }>(`/print-jobs?${qs}`);
  return {
    data: (res.jobs?.data ?? []).map(mapPrintJob),
    meta: {
      current_page: res.jobs?.current_page ?? 1,
      last_page:    res.jobs?.last_page ?? 1,
      total:        res.jobs?.total ?? 0,
    },
  };
}

export async function retryPrintJob(id: number): Promise<{ print_job: PrintJob }> {
  // Controller returns `{ job: <PrintJob model> }` — wrap and rename
  // to the {print_job} shape the callers were already using.
  const res = await req<{ job: BackendPrintJobRow }>(`/print-jobs/${id}/retry`, { method: 'POST' });
  return { print_job: mapPrintJob(res.job) };
}

export interface UnitConversion {
  id: number;
  from_unit: string;
  to_unit: string;
  factor: number;
}

export async function getUnitConversions(): Promise<{ conversions: UnitConversion[] }> {
  return req('/unit-conversions');
}

export async function createUnitConversion(data: { from_unit: string; to_unit: string; factor: number }): Promise<{ conversion: UnitConversion }> {
  return req('/unit-conversions', { method: 'POST', body: JSON.stringify(data) });
}

export async function deleteUnitConversion(id: number): Promise<void> {
  await req(`/unit-conversions/${id}`, { method: 'DELETE' });
}

// ── Purchase units: the packs an item is bought in ───────────────────────────

/**
 * A way an item is bought. `base_units` is how many of the item's own unit are
 * inside one — an egg counted in pieces has a Tray of 30 and a Case of 210.
 *
 * Separate from unit conversions above, which are global by unit name and so
 * can only hold one meaning for "case" across the whole shop.
 */
export interface InventoryPurchaseUnit {
  id: number;
  name: string;
  base_units: number | string;
  /**
   * Not a pack of the item's own but a unit from Inventory → Unit Conversions
   * (kg against an item counted in g), offered as one so it needs no setting
   * up. Its id is negative and never sent; the line sends the unit name.
   */
  conversion?: boolean;
  /**
   * Whose box this is. Null means the pack belongs to the item and is offered
   * whichever brand is being bought — which is every pack defined before
   * brands existed. `brand_key` is the folded form used for matching.
   */
  brand?: string | null;
  brand_key?: string;
  /**
   * What one of these packs normally costs. Set in the item editor and then
   * kept true by purchasing: pay something else on a PO line and this follows.
   */
  default_unit_cost?: number | string | null;
  default_cost_updated_at?: string | null;
  /** The EAN on this pack, so a scan can say which size arrived. */
  barcode?: string | null;
}

/**
 * What an item was last bought as. Owner, 2026-09-07: "will the system
 * remember the latest price, brand… by default it should be selected the
 * latest." `purchase_unit_id` is null when the line was bought loose, or
 * when its pack has since been renamed, resized or deleted.
 */
export interface LastPurchase {
  brand: string | null;
  /** Per the item's own unit — the figure to compare between shops. */
  unit_cost: number;
  /** What one box cost, when it came in one. */
  pack_cost: number | null;
  purchase_unit_id: number | null;
  pack_name: string | null;
  pack_size: number | null;
  pack_quantity: number | null;
  purchase_date: string | null;
  supplier: string | null;
}

/**
 * A picture of one brand on the shelf. Owner, 2026-09-09: "can i upload a
 * pic of different brand of item to know which brand is this."
 */
export interface BrandPhoto {
  id: number;
  brand: string;
  /** Null for a brand written down but not photographed yet. */
  url: string | null;
  note: string | null;
  updated_at?: string | null;
}

/** Brand folded to lower case with spaces collapsed — the key photos come back under. */
export function brandKey(brand: string | null | undefined): string {
  return (brand ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export async function getPurchaseUnits(itemId: number): Promise<{
  base_unit: string;
  purchase_units: InventoryPurchaseUnit[];
  /** Units that convert into the item's own through Inventory → Unit Conversions, and what one holds. */
  unit_conversions?: { unit: string; base_units: number }[];
  /** Brands this item has been bought as, most recent first. */
  brands?: string[];
  /** Keyed by the folded brand, for the ones that have a picture. */
  brand_photos?: Record<string, BrandPhoto>;
  last_purchase?: LastPurchase | null;
}> {
  return req(`/inventory/${itemId}/purchase-units`);
}

export async function getBrandPhotos(itemId: number): Promise<{ item_id: number; photos: BrandPhoto[] }> {
  return req(`/inventory/${itemId}/brand-photos`);
}

/**
 * Save a brand for an item, with or without a picture of it.
 *
 * No file means the brand is recorded on its own — it still reaches the
 * buying screens as something to pick — and a picture already saved under
 * that brand is left where it is.
 */
export async function uploadBrandPhoto(
  itemId: number,
  brand: string,
  file?: File | null,
  note?: string,
): Promise<{ photo: BrandPhoto }> {
  const form = new FormData();
  form.append('brand', brand);
  // Audit, 2026-09-18: the phone photo went up as taken, so a 6 MB packet
  // shot hit the host's upload limit before the server could shrink it.
  // Same client-side step as every other picture the admin sends.
  if (file) form.append('photo', await prepareInventoryPicture(file));
  if (note) form.append('note', note);
  return req(`/inventory/${itemId}/brand-photos`, { method: 'POST', body: form });
}

async function prepareInventoryPicture(file: File): Promise<File> {
  const { prepareImageForUpload } = await import('../utils/prepareUpload');
  return prepareImageForUpload(file);
}

export async function deleteBrandPhoto(itemId: number, id: number): Promise<{ deleted: boolean }> {
  return req(`/inventory/${itemId}/brand-photos/${id}`, { method: 'DELETE' });
}

/** The item's own picture (owner, 2026-09-18: "not brand"). Uploading again replaces it. */
export async function uploadInventoryPhoto(itemId: number, file: File): Promise<{ item_id: number; photo_url: string | null }> {
  const form = new FormData();
  form.append('photo', await prepareInventoryPicture(file));
  return req(`/inventory/${itemId}/photo`, { method: 'POST', body: form });
}

export async function deleteInventoryPhoto(itemId: number): Promise<{ item_id: number; photo_url: null }> {
  return req(`/inventory/${itemId}/photo`, { method: 'DELETE' });
}

/**
 * Define a pack, either by how many base units it holds, or as a multiple of a
 * pack already defined ("a case is 7 trays"), which is how people describe a box.
 */
/**
 * The server refusing to resize a pack that already has this name (409). The
 * owner buys hotdog buns in packets of 6 and of 10; typing "Packet" for the
 * second used to turn the first into 10s without a word.
 */
export interface PackNameConflict {
  conflict: 'pack_name_in_use';
  message: string;
  existing: { id: number; name: string; base_units: number };
  requested_base_units: number;
  suggested_name: string;
}

export function packNameConflict(error: unknown): PackNameConflict | null {
  const body = (error as { body?: unknown } | null)?.body as PackNameConflict | undefined;
  return body?.conflict === 'pack_name_in_use' ? body : null;
}

export async function createPurchaseUnit(
  itemId: number,
  data: {
    name: string; base_units?: number; of_purchase_unit_id?: number; of_quantity?: number; barcode?: string;
    /** Whose box. Omitted, the pack belongs to the item rather than a brand. */
    brand?: string;
    /** What one pack normally costs. */
    default_unit_cost?: number;
    /** Yes, change the size of the pack that already has this name. */
    replace?: boolean;
  },
): Promise<{ purchase_unit: InventoryPurchaseUnit }> {
  return req(`/inventory/${itemId}/purchase-units`, { method: 'POST', body: JSON.stringify(data) });
}

/** Correct a pack that is already defined — its name, its amount, or both. */
export async function updatePurchaseUnit(
  itemId: number,
  id: number,
  data: {
    name?: string; base_units?: number; barcode?: string | null;
    brand?: string | null; default_unit_cost?: number | null;
  },
): Promise<{ purchase_unit: InventoryPurchaseUnit }> {
  return req(`/inventory/${itemId}/purchase-units/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

export async function deletePurchaseUnit(itemId: number, id: number): Promise<void> {
  await req(`/inventory/${itemId}/purchase-units/${id}`, { method: 'DELETE' });
}

// ── Inventory price history & cheapest supplier ───────────────────────────────

export interface InventoryPriceHistoryEntry {
  purchase_id: number | null;
  purchase_number?: string | null;
  supplier: string | null;
  unit_cost: number;
  quantity: number;
  purchase_date: string | null;
}

export async function getInventoryPriceHistory(id: number): Promise<{ history: InventoryPriceHistoryEntry[] }> {
  return req(`/inventory/${id}/price-history`);
}

export interface CheapestSupplier {
  id: number;
  name: string;
  min_cost: number;
}

export async function getInventoryCheapestSupplier(id: number): Promise<{ supplier: CheapestSupplier | null }> {
  return req(`/inventory/${id}/cheapest-supplier`);
}

/**
 * One way this item has been bought — a brand in a pack from a shop.
 *
 * `per_unit` is the only comparable number: a 500 ml tin against a 100 ml tin
 * is not a comparison until both are expressed per ml. `pack_price` is there
 * so the row is recognisable as the thing somebody carried in, never to be
 * compared against another row's.
 */
export interface InventoryPriceRow {
  brand: string | null;
  pack_name: string | null;
  pack_size: number | null;
  supplier: string | null;
  per_unit: number;
  pack_price: number | null;
  times: number;
  total_qty: number | null;
  last_bought: string | null;
  /** 'purchase' knows the pack; 'buying_list' is a shop run and does not. */
  source: 'purchase' | 'buying_list';
  is_cheapest: boolean;
}

export interface InventoryUsage {
  window_days: number;
  unit: string;
  received: number;
  used: number;
  written_off: number;
  added_back: number;
  on_hand: number;
  spend: number;
  average_price: number | null;
  value_used: number | null;
}

export interface InventoryCostUsage {
  item: {
    id: number;
    name: string;
    unit: string;
    on_hand: number;
    packs: Array<{ id: number; name: string; base_units: number }>;
  };
  prices: InventoryPriceRow[];
  usage: InventoryUsage;
  /** Keyed by the folded brand, for the ones that have a picture. */
  brand_photos?: Record<string, BrandPhoto>;
}

export async function getInventoryCostUsage(id: number, days = 90): Promise<InventoryCostUsage> {
  return req(`/inventory/${id}/cost-usage?days=${days}`);
}

// ── Stock count ───────────────────────────────────────────────────────────────

export interface StockCountEntry {
  inventory_item_id: number;
  quantity: number;
  notes?: string;
}

export async function submitStockCount(counts: StockCountEntry[]): Promise<{ adjustments: { item_id: number; difference: number; balance_after: number }[] }> {
  return req('/inventory/stock-count', { method: 'POST', body: JSON.stringify({ counts }) });
}

export async function createInventoryItem(data: {
  name: string;
  unit: string;
  /** Yes, add it even though an item already has this name. */
  allow_duplicate_name?: boolean;
  sku?: string;
  barcode?: string;
  current_stock?: number;
  reorder_point?: number;
  lead_days?: number | null;
  cover_days?: number | null;
  unit_cost?: number;
  is_active?: boolean;
  inventory_category_id?: number;
  preferred_supplier_id?: number;
  storage_location?: string;
  notes?: string;
  gst_rate_bp?: number;
}): Promise<{ item: InventoryItem }> {
  const res = await req<{ item: BackendInventoryRow }>('/inventory', {
    method: 'POST',
    body: JSON.stringify(data),
  });
  return { item: mapInventoryRow(res.item) };
}

/**
 * Remove an inventory item outright.
 *
 * The server refuses anything with history behind it — 409, with a message
 * naming what holds it — so this only ever succeeds on an item nothing has
 * touched. Everything else gets archived instead.
 */
/**
 * The server's answer when a new item's name is already in use. Owner,
 * 2026-09-09: "why 2 items in same name" — two Ghee rows, one with pack
 * sizes and one without. Not blocked, because only the person typing knows
 * whether this is a second thing that happens to share a name; not silent,
 * because a duplicate splits the stock count and the recipe link.
 */
export interface ItemNameConflict {
  message: string;
  conflict: 'inventory_item_name_in_use';
  existing: { id: number; name: string; unit: string; current_stock: number; is_active: boolean };
}

export function itemNameConflict(error: unknown): ItemNameConflict | null {
  const body = (error as { body?: unknown } | null)?.body as ItemNameConflict | undefined;
  return body?.conflict === 'inventory_item_name_in_use' ? body : null;
}

export async function deleteInventoryItem(id: number): Promise<{ deleted: boolean }> {
  return req(`/inventory/${id}`, { method: 'DELETE' });
}

export async function updateInventoryItem(
  id: number,
  data: Partial<{
    name: string;
    unit: string;
    sku: string | null;
    barcode: string | null;
    reorder_point: number | null;
    reorder_quantity: number | null;
    lead_days: number | null;
    cover_days: number | null;
    restock_snoozed_until: string | null;
    restock_excluded: boolean;
    unit_cost: number | null;
    inventory_category_id: number | null;
    preferred_supplier_id: number | null;
    storage_location: string | null;
    notes: string | null;
    is_active: boolean;
    requestable: boolean;
    is_label_ingredient: boolean;
    gst_rate_bp: number;
  }>,
): Promise<{ item: InventoryItem }> {
  const res = await req<{ item: BackendInventoryRow }>(`/inventory/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
  return { item: mapInventoryRow(res.item) };
}

export async function resolveReorderAlert(id: number): Promise<{ message: string }> {
  return req(`/inventory/reorder-alerts/${id}/resolve`, { method: 'POST' });
}

export type StockMovementRow = {
  id: number;
  type: string;
  quantity: number;
  balance_after: number | null;
  unit_cost: number | null;
  reference_type: string | null;
  reference_id: number | null;
  notes: string | null;
  created_at: string;
  user?: { id: number; name: string } | null;
};

export async function fetchInventoryItemDetail(
  id: number,
  params?: { page?: number; per_page?: number },
): Promise<{
  item: InventoryItem;
  movements: { data: StockMovementRow[]; current_page: number; last_page: number; total: number };
}> {
  const qs = new URLSearchParams();
  if (params?.page) qs.set('page', String(params.page));
  if (params?.per_page) qs.set('per_page', String(params.per_page));
  const res = await req<{
    item: BackendInventoryRow;
    movements: { data: StockMovementRow[]; current_page: number; last_page: number; total: number };
  }>(`/inventory/${id}?${qs}`);
  return {
    item: mapInventoryRow(res.item),
    movements: res.movements ?? { data: [], current_page: 1, last_page: 1, total: 0 },
  };
}

// ── Prepared stock (menu items) ───────────────────────────────────────────────

export interface PreparedStockRow {
  item_id: number;
  variant_id: number | null;
  name: string;
  stock: number;
  low_stock_threshold: number;
}

export async function fetchPreparedStock(): Promise<{ items: PreparedStockRow[] }> {
  return req('/prepared-stock');
}

export async function adjustPreparedStock(
  itemId: number,
  data: { delta: number; variant_id?: number | null; notes?: string },
): Promise<{ message: string; item: PreparedStockRow }> {
  return req(`/items/${itemId}/prepared-stock/adjust`, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// ── Suppliers CRUD ────────────────────────────────────────────────────────────

export interface Supplier {
  id: number;
  name: string;
  contact_name: string | null;
  phone: string | null;
  /**
   * Other numbers for the same shop. `phone` stays the main one — an invoice
   * is sent to it — and these sit beside it (owner, 2026-09-08).
   */
  extra_phones: string[] | null;
  email: string | null;
  address: string | null;
  payment_terms: string | null;
  /*
   * Where to send their money (owner, 2026-09-08). The number alone does not
   * pay anybody here: two banks issue account numbers, and the name on the
   * account is often the shopkeeper's rather than the shop's.
   */
  bank_name: string | null;
  bank_account_name: string | null;
  bank_account_number: string | null;
  /** Stock audit 2026-09-03 (S6): days from order to delivery, per vendor. */
  lead_days: number | null;
  notes: string | null;
  is_active: boolean;
  created_at?: string;
}

export async function fetchSuppliers(params?: { search?: string; active_only?: boolean; page?: number }): Promise<{
  data: Supplier[];
  meta: { current_page: number; last_page: number; total: number };
}> {
  const qs = new URLSearchParams();
  if (params?.search) qs.set('search', params.search);
  if (params?.active_only) qs.set('active_only', '1');
  if (params?.page) qs.set('page', String(params.page));
  const res = await req<{ suppliers: { data: Supplier[]; current_page: number; last_page: number; total: number } }>(
    `/suppliers?${qs}`,
  );
  return {
    data: res.suppliers?.data ?? [],
    meta: {
      current_page: res.suppliers?.current_page ?? 1,
      last_page: res.suppliers?.last_page ?? 1,
      total: res.suppliers?.total ?? 0,
    },
  };
}

export async function createSupplier(data: {
  name: string;
  contact_name?: string;
  phone?: string;
  extra_phones?: string[];
  email?: string;
  bank_name?: string;
  bank_account_name?: string;
  bank_account_number?: string;
  lead_days?: number | null;
}): Promise<{ supplier: Supplier }> {
  return req('/suppliers', { method: 'POST', body: JSON.stringify(data) });
}

export async function updateSupplier(id: number, data: Partial<{
  name: string;
  contact_name: string;
  phone: string;
  extra_phones: string[];
  email: string;
  bank_name: string;
  bank_account_name: string;
  bank_account_number: string;
  lead_days: number | null;
  payment_terms: string | null;
  address: string | null;
  notes: string | null;
  is_active: boolean;
}>): Promise<{ supplier: Supplier }> {
  return req(`/suppliers/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
}

export async function deleteSupplier(id: number): Promise<void> {
  await req(`/suppliers/${id}`, { method: 'DELETE' });
}

/** Another name of an inventory item: what a shop or a bill calls it ("Kundi Big" for bread crumbs). */
export type ItemOtherName = { id: number; text: string; unit: string | null; uses: number; source: 'typed' | 'learned' };

export async function getItemOtherNames(itemId: number): Promise<{ names: ItemOtherName[] }> {
  return req(`/inventory/${itemId}/names`);
}

/** `move` takes the name from the item that has it: one name means one item. */
export async function addItemOtherName(itemId: number, text: string, move = false): Promise<{ names: ItemOtherName[] }> {
  return req(`/inventory/${itemId}/names`, { method: 'POST', body: JSON.stringify({ text, move }) });
}

export async function removeItemOtherName(itemId: number, id: number): Promise<{ names: ItemOtherName[] }> {
  return req(`/inventory/${itemId}/names/${id}`, { method: 'DELETE' });
}
