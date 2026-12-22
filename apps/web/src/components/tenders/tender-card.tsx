"use client";

import { ArrowLeft, ExternalLink, FileText, Plus, Sparkles, Trash2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import useSWR, { useSWRConfig } from "swr";

import { Button, buttonVariants } from "@/components/ui/button";
import { SelectField, TextArea, TextField } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { Empty, FormError, LoadError, Loading, Page, Section } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, fullDate, money } from "@/lib/format";
import { cn } from "@/lib/utils";

import { MoneyField, type Tender } from "./forms";
import {
  PORTALS,
  STAGE_KEYS,
  STAGES,
  countdown,
  formatMoneyInput,
  margin,
  overBudget,
  parseMoney,
  readAnalysis,
  withDocuments,
  type Analysis,
  type ChecklistItem,
  type Stage,
} from "./tender-math";
import { placeNames } from "./regions";

type Patch = Schemas["TenderPatch"];

function useNow(step = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), step);
    return () => clearInterval(timer);
  }, [step]);
  return now;
}

export function Deadline({ value, className }: { value: string | null; className?: string }) {
  const now = useNow();
  const left = countdown(value, now);
  if (!left) return <span className={cn("text-steel", className)}>Срок не указан</span>;
  return (
    <span
      className={cn(
        left.urgent && "rounded-sm bg-sun-soft px-1 font-medium whitespace-nowrap text-ink",
        left.over && "text-steel",
        className,
      )}
    >
      {left.text}
    </span>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-steel">{label}</dt>
      <dd className="mt-0.5 wrap-anywhere">{children}</dd>
    </div>
  );
}

function Prices({ tender, save }: { tender: Tender; save: (patch: Patch) => Promise<void> }) {
  const [price, setPrice] = useState(formatMoneyInput(tender.our_price_kzt));
  const [cost, setCost] = useState(formatMoneyInput(tender.cost_kzt));
  const [busy, setBusy] = useState(false);
  const ourPrice = parseMoney(price);
  const ourCost = parseMoney(cost);
  const dirty = ourPrice !== tender.our_price_kzt || ourCost !== tender.cost_kzt;
  const result = margin(ourPrice, ourCost);
  const over = overBudget(ourPrice, tender.amount_kzt);

  async function submit() {
    setBusy(true);
    try {
      await save({ our_price_kzt: ourPrice, cost_kzt: ourCost });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      title="Расчёт"
      description="Цена, которую вы предложите, и сколько стоит поставка вам."
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <MoneyField label="Наша цена" value={price} onChange={setPrice} />
        <MoneyField
          label="Себестоимость"
          value={cost}
          onChange={setCost}
          hint="Товар, доставка, налоги."
        />
      </div>
      {result && (
        <p className={cn("mt-4 text-lg tnum", result.kzt < 0 && "text-alert")}>
          Маржа: {money(result.kzt)}
          {result.percent !== null && ` · ${String(result.percent).replace(".", ",")} %`}
        </p>
      )}
      {over !== null && (
        <Notice kind="error" className="mt-3">
          Наша цена выше суммы лота на {money(over)}.
        </Notice>
      )}
      {dirty && (
        <Button className="mt-4" loading={busy} onClick={() => void submit()}>
          Сохранить расчёт
        </Button>
      )}
    </Section>
  );
}

function Checklist({
  items,
  save,
}: {
  items: ChecklistItem[];
  save: (patch: Patch) => Promise<void>;
}) {
  const [draft, setDraft] = useState("");

  async function add() {
    const text = draft.trim();
    if (!text) return;
    await save({ checklist: [...items, { text, done: false }] });
    setDraft("");
  }

  return (
    <Section title="Чек-лист" description="Что собрать до подачи заявки.">
      {items.length === 0 && <p className="text-sm text-steel">Пока пусто.</p>}
      <ul className="flex flex-col gap-1">
        {items.map((item, index) => (
          <li key={`${index}-${item.text}`} className="flex items-start gap-2">
            <label className="flex min-h-11 flex-1 items-start gap-2 py-2 sm:min-h-10">
              <input
                type="checkbox"
                className="mt-1 size-4 shrink-0"
                checked={item.done}
                onChange={() =>
                  void save({
                    checklist: items.map((other, at) =>
                      at === index ? { ...other, done: !other.done } : other,
                    ),
                  })
                }
              />
              <span className={cn("wrap-anywhere", item.done && "text-steel line-through")}>
                {item.text}
              </span>
            </label>
            <Button
              variant="ghost"
              className="w-11 shrink-0 px-0"
              aria-label={`Убрать «${item.text}»`}
              onClick={() => void save({ checklist: items.filter((_, at) => at !== index) })}
            >
              <Trash2 aria-hidden />
            </Button>
          </li>
        ))}
      </ul>
      <form
        className="mt-3 flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <TextField
          label="Новый пункт"
          className="min-w-0 flex-1 basis-56"
          value={draft}
          maxLength={300}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button type="submit" variant="secondary" disabled={!draft.trim() || items.length >= 50}>
          <Plus aria-hidden />
          Добавить
        </Button>
      </form>
    </Section>
  );
}

type ListKey = Exclude<keyof Analysis, "summary" | "with_spec" | "created_at">;

const ANALYSIS_PARTS: [ListKey, string][] = [
  ["requirements", "Требования к товару"],
  ["documents", "Документы"],
  ["delivery", "Сроки и условия поставки"],
  ["risks", "Риски"],
  ["missing", "Чего не хватает в тексте"],
];

function AnalysisSection({
  tender,
  available,
  onDone,
  save,
}: {
  tender: Tender;
  available: boolean;
  onDone: (next: Tender) => void;
  save: (patch: Patch) => Promise<void>;
}) {
  const [spec, setSpec] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const analysis = readAnalysis(tender.analysis);
  const checklist = tender.checklist;
  const toAdd = analysis
    ? withDocuments(checklist, analysis.documents).length - checklist.length
    : 0;

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const next = await unwrap(
        api.POST("/tenders/{tender_id}/analyze", {
          params: { path: { tender_id: tender.id } },
          body: { spec_text: spec.trim() || null },
        }),
      );
      onDone(next);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      title="Разбор лота"
      description="Модель коротко перескажет лот и техническую спецификацию: только то, что написано в тексте."
    >
      {!available && (
        <Notice className="mb-3">
          Разбор недоступен: на сервере не подключена модель. Остальное в карточке работает.
        </Notice>
      )}
      <TextArea
        label="Текст технической спецификации"
        optional
        rows={4}
        maxLength={30_000}
        value={spec}
        disabled={!available || busy}
        hint="Скопируйте текст из файла лота. Без него разбор опирается только на описание."
        onChange={(event) => setSpec(event.target.value)}
      />
      <Button
        className="mt-3"
        variant="dark"
        loading={busy}
        disabled={!available}
        onClick={() => void run()}
      >
        <Sparkles aria-hidden />
        {analysis ? "Разобрать заново" : "Разобрать"}
      </Button>
      <FormError error={error} />
      {analysis && (
        <div className="mt-5 flex flex-col gap-4 border-t border-line pt-4">
          {analysis.summary && <p className="font-medium">{analysis.summary}</p>}
          {ANALYSIS_PARTS.map(([key, label]) =>
            analysis[key].length > 0 ? (
              <div key={key}>
                <h3 className="text-sm font-semibold">{label}</h3>
                <ul className="mt-1 list-disc pl-5 text-sm">
                  {analysis[key].map((item) => (
                    <li key={item} className="wrap-anywhere">
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null,
          )}
          {analysis.created_at && (
            <p className="text-xs text-steel">
              Разбор от {fullDate(analysis.created_at)}
              {analysis.with_spec ? ", с текстом спецификации" : ", только по описанию"}. Перед
              подачей сверьте с документами лота.
            </p>
          )}
          {toAdd > 0 && (
            <Button
              variant="secondary"
              className="self-start"
              onClick={() => void save({ checklist: withDocuments(checklist, analysis.documents) })}
            >
              <Plus aria-hidden />
              Добавить документы в чек-лист ({toAdd})
            </Button>
          )}
        </div>
      )}
    </Section>
  );
}

function Products({ tenderId }: { tenderId: string }) {
  const { data, error, isLoading, mutate } = useSWR(`/tenders/${tenderId}/products`, () =>
    unwrap(api.GET("/tenders/{tender_id}/products", { params: { path: { tender_id: tenderId } } })),
  );
  return (
    <Section title="Похожие товары из каталога" description="Цена и остаток — из вашего каталога.">
      {isLoading && <Loading />}
      {error ? <LoadError error={error} retry={() => void mutate()} /> : null}
      {data && data.length === 0 && (
        <p className="text-sm text-steel">
          Похожих товаров не нашли. Проверьте каталог на странице «Товары».
        </p>
      )}
      {data && data.length > 0 && (
        <ul className="divide-y divide-line">
          {data.map((product) => (
            <li key={product.id} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2">
              <span className="min-w-0 wrap-anywhere">
                {product.name}
                {product.sku && <span className="text-steel"> · {product.sku}</span>}
              </span>
              <span className="text-steel tnum">
                {money(product.price)} ·{" "}
                {product.stock === null
                  ? "остаток не указан"
                  : product.stock > 0
                    ? `${count(product.stock)} шт.`
                    : "нет в наличии"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function NoteField({ tender, save }: { tender: Tender; save: (patch: Patch) => Promise<void> }) {
  const [note, setNote] = useState(tender.note ?? "");
  const [busy, setBusy] = useState(false);
  const dirty = note.trim() !== (tender.note ?? "");
  return (
    <Section title="Заметка">
      <TextArea
        label="Для себя и команды"
        rows={3}
        maxLength={5000}
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      {dirty && (
        <Button
          className="mt-3"
          variant="secondary"
          loading={busy}
          onClick={() => {
            setBusy(true);
            void save({ note: note.trim() || null }).finally(() => setBusy(false));
          }}
        >
          Сохранить заметку
        </Button>
      )}
    </Section>
  );
}

export function TenderCard({ id, analysis }: { id: string; analysis: boolean }) {
  const { mutate: mutateAll } = useSWRConfig();
  const key = `/tenders/${id}`;
  const { data, error, isLoading, mutate } = useSWR(key, () =>
    unwrap(api.GET("/tenders/{tender_id}", { params: { path: { tender_id: id } } })),
  );
  const [saveError, setSaveError] = useState<unknown>(null);

  function refreshList() {
    void mutateAll((other) => typeof other === "string" && other.startsWith("/tenders?"));
  }

  async function save(patch: Patch) {
    setSaveError(null);
    try {
      const next = await unwrap(
        api.PATCH("/tenders/{tender_id}", { params: { path: { tender_id: id } }, body: patch }),
      );
      await mutate(next, { revalidate: false });
      refreshList();
    } catch (failure) {
      setSaveError(failure);
    }
  }

  return (
    <Page className="max-w-4xl">
      <Link
        href="/tenders"
        className="mb-3 -ml-2 inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-sm text-sky-deep hover:bg-haze sm:min-h-9"
      >
        <ArrowLeft className="size-4" aria-hidden />
        Все лоты
      </Link>
      {isLoading && <Loading />}
      {error ? <LoadError error={error} retry={() => void mutate()} /> : null}
      {data && (
        <>
          <header className="pb-6">
            <p className="text-sm text-steel">
              {PORTALS[data.portal] ?? data.portal}
              {data.lot_number && ` · лот ${data.lot_number}`}
              {data.announce_number && ` · объявление ${data.announce_number}`}
            </p>
            <h1 className="mt-1 text-2xl wrap-anywhere sm:text-3xl">{data.title}</h1>
          </header>
          <FormError error={saveError} />
          <Section title="Лот">
            <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
              <Fact label="Сумма лота">
                <span className="tnum">{money(data.amount_kzt)}</span>
              </Fact>
              <Fact label="Приём заявок">
                {data.deadline_at ? (
                  <>
                    до {fullDate(data.deadline_at)} · <Deadline value={data.deadline_at} />
                  </>
                ) : (
                  <span className="text-steel">Срок не указан</span>
                )}
              </Fact>
              {data.customer_name && (
                <Fact label="Заказчик">
                  {data.customer_name}
                  {data.customer_bin && (
                    <span className="text-steel"> · БИН {data.customer_bin}</span>
                  )}
                </Fact>
              )}
              {data.quantity && <Fact label="Количество">{data.quantity}</Fact>}
              {data.method && <Fact label="Способ закупки">{data.method}</Fact>}
              {data.portal_status && <Fact label="Статус на портале">{data.portal_status}</Fact>}
              {(data.place || data.kato.length > 0) && (
                <Fact label="Место поставки">{data.place ?? placeNames(data.kato)}</Fact>
              )}
              {data.search_name && <Fact label="Нашли по поиску">{data.search_name}</Fact>}
            </dl>
            {data.description && (
              <p className="mt-4 text-sm wrap-anywhere whitespace-pre-line">{data.description}</p>
            )}
            {data.files.length > 0 && (
              <ul className="mt-4 flex flex-col gap-1">
                {data.files.map((file) => (
                  <li key={file.url}>
                    <a
                      href={file.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-11 items-center gap-1.5 text-sm text-sky-deep underline-offset-2 hover:underline sm:min-h-9"
                    >
                      <FileText className="size-4 shrink-0" aria-hidden />
                      <span className="wrap-anywhere">{file.name}</span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-5 flex flex-wrap items-end gap-3 border-t border-line pt-4">
              <SelectField
                label="Этап"
                className="w-full sm:w-56"
                value={data.stage}
                onChange={(event) => void save({ stage: event.target.value as Stage })}
              >
                {STAGE_KEYS.map((stage) => (
                  <option key={stage} value={stage}>
                    {STAGES[stage]}
                  </option>
                ))}
              </SelectField>
              {data.url && (
                <a
                  href={data.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={buttonVariants({ variant: "secondary" })}
                >
                  <ExternalLink aria-hidden />
                  Открыть на площадке
                </a>
              )}
            </div>
            <p className="mt-3 text-xs text-steel">
              Заявку подаёте вы сами на площадке, со своей ЭЦП. Satushy не просит и не хранит ЭЦП и
              пароли.
            </p>
          </Section>
          <Prices key={`${data.our_price_kzt}-${data.cost_kzt}`} tender={data} save={save} />
          <Checklist items={data.checklist} save={save} />
          <AnalysisSection
            tender={data}
            available={analysis}
            save={save}
            onDone={(next) => {
              void mutate(next, { revalidate: false });
            }}
          />
          <Products tenderId={data.id} />
          <NoteField key={data.note ?? ""} tender={data} save={save} />
        </>
      )}
      {!isLoading && !error && !data && <Empty title="Лот не найден" />}
    </Page>
  );
}
