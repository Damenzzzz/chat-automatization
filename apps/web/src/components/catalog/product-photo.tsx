"use client";

import { ImagePlus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent } from "react";

import { Button } from "@/components/ui/button";
import { api, apiFetch, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { imageUrl } from "@/lib/image-url";
import { cn } from "@/lib/utils";

type Product = Schemas["CatalogProduct"];

export const PHOTO_ACCEPT = "image/jpeg,image/png,image/webp";

/** Что сделать с фото при сохранении: поставить новое, убрать своё или не трогать. */
export type PhotoDraft = { file: File; url: string } | "remove" | null;

export function hasOwnPhoto(product: Product | undefined): boolean {
  return Boolean(product?.image?.startsWith("/"));
}

export async function uploadProductPhoto(productId: string, file: File): Promise<Product> {
  const body = new FormData();
  body.append("file", file);
  const response = await apiFetch(
    new Request(`/api/products/${productId}/photo`, { method: "PUT", body }),
  );
  const json: unknown = await response.json().catch(() => ({}));
  return unwrap(
    Promise.resolve(response.ok ? { data: json as Product, response } : { error: json, response }),
  );
}

export async function savePhoto(productId: string, draft: PhotoDraft): Promise<void> {
  if (draft === "remove") {
    await unwrap(
      api.DELETE("/products/{product_id}/photo", { params: { path: { product_id: productId } } }),
    );
  } else if (draft) {
    await uploadProductPhoto(productId, draft.file);
  }
}

export function PhotoField({
  product,
  value,
  disabled,
  onChange,
}: {
  product?: Product;
  value: PhotoDraft;
  disabled?: boolean;
  onChange: (next: PhotoDraft) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const picked = value !== null && value !== "remove" ? value : null;
  const linked = product?.images.find((link) => link.startsWith("https://")) ?? null;
  const saved = value === "remove" ? linked : (product?.image ?? null);
  const shown = picked?.url ?? (saved ? imageUrl(saved) : null);
  const removable = picked !== null || (value === null && hasOwnPhoto(product));

  useEffect(() => {
    if (picked) return () => URL.revokeObjectURL(picked.url);
  }, [picked]);

  function pick(file: File | undefined) {
    if (file) onChange({ file, url: URL.createObjectURL(file) });
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    setOver(false);
    if (!disabled) pick([...event.dataTransfer.files].find((f) => f.type.startsWith("image/")));
  }

  return (
    <div
      role="group"
      aria-label="Фото товара"
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
      className={cn("flex items-center gap-4 rounded-lg bg-mist p-3", over && "bg-sky-soft")}
    >
      <div className="flex size-24 shrink-0 items-center justify-center overflow-hidden rounded-md bg-paper">
        {shown ? (
          // eslint-disable-next-line @next/next/no-img-element -- снимок из памяти, из api или по ссылке магазина
          <img src={shown} alt="Фото товара" className="size-full object-cover" />
        ) : (
          <ImagePlus aria-hidden className="size-7 text-steel" />
        )}
      </div>
      <div className="min-w-0">
        <p className="text-sm text-steel">
          {shown
            ? "Бот отправит это фото вместе с ответом о товаре."
            : "Добавьте фото, и бот отправит его покупателю вместе с ценой."}
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button variant="secondary" disabled={disabled} onClick={() => input.current?.click()}>
            {shown ? "Заменить фото" : "Выбрать фото"}
          </Button>
          {removable && (
            <Button
              variant="ghost"
              disabled={disabled}
              onClick={() => onChange(hasOwnPhoto(product) && !picked ? "remove" : null)}
            >
              <Trash2 aria-hidden />
              Убрать
            </Button>
          )}
        </div>
        <input
          ref={input}
          type="file"
          accept={PHOTO_ACCEPT}
          aria-label="Файл с фото товара"
          hidden
          onChange={(event) => {
            pick(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
      </div>
    </div>
  );
}

/** Снимок в строке каталога. У товара без фото это кнопка: выбрал файл — фото уже в каталоге. */
export function ProductThumb({
  product,
  editable,
  onChanged,
  onError,
}: {
  product: Product;
  editable: boolean;
  onChanged: () => void;
  onError: (error: unknown) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const box =
    "row-span-2 flex size-11 items-center justify-center self-start overflow-hidden rounded-md bg-mist md:row-span-1 md:self-center";

  async function upload(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    onError(null);
    try {
      await uploadProductPhoto(product.id, file);
      onChanged();
    } catch (failure) {
      onError(failure);
    } finally {
      setBusy(false);
    }
  }

  if (product.image) {
    return (
      <div className={box}>
        {/* eslint-disable-next-line @next/next/no-img-element -- адреса фото магазинов заранее неизвестны */}
        <img
          src={imageUrl(product.image)}
          alt=""
          loading="lazy"
          className="size-full object-cover"
        />
      </div>
    );
  }
  if (!editable) {
    return (
      <div className={box}>
        <span aria-hidden className="font-display text-lg font-bold text-steel">
          {product.name.trim().charAt(0).toUpperCase()}
        </span>
      </div>
    );
  }
  return (
    <>
      <button
        type="button"
        aria-label={`Добавить фото: ${product.name}`}
        title="Добавить фото"
        aria-busy={busy}
        disabled={busy}
        onClick={() => input.current?.click()}
        className={cn(box, "text-steel hover:bg-sky-soft hover:text-ink", busy && "animate-pulse")}
      >
        <ImagePlus aria-hidden className="size-5" />
      </button>
      <input
        ref={input}
        type="file"
        accept={PHOTO_ACCEPT}
        aria-label={`Файл с фото: ${product.name}`}
        hidden
        onChange={(event) => {
          void upload(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
    </>
  );
}
