"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { MissingRecord } from "@/components/ui/missing-record";
import { LoadError, Loading } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, money } from "@/lib/format";
import { imageUrl } from "@/lib/image-url";
import { isMissing, looksLikeId } from "@/lib/record-param";

type Product = Schemas["CatalogProduct"];

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-md bg-canvas px-3 py-2.5">
      <p className="text-xs text-steel">{label}</p>
      <p className="mt-0.5 font-semibold wrap-anywhere tnum">{value}</p>
    </div>
  );
}

/** Товар, открытый по ссылке (`/products?id=`): стоит над списком, даже если его там не видно. */
export function LinkedProduct({
  id,
  service,
  editable,
  onEdit,
  onClose,
}: {
  id: string;
  service: boolean;
  editable: boolean;
  onEdit: (product: Product, trigger: HTMLButtonElement) => void;
  onClose: () => void;
}) {
  const valid = looksLikeId(id);
  const titleId = useId();
  const section = useRef<HTMLElement>(null);
  const { data, error, isLoading, mutate } = useSWR(valid ? `/products/${id}` : null, () =>
    unwrap(api.GET("/products/{product_id}", { params: { path: { product_id: id } } })),
  );

  useEffect(() => {
    section.current?.scrollIntoView?.({ block: "nearest" });
    section.current?.focus({ preventScroll: true });
  }, [id]);

  if (!valid || isMissing(error)) {
    return (
      <div className="mb-5">
        <MissingRecord title="Такого товара нет" onClose={onClose}>
          Его могли снять с продажи, или ссылка ведёт в другой магазин. Поищите товар по названию
          или артикулу.
        </MissingRecord>
      </div>
    );
  }

  return (
    <section
      ref={section}
      tabIndex={-1}
      aria-labelledby={titleId}
      className="mb-5 panel p-5 outline-none"
    >
      <div className="mb-3 flex items-start justify-between gap-3">
        <h2 id={titleId} className="pt-1.5 text-xl wrap-anywhere">
          {data?.name ?? "Товар"}
        </h2>
        <Button
          variant="ghost"
          className="w-11 shrink-0 px-0"
          aria-label="Закрыть товар"
          onClick={onClose}
        >
          <X aria-hidden />
        </Button>
      </div>
      {isLoading && !data && <Loading />}
      {error && !isMissing(error) ? <LoadError error={error} retry={() => void mutate()} /> : null}
      {data && (
        <div className="flex flex-col gap-4 text-sm">
          {data.image && (
            // eslint-disable-next-line @next/next/no-img-element -- адреса фото магазинов заранее неизвестны
            <img
              src={imageUrl(data.image)}
              alt={data.name}
              className="max-h-64 max-w-full self-start rounded-lg object-contain"
            />
          )}
          {(data.sku || data.category) && (
            <p className="text-steel">{[data.sku, data.category].filter(Boolean).join(", ")}</p>
          )}
          <div className="grid grid-cols-2 gap-2 sm:max-w-md">
            <Fact label="Цена" value={money(data.price)} />
            {service ? (
              <Fact
                label="Длительность"
                value={data.duration_min ? `${count(data.duration_min)} мин` : "не указана"}
              />
            ) : (
              <Fact
                label="Остаток"
                value={data.stock === null ? "не указан" : `${count(data.stock)} шт.`}
              />
            )}
          </div>
          {data.description && (
            <p className="max-w-2xl whitespace-pre-line text-steel">{data.description}</p>
          )}
          {!data.indexed && <p className="text-steel">Бот скоро начнёт находить этот товар.</p>}
          {editable && (
            <Button
              variant="secondary"
              className="self-start"
              onClick={(event) => onEdit(data, event.currentTarget)}
            >
              Изменить
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
