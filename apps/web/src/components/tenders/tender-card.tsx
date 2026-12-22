"use client";

import { ArrowLeft, ExternalLink, FileText, Plus, Sparkles } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import useSWR, { useSWRConfig } from "swr";

import { Button, buttonVariants } from "@/components/ui/button";
import { TextArea } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { Empty, FormError, LoadError, Loading, Page, Section } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, fullDate, money } from "@/lib/format";
import { cn } from "@/lib/utils";

import { CalcSection } from "./calc-section";
import { ChecklistSection } from "./checklist-section";
import { MoneyField, type Tender } from "./forms";
import { useNow } from "./lot-list";
import { DecisionPanel, StageTrack } from "./lot-summary";
import { Outcome } from "./outcome";
import {
  PORTALS,
  countdown,
  formatMoneyInput,
  margin,
  overBudget,
  parseMoney,
  readAnalysis,
  withDocuments,
  type Analysis,
  type AnalysisPoint,
} from "./tender-math";
import { placeNames } from "./regions";

type Patch = Schemas["TenderPatch"];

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

function About({ tender }: { tender: Tender }) {
  const [full, setFull] = useState(false);
  const long = (tender.description?.length ?? 0) > 400;
  return (
    <Section title="О лоте">
      <dl className="flex flex-col gap-3 text-sm">
        {tender.deadline_at && <Fact label="Приём заявок до">{fullDate(tender.deadline_at)}</Fact>}
        {tender.customer_name && (
          <Fact label="Заказчик">
            {tender.customer_name}
            {tender.customer_bin && (
              <span className="block text-steel tnum">БИН {tender.customer_bin}</span>
            )}
          </Fact>
        )}
        {tender.quantity && <Fact label="Количество">{tender.quantity}</Fact>}
        {tender.method && <Fact label="Способ закупки">{tender.method}</Fact>}
        {tender.portal_status && <Fact label="Статус на портале">{tender.portal_status}</Fact>}
        {(tender.place || tender.kato.length > 0) && (
          <Fact label="Место поставки">{tender.place ?? placeNames(tender.kato)}</Fact>
        )}
        {tender.search_name && <Fact label="Нашли по поиску">{tender.search_name}</Fact>}
      </dl>
      {tender.description && (
        <div className="mt-4 border-t border-line pt-3">
          <p
            className={cn(
              "text-sm wrap-anywhere whitespace-pre-line",
              long && !full && "line-clamp-6",
            )}
          >
            {tender.description}
          </p>
          {long && (
            <button
              type="button"
              aria-expanded={full}
              onClick={() => setFull(!full)}
              className="mt-1 inline-flex min-h-11 items-center text-sm font-medium text-sky-deep underline-offset-2 hover:underline sm:min-h-9"
            >
              {full ? "Свернуть" : "Показать полностью"}
            </button>
          )}
        </div>
      )}
      {tender.files.length > 0 && (
        <ul className="mt-3 flex flex-col border-t border-line pt-2">
          {tender.files.map((file) => (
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
    </Section>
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
      title="Быстрая оценка"
      description="Если считать по строкам не нужно — впишите цену, которую предложите, и сколько стоит поставка вам."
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
          {result.percent !== null && `, ${String(result.percent).replace(".", ",")} %`}
        </p>
      )}
      {over !== null && (
        <Notice kind="error" className="mt-3">
          Наша цена выше суммы лота: заказчик такую заявку не примет.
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

type PointKey = "requirements" | "documents" | "delivery" | "risks";

const ANALYSIS_PARTS: [PointKey, string][] = [
  ["requirements", "Требования к товару"],
  ["documents", "Документы"],
  ["delivery", "Сроки и условия поставки"],
  ["risks", "Риски"],
];

function Point({ point }: { point: AnalysisPoint }) {
  return (
    <li className="wrap-anywhere">
      {point.text}
      {point.found && point.quote ? (
        <blockquote className="mt-1 mb-2 border-l-2 border-line pl-2 text-xs text-steel">
          <span className="sr-only">Цитата из лота: </span>«{point.quote}»
        </blockquote>
      ) : (
        <span className="ml-1.5 rounded-sm bg-haze px-1 text-xs whitespace-nowrap text-ink">
          проверьте сами
        </span>
      )}
    </li>
  );
}

function hasPoints(analysis: Analysis): boolean {
  return ANALYSIS_PARTS.some(([key]) => analysis[key].length > 0) || analysis.missing.length > 0;
}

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
    ? withDocuments(
        checklist,
        analysis.documents.map((point) => point.text),
      ).length - checklist.length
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
                  {analysis[key].map((point) => (
                    <Point key={point.text} point={point} />
                  ))}
                </ul>
              </div>
            ) : null,
          )}
          {analysis.missing.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold">Чего не хватает в тексте</h3>
              <ul className="mt-1 list-disc pl-5 text-sm">
                {analysis.missing.map((item) => (
                  <li key={item} className="wrap-anywhere">
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {hasPoints(analysis) && (
            <p className="text-xs text-steel">
              Под пунктом — цитата из текста лота. Где цитаты нет, модель не нашла точного места:
              проверьте сами.
            </p>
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
              onClick={() =>
                void save({
                  checklist: withDocuments(
                    checklist,
                    analysis.documents.map((point) => point.text),
                  ),
                })
              }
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
    <Page className="max-w-6xl">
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
          <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 pb-5">
            <div className="min-w-0">
              <p className="text-sm text-steel">
                {[
                  PORTALS[data.portal] ?? data.portal,
                  data.lot_number && `лот ${data.lot_number}`,
                  data.announce_number && `объявление ${data.announce_number}`,
                ]
                  .filter(Boolean)
                  .join(", ")}
              </p>
              <h1 className="mt-1 max-w-4xl text-[1.375rem] leading-tight text-balance wrap-anywhere sm:text-[2rem] sm:leading-[2.5rem]">
                {data.title}
              </h1>
            </div>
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
          </header>
          <FormError error={saveError} />
          <DecisionPanel tender={data} />
          <div className="mt-4 mb-6">
            <StageTrack tender={data} save={(stage) => save({ stage })} />
            <p className="mt-2 text-xs text-steel">
              Заявку подаёте вы сами на площадке, со своей ЭЦП. Satushy не просит и не хранит ЭЦП и
              пароли.
            </p>
          </div>
          {(data.stage === "won" || data.stage === "lost") && (
            <Outcome
              key={`${data.stage}-${data.result_amount_kzt}-${data.loss_reason}`}
              tender={data}
              save={save}
            />
          )}
          <CalcSection
            tender={data}
            onSaved={(next) => {
              void mutate(next, { revalidate: false });
              refreshList();
            }}
          />
          {!data.calc && (
            <Prices key={`${data.our_price_kzt}-${data.cost_kzt}`} tender={data} save={save} />
          )}
          <div className="grid items-start gap-x-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
            <div className="min-w-0 lg:order-2">
              <About tender={data} />
              <Products tenderId={data.id} />
              <NoteField key={data.note ?? ""} tender={data} save={save} />
            </div>
            <div className="min-w-0">
              <ChecklistSection
                tender={data}
                save={save}
                refresh={async () => {
                  await mutate();
                }}
              />
              <AnalysisSection
                tender={data}
                available={analysis}
                save={save}
                onDone={(next) => {
                  void mutate(next, { revalidate: false });
                }}
              />
            </div>
          </div>
        </>
      )}
      {!isLoading && !error && !data && <Empty title="Лот не найден" />}
    </Page>
  );
}
