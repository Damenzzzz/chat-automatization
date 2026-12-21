"use client";

import { useState, type ChangeEvent, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { TextArea, TextField } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { FormError } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { ApiError, unwrap } from "@/lib/api/errors";

type Product = Schemas["CatalogProduct"];

const INITIAL = { name: "", price: "", stock: "", sku: "", category: "", description: "" };
type Field = keyof typeof INITIAL;
type FieldErrors = Partial<Record<Field, string>>;

const PRICE_MAX = 1_000_000_000;
const STOCK_MAX = 1_000_000;
const NAME_MAX = 300;
const SKU_MAX = 100;
const CATEGORY_MAX = 200;

function parseAmount(text: string, max: number): number | null | undefined {
  const digits = text.replace(/\s/g, "");
  if (!digits) return null;
  if (!/^\d+$/.test(digits) || Number(digits) > max) return undefined;
  return Number(digits);
}

export function ProductForm({
  product,
  onDone,
  onClose,
}: {
  product?: Product;
  onDone: () => void;
  onClose: () => void;
}) {
  const [initial] = useState(() =>
    product
      ? {
          name: product.name,
          price: product.price?.toString() ?? "",
          stock: product.stock?.toString() ?? "",
          sku: product.sku ?? "",
          category: product.category ?? "",
          description: product.description ?? "",
        }
      : INITIAL,
  );
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);

  function field(name: Field) {
    return {
      name,
      value: draft[name],
      error: errors[name],
      disabled: saving,
      onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        const value = event.target.value;
        setDraft((current) => ({ ...current, [name]: value }));
        if (errors[name]) setErrors((current) => ({ ...current, [name]: undefined }));
      },
    };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const changed = (name: Field) => !product || draft[name] !== initial[name];
    const name = draft.name.trim();
    const sku = draft.sku.trim() || null;
    const category = draft.category.trim() || null;
    const description = draft.description.trim() || null;
    const price = changed("price") ? parseAmount(draft.price, PRICE_MAX) : undefined;
    const stock = changed("stock") ? parseAmount(draft.stock, STOCK_MAX) : undefined;
    const validation: FieldErrors = {};
    if (changed("name")) {
      if (!name) validation.name = "Укажите название товара.";
      else if (name.length > NAME_MAX) validation.name = "Введите до 300 символов.";
    }
    if (changed("sku") && sku && sku.length > SKU_MAX) {
      validation.sku = "Введите до 100 символов.";
    }
    if (changed("category") && category && category.length > CATEGORY_MAX) {
      validation.category = "Введите до 200 символов.";
    }
    if (changed("price") && price === undefined) {
      validation.price = "Укажите целое число от 0 до 1 000 000 000.";
    }
    if (changed("stock") && stock === undefined) {
      validation.stock = "Укажите целое число от 0 до 1 000 000.";
    }
    setErrors(validation);
    if (Object.keys(validation).length) return;

    const body: Schemas["ProductPatch"] = {
      ...(changed("name") && { name }),
      ...(changed("sku") && { sku }),
      ...(changed("category") && { category }),
      ...(changed("description") && { description }),
      ...(price !== undefined && { price }),
      ...(stock !== undefined && { stock }),
    };
    if (product && !Object.keys(body).length) {
      onClose();
      return;
    }

    setSaving(true);
    try {
      await unwrap(
        product
          ? api.PATCH("/products/{product_id}", {
              params: { path: { product_id: product.id } },
              body,
            })
          : api.POST("/products", { body: { ...body, name } }),
      );
      onDone();
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "sku_taken") {
        setErrors({ sku: failure.message });
      } else if (
        failure instanceof ApiError &&
        (failure.code === "product_name_required" || failure.code === "product_name_taken")
      ) {
        setErrors({ name: failure.message });
      } else if (failure instanceof ApiError && failure.fields.some((name) => name in INITIAL)) {
        setErrors(
          Object.fromEntries(
            failure.fields
              .filter((name) => name in INITIAL)
              .map((name) => [name, "Проверьте значение."]),
          ),
        );
      } else {
        setError(failure);
      }
      setSaving(false);
    }
  }

  return (
    <Modal title={product ? "Изменить товар" : "Новый товар"} busy={saving} onClose={onClose}>
      <form noValidate onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
        <TextField label="Название" required {...field("name")} />
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="Цена, ₸" inputMode="numeric" {...field("price")} />
          <TextField label="Остаток, шт." inputMode="numeric" {...field("stock")} />
          <TextField label="Артикул" {...field("sku")} />
          <TextField label="Категория" {...field("category")} />
        </div>
        <TextArea label="Описание" {...field("description")} />
        <FormError error={error} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" loading={saving}>
            {product ? "Сохранить" : "Добавить товар"}
          </Button>
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            Отмена
          </Button>
        </div>
      </form>
    </Modal>
  );
}
