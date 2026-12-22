"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { SelectField, TextArea, TextField } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { FormError } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

import {
  ACTIVE,
  STATUS_LABELS,
  dayTitle,
  type Appointment,
  type Staff,
  type Status,
} from "./layout";

type Product = Schemas["CatalogProduct"];

export type Draft = { staffId: string; day: string; start: string };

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
    name: appointment?.customer_name ?? "",
    phone: appointment?.customer_phone ?? "",
    note: appointment?.note ?? "",
  });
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
  return (
    <Modal
      title={appointment ? (appointment.service_name ?? "Запись") : "Новая запись"}
      busy={busy}
      onClose={onClose}
    >
      <form noValidate onSubmit={save} className="flex flex-col gap-4">
        {appointment && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-steel">Когда</dt>
            <dd>
              {dayTitle(appointment.day)}, {appointment.start}–{appointment.end}
            </dd>
            <dt className="text-steel">Мастер</dt>
            <dd>{staff.find((item) => item.id === appointment.staff_id)?.name ?? "—"}</dd>
            <dt className="text-steel">Клиент</dt>
            <dd className="wrap-anywhere">
              {[appointment.customer_name, appointment.customer_phone].filter(Boolean).join(", ") ||
                "не указан"}
            </dd>
            <dt className="text-steel">Статус</dt>
            <dd>
              {STATUS_LABELS[appointment.status]}
              {appointment.created_by === "bot" ? " · записал бот" : ""}
            </dd>
          </dl>
        )}
        {appointment?.conversation_id && (
          <Link
            href={`/dialogs?id=${appointment.conversation_id}`}
            className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-2 sm:min-h-9"
          >
            Открыть диалог с клиентом
          </Link>
        )}
        {moving && (
          <div className="grid gap-4 sm:grid-cols-2">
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
          <Button type="submit" loading={busy}>
            {appointment ? (moving ? "Сохранить перенос" : "Сохранить") : "Записать"}
          </Button>
          {appointment && !moving && active && (
            <Button variant="secondary" disabled={busy} onClick={() => setMoving(true)}>
              Перенести
            </Button>
          )}
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Закрыть
          </Button>
        </div>
        {appointment && (
          <div className="flex flex-wrap gap-2 border-t border-line pt-4">
            {appointment.status === "pending" && (
              <Button variant="secondary" disabled={busy} onClick={() => mark("booked")}>
                Подтвердить
              </Button>
            )}
            {appointment.status !== "done" && (
              <Button variant="secondary" disabled={busy} onClick={() => mark("done")}>
                Пришёл
              </Button>
            )}
            {appointment.status !== "no_show" && (
              <Button variant="secondary" disabled={busy} onClick={() => mark("no_show")}>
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
    </Modal>
  );
}
