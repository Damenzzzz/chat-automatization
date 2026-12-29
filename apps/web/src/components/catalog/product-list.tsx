"use client";

import { Pencil } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import type { Schemas } from "@/lib/api/client";
import { count, money } from "@/lib/format";
import { cn } from "@/lib/utils";

import { ProductEditor } from "./product-editor";
import { FILTERS, isService, type ProductFilter } from "./product-issues";

type Product = Schemas["CatalogProduct"];

const COLUMNS =
  "grid-cols-[2.75rem_minmax(0,1fr)_auto] md:grid-cols-[2.75rem_minmax(0,1fr)_8.5rem_8.5rem_7.5rem]";

function Thumb({ product }: { product: Product }) {
  const image = product.images[0];
  return (
    <div className="row-span-2 flex size-11 items-center justify-center self-start overflow-hidden rounded-md bg-mist md:row-span-1 md:self-center">
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element -- адреса фото магазинов заранее неизвестны
        <img src={image} alt="" loading="lazy" className="size-full object-cover" />
      ) : (
        <span aria-hidden className="font-display text-lg font-bold text-steel">
          {product.name.trim().charAt(0).toUpperCase()}
        </span>
      )}
    </div>
  );
}

function Missing({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-full bg-sun-soft px-2.5 py-0.5 text-sm font-medium whitespace-nowrap text-ink">
      {children}
    </span>
  );
}

function PriceValue({ product }: { product: Product }) {
  if (product.price === null || product.price === undefined) return <Missing>Нет цены</Missing>;
  return (
    <span className="text-lg font-semibold whitespace-nowrap tnum">{money(product.price)}</span>
  );
}

function StockValue({ product }: { product: Product }) {
  if (isService(product)) {
    return <span className="whitespace-nowrap text-steel tnum">{product.duration_min} мин</span>;
  }
  if (product.stock === null || product.stock === undefined) {
    return (
      <Missing>
        <span className="md:hidden">Остаток не указан</span>
        <span className="max-md:hidden">Не указан</span>
      </Missing>
    );
  }
  if (product.stock === 0) return <span className="text-steel">Нет в наличии</span>;
  return <span className="text-lg whitespace-nowrap tnum">{count(product.stock)} шт.</span>;
}

const cell =
  "flex min-h-11 items-center rounded-md md:justify-end md:px-2 sm:min-h-10 md:text-right";

export function ProductRow({
  product,
  waiting = 0,
  editable,
  onEdit,
  onChanged,
}: {
  product: Product;
  /** Сколько покупателей просили сообщить о поступлении. */
  waiting?: number;
  editable: boolean;
  onEdit: (trigger: HTMLButtonElement) => void;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const opener = useRef<HTMLButtonElement | null>(null);
  const restoreFocus = useRef(false);

  useEffect(() => {
    if (!editing && restoreFocus.current) {
      restoreFocus.current = false;
      opener.current?.focus();
    }
  }, [editing]);

  function open(trigger: HTMLButtonElement) {
    opener.current = trigger;
    setEditing(!editing);
  }

  function close(changed: boolean) {
    restoreFocus.current = true;
    setEditing(false);
    if (changed) onChanged();
  }

  const meta = [product.sku, product.category].filter(Boolean);

  return (
    <li
      className={cn(
        "grid items-center gap-x-3 gap-y-1 border-b border-line py-2.5 last:border-b-0",
        COLUMNS,
      )}
    >
      <Thumb product={product} />
      <div className="min-w-0 max-md:col-start-2 max-md:row-start-1">
        <p className="font-medium break-words">{product.name}</p>
        {(meta.length > 0 || !product.indexed || waiting > 0) && (
          <p className="flex flex-wrap gap-x-3 text-sm text-steel">
            {meta.map((item) => (
              <span key={item} className="break-words">
                {item}
              </span>
            ))}
            {!product.indexed && <span>Бот скоро начнёт его находить</span>}
            {waiting > 0 && (
              <span className="inline-flex items-center gap-1.5 font-medium text-ink tnum">
                <span aria-hidden className="size-1.5 rounded-full bg-sun" />
                Ждут поступления: {count(waiting)}
              </span>
            )}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 max-md:col-span-2 max-md:col-start-2 max-md:row-start-2 md:contents">
        {editable ? (
          <>
            <button
              type="button"
              aria-label={`Изменить цену и остаток: ${product.name}`}
              aria-expanded={editing}
              onClick={(event) => open(event.currentTarget)}
              className={cn(cell, "-mx-1 px-1 hover:bg-mist")}
            >
              <PriceValue product={product} />
            </button>
            <button
              type="button"
              aria-label={`Изменить остаток: ${product.name}`}
              aria-expanded={editing}
              onClick={(event) => open(event.currentTarget)}
              className={cn(cell, "-mx-1 px-1 hover:bg-mist")}
            >
              <StockValue product={product} />
            </button>
          </>
        ) : (
          <>
            <p className={cell}>
              <span className="sr-only">Цена: </span>
              <PriceValue product={product} />
            </p>
            <p className={cell}>
              <span className="sr-only">Остаток: </span>
              <StockValue product={product} />
            </p>
          </>
        )}
      </div>
      {editable ? (
        <Button
          variant="ghost"
          aria-label={`Изменить товар: ${product.name}`}
          onClick={(event) => onEdit(event.currentTarget)}
          className="justify-self-end px-3 max-md:col-start-3 max-md:row-start-1 max-md:self-start"
        >
          <Pencil aria-hidden />
          <span className="max-md:sr-only">Изменить</span>
        </Button>
      ) : (
        <span className="max-md:hidden" />
      )}
      {editable && editing && (
        <div className="col-span-full pt-2 md:col-start-2">
          <ProductEditor
            product={product}
            onCancel={() => close(false)}
            onDone={() => close(true)}
          />
        </div>
      )}
    </li>
  );
}

export function ProductListHead() {
  return (
    <div
      aria-hidden
      className={cn(
        "grid gap-x-3 border-b border-line py-2.5 text-sm text-steel max-md:hidden",
        COLUMNS,
      )}
    >
      <span className="col-span-2">Товар</span>
      <span className="px-2 text-right">Цена</span>
      <span className="px-2 text-right">Остаток</span>
      <span />
    </div>
  );
}

export function ProductFilters({
  value,
  counts,
  onChange,
}: {
  value: ProductFilter;
  counts: Record<ProductFilter, number>;
  onChange: (next: ProductFilter) => void;
}) {
  const visible = FILTERS.filter((item) => item.id === "all" || counts[item.id] > 0);
  if (visible.length === 1) return null;
  return (
    <div role="group" aria-label="Какие товары показать" className="flex flex-wrap gap-1.5">
      {visible.map((item) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(active ? "all" : item.id)}
            className={cn(
              "flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm sm:min-h-9",
              active
                ? "bg-ink text-paper"
                : item.problem
                  ? "bg-sun-soft text-ink hover:bg-sun"
                  : "bg-haze text-ink hover:bg-line",
            )}
          >
            {item.label}
            <span className={cn("tnum", active ? "text-haze" : "text-steel")}>
              {count(counts[item.id])}
            </span>
          </button>
        );
      })}
    </div>
  );
}
