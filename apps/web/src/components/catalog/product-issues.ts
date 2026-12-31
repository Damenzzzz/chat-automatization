import type { Schemas } from "@/lib/api/client";

type Product = Schemas["CatalogProduct"];

export type ProductFilter = "all" | "no-price" | "no-stock" | "sold-out" | "no-photo" | "indexing";

export const FILTERS: { id: ProductFilter; label: string; problem: boolean }[] = [
  { id: "all", label: "Все", problem: false },
  { id: "no-price", label: "Без цены", problem: true },
  { id: "no-stock", label: "Остаток не указан", problem: true },
  { id: "sold-out", label: "Нет в наличии", problem: false },
  { id: "no-photo", label: "Без фото", problem: false },
  { id: "indexing", label: "Бот ещё не находит", problem: false },
];

/** У услуги вместо остатка — сколько она длится. */
export function isService(product: Product): boolean {
  return product.duration_min !== null && product.duration_min !== undefined;
}

export function matches(product: Product, filter: ProductFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "no-price":
      return product.price === null || product.price === undefined;
    case "no-stock":
      return !isService(product) && (product.stock === null || product.stock === undefined);
    case "sold-out":
      return product.stock === 0;
    case "no-photo":
      return !product.image;
    case "indexing":
      return !product.indexed;
  }
}

export function countBy(products: Product[]): Record<ProductFilter, number> {
  const result = {
    all: 0,
    "no-price": 0,
    "no-stock": 0,
    "sold-out": 0,
    "no-photo": 0,
    indexing: 0,
  };
  for (const product of products) {
    for (const { id } of FILTERS) if (matches(product, id)) result[id] += 1;
  }
  return result;
}
