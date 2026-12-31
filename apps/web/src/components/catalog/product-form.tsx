"use client";

import { useId, useRef, useState, type ChangeEvent, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { focusFirstError, focusWhenReady, TextArea, TextField } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { FormError } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { ApiError, unwrap } from "@/lib/api/errors";
import { count } from "@/lib/format";

import { PhotoField, savePhoto, type PhotoDraft } from "./product-photo";
import { ProductWaits } from "./product-waits";

type Product = Schemas["CatalogProduct"];

const INITIAL = {
  name: "",
  price: "",
  stock: "",
  duration: "",
  sku: "",
  category: "",
  description: "",
};
type Field = keyof typeof INITIAL;
type FieldErrors = Partial<Record<Field, string>>;

const PRICE_MAX = 1_000_000_000;
const STOCK_MAX = 1_000_000;
const DURATION_MIN = 5;
const DURATION_MAX = 1440;
const NAME_MAX = 300;
const SKU_MAX = 100;
const CATEGORY_MAX = 200;

function parseAmount(text: string, max: number): number | null | undefined {
  const digits = text.replace(/\s/g, "");
  if (!digits) return null;
  if (!/^\d+$/.test(digits) || Number(digits) > max) return undefined;
  return Number(digits);
}

function grouped(text: string, max: number): string {
  const value = parseAmount(text, max);
  return typeof value === "number" ? count(value) : text;
}

export function ProductForm({
  product,
  categories = [],
  onDone,
  onAdded,
  onClose,
  service = false,
}: {
  product?: Product;
  /** Сфера услуг: вместо остатка — длительность для записи. */
  service?: boolean;
  /** Подсказки для поля «Категория». */
  categories?: string[];
  onDone: () => void;
  /** Товар сохранён, а форма осталась открытой для следующего. */
  onAdded?: () => void;
  onClose: () => void;
}) {
  const [initial] = useState(() =>
    product
      ? {
          name: product.name,
          price: grouped(product.price?.toString() ?? "", PRICE_MAX),
          stock: grouped(product.stock?.toString() ?? "", STOCK_MAX),
          duration: product.duration_min?.toString() ?? "",
          sku: product.sku ?? "",
          category: product.category ?? "",
          description: product.description ?? "",
        }
      : INITIAL,
  );
  const [draft, setDraft] = useState(initial);
  const [photo, setPhoto] = useState<PhotoDraft>(null);
  // Товар создан, а фото не загрузилось: повтор дописывает этот же товар, а не создаёт второй.
  const [created, setCreated] = useState<string | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const categoriesId = useId();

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

  function amount(name: "price" | "stock" | "duration", max: number) {
    return {
      ...field(name),
      inputMode: "numeric" as const,
      autoComplete: "off",
      onBlur: () => setDraft((current) => ({ ...current, [name]: grouped(current[name], max) })),
    };
  }

  function fail(next: FieldErrors) {
    setErrors(next);
    if (form.current) focusFirstError(form.current);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const another = submitter instanceof HTMLButtonElement && submitter.value === "another";
    setError(null);
    setAdded(null);

    const changed = (name: Field) => !product || draft[name] !== initial[name];
    const name = draft.name.trim();
    const sku = draft.sku.trim() || null;
    const category = draft.category.trim() || null;
    const description = draft.description.trim() || null;
    const price = changed("price") ? parseAmount(draft.price, PRICE_MAX) : undefined;
    const stock = changed("stock") ? parseAmount(draft.stock, STOCK_MAX) : undefined;
    const duration =
      service && changed("duration") ? parseAmount(draft.duration, DURATION_MAX) : undefined;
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
    if (
      service &&
      changed("duration") &&
      (duration === undefined || (duration !== null && duration < DURATION_MIN))
    ) {
      validation.duration = "Укажите минуты от 5 до 1440.";
    }
    if (Object.keys(validation).length) {
      fail(validation);
      return;
    }
    setErrors({});

    const body: Schemas["ProductPatch"] = {
      ...(changed("name") && { name }),
      ...(changed("sku") && { sku }),
      ...(changed("category") && { category }),
      ...(changed("description") && { description }),
      ...(price !== undefined && { price }),
      ...(stock !== undefined && { stock }),
      ...(duration !== undefined && { duration_min: duration }),
    };
    if (product && !Object.keys(body).length && !photo) {
      onClose();
      return;
    }

    setSaving(true);
    let id = product?.id ?? created;
    try {
      if (!id) {
        id = (await unwrap(api.POST("/products", { body: { ...body, name } }))).id;
        setCreated(id);
      } else if (Object.keys(body).length) {
        await unwrap(
          api.PATCH("/products/{product_id}", { params: { path: { product_id: id } }, body }),
        );
      }
      await savePhoto(id, photo);
      setCreated(null);
      setPhoto(null);
      if (another) {
        setAdded(name);
        setDraft({ ...INITIAL, category: draft.category });
        setSaving(false);
        onAdded?.();
        focusWhenReady(() => form.current?.querySelector("input"));
        return;
      }
      onDone();
    } catch (failure) {
      if (!product && id) onAdded?.();
      if (failure instanceof ApiError && failure.code === "sku_taken") {
        fail({ sku: failure.message });
      } else if (
        failure instanceof ApiError &&
        (failure.code === "product_name_required" || failure.code === "product_name_taken")
      ) {
        fail({ name: failure.message });
      } else if (failure instanceof ApiError && failure.fields.some((name) => name in INITIAL)) {
        fail(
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
      <form
        ref={form}
        noValidate
        onSubmit={(event) => void submit(event)}
        className="flex flex-col gap-4"
      >
        {added && (
          <Notice kind="success" className="wrap-anywhere">
            «{added}» в каталоге. Можно добавить следующий.
          </Notice>
        )}
        <TextField
          label="Название"
          required
          autoComplete="off"
          hint={
            product ? undefined : "Обязательно только название, остальное можно дописать позже."
          }
          {...field("name")}
        />
        <div className="grid grid-cols-2 gap-x-3 gap-y-4">
          <TextField label="Цена" unit="₸" {...amount("price", PRICE_MAX)} />
          {service ? (
            <TextField
              label="Длительность"
              unit="мин"
              hint="Сколько времени занимает запись."
              {...amount("duration", DURATION_MAX)}
            />
          ) : (
            <TextField label="Остаток" unit="шт." {...amount("stock", STOCK_MAX)} />
          )}
          <TextField label="Артикул" autoComplete="off" spellCheck={false} {...field("sku")} />
          <TextField
            label="Категория"
            autoComplete="off"
            list={categories.length ? categoriesId : undefined}
            {...field("category")}
          />
        </div>
        {categories.length > 0 && (
          <datalist id={categoriesId}>
            {categories.map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>
        )}
        <PhotoField product={product} value={photo} disabled={saving} onChange={setPhoto} />
        <TextArea
          label="Описание"
          hint="Состав, размер, для чего подходит: по этим словам бот найдёт товар."
          {...field("description")}
        />
        {product && !service && <ProductWaits productId={product.id} />}
        <FormError error={error} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" loading={saving}>
            {product ? "Сохранить" : "Добавить товар"}
          </Button>
          {!product && onAdded && (
            <Button type="submit" variant="secondary" value="another" disabled={saving}>
              Добавить и создать ещё
            </Button>
          )}
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            Отмена
          </Button>
        </div>
      </form>
    </Modal>
  );
}
