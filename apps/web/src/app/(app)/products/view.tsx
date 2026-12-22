"use client";

import { Download, Pencil, Search } from "lucide-react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";

import { ProductEditor } from "@/components/catalog/product-editor";
import { useSession } from "@/components/shell/session";
import { isServiceNiche, useNiches } from "@/lib/niches";
import { Button, buttonVariants } from "@/components/ui/button";
import { control } from "@/components/ui/field";
import { Empty, LoadError, Loading, Page, PageHeader } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, money, plural } from "@/lib/format";
import { cn } from "@/lib/utils";

const CatalogImport = dynamic(
  () => import("@/components/catalog/catalog-import").then((mod) => mod.CatalogImport),
  { loading: () => <Loading label="Загружаем импорт каталога" /> },
);

const ProductForm = dynamic(
  () => import("@/components/catalog/product-form").then((mod) => mod.ProductForm),
  { loading: () => <Loading label="Открываем форму товара" /> },
);

type Product = Schemas["CatalogProduct"];

const PAGE_SIZE = 30;

function stockText(stock: number | null | undefined): string {
  if (stock === null || stock === undefined) return "Не указан";
  return stock > 0 ? count(stock) : "Нет в наличии";
}

function Row({
  product,
  editable,
  onChanged,
  onEdit,
}: {
  product: Product;
  editable: boolean;
  onChanged: () => void;
  onEdit: (trigger: HTMLButtonElement) => void;
}) {
  const [editing, setEditing] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);

  useEffect(() => {
    if (!editing && restoreFocus.current) {
      restoreFocus.current = false;
      editButton.current?.focus();
    }
  }, [editing]);

  return (
    <>
      <tr className="border-b border-line align-top max-md:block max-md:py-3">
        <th scope="row" className="py-3 pr-4 text-left font-medium max-md:block max-md:py-0">
          <span className="break-words">{product.name}</span>
          {!product.indexed && (
            <span className="mt-0.5 block text-xs font-normal text-steel">
              Бот скоро начнёт его находить
            </span>
          )}
        </th>
        <td className="py-3 pr-4 break-words text-steel max-md:inline max-md:pr-3">
          {product.sku}
        </td>
        <td className="py-3 pr-4 break-words text-steel max-md:inline">{product.category}</td>
        <td className="py-3 pr-4 text-right whitespace-nowrap tnum max-md:block max-md:py-0 max-md:text-left">
          {money(product.price)}
        </td>
        <td className="py-3 text-right whitespace-nowrap tnum max-md:block max-md:py-0 max-md:text-left max-md:text-steel">
          <span className="md:hidden">Остаток: </span>
          {stockText(product.stock)}
        </td>
        {editable && (
          <td className="py-1.5 pl-2 text-right max-md:block max-md:py-0 max-md:pt-2 max-md:pl-0 max-md:text-left">
            <div className="flex flex-wrap gap-1 md:justify-end">
              <Button
                variant="ghost"
                aria-label={`Изменить товар: ${product.name}`}
                onClick={(event) => onEdit(event.currentTarget)}
                className="px-3"
              >
                <Pencil aria-hidden />
                Изменить
              </Button>
              <Button
                ref={editButton}
                variant="ghost"
                aria-label={`Изменить цену и остаток: ${product.name}`}
                aria-expanded={editing}
                onClick={() => setEditing(!editing)}
                className="px-3"
              >
                Цена и остаток
              </Button>
            </div>
          </td>
        )}
      </tr>
      {editable && editing && (
        <tr className="border-b border-line max-md:block">
          <td colSpan={6} className="py-3 max-md:block">
            <ProductEditor
              product={product}
              onCancel={() => {
                restoreFocus.current = true;
                setEditing(false);
              }}
              onDone={() => {
                restoreFocus.current = true;
                setEditing(false);
                onChanged();
              }}
            />
          </td>
        </tr>
      )}
    </>
  );
}

export function ProductsView() {
  const params = useSearchParams();
  return (
    <Products
      key={params.toString()}
      query={params.get("q") ?? ""}
      upload={params.get("import") === "1"}
    />
  );
}

function Products({ query, upload }: { query: string; upload: boolean }) {
  const { me, shop, isOwner } = useSession();
  const { niches } = useNiches();
  const service = isServiceNiche(niches, shop?.niche);
  const editable = isOwner && !me?.demo;
  const [input, setInput] = useState(query);
  const [q, setQ] = useState(query);
  const [offset, setOffset] = useState(0);
  const [importing, setImporting] = useState(upload);
  const [editor, setEditor] = useState<Product | "new" | null>(null);
  const editorTrigger = useRef<HTMLButtonElement | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);

  function openEditor(product: Product | "new", trigger: HTMLButtonElement) {
    editorTrigger.current = trigger;
    setEditor(product);
  }

  useEffect(() => {
    if (editor || !editorTrigger.current) return;
    const trigger = editorTrigger.current;
    editorTrigger.current = null;
    (trigger.isConnected ? trigger : addButton.current)?.focus();
  }, [editor]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(input.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [input]);

  const { data, error, isLoading, mutate } = useSWR(
    `/products?q=${q}&offset=${offset}`,
    () =>
      unwrap(
        api.GET("/products", {
          params: { query: { q: q || undefined, offset, limit: PAGE_SIZE } },
        }),
      ),
    {
      keepPreviousData: true,
      refreshInterval: (current) => (current?.items.some((product) => !product.indexed) ? 5000 : 0),
    },
  );
  const total = data?.total ?? 0;
  const categories = [
    ...new Set(data?.items.flatMap((product) => (product.category ? [product.category] : []))),
  ].sort();
  const noCatalog = data && total === 0 && !q;

  return (
    <Page>
      <PageHeader
        title="Товары"
        actions={
          <>
            <Button
              variant={importing || editable ? "secondary" : "primary"}
              onClick={() => setImporting(!importing)}
            >
              {importing ? "Скрыть загрузку" : "Загрузить файл"}
            </Button>
            {data && total > 0 && (
              <a
                href="/api/products/export"
                download
                className={buttonVariants({ variant: "secondary" })}
              >
                <Download aria-hidden />
                Скачать CSV
              </a>
            )}
            {editable && (
              <Button ref={addButton} onClick={(event) => openEditor("new", event.currentTarget)}>
                {noCatalog ? "Добавить вручную" : "Добавить товар"}
              </Button>
            )}
          </>
        }
      >
        {data && total > 0
          ? `В каталоге ${count(total)} ${plural(total, "товар", "товара", "товаров")}. Бот отвечает только по ним.`
          : "Бот отвечает только по товарам из этого списка."}
      </PageHeader>
      {editable && editor && (
        <ProductForm
          product={editor === "new" ? undefined : editor}
          categories={categories}
          service={service}
          onAdded={() => void mutate()}
          onClose={() => setEditor(null)}
          onDone={() => {
            setEditor(null);
            void mutate();
          }}
        />
      )}
      {noCatalog && !importing && (
        <Empty title="В каталоге пока нет товаров">
          {editable
            ? "Загрузите список товаров или добавьте их вручную."
            : "Загрузите список товаров из файла."}
        </Empty>
      )}
      {importing && (
        <section aria-label="Загрузка товаров" className="border-t border-line py-6">
          <CatalogImport onDone={() => void mutate()} />
        </section>
      )}
      {!noCatalog && (
        <div className="relative mb-2 max-w-md">
          <label htmlFor="product-search" className="sr-only">
            Поиск по названию или артикулу
          </label>
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-steel"
            aria-hidden
          />
          <input
            id="product-search"
            type="search"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder="Название или артикул"
            className={cn(control, "min-h-11 pl-9 sm:min-h-10")}
          />
        </div>
      )}
      {isLoading && !data && <Loading />}
      {error ? <LoadError error={error} retry={() => void mutate()} /> : null}
      {data && total === 0 && q && (
        <Empty title="Ничего не нашлось">Проверьте написание или поищите по артикулу.</Empty>
      )}
      {data && total > 0 && data.items.length === 0 && offset > 0 && (
        <Empty
          title="На этой странице товаров нет"
          action={
            <Button variant="secondary" onClick={() => setOffset(0)}>
              В начало списка
            </Button>
          }
        >
          Список изменился — вернитесь к первой странице.
        </Empty>
      )}
      {data && data.items.length > 0 && (
        <>
          <div className="overflow-hidden panel px-4 sm:px-5">
            <table className="w-full text-sm max-md:block">
              <caption className="sr-only">Товары каталога</caption>
              <thead className="text-left text-steel max-md:sr-only">
                <tr className="border-b border-line">
                  <th scope="col" className="py-2 pr-4 font-normal">
                    Название
                  </th>
                  <th scope="col" className="py-2 pr-4 font-normal">
                    Артикул
                  </th>
                  <th scope="col" className="py-2 pr-4 font-normal">
                    Категория
                  </th>
                  <th scope="col" className="py-2 pr-4 text-right font-normal">
                    Цена
                  </th>
                  <th scope="col" className="py-2 text-right font-normal">
                    Остаток
                  </th>
                  {editable && (
                    <th scope="col" className="py-2 font-normal">
                      <span className="sr-only">Действия</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="max-md:block">
                {data.items.map((product) => (
                  <Row
                    key={product.id}
                    product={product}
                    editable={editable}
                    onEdit={(trigger) => openEditor(product, trigger)}
                    onChanged={() => {
                      if (offset > 0 && data.items.length === 1) {
                        setOffset(Math.max(0, offset - PAGE_SIZE));
                      }
                      void mutate();
                    }}
                  />
                ))}
              </tbody>
            </table>
          </div>
          {total > PAGE_SIZE && (
            <nav aria-label="Страницы каталога" className="mt-4 flex flex-wrap items-center gap-3">
              <Button
                variant="secondary"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              >
                Назад
              </Button>
              <p className="text-sm text-steel tnum">
                {count(offset + 1)}–{count(Math.min(offset + PAGE_SIZE, total))} из {count(total)}
              </p>
              <Button
                variant="secondary"
                disabled={offset + PAGE_SIZE >= total}
                onClick={() => setOffset(offset + PAGE_SIZE)}
              >
                Дальше
              </Button>
            </nav>
          )}
        </>
      )}
    </Page>
  );
}
