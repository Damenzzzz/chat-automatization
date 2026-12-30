"use client";

import { Bot, MessageCircle, Phone, ShoppingBag, UserRound } from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { SelectField, TextArea, TextField } from "@/components/ui/field";
import { FormError } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { cn } from "@/lib/utils";

import {
  ACTIVE,
  STATUS_LABELS,
  STATUS_TONE,
  longDayTitle,
  type Appointment,
  type Staff,
  type Status,
} from "./layout";
import { SidePanel } from "./side-panel";

type Product = Schemas["CatalogProduct"];

export type Draft = {
  staffId: string;
  day: string;
  start: string;
  customerId?: string;
  name?: string;
  phone?: string;
};

export function AppointmentEditor({
  appointment,
  draft,
  staff,
  products,
  onClose,
  onSaved,
}: {
  appointment?: Appointment;
  /** Новая запись: мастер, день и время, с которых открыли окно. */
  draft?: Draft;
  staff: Staff[];
  products: Product[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [moving, setMoving] = useState(!appointment);
  const [form, setForm] = useState({
    staffId: appointment?.staff_id ?? draft?.staffId ?? staff[0]?.id ?? "",
    day: appointment?.day ?? draft?.day ?? "",
    start: appointment?.start ?? draft?.start ?? "10:00",
    productId: appointment?.product_id ?? "",
    duration: "",
    name: appointment?.customer_name ?? draft?.name ?? "",
    phone: appointment?.customer_phone ?? draft?.phone ?? "",
    note: appointment?.note ?? "",
  });
  const slot = draft ? `${draft.staffId} ${draft.day} ${draft.start}` : null;
  const [taken, setTaken] = useState(slot);
  if (draft && slot !== taken) {
    // Выбрали другое окно в сетке: переносим время, набранное про клиента оставляем.
    setTaken(slot);
    const { staffId, day, start } = draft;
    setForm((current) => ({ ...current, staffId, day, start }));
  }
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const person = staff.find((item) => item.id === form.staffId);
  const offered = products.filter(
    (item) => !person?.product_ids.length || person.product_ids.includes(item.id),
  );

  function set(name: keyof typeof form, value: string) {
    setForm((current) => ({ ...current, [name]: value }));
  }

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onSaved();
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const duration = Number(form.duration);
    if (!appointment) {
      void run(() =>
        unwrap(
          api.POST("/booking/appointments", {
            body: {
              staff_id: form.staffId,
              day: form.day,
              start: form.start,
              product_id: form.productId || null,
              duration_min: form.duration && duration >= 5 ? duration : null,
              customer_name: form.name.trim() || null,
              customer_phone: form.phone.trim() || null,
              note: form.note.trim() || null,
              customer_id: draft?.customerId ?? null,
            },
          }),
        ),
      );
      return;
    }
    void run(() =>
      unwrap(
        api.PATCH("/booking/appointments/{appointment_id}", {
          params: { path: { appointment_id: appointment.id } },
          body: {
            ...(moving && { staff_id: form.staffId, day: form.day, start: form.start }),
            note: form.note.trim() || null,
          },
        }),
      ),
    );
  }

  function mark(status: Status) {
    if (!appointment) return;
    void run(() =>
      unwrap(
        api.PATCH("/booking/appointments/{appointment_id}", {
          params: { path: { appointment_id: appointment.id } },
          body: { status },
        }),
      ),
    );
  }

  const active = appointment ? ACTIVE.includes(appointment.status) : true;
  const master = staff.find((item) => item.id === appointment?.staff_id)?.name;
  const primary =
    appointment?.status === "pending"
      ? { label: "Подтвердить запись", status: "booked" as Status }
      : appointment?.status === "booked"
        ? { label: "Клиент пришёл", status: "done" as Status }
        : null;

  return (
    <SidePanel
      title={appointment ? (appointment.service_name ?? "Запись") : "Новая запись"}
      busy={busy}
      onClose={onClose}
    >
      <form noValidate onSubmit={save} className="flex flex-col gap-5">
        {appointment && (
          <div>
            <p className="text-2xl font-semibold tnum">
              {appointment.start}–{appointment.end}
            </p>
            <p className="text-steel">
              {longDayTitle(appointment.day)}
              {master ? `, мастер ${master}` : ""}
            </p>
            <p
              className={cn(
                "mt-3 inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm font-medium",
                STATUS_TONE[appointment.status],
              )}
            >
              {appointment.created_by === "bot" && <Bot className="size-4" aria-hidden />}
              {STATUS_LABELS[appointment.status]}
              {appointment.created_by === "bot" ? ", записал бот" : ""}
            </p>
          </div>
        )}
        {appointment && (
          <div className="flex flex-col divide-y divide-line border-y border-line text-sm">
            <p className="py-2.5 wrap-anywhere">
              <span className="block text-steel">Клиент</span>
              {appointment.customer_name || "имя не указано"}
            </p>
            {appointment.customer_phone && (
              <a
                href={`tel:${appointment.customer_phone}`}
                className="flex min-h-11 items-center gap-2 py-2 font-medium text-sky-deep tnum"
              >
                <Phone className="size-4" aria-hidden />
                {appointment.customer_phone}
              </a>
            )}
            {appointment.customer_id && (
              <Link
                href={`/customers?id=${appointment.customer_id}`}
                className="flex min-h-11 items-center gap-2 py-2 font-medium text-sky-deep"
              >
                <UserRound className="size-4" aria-hidden />
                Карточка покупателя
              </Link>
            )}
            {appointment.conversation_id && (
              <Link
                href={`/dialogs?id=${appointment.conversation_id}`}
                className="flex min-h-11 items-center gap-2 py-2 font-medium text-sky-deep"
              >
                <MessageCircle className="size-4" aria-hidden />
                Открыть диалог с клиентом
              </Link>
            )}
            {appointment.lead_id && (
              <Link
                href={`/leads?id=${appointment.lead_id}`}
                className="flex min-h-11 items-center gap-2 py-2 font-medium text-sky-deep"
              >
                <ShoppingBag className="size-4" aria-hidden />
                Заявка по этому визиту
              </Link>
            )}
          </div>
        )}
        {appointment && primary && !moving && (
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => mark(primary.status)}>
              {primary.label}
            </Button>
            {appointment.status === "booked" && (
              <Button variant="secondary" disabled={busy} onClick={() => mark("no_show")}>
                Не пришёл
              </Button>
            )}
          </div>
        )}
        {moving && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
            <SelectField
              label="Мастер"
              value={form.staffId}
              onChange={(event) => set("staffId", event.target.value)}
              disabled={busy}
            >
              {staff
                .filter((item) => item.is_active || item.id === form.staffId)
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
            </SelectField>
            {!appointment && (
              <SelectField
                label="Услуга"
                optional
                value={form.productId}
                onChange={(event) => set("productId", event.target.value)}
                disabled={busy}
              >
                <option value="">Без услуги</option>
                {offered.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </SelectField>
            )}
            <TextField
              label="День"
              type="date"
              required
              value={form.day}
              onChange={(event) => set("day", event.target.value)}
              disabled={busy}
            />
            <TextField
              label="Время"
              type="time"
              step={300}
              required
              value={form.start}
              onChange={(event) => set("start", event.target.value)}
              disabled={busy}
            />
            {!appointment && (
              <>
                <TextField
                  label="Длительность"
                  unit="мин"
                  optional
                  inputMode="numeric"
                  hint="Пусто — как у услуги."
                  value={form.duration}
                  onChange={(event) => set("duration", event.target.value.replace(/\D/g, ""))}
                  disabled={busy}
                />
                <TextField
                  label="Имя клиента"
                  optional
                  maxLength={200}
                  value={form.name}
                  onChange={(event) => set("name", event.target.value)}
                  disabled={busy}
                />
                <TextField
                  label="Телефон"
                  optional
                  type="tel"
                  maxLength={32}
                  value={form.phone}
                  onChange={(event) => set("phone", event.target.value)}
                  disabled={busy}
                />
              </>
            )}
          </div>
        )}
        <TextArea
          label="Заметка"
          optional
          rows={2}
          maxLength={1000}
          value={form.note}
          onChange={(event) => set("note", event.target.value)}
          disabled={busy}
        />
        <FormError error={error} />
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            variant={appointment && !moving ? "secondary" : "primary"}
            loading={busy}
          >
            {appointment ? (moving ? "Сохранить перенос" : "Сохранить заметку") : "Записать"}
          </Button>
          {appointment && !moving && active && (
            <Button variant="secondary" disabled={busy} onClick={() => setMoving(true)}>
              Перенести
            </Button>
          )}
          {moving && appointment && (
            <Button variant="ghost" disabled={busy} onClick={() => setMoving(false)}>
              Не переносить
            </Button>
          )}
        </div>
        {appointment && (
          <div className="flex flex-wrap gap-2 border-t border-line pt-4">
            {appointment.status !== "done" && appointment.status !== "booked" && (
              <Button variant="ghost" disabled={busy} onClick={() => mark("done")}>
                Пришёл
              </Button>
            )}
            {appointment.status !== "no_show" && appointment.status !== "booked" && (
              <Button variant="ghost" disabled={busy} onClick={() => mark("no_show")}>
                Не пришёл
              </Button>
            )}
            {active ? (
              <Button variant="danger" disabled={busy} onClick={() => mark("cancelled")}>
                Отменить запись
              </Button>
            ) : (
              <Button variant="secondary" disabled={busy} onClick={() => mark("booked")}>
                Вернуть запись
              </Button>
            )}
          </div>
        )}
      </form>
    </SidePanel>
  );
}
