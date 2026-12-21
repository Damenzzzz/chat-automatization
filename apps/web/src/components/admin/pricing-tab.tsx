"use client";

import { useState, type FormEvent } from "react";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { Empty, FormError, LoadError, Loading, Section } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { ApiError, unwrap } from "@/lib/api/errors";

type ModelPriceForm = { input_per_m: string; output_per_m: string };

function PricingForm({
  initial,
  onSaved,
}: {
  initial: Schemas["PricingOut"];
  onSaved: (updated: Schemas["PricingOut"]) => void;
}) {
  const [markup, setMarkup] = useState(initial.markup);
  const [kztPerUsd, setKztPerUsd] = useState(initial.kzt_per_usd);
  const [modelPrices, setModelPrices] = useState<Record<string, ModelPriceForm>>(() =>
    Object.fromEntries(
      Object.entries(initial.model_prices).map(([model, price]) => [
        model,
        { input_per_m: price.input_per_m, output_per_m: price.output_per_m },
      ]),
    ),
  );
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const models = Object.keys(modelPrices);

  function validate(): Schemas["PricingIn"] | null {
    const nextErrors: Record<string, string> = {};
    const parsedMarkup = Number(markup.replace(",", "."));
    if (!markup.trim() || !Number.isFinite(parsedMarkup) || parsedMarkup < 3) {
      nextErrors.markup = "Укажите наценку не меньше 3.";
    }

    const parsedRate = Number(kztPerUsd.replace(",", "."));
    if (!kztPerUsd.trim() || !Number.isFinite(parsedRate) || parsedRate <= 0) {
      nextErrors.kzt_per_usd = "Укажите курс тенге к доллару больше нуля.";
    }

    const outPrices: Record<string, { input_per_m: string; output_per_m: string }> = {};
    for (const model of models) {
      const entry = modelPrices[model];
      const inp = Number(entry.input_per_m.replace(",", "."));
      const out = Number(entry.output_per_m.replace(",", "."));
      if (!entry.input_per_m.trim() || !Number.isFinite(inp) || inp < 0) {
        nextErrors[`${model}.input_per_m`] = "Укажите число от 0.";
      }
      if (!entry.output_per_m.trim() || !Number.isFinite(out) || out < 0) {
        nextErrors[`${model}.output_per_m`] = "Укажите число от 0.";
      }
      outPrices[model] = {
        input_per_m: entry.input_per_m.trim().replace(",", "."),
        output_per_m: entry.output_per_m.trim().replace(",", "."),
      };
    }

    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return null;

    return {
      markup: markup.trim().replace(",", "."),
      kzt_per_usd: kztPerUsd.trim().replace(",", "."),
      model_prices: outPrices,
    };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaved(false);
    setError(null);
    const body = validate();
    if (!body) return;

    setBusy(true);
    try {
      const updated = await unwrap(api.PUT("/admin/pricing", { body }));
      setSaved(true);
      onSaved(updated);
    } catch (failure) {
      if (failure instanceof ApiError && failure.fields.length > 0) {
        const mapped: Record<string, string> = {};
        for (const field of failure.fields) {
          if (field === "markup") mapped.markup = "Наценка должна быть не меньше 3.";
          if (field === "kzt_per_usd") mapped.kzt_per_usd = "Курс должен быть больше нуля.";
        }
        setFieldErrors((prev) => ({ ...prev, ...mapped }));
      }
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form noValidate onSubmit={submit} className="grid gap-5">
      {saved && <Notice kind="success">Настройки цен сохранены.</Notice>}
      <FormError error={error} />

      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="Наценка (множитель)"
          name="markup"
          type="number"
          step="0.001"
          min={3}
          value={markup}
          error={fieldErrors.markup}
          hint="Во сколько раз цена ответа для магазина выше себестоимости (минимум 3). Влияет на списания с баланса."
          onChange={(event) => {
            setMarkup(event.target.value);
            setFieldErrors((prev) => ({ ...prev, markup: "" }));
          }}
        />
        <TextField
          label="Курс тенге к доллару (₸ за $1)"
          name="kzt_per_usd"
          type="number"
          step="0.0001"
          min="0.0001"
          value={kztPerUsd}
          error={fieldErrors.kzt_per_usd}
          hint="Переводит себестоимость LLM в тенге при списаниях за ответы, в сводке сервиса и расчёте маржи."
          onChange={(event) => {
            setKztPerUsd(event.target.value);
            setFieldErrors((prev) => ({ ...prev, kzt_per_usd: "" }));
          }}
        />
      </div>

      <div>
        <h3 className="text-base font-semibold text-ink">Цены моделей ($ за 1 млн токенов)</h3>
        <p className="mt-1 text-sm text-steel">
          Влияют на расчёт себестоимости будущих ответов бота; кэшированные входные токены
          учитываются с коэффициентом 0,1. Прошлые сообщения не пересчитываются.
        </p>

        {models.length === 0 ? (
          <Empty title="Список моделей пуст" />
        ) : (
          <div className="mt-3 grid gap-3">
            {models.map((model) => (
              <div
                key={model}
                className="grid gap-3 rounded-lg border border-line bg-mist/40 p-4 sm:grid-cols-[minmax(0,1fr)_11rem_11rem] sm:items-start"
              >
                <div className="min-w-0 sm:pt-7">
                  <p className="font-medium break-all text-ink">{model}</p>
                </div>
                <TextField
                  label="Вход, $ / 1M"
                  type="number"
                  step="0.0001"
                  min={0}
                  value={modelPrices[model]?.input_per_m ?? ""}
                  error={fieldErrors[`${model}.input_per_m`]}
                  onChange={(event) => {
                    const value = event.target.value;
                    setModelPrices((prev) => ({
                      ...prev,
                      [model]: { ...prev[model], input_per_m: value },
                    }));
                    setFieldErrors((prev) => ({ ...prev, [`${model}.input_per_m`]: "" }));
                  }}
                />
                <TextField
                  label="Выход, $ / 1M"
                  type="number"
                  step="0.0001"
                  min={0}
                  value={modelPrices[model]?.output_per_m ?? ""}
                  error={fieldErrors[`${model}.output_per_m`]}
                  onChange={(event) => {
                    const value = event.target.value;
                    setModelPrices((prev) => ({
                      ...prev,
                      [model]: { ...prev[model], output_per_m: value },
                    }));
                    setFieldErrors((prev) => ({ ...prev, [`${model}.output_per_m`]: "" }));
                  }}
                />
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-wrap justify-end gap-2">
        <Button type="submit" loading={busy}>
          Сохранить цены
        </Button>
      </div>
    </form>
  );
}

export function PricingTab() {
  const { data, error, isLoading, mutate } = useSWR("/admin/pricing", () =>
    unwrap(api.GET("/admin/pricing")),
  );

  return (
    <Section
      title="Тарификация и себестоимость"
      description="Общие настройки стоимости ответов для всех магазинов, если у магазина не заданы отдельные."
    >
      {isLoading && <Loading label="Загружаем настройки цен" />}
      {error && <LoadError error={error} retry={() => void mutate()} />}
      {data && <PricingForm initial={data} onSaved={(updated) => void mutate(updated, false)} />}
    </Section>
  );
}
