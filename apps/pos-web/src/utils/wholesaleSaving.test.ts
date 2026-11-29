import { describe, expect, it } from "vitest";
import type { CartItem, Item } from "../types";
import { wholesaleSavingOf } from "./wholesaleSaving";

const items = [
  { id: 1, name: "Momo pack", base_price: 65, wholesale_price: 60 },
  { id: 2, name: "Rihaakuru", base_price: 100, wholesale_price: 90, variants: [
    { id: 21, name: "Small", price: 60, is_active: true, wholesale_price: 50 },
    { id: 22, name: "Large", price: 110, is_active: true },
  ] },
  { id: 3, name: "Water", base_price: 10 },
] as unknown as Item[];
const line = (over: Partial<CartItem>) => ({ id: 1, name: "x", price: 65, quantity: 1, modifiers: [], ...over }) as CartItem;

describe("the till's wholesale price", () => {
  it("takes a size's own wholesale price first, then the dish's", () => {
    expect(wholesaleSavingOf([line({ quantity: 10 })], items)).toBe(50);
    expect(wholesaleSavingOf([line({ id: 2, price: 60, variant_id: 21, quantity: 2 })], items)).toBe(20);
    expect(wholesaleSavingOf([line({ id: 2, price: 110, variant_id: 22 })], items)).toBe(20);
  });

  it("leaves a line with no wholesale price, or one already cheaper, as it is", () => {
    expect(wholesaleSavingOf([line({ id: 3, price: 10, quantity: 5 })], items)).toBe(0);
    expect(wholesaleSavingOf([line({ price: 55 })], items)).toBe(0);
  });
});
