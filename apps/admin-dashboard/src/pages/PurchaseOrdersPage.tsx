import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { approvePurchase, cancelPurchase, deletePurchase, undoPurchaseReceipt, updatePurchaseLines, receivePurchase, updatePurchase, getPurchaseSuggestions, createPurchaseFromSuggest, createPurchase, fetchPurchases, fetchSuppliers, importPurchaseCsv, uploadPurchaseReceipt, getPurchaseUnits, createPurchaseUnit, createInventoryItem, getSupplierFrequentItems, type SupplierFrequentItem, type Purchase, type PurchaseSuggestions, type Supplier, type InventoryPurchaseUnit, type LastPurchase } from '../api';
import {
  Badge, Btn, Card, EmptyState, ErrorMsg, Modal, ModalActions, PageHeader, PageShell, Select, Spinner, TableCard, TD, TH, InlineIcon,
} from '../components/SharedUI';
import { SortFilterHead, useSortFilter } from '../components/TableControls';
import { ItemSearch, type InventoryItemSelection } from '../components/ItemSearch';
import { PickOrType } from '../components/PickOrType';
import { BrandThumb } from '../components/BrandPhotos';
import { ItemThumb } from '../components/InventoryItemPhoto';
import { brandKey, type BrandPhoto } from '../api/operations';
import { usePageTitle } from '../hooks/usePageTitle';
import { useIsMobile } from '../hooks/useIsMobile';
import { useCurrentUserPermissions } from '../hooks/usePermissions';
import { ScanSheet } from '../components/ScanSheet';
import { BillsToCheck, viewBill } from '../components/purchasebills/BillsToCheck';
import type { BillData, BillLine, PurchaseBill } from '../api/purchasing';
import { countScannedItem } from '../utils/receivingScan';
import { asPacks, describePack, tidyNumber } from '../utils/packDetails';

/**
 * What an edit line comes to in the item's own unit: the typed quantity times
 * the size of the chosen pack. Null when the quantity is not yet a number, so
 * a half-typed box says nothing rather than "= 0".
 */
/**
 * The packs on offer for one brand: that brand's own, then the item's shared
 * ones, and within each a priced pack before an unpriced one.
 *
 * Mirrors BrandPackDefaults::packsFor on the server so the box the buying
 * screen opens on is the box the server would have picked.
 */
export function packsForBrand(packs: InventoryPurchaseUnit[], brand: string): InventoryPurchaseUnit[] {
  const key = brandKey(brand);
  return packs
    .filter((p) => {
      const own = (p.brand_key ?? '') === '';
      return own || (key !== '' && p.brand_key === key);
    })
    .sort((a, b) => {
      const mine = ((b.brand_key ?? '') !== '' ? 1 : 0) - ((a.brand_key ?? '') !== '' ? 1 : 0);
      if (mine !== 0) return mine;
      const priced = (a.default_unit_cost == null ? 1 : 0) - (b.default_unit_cost == null ? 1 : 0);
      if (priced !== 0) return priced;
      return a.name.localeCompare(b.name);
    });
}

/**
 * What a line opens on for one item bought as one brand: the box, and what
 * one of them costs. Null when nothing is on file for that brand.
 *
 * Owner, 2026-09-12: "In po, when brand is selected, its defaults should
 * appear." The register the item editor keeps — each brand's packs and what
 * they usually cost — is what the owner set up and what every purchase
 * corrects, so it comes first. What was last paid is the fallback for a brand
 * nobody has priced.
 *
 * In order:
 *   1. the box this brand was last bought in, if it still exists — at the
 *      register's price for it when there is one (the last purchase already
 *      corrected that, and it may have been edited since), else at what was
 *      paid;
 *   2. the brand's own priced pack;
 *   3. loose, at the last price, when that is how this brand was last bought;
 *   4. a shared priced pack.
 */
export function lineOpening(
  packs: InventoryPurchaseUnit[],
  brand: string,
  last: LastPurchase | null,
): { pack: InventoryPurchaseUnit | null; price: number | null } | null {
  const key = brandKey(brand);
  const offered = packsForBrand(packs, brand);
  const lastWasThisBrand = last !== null && brandKey(last.brand) === key;
  const priceOf = (p: InventoryPurchaseUnit): number | null =>
    (p.default_unit_cost == null ? null : Number(p.default_unit_cost));

  if (lastWasThisBrand && last.purchase_unit_id != null) {
    const box = offered.find((p) => p.id === last.purchase_unit_id);
    if (box) return { pack: box, price: priceOf(box) ?? last.pack_cost };
  }
  // Last bought by a converted unit ("2 kg" of an item counted in g): the
  // same unit again, at what a kilo cost.
  if (lastWasThisBrand && last.purchase_unit_id == null && last.pack_name) {
    const named = last.pack_name.trim().toLowerCase();
    const conv = offered.find((p) => p.conversion && p.name.trim().toLowerCase() === named && Number(p.base_units) === Number(last.pack_size));
    if (conv) return { pack: conv, price: last.pack_cost };
  }
  const own = key === '' ? undefined : offered.find((p) => p.brand_key === key && p.default_unit_cost != null);
  if (own) return { pack: own, price: priceOf(own) };
  if (lastWasThisBrand && last.purchase_unit_id == null) {
    return { pack: null, price: last.unit_cost };
  }
  const shared = offered.find((p) => (p.brand_key ?? '') === '' && p.default_unit_cost != null);
  if (shared) return { pack: shared, price: priceOf(shared) };
  return null;
}

/**
 * The item's own packs, then the units Inventory → Unit Conversions converts
 * into its own, offered as packs that need no setting up. Owner, 2026-10-05:
 * "unit conversion is there but when i select kg every time i have to enter
 * the conversion." A conversion pack has a negative id (never sent: the line
 * sends the unit name) and no brand, so every brand is offered it; an item's
 * own pack by the same name comes first and wins by name.
 */
export function packsWithConversions(
  packs: InventoryPurchaseUnit[],
  conversions: { unit: string; base_units: number }[] | undefined,
): InventoryPurchaseUnit[] {
  const names = new Set(packs.map((p) => p.name.trim().toLowerCase()));
  const extra: InventoryPurchaseUnit[] = [];
  (conversions ?? []).forEach((c, i) => {
    const key = c.unit.trim().toLowerCase();
    if (!key || names.has(key) || !(Number(c.base_units) > 0)) return;
    names.add(key);
    extra.push({ id: -(i + 1), name: c.unit, base_units: c.base_units, brand: null, brand_key: '', conversion: true });
  });
  return [...packs, ...extra];
}

/** The pack's id for a line's payload, or the unit name when it is a conversion. */
export function packPayload(pack: InventoryPurchaseUnit | null): { purchase_unit_id?: number; unit?: string } {
  if (!pack) return {};
  return pack.conversion ? { unit: pack.name } : { purchase_unit_id: pack.id };
}

function editLineBase(line: { quantity: string; purchase_unit_id: string; packs: InventoryPurchaseUnit[] }): number | null {
  const qty = parseFloat(line.quantity);
  if (!Number.isFinite(qty) || qty <= 0) return null;
  const pack = line.packs.find((p) => String(p.id) === line.purchase_unit_id);
  if (!pack) return null; // already in the item's own unit — nothing to convert
  return Number((qty * Number(pack.base_units)).toFixed(4));
}
import { today, enteredOn, enteredAt } from '../utils/dateHelpers';
import { mvr } from '../utils/fmt';
import { Camera, FolderOpen, Lightbulb, Paperclip, Upload, RefreshCw, X, Check } from 'lucide-react';
import { inputFont } from '../utils/cssVars';

type ManualPoLine = {
  selection: InventoryItemSelection | null;
  quantity: string;
  unit_cost: string;
  /**
   * The unit as typed: "kg", "case", "box". Empty means the item's own unit.
   *
   * Text rather than a chosen id because the owner's question was simply "is
   * it case, box, kg" — you say what you bought it by, and the line works out
   * whether that is the item's own unit or a pack of them.
   */
  unitText: string;
  /** Packs defined for the picked item, loaded when it is picked. */
  packs: InventoryPurchaseUnit[];
  /** What this item was last bought as, or null before the first purchase. */
  last: LastPurchase | null;
  /**
   * An inline "define a pack" form, open on this line.
   *
   * Packs can also be managed from Inventory, but nobody goes looking there
   * while entering a purchase. The moment you need one is the moment you are
   * typing "1 case", so it can be created without leaving the order.
   */
  /** How many base units are in the typed pack, while it is being defined. */
  newPackQty: string;
  /**
   * An inline "the item is not on the list" form.
   *
   * Buying something for the first time should not mean abandoning a
   * half-typed order to go and create the item on another page. Name and unit
   * are all the inventory record needs; everything else has a sane default.
   */
  newItem: { name: string; unit: string } | null;
  /**
   * Whether the person has typed in the price or the unit box. A box the
   * screen filled — from the last purchase, or from a brand's register — is
   * the screen's to refill when the brand changes; one they typed is theirs.
   */
  costTyped: boolean;
  unitTyped: boolean;
  /** Which brand this purchase is, free text. */
  brand: string;
  /** Brands this item has been bought as before, offered as suggestions. */
  brands: string[];
  /** A picture of each brand on the shelf, keyed by the folded brand name. */
  brandPhotos: Record<string, BrandPhoto>;
  /**
   * The typed price has 8% GST inside it that comes back (owner, 2026-09-07:
   * "some items are eligible for GST return"). Pre-filled from the item;
   * a line can say otherwise for the shop it came from.
   */
  gst: boolean;
  /**
   * What the bill said, when the line was read from one (Read bills). Kept
   * beside the boxes so the person checking can hold the two together, and
   * so a line with no item yet still says what it is.
   */
  bill?: Pick<BillLine, 'name' | 'quantity' | 'unit' | 'unit_price' | 'amount' | 'unsure' | 'check' | 'inner_per_unit' | 'each_size' | 'each_unit'>;
  /**
   * A charge, not stock (owner, 2026-12-05: a shop's bag charge on the bill): a bag, delivery,
   * a fee. It is in the order's total and nothing goes on the shelf; the amount is `unit_cost`.
   */
  charge?: { name: string } | null;
};

/** "2 carton × MVR 180.00 = MVR 360.00", as read off the bill. */
export function billLineText(b: NonNullable<ManualPoLine['bill']>): string {
  return `${tidyNumber(b.quantity)}${b.unit ? ` ${b.unit}` : ''} × ${mvr(b.unit_price)} = ${mvr(b.amount)}`;
}

/** A bill's lines as lines of the manual order, every figure the person's to change. */
export function linesFromBill(lines: BillLine[], canAddItems: boolean): ManualPoLine[] {
  return lines.map((b) => b.charge ? {
    ...blankManualLine(),
    charge: { name: b.new_name || b.name },
    quantity: '1',
    unit_cost: String(b.amount),
    gst: b.gst,
    costTyped: true,
    bill: { name: b.name, quantity: b.quantity, unit: b.unit, unit_price: b.unit_price, amount: b.amount, unsure: b.unsure, check: b.check, inner_per_unit: b.inner_per_unit, each_size: b.each_size, each_unit: b.each_unit },
  } : ({
    ...blankManualLine(),
    selection: b.item ? { id: b.item.id, label: b.item.name, item: b.item } : null,
    // No item on file: the "not on the list" form opens with a name to start from.
    newItem: !b.item && canAddItems ? { name: b.new_name || b.name, unit: b.new_unit } : null,
    quantity: String(b.quantity),
    unit_cost: String(b.unit_price),
    unitText: b.unit,
    // The brand on the bill; none read, the last one bought fills in as on any line.
    brand: b.brand ?? '',
    // The bill said how many are in the pack: the "what is a carton?" box comes filled.
    // Worked out from the pack's make-up on the bill (24 × 340 g) comes first; never a size the bill gave in another unit.
    newPackQty: (b.check?.how === 'sized' || b.check?.how === 'typed') && b.check.per
      ? String(b.check.per)
      : b.pack_size && b.pack_size > 0 && !(b.check && b.check.how === 'unknown') ? String(b.pack_size) : '',
    gst: b.gst,
    // The bill's price and unit are this purchase's: the last purchase's must not replace them.
    costTyped: true,
    unitTyped: true,
    bill: { name: b.name, quantity: b.quantity, unit: b.unit, unit_price: b.unit_price, amount: b.amount, unsure: b.unsure, check: b.check, inner_per_unit: b.inner_per_unit, each_size: b.each_size, each_unit: b.each_unit },
  }));
}

/** "1 ctn = 24 packs of 340 g": what the bill says the pack is made of, or null when it does not. */
export function billPackText(b: NonNullable<ManualPoLine['bill']>): string | null {
  if (!b.inner_per_unit || !b.each_size) return null;
  const each = `${tidyNumber(b.each_size)} ${b.each_unit ?? ''}`.trim();
  return b.inner_per_unit > 1 ? `1 ${b.unit || 'pack'} = ${tidyNumber(b.inner_per_unit)} packs of ${each}.` : `Each is ${each}.`;
}

/** A bill that may already be entered, in words: which order it resembles and why. */
export function billSeenText(seen: NonNullable<BillData['seen_before']>): string {
  const when = seen.purchase_date ? ` (${seen.purchase_date})` : '';
  const end = ' Create this one only if it is a different bill.';
  if (seen.why === 'waiting') return `The same date and item amounts are on another bill waiting on this list. It may be the same bill sent twice.${end}`;
  const order = seen.purchase_number ? `purchase order ${seen.purchase_number}${when}` : `a purchase${when}`;
  if (seen.why === 'same') return `This may already be entered: the same date and the same item amounts are on ${order}.${end}`;
  return `A purchase with this bill number is already on file${when}.${end}`;
}

/** The price of one gram is cents and less: shown with the decimals it needs. */
const smallMvr = (v: number): string => (v >= 1 || v === 0 ? mvr(v) : `MVR ${parseFloat(v.toFixed(4))}`);

/**
 * What a bill's line was read as in the item's own unit, and a warning when its price is far from the item's
 * last purchase, which is most often a unit read wrong (2 kg taken as 2 g).
 */
export function billCheckText(b: NonNullable<ManualPoLine['bill']>): { goesIn: string | null; price: string | null } {
  const c = b.check;
  if (!c) return { goesIn: null, price: null };
  const goesIn = c.how !== 'own' && c.how !== 'unknown' && c.quantity != null && c.unit_cost != null
    ? `Goes in as ${tidyNumber(c.quantity)} ${c.own} at ${smallMvr(c.unit_cost)} a ${c.own}.`
    : null;
  const price = c.price_off && c.last_cost != null && c.times != null
    ? `Last time it cost ${smallMvr(c.last_cost)} a ${c.own}: the bill's price is about ${tidyNumber(c.times)} times ${c.price_off === 'high' ? 'more' : 'less'}. Check the quantity and the unit.`
    : null;
  return { goesIn, price };
}

const blankManualLine = (): ManualPoLine => ({
  selection: null, quantity: '1', unit_cost: '0', unitText: '', packs: [], last: null, newPackQty: '',
  newItem: null, brand: '', brands: [], brandPhotos: {}, gst: false, costTyped: false, unitTyped: false,
});

/**
 * The register's word on the box in the unit box: what one usually costs
 * and since when. Typing something else on the line is what updates it
 * (owner, 2026-09-12), so the figure is worth saying out loud.
 */
export function usualPriceNote(line: Pick<ManualPoLine, 'unitText' | 'packs'>): string | null {
  const pack = linePack(line as ManualPoLine);
  if (!pack || pack.default_unit_cost == null) return null;
  const whose = pack.brand ? `${pack.brand}'s ${pack.name.toLowerCase()}` : `A ${pack.name.toLowerCase()}`;
  const since = pack.default_cost_updated_at
    ? ` (priced ${new Date(pack.default_cost_updated_at).toLocaleDateString()})`
    : '';
  return `${whose} usually costs ${mvr(Number(pack.default_unit_cost))}${since} — pay something else and that updates.`;
}

/** One line, as a row: brand, how many of what, at what. */
export function lineSummaryText(line: Pick<ManualPoLine, 'selection' | 'brand' | 'quantity' | 'unitText' | 'unit_cost' | 'packs'>): string {
  if (!line.selection) return 'Tap to pick an item';
  const unit = line.unitText.trim() || line.selection.item.unit;
  const cost = parseFloat(line.unit_cost);
  const parts = [
    line.brand.trim(),
    `${line.quantity || '?'} ${unit} × ${Number.isFinite(cost) ? mvr(cost) : 'price?'}`,
  ].filter(Boolean);
  if (needsPackSize(line as ManualPoLine)) parts.push(`what is a ${unit.toLowerCase()}?`);
  return parts.join(' · ');
}

/** Under a usual item's name: what was bought last time, so the tap is informed. */
export function frequentTileNote(fi: SupplierFrequentItem): string {
  const qty = fi.last_quantity != null ? tidyNumber(fi.last_quantity) : null;
  const what = fi.last_pack_name ?? fi.item.unit;
  const price = fi.last_pack_cost != null
    ? mvr(fi.last_pack_cost)
    : fi.last_unit_cost != null ? `${mvr(fi.last_unit_cost)}/${fi.item.unit}` : null;
  return [qty ? `last ${qty} ${what}` : null, price, fi.last_brand].filter(Boolean).join(' · ');
}

/**
 * Whether a manual PO was paid when it was bought (owner, 2026-10-23: a
 * shop paid at the counter showed as owed once the goods were received).
 * Most manual POs are paid on the spot, so the last choice is kept for the
 * next one on this device.
 */
type ManualPaid = 'full' | 'part' | 'none';
type ManualPaidMethod = 'cash' | 'transfer' | 'other';
const MANUAL_PAID_KEY = 'purchases.manual_paid';

function lastManualPaid(): { paid: ManualPaid; method: ManualPaidMethod } {
  try {
    const saved = JSON.parse(localStorage.getItem(MANUAL_PAID_KEY) ?? 'null') as { paid?: string; method?: string } | null;
    const paid = (['full', 'part', 'none'] as const).find((p) => p === saved?.paid) ?? 'full';
    const method = (['cash', 'transfer', 'other'] as const).find((m) => m === saved?.method) ?? 'cash';
    return { paid, method };
  } catch {
    return { paid: 'full', method: 'cash' };
  }
}

function rememberManualPaid(paid: ManualPaid, method: ManualPaidMethod): void {
  try { localStorage.setItem(MANUAL_PAID_KEY, JSON.stringify({ paid, method })); } catch { /* private window */ }
}

/** The boxes on the manual order, all one shape. */
const manualBoxStyle: React.CSSProperties = {
  width: '100%', padding: '8px 10px', borderRadius: 10, border: '1.5px solid var(--color-border)',
  fontSize: 13, fontFamily: 'inherit', boxSizing: 'border-box',
  background: 'var(--color-surface)', color: 'var(--color-text)',
};

/** The pack the typed unit names, if the item has one by that name. */
function linePack(line: ManualPoLine): InventoryPurchaseUnit | null {
  const typed = line.unitText.trim().toLowerCase();
  if (!typed) return null;
  return line.packs.find((p) => p.name.trim().toLowerCase() === typed) ?? null;
}

/**
 * What the unit box offers: the item's own unit, then the packs of the brand
 * on the line (its own before the shared ones, priced before unpriced —
 * `packsForBrand`), then the common words. Names only, because the name is
 * the value: `linePack` resolves whatever is typed by name.
 */
export function unitChoices(line: Pick<ManualPoLine, 'selection' | 'packs' | 'brand'>): Array<{ value: string; label: string }> {
  const seen = new Set<string>();
  const out: Array<{ value: string; label: string }> = [];
  const add = (name: string) => {
    const key = name.trim().toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ value: name, label: name });
  };
  if (line.selection) add(line.selection.item.unit);
  for (const p of packsForBrand(line.packs, line.brand)) add(p.name);
  for (const u of UNIT_SUGGESTIONS) add(u);
  return out;
}

/** Buying in the item's own unit — nothing to convert. */
function isBaseUnit(line: ManualPoLine): boolean {
  const typed = line.unitText.trim().toLowerCase();
  if (!typed) return true;
  return typed === (line.selection?.item.unit ?? '').trim().toLowerCase();
}

/**
 * A unit was typed that this item has never been bought by.
 *
 * "case" means nothing on its own; the line cannot price an egg until
 * somebody says how many are in one. So the size is asked for right here
 * rather than the purchase saving with a word nobody can convert.
 */
function needsPackSize(line: ManualPoLine): boolean {
  return !!line.selection && !isBaseUnit(line) && linePack(line) === null;
}

/** How many of the item's own unit one of the chosen packs holds. */
function packSize(line: ManualPoLine): number {
  const pack = linePack(line);
  return pack ? Number(pack.base_units) : 1;
}

/**
 * What a line costs, or null when it is not yet a real line.
 *
 * Null rather than zero on purpose: a line with no item picked, or a
 * half-typed number, is unknown rather than free, and showing MVR 0.00 for it
 * would quietly understate the order total sitting right below.
 *
 * The quantity counts packs when one is chosen, and the cost is the price of a
 * pack, so this multiplication is the money either way. The conversion to the
 * item's own unit is a separate question, answered by `manualLineBase`.
 */
function manualLineTotal(line: ManualPoLine): number | null {
  if (line.charge) {
    const amount = parseFloat(line.unit_cost);
    return line.charge.name.trim() !== '' && Number.isFinite(amount) && amount > 0 ? amount : null;
  }
  if (!line.selection) return null;
  const qty = parseFloat(line.quantity);
  const cost = parseFloat(line.unit_cost);
  if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(cost) || cost < 0) return null;
  return qty * cost;
}

/**
 * What the line puts on the shelf and what one of them costs.
 *
 * One case at MVR 415, with a case holding 210, is 210 pieces at MVR 1.976190.
 * The per-unit figure is derived from the total rather than the other way
 * round, matching the server, so the preview cannot promise a different price
 * from the one that gets stored.
 */
function manualLineBase(line: ManualPoLine): { quantity: number; unitCost: number } | null {
  const total = manualLineTotal(line);
  if (total === null) return null;
  const qty = parseFloat(line.quantity) * packSize(line);
  if (!Number.isFinite(qty) || qty <= 0) return null;
  return { quantity: qty, unitCost: total / qty };
}

/** Common units, offered as suggestions rather than imposed as a fixed list. */
const UNIT_SUGGESTIONS = [
  'piece', 'kg', 'g', 'litre', 'ml', 'dozen',
  // Packs. Typing one of these against an item asks what it holds, once.
  'case', 'box', 'tray', 'carton', 'sack', 'packet', 'bottle', 'bag',
];

const lineLabelStyle: React.CSSProperties = {
  display: 'block', fontSize: 11, fontWeight: 700, letterSpacing: '0.02em',
  color: 'var(--color-text-secondary)', marginBottom: 4,
};

const STATUS_COLOR: Record<string, string> = {
  draft:    'gray',
  ordered:  'blue',
  partial:  'yellow',
  received: 'green',
  cancelled:'red',
};

const STATUS_OPTIONS = [
  { value: 'all', label: 'All Statuses' },
  { value: 'draft',     label: 'Draft'     },
  { value: 'ordered',   label: 'Ordered'   },
  { value: 'partial',   label: 'Partial'   },
  { value: 'received',  label: 'Received'  },
  { value: 'cancelled', label: 'Cancelled' },
];

/**
 * `embedded`: rendered as a tab of Purchasing, which already draws the page
 * shell and header. Nothing else changes — same state, same actions.
 */
export function PurchaseOrdersPage({ embedded = false }: { embedded?: boolean } = {}) {
  usePageTitle(embedded ? 'Purchasing · Purchase orders' : 'Purchase Orders');
  // Defining a pack is stock setup, so only offer it to whoever may do that.
  const { can } = useCurrentUserPermissions();
  const canManageStock = can('inventory.manage');
  /*
   * Owner, 2026-09-06: "still i dont see po Del/edit option." They were there,
   * in the eighth column of a table 802px wide inside a 356px scroller — the
   * Edit button started 725px in, four columns past the right edge, with
   * nothing to suggest the table scrolled sideways at all. On a phone the
   * orders become cards, and the actions come with them.
   */
  const isMobile = useIsMobile();
  const [searchParams, setSearchParams] = useSearchParams();
  const [purchases, setPurchases]         = useState<Purchase[]>([]);
  const poCtl = useSortFilter(purchases, [
    { key: 'number', label: 'PO Number', get: (po) => po.purchase_number },
    { key: 'supplier', label: 'Supplier', get: (po) => po.supplier?.name ?? po.supplier_name_text ?? '' },
    { key: 'status', label: 'Status', kind: 'select', get: (po) => po.status },
    { key: 'total', label: 'Total', kind: 'number', get: (po) => Number(po.total ?? po.subtotal ?? 0) },
    { key: 'date', label: 'PO Date', get: (po) => po.purchase_date },
    { key: 'entered', label: 'Entered', get: (po) => po.created_at },
    { key: 'expected', label: 'Exp. Delivery', get: (po) => po.expected_delivery_date },
    { key: 'items', label: 'Items', kind: 'number', get: (po) => po.items?.length ?? 0 },
    { key: 'actions', label: 'Actions' },
  ], 'purchase-orders');
  const [loading, setLoading]             = useState(true);
  const [error, setError]                 = useState('');
  const [suggestions, setSuggestions]     = useState<PurchaseSuggestions | null>(null);
  const [sugLoading, setSugLoading]       = useState(false);
  const [statusFilter, setStatus]         = useState('all');
  const [search, setSearch]               = useState(() => searchParams.get('search') ?? '');
  const [debouncedSearch, setDebouncedSearch] = useState(() => (searchParams.get('search') ?? '').trim());
  const autoOpenedFor = useRef<string | null>(null);
  const [detail, setDetail]               = useState<Purchase | null>(null);
  const [rejectId, setRejectId]           = useState<number | null>(null);
  const [rejectReason, setRejectReason]   = useState('');
  const [actionLoading, setActionLoading] = useState(false);
  const [toast, setToast]                 = useState('');
  // per-item receive quantities (purchase_item_id → qty)
  const [receiveQtys, setReceiveQtys]     = useState<Record<number, number>>({});
  const [receiveNotes, setReceiveNotes]   = useState('');
  // Receiving by scan: a gun into the box, or the camera. Owner, 2026-09-02.
  const [scanCode, setScanCode] = useState('');
  const [scanMsg, setScanMsg] = useState('');
  const [scanCamera, setScanCamera] = useState(false);
  const applyScan = (code: string) => {
    if (!detail) return;
    const r = countScannedItem(detail.items ?? [], receiveQtys, code);
    setReceiveQtys(r.qtys);
    setScanMsg(r.message);
    setScanCode('');
  };
  const [gstForm, setGstForm] = useState({
    is_input_tax_claimable: false,
    supplier_tin: '',
    supplier_invoice_no: '',
    supplier_invoice_date: '',
    revenue_or_capital: 'revenue' as 'revenue' | 'capital',
  });

  const [creatingPoFor, setCreatingPoFor] = useState<number | null>(null);

  // Manual PO
  const [showManualPo, setShowManualPo] = useState(false);
  const [manualSuppliers, setManualSuppliers] = useState<Supplier[]>([]);
  const [manualPoForm, setManualPoForm] = useState({
    // One seller field. Type a name; picking an existing one off the list is
    // just a faster way to type it. The server turns the name into a supplier.
    supplier_name_text: '',
    purchase_date: today(),
    notes: '',
    lines: [blankManualLine()] as ManualPoLine[],
    paid: lastManualPaid().paid as ManualPaid,
    paid_method: lastManualPaid().method as ManualPaidMethod,
    paid_amount: '',
  });
  /** The bill the open order was read from (Read bills), or null for one typed by hand. */
  const [billFor, setBillFor] = useState<PurchaseBill | null>(null);
  const [billsKey, setBillsKey] = useState(0);
  const [manualPoSaving, setManualPoSaving] = useState(false);
  const [manualPoError, setManualPoError] = useState('');

  // Totals for the manual PO card, recomputed as you type.
  const manualPoTotal = manualPoForm.lines.reduce((sum, l) => sum + (manualLineTotal(l) ?? 0), 0);
  const manualPoIncompleteLines = manualPoForm.lines.filter((l) => manualLineTotal(l) === null).length;

  /*
   * Which line is open for editing. Owner, 2026-09-14: "when more than one
   * item is there now its difficult." Every line used to show every box;
   * now one is open and the rest are a row each. A new line opens itself.
   */
  const [openLine, setOpenLine] = useState<number | null>(0);

  /*
   * What this shop usually sells us. Owner, 2026-09-14: "when shop is
   * selected, its most frequent item appears for easier selection." Looked
   * up once the typed name is a shop on file, a beat after typing stops.
   */
  const [frequent, setFrequent] = useState<{ supplierId: number; items: SupplierFrequentItem[] } | null>(null);
  const [frequentLoading, setFrequentLoading] = useState(false);
  const matchedSupplier = useMemo(() => {
    const typed = manualPoForm.supplier_name_text.trim().toLowerCase();
    return typed ? manualSuppliers.find((s) => s.name.trim().toLowerCase() === typed) ?? null : null;
  }, [manualPoForm.supplier_name_text, manualSuppliers]);
  useEffect(() => {
    if (!showManualPo || !matchedSupplier) return;
    if (frequent?.supplierId === matchedSupplier.id) return;
    let cancelled = false;
    setFrequentLoading(true);
    const t = window.setTimeout(async () => {
      try {
        const res = await getSupplierFrequentItems({ supplier_id: matchedSupplier.id });
        if (!cancelled) setFrequent({ supplierId: matchedSupplier.id, items: res.items ?? [] });
      } catch {
        // Quiet: the search box below still works exactly as before.
        if (!cancelled) setFrequent({ supplierId: matchedSupplier.id, items: [] });
      } finally {
        if (!cancelled) setFrequentLoading(false);
      }
    }, 250);
    return () => { cancelled = true; window.clearTimeout(t); };
  }, [showManualPo, matchedSupplier, frequent?.supplierId]);

  const addManualLine = () => {
    setOpenLine(manualPoForm.lines.length);
    setManualPoForm((f) => ({ ...f, lines: [...f.lines, blankManualLine()] }));
  };

  const removeManualLine = (idx: number) => {
    // Never an order with no line at all: the last one going leaves a blank
    // line open, the way the form started.
    const emptied = manualPoForm.lines.length <= 1;
    setManualPoForm((f) => ({
      ...f,
      lines: f.lines.length <= 1 ? [blankManualLine()] : f.lines.filter((_, i) => i !== idx),
    }));
    setOpenLine((o) => (emptied ? 0 : o === null || o === idx ? null : o > idx ? o - 1 : o));
  };

  /** A box to narrow a long strip of usual items. */
  const [frequentFind, setFrequentFind] = useState('');

  /** How many of a usual item are on the order — the badge on its tile. */
  const frequentCount = (itemId: number): number => {
    const line = manualPoForm.lines.find((l) => l.selection?.item.id === itemId);
    if (!line) return 0;
    const q = parseFloat(line.quantity);
    return Number.isFinite(q) && q > 0 ? q : 0;
  };

  /**
   * A tap on a usual item works like a key on the till: the first puts it
   * on the order as one, every tap after that is one more. The line opens
   * on the brand this shop sold last time, and that brand's box and price.
   * The first empty line is used before a new one is added, so the blank
   * line the form opens with does not sit above the real ones.
   */
  const tapFrequentItem = (fi: SupplierFrequentItem) => {
    const at = manualPoForm.lines.findIndex((l) => l.selection?.item.id === fi.item.id);
    if (at >= 0) {
      setManualPoForm((f) => ({
        ...f,
        lines: f.lines.map((l, i) => {
          if (i !== at) return l;
          const q = parseFloat(l.quantity);
          return { ...l, quantity: String((Number.isFinite(q) && q > 0 ? q : 0) + 1) };
        }),
      }));
      return;
    }
    const fresh: ManualPoLine = {
      ...blankManualLine(),
      selection: { id: fi.item.id, label: fi.item.name, item: fi.item },
      quantity: '1',
      brand: fi.last_brand ?? '',
      unit_cost: '',
      gst: (fi.item.gst_rate_bp ?? 0) > 0,
    };
    const blankAt = manualPoForm.lines.findIndex((l) => !l.selection && !l.newItem);
    const idx = blankAt >= 0 ? blankAt : manualPoForm.lines.length;
    setManualPoForm((f) => ({
      ...f,
      lines: blankAt >= 0 ? f.lines.map((l, i) => (i === blankAt ? fresh : l)) : [...f.lines, fresh],
    }));
    // Tapping five things in a row should give five rows, not five open forms.
    setOpenLine(null);
    void loadPacksFor(idx, fi.item.id);
  };

  /** One off; at one, the line goes. */
  const untapFrequentItem = (fi: SupplierFrequentItem) => {
    const at = manualPoForm.lines.findIndex((l) => l.selection?.item.id === fi.item.id);
    if (at < 0) return;
    const q = parseFloat(manualPoForm.lines[at].quantity);
    if (!Number.isFinite(q) || q <= 1) {
      removeManualLine(at);
      return;
    }
    setManualPoForm((f) => ({
      ...f,
      lines: f.lines.map((l, i) => (i === at ? { ...l, quantity: String(q - 1) } : l)),
    }));
  };

  const openManualPo = async () => {
    setManualPoError('');
    setBillFor(null);
    setManualPoForm({
      supplier_name_text: '',
      purchase_date: today(),
      notes: '',
      lines: [blankManualLine()],
      paid: lastManualPaid().paid,
      paid_method: lastManualPaid().method,
      paid_amount: '',
    });
    setOpenLine(0);
    setFrequent(null);
    setShowManualPo(true);
    try {
      const supRes = await fetchSuppliers({ active_only: true });
      setManualSuppliers(supRes.data ?? []);
    } catch (e) { setManualPoError((e as Error).message); }
  };

  /**
   * The manual order, filled in from a bill that was read. Nothing is saved:
   * every box is the person's to change, and Create is theirs to press.
   */
  const openManualPoFromBill = async (bill: PurchaseBill) => {
    const data = bill.data;
    if (!data) return;
    await openManualPo();
    const lines = linesFromBill(data.lines, canManageStock);
    setBillFor(bill);
    setManualPoForm((f) => ({
      ...f,
      supplier_name_text: data.shop,
      purchase_date: data.date ?? f.purchase_date,
      lines: lines.length > 0 ? lines : f.lines,
    }));
    // Open on the first line that needs a decision; else all folded, to read down.
    const first = lines.findIndex((l) => !l.selection || l.bill?.unsure || l.bill?.check?.price_off);
    setOpenLine(first >= 0 ? first : null);
    lines.forEach((l, idx) => { if (l.selection) void loadPacksFor(idx, l.selection.item.id); });
  };

  /**
   * Load the packs defined for a line's item.
   *
   * Quiet on failure: a missing pack list means the line falls back to the
   * item's own unit, which is exactly how every line worked before packs
   * existed. Blocking a purchase over it would be the wrong trade.
   */
  const loadPacksFor = async (idx: number, itemId: number) => {
    try {
      const res = await getPurchaseUnits(itemId);
      const last = res.last_purchase ?? null;
      const packs = packsWithConversions(res.purchase_units, res.unit_conversions);
      /*
       * Open on the last purchase's brand. Owner, 2026-09-07: "by default it
       * should be selected the latest." The box and the price then come
       * from what is on file for that brand — see lineOpening — so the brand,
       * the box and the price agree with each other rather than each being
       * the newest thing on its own.
       *
       * Only ever fills a box the person has not touched: a price they have
       * already typed is theirs, not last week's.
       */
      setManualPoForm((f) => ({
        ...f,
        lines: f.lines.map((l, i) => {
          if (i !== idx || l.selection?.item.id !== itemId) return l;

          const brand = l.brand === '' && last?.brand ? last.brand : l.brand;
          const opening = lineOpening(packs, brand, last);
          // Nothing on record yet: the item's own average cost is the best
          // guess left, which is what the line used before any of this.
          const price = opening
            ? opening.price
            : (last ? last.unit_cost : l.selection?.item.cost_per_unit ?? null);
          return {
            ...l,
            packs,
            brands: res.brands ?? [],
            brandPhotos: res.brand_photos ?? {},
            last,
            brand,
            unitText: l.unitTyped ? l.unitText : (opening?.pack?.name ?? ''),
            unit_cost: !l.costTyped && price != null ? String(price) : l.unit_cost,
          };
        }),
      }));
    } catch {
      /* buy it loose */
    }
  };

  /**
   * Define a pack from the purchase line and select it straight away.
   *
   * The alternative was a trip to Inventory, an unlabelled icon and a dialog,
   * which is why nobody found this. Saving here leaves you exactly where you
   * were, with the new pack chosen and the quantity boxes already relabelled.
   */
  const saveNewPack = async (idx: number) => {
    const line = manualPoForm.lines[idx];
    const item = line?.selection?.item;
    if (!item) return;

    const name = line.unitText.trim();
    const qty = parseFloat(line.newPackQty);
    if (!name) { setManualPoError('Type the unit first, like case or box.'); return; }
    if (!Number.isFinite(qty) || qty <= 0) { setManualPoError(`Say how many ${item.unit} are in one ${name}.`); return; }

    setManualPoSaving(true);
    setManualPoError('');
    try {
      await createPurchaseUnit(item.id, { name, base_units: qty });
      const fresh = await getPurchaseUnits(item.id);
      const packs = packsWithConversions(fresh.purchase_units, fresh.unit_conversions);
      // The typed word now matches a real pack, so the line prices itself.
      setManualPoForm((f) => ({
        ...f,
        lines: f.lines.map((l, i) => i === idx ? { ...l, packs, newPackQty: '' } : l),
      }));
    } catch (e) { setManualPoError((e as Error).message); }
    finally { setManualPoSaving(false); }
  };

  /**
   * Create the inventory item from the line and select it.
   *
   * Only a name and the unit it is counted in: stock starts at zero and the
   * purchase being entered is what puts the first of it on the shelf, so
   * asking for an opening quantity here would double-count it.
   */
  const saveNewItem = async (idx: number) => {
    const line = manualPoForm.lines[idx];
    if (!line?.newItem) return;

    const name = line.newItem.name.trim();
    const unit = line.newItem.unit.trim();
    if (!name) { setManualPoError('Give the item a name.'); return; }
    if (!unit) { setManualPoError('Say what it is counted in, like piece or kg.'); return; }

    setManualPoSaving(true);
    setManualPoError('');
    try {
      const { item } = await createInventoryItem({ name, unit, current_stock: 0, is_active: true });
      setManualPoForm((f) => ({
        ...f,
        lines: f.lines.map((l, i) => i === idx
          ? { ...l, selection: { id: item.id, label: item.name, item }, newItem: null, packs: [], unitText: '', brand: '', brands: [] }
          : l),
      }));
    } catch (e) { setManualPoError((e as Error).message); }
    finally { setManualPoSaving(false); }
  };

  const handleCreateManualPo = async () => {
    const sellerName = manualPoForm.supplier_name_text.trim();
    if (!sellerName) {
      setManualPoError('Say who you bought from.');
      return;
    }
    const lines = manualPoForm.lines
      .filter((l) => l.selection || l.charge)
      .map((l) => {
        if (l.charge) {
          // A charge, not stock: in the order and its total, nothing on the shelf.
          const amount = manualLineTotal(l);
          return amount === null ? null : { name: l.charge.name.trim(), charge: true, quantity: 1, unit_cost: amount, gst_rate_bp: l.gst ? 800 : 0 };
        }
        const item = l.selection!.item;
        const qty = parseFloat(l.quantity);
        const cost = parseFloat(l.unit_cost);
        if (isNaN(qty) || qty <= 0 || isNaN(cost) || cost < 0) return null;
        return {
          inventory_item_id: item.id,
          name: item.name,
          // In packs when one is chosen; the server does the conversion, so
          // the stored figures cannot disagree with the preview above.
          quantity: qty,
          unit_cost: cost,
          ...packPayload(linePack(l)),
          ...(l.brand.trim() ? { brand: l.brand.trim() } : {}),
          // What the bill called it: the wording is remembered, so the next bill finds this item.
          ...(l.bill?.name ? { bill_name: l.bill.name } : {}),
          gst_rate_bp: l.gst ? 800 : 0,
        };
      })
      .filter(Boolean) as { inventory_item_id?: number; name: string; charge?: boolean; quantity: number; unit_cost: number; purchase_unit_id?: number; unit?: string; gst_rate_bp: number }[];
    if (lines.length === 0) { setManualPoError('Add at least one valid line item.'); return; }
    // A line read from the bill with no item would be left out without a word.
    const noItem = manualPoForm.lines.filter((l) => l.bill && !l.selection && !l.charge).length;
    if (noItem > 0) {
      setManualPoError(`${noItem} ${noItem === 1 ? 'line from the bill has' : 'lines from the bill have'} no item yet. Pick or add the item, or remove the line.`);
      return;
    }

    // A word like "case" with no size behind it cannot be turned into stock or
    // a price, so it is stopped here rather than saved as a guess.
    const undefinedUnit = manualPoForm.lines.find((l) => l.selection && needsPackSize(l));
    if (undefinedUnit) {
      setManualPoError(
        `Say how many ${undefinedUnit.selection!.item.unit} are in one ` +
        `${undefinedUnit.unitText.trim().toLowerCase()}, or clear the unit box to buy by the ` +
        `${undefinedUnit.selection!.item.unit}.`,
      );
      return;
    }
    const { paid, paid_method: paidMethod } = manualPoForm;
    const partAmount = parseFloat(manualPoForm.paid_amount);
    if (paid === 'part' && (isNaN(partAmount) || partAmount <= 0)) {
      setManualPoError('Say how much you paid, or choose Paid in full or Not paid yet.');
      return;
    }
    if (paid === 'part' && partAmount > manualPoTotal + 0.005) {
      setManualPoError(`That is more than the order total of ${mvr(manualPoTotal)}. Choose Paid in full instead.`);
      return;
    }
    setManualPoSaving(true); setManualPoError('');
    try {
      await createPurchase({
        // Just the name. The server finds the supplier with this name or
        // creates it, so a shop you buy from once still gets a price record.
        supplier_name_text: sellerName,
        purchase_date: manualPoForm.purchase_date,
        notes: manualPoForm.notes || undefined,
        items: lines,
        paid,
        ...(paid !== 'none' ? { paid_method: paidMethod } : {}),
        ...(paid === 'part' ? { paid_amount: Math.round(partAmount * 100) / 100 } : {}),
        ...(billFor ? { bill_id: billFor.id, ...(billFor.data?.bill_no ? { supplier_invoice_no: billFor.data.bill_no } : {}) } : {}),
      });
      if (billFor) { setBillFor(null); setBillsKey((k) => k + 1); }
      rememberManualPaid(paid, paidMethod);
      showToast('Purchase order created.');
      setShowManualPo(false);
      void load();
    } catch (e) { setManualPoError((e as Error).message); }
    finally { setManualPoSaving(false); }
  };

  // CSV import
  const [showImport, setShowImport] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importDate, setImportDate] = useState(today());
  const [importNotes, setImportNotes] = useState('');
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState('');
  const csvInputRef = useRef<HTMLInputElement>(null);

  // Receipt upload
  const [receiptUploadId, setReceiptUploadId] = useState<number | null>(null);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [uploadingReceipt, setUploadingReceipt] = useState(false);
  const [receiptError, setReceiptError] = useState('');
  const receiptInputRef = useRef<HTMLInputElement>(null);

  const showToast = (msg: string) => { setToast(msg); setTimeout(() => setToast(''), 3500); };

  const openDetail = (po: Purchase) => {
    setDetail(po);
    const initial: Record<number, number> = {};
    (po.items ?? []).forEach((item) => { initial[item.id] = item.quantity - item.received_quantity; });
    setReceiveQtys(initial);
    setReceiveNotes('');
    setGstForm({
      is_input_tax_claimable: !!po.is_input_tax_claimable,
      supplier_tin: po.supplier_tin ?? po.supplier?.tin ?? '',
      supplier_invoice_no: po.supplier_invoice_no ?? '',
      supplier_invoice_date: po.supplier_invoice_date ?? '',
      revenue_or_capital: (po.revenue_or_capital as 'revenue' | 'capital') ?? 'revenue',
    });
  };

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  // Inbound deep links (e.g. from Expenses / Purchase Requests)
  useEffect(() => {
    const fromUrl = searchParams.get('search') ?? '';
    if (fromUrl === debouncedSearch) return; // already in sync (we wrote the URL)
    setSearch(fromUrl);
    setDebouncedSearch(fromUrl.trim());
    autoOpenedFor.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- react to URL; compare against current debounced value
  }, [searchParams]);

  // Keep URL in sync with the active search
  useEffect(() => {
    const current = searchParams.get('search') ?? '';
    if (debouncedSearch === current) return;
    const next = new URLSearchParams(searchParams);
    if (debouncedSearch) next.set('search', debouncedSearch);
    else next.delete('search');
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only push when debounced value changes
  }, [debouncedSearch, setSearchParams]);

  const load = async () => {
    setLoading(true); setError('');
    try {
      const res = await fetchPurchases({
        status: statusFilter !== 'all' ? statusFilter : undefined,
        search: debouncedSearch || undefined,
      });
      const list = res.purchases?.data ?? [];
      setPurchases(list);
      if (debouncedSearch && autoOpenedFor.current !== debouncedSearch) {
        const needle = debouncedSearch.toLowerCase();
        const match = list.find((p) => p.purchase_number.toLowerCase() === needle)
          ?? (list.length === 1 ? list[0] : null);
        if (match) {
          openDetail(match);
          autoOpenedFor.current = debouncedSearch;
        }
      }
    } catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  };

  const loadSuggestions = async () => {
    setSugLoading(true);
    try { setSuggestions(await getPurchaseSuggestions()); }
    catch (e) { setError((e as Error).message); }
    finally { setSugLoading(false); }
  };

  useEffect(() => { void load(); }, [statusFilter, debouncedSearch]);

  const handleApprove = async (id: number) => {
    try { await approvePurchase(id); void load(); }
    catch (e) { setError((e as Error).message); }
  };

  const handleCreatePoFromSuggest = async (group: PurchaseSuggestions['by_supplier'][number]) => {
    if (!group.supplier_id) { setError('Cannot create PO — no supplier assigned to this group.'); return; }
    setCreatingPoFor(group.supplier_id);
    try {
      await createPurchaseFromSuggest({
        supplier_id: group.supplier_id!,
        items: group.items.map((i) => ({ inventory_item_id: i.inventory_item_id, quantity: i.suggested_quantity, unit_cost: i.last_unit_cost ?? 0 })),
      });
      showToast('Purchase order created from suggestions.');
      setSuggestions(null);
      void load();
    } catch (e) { setError((e as Error).message); }
    finally { setCreatingPoFor(null); }
  };

  const handleReject = async () => {
    if (rejectId === null || !rejectReason.trim()) return;
    setActionLoading(true);
    try {
      await cancelPurchase(rejectId, rejectReason);
      setRejectId(null); setRejectReason('');
      showToast('Purchase order cancelled.');
      void load();
    } catch (e) { setError((e as Error).message); }
    finally { setActionLoading(false); }
  };

  /*
   * Editing, cancelling and deleting an order. Owner, 2026-09-06: "how to
   * cancel/delete or edit the po, admin must be able to do that." Cancelling
   * was here under the name "Reject"; nothing edited a line, and nothing
   * deleted anything at all.
   *
   * Which of the three a given order allows is the server's answer, not a
   * guess from the status: an approved order with one crate already in is not
   * editable, and only its lines know that.
   */
  const [editPo, setEditPo] = useState<Purchase | null>(null);
  const [editLines, setEditLines] = useState<Array<{
    inventory_item_id: string; name: string; quantity: string; unit_cost: string;
    /** A charge, not stock: no inventory item, kept under its own name. */
    charge?: boolean;
    /*
     * Which pack the numbers are counted in. '' means the item's own unit.
     *
     * This used to be hard-coded to '' while the quantity and cost boxes were
     * filled with pack figures, so opening a packed line and pressing Save
     * with no edit at all rewrote "2 cases of 210 eggs at MVR 415" as "2 eggs
     * at MVR 415 each" — 418 eggs of stock gone and the item's average cost
     * poisoned, with the order total unchanged so nothing looked wrong.
     */
    purchase_unit_id: string; packs: InventoryPurchaseUnit[]; base_unit: string;
    /** The pack this line was ordered in, when it can no longer be matched. */
    lostPack: string | null;
    brand: string; brands: string[]; gst: boolean;
  }>>([]);
  /*
   * The header of the order being edited. Owner, 2026-09-15: "in edit po, no
   * option to change the date… can u add most possible edit options."
   * Before anything arrives the date, the shop, the expected delivery and
   * the notes are as much a draft as the lines.
   */
  const emptyEditHeader = { supplier_name_text: '', purchase_date: '', expected_delivery_date: '', notes: '' };
  const [editHeader, setEditHeader] = useState(emptyEditHeader);
  const [editHeaderWas, setEditHeaderWas] = useState(emptyEditHeader);
  const [deletePo, setDeletePo] = useState<Purchase | null>(null);
  /*
   * Undoing a delivery. Owner, 2026-09-06: "how can admin del or edit PO?" —
   * every order in the business was `received`, so Edit, Cancel and Delete
   * were all refused and the row said "Received — locked" and nothing else.
   * This is the way back: put the stock and the money where they were, and the
   * order returns to `ordered` where the other three already work.
   */
  const [undoPo, setUndoPo] = useState<Purchase | null>(null);
  const [undoReason, setUndoReason] = useState('');
  const [undoWarnings, setUndoWarnings] = useState<string[]>([]);
  const [editAddPick, setEditAddPick] = useState<InventoryItemSelection | null>(null);

  const openEdit = async (po: Purchase) => {
    setEditPo(po);
    setEditAddPick(null);
    setError('');
    const header = {
      supplier_name_text: po.supplier?.name ?? po.supplier_name_text ?? '',
      purchase_date: po.purchase_date ?? '',
      expected_delivery_date: po.expected_delivery_date ?? '',
      notes: po.notes ?? '',
    };
    setEditHeader(header);
    setEditHeaderWas(header);
    // The shops on file, for the seller box — the same list the manual
    // order offers.
    if (manualSuppliers.length === 0) {
      fetchSuppliers({ active_only: true }).then((res) => setManualSuppliers(res.data ?? [])).catch(() => {});
    }

    const rows = await Promise.all((po.items ?? []).map(async (line) => {
      const itemId = Number(line.inventory_item_id ?? line.inventory_item?.id ?? 0);
      const base = {
        inventory_item_id: String(itemId || ''),
        name: line.inventory_item?.name ?? line.description ?? `Item #${line.inventory_item_id ?? '?'}`,
        // A charge, not stock: kept as it is when the order's lines are saved again.
        charge: !itemId && !!line.description,
        brand: line.brand ?? '',
        brands: [] as string[],
        gst: (line.gst_rate_bp ?? 0) > 0,
      };

      // The packs this item is bought in, so the line can stay in the one it
      // was ordered in and be moved to another — and the brands it has been
      // bought as, so the brand box has something to offer.
      let packs: InventoryPurchaseUnit[] = [];
      let baseUnit = line.inventory_item?.unit ?? '';
      if (itemId) {
        try {
          const res = await getPurchaseUnits(itemId);
          packs = packsWithConversions(res.purchase_units ?? [], res.unit_conversions);
          baseUnit = res.base_unit || baseUnit;
          base.brands = res.brands ?? [];
        } catch { /* the picker just offers the base unit */ }
      }

      const packSizeOnLine = Number(line.pack_size ?? 0);
      if (!(packSizeOnLine > 0)) {
        // Bought loose: the numbers are already in the item's own unit.
        return {
          ...base,
          quantity: String(line.quantity),
          unit_cost: String(line.unit_cost),
          purchase_unit_id: '',
          packs,
          base_unit: baseUnit,
          lostPack: null,
        };
      }

      // A line bought by the pack is edited by the pack, the way it was
      // entered — showing 420 eggs where somebody typed "2 cases" would
      // invite them to retype it wrong. Matched on the name AND the size, so
      // a pack that has since been resized is not silently reused.
      const named = (line.pack_name ?? '').trim().toLowerCase();
      const match = packs.find((p) => p.name.trim().toLowerCase() === named && Number(p.base_units) === packSizeOnLine);

      if (!match) {
        /*
         * The pack has been renamed, resized or deleted since the order. There
         * is nothing safe to send, so the line falls back to the item's own
         * unit — lossless, because the stored quantity and cost are already
         * per unit — and says which pack it came from.
         */
        return {
          ...base,
          quantity: String(line.quantity),
          unit_cost: String(line.unit_cost),
          purchase_unit_id: '',
          packs,
          base_unit: baseUnit,
          lostPack: `${(line.pack_name ?? 'pack')} of ${packSizeOnLine}`,
        };
      }

      return {
        ...base,
        quantity: String(line.pack_quantity ?? line.quantity),
        // Per pack, and rounded: 1.976190 × 210 is 414.99989999999997 in
        // floating point, which is not a price anybody typed.
        unit_cost: String(Number((Number(line.unit_cost) * packSizeOnLine).toFixed(2))),
        purchase_unit_id: String(match.id),
        packs,
        base_unit: baseUnit,
        lostPack: null,
      };
    }));

    setEditLines(rows);
  };

  const handleSaveLines = async () => {
    if (!editPo) return;
    const lines = editLines
      .filter((l) => (l.inventory_item_id !== '' || l.charge) && parseFloat(l.quantity) > 0)
      .map((l) => l.charge ? {
        name: l.name,
        charge: true,
        quantity: parseFloat(l.quantity),
        unit_cost: parseFloat(l.unit_cost) || 0,
        gst_rate_bp: l.gst ? 800 : 0,
      } : ({
        inventory_item_id: Number(l.inventory_item_id),
        quantity: parseFloat(l.quantity),
        unit_cost: parseFloat(l.unit_cost) || 0,
        ...packPayload(l.packs.find((p) => String(p.id) === l.purchase_unit_id) ?? null),
        ...(l.brand.trim() ? { brand: l.brand.trim() } : {}),
        gst_rate_bp: l.gst ? 800 : 0,
      }));

    if (lines.length === 0) {
      setError('An order needs at least one line. Cancel it instead of emptying it.');
      return;
    }
    if (editHeader.supplier_name_text.trim() === '') {
      setError('An order needs a seller — pick a supplier or type the shop.');
      return;
    }

    // Only what changed. An untouched date is not re-sent, so an order
    // older than the back-dating window can still have its lines fixed.
    const header: Record<string, string | null> = {};
    if (editHeader.supplier_name_text.trim() !== editHeaderWas.supplier_name_text.trim()) header.supplier_name_text = editHeader.supplier_name_text.trim();
    if (editHeader.purchase_date !== editHeaderWas.purchase_date && editHeader.purchase_date) header.purchase_date = editHeader.purchase_date;
    if (editHeader.expected_delivery_date !== editHeaderWas.expected_delivery_date) header.expected_delivery_date = editHeader.expected_delivery_date || null;
    if (editHeader.notes !== editHeaderWas.notes) header.notes = editHeader.notes.trim() || null;

    setActionLoading(true);
    try {
      if (Object.keys(header).length > 0) await updatePurchaseLines(editPo.id, lines, header);
      else await updatePurchaseLines(editPo.id, lines);
      setEditPo(null);
      showToast('Purchase order updated.');
      void load();
    } catch (e) { setError((e as Error).message); }
    finally { setActionLoading(false); }
  };

  const handleDelete = async () => {
    if (!deletePo) return;
    setActionLoading(true);
    try {
      await deletePurchase(deletePo.id);
      setDeletePo(null);
      showToast('Purchase order deleted.');
      void load();
    } catch (e) { setError((e as Error).message); }
    finally { setActionLoading(false); }
  };

  const handleUndoReceipt = async () => {
    if (!undoPo || undoReason.trim() === '') return;
    setActionLoading(true);
    try {
      const res = await undoPurchaseReceipt(undoPo.id, undoReason.trim());
      setUndoPo(null);
      setUndoReason('');
      // Anything the reversal could not put right stays on screen until it is
      // read — a stock count to do, or GST already filed.
      setUndoWarnings(res.warnings ?? []);
      if ((res.warnings ?? []).length === 0) {
        showToast('Delivery undone. The order is back to Ordered.');
      }
      void load();
    } catch (e) { setError((e as Error).message); }
    finally { setActionLoading(false); }
  };

  const handleReceive = async () => {
    if (!detail) return;
    setActionLoading(true);
    try {
      // The GST itself comes from the lines; only the tax-invoice facts
      // are typed here. The server decides whether the claim can be made.
      if (gstForm.is_input_tax_claimable) {
        await updatePurchase(detail.id, {
          is_input_tax_claimable: true,
          is_tax_invoice_received: true,
          supplier_tin: gstForm.supplier_tin || undefined,
          supplier_invoice_no: gstForm.supplier_invoice_no || undefined,
          supplier_invoice_date: gstForm.supplier_invoice_date || undefined,
          revenue_or_capital: gstForm.revenue_or_capital,
        });
      }
      await receivePurchase(detail.id, {
        items: (detail.items ?? []).map((item) => ({
          purchase_item_id: item.id,
          received_quantity: receiveQtys[item.id] ?? 0,
        })),
        notes: receiveNotes || undefined,
      });
      setDetail(null);
      showToast('Stock received and recorded.');
      void load();
    } catch (e) { setError((e as Error).message); }
    finally { setActionLoading(false); }
  };

  const handleImportCsv = async () => {
    if (!importFile) return;
    setImporting(true); setImportError('');
    try {
      await importPurchaseCsv({ file: importFile, purchase_date: importDate, notes: importNotes || undefined });
      showToast('Purchase order imported from CSV.');
      setShowImport(false); setImportFile(null); setImportNotes('');
      void load();
    } catch (e) { setImportError((e as Error).message); }
    finally { setImporting(false); }
  };

  const handleUploadReceipt = async () => {
    if (!receiptUploadId || !receiptFile) return;
    setUploadingReceipt(true); setReceiptError('');
    try {
      await uploadPurchaseReceipt(receiptUploadId, receiptFile);
      showToast('Receipt uploaded successfully.');
      setReceiptUploadId(null); setReceiptFile(null);
    } catch (e) { setReceiptError((e as Error).message); }
    finally { setUploadingReceipt(false); }
  };

  /*
   * What can be done to an order, in one place so the phone and the desk can
   * never drift apart on it. Which of Edit / Cancel / Delete appears is the
   * server's answer, never a guess from the status: an approved order with one
   * crate already in cannot be edited, and only its lines know that.
   */
  const rowActions = (po: Purchase) => (
    <>
      {po.status === 'draft' && (
        <Btn small onClick={() => void handleApprove(po.id)}>Approve</Btn>
      )}
      {['ordered', 'partial'].includes(po.status) && (
        <Btn small onClick={() => openDetail(po)}>Receive</Btn>
      )}
      {po.can_edit && (
        <Btn small variant="secondary" onClick={() => void openEdit(po)}>Edit</Btn>
      )}
      {po.can_cancel && (
        <Btn small variant="danger-outline" onClick={() => { setRejectId(po.id); setRejectReason(''); }}>Cancel</Btn>
      )}
      {po.can_delete && (
        <Btn small variant="ghost" onClick={() => setDeletePo(po)}>Delete</Btn>
      )}
      {/* The way out of a received order. Offered whenever something came in,
          because "this delivery never happened" is a thing that gets typed by
          mistake and has to be correctable. */}
      {po.can_undo_receipt && (
        <Btn
          small
          variant="secondary"
          onClick={() => { setUndoPo(po); setUndoReason(''); setUndoWarnings([]); }}
        >
          Undo delivery
        </Btn>
      )}
      {/* When nothing at all can be done, say why rather than leave a blank
          space that reads as a bug. */}
      {!po.can_edit && !po.can_cancel && !po.can_delete && !po.can_undo_receipt
        && !['draft', 'ordered', 'partial'].includes(po.status) && (
        <span
          title={po.edit_blocked_reason ?? undefined}
          style={{ fontSize: 11, color: 'var(--color-text-muted)' }}
        >
          {po.status === 'received' ? 'Received — locked' : 'Closed'}
        </span>
      )}
    </>
  );

  const Shell = embedded ? Fragment : PageShell;

  return (
    <Shell>
    <>
      {!embedded && <PageHeader section="Manage" title="Purchase Orders" subtitle="Manage procurement workflow" />}
      {toast && (
        <div style={{ background: 'var(--color-success-bg)', color: 'var(--color-success-strong)', padding: '10px 14px', borderRadius: 8, marginBottom: 12, fontSize: 13 }}>
          {toast}
        </div>
      )}
      {error && <ErrorMsg message={error} />}

      {/* Supplier bills sent in to be read; Check opens the manual order filled in. */}
      <BillsToCheck onCheck={(bill) => void openManualPoFromBill(bill)} reloadKey={billsKey} startOpen={searchParams.get('bills') === '1'} />

      {/* Filters */}
      <div style={{ display: 'flex', gap: 12, marginBottom: 20, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <Select value={statusFilter} onChange={(v) => setStatus(v)} options={STATUS_OPTIONS} style={{ width: 180 }} />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search PO number or supplier…"
          style={inputFont({
            height: 36, minWidth: 220, padding: '0 12px',
            border: '1.5px solid var(--color-border)', borderRadius: 10,
            fontSize: 13, fontFamily: 'inherit', background: 'var(--color-surface)', color: 'var(--color-text)', outline: 'none',
          })}
        />
        <Btn variant="secondary" onClick={load}><RefreshCw size={15} aria-hidden />Refresh</Btn>
        <div className="admin-btn-row" style={{ '--ml': 'auto', display: 'flex', gap: 8 }}>
          <Btn variant="secondary" onClick={() => void openManualPo()}>+ Create Manual PO</Btn>
          <Btn variant="secondary" onClick={() => setShowImport(true)}><Upload size={16} aria-hidden />Import CSV</Btn>
          <Btn onClick={loadSuggestions} disabled={sugLoading}>
            {sugLoading ? 'Loading…' : <><Lightbulb size={16} aria-hidden />Auto-Suggest POs</>}
          </Btn>
        </div>
      </div>

      {/* Suggestions panel */}
      {suggestions && (
        <Card style={{ marginBottom: 20, background: 'var(--color-warning-bg)', border: '1px solid color-mix(in srgb, var(--color-warning) 45%, transparent)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 }}>
            <p style={{ fontWeight: 700, color: 'var(--color-warning-strong)', margin: 0, fontSize: 14 }}>
              Low-Stock Suggestions — {(suggestions.items ?? []).length} items below reorder point
              <span style={{ display: 'block', fontWeight: 500, fontSize: 12, color: 'var(--color-warning-strong)', marginTop: 4 }}>
                Qty uses usage cover when higher than the reorder formula. Preferred supplier wins over cheapest price.
              </span>
            </p>
            <Btn small variant="ghost" onClick={() => setSuggestions(null)}>Dismiss</Btn>
          </div>
          {(suggestions.by_supplier ?? []).length === 0 ? (
            <p style={{ color: 'var(--color-text-secondary)', fontSize: 13, margin: 0 }}>All items are above reorder points. No purchases needed.</p>
          ) : (
            (suggestions.by_supplier ?? []).map((group) => (
              <div key={group.supplier_id ?? 'unknown'} style={{ marginBottom: 16 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, gap: 12, flexWrap: 'wrap' }}>
                  <p style={{ fontWeight: 700, color: 'var(--color-text)', fontSize: 13, margin: 0 }}>
                    {group.supplier_name} — Est. MVR {parseFloat(String(group.estimated_total ?? 0)).toFixed(2)}
                  </p>
                  {group.supplier_id && (
                    <Btn
                      small
                      onClick={() => void handleCreatePoFromSuggest(group)}
                      disabled={creatingPoFor === group.supplier_id}
                    >
                      {creatingPoFor === group.supplier_id ? 'Creating…' : '+ Create PO'}
                    </Btn>
                  )}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {group.items.map((item) => (
                    <div key={item.inventory_item_id} style={{ background: 'var(--color-surface)', border: '1px solid color-mix(in srgb, var(--color-warning) 35%, transparent)', borderRadius: 10, padding: '8px 14px', fontSize: 13 }}>
                      <span style={{ fontWeight: 700, color: 'var(--color-text)' }}>{item.name}</span>
                      <span style={{ color: 'var(--color-danger)', margin: '0 6px' }}>Stock: {parseFloat(String(item.current_stock ?? 0)).toFixed(2)}</span>
                      <span style={{ color: 'var(--color-success-strong)' }}>Order: {item.suggested_quantity} {item.unit}</span>
                      {item.suggestion_reason && (
                        <span style={{ color: 'var(--color-warning-strong)', marginLeft: 6, fontSize: 11 }}>
                          ({item.suggestion_reason === 'usage_cover' ? 'usage' : item.suggestion_reason === 'reorder_quantity' ? 'reorder qty' : 'ROP'})
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </Card>
      )}

      {/* Purchase Orders — cards on a phone, table on a desk */}
      {loading ? <Spinner /> : purchases.length === 0 ? (
        <Card><EmptyState message="No purchase orders found." /></Card>
      ) : isMobile ? (
        <div style={{ display: 'grid', gap: 10 }}>
          {purchases.map((po) => (
            <Card key={po.id}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'flex-start' }}>
                <button
                  onClick={() => openDetail(po)}
                  style={{
                    background: 'none', border: 'none', padding: 0, textAlign: 'left',
                    cursor: 'pointer', fontWeight: 700, fontSize: 15,
                    color: 'var(--color-primary)', fontFamily: 'inherit',
                  }}
                >
                  {po.purchase_number}
                </button>
                <span style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  <Badge label={po.status.toUpperCase()} color={STATUS_COLOR[po.status] ?? 'gray'} />
                  {po.payment_status === 'paid' && <Badge label="PAID" color="green" />}
                  {po.payment_status === 'partial' && <Badge label={`OWES ${Number(po.owed ?? 0).toFixed(2)}`} color="yellow" />}
                </span>
              </div>
              <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--color-text-secondary)' }}>
                {po.supplier?.name ?? po.supplier_name_text ?? 'No supplier'}
                {' · '}{po.items?.length ?? 0} item{(po.items?.length ?? 0) === 1 ? '' : 's'}
              </p>
              <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--color-text-secondary)' }}>
                {po.purchase_date ?? '—'}
                {po.expected_delivery_date ? ` · due ${po.expected_delivery_date}` : ''}
              </p>
              {enteredOn(po.created_at) && (
                <p
                  style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--color-text-muted)' }}
                  data-testid={`po-entered-${po.id}`}
                >
                  Entered {enteredOn(po.created_at)}
                  {po.purchase_date && enteredOn(po.created_at) !== po.purchase_date ? ' · back-dated' : ''}
                </p>
              )}
              <p style={{ margin: '8px 0 0', fontWeight: 700, fontSize: 16, color: 'var(--color-primary)' }}>
                MVR {parseFloat(String(po.total ?? po.subtotal ?? 0)).toFixed(2)}
              </p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
                {rowActions(po)}
              </div>
            </Card>
          ))}
        </div>
      ) : (
        <TableCard>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
            <SortFilterHead controls={poCtl} allRows={purchases} />
            <tbody>
              {poCtl.rows.map((po) => (
                <tr key={po.id}>
                  <td style={{ ...TD, fontWeight: 700 }}>
                    <button
                      onClick={() => openDetail(po)}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', fontWeight: 700, color: 'var(--color-primary)', fontSize: 14, fontFamily: 'inherit', padding: 0 }}
                    >
                      {po.purchase_number}
                    </button>
                  </td>
                  <td style={{ ...TD, color: 'var(--color-text-secondary)' }}>{po.supplier?.name ?? po.supplier_name_text ?? '—'}</td>
                  <td style={TD}>
                    <span style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                      <Badge label={po.status.toUpperCase()} color={STATUS_COLOR[po.status] ?? 'gray'} />
                      {/* Money out (owner, 2026-09-21): paid, or how much is still owed. */}
                      {po.payment_status === 'paid' && <Badge label="PAID" color="green" />}
                      {po.payment_status === 'partial' && <Badge label={`OWES ${Number(po.owed ?? 0).toFixed(2)}`} color="yellow" />}
                    </span>
                  </td>
                  <td style={{ ...TD, fontWeight: 700, color: 'var(--color-primary)' }}>MVR {parseFloat(String(po.total ?? po.subtotal ?? 0)).toFixed(2)}</td>
                  <td style={{ ...TD, color: 'var(--color-text-secondary)', whiteSpace: 'nowrap' }}>{po.purchase_date ?? '—'}</td>
                  {/* When it was really keyed in. Owner, 2026-09-07: "many
                      time we enter PO back date" — the PO date is whatever
                      was typed, so on its own it cannot tell you that. */}
                  <td
                    style={{ ...TD, color: 'var(--color-text-muted)', whiteSpace: 'nowrap', fontSize: 13 }}
                    title={enteredAt(po.created_at)}
                    data-testid={`po-entered-${po.id}`}
                  >
                    {enteredOn(po.created_at) || '—'}
                    {enteredOn(po.created_at) && po.purchase_date && enteredOn(po.created_at) !== po.purchase_date && (
                      <span style={{ display: 'block', fontSize: 11, color: 'var(--color-warning)' }}>back-dated</span>
                    )}
                  </td>
                  <td style={{ ...TD, color: po.expected_delivery_date ? 'var(--color-text-secondary)' : 'var(--color-text-muted)', whiteSpace: 'nowrap' }}>
                    {po.expected_delivery_date ?? '—'}
                  </td>
                  <td style={{ ...TD, color: 'var(--color-text-secondary)', textAlign: 'center' }}>{po.items?.length ?? 0}</td>
                  <td style={TD}>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {rowActions(po)}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableCard>
      )}

      {/* Detail / Receive modal */}
      {detail && (
        <Modal title={detail.purchase_number} onClose={() => setDetail(null)} maxWidth={580}>
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 16 }}>
            Bought from: <strong style={{ color: 'var(--color-text)' }}>{detail.supplier?.name ?? detail.supplier_name_text ?? '—'}</strong>
            {' · '}Status: <strong style={{ color: 'var(--color-text)' }}>{detail.status}</strong>
            {' · '}Total: <strong style={{ color: 'var(--color-primary)' }}>MVR {parseFloat(String(detail.total ?? 0)).toFixed(2)}</strong>
          </p>
          {isMobile ? (
            /* Owner, 2026-09-18 (screenshot): five columns on a phone ran off
               the right edge — the receiving box was half hidden and the
               status column never seen at all. One card per line instead,
               with the box full width. Same test ids as the table. */
            <div data-testid="receive-lines-mobile" style={{ display: 'grid', gap: 10 }}>
              {detail.items?.map((item) => {
                const receiving = ['ordered', 'partial'].includes(detail.status);
                const unit = item.inventory_item?.unit ? ` ${item.inventory_item.unit}` : '';
                return (
                  <div key={item.id} style={{ border: '1px solid var(--color-border)', borderRadius: 12, padding: 12, display: 'grid', gap: 8 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: 14 }}>{item.inventory_item?.name ?? item.description ?? '—'}</div>
                        {!item.inventory_item && item.description && <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>Extra charge, not stock</div>}
                        {(item.brand || describePack(item, item.inventory_item?.unit)) && (
                          <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }} data-testid={`pack-of-${item.id}`}>
                            {[item.brand, describePack(item, item.inventory_item?.unit)].filter(Boolean).join(' · ')}
                          </div>
                        )}
                        {(item.gst_laar ?? 0) > 0 && (
                          <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>incl. GST {mvr((item.gst_laar ?? 0) / 100)}</div>
                        )}
                      </div>
                      <Badge
                        label={item.receive_status}
                        color={item.receive_status === 'complete' ? 'green' : item.receive_status === 'partial' ? 'yellow' : 'gray'}
                      />
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, fontSize: 13 }}>
                      <div>
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Ordered</div>
                        <div>{tidyNumber(item.quantity)}{unit}</div>
                        {asPacks(item.quantity, item, item.inventory_item?.unit) && (
                          <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }} data-testid={`ordered-packs-${item.id}`}>
                            {asPacks(item.quantity, item, item.inventory_item?.unit)}
                          </div>
                        )}
                      </div>
                      <div>
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Already received</div>
                        <div style={{ fontWeight: 700, color: item.received_quantity >= item.quantity ? 'var(--color-success)' : 'var(--color-warning)' }}>
                          {tidyNumber(item.received_quantity)}{unit}
                        </div>
                        {asPacks(item.received_quantity, item, item.inventory_item?.unit) && (
                          <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                            {asPacks(item.received_quantity, item, item.inventory_item?.unit)}
                          </div>
                        )}
                      </div>
                    </div>
                    {receiving && (
                      <label style={{ display: 'grid', gap: 4, fontSize: 11, fontWeight: 700, color: 'var(--color-text-secondary)', textTransform: 'uppercase' }}>
                        Receiving now{unit ? ` (${unit.trim()})` : ''}
                        <input
                          type="number"
                          min={0}
                          max={item.quantity - item.received_quantity}
                          value={receiveQtys[item.id] ?? 0}
                          onChange={(e) => { const v = parseFloat(e.target.value); setReceiveQtys((q) => ({ ...q, [item.id]: isNaN(v) ? 0 : Math.max(0, v) })); }}
                          style={inputFont({ width: '100%', height: 44, padding: '0 12px', border: '1.5px solid var(--color-border)', borderRadius: 10, fontSize: 16, fontFamily: 'inherit', boxSizing: 'border-box' })}
                        />
                        {asPacks(receiveQtys[item.id] ?? 0, item, item.inventory_item?.unit) && (
                          <span style={{ fontSize: 12, fontWeight: 400, textTransform: 'none', color: 'var(--color-text-muted)' }} data-testid={`receiving-packs-${item.id}`}>
                            = {asPacks(receiveQtys[item.id] ?? 0, item, item.inventory_item?.unit)}
                          </span>
                        )}
                      </label>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
          <TableCard>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr>
                  {['Item', 'Ordered', 'Already Rcvd',
                    ...(['ordered', 'partial'].includes(detail.status) ? ['Receiving Now'] : []),
                    'Status',
                  ].map((h) => (
                    <th key={h} style={TH}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {detail.items?.map((item) => (
                  <tr key={item.id}>
                    <td style={TD}>
                      {item.inventory_item?.name ?? item.description ?? '—'}
                      {!item.inventory_item && item.description && <span style={{ display: 'block', fontSize: 11, color: 'var(--color-text-muted)' }}>Extra charge, not stock</span>}
                      {/* What was bought, in the shape it was bought in: the
                          person at the door is counting boxes, not units. */}
                      {(item.brand || describePack(item, item.inventory_item?.unit)) && (
                        <span style={{ display: 'block', fontSize: 11, color: 'var(--color-text-muted)' }} data-testid={`pack-of-${item.id}`}>
                          {[item.brand, describePack(item, item.inventory_item?.unit)].filter(Boolean).join(' · ')}
                        </span>
                      )}
                      {(item.gst_laar ?? 0) > 0 && (
                        <span style={{ display: 'block', fontSize: 11, color: 'var(--color-text-muted)' }}>incl. GST {mvr((item.gst_laar ?? 0) / 100)}</span>
                      )}
                    </td>
                    <td style={{ ...TD, textAlign: 'center' }}>
                      {tidyNumber(item.quantity)}{item.inventory_item?.unit ? ` ${item.inventory_item.unit}` : ''}
                      {asPacks(item.quantity, item, item.inventory_item?.unit) && (
                        <span style={{ display: 'block', fontSize: 11, color: 'var(--color-text-muted)' }} data-testid={`ordered-packs-${item.id}`}>
                          {asPacks(item.quantity, item, item.inventory_item?.unit)}
                        </span>
                      )}
                    </td>
                    <td style={{
                      ...TD, textAlign: 'center', fontWeight: 700,
                      color: item.received_quantity >= item.quantity ? 'var(--color-success)' : 'var(--color-warning)',
                    }}>
                      {tidyNumber(item.received_quantity)}
                      {asPacks(item.received_quantity, item, item.inventory_item?.unit) && (
                        <span style={{ display: 'block', fontSize: 11, fontWeight: 400, color: 'var(--color-text-muted)' }}>
                          {asPacks(item.received_quantity, item, item.inventory_item?.unit)}
                        </span>
                      )}
                    </td>
                    {['ordered', 'partial'].includes(detail.status) && (
                      <td style={{ ...TD, textAlign: 'center' }}>
                        <input
                          type="number"
                          min={0}
                          max={item.quantity - item.received_quantity}
                          value={receiveQtys[item.id] ?? 0}
                          onChange={(e) => { const v = parseFloat(e.target.value); setReceiveQtys((q) => ({ ...q, [item.id]: isNaN(v) ? 0 : Math.max(0, v) })); }}
                          style={inputFont({ width: 70, height: 30, padding: '0 6px', border: '1.5px solid var(--color-border)', borderRadius: 8, fontSize: 13, fontFamily: 'inherit', textAlign: 'center' })}
                        />
                        {/* The box takes base units, because that is what the
                            server takes. This says what the typed number is in
                            boxes, so a miscount shows up before it is saved. */}
                        {asPacks(receiveQtys[item.id] ?? 0, item, item.inventory_item?.unit) && (
                          <span style={{ display: 'block', fontSize: 11, color: 'var(--color-text-muted)', marginTop: 2 }} data-testid={`receiving-packs-${item.id}`}>
                            = {asPacks(receiveQtys[item.id] ?? 0, item, item.inventory_item?.unit)}
                          </span>
                        )}
                      </td>
                    )}
                    <td style={TD}>
                      <Badge
                        label={item.receive_status}
                        color={item.receive_status === 'complete' ? 'green' : item.receive_status === 'partial' ? 'yellow' : 'gray'}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableCard>
          )}

          {['ordered', 'partial'].includes(detail.status) && (
            <Card style={{ padding: 12, marginTop: 12 }} data-testid="receive-scan">
              <form
                onSubmit={(e) => { e.preventDefault(); if (scanCode.trim()) applyScan(scanCode); }}
                style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}
              >
                <input
                  value={scanCode}
                  onChange={(e) => setScanCode(e.target.value)}
                  placeholder="Scan a packet, or type its barcode, then Enter"
                  aria-label="Scan a packet barcode"
                  inputMode="numeric"
                  autoComplete="off"
                  style={inputFont({ flex: '1 1 240px', height: 40, padding: '0 12px', border: '1.5px solid var(--color-border)', borderRadius: 10, fontSize: 14, fontFamily: 'inherit' })}
                />
                <Btn variant="secondary" onClick={() => setScanCamera(true)} aria-label="Scan with the camera" title="Scan with the camera"><Camera size={16} aria-hidden />Camera</Btn>
                {scanMsg && <span role="status" style={{ fontSize: 13, color: 'var(--color-text-secondary)', flexBasis: '100%' }}>{scanMsg}</span>}
              </form>
              {scanCamera && (
                <ScanSheet
                  title="Scan the packet"
                  hint="Each scan counts one more of that line as received. Scan again for the next packet."
                  onScan={(code) => { setScanCamera(false); applyScan(code); }}
                  onClose={() => setScanCamera(false)}
                />
              )}
            </Card>
          )}

          {['ordered', 'partial'].includes(detail.status) && (
            <>
            <div style={{ marginTop: 14 }}>
              <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-text-secondary)', display: 'block', marginBottom: 4 }}>Notes (optional)</label>
              <textarea
                rows={2}
                value={receiveNotes}
                onChange={(e) => setReceiveNotes(e.target.value)}
                style={inputFont({ width: '100%', padding: '8px 10px', border: '1.5px solid var(--color-border)', borderRadius: 10, fontSize: 13, fontFamily: 'inherit', resize: 'vertical', boxSizing: 'border-box' })}
              />
            </div>
            <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--color-border)' }} data-testid="po-gst-panel">
              <p style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-text-secondary)', margin: '0 0 6px' }}>Input GST</p>
              {(detail.gst_laar ?? 0) > 0 ? (
                <>
                  <p style={{ fontSize: 13, margin: '0 0 10px', lineHeight: 1.5 }}>
                    GST inside this order: <strong>{mvr((detail.gst_laar ?? 0) / 100)}</strong> on{' '}
                    {(detail.items ?? []).filter((i) => (i.gst_laar ?? 0) > 0).length} line{(detail.items ?? []).filter((i) => (i.gst_laar ?? 0) > 0).length === 1 ? '' : 's'}.
                    {detail.is_input_tax_claimable
                      ? ' The tax invoice is on file, so it comes back and is left out of the cost.'
                      : ' It comes back once the supplier\'s tax invoice details are on the order; until then it stays in the cost.'}
                  </p>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, marginBottom: 10 }}>
                    <input type="checkbox" checked={gstForm.is_input_tax_claimable} onChange={(e) => setGstForm((f) => ({ ...f, is_input_tax_claimable: e.target.checked }))} />
                    I have the supplier's tax invoice — claim this GST
                  </label>
                  {gstForm.is_input_tax_claimable && (
                    <div style={{ display: 'grid', gap: 10 }}>
                      <input placeholder="Supplier TIN" aria-label="Supplier TIN" value={gstForm.supplier_tin} onChange={(e) => setGstForm((f) => ({ ...f, supplier_tin: e.target.value }))} style={inputFont({ width: '100%', padding: '8px 10px', borderRadius: 10, border: '1.5px solid var(--color-border)', fontSize: 13, boxSizing: 'border-box' })} />
                      <div className="form-grid-2" style={{ display: 'grid', '--cols': '1fr 1fr', gap: 10 }}>
                        <input placeholder="Supplier invoice no." aria-label="Supplier invoice number" value={gstForm.supplier_invoice_no} onChange={(e) => setGstForm((f) => ({ ...f, supplier_invoice_no: e.target.value }))} style={inputFont({ padding: '8px 10px', borderRadius: 10, border: '1.5px solid var(--color-border)', fontSize: 13 })} />
                        <input type="date" aria-label="Supplier invoice date" value={gstForm.supplier_invoice_date} onChange={(e) => setGstForm((f) => ({ ...f, supplier_invoice_date: e.target.value }))} style={inputFont({ padding: '8px 10px', borderRadius: 10, border: '1.5px solid var(--color-border)', fontSize: 13 })} />
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <p style={{ fontSize: 12, color: 'var(--color-text-muted)', margin: 0, lineHeight: 1.5 }}>
                  No line on this order carries GST. Tick GST on a line when editing, or mark the item as bought with GST under Inventory, and it will show here.
                </p>
              )}
            </div>
            </>
          )}

          <ModalActions>
            <Btn variant="secondary" onClick={() => setDetail(null)}>Close</Btn>
            <Btn variant="secondary" onClick={() => { setReceiptUploadId(detail.id); setReceiptFile(null); }}><Paperclip size={16} aria-hidden />Upload Receipt</Btn>
            {['ordered', 'partial'].includes(detail.status) && (
              <Btn onClick={() => void handleReceive()} disabled={actionLoading}>
                {actionLoading ? 'Saving…' : <><InlineIcon icon={Check} />Confirm Receipt</>}
              </Btn>
            )}
          </ModalActions>
        </Modal>
      )}

      {/* Receipt upload modal */}
      {receiptUploadId !== null && (
        <Modal title="Upload Receipt" onClose={() => setReceiptUploadId(null)} maxWidth={400}>
          {receiptError && <p style={{ color: 'var(--color-danger-strong)', fontSize: 13, marginBottom: 8 }}>{receiptError}</p>}
          <input ref={receiptInputRef} type="file" accept=".pdf,.jpg,.jpeg,.png" style={{ display: 'none' }}
            onChange={(e) => setReceiptFile(e.target.files?.[0] ?? null)} />
          <div
            onClick={() => receiptInputRef.current?.click()}
            style={{ border: '2px dashed var(--color-border)', borderRadius: 12, padding: '32px 16px', textAlign: 'center', cursor: 'pointer', marginBottom: 16 }}
          >
            {receiptFile ? (
              <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text)', fontWeight: 600 }}>{receiptFile.name}</p>
            ) : (
              <>
                <Paperclip size={24} aria-hidden style={{ color: 'var(--color-text-muted)', marginBottom: 4 }} />
                <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-muted)' }}>Click to select a receipt (PDF, JPG, PNG)</p>
              </>
            )}
          </div>
          <ModalActions>
            <Btn variant="ghost" onClick={() => setReceiptUploadId(null)}>Cancel</Btn>
            <Btn onClick={() => void handleUploadReceipt()} disabled={!receiptFile || uploadingReceipt}>
              {uploadingReceipt ? 'Uploading…' : 'Upload'}
            </Btn>
          </ModalActions>
        </Modal>
      )}

      {/* CSV import modal */}
      {showImport && (
        <Modal title="Import Purchase from CSV" onClose={() => setShowImport(false)} maxWidth={480}>
          {importError && <p style={{ color: 'var(--color-danger-strong)', fontSize: 13, marginBottom: 8 }}>{importError}</p>}
          <p style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginBottom: 12 }}>
            CSV must have columns: <strong>name</strong>, <strong>quantity</strong>, <strong>unit_cost</strong>. Optional: <strong>inventory_item_id</strong>.
          </p>
          <input ref={csvInputRef} type="file" accept=".csv" style={{ display: 'none' }}
            onChange={(e) => setImportFile(e.target.files?.[0] ?? null)} />
          <div
            onClick={() => csvInputRef.current?.click()}
            style={{ border: '2px dashed var(--color-border)', borderRadius: 12, padding: '28px 16px', textAlign: 'center', cursor: 'pointer', marginBottom: 16 }}
          >
            {importFile ? (
              <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text)', fontWeight: 600 }}>{importFile.name}</p>
            ) : (
              <>
                <FolderOpen size={24} aria-hidden style={{ color: 'var(--color-text-muted)', marginBottom: 4 }} />
                <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-muted)' }}>Click to select a CSV file</p>
              </>
            )}
          </div>
          <div className="form-grid-2" style={{ display: 'grid', '--cols': '1fr 1fr', gap: 12, marginBottom: 12 }}>
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-text-secondary)', display: 'block', marginBottom: 4 }}>Purchase Date</label>
              <input type="date" value={importDate} onChange={(e) => setImportDate(e.target.value)}
                style={inputFont({ width: '100%', padding: '8px 10px', border: '1.5px solid var(--color-border)', borderRadius: 10, fontSize: 13, fontFamily: 'inherit', boxSizing: 'border-box' })} />
            </div>
            <div>
              <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-text-secondary)', display: 'block', marginBottom: 4 }}>Notes (optional)</label>
              <input value={importNotes} onChange={(e) => setImportNotes(e.target.value)} placeholder="e.g. Weekly stock"
                style={inputFont({ width: '100%', padding: '8px 10px', border: '1.5px solid var(--color-border)', borderRadius: 10, fontSize: 13, fontFamily: 'inherit', boxSizing: 'border-box' })} />
            </div>
          </div>
          <ModalActions>
            <Btn variant="ghost" onClick={() => setShowImport(false)}>Cancel</Btn>
            <Btn onClick={() => void handleImportCsv()} disabled={!importFile || importing}>
              {importing ? 'Importing…' : 'Import'}
            </Btn>
          </ModalActions>
        </Modal>
      )}

      {/* Manual PO modal. Owner, 2026-09-14: "when more than one item is
          there now its difficult. View is horrible." Every line used to be
          a full card of boxes; three items filled two screens. A line is
          now one row that says what it is and what it costs, and only the
          line being worked on is open. And once the shop is named, what it
          usually sells us is a row of things to tap rather than search. */}
      {showManualPo && (
        <Modal title="Create Manual Purchase Order" onClose={() => setShowManualPo(false)} maxWidth={760}>
          {manualPoError && <p style={{ color: 'var(--color-danger-strong)', fontSize: 13, marginBottom: 8 }}>{manualPoError}</p>}
          {/* Read from a bill: say so, keep the bill a tap away, and hold the
              lines against the bill's own total while they are checked. */}
          {billFor?.data && (
            <div data-testid="manual-po-bill">
              <p className="po-note">
                Read from a bill{billFor.data.bill_no ? ` (no. ${billFor.data.bill_no})` : ''}. Check the shop, the date and every line against it before you create the order.{' '}
                <button type="button" className="pb-link" onClick={() => void viewBill(billFor).catch((e: Error) => setManualPoError(e.message))}>View the bill</button>
              </p>
              {billFor.data.note && <p className="po-note po-note--warn">{billFor.data.note}</p>}
              {billFor.data.seen_before && (
                <p className="po-note po-note--warn" data-testid="manual-po-bill-seen">
                  {billSeenText(billFor.data.seen_before)}
                </p>
              )}
              {!billFor.data.date && (
                <p className="po-note po-note--warn">The date on the bill could not be read. Set the purchase date yourself.</p>
              )}
              {billFor.data.total > 0 && (
                Math.abs(billFor.data.total - manualPoTotal) <= 0.05 && manualPoIncompleteLines === 0
                  ? <p className="po-note" data-testid="manual-po-bill-match">The lines add up to the bill's total, {mvr(billFor.data.total)}.</p>
                  : <p className="po-note po-note--warn" data-testid="manual-po-bill-match">The bill's total is {mvr(billFor.data.total)}. These lines add up to {mvr(manualPoTotal)}.</p>
              )}
            </div>
          )}
          <div data-responsive-grid style={{ display: 'grid', '--cols': '3fr 2fr', gap: 12, marginBottom: 12 }}>
            <div>
              {/* Bought from whom. One field: a supplier you deal with and the
                  shop you walked to are the same kind of thing. Type a name and
                  the server finds that supplier or creates it. */}
              <span style={lineLabelStyle}>Bought from *</span>
              {/* A real picker, not a datalist. Owner, 2026-09-14: "in mobile
                  manual po, shop list are not showing" — a phone draws no
                  list under a datalist, so it was a box you had to already
                  know the answer to. The shops on file are the list; a new
                  one is typed, and added to the suppliers when the order
                  saves. */}
              <PickOrType
                ariaLabel="Bought from"
                options={manualSuppliers.map((s) => ({ value: s.name, label: s.name }))}
                value={manualPoForm.supplier_name_text}
                emptyLabel="Pick a shop or supplier"
                addLabel="＋ A shop not on the list — type it"
                placeholder="Shop or supplier name"
                hint="A new name is added to your suppliers, so what you pay there starts a price history."
                onChange={(v) => setManualPoForm((f) => ({ ...f, supplier_name_text: v }))}
              />
              <datalist id="manual-po-unit-suggestions">
                {UNIT_SUGGESTIONS.map((u) => <option key={u} value={u} />)}
              </datalist>
            </div>
            <div>
              <label htmlFor="manual-po-purchase-date" style={lineLabelStyle}>Purchase date *</label>
              {/* Backdating a delivery is allowed and files it under the day it
                  arrived. Forward-dating never is — the server refuses it too. */}
              <input id="manual-po-purchase-date" type="date" value={manualPoForm.purchase_date} max={today()}
                data-testid="manual-po-purchase-date"
                onChange={(e) => setManualPoForm((f) => ({ ...f, purchase_date: e.target.value }))}
                style={inputFont(manualBoxStyle)} />
              {manualPoForm.purchase_date && manualPoForm.purchase_date < today() && (
                <p style={{ fontSize: 11, color: 'var(--color-text-muted)', margin: '4px 0 0' }}>
                  Backdated — stock, cost and the price will be filed under this date.
                </p>
              )}
            </div>
          </div>

          {/* What this shop usually sells us, once the name is a shop on
              file. The tiles work like the till (owner, 2026-09-14: "1 click
              = quantity 1, 2 clicks = quantity 2"): a tap adds the item, each
              tap after that is one more, the badge counts, and − takes one
              off. The line opens on its brand, box and price like any other. */}
          {matchedSupplier && (
            <div
              data-testid="manual-po-frequent"
              style={{ marginBottom: 12, padding: '10px 12px', border: '1px dashed var(--color-border)', borderRadius: 10, background: 'var(--color-bg)' }}
            >
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-text-secondary)', marginBottom: 6 }}>
                Usually bought from {matchedSupplier.name} — tap once for each one you are buying
              </div>
              {frequentLoading && frequent?.supplierId !== matchedSupplier.id ? (
                <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Looking up what you usually buy here…</span>
              ) : frequent && frequent.items.length === 0 ? (
                <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Nothing on record from here yet — pick items below.</span>
              ) : (
                <>
                  {(frequent?.items.length ?? 0) > 8 && (
                    <input
                      aria-label="Find in usual items"
                      placeholder="Find…"
                      value={frequentFind}
                      onChange={(e) => setFrequentFind(e.target.value)}
                      style={inputFont({ ...manualBoxStyle, marginBottom: 8 })}
                    />
                  )}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 6 }}>
                    {(frequent?.items ?? [])
                      .filter((fi) => frequentFind.trim() === '' || fi.item.name.toLowerCase().includes(frequentFind.trim().toLowerCase()))
                      .map((fi) => {
                        const count = frequentCount(fi.item.id);
                        return (
                          <div key={fi.item.id} style={{ display: 'flex', gap: 4, alignItems: 'stretch' }}>
                            <button
                              type="button"
                              data-testid={`manual-po-frequent-${fi.item.id}`}
                              aria-label={`Add one ${fi.item.name}`}
                              onClick={() => tapFrequentItem(fi)}
                              title={`Bought on ${fi.orders} order${fi.orders === 1 ? '' : 's'} from here — tap to add one`}
                              style={{
                                flex: 1, minWidth: 0, minHeight: 52, textAlign: 'left', padding: '6px 10px', borderRadius: 10, cursor: 'pointer',
                                border: `1.5px solid ${count > 0 ? 'var(--color-primary)' : 'var(--color-border)'}`,
                                background: count > 0 ? 'var(--color-bg)' : 'var(--color-surface)',
                                color: 'var(--color-text)', fontFamily: 'inherit', fontSize: 13,
                              }}
                            >
                              <span style={{ display: 'flex', justifyContent: 'space-between', gap: 6, alignItems: 'center', fontWeight: 700 }}>
                                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{fi.item.name}</span>
                                {count > 0 && (
                                  <span
                                    data-testid={`manual-po-frequent-count-${fi.item.id}`}
                                    style={{ background: 'var(--color-primary)', color: 'var(--color-surface)', borderRadius: 999, padding: '1px 8px', fontSize: 12, flexShrink: 0 }}
                                  >
                                    ×{tidyNumber(count)}
                                  </span>
                                )}
                              </span>
                              <span style={{ display: 'block', fontSize: 11, color: 'var(--color-text-muted)' }}>{frequentTileNote(fi)}</span>
                            </button>
                            {count > 0 && (
                              <button
                                type="button"
                                aria-label={`One less ${fi.item.name}`}
                                onClick={() => untapFrequentItem(fi)}
                                style={{
                                  width: 40, borderRadius: 10, border: '1.5px solid var(--color-border)', cursor: 'pointer',
                                  background: 'var(--color-surface)', color: 'var(--color-text)', fontFamily: 'inherit', fontSize: 18, fontWeight: 700,
                                }}
                              >
                                −
                              </button>
                            )}
                          </div>
                        );
                      })}
                  </div>
                </>
              )}
            </div>
          )}

          {/* minmax(0, 1fr): a long name on one row must not widen every row past the phone. */}
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 8 }}>
            {manualPoForm.lines.map((line, idx) => (line.charge ? (
              // A charge, not stock: a bag the shop charged for, delivery, a fee.
              <div key={idx} data-testid={`manual-po-line-${idx}`} style={{ display: 'grid', gap: 8, border: '1px solid var(--color-border)', borderRadius: 10, padding: 12, background: 'var(--color-bg)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-text-secondary)' }} data-testid={`manual-po-charge-${idx}`}>Item {idx + 1} · extra charge, not stock</span>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <Btn small variant="ghost" aria-label={`Item ${idx + 1} is stock`}
                      onClick={() => {
                        setManualPoForm((f) => ({ ...f, lines: f.lines.map((l, i) => i === idx ? { ...l, charge: null, newItem: canManageStock && l.charge ? { name: l.charge.name, unit: '' } : null } : l) }));
                        setOpenLine(idx);
                      }}>It is stock</Btn>
                    {manualPoForm.lines.length > 1 && (
                      <Btn small variant="ghost" onClick={() => removeManualLine(idx)} aria-label={`Remove item ${idx + 1}`}>Remove</Btn>
                    )}
                  </div>
                </div>
                {line.bill && (
                  <p style={{ fontSize: 12, color: 'var(--color-text-secondary)', margin: 0, lineHeight: 1.45 }}>On the bill: {line.bill.name} · {billLineText(line.bill)}</p>
                )}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 160px), 1fr))', gap: 8 }}>
                  <div>
                    <label htmlFor={`manual-po-charge-name-${idx}`} style={lineLabelStyle}>What it is</label>
                    <input id={`manual-po-charge-name-${idx}`} value={line.charge.name} placeholder="Bag, delivery…"
                      onChange={(e) => setManualPoForm((f) => ({ ...f, lines: f.lines.map((l, i) => i === idx ? { ...l, charge: { name: e.target.value } } : l) }))}
                      style={inputFont(manualBoxStyle)} />
                  </div>
                  <div>
                    <label htmlFor={`manual-po-charge-amount-${idx}`} style={lineLabelStyle}>Amount (MVR)</label>
                    <input id={`manual-po-charge-amount-${idx}`} inputMode="decimal" value={line.unit_cost}
                      onChange={(e) => setManualPoForm((f) => ({ ...f, lines: f.lines.map((l, i) => i === idx ? { ...l, unit_cost: e.target.value } : l) }))}
                      style={inputFont(manualBoxStyle)} />
                  </div>
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                  <input type="checkbox" checked={line.gst} aria-label={`GST inside the charge on item ${idx + 1}`}
                    onChange={(e) => setManualPoForm((f) => ({ ...f, lines: f.lines.map((l, i) => i === idx ? { ...l, gst: e.target.checked } : l) }))} />
                  8% GST is inside this amount
                </label>
                <p style={{ fontSize: 12, color: 'var(--color-text-muted)', margin: 0 }}>It stays in the order total. Nothing goes into your inventory.</p>
              </div>
            ) : openLine === idx ? (
              <div key={idx} data-testid={`manual-po-line-${idx}`} style={{ border: '1.5px solid var(--color-primary)', borderRadius: 10, padding: 12, background: 'var(--color-surface)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-text-secondary)' }}>Item {idx + 1}</span>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {!line.selection && (
                      <Btn small variant="ghost" aria-label={`Item ${idx + 1} is a charge, not stock`}
                        onClick={() => setManualPoForm((f) => ({ ...f, lines: f.lines.map((l, i) => i === idx ? {
                          ...l, selection: null, newItem: null, quantity: '1',
                          charge: { name: l.newItem?.name ?? l.bill?.name ?? '' },
                          unit_cost: l.bill ? String(l.bill.amount) : l.unit_cost,
                        } : l) }))}>A charge, not stock</Btn>
                    )}
                    {line.selection && (
                      <Btn small variant="secondary" onClick={() => setOpenLine(null)} aria-label={`Done with item ${idx + 1}`}>Done</Btn>
                    )}
                    {manualPoForm.lines.length > 1 && (
                      <Btn small variant="ghost" onClick={() => removeManualLine(idx)} aria-label={`Remove item ${idx + 1}`}>Remove</Btn>
                    )}
                  </div>
                </div>
                {line.bill && (
                  <p style={{ fontSize: 12, color: line.bill.unsure ? 'var(--color-warning-strong)' : 'var(--color-text-secondary)', margin: '0 0 6px', lineHeight: 1.45 }} data-testid={`manual-po-bill-line-${idx}`}>
                    On the bill: {line.bill.name} · {billLineText(line.bill)}{line.bill.unsure ? '. This one was hard to read: check it.' : ''}
                    {billPackText(line.bill) && <><br /><span data-testid={`manual-po-bill-pack-${idx}`}>{billPackText(line.bill)}</span></>}
                    {billCheckText(line.bill).goesIn && <><br /><span data-testid={`manual-po-bill-goes-in-${idx}`}>{billCheckText(line.bill).goesIn}</span></>}
                    {billCheckText(line.bill).price && (
                      <><br /><strong style={{ color: 'var(--color-warning-strong)' }} data-testid={`manual-po-bill-price-${idx}`}>{billCheckText(line.bill).price}</strong></>
                    )}
                  </p>
                )}
                <ItemSearch
                  kind="inventory"
                  value={line.selection}
                  onChange={(sel) => {
                    setManualPoForm((f) => ({
                      ...f,
                      lines: f.lines.map((l, i) => i === idx ? {
                        ...l,
                        selection: sel,
                        // A new item's packs are its own; keep neither the old
                        // choice nor the old list, or a case of eggs could end up
                        // multiplying a sack of flour.
                        unitText: '',
                        packs: [],
                        newPackQty: '',
                        newItem: null,
                        // Another item's brands are not this one's.
                        brand: '',
                        brands: [],
                        last: null,
                        // And its boxes are the screen's to fill again.
                        costTyped: false,
                        unitTyped: false,
                        /*
                         * Blank, not the item's average cost: loadPacksFor is
                         * about to fill it with what was actually last paid,
                         * for the box it was last bought in, and an average
                         * per unit sitting in a per-box field is worse than an
                         * empty one. Falls back below when nothing is on record.
                         */
                        unit_cost: '',
                        gst: (sel?.item.gst_rate_bp ?? 0) > 0,
                        // Read from a bill: what was paid is on the bill, not in last week's order.
                        ...(l.bill ? { unit_cost: String(l.bill.unit_price), unitText: l.bill.unit, costTyped: true, unitTyped: true, gst: l.gst, brand: l.brand } : {}),
                      } : l),
                    }));
                    if (sel) void loadPacksFor(idx, sel.item.id);
                  }}
                  placeholder="Search inventory item…"
                />
                {/* Not on the list? Add it here. Always on screen rather than
                    hidden behind an empty search result, because a control you
                    have to fail a search to discover is a control nobody finds. */}
                {!line.selection && canManageStock && !line.newItem && (
                  <button
                    type="button"
                    onClick={() => setManualPoForm((f) => ({
                      ...f,
                      lines: f.lines.map((l, i) => i === idx ? { ...l, newItem: { name: '', unit: '' } } : l),
                    }))}
                    style={{
                      marginTop: 6, background: 'none', border: 'none', padding: '4px 0', cursor: 'pointer',
                      fontFamily: 'inherit', fontSize: 12, fontWeight: 700, color: 'var(--color-primary)',
                    }}
                  >
                    + Item not on the list
                  </button>
                )}
                {line.newItem && (
                  <div style={{
                    marginTop: 8, padding: 10, borderRadius: 10,
                    border: '1.5px dashed var(--color-border)', background: 'var(--color-bg)',
                  }}>
                    <p style={{ fontSize: 12, color: 'var(--color-text-secondary)', margin: '0 0 8px', lineHeight: 1.45 }}>
                      Adds it to your inventory so you can buy it now and track it from here on.
                    </p>
                    <div data-responsive-grid style={{ display: 'grid', '--cols': '1fr 1fr', gap: 8 }}>
                      <input
                        aria-label={`New item name for item ${idx + 1}`}
                        placeholder="Item name, e.g. Egg"
                        value={line.newItem.name}
                        onChange={(e) => setManualPoForm((f) => ({
                          ...f,
                          lines: f.lines.map((l, i) => i === idx && l.newItem
                            ? { ...l, newItem: { ...l.newItem, name: e.target.value } } : l),
                        }))}
                        style={inputFont(manualBoxStyle)}
                      />
                      <input
                        aria-label={`New item unit for item ${idx + 1}`}
                        list="manual-po-unit-suggestions"
                        placeholder="Counted in — piece, kg, litre…"
                        value={line.newItem.unit}
                        onChange={(e) => setManualPoForm((f) => ({
                          ...f,
                          lines: f.lines.map((l, i) => i === idx && l.newItem
                            ? { ...l, newItem: { ...l.newItem, unit: e.target.value } } : l),
                        }))}
                        style={inputFont(manualBoxStyle)}
                      />
                    </div>
                    <p style={{ fontSize: 11, color: 'var(--color-text-muted)', margin: '6px 0 0', lineHeight: 1.45 }}>
                      The smallest unit you count on the shelf. Packs like a case or tray go in the unit box after.
                    </p>
                    <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                      <Btn small onClick={() => void saveNewItem(idx)} disabled={manualPoSaving}>Save item</Btn>
                      <Btn small variant="ghost" onClick={() => setManualPoForm((f) => ({
                        ...f,
                        lines: f.lines.map((l, i) => i === idx ? { ...l, newItem: null } : l),
                      }))}>Cancel</Btn>
                    </div>
                  </div>
                )}

                {/* Brand, how many and at what — side by side on a desk, one
                    under another on a phone. Labels above the boxes, not
                    placeholders inside them: a placeholder is gone the moment
                    you type. */}
                <div data-responsive-grid style={{ display: 'grid', '--cols': '1.2fr 1.2fr 1fr', gap: 8, marginTop: 10 }}>
                  <div>
                    <label style={lineLabelStyle}>Brand</label>
                    {line.selection ? (
                      <PickOrType
                        ariaLabel={`Brand for item ${idx + 1}`}
                        options={line.brands.map((b) => ({ value: b, label: b }))}
                        value={line.brand}
                        emptyLabel="No brand"
                        addLabel="＋ A brand not bought before"
                        placeholder="Whose one is it"
                        onChange={(v) => setManualPoForm((f) => ({
                          ...f,
                          lines: f.lines.map((l, i) => {
                            if (i !== idx) return l;
                            /*
                             * Choosing a brand chooses its box and its price.
                             * Owner, 2026-09-12: "when that brand is selected in
                             * manual po and everything, its default values appear
                             * automatically." Only a box the buyer has not
                             * touched is filled: a price already typed is theirs.
                             */
                            const opening = lineOpening(l.packs, v, l.last);
                            return {
                              ...l,
                              brand: v,
                              unitText: opening && !l.unitTyped ? (opening.pack?.name ?? '') : l.unitText,
                              unit_cost: opening && !l.costTyped && opening.price != null
                                ? String(opening.price)
                                : l.unit_cost,
                            };
                          }),
                        }))}
                      />
                    ) : (
                      line.bill ? (
                        /* From a bill, the brand was read with the line: shown and changeable before the item
                           is picked or saved (owner, 2026-11-30: "why it didn't pick the brand for vinegar?";
                           it had, and the box hid it until the new item was saved). */
                        <input
                          value={line.brand} placeholder="Brand on the bill" aria-label={`Brand for item ${idx + 1}`}
                          data-testid={`manual-po-bill-brand-${idx}`} style={inputFont({ ...manualBoxStyle })}
                          onChange={(e) => setManualPoForm((f) => ({ ...f, lines: f.lines.map((l, i) => (i === idx ? { ...l, brand: e.target.value } : l)) }))}
                        />
                      ) : (
                        <input disabled placeholder="Pick an item first" aria-label={`Brand for item ${idx + 1}`} style={inputFont({ ...manualBoxStyle, opacity: 0.6 })} />
                      )
                    )}
                    {/* The packet itself. A brand name is only a name until you
                        are standing in front of the shelf (owner, 2026-09-09). */}
                    {line.selection && (line.selection.item.photo_url || line.brandPhotos[brandKey(line.brand)]) && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }} data-testid={`manual-po-brand-photo-${idx}`}>
                        {/* The thing itself first, then the packet (audit, 2026-09-18). */}
                        <ItemThumb url={line.selection.item.photo_url} name={line.selection.item.name} size={40} />
                        {line.brandPhotos[brandKey(line.brand)] && (
                          <>
                            <BrandThumb photo={line.brandPhotos[brandKey(line.brand)]} size={40} />
                            <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>This is what {line.brand} looks like.</span>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                  <div>
                    <label htmlFor={`manual-po-qty-${idx}`} style={lineLabelStyle}>Quantity</label>
                    {/* Quantity and the unit it is counted in, together. The unit
                        box is always on screen — greyed until an item is picked,
                        since only the item knows what it is sold in. */}
                    <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                      <input id={`manual-po-qty-${idx}`} type="number" min="0.000001" step="any"
                        aria-label={`Quantity for item ${idx + 1}`}
                        value={line.quantity}
                        onChange={(e) => setManualPoForm((f) => ({ ...f, lines: f.lines.map((l, i) => i === idx ? { ...l, quantity: e.target.value } : l) }))}
                        style={inputFont({ ...manualBoxStyle, width: 84, flexShrink: 0 })} />
                      {/*
                        The unit, as a search-and-pick box like the brand's.
                        This was a text box with a browser datalist, and a
                        datalist only offers rows that match what is already
                        typed: with "Packet of 2.25 Kg" in the box, Dano's
                        other pack, "Packet of 900g", was nowhere to be seen
                        (owner, 2026-09-17: "in manual po it doesn't show the
                        second pack"). Open this and every pack of the chosen
                        brand is there, its own first; type and it narrows;
                        type a word the item has no pack for and the line asks
                        what it holds, as before.
                      */}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <PickOrType
                          ariaLabel={`Unit for item ${idx + 1}`}
                          placeholder={line.selection?.item.unit ?? 'kg, case…'}
                          value={line.unitText}
                          options={unitChoices(line)}
                          onChange={(v) => setManualPoForm((f) => ({
                            ...f,
                            lines: f.lines.map((l, i) => i === idx ? { ...l, unitText: v, unitTyped: true } : l),
                          }))}
                          style={{ ...manualBoxStyle, minHeight: 0, padding: '8px 30px 8px 10px' }}
                        />
                      </div>
                    </div>
                  </div>
                  <div>
                    <label htmlFor={`manual-po-cost-${idx}`} style={lineLabelStyle}>
                      {linePack(line)
                        ? `Price per ${linePack(line)!.name.toLowerCase()} (MVR)`
                        : `Unit cost (MVR${line.selection ? ` per ${line.selection.item.unit}` : ''})`}
                    </label>
                    <input id={`manual-po-cost-${idx}`} type="number" min="0" step="0.01"
                      aria-label={`Unit cost for item ${idx + 1}`}
                      value={line.unit_cost}
                      onChange={(e) => setManualPoForm((f) => ({ ...f, lines: f.lines.map((l, i) => i === idx ? { ...l, unit_cost: e.target.value, costTyped: true } : l) }))}
                      style={inputFont(manualBoxStyle)} />
                  </div>
                </div>

                {/* Where the filled-in numbers came from, and when — a price
                    carried over from months ago should be visibly old rather
                    than quietly authoritative. */}
                {line.selection && line.last && (
                  <p data-testid={`manual-po-last-${idx}`} style={{ margin: '6px 0 0', fontSize: 11, color: 'var(--color-text-muted)' }}>
                    Last bought{line.last.purchase_date ? ` ${line.last.purchase_date}` : ''}
                    {line.last.supplier ? ` from ${line.last.supplier}` : ''}
                    {': '}
                    {line.last.pack_name && line.last.pack_cost != null
                      ? `${mvr(line.last.pack_cost)} a ${line.last.pack_name} (${tidyNumber(line.last.pack_size)} ${line.selection.item.unit})`
                      : `${mvr(line.last.unit_cost)} a ${line.selection.item.unit}`}
                    {line.last.brand ? ` · ${line.last.brand}` : ''}
                    {line.last.pack_name && line.last.purchase_unit_id === null && !line.packs.some((p) => p.conversion && p.name.trim().toLowerCase() === line.last!.pack_name!.trim().toLowerCase())
                      ? ' — that pack has changed since, so this line is counted loose.'
                      : ''}
                  </p>
                )}
                {usualPriceNote(line) && (
                  <p data-testid={`manual-po-usual-${idx}`} style={{ margin: '4px 0 0', fontSize: 11, color: 'var(--color-text-muted)' }}>
                    {usualPriceNote(line)}
                  </p>
                )}
                {linePack(line)?.conversion && (
                  <p data-testid={`manual-po-conversion-note-${idx}`} style={{ margin: '4px 0 0', fontSize: 11, color: 'var(--color-text-muted)' }}>
                    1 {linePack(line)!.name.toLowerCase()} = {tidyNumber(Number(linePack(line)!.base_units))} {line.selection?.item.unit}, from Inventory → Unit Conversions. Nothing to set up.
                  </p>
                )}
                {/* The typed unit is not one this item has been bought by, so
                    it cannot be priced until somebody says what it holds. */}
                {needsPackSize(line) && (
                  <div style={{
                    marginTop: 8, padding: 10, borderRadius: 10,
                    border: '1.5px dashed var(--color-warning)', background: 'var(--color-bg)',
                  }}>
                    {canManageStock ? (
                      <>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', fontSize: 13 }}>
                          <span>1 {line.unitText.trim().toLowerCase()} =</span>
                          <input
                            aria-label={`Size of one ${line.unitText.trim().toLowerCase()} for item ${idx + 1}`}
                            type="number"
                            min="0.000001"
                            step="any"
                            placeholder="210"
                            value={line.newPackQty}
                            onChange={(e) => setManualPoForm((f) => ({
                              ...f,
                              lines: f.lines.map((l, i) => i === idx ? { ...l, newPackQty: e.target.value } : l),
                            }))}
                            style={inputFont({ ...manualBoxStyle, width: 90 })}
                          />
                          <span>{line.selection?.item.unit}</span>
                          <Btn small onClick={() => void saveNewPack(idx)} disabled={manualPoSaving}>Save</Btn>
                        </div>
                        <p style={{ fontSize: 12, color: 'var(--color-text-muted)', margin: '6px 0 0', lineHeight: 1.45 }}>
                          Saved against this item, so next time you only have to type the word.
                        </p>
                      </>
                    ) : (
                      <p style={{ fontSize: 12, color: 'var(--color-text-secondary)', margin: 0, lineHeight: 1.45 }}>
                        This item has not been bought by the {line.unitText.trim().toLowerCase()} before.
                        Someone who manages stock needs to set that up.
                      </p>
                    )}
                  </div>
                )}
                {/* What this line puts on the shelf and what one of them costs.
                    The number the owner asked for: buy a case, see the price of
                    an egg, before saving rather than after. */}
                {linePack(line) && manualLineBase(line) !== null && (
                  <p data-testid={`manual-po-conversion-${idx}`} style={{ fontSize: 12, color: 'var(--color-text-secondary)', margin: '8px 0 0', lineHeight: 1.45 }}>
                    Adds <strong style={{ color: 'var(--color-text)' }}>
                      {Number(manualLineBase(line)!.quantity.toFixed(3))} {line.selection?.item.unit}
                    </strong>{' '}to stock, at <strong style={{ color: 'var(--color-text)' }}>
                      MVR {manualLineBase(line)!.unitCost.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}
                    </strong>{' '}per {line.selection?.item.unit}.
                  </p>
                )}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, cursor: 'pointer', color: 'var(--color-text-secondary)' }}>
                    <input
                      type="checkbox"
                      aria-label={`GST inside the price for item ${idx + 1}`}
                      checked={line.gst}
                      onChange={(e) => setManualPoForm((f) => ({ ...f, lines: f.lines.map((l, i) => i === idx ? { ...l, gst: e.target.checked } : l) }))}
                    />
                    8% GST inside this price — comes back with the tax invoice
                  </label>
                  {/* What this line costs, so a slip in either box is visible
                      here rather than in the total after the order is saved. */}
                  <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                    Line total{' '}
                    <span data-testid={`manual-po-line-total-${idx}`} style={{ fontWeight: 700, color: 'var(--color-text)', fontVariantNumeric: 'tabular-nums' }}>
                      {manualLineTotal(line) === null ? '—' : mvr(manualLineTotal(line))}
                    </span>
                  </span>
                </div>
              </div>
            ) : (
              // A line not being worked on is one row: what, how many, at
              // what, and what it comes to. Tap it to open it.
              <div key={idx} data-testid={`manual-po-line-${idx}`} style={{ display: 'flex', alignItems: 'center', gap: 6, border: '1px solid var(--color-border)', borderRadius: 10, padding: '8px 10px', background: 'var(--color-surface)' }}>
                <button
                  type="button"
                  aria-label={`Edit item ${idx + 1}`}
                  onClick={() => setOpenLine(idx)}
                  style={{ flex: 1, minWidth: 0, textAlign: 'left', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', color: 'inherit' }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'baseline' }}>
                    <span style={{ fontWeight: 700, fontSize: 14, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {line.selection ? line.selection.item.name : line.bill ? `Not in your inventory: ${line.bill.name}` : 'No item picked yet'}
                    </span>
                    <span data-testid={`manual-po-line-total-${idx}`} style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
                      {manualLineTotal(line) === null ? '—' : mvr(manualLineTotal(line))}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, color: manualLineTotal(line) === null ? 'var(--color-warning-strong)' : 'var(--color-text-secondary)', marginTop: 2 }}>
                    {line.bill && !line.selection ? `On the bill: ${billLineText(line.bill)}. Tap to pick or add the item.` : lineSummaryText(line)}
                    {(line.bill?.unsure || line.bill?.check?.price_off) && line.selection ? ' · check this line' : ''}
                  </div>
                </button>
                {manualPoForm.lines.length > 1 && (
                  <Btn small variant="ghost" onClick={() => removeManualLine(idx)} aria-label={`Remove item ${idx + 1}`}><X size={16} aria-hidden /></Btn>
                )}
              </div>
            )))}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '10px 0 12px' }}>
            <Btn small variant="secondary" onClick={addManualLine}>
              + Add line
            </Btn>
            {/* A bag the shop charged for, delivery, a fee: paid for, never stocked. */}
            <Btn small variant="ghost" onClick={() => setManualPoForm((f) => ({ ...f, lines: [...f.lines, { ...blankManualLine(), charge: { name: '' }, unit_cost: '' }] }))}>
              + Add a charge (bag, delivery)
            </Btn>
          </div>
          <label htmlFor="manual-po-notes" style={lineLabelStyle}>Notes (optional)</label>
          <textarea id="manual-po-notes" rows={1} value={manualPoForm.notes} onChange={(e) => setManualPoForm((f) => ({ ...f, notes: e.target.value }))}
            style={inputFont({ ...manualBoxStyle, resize: 'vertical', marginBottom: 12 })} />
          {/* Paid at the counter? Without this every manual PO read "you
              owe" the shop once received, even one paid on the spot. */}
          <div data-testid="manual-po-paid" style={{ marginBottom: 12 }}>
            <span style={lineLabelStyle}>Did you pay?</span>
            <div role="group" aria-label="Did you pay?" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {([['full', 'Paid in full'], ['part', 'Paid part'], ['none', 'Not paid yet']] as const).map(([value, label]) => (
                <Btn key={value} small variant={manualPoForm.paid === value ? 'primary' : 'secondary'} aria-pressed={manualPoForm.paid === value}
                  data-testid={`manual-po-paid-${value}`}
                  onClick={() => setManualPoForm((f) => ({ ...f, paid: value }))}>
                  {label}
                </Btn>
              ))}
            </div>
            {manualPoForm.paid !== 'none' && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8, alignItems: 'center' }}>
                {manualPoForm.paid === 'part' && (
                  <input type="number" min="0.01" step="0.01" inputMode="decimal" aria-label="Amount paid"
                    data-testid="manual-po-paid-amount" placeholder="Amount paid"
                    value={manualPoForm.paid_amount}
                    onChange={(e) => setManualPoForm((f) => ({ ...f, paid_amount: e.target.value }))}
                    style={inputFont({ ...manualBoxStyle, width: 'min(100%, 160px)' })} />
                )}
                <div role="group" aria-label="Paid by" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {([['cash', 'Cash'], ['transfer', 'Transfer'], ['other', 'Other']] as const).map(([value, label]) => (
                    <Btn key={value} small variant={manualPoForm.paid_method === value ? 'primary' : 'secondary'} aria-pressed={manualPoForm.paid_method === value}
                      data-testid={`manual-po-paid-method-${value}`}
                      onClick={() => setManualPoForm((f) => ({ ...f, paid_method: value }))}>
                      {label}
                    </Btn>
                  ))}
                </div>
              </div>
            )}
            <p style={{ margin: '6px 0 0', fontSize: 11, color: 'var(--color-text-muted)' }}>
              {manualPoForm.paid === 'none'
                ? 'It shows as owed to the shop until you record a payment on their page.'
                : manualPoForm.paid === 'part'
                  ? 'The rest shows as owed to the shop.'
                  : 'Nothing will show as owed to the shop.'}
            </p>
          </div>
          {/* The total lives in the footer, which stays on screen however
              long the order is: the number to check against the receipt in
              your hand, before you save rather than after. Incomplete lines
              are left out and said so. */}
          <ModalActions>
            <div style={{ marginRight: 'auto', display: 'flex', flexDirection: 'column', justifyContent: 'center', minWidth: 0 }}>
              <span style={{ fontSize: 11, color: 'var(--color-text-muted)', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <span>Order total</span>
                {manualPoIncompleteLines > 0 && (
                  <span style={{ color: 'var(--color-warning-strong)' }}>{manualPoIncompleteLines} line{manualPoIncompleteLines === 1 ? '' : 's'} not counted yet</span>
                )}
              </span>
              <span data-testid="manual-po-order-total" style={{ fontSize: 18, fontWeight: 800, color: 'var(--color-text)', fontVariantNumeric: 'tabular-nums' }}>
                {mvr(manualPoTotal)}
              </span>
            </div>
            <Btn variant="ghost" onClick={() => setShowManualPo(false)}>Cancel</Btn>
            <Btn onClick={() => void handleCreateManualPo()} disabled={manualPoSaving}>{manualPoSaving ? 'Creating…' : 'Create PO'}</Btn>
          </ModalActions>
        </Modal>
      )}

      {/* Cancel modal. Was "Reject", which is approval-workflow wording for a
          manager turning somebody down — the everyday reason is that the
          supplier cannot deliver or the order was a mistake. */}
      {rejectId !== null && (
        <Modal title="Cancel Purchase Order" onClose={() => setRejectId(null)} maxWidth={420}>
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 16 }}>
            Say why, so the order still explains itself later. Anything already delivered
            against it stays received — cancelling only closes what is left.
          </p>
          <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-text-secondary)', display: 'block', marginBottom: 4 }}>Reason *</label>
          <textarea
            rows={3}
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="e.g. Supplier out of stock, ordered twice, price too high…"
            style={inputFont({ width: '100%', padding: '8px 10px', border: '1.5px solid var(--color-border)', borderRadius: 10, fontSize: 13, fontFamily: 'inherit', resize: 'vertical', boxSizing: 'border-box', marginBottom: 4 })}
          />
          <ModalActions>
            <Btn variant="ghost" onClick={() => setRejectId(null)}>Keep it</Btn>
            <Btn variant="danger" onClick={() => void handleReject()} disabled={actionLoading || !rejectReason.trim()}>
              {actionLoading ? 'Cancelling…' : 'Cancel Order'}
            </Btn>
          </ModalActions>
        </Modal>
      )}

      {/* Edit the lines. Only reachable while nothing has been received — the
          server refuses otherwise, and the button is not shown. */}
      {editPo && (
        <Modal title={`Edit ${editPo.purchase_number}`} onClose={() => setEditPo(null)} maxWidth={680}>
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 14 }}>
            Nothing has arrived against this order yet, so all of it can still change: who it was
            bought from, the date, the lines. Quantity and cost are counted in whatever each line is
            bought by — pick the pack under the name, and the figure beneath says what that comes to in stock.
          </p>

          <div data-responsive-grid style={{ display: 'grid', '--cols': '1fr 1fr', gap: 10, marginBottom: 12 }}>
            <div style={{ gridColumn: '1 / -1' }}>
              <label style={lineLabelStyle}>Bought from *</label>
              <PickOrType
                ariaLabel="Edit bought from"
                options={manualSuppliers.map((s) => ({ value: s.name, label: s.name }))}
                value={editHeader.supplier_name_text}
                emptyLabel="Pick a shop or supplier"
                placeholder="Search a shop, or type a new one"
                onChange={(v) => setEditHeader((h) => ({ ...h, supplier_name_text: v }))}
              />
            </div>
            <div>
              <label htmlFor="po-edit-purchase-date" style={lineLabelStyle}>Purchase date *</label>
              <input
                id="po-edit-purchase-date" type="date" value={editHeader.purchase_date} max={today()}
                data-testid="po-edit-purchase-date"
                onChange={(e) => setEditHeader((h) => ({ ...h, purchase_date: e.target.value }))}
                style={inputFont(manualBoxStyle)}
              />
            </div>
            <div>
              <label htmlFor="po-edit-expected-date" style={lineLabelStyle}>Expected delivery</label>
              <input
                id="po-edit-expected-date" type="date" value={editHeader.expected_delivery_date}
                data-testid="po-edit-expected-date"
                onChange={(e) => setEditHeader((h) => ({ ...h, expected_delivery_date: e.target.value }))}
                style={inputFont(manualBoxStyle)}
              />
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <label htmlFor="po-edit-notes" style={lineLabelStyle}>Notes</label>
              <textarea
                id="po-edit-notes" aria-label="Notes" value={editHeader.notes} rows={2}
                onChange={(e) => setEditHeader((h) => ({ ...h, notes: e.target.value }))}
                style={inputFont({ ...manualBoxStyle, minHeight: 56, padding: '8px 12px', resize: 'vertical' })}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gap: 8, marginBottom: 12 }} data-testid="po-edit-lines">
            {editLines.map((line, idx) => (
              <div
                key={idx}
                data-testid={`po-edit-line-${idx}`}
                className="po-edit-line"
              >
                <span style={{ fontSize: 13, fontWeight: 600 }}>
                  {line.name}
                  {/* Which pack the two boxes are counted in. Without this the
                      pack was dropped on save and the pack figures were read
                      as loose units. */}
                  {line.packs.length > 0 && (
                    <select
                      aria-label={`Buy ${line.name} by`}
                      data-testid={`po-edit-pack-${idx}`}
                      value={line.purchase_unit_id}
                      onChange={(e) => setEditLines((rows) => rows.map((r, i) => i === idx ? { ...r, purchase_unit_id: e.target.value, lostPack: null } : r))}
                      style={inputFont({ display: 'block', marginTop: 4, padding: '4px 6px', border: '1.5px solid var(--color-border)', borderRadius: 8, fontSize: 12, fontFamily: 'inherit', maxWidth: '100%' })}
                    >
                      <option value="">{line.base_unit ? `by the ${line.base_unit}` : 'by the unit'}</option>
                      {line.packs.map((pack) => (
                        <option key={pack.id} value={String(pack.id)}>
                          by the {pack.name} ({tidyNumber(pack.base_units)}{line.base_unit ? ` ${line.base_unit}` : ''})
                        </option>
                      ))}
                    </select>
                  )}
                  {line.lostPack && (
                    <span style={{ display: 'block', fontSize: 11, color: 'var(--color-warning)', fontWeight: 400, marginTop: 2 }} data-testid={`po-edit-lostpack-${idx}`}>
                      Was bought as {line.lostPack}, which no longer exists — now counted in {line.base_unit || 'units'}.
                    </span>
                  )}
                  {/* The brand, offered from what this item has been bought as. */}
                  <div style={{ marginTop: 4, fontWeight: 400 }}>
                    <PickOrType
                      ariaLabel={`Brand for ${line.name}`}
                      options={line.brands.map((b) => ({ value: b, label: b }))}
                      value={line.brand}
                      emptyLabel="No brand"
                      placeholder="Brand"
                      onChange={(v) => setEditLines((rows) => rows.map((r, i) => i === idx ? { ...r, brand: v } : r))}
                      style={{ minHeight: 34, fontSize: 12, padding: '0 30px 0 8px' }}
                    />
                  </div>
                  {/* What the two boxes come to in the item's own unit. */}
                  {editLineBase(line) !== null && (
                    <span style={{ display: 'block', fontSize: 11, color: 'var(--color-text-muted)', fontWeight: 400, marginTop: 2 }} data-testid={`po-edit-base-${idx}`}>
                      = {tidyNumber(editLineBase(line)!)}{line.base_unit ? ` ${line.base_unit}` : ''}
                    </span>
                  )}
                </span>
                <input
                  aria-label={`Quantity for ${line.name}`}
                  type="number" min="0" step="any" value={line.quantity}
                  onChange={(e) => setEditLines((rows) => rows.map((r, i) => i === idx ? { ...r, quantity: e.target.value } : r))}
                  style={inputFont({ padding: '6px 8px', border: '1.5px solid var(--color-border)', borderRadius: 8, fontSize: 13, width: '100%', boxSizing: 'border-box' })}
                />
                <input
                  aria-label={`Unit cost for ${line.name}`}
                  type="number" min="0" step="any" value={line.unit_cost}
                  onChange={(e) => setEditLines((rows) => rows.map((r, i) => i === idx ? { ...r, unit_cost: e.target.value } : r))}
                  style={inputFont({ padding: '6px 8px', border: '1.5px solid var(--color-border)', borderRadius: 8, fontSize: 13, width: '100%', boxSizing: 'border-box' })}
                />
                <label style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 12, whiteSpace: 'nowrap', cursor: 'pointer' }} title="8% GST inside this price, claimable with the supplier's tax invoice">
                  <input
                    type="checkbox"
                    aria-label={`GST inside the price for ${line.name}`}
                    checked={line.gst}
                    onChange={(e) => setEditLines((rows) => rows.map((r, i) => i === idx ? { ...r, gst: e.target.checked } : r))}
                  />
                  GST
                </label>
                <Btn
                  small variant="ghost"
                  onClick={() => setEditLines((rows) => rows.filter((_, i) => i !== idx))}
                >
                  Remove
                </Btn>
              </div>
            ))}
          </div>
          {/* Forgot the eggs. Owner asked for this outright, and nothing has
              arrived against the order — it is still just a document, and the
              policy above already refuses this modal once anything lands. */}
          <div style={{ border: '1px dashed var(--color-border)', borderRadius: 10, padding: '10px 12px', marginBottom: 12 }}>
            <p style={{ fontSize: 12, fontWeight: 700, margin: '0 0 8px' }}>Add an item to this order</p>
            <ItemSearch
              kind="inventory"
              value={editAddPick}
              onChange={(sel) => {
                setEditAddPick(null);
                if (!sel) return;
                if (editLines.some((l) => l.inventory_item_id === String(sel.id))) {
                  setError(`${sel.label} is already on this order — edit its line instead.`);
                  return;
                }
                setEditLines((rows) => [...rows, {
                  inventory_item_id: String(sel.id),
                  name: sel.label,
                  quantity: '1',
                  unit_cost: String(sel.item.cost_per_unit ?? ''),
                  purchase_unit_id: '',
                  packs: [],
                  base_unit: sel.item.unit ?? '',
                  lostPack: null,
                  brand: '',
                  brands: [],
                  gst: (sel.item.gst_rate_bp ?? 0) > 0,
                }]);
                // Its packs, so this line can be bought by the case too.
                void getPurchaseUnits(sel.id).then((res) => setEditLines((rows) => rows.map((r) => (
                  r.inventory_item_id === String(sel.id) && r.packs.length === 0
                    ? { ...r, packs: res.purchase_units ?? [], base_unit: res.base_unit || r.base_unit, brands: res.brands ?? [] }
                    : r
                )))).catch(() => {});
              }}
              placeholder="Search inventory to add a line…"
            />
          </div>
          <ModalActions>
            <Btn variant="ghost" onClick={() => setEditPo(null)}>Cancel</Btn>
            <Btn onClick={() => void handleSaveLines()} disabled={actionLoading}>
              {actionLoading ? 'Saving…' : 'Save changes'}
            </Btn>
          </ModalActions>
        </Modal>
      )}

      {/* Delete confirm. Soft on the server, so this is not as final as it
          reads — but it is final enough from every screen, and saying so is
          better than a cheerful "removed!". */}
      {undoPo && (
        <Modal
          title={`Undo the delivery on ${undoPo.purchase_number}?`}
          onClose={() => setUndoPo(null)}
          maxWidth={460}
        >
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 8, lineHeight: 1.55 }}>
            This puts everything the delivery did back: the stock comes off the shelf, the
            prices it recorded are removed, and the input GST comes off with them.
          </p>
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 8, lineHeight: 1.55 }}>
            The order goes back to <strong style={{ color: 'var(--color-text)' }}>Ordered</strong>, where
            you can edit its lines, cancel it or delete it.
          </p>
          <p style={{ fontSize: 12, color: 'var(--color-text-muted)', marginBottom: 14, lineHeight: 1.5 }}>
            Nothing is erased. The original delivery still shows in the stock history, and so
            will this correction, with your name on it.
          </p>
          <label style={{ display: 'block', marginBottom: 16 }}>
            <span style={{ fontSize: 13, fontWeight: 600, display: 'block', marginBottom: 6 }}>
              Why is it being undone?
            </span>
            <input
              value={undoReason}
              onChange={(e) => setUndoReason(e.target.value)}
              placeholder="Received against the wrong order"
              aria-label="Reason for undoing the delivery"
              style={inputFont({
                width: '100%', minHeight: 44, padding: '0 12px', boxSizing: 'border-box',
                border: '1.5px solid var(--color-border)', borderRadius: 10,
                fontSize: 14, fontFamily: 'inherit',
                background: 'var(--color-surface)', color: 'var(--color-text)',
              })}
            />
          </label>
          <ModalActions>
            <Btn variant="ghost" onClick={() => setUndoPo(null)}>Leave it</Btn>
            <Btn
              variant="danger"
              onClick={() => void handleUndoReceipt()}
              disabled={actionLoading || undoReason.trim() === ''}
            >
              {actionLoading ? 'Undoing…' : 'Undo delivery'}
            </Btn>
          </ModalActions>
        </Modal>
      )}

      {/* What the reversal could not put right. Held on screen until it is
          dismissed rather than flashed past in a toast. */}
      {undoWarnings.length > 0 && (
        <Modal
          title={`Delivery undone — ${undoWarnings.length} thing${undoWarnings.length === 1 ? '' : 's'} to check`}
          onClose={() => setUndoWarnings([])}
          maxWidth={460}
        >
          <ul style={{ fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.6, paddingLeft: 20, margin: '0 0 16px' }}>
            {undoWarnings.map((w) => <li key={w} style={{ marginBottom: 6 }}>{w}</li>)}
          </ul>
          <ModalActions>
            <Btn onClick={() => setUndoWarnings([])}>Got it</Btn>
          </ModalActions>
        </Modal>
      )}

      {deletePo && (
        <Modal title={`Delete ${deletePo.purchase_number}?`} onClose={() => setDeletePo(null)} maxWidth={440}>
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 8, lineHeight: 1.55 }}>
            This takes the order off every list. Nothing was received against it, so no
            stock or price is affected.
          </p>
          <p style={{ fontSize: 12, color: 'var(--color-text-muted)', marginBottom: 16, lineHeight: 1.5 }}>
            The record is kept for an audit, with your name and the time — it is hidden,
            not shredded.
          </p>
          <ModalActions>
            <Btn variant="ghost" onClick={() => setDeletePo(null)}>Keep it</Btn>
            <Btn variant="danger" onClick={() => void handleDelete()} disabled={actionLoading}>
              {actionLoading ? 'Deleting…' : 'Delete order'}
            </Btn>
          </ModalActions>
        </Modal>
      )}
    </>

    </Shell>
  );
}
