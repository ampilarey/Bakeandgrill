import type { CartItem, Item } from "../types";

/**
 * What a ticket comes down by when every line that has a wholesale price is charged at it (MVR).
 * A size's own wholesale price comes first, then the dish's; a line with neither, or one already
 * cheaper than its wholesale price (a special), is left as it is. Extras are never discounted.
 */
export function wholesaleSavingOf(cartItems: CartItem[], items: Item[]): number {
  let laar = 0;
  for (const line of cartItems) {
    const item = items.find((i) => i.id === line.id);
    if (!item) continue;
    const size = line.variant_id != null ? (item.variants ?? []).find((v) => v.id === line.variant_id) : undefined;
    const wholesale = size?.wholesale_price ?? item.wholesale_price;
    if (wholesale == null) continue;
    const each = Math.round(Number(line.price) * 100) - Math.round(Number(wholesale) * 100);
    if (each > 0) laar += each * line.quantity;
  }
  return laar / 100;
}
