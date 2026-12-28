"use client";

import Link from "next/link";
import { useState } from "react";
import useSWR, { useSWRConfig } from "swr";

import { CHANNEL_NAMES } from "@/components/dialogs/labels";
import { Button } from "@/components/ui/button";
import { FormError, LoadError, Loading } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { whenShort } from "@/lib/format";

export function waitsKey(productId: string): string {
  return `/products/${productId}/waits`;
}

/** Кто просил сообщить, когда товар появится: цепочка «Товар снова в наличии» напишет им сама. */
export function ProductWaits({ productId }: { productId: string }) {
  const { mutate } = useSWRConfig();
  const {
    data,
    error,
    isLoading,
    mutate: reload,
  } = useSWR(waitsKey(productId), () =>
    unwrap(
      api.GET("/products/{product_id}/waits", { params: { path: { product_id: productId } } }),
    ),
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const active = (data ?? []).filter((wait) => wait.status === "active");

  async function remove(waitId: string) {
    setBusy(waitId);
    setFailure(null);
    try {
      await unwrap(
        api.DELETE("/products/waits/{wait_id}", { params: { path: { wait_id: waitId } } }),
      );
      await reload();
      await mutate((key) => typeof key === "string" && key.startsWith("/products?"));
    } catch (problem) {
      setFailure(problem);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby={`waits-${productId}`} className="flex flex-col gap-2">
      <h3 id={`waits-${productId}`} className="text-sm font-medium text-ink">
        Ждут поступления
      </h3>
      {isLoading && <Loading label="Загружаем, кто ждёт товар" className="py-2" />}
      {error ? <LoadError error={error} retry={() => void reload()} /> : null}
      {data && active.length === 0 && (
        <p className="text-sm text-steel">
          Никто не ждёт. Покупатель появится здесь, когда попросит сообщить о поступлении.
        </p>
      )}
      {active.length > 0 && (
        <ul className="divide-y divide-line rounded-md bg-mist px-3">
          {active.map((wait) => (
            <li key={wait.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
              <div className="min-w-0 flex-1">
                <Link
                  href={`/customers?id=${wait.customer.id}`}
                  className="font-medium break-words underline-offset-2 hover:underline"
                >
                  {wait.customer.name || "Покупатель без имени"}
                </Link>
                <p className="text-sm text-steel">
                  {CHANNEL_NAMES[wait.customer.channel] ?? wait.customer.channel}, с{" "}
                  {whenShort(wait.created_at)}
                </p>
              </div>
              <Button
                variant="ghost"
                className="px-3"
                loading={busy === wait.id}
                disabled={busy !== null}
                aria-label={`Убрать из ожидающих: ${wait.customer.name || "покупатель"}`}
                onClick={() => void remove(wait.id)}
              >
                Убрать
              </Button>
            </li>
          ))}
        </ul>
      )}
      <FormError error={failure} />
    </section>
  );
}
