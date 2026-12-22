"use client";

import { Download, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { FormFooter } from "@/components/ui/form-footer";
import { SelectField, TextArea, TextField, focusFirstError } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { FormError, Section } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";

import { downloadFile } from "./files";
import { MoneyField, type Tender } from "./forms";
import {
  MARGIN_MAX,
  calcBody,
  calcDraft,
  computeCalc,
  emptyLine,
  scaled,
  type CalcDraft,
  type CalcLineDraft,
} from "./tender-math";

const LINES_MAX = 100;

function same(a: CalcDraft, b: CalcDraft): boolean {
  const strip = (draft: CalcDraft) =>
    JSON.stringify({
      ...draft,
      lines: draft.lines.map((line) => [
        line.productId,
        line.name,
        line.unit,
        line.quantity,
        line.unitCost,
        line.spec,
      ]),
    });
  return strip(a) === strip(b);
}

function lineErrors(line: CalcLineDraft): { name?: string; quantity?: string } {
  const quantity = scaled(line.quantity, 3);
  return {
    name: line.name.trim() ? undefined : "Укажите, что поставляете.",
    quantity:
      quantity === null || quantity === BigInt(0)
        ? "Количество — число больше нуля, до трёх знаков после запятой."
        : undefined,
  };
}

function Total({
  label,
  value,
  strong,
  tone,
}: {
  label: string;
  value: string;
  strong?: boolean;
  tone?: "alert";
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1">
      <dt className="text-sm text-steel">{label}</dt>
      <dd
        className={cn("tnum", strong && "text-lg font-semibold", tone === "alert" && "text-alert")}
      >
        {value}
      </dd>
    </div>
  );
}

function Papers({ tender, ready }: { tender: Tender; ready: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const profile = useSWR("/tenders/profile", () => unwrap(api.GET("/tenders/profile")));
  const missingProfile = profile.data === null;

  async function get(kind: "offer" | "spec", format: "pdf" | "docx") {
    setBusy(`${kind}-${format}`);
    setError(null);
    try {
      await downloadFile(
        `/tenders/${tender.id}/paper?kind=${kind}&format=${format}`,
        `${kind}.${format}`,
      );
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(null);
    }
  }

  const papers = [
    ["offer", "Коммерческое предложение"],
    ["spec", "Техническая спецификация"],
  ] as const;

  return (
    <div className="mt-5 border-t border-line pt-4">
      <h3 className="text-sm font-semibold">Документы для заявки</h3>
      {missingProfile && (
        <Notice className="mt-2">
          Чтобы собрать документы, заполните реквизиты компании на вкладке{" "}
          <Link href="/tenders?view=profile" className="font-medium underline underline-offset-2">
            «Реквизиты»
          </Link>
          .
        </Notice>
      )}
      {!ready && (
        <p className="mt-1 text-sm text-steel">Сохраните расчёт — из него берутся строки и цены.</p>
      )}
      <div className="mt-2 flex flex-col gap-2">
        {papers.map(([kind, label]) => (
          <div key={kind} className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 basis-52 text-sm">{label}</span>
            {(["pdf", "docx"] as const).map((format) => (
              <Button
                key={format}
                variant="secondary"
                disabled={!ready || missingProfile}
                loading={busy === `${kind}-${format}`}
                aria-label={`${label}, ${format.toUpperCase()}`}
                onClick={() => void get(kind, format)}
              >
                <Download aria-hidden />
                {format.toUpperCase()}
              </Button>
            ))}
          </div>
        ))}
      </div>
      <FormError error={error} />
    </div>
  );
}

export function CalcSection({
  tender,
  onSaved,
}: {
  tender: Tender;
  onSaved: (next: Tender) => void;
}) {
  const saved = calcDraft(tender.calc);
  const [draft, setDraft] = useState<CalcDraft>(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [checked, setChecked] = useState(false);
  const [done, setDone] = useState(false);
  const products = useSWR(`/tenders/${tender.id}/products`, () =>
    unwrap(
      api.GET("/tenders/{tender_id}/products", { params: { path: { tender_id: tender.id } } }),
    ),
  );
  const totals = computeCalc(draft, tender.amount_kzt);
  const dirty = !same(draft, saved);
  const marginValue = scaled(draft.margin || "0", 2);
  const marginError =
    marginValue === null || marginValue > BigInt(MARGIN_MAX * 100)
      ? `Маржа — от 0 до ${MARGIN_MAX} %, до двух знаков после запятой.`
      : undefined;

  function setLine(key: string, patch: Partial<CalcLineDraft>) {
    setDone(false);
    setDraft({
      ...draft,
      lines: draft.lines.map((line) => (line.key === key ? { ...line, ...patch } : line)),
    });
  }

  function update(patch: Partial<CalcDraft>) {
    setDone(false);
    setDraft({ ...draft, ...patch });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setChecked(true);
    const invalid =
      draft.lines.length === 0 ||
      Boolean(marginError) ||
      draft.lines.some((line) => {
        const errors = lineErrors(line);
        return errors.name || errors.quantity;
      });
    if (invalid) {
      focusFirstError(event.currentTarget);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await unwrap(
        api.PUT("/tenders/{tender_id}/calc", {
          params: { path: { tender_id: tender.id } },
          body: calcBody(draft),
        }),
      );
      setDraft(calcDraft(next.calc));
      setChecked(false);
      setDone(true);
      onSaved(next);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  const unused = (products.data ?? []).filter(
    (product) => !draft.lines.some((line) => line.productId === product.id),
  );

  return (
    <Section
      title="Расчёт"
      description="Что поставляете, почём закупаете и какую маржу хотите. Цена предложения считается сама."
    >
      <form noValidate onSubmit={(event) => void submit(event)}>
        <ol className="flex flex-col gap-3">
          {draft.lines.map((line, index) => {
            const errors = checked ? lineErrors(line) : {};
            const cost = totals?.lineCosts[index];
            return (
              <li key={line.key} className="rounded-md border border-line p-3 sm:p-4">
                <div className="flex items-start gap-2">
                  <TextField
                    label={`Строка ${index + 1}: наименование`}
                    className="min-w-0 flex-1"
                    value={line.name}
                    maxLength={300}
                    error={errors.name}
                    onChange={(event) => setLine(line.key, { name: event.target.value })}
                  />
                  <Button
                    variant="ghost"
                    className="mt-6 w-11 shrink-0 px-0"
                    aria-label={`Убрать строку ${index + 1}`}
                    disabled={draft.lines.length === 1}
                    onClick={() =>
                      update({ lines: draft.lines.filter((other) => other.key !== line.key) })
                    }
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-[6rem_8rem_1fr]">
                  <TextField
                    label="Ед."
                    value={line.unit}
                    maxLength={20}
                    onChange={(event) => setLine(line.key, { unit: event.target.value })}
                  />
                  <TextField
                    label="Количество"
                    inputMode="decimal"
                    autoComplete="off"
                    value={line.quantity}
                    maxLength={16}
                    error={errors.quantity}
                    onChange={(event) => setLine(line.key, { quantity: event.target.value })}
                  />
                  <div className="col-span-2 sm:col-span-1">
                    <MoneyField
                      label="Закупочная цена за единицу"
                      value={line.unitCost}
                      onChange={(value) => setLine(line.key, { unitCost: value })}
                    />
                  </div>
                </div>
                <TextArea
                  label="Характеристики для спецификации"
                  optional
                  className="mt-3"
                  rows={2}
                  maxLength={2000}
                  value={line.spec}
                  onChange={(event) => setLine(line.key, { spec: event.target.value })}
                />
                <p className="mt-2 text-sm text-steel tnum">
                  Закупка по строке: {cost === null || cost === undefined ? "—" : money(cost)}
                </p>
              </li>
            );
          })}
        </ol>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <Button
            variant="secondary"
            disabled={draft.lines.length >= LINES_MAX}
            onClick={() => update({ lines: [...draft.lines, emptyLine()] })}
          >
            <Plus aria-hidden />
            Добавить строку
          </Button>
          {unused.length > 0 && (
            <SelectField
              label="Добавить товар из каталога"
              className="w-full sm:w-72"
              value=""
              disabled={draft.lines.length >= LINES_MAX}
              onChange={(event) => {
                const product = unused.find((item) => item.id === event.target.value);
                if (!product) return;
                const lines = draft.lines.filter(
                  (line) => line.name.trim() || line.unitCost.trim() || line.spec.trim(),
                );
                update({ lines: [...lines, emptyLine(product.name, product.id)] });
              }}
            >
              <option value="">Выберите товар</option>
              {unused.map((product) => (
                <option key={product.id} value={product.id}>
                  {product.name}
                  {product.price !== null ? ` · продаёте за ${money(product.price)}` : ""}
                </option>
              ))}
            </SelectField>
          )}
        </div>
        <div className="mt-5 grid gap-4 border-t border-line pt-4 sm:grid-cols-2">
          <MoneyField
            label="Доставка"
            value={draft.delivery}
            onChange={(value) => update({ delivery: value })}
          />
          <MoneyField
            label="Налоги"
            value={draft.taxes}
            hint="Посчитайте по своему режиму налогообложения: ставки здесь не подставляются."
            onChange={(value) => update({ taxes: value })}
          />
          <MoneyField
            label="Прочие расходы"
            value={draft.other}
            hint="Обеспечение заявки, банковская гарантия, упаковка."
            onChange={(value) => update({ other: value })}
          />
          <TextField
            label="Желаемая маржа"
            optional
            unit="%"
            inputMode="decimal"
            autoComplete="off"
            maxLength={6}
            value={draft.margin}
            error={checked ? marginError : undefined}
            hint="Доля прибыли в цене предложения."
            onChange={(event) => update({ margin: event.target.value })}
          />
        </div>
        {totals && (
          <dl className="mt-5 max-w-md border-t border-line pt-3">
            <Total label="Себестоимость" value={money(totals.cost)} />
            <Total label="Цена предложения" value={money(totals.offer)} strong />
            <Total label="Прибыль" value={money(totals.profit)} />
            {totals.reserve !== null && (
              <Total
                label={totals.over ? "Выше суммы лота на" : "Запас до суммы лота"}
                value={money(Math.abs(totals.reserve))}
                tone={totals.over ? "alert" : undefined}
              />
            )}
          </dl>
        )}
        {totals?.over && (
          <Notice kind="error" className="mt-3">
            Цена предложения выше суммы лота: такую заявку заказчик не примет. Снизьте маржу или
            расходы.
          </Notice>
        )}
        <FormError error={error} />
        <div className="mt-4">
          <FormFooter
            dirty={dirty}
            busy={busy}
            saved={done}
            saveLabel="Сохранить расчёт"
            savedLabel="Расчёт сохранён"
            onReset={() => {
              setDraft(saved);
              setChecked(false);
            }}
          />
        </div>
      </form>
      <Papers tender={tender} ready={Boolean(tender.calc) && !dirty} />
    </Section>
  );
}
