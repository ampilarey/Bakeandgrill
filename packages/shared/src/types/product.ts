// ── Product / Menu types ─────────────────────────────────────────────────────

export type Modifier = {
  id: number;
  name: string;
  price: number;
  quantity?: number;
};

export type Variant = {
  id: number;
  name: string;
  name_dv?: string | null;
  price: number;
  original_price?: number;
  effective_price?: number;
  /** A size can carry its own scan codes — a large bottle is not a small one. */
  sku?: string | null;
  barcode?: string | null;
  is_active: boolean;
  sort_order?: number;
  /** Staff only: what a wholesale buyer pays for one of this size (MVR). */
  wholesale_price?: number | null;
  /**
   * Whether a customer can pick this size right now. Combines the owner's
   * "sold out today" switch with the shared ingredient pool, which sizes draw
   * on at different rates — a half portion outlives a full one. Absent means
   * nothing is limiting this size.
   */
  is_available?: boolean;
  available_stock?: number;
};

export type ItemSpecialPricing = {
  id: number;
  badge_label?: string | null;
  discount_pct?: number | null;
  original_price: number;
  effective_price: number;
};

export type Category = {
  id: number;
  name: string;
  /** The category's link on the website menu (/menu/c/{slug}). */
  slug?: string | null;
  name_dv?: string | null;
  description?: string | null;
  image_url?: string | null;
  thumb_url?: string | null;
  image_webp_url?: string | null;
  thumb_webp_url?: string | null;
  parent_id?: number | null;
  sort_order?: number;
  is_active?: boolean;
  items?: MenuItem[];
};

export type SpiceLevel = 'none' | 'mild' | 'medium' | 'hot' | 'extra_hot';

/**
 * The circle behind a cut-out thumbnail, already resolved by the server
 * (item → category → parent → menu default). `strength` is the circle's
 * opacity in percent.
 */
export type CutoutBackdrop = {
  color: string;
  strength: number;
  source?: 'default' | 'parent' | 'category' | 'item';
};

export type MenuItem = {
  id: number;
  name: string;
  name_dv?: string | null;
  /** Short name for the mobile menu card (falls back to name). */
  card_name?: string | null;
  card_name_dv?: string | null;
  description?: string | null;
  /** One-line detail on the mobile menu card (falls back to truncated description). */
  short_description?: string | null;
  short_description_dv?: string | null;
  base_price: number;
  /** Caption beside the price, e.g. "from" / "per box". */
  price_note?: string | null;
  /** Fallback per-unit packaging fee in MVR when the item has no options. */
  packaging_fee?: number;
  packaging_fee_mode?: "per_unit" | "per_line";
  packaging_options?: PackagingOption[];
  has_variants?: boolean;
  variants?: Variant[];
  /** Staff only: what a wholesale buyer pays for one (MVR); a size's own comes first. */
  wholesale_price?: number | null;
  image_url?: string | null;
  /** Card-sized crop when available; fall back to image_url. */
  thumb_url?: string | null;
  image_webp_url?: string | null;
  thumb_webp_url?: string | null;
  /**
   * See-through cut-out for the small cards (owner, 2026-10-01, after the
   * ZUS app): the dish with its background removed, floated over a circle
   * the card draws from `cutout_backdrop`. Cards only; an opened item shows
   * the photos. Null means the card shows the photo as before.
   */
  cutout_url?: string | null;
  cutout_webp_url?: string | null;
  cutout_backdrop?: CutoutBackdrop | null;
  /** Extra gallery photos (public menu). Combined with image_url for slideshows. */
  photos?: Array<{
    id: number;
    url: string;
    thumb_url?: string | null;
    image_webp_url?: string | null;
    thumb_webp_url?: string | null;
    poster_url?: string | null;
    media_type?: 'image' | 'video';
    alt_text?: string | null;
    sort_order: number;
    is_primary: boolean;
  }> | null;
  /** True when the catering channel is enabled — display only; not orderability. */
  is_catering?: boolean;
  category_id: number | null;
  /**
   * "Also show in": extra categories the menus list this item under, beside
   * its home category_id (owner, 2026-09-03). Placement only — the home still
   * owns sort order, reports, station and stock.
   */
  extra_category_ids?: number[];
  barcode?: string | null;
  track_stock?: boolean;
  stock_quantity?: number | null;
  is_active?: boolean;
  is_available?: boolean;
  /** ISO datetime — item is 86'd / unavailable until this time. */
  snoozed_until?: string | null;
  /** Wave C — optional public aliases from GET /api/items */
  available_now?: boolean;
  unavailable_reason?: string | null;
  available_from?: string | null;
  /** ISO time the dish goes on sale; set only while it is still coming soon. */
  coming_soon_until?: string | null;
  /** Server-computed — threshold itself is never public. */
  is_low_stock?: boolean;
  /** Optional short staff note shown to customers when the item is unavailable. */
  unavailable_reason_note?: string | null;
  availability?: {
    available: boolean;
    reason_code?: string | null;
    reason_message?: string | null;
    available_stock?: number | null;
    available_from?: string | null;
  };
  modifiers?: Modifier[];
  // Dietary & nutritional info
  dietary_tags?: string[] | null;
  allergens?: string[] | null;
  calories?: number | null;
  prep_time_minutes?: number | null;
  spice_level?: SpiceLevel | null;
  /** TV signage board — hard exclude the item. Undefined means visible. */
  show_on_signage?: boolean;
  /** TV signage board — force a showcase slide with no photo or discount. */
  is_signage_promoted?: boolean;
  /**
   * Owner-ticked: leads the menu in the "Chef's picks" strip ahead of the
   * categories, on the website and in the order app, and stays in its own
   * category too (owner, 2026-09-21).
   */
  is_featured?: boolean;
  // Combo / bundle
  is_combo?: boolean;
  combo_discount_pct?: number | null;
  combo_items?: ComboItemEntry[];
  /** True when the item has platter choice groups (build-your-own). */
  is_platter?: boolean;
  platter_groups?: PlatterGroup[];
  tax_rate?: number | null;
  tax_code?: string | null;
  special?: ItemSpecialPricing;
  // Review aggregates (public API only)
  avg_rating?: number | null;
  review_count?: number;
  /** Non-cancelled order lines in the last 30 days (public menu). */
  sales_30d?: number;
  /** ISO datetime — used by the dine-in view “New items” section. */
  created_at?: string | null;
  /**
   * Recently added, decided by the server so the website menu and the order
   * app mark the same dishes (NewMenuItemService).
   */
  is_new?: boolean | null;
  /** Owner-ticked: item can be ordered for tomorrow collection. */
  allow_pre_order?: boolean;
  /**
   * Units still available for collect-tomorrow on the allowed tomorrow date.
   * Null/undefined = no daily limit. Never exposes the configured max itself.
   */
  tomorrow_remaining?: number | null;
  /** Fewest units one order may take. Null/undefined = 1. */
  min_order_qty?: number | null;
  /** Notice the kitchen needs, in hours, before this dish can be collected. Null/undefined = none. */
  lead_time_hours?: number | null;
};

/** Which size of a sized child a bundle or platter names (2026-09-07 audit). */
export type ChildVariantRef = { id: number; name: string; price: number };

export type ComboItemEntry = {
  item_id: number;
  item_name?: string | null;
  variant_id?: number | null;
  variant?: ChildVariantRef | null;
  quantity: number;
  is_optional: boolean;
  /**
   * What an optional extra costs when the customer takes it. 0 — the default,
   * and what every bundle did before the choice was real — means it is
   * included in the bundle's price. Never set on a required component.
   */
  surcharge?: number;
  unit_price?: number;
  item?: { id: number; name: string; name_dv?: string | null; base_price?: number | string | null } | null;
};

export type PlatterRuleType = 'exactly' | 'min' | 'range';

export type PlatterAllowedItem = {
  item_id: number;
  variant_id?: number | null;
  variant?: ChildVariantRef | null;
  surcharge: number;
  sort_order?: number;
  item?: {
    id: number;
    name: string;
    name_dv?: string | null;
    base_price?: number | string | null;
    image_url?: string | null;
    is_available?: boolean;
    has_variants?: boolean;
    allow_pre_order?: boolean;
    available_now?: boolean;
    unavailable_reason?: string | null;
    tomorrow_remaining?: number | null;
  } | null;
};

export type PlatterGroup = {
  id: number;
  name: string;
  rule_type: PlatterRuleType;
  min_count: number | null;
  max_count: number | null;
  /** Variant id string → required pick count for tiered platters. */
  size_counts?: Record<string, number> | null;
  sort_order?: number;
  items: PlatterAllowedItem[];
};

/** Structured cart / order selections for a platter line (not notes). */
export type PlatterSelection = {
  group_id: number;
  item_id: number;
  /** The size picked, when the definition names one. Null for a sizeless child. */
  variant_id?: number | null;
  item_name: string;
  quantity: number;
  surcharge: number;
};

/** "Coke (Large)" — one name for a sized child everywhere it is printed. */
export function childDisplayName(
  name: string | null | undefined,
  variant: { name: string } | null | undefined,
  fallbackId?: number,
): string {
  const base = name || (fallbackId != null ? `Item #${fallbackId}` : 'Item');
  return variant ? `${base} (${variant.name})` : base;
}

/** True when a selection is for this allowed row — same item AND same size. */
export function selectionMatchesRow(
  s: { item_id: number; variant_id?: number | null },
  row: { item_id: number; variant_id?: number | null },
): boolean {
  return s.item_id === row.item_id && (s.variant_id ?? null) === (row.variant_id ?? null);
}

export type PackagingOption = {
  id: number;
  name: string;
  name_dv?: string | null;
  fee: number;
  is_default: boolean;
  sort_order: number;
};

export type CartItem = {
  id: number;
  name: string;
  price: number;
  quantity: number;
  modifiers: Modifier[];
  /** Snapshot of resolved packaging fee (MVR per unit) at add-to-cart time. */
  packaging_fee?: number;
  packaging_fee_mode?: "per_unit" | "per_line";
  packaging_option_id?: number | null;
  packaging_option_name?: string | null;
  image_url?: string | null;
  variant_id?: number | null;
  variant_name?: string | null;
  // Legacy percent snapshot — backend GST math prefers tax_code +
  // current settings rate (see GstTaxCalculator). Kept for display
  // fallbacks on very old lines.
  tax_rate?: number | null;
  /** GST tax code snapshot (standard_8 / zero_rated / exempt / out_of_scope). */
  tax_code?: string | null;
  // Per-line kitchen notes the cashier attached from the POS chip
  // picker (e.g. ["No salt", "Extra spicy"]). Two cart lines with
  // the same item but different notes are kept separate (see
  // `makeCartKey` in `useCart`). Joined with " · " before being sent
  // to the backend's `notes` field.
  notes?: string[];
  /** Snapshot: item has catering channel enabled (POS cart badge). */
  is_catering?: boolean;
  /**
   * A platter's picks, or a fixed bundle's optional extras — both become
   * child order lines through the payload's `children` field. Part of the
   * line's identity: two differently filled platters are two lines, not one
   * of quantity two.
   */
  platterSelections?: PlatterSelection[];
};

export type RestaurantTable = {
  id: number;
  name: string;
  /** "stand": a number stand for self-seating dine-in (owner, 2026-10-22), handed over at the counter. */
  kind?: 'table' | 'stand';
  capacity: number;
  status: string;
  location?: string | null;
  notes?: string | null;
  is_active: boolean;
  /** Seat-owning open check — source of truth for "in use". */
  current_order_id?: number | null;
  current_order_number?: string | null;
  current_order_total?: number | null;
  current_order_label?: string | null;
};
