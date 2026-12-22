"use client";

import { useRef, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { FormFooter } from "@/components/ui/form-footer";
import { Notice } from "@/components/ui/notice";
import { Empty, FormError, Section } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

import { hoursSummary } from "./hours";
import { WEEKDAYS, type Staff } from "./layout";
import { DaysOff, StaffEditor } from "./staff-editor";

type Rules = Schemas["RulesOut"];
type Product = Schemas["CatalogProduct"];

const NUMBERS = [
  [
    "step_min",
    "Шаг сетки",
    "мин",
    "Через сколько минут бот предлагает время: 10:00, 10:30…",
    5,
    240,
  ],
  ["lead_min", "Запас до записи", "мин", "Раньше этого бот не запишет на сегодня.", 0, 10080],
  [
    "horizon_days",
    "Записывать вперёд",
    "дн.",
    "На сколько дней бот видит свободное время.",
    1,
    120,
  ],
  ["buffer_min", "Перерыв между записями", "мин", "Время на уборку и подготовку.", 0, 240],
  [
    "default_duration_min",
    "Длительность по умолчанию",
    "мин",
    "Если у услуги не указана.",
    5,
    1440,
  ],
] as const;
type NumberKey = (typeof NUMBERS)[number][0];

function draftOf(rules: Rules) {
  return {
    enabled: rules.enabled,
    auto_confirm: rules.auto_confirm,
    ...(Object.fromEntries(NUMBERS.map(([key]) => [key, String(rules[key])])) as Record<
      NumberKey,
      string
    >),
  };
}

export function RulesForm({
  rules,
  editable,
  onSaved,
}: {
  rules: Rules;
  editable: boolean;
  onSaved: (next: Rules) => void;
}) {
  const [saved, setSaved] = useState(() => draftOf(rules));
  const [draft, setDraft] = useState(saved);
  const [errors, setErrors] = useState<Partial<Record<NumberKey, string>>>({});
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const invalid: Partial<Record<NumberKey, string>> = {};
    for (const [key, , , , min, max] of NUMBERS) {
      const value = Number(draft[key]);
      if (!draft[key] || !Number.isInteger(value) || value < min || value > max) {
        invalid[key] = `Укажите число от ${min} до ${max}.`;
      }
    }
    setErrors(invalid);
    if (Object.keys(invalid).length) return;
    setBusy(true);
    setError(null);
    try {
      const next = await unwrap(
        api.PUT("/booking/settings", {
          body: {
            enabled: draft.enabled,
            auto_confirm: draft.auto_confirm,
            ...(Object.fromEntries(NUMBERS.map(([key]) => [key, Number(draft[key])])) as Record<
              NumberKey,
              number
            >),
          },
        }),
      );
      const fresh = draftOf(next);
      setSaved(fresh);
      setDraft(fresh);
      setDone(true);
      onSaved(next);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  const check = (key: "enabled" | "auto_confirm", label: string, hint: string) => (
    <label className="flex min-h-11 items-start gap-2 text-sm sm:min-h-9">
      <input
        type="checkbox"
        className="mt-0.5 size-4"
        checked={draft[key]}
        disabled={!editable || busy}
        onChange={(event) => {
          setDone(false);
          setDraft((current) => ({ ...current, [key]: event.target.checked }));
        }}
      />
      <span>
        <span className="font-medium">{label}</span>
        <span className="block text-steel">{hint}</span>
      </span>
    </label>
  );

  return (
    <Section
      title="Правила записи"
      description="Бот предлагает только свободное время мастеров и записывает по этим правилам."
    >
      <form ref={form} noValidate onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
        {check(
          "enabled",
          "Бот записывает клиентов сам",
          "Выключено — бот собирает заявку, время подтверждает менеджер.",
        )}
        {check(
          "auto_confirm",
          "Подтверждать запись сразу",
          "Выключено — запись ждёт, пока её подтвердит администратор.",
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          {NUMBERS.map(([key, label, unit, hint]) => (
            <TextField
              key={key}
              label={label}
              unit={unit}
              hint={hint}
              inputMode="numeric"
              value={draft[key]}
              error={errors[key]}
              disabled={!editable || busy}
              onChange={(event) => {
                setDone(false);
                setDraft((current) => ({
                  ...current,
                  [key]: event.target.value.replace(/\D/g, ""),
                }));
              }}
            />
          ))}
        </div>
        <p className="text-xs text-steel">Время — по поясу магазина: {rules.timezone}.</p>
        <FormError error={error} />
        {editable && (
          <FormFooter dirty={dirty} busy={busy} saved={done} onReset={() => setDraft(saved)} />
        )}
      </form>
    </Section>
  );
}

export function StaffSection({
  staff,
  products,
  editable,
  onChanged,
}: {
  staff: Staff[];
  products: Product[];
  editable: boolean;
  onChanged: () => void;
}) {
  const [editor, setEditor] = useState<Staff | "new" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const opener = useRef<HTMLElement | null>(null);

  function open(target: Staff | "new", trigger: HTMLElement) {
    opener.current = trigger;
    setEditor(target);
  }

  function close() {
    setEditor(null);
    requestAnimationFrame(() => opener.current?.focus());
  }

  async function remove(person: Staff) {
    setError(null);
    try {
      await unwrap(
        api.DELETE("/booking/staff/{staff_id}", { params: { path: { staff_id: person.id } } }),
      );
      onChanged();
    } catch (failure) {
      setError(failure);
    }
  }

  return (
    <Section
      title="Мастера"
      description="У каждого свой график, выходные и услуги."
      actions={
        editable && staff.length > 0 ? (
          <Button variant="secondary" onClick={(event) => open("new", event.currentTarget)}>
            Добавить мастера
          </Button>
        ) : undefined
      }
    >
      {staff.length === 0 ? (
        <Empty
          title="Добавьте мастера"
          action={
            editable ? (
              <Button onClick={(event) => open("new", event.currentTarget)}>
                Добавить мастера
              </Button>
            ) : undefined
          }
        >
          Укажите, кто принимает клиентов и в какие часы. По этому графику бот найдёт свободное
          время.
        </Empty>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {staff.map((person) => (
            <li key={person.id} className="py-3 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium">
                    {person.name}
                    {!person.is_active && (
                      <span className="font-normal text-steel"> · не принимает</span>
                    )}
                  </p>
                  <p className="text-sm text-steel">{hoursSummary(person.hours, WEEKDAYS)}</p>
                  <p className="text-sm text-steel">
                    {person.product_ids.length
                      ? `Услуг: ${person.product_ids.length}`
                      : "Все услуги"}
                  </p>
                </div>
                {editable && (
                  <div className="flex gap-2">
                    <Button
                      variant="secondary"
                      onClick={(event) => open(person, event.currentTarget)}
                    >
                      Изменить
                    </Button>
                    <Button variant="ghost" onClick={() => void remove(person)}>
                      Удалить
                    </Button>
                  </div>
                )}
              </div>
              <DaysOff person={person} editable={editable} onChanged={onChanged} />
            </li>
          ))}
        </ul>
      )}
      <FormError error={error} />
      {!editable && <Notice className="mt-3">Мастеров и правила меняет владелец магазина.</Notice>}
      {editor && (
        <StaffEditor
          person={editor === "new" ? undefined : editor}
          products={products}
          onClose={close}
          onSaved={() => {
            close();
            onChanged();
          }}
        />
      )}
    </Section>
  );
}
