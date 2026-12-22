"use client";

import { Trash2 } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { focusFirstError, TextField } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { FormError } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

import { dayError, toDrafts, toHours, type DayDraft } from "./hours";
import { WEEKDAY_NAMES, type Staff } from "./layout";

type Product = Schemas["CatalogProduct"];

function DayRow({
  index,
  day,
  error,
  disabled,
  onChange,
}: {
  index: number;
  day: DayDraft;
  error: string | null;
  disabled: boolean;
  onChange: (next: DayDraft) => void;
}) {
  const name = WEEKDAY_NAMES[index];
  const time = (key: keyof DayDraft, label: string) => (
    <TextField
      label={label}
      type="time"
      step={300}
      value={day[key] as string}
      disabled={disabled}
      error={key === "start" ? error : undefined}
      onChange={(event) => onChange({ ...day, [key]: event.target.value })}
    />
  );
  return (
    <fieldset className="border-b border-line pb-3 last:border-0">
      <legend className="sr-only">{name}</legend>
      <label className="flex min-h-11 items-center gap-2 text-sm font-medium sm:min-h-9">
        <input
          type="checkbox"
          className="size-4"
          checked={day.on}
          disabled={disabled}
          onChange={(event) => onChange({ ...day, on: event.target.checked })}
        />
        {name}
        {!day.on && <span className="font-normal text-steel">выходной</span>}
      </label>
      {day.on && (
        <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {time("start", "С")}
          {time("end", "До")}
          {time("breakStart", "Перерыв с")}
          {time("breakEnd", "Перерыв до")}
        </div>
      )}
    </fieldset>
  );
}

export function StaffEditor({
  person,
  products,
  onClose,
  onSaved,
}: {
  person?: Staff;
  products: Product[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(person?.name ?? "");
  const [active, setActive] = useState(person?.is_active ?? true);
  const [days, setDays] = useState<DayDraft[]>(() => {
    const drafts = toDrafts(person?.hours ?? []);
    return person ? drafts : drafts.map((day, i) => ({ ...day, on: i < 5 }));
  });
  const [services, setServices] = useState<string[]>(person?.product_ids ?? []);
  const [errors, setErrors] = useState<{ name?: string; days?: (string | null)[] }>({});
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const dayErrors = days.map(dayError);
    const next = {
      name: name.trim() ? undefined : "Укажите имя мастера.",
      days: dayErrors,
    };
    setErrors(next);
    if (next.name || dayErrors.some(Boolean)) {
      if (form.current) focusFirstError(form.current);
      return;
    }
    const body = {
      name: name.trim(),
      is_active: active,
      position: person?.position ?? 0,
      product_ids: services,
      hours: toHours(days),
    };
    setBusy(true);
    setError(null);
    try {
      await unwrap(
        person
          ? api.PUT("/booking/staff/{staff_id}", {
              params: { path: { staff_id: person.id } },
              body,
            })
          : api.POST("/booking/staff", { body }),
      );
      onSaved();
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  }

  return (
    <Modal title={person ? person.name : "Новый мастер"} busy={busy} onClose={onClose}>
      <form ref={form} noValidate onSubmit={(e) => void save(e)} className="flex flex-col gap-4">
        <TextField
          label="Имя"
          required
          maxLength={100}
          value={name}
          error={errors.name}
          disabled={busy}
          onChange={(event) => setName(event.target.value)}
        />
        <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
          <input
            type="checkbox"
            className="size-4"
            checked={active}
            disabled={busy}
            onChange={(event) => setActive(event.target.checked)}
          />
          Принимает клиентов
        </label>
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 text-sm font-medium">Часы работы</legend>
          {days.map((day, index) => (
            <DayRow
              key={index}
              index={index}
              day={day}
              error={errors.days?.[index] ?? null}
              disabled={busy}
              onChange={(nextDay) =>
                setDays((current) => current.map((item, i) => (i === index ? nextDay : item)))
              }
            />
          ))}
        </fieldset>
        {products.length > 0 && (
          <fieldset>
            <legend className="text-sm font-medium">Услуги</legend>
            <p className="mb-2 text-xs text-steel">Ничего не выбрано — мастер делает все услуги.</p>
            <div className="flex max-h-48 flex-col overflow-y-auto">
              {products.map((item) => (
                <label
                  key={item.id}
                  className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9"
                >
                  <input
                    type="checkbox"
                    className="size-4"
                    disabled={busy}
                    checked={services.includes(item.id)}
                    onChange={(event) =>
                      setServices((current) =>
                        event.target.checked
                          ? [...current, item.id]
                          : current.filter((id) => id !== item.id),
                      )
                    }
                  />
                  <span className="truncate">{item.name}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <FormError error={error} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" loading={busy}>
            {person ? "Сохранить" : "Добавить мастера"}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Отмена
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function DaysOff({
  person,
  editable,
  onChanged,
}: {
  person: Staff;
  editable: boolean;
  onChanged: () => void;
}) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onChanged();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!from) return;
    void act(async () => {
      await unwrap(
        api.POST("/booking/staff/{staff_id}/exceptions", {
          params: { path: { staff_id: person.id } },
          body: { day_from: from, day_to: to && to >= from ? to : from, note: note.trim() || null },
        }),
      );
      setFrom("");
      setTo("");
      setNote("");
    });
  }

  return (
    <div className="mt-3">
      {person.exceptions.length > 0 && (
        <ul className="mb-2 flex flex-col gap-1 text-sm">
          {person.exceptions.map((off) => (
            <li key={off.id} className="flex items-center justify-between gap-2">
              <span>
                {off.day_from === off.day_to ? off.day_from : `${off.day_from} — ${off.day_to}`}
                {off.start && off.end ? `, ${off.start.slice(0, 5)}–${off.end.slice(0, 5)}` : ""}
                {off.note ? ` · ${off.note}` : ""}
              </span>
              {editable && (
                <Button
                  variant="ghost"
                  className="w-11 px-0"
                  aria-label={`Убрать выходной ${off.day_from}`}
                  disabled={busy}
                  onClick={() =>
                    void act(() =>
                      unwrap(
                        api.DELETE("/booking/exceptions/{exception_id}", {
                          params: { path: { exception_id: off.id } },
                        }),
                      ),
                    )
                  }
                >
                  <Trash2 aria-hidden />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {editable && (
        <form onSubmit={add} className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_1.5fr_auto]">
          <TextField
            label="Выходной с"
            type="date"
            value={from}
            disabled={busy}
            onChange={(event) => setFrom(event.target.value)}
          />
          <TextField
            label="по"
            type="date"
            optional
            value={to}
            disabled={busy}
            onChange={(event) => setTo(event.target.value)}
          />
          <TextField
            label="Причина"
            optional
            maxLength={200}
            value={note}
            disabled={busy}
            onChange={(event) => setNote(event.target.value)}
          />
          <Button type="submit" variant="secondary" disabled={busy || !from}>
            Добавить
          </Button>
        </form>
      )}
      <FormError error={error} />
    </div>
  );
}
