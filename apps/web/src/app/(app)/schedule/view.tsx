"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useRef, useState } from "react";
import useSWR from "swr";

import { AppointmentEditor, type Draft } from "@/components/schedule/appointment-editor";
import { Agenda, DayGrid, WeekView, visibleStaff } from "@/components/schedule/calendar";
import { addDays, dayTitle, weekOf, type Appointment } from "@/components/schedule/layout";
import { RulesForm, StaffSection } from "@/components/schedule/settings";
import { useSession } from "@/components/shell/session";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { Empty, LoadError, Loading, Page, PageHeader } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { cn } from "@/lib/utils";

function localToday(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

function Tabs({ tab, onChange }: { tab: string; onChange: (next: string) => void }) {
  const items = [
    ["calendar", "Расписание"],
    ["settings", "Мастера и правила"],
  ];
  return (
    <nav aria-label="Разделы записи" className="mb-4 flex gap-1 border-b border-line">
      {items.map(([key, label]) => (
        <button
          key={key}
          type="button"
          aria-current={tab === key ? "page" : undefined}
          onClick={() => onChange(key)}
          className={cn(
            "-mb-px min-h-11 border-b-2 px-3 text-sm font-medium sm:min-h-10",
            tab === key ? "border-ink text-ink" : "border-transparent text-steel hover:text-ink",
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
  const day = params.get("day") || localToday();
  const days = mode === "week" ? weekOf(day) : [day];
  const first = days[0];
  const last = days[days.length - 1];

  const [editor, setEditor] = useState<{ appointment?: Appointment; draft?: Draft } | null>(null);
  const opener = useRef<HTMLElement | null>(null);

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

  function open(target: { appointment?: Appointment; draft?: Draft }, trigger?: HTMLElement) {
    opener.current = trigger ?? null;
    setEditor(target);
  }

  function close() {
    setEditor(null);
    requestAnimationFrame(() => opener.current?.focus());
  }

  const people = staff.data ?? [];
  const items = appointments.data ?? [];
  const catalog = products.data?.items ?? [];
  const step = mode === "week" ? 7 : 1;

  let body;
  if (staff.isLoading || rules.isLoading) {
    body = <Loading />;
  } else if (staff.error || rules.error) {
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
        {rules.data && (
          <RulesForm
            rules={rules.data}
            editable={isOwner}
            onSaved={(next) => void rules.mutate(next, { revalidate: false })}
          />
        )}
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
        {rules.data && !rules.data.enabled && (
          <Notice className="mb-4">
            Бот пока не записывает сам, а собирает заявки.{" "}
            <Link
              href="/schedule?tab=settings"
              className="font-medium underline underline-offset-2"
            >
              Включить запись
            </Link>
          </Notice>
        )}
        <div className="mb-4 flex flex-wrap items-end gap-2">
          <Button variant="secondary" onClick={() => go({ day: addDays(day, -step) })}>
            Назад
          </Button>
          <Button variant="secondary" onClick={() => go({ day: null })}>
            Сегодня
          </Button>
          <Button variant="secondary" onClick={() => go({ day: addDays(day, step) })}>
            Дальше
          </Button>
          <TextField
            label="Дата"
            type="date"
            className="w-44"
            value={day}
            onChange={(event) => event.target.value && go({ day: event.target.value })}
          />
          <div role="group" aria-label="Вид" className="flex gap-1">
            {(
              [
                ["day", "День"],
                ["week", "Неделя"],
              ] as const
            ).map(([key, label]) => (
              <Button
                key={key}
                variant={mode === key ? "dark" : "ghost"}
                aria-pressed={mode === key}
                onClick={() => go({ view: key === "week" ? "week" : null })}
              >
                {label}
              </Button>
            ))}
          </div>
        </div>
        <h2 className="mb-3 text-lg">
          {mode === "week" ? `${dayTitle(first)} — ${dayTitle(last)}` : dayTitle(day)}
        </h2>
        {appointments.isLoading ? (
          <Loading label="Загружаем записи" />
        ) : appointments.error ? (
          <LoadError error={appointments.error} retry={() => void appointments.mutate()} />
        ) : mode === "week" ? (
          <WeekView
            days={days}
            staff={people}
            appointments={items}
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
                  onOpen={(appointment, trigger) => open({ appointment }, trigger)}
                  onCreate={(staffId, start, trigger) =>
                    open({ draft: { staffId, day, start } }, trigger)
                  }
                />
              ) : (
                <Empty title="Все мастера сейчас не принимают">
                  Включите мастера во вкладке «Мастера и правила».
                </Empty>
              )}
            </div>
            <div className="md:hidden">
              <Agenda
                day={day}
                staff={people}
                appointments={items}
                onOpen={(appointment, trigger) => open({ appointment }, trigger)}
              />
            </div>
          </>
        )}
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
              Новая запись
            </Button>
          ) : undefined
        }
      >
        Бот видит свободное время мастеров и записывает клиентов сам.
      </PageHeader>
      <Tabs tab={tab} onChange={(next) => go({ tab: next === "settings" ? "settings" : null })} />
      {body}
      {editor && (
        <AppointmentEditor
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
    </Page>
  );
}
