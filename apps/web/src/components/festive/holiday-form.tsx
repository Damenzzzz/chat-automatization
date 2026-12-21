"use client";

import { useState, type FormEvent } from "react";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { control, TextArea } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { FormError } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { cn } from "@/lib/utils";

import {
  dayLabel,
  holidayDays,
  holidayText,
  holidayTitle,
  hoursError,
  type DayMode,
  type HolidayDay,
} from "./holiday-hours";
import { comingYear } from "./season";

const MODES: { value: DayMode; label: string }[] = [
  { value: "usual", label: "Как обычно" },
  { value: "closed", label: "Не работаем" },
  { value: "hours", label: "Свои часы" },
];

function DayRow({
  day,
  error,
  onChange,
}: {
  day: HolidayDay;
  error: string | null;
  onChange: (patch: Partial<HolidayDay>) => void;
}) {
  const name = dayLabel(day.date);
  return (
    <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
      <legend className="sr-only">{name}</legend>
      <p aria-hidden className="w-full text-sm font-medium sm:w-56">
        {name}
      </p>
      <div className="flex rounded-md bg-mist p-1">
        {MODES.map((mode) => (
          <label
            key={mode.value}
            className="flex min-h-10 items-center rounded-sm px-3 text-sm has-checked:bg-paper has-checked:font-medium has-focus-visible:outline-2 has-focus-visible:outline-ink sm:min-h-8"
          >
            <input
              type="radio"
              name={day.date}
              value={mode.value}
              checked={day.mode === mode.value}
              onChange={() => onChange({ mode: mode.value })}
              className="sr-only"
            />
            {mode.label}
          </label>
        ))}
      </div>
      {day.mode === "hours" && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <input
            type="time"
            aria-label={`${name}: начало`}
            value={day.from}
            aria-invalid={error ? true : undefined}
            onChange={(event) => onChange({ from: event.target.value })}
            className={cn(control, "min-h-11 w-36 sm:min-h-10")}
          />
          до
          <input
            type="time"
            aria-label={`${name}: конец`}
            value={day.to}
            aria-invalid={error ? true : undefined}
            onChange={(event) => onChange({ to: event.target.value })}
            className={cn(control, "min-h-11 w-36 sm:min-h-10")}
          />
        </div>
      )}
      {error && <p className="w-full text-xs font-medium text-alert">{error}</p>}
    </fieldset>
  );
}

/** Праздничный график одной формой: сохраняется обычной статьёй базы знаний. */
export function HolidayForm({ onDone }: { onDone: () => void }) {
  const year = comingYear(new Date());
  const title = holidayTitle(year);
  const [days, setDays] = useState(() => holidayDays(year));
  const [note, setNote] = useState("");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const existing = useSWR(`/kb?holiday=${year}`, async () => {
    const page = await unwrap(api.GET("/kb", { params: { query: { q: title, limit: 5 } } }));
    return page.items.find((item) => item.title === title) ?? null;
  });
  if (existing.data === undefined) return null;
  const article = existing.data;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setChecked(true);
    if (days.some(hoursError)) return;
    setBusy(true);
    setError(null);
    const text = holidayText(year, days, note);
    try {
      await unwrap(
        article
          ? api.PATCH("/kb/{chunk_id}", {
              params: { path: { chunk_id: article.id } },
              body: { title, text },
            })
          : api.POST("/kb", { body: { title, text } }),
      );
      setOpen(false);
      void existing.mutate();
      onDone();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="holiday-title" className="mb-4 panel p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="max-w-xl">
          <h2 id="holiday-title" className="text-lg">
            {article ? "Бот знает праздничный график" : "Как работаете в праздники?"}
          </h2>
          <p className="mt-1 text-sm text-steel">
            {article
              ? "На вопрос «31 декабря работаете?» он ответит по нему."
              : "Отметьте дни, и бот сам ответит на вопрос «31 декабря работаете?»."}
          </p>
        </div>
        <Button
          variant={article || open ? "secondary" : "primary"}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Скрыть" : article ? "Изменить" : "Заполнить график"}
        </Button>
      </div>
      {open && (
        <form onSubmit={(event) => void submit(event)} className="mt-4">
          {article && (
            <Notice kind="info" className="mb-2">
              Новый график заменит прежний целиком.
            </Notice>
          )}
          <div className="divide-y divide-line border-y border-line">
            {days.map((day, index) => (
              <DayRow
                key={day.date}
                day={day}
                error={checked ? hoursError(day) : null}
                onChange={(patch) =>
                  setDays(days.map((item, at) => (at === index ? { ...item, ...patch } : item)))
                }
              />
            ))}
          </div>
          <TextArea
            label="Что ещё сказать покупателям"
            optional
            rows={2}
            maxLength={500}
            placeholder="Последняя доставка 31 декабря в 15:00"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            className="mt-4 max-w-2xl"
          />
          <div className="mt-4 flex flex-col items-start gap-3">
            <FormError error={error} />
            <Button type="submit" loading={busy}>
              Сохранить график
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
