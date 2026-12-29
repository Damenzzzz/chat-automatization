"use client";

import { BellRing } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";

import { CHAINS_KEY } from "@/components/chains/catalog";
import { useSession } from "@/components/shell/session";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { FormError, LoadError, Loading } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

const LIMIT = 100;
const SHOWN = 8;

type Product = Schemas["CatalogProduct"];

function Picker({
  customerId,
  onPicked,
}: {
  customerId: string;
  onPicked: (product: Product) => void;
}) {
  const { mutate } = useSWRConfig();
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const fieldId = useId();
  const {
    data,
    error: loadError,
    isLoading,
    mutate: reload,
  } = useSWR(
    `/products?q=${q}&limit=${LIMIT}&out-of-stock`,
    () => unwrap(api.GET("/products", { params: { query: { q: q || undefined, limit: LIMIT } } })),
    { keepPreviousData: true },
  );
  const empty = (data?.items ?? []).filter((product) => product.stock === 0);

  useEffect(() => document.getElementById(fieldId)?.focus(), [fieldId]);
  useEffect(() => {
    const timer = setTimeout(() => setQ(input.trim()), 300);
    return () => clearTimeout(timer);
  }, [input]);

  async function pick(product: Product) {
    setBusy(product.id);
    setError(null);
    try {
      await unwrap(
        api.POST("/products/{product_id}/waits", {
          params: { path: { product_id: product.id } },
          body: { customer_id: customerId },
        }),
      );
      await mutate(
        (key) =>
          typeof key === "string" &&
          (key.startsWith("/products?") || key === `/products/${product.id}/waits`),
      );
      onPicked(product);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <TextField
        id={fieldId}
        label="Какой товар ждёт покупатель"
        type="search"
        autoComplete="off"
        placeholder="Название или артикул"
        hint="Здесь только товары, которых нет в наличии."
        value={input}
        onChange={(event) => setInput(event.target.value)}
      />
      {isLoading && !data && <Loading label="Ищем товары" className="py-2" />}
      {loadError ? <LoadError error={loadError} retry={() => void reload()} /> : null}
      {data && empty.length === 0 && (
        <p className="text-sm text-steel">
          {q
            ? "Среди товаров без остатка такого нет. Проверьте название."
            : "Сейчас всё в наличии: ждать нечего."}
        </p>
      )}
      {empty.length > 0 && (
        <ul aria-label="Товары без остатка" className="divide-y divide-line rounded-md bg-mist">
          {empty.slice(0, SHOWN).map((product) => (
            <li key={product.id}>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void pick(product)}
                className="flex min-h-11 w-full items-center px-3 py-2 text-left text-sm break-words hover:bg-haze disabled:cursor-not-allowed disabled:text-steel"
              >
                {busy === product.id ? "Добавляем…" : product.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      <FormError error={error} />
    </div>
  );
}

/** Покупатель просит написать, когда товар появится: цепочка «Товар снова в наличии» сообщит сама. */
export function WaitForProduct({ customerId }: { customerId: string }) {
  const { me } = useSession();
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const chains = useSWR(open || added ? CHAINS_KEY : null, () => unwrap(api.GET("/chains")));
  const chainOff = chains.data?.find((chain) => chain.kind === "back_in_stock")?.enabled === false;

  if (!me || me.demo) return null;

  function close() {
    setOpen(false);
    requestAnimationFrame(() => opener.current?.focus());
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          ref={opener}
          variant="secondary"
          aria-expanded={open}
          onClick={() => {
            setAdded(null);
            if (open) close();
            else setOpen(true);
          }}
          className="self-start"
        >
          <BellRing aria-hidden />
          Сообщить о поступлении
        </Button>
      </div>
      {open && (
        <Picker
          customerId={customerId}
          onPicked={(product) => {
            setAdded(product.name);
            close();
          }}
        />
      )}
      {added && (
        <Notice kind="success">
          Покупатель ждёт «{added}». Когда товар появится, бот напишет ему сам.
        </Notice>
      )}
      {(open || added) && chainOff && (
        <Notice kind="warning">
          Цепочка «Товар снова в наличии» выключена, поэтому никто не напишет.{" "}
          <Link
            href="/services?chain=back_in_stock"
            className="font-medium underline underline-offset-4"
          >
            Включить
          </Link>
        </Notice>
      )}
    </div>
  );
}
