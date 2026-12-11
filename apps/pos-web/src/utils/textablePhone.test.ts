import { describe, expect, it } from "vitest";
import { textablePhone } from "./textablePhone";

describe("textablePhone", () => {
  it("keeps a real number and empties the stand-in of a customer with no phone", () => {
    expect(textablePhone("+9607771234")).toBe("+9607771234");
    expect(textablePhone("No phone (12)")).toBe("");
    expect(textablePhone(null)).toBe("");
  });
});
