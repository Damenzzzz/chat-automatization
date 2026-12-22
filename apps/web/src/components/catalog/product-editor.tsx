"use client";

import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { FormError } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

type Product = Schemas["CatalogProduct"];

function parseNumber(value: string): { valid: boolean; number: number | null } {
  const digits = value.replace(/\s/g, "");
  if (digits === "") return { valid: true, number: null };
  if (!/^\d+$/.test(digits)) return { valid: false, number: null };
  return { valid: true, number: Number(digits) };
}

export function ProductEditor({
  product,
  onDone,
  onCancel,
}: {
  product: Product;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [price, setPrice] = useState(product.price?.toString() ?? "");
  const [stock, setStock] = useState(product.stock?.toString() ?? "");
  const [priceError, setPriceError] = useState<string | null>(null);
  const [stockError, setStockError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "remove" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    form.current?.querySelector("input")?.focus();
  }, []);

  async function send(body: Schemas["ProductPatch"], kind: "save" | "remove") {
    setBusy(kind);
    setError(null);
    try {
      await unwrap(
        api.PATCH("/products/{product_id}", {
          params: { path: { product_id: product.id } },
          body,
        }),
      );
      onDone();
    } catch (failure) {
      setError(failure);
      setBusy(null);
    }
  }

  return (
    <form
      ref={form}
      onKeyDown={(event) => {
        if (event.key === "Escape" && busy === null) {
          event.preventDefault();
          onCancel();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        const parsedPrice = parseNumber(price);
        const parsedStock = parseNumber(stock);
        setPriceError(parsedPrice.valid ? null : "Укажите целое число без букв и знаков.");
        setStockError(parsedStock.valid ? null : "Укажите целое число без букв и знаков.");
        if (!parsedPrice.valid || !parsedStock.valid) return;
        void send({ price: parsedPrice.number, stock: parsedStock.number }, "save");
      }}
      className="flex flex-col gap-3 rounded-lg bg-mist p-3"
    >
      <div className="grid grid-cols-2 gap-3 sm:max-w-md">
        <TextField
          label="Цена, ₸"
          inputMode="numeric"
          value={price}
          error={priceError}
          onChange={(event) => {
            setPrice(event.target.value);
            if (priceError) setPriceError(null);
          }}
          placeholder="Не указана"
          className="tnum"
        />
        <TextField
          label="Остаток, шт."
          inputMode="numeric"
          value={stock}
          error={stockError}
          onChange={(event) => {
            setStock(event.target.value);
            if (stockError) setStockError(null);
          }}
          placeholder="Не указан"
          className="tnum"
        />
      </div>
      <p className="text-sm text-steel">
        Бот сразу назовёт новую цену и остаток. Пустое поле — «не указано», Esc — отмена.
      </p>
      <FormError error={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={busy === "save"} disabled={busy !== null}>
          Сохранить
        </Button>
        <Button type="button" variant="ghost" disabled={busy !== null} onClick={onCancel}>
          Отмена
        </Button>
        <Button
          type="button"
          variant="danger"
          className="sm:ml-auto"
          loading={busy === "remove"}
          disabled={busy !== null}
          onClick={() => {
            if (
              window.confirm(
                `Снять «${product.name}» с продажи? Бот перестанет его предлагать. Вернуть товар можно новой загрузкой каталога.`,
              )
            ) {
              void send({ is_active: false }, "remove");
            }
          }}
        >
          Снять с продажи
        </Button>
      </div>
    </form>
  );
}
