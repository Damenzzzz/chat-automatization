"use client";

import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";

import { AppointmentEditor, type Draft } from "@/components/schedule/appointment-editor";
import { DayGrid, DayLine, WeekView, visibleStaff } from "@/components/schedule/calendar";
import {
  addDays,
  daySummary,
  dayTitle,
  longDayTitle,
  plural,
  spanText,
  weekOf,
  type Appointment,
} from "@/components/schedule/layout";
import { RulesForm, StaffSection } from "@/components/schedule/settings";
import { useSession } from "@/components/shell/session";
import { Button, buttonVariants } from "@/components/ui/button";
import { control } from "@/components/ui/field";
import { confirmLeave } from "@/components/ui/form-footer";
import { MissingRecord } from "@/components/ui/missing-record";
import { Notice } from "@/components/ui/notice";
import { Empty, LoadError, Loading, Page, PageHeader } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { isMissing, looksLikeId, withParam } from "@/lib/record-param";
import { cn } from "@/lib/utils";

function localToday(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

/** День из адреса; опечатка в ссылке открывает сегодняшний. */
function readDay(value: string | null, today: string): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return today;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value) ? value : today;
}

function Tabs({ tab, onChange }: { tab: string; onChange: (next: string) => void }) {
  const items = [
    ["calendar", "Расписание"],
    ["settings", "Мастера и правила"],
  ];
  return (
    <nav aria-label="Разделы записи" className="mb-6 flex gap-1">
      {items.map(([key, label]) => (
        <button
          key={key}
          type="button"
          aria-current={tab === key ? "page" : undefined}
          onClick={() => onChange(key)}
          className={cn(
            "min-h-11 rounded-md px-3 text-sm font-medium sm:min-h-9",
            tab === key ? "bg-ink text-paper" : "text-ink hover:bg-haze",
          )}
        >
          {label}
        </button>
      ))}
    </nav>
  );
}

export function ScheduleView() {
  const router = useRouter();
  const params = useSearchParams();
  const { isOwner } = useSession();
  const tab = params.get("tab") === "settings" ? "settings" : "calendar";
  const mode = params.get("view") === "week" ? "week" : "day";
  const today = localToday();
  const day = readDay(params.get("day"), today);
  const days = mode === "week" ? weekOf(day) : [day];
  const first = days[0];
  const last = days[days.length - 1];

  const [draft, setDraft] = useState<Draft | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const linkedParam = params.get("id");
  const linked = looksLikeId(linkedParam) ? linkedParam : null;
  const customerParam = params.get("customer");
  const customerId = looksLikeId(customerParam) ? customerParam : null;

  const rules = useSWR("/booking/settings", () => unwrap(api.GET("/booking/settings")));
  const staff = useSWR("/booking/staff", () => unwrap(api.GET("/booking/staff")));
  const products = useSWR("/products?limit=100&schedule", () =>
    unwrap(api.GET("/products", { params: { query: { limit: 100 } } })),
  );
  const appointments = useSWR(
    tab === "calendar" ? `/booking/appointments?first=${first}&last=${last}` : null,
    () => unwrap(api.GET("/booking/appointments", { params: { query: { first, last } } })),
  );

  function go(next: Record<string, string | null>) {
    const query = new URLSearchParams(params.toString());
    for (const [key, value] of Object.entries(next)) {
      if (value === null) query.delete(key);
      else query.set(key, value);
    }
    router.replace(`/schedule?${query.toString()}`, { scroll: false });
  }

  const people = staff.data ?? [];
  const items = appointments.data ?? [];
  const catalog = products.data?.items ?? [];
  const step = mode === "week" ? 7 : 1;
  const fromList = linked ? items.find((item) => item.id === linked) : undefined;
  const lookup = useSWR(
    linked && appointments.data && !fromList ? `/booking/appointments/${linked}` : null,
    () =>
      unwrap(
        api.GET("/booking/appointments/{appointment_id}", {
          params: { path: { appointment_id: linked ?? "" } },
        }),
      ),
  );
  const customer = useSWR(customerId ? `/customers/${customerId}` : null, () =>
    unwrap(
      api.GET("/customers/{customer_id}", { params: { path: { customer_id: customerId ?? "" } } }),
    ),
  );
  const found = lookup.data;
  const missing =
    (linkedParam !== null && !linked) ||
    isMissing(lookup.error) ||
    (customerParam !== null && !customerId) ||
    isMissing(customer.error);

  useEffect(() => {
    if (!found || (found.day >= first && found.day <= last)) return;
    const query = withParam(withParam(params.toString(), "day", found.day), "tab", null);
    router.replace(`/schedule?${query}`, { scroll: false });
  }, [found, first, last, params, router]);

  const customerDraft: Draft | null =
    customer.data && people.length && !draft
      ? {
          staffId: people.find((p) => p.is_active)?.id ?? people[0].id,
          day,
          start: "10:00",
          customerId: customer.data.id,
          name: customer.data.name ?? "",
          phone: customer.data.phone ?? "",
        }
      : null;
  const activeDraft = draft ?? customerDraft;
  const editor = activeDraft ? { draft: activeDraft } : fromList ? { appointment: fromList } : null;

  function open(target: { appointment?: Appointment; draft?: Draft }, trigger?: HTMLElement) {
    opener.current = trigger ?? null;
    if (target.draft) {
      setDraft(target.draft);
      return;
    }
    setDraft(null);
    if (target.appointment && target.appointment.id !== linked) {
      const query = withParam(
        withParam(params.toString(), "customer", null),
        "id",
        target.appointment.id,
      );
      router.push(`/schedule?${query}`, { scroll: false });
    }
  }

  function clearLink() {
    if (linkedParam === null && customerParam === null) return;
    const query = withParam(withParam(params.toString(), "id", null), "customer", null);
    router.replace(query ? `/schedule?${query}` : "/schedule", { scroll: false });
  }

  function close() {
    setDraft(null);
    clearLink();
    requestAnimationFrame(() => opener.current?.focus());
  }

  const selectedId = editor?.appointment?.id;
  const summary = daySummary(people, items, day);

  function create(staffId: string, start: string, trigger: HTMLElement) {
    open({ draft: { staffId, day, start } }, trigger);
  }

  let body;
  if (staff.isLoading || rules.isLoading) {
    body = <Loading />;
  } else if (!staff.data || !rules.data) {
    body = (
      <LoadError
        error={staff.error ?? rules.error}
        retry={() => {
          void staff.mutate();
          void rules.mutate();
        }}
      />
    );
  } else if (tab === "settings") {
    body = (
      <>
        <RulesForm
          rules={rules.data}
          editable={isOwner}
          onSaved={(next) => void rules.mutate(next, { revalidate: false })}
        />
        <StaffSection
          staff={people}
          products={catalog}
          editable={isOwner}
          onChanged={() => void staff.mutate()}
        />
      </>
    );
  } else if (!people.length) {
    body = (
      <Empty
        title="Добавьте мастера"
        action={
          <Button onClick={() => go({ tab: "settings" })}>Перейти к мастерам и правилам</Button>
        }
      >
        Расписание строится по часам работы мастеров. Добавьте хотя бы одного — и здесь появятся
        записи.
      </Empty>
    );
  } else {
    body = (
      <>
        {!rules.data.enabled && (
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-[20px] bg-sun-soft px-5 py-4">
            <p className="max-w-xl text-sm">
              <span className="block font-semibold">Бот пока не записывает сам</span>
              Он собирает заявки на запись, а время вы подтверждаете вручную.
            </p>
            <Link href="/schedule?tab=settings" className={buttonVariants({ variant: "dark" })}>
              Включить запись
            </Link>
          </div>
        )}
        {products.data && !catalog.length && (
          <Notice className="mb-5">
            В каталоге нет услуг: бот не знает, сколько длится визит и сколько он стоит.{" "}
            <Link href="/products" className="font-medium underline underline-offset-2">
              Добавить услуги
            </Link>
          </Notice>
        )}
        {missing && (
          <div className="mb-5">
            <MissingRecord
              title={customerParam !== null ? "Такого покупателя нет" : "Такой записи нет"}
              onClose={clearLink}
            >
              {customerParam !== null
                ? "Возможно, ссылка неполная или ведёт в другой магазин. Создайте запись вручную."
                : "Её могли удалить, или ссылка ведёт в другой магазин. Найдите визит в расписании."}
            </MissingRecord>
          </div>
        )}
        <div className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div className="min-w-0">
            <h2 className="text-2xl sm:text-[2rem] sm:leading-10">
              {mode === "week" ? `${dayTitle(first)} — ${dayTitle(last)}` : longDayTitle(day)}
            </h2>
            {mode === "day" && !appointments.isLoading && !appointments.error && (
              <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2 text-steel">
                <span>
                  {day === today ? "Сегодня " : ""}
                  {summary.visits
                    ? `${summary.visits} ${plural(summary.visits, ["визит", "визита", "визитов"])}`
                    : "записей нет"}
                  {summary.freeMinutes > 0 && `, свободно ${spanText(summary.freeMinutes)}`}
                </span>
                {summary.pending.length > 0 && (
                  <button
                    type="button"
                    onClick={(event) =>
                      open({ appointment: summary.pending[0] }, event.currentTarget)
                    }
                    className="min-h-11 plush rounded-md bg-sun px-3 text-sm font-semibold text-ink sm:min-h-9"
                  >
                    Подтвердить: {summary.pending.length}
                  </button>
                )}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex">
              <Button
                variant="ghost"
                className="w-11 px-0"
                aria-label={mode === "week" ? "Предыдущая неделя" : "Предыдущий день"}
                onClick={() => go({ day: addDays(day, -step) })}
              >
                <ChevronLeft aria-hidden />
              </Button>
              <Button
                variant="ghost"
                className="w-11 px-0"
                aria-label={mode === "week" ? "Следующая неделя" : "Следующий день"}
                onClick={() => go({ day: addDays(day, step) })}
              >
                <ChevronRight aria-hidden />
              </Button>
            </div>
            {day !== today && (
              <Button variant="secondary" onClick={() => go({ day: null })}>
                Сегодня
              </Button>
            )}
            <input
              type="date"
              aria-label="Перейти к дате"
              className={cn(control, "min-h-11 w-[10rem] sm:min-h-10 sm:w-40")}
              value={day}
              onChange={(event) => event.target.value && go({ day: event.target.value })}
            />
            <div role="group" aria-label="Вид" className="flex rounded-md bg-paper p-1">
              {(
                [
                  ["day", "День"],
                  ["week", "Неделя"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={mode === key}
                  onClick={() => go({ view: key === "week" ? "week" : null })}
                  className={cn(
                    "min-h-11 rounded-[8px] px-2.5 text-sm font-medium sm:min-h-8 sm:px-3",
                    mode === key ? "bg-ink text-paper" : "hover:bg-haze",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div
          className={cn(
            "grid gap-4",
            editor && "lg:grid-cols-[minmax(0,1fr)_22rem] xl:grid-cols-[minmax(0,1fr)_24rem]",
          )}
        >
          <div className="min-w-0">
            {appointments.isLoading ? (
              <Loading label="Загружаем записи" />
            ) : !appointments.data ? (
              <LoadError error={appointments.error} retry={() => void appointments.mutate()} />
            ) : mode === "week" ? (
              <WeekView
                days={days}
                staff={people}
                appointments={items}
                selectedId={selectedId}
                onOpenDay={(next) => go({ day: next, view: null })}
                onOpen={(appointment, trigger) => open({ appointment }, trigger)}
              />
            ) : (
              <>
                <div className="max-md:hidden">
                  {visibleStaff(people, items).length ? (
                    <DayGrid
                      day={day}
                      staff={people}
                      appointments={items}
                      canCreate
                      selectedId={selectedId}
                      onOpen={(appointment, trigger) => open({ appointment }, trigger)}
                      onCreate={create}
                    />
                  ) : (
                    <Empty title="Все мастера сейчас не принимают">
                      Включите мастера во вкладке «Мастера и правила».
                    </Empty>
                  )}
                </div>
                <div className="md:hidden">
                  <DayLine
                    key={day}
                    day={day}
                    staff={people}
                    appointments={items}
                    selectedId={selectedId}
                    onOpen={(appointment, trigger) => open({ appointment }, trigger)}
                    onCreate={create}
                  />
                </div>
              </>
            )}
          </div>
          {editor && (
            <AppointmentEditor
              key={editor.appointment?.id ?? `new-${editor.draft?.customerId ?? ""}`}
              appointment={editor.appointment}
              draft={editor.draft}
              staff={people}
              products={catalog}
              onClose={close}
              onSaved={() => {
                close();
                void appointments.mutate();
              }}
            />
          )}
        </div>
      </>
    );
  }

  return (
    <Page className="max-w-7xl">
      <PageHeader
        title="Запись"
        actions={
          tab === "calendar" && people.length > 0 ? (
            <Button
              onClick={(event) =>
                open(
                  {
                    draft: {
                      staffId: people.find((p) => p.is_active)?.id ?? people[0].id,
                      day,
                      start: "10:00",
                    },
                  },
                  event.currentTarget,
                )
              }
            >
              <Plus aria-hidden />
              Новая запись
            </Button>
          ) : undefined
        }
      >
        Бот видит свободное время мастеров и записывает клиентов сам.
      </PageHeader>
      <Tabs
        tab={tab}
        onChange={(next) => confirmLeave() && go({ tab: next === "settings" ? "settings" : null })}
      />
      {body}
    </Page>
  );
}
