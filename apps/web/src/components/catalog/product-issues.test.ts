import { describe, expect, it } from "vitest";

import type { Schemas } from "@/lib/api/client";

import { countBy, matches } from "./product-issues";

function product(patch: Partial<Schemas["CatalogProduct"]>): Schemas["CatalogProduct"] {
  return {
    id: "p",
    name: "Товар",
    sku: null,
    category: null,
    description: null,
    attributes: {},
    images: [],
    image: null,
    price: 1000,
    stock: 3,
    duration_min: null,
    indexed: true,
    updated_at: "2026-12-01T10:00:00Z",
    ...patch,
  };
}

describe("product-issues", () => {
  it("отличает «нет в наличии» от неуказанного остатка", () => {
    expect(matches(product({ stock: 0 }), "sold-out")).toBe(true);
    expect(matches(product({ stock: 0 }), "no-stock")).toBe(false);
    expect(matches(product({ stock: null }), "no-stock")).toBe(true);
    expect(matches(product({ stock: null }), "sold-out")).toBe(false);
  });

  it("считает товары по каждому фильтру", () => {
    const items = [
      product({ id: "1", price: null, image: "https://shop.kz/1.jpg" }),
      product({ id: "2", price: null, stock: null }),
      product({ id: "3", stock: 0, indexed: false }),
      product({ id: "4" }),
    ];
    expect(countBy(items)).toEqual({
      all: 4,
      "no-price": 2,
      "no-stock": 1,
      "sold-out": 1,
      "no-photo": 3,
      indexing: 1,
    });
  });
});
