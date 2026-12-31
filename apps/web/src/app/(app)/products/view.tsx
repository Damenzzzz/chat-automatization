"use client";

import { Download, Search } from "lucide-react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";

import { LinkedProduct } from "@/components/catalog/linked-product";
import { countBy, matches, type ProductFilter } from "@/components/catalog/product-issues";
import { ProductFilters, ProductListHead, ProductRow } from "@/components/catalog/product-list";
import { SheetSync } from "@/components/catalog/sheet-sync";
import { plainKey } from "@/components/dialogs/keys";
import { useSession } from "@/components/shell/session";
import { Button, buttonVariants } from "@/components/ui/button";
import { control } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { Empty, LoadError, Loading, Page, PageHeader } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { isServiceNiche, useNiches } from "@/lib/niches";
import { count, plural } from "@/lib/format";
import { useRecordParam } from "@/lib/record-param";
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

const STEP = 100;
const CAP = 1000;
const SHOWN = 50;

async function loadCatalog(q: string) {
  const query = (offset: number) => ({
    params: { query: { q: q || undefined, offset, limit: STEP } },
  });
  const first = await unwrap(api.GET("/products", query(0)));
  const items = [...first.items];
  const waiting = { ...first.waiting };
  while (items.length < Math.min(first.total, CAP)) {
    const page = await unwrap(api.GET("/products", query(items.length)));
    if (page.items.length === 0) break;
    items.push(...page.items);
    Object.assign(waiting, page.waiting);
  }
  return { total: first.total, items, waiting };
}

export function ProductsView() {
  const params = useSearchParams();
  return (
    <Products
      key={params.get("q") ?? ""}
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
  const [shown, setShown] = useState(SHOWN);
  const [filter, setFilter] = useState<ProductFilter>("all");
  const [opened, setOpened] = useState(false);
  const importing = upload || opened;
  const uploadLink = useRecordParam("import");
  const [editor, setEditor] = useState<Product | "new" | null>(null);
  const editorTrigger = useRef<HTMLButtonElement | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const record = useRecordParam();

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (plainKey(event) !== "/") return;
      event.preventDefault();
      searchField.current?.focus();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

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
      setShown(SHOWN);
    }, 300);
    return () => clearTimeout(timer);
  }, [input]);

  const { mutate: mutateAll } = useSWRConfig();
  const mutateProduct = () =>
    mutateAll((key) => typeof key === "string" && /^\/products\/[0-9a-f-]{36}$/.test(key));
  const { data, error, isLoading, mutate } = useSWR(`/products?q=${q}&all`, () => loadCatalog(q), {
    keepPreviousData: true,
    refreshInterval: (current) => (current?.items.some((product) => !product.indexed) ? 5000 : 0),
  });
  const total = data?.total ?? 0;
  const categories = [
    ...new Set(data?.items.flatMap((product) => (product.category ? [product.category] : []))),
  ].sort();
  const noCatalog = data && total === 0 && !q;
  const counts = countBy(data?.items ?? []);
  const rows = data?.items.filter((product) => matches(product, filter)) ?? [];

  return (
    <Page>
      <PageHeader
        title="Товары"
        actions={
          <>
            <Button
              variant={importing || editable ? "secondary" : "primary"}
              onClick={() => {
                setOpened(!importing);
                // Иначе та же ссылка во второй раз ничего не откроет: адрес уже такой.
                if (upload) uploadLink.close();
              }}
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
      {record.id && (
        <LinkedProduct
          key={record.id}
          id={record.id}
          service={service}
          editable={editable}
          onEdit={(product, trigger) => openEditor(product, trigger)}
          onClose={record.close}
        />
      )}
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
            void mutateProduct();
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
          <CatalogImport
            onDone={() => {
              void mutate();
              void mutateAll("/catalog/sheets");
            }}
          />
        </section>
      )}
      <SheetSync onChanged={() => void mutate()} />
      {!noCatalog && (
        <div className="mb-4 flex flex-col gap-3">
          <div className="relative w-full max-w-sm shrink-0">
            <label htmlFor="product-search" className="sr-only">
              Поиск по названию или артикулу
            </label>
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-steel"
              aria-hidden
            />
            <input
              id="product-search"
              ref={searchField}
              type="search"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder="Название или артикул"
              className={cn(control, "min-h-11 pl-9 sm:min-h-10")}
            />
          </div>
          {data && (
            <ProductFilters
              value={filter}
              counts={counts}
              onChange={(next) => {
                setFilter(next);
                setShown(SHOWN);
              }}
            />
          )}
        </div>
      )}
      {isLoading && !data && <Loading />}
      {error ? <LoadError error={error} retry={() => void mutate()} /> : null}
      {data && total > CAP && (
        <Notice className="mb-4">
          В каталоге {count(total)} {plural(total, "товар", "товара", "товаров")}, здесь первые{" "}
          {count(CAP)} по алфавиту. Остальные найдутся поиском.
        </Notice>
      )}
      {data && total === 0 && q && (
        <Empty title="Ничего не нашлось">Проверьте написание или поищите по артикулу.</Empty>
      )}
      {data && data.items.length > 0 && rows.length === 0 && (
        <Empty
          title="Таких товаров больше нет"
          action={
            <Button variant="secondary" onClick={() => setFilter("all")}>
              Показать все товары
            </Button>
          }
        >
          Всё заполнено: бот может назвать цену и наличие.
        </Empty>
      )}
      {rows.length > 0 && (
        <>
          <div className="relative panel px-3 sm:px-5">
            <ProductListHead />
            <ul aria-label="Товары каталога">
              {rows.slice(0, shown).map((product) => (
                <ProductRow
                  key={product.id}
                  product={product}
                  waiting={data?.waiting[product.id] ?? 0}
                  editable={editable}
                  onEdit={(trigger) => openEditor(product, trigger)}
                  onChanged={() => void mutate()}
                />
              ))}
            </ul>
          </div>
          {rows.length > shown && (
            <Button variant="secondary" className="mt-4" onClick={() => setShown(shown + SHOWN)}>
              Показать ещё {count(Math.min(SHOWN, rows.length - shown))}
            </Button>
          )}
        </>
      )}
    </Page>
  );
}
