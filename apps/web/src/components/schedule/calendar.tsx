"use client";

import { Plus } from "lucide-react";
import type { KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/page";
import { cn } from "@/lib/utils";

import {
  ACTIVE,
  STATUS_LABELS,
  clock,
  dayRange,
  dayTitle,
  openHours,
  placeInColumn,
  toMinutes,
  type Appointment,
  type Staff,
  type Status,
} from "./layout";

const HOUR_PX = 64;

export const TONE: Record<Status, string> = {
  booked: "border-sky-deep bg-sky-soft",
  pending: "border-sun bg-sun-soft",
  done: "border-line bg-mist text-steel",
  no_show: "border-alert bg-alert-soft",
  cancelled: "border-line bg-paper text-steel line-through",
};

function who(item: Appointment): string {
  return item.customer_name || item.customer_phone || "клиент";
}

function describe(item: Appointment, staffName?: string): string {
  return [
    `${item.start}–${item.end}`,
    item.service_name,
    who(item),
    staffName ? `мастер ${staffName}` : null,
    STATUS_LABELS[item.status],
  ]
    .filter(Boolean)
    .join(", ");
}

export function visibleStaff(staff: Staff[], appointments: Appointment[]): Staff[] {
  return staff.filter(
    (person) => person.is_active || appointments.some((item) => item.staff_id === person.id),
  );
}

/** Стрелки вверх и вниз — по колонке мастера, влево и вправо — к соседнему мастеру. */
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const keys = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
  const current = event.target as HTMLElement;
  if (!keys.includes(event.key) || current.dataset.col === undefined) return;
  const col = Number(current.dataset.col);
  const minute = Number(current.dataset.minute);
  const all = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[data-col]"));
  const column = (index: number) =>
    all.filter((item) => Number(item.dataset.col) === index && item !== current);
  let target: HTMLElement | undefined;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    const down = event.key === "ArrowDown";
    const sorted = column(col)
      .filter((item) =>
        down ? Number(item.dataset.minute) > minute : Number(item.dataset.minute) < minute,
      )
      .sort((a, b) => Number(a.dataset.minute) - Number(b.dataset.minute));
    target = down ? sorted[0] : sorted[sorted.length - 1];
  } else {
    const next = column(col + (event.key === "ArrowRight" ? 1 : -1));
    target = next.sort(
      (a, b) =>
        Math.abs(Number(a.dataset.minute) - minute) - Math.abs(Number(b.dataset.minute) - minute),
    )[0];
  }
  if (target) {
    event.preventDefault();
    target.focus();
  }
}

export function DayGrid({
  day,
  staff,
  appointments,
  canCreate,
  onOpen,
  onCreate,
}: {
  day: string;
  staff: Staff[];
  appointments: Appointment[];
  canCreate: boolean;
  onOpen: (item: Appointment, trigger: HTMLElement) => void;
  onCreate: (staffId: string, start: string, trigger: HTMLElement) => void;
}) {
  const people = visibleStaff(staff, appointments);
  const range = dayRange(people, appointments, day);
  const hours = Array.from({ length: (range.to - range.from) / 60 }, (_, i) => range.from + i * 60);
  const height = hours.length * HOUR_PX;
  return (
    <div
      className="relative overflow-x-auto panel"
      onKeyDown={moveFocus}
      aria-label={`Расписание на ${dayTitle(day)}`}
      role="region"
    >
      <p className="sr-only">
        Стрелки вверх и вниз переходят по времени мастера, влево и вправо — к соседнему мастеру.
      </p>
      <div
        className="grid min-w-max"
        style={{ gridTemplateColumns: `3.5rem repeat(${people.length}, minmax(11rem, 1fr))` }}
      >
        <div className="sticky left-0 z-10 border-b border-line bg-paper" />
        {people.map((person) => (
          <h3
            key={person.id}
            className="truncate border-b border-l border-line px-3 py-2.5 text-sm font-semibold"
          >
            {person.name}
          </h3>
        ))}
        <div className="sticky left-0 z-10 bg-paper" style={{ height }} aria-hidden>
          {hours.map((hour) => (
            <div
              key={hour}
              className="h-16 pr-2 text-right text-xs text-steel tnum"
              style={{ height: HOUR_PX }}
            >
              {clock(hour)}
            </div>
          ))}
        </div>
        {people.map((person, col) => {
          const own = appointments.filter(
            (item) => item.staff_id === person.id && item.day === day,
          );
          const placed = placeInColumn(own, range);
          const free = canCreate ? openHours(person, appointments, day, range) : [];
          const entries = [
            ...placed.map((p) => ({ minute: toMinutes(p.item.start), placed: p })),
            ...free.map((minute) => ({ minute, placed: null })),
          ].sort((a, b) => a.minute - b.minute);
          return (
            <section
              key={person.id}
              aria-label={person.name}
              className="relative border-l border-line"
              style={{
                height,
                backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent ${HOUR_PX - 1}px, var(--color-line) ${HOUR_PX - 1}px, var(--color-line) ${HOUR_PX}px)`,
              }}
            >
              {entries.map(({ minute, placed: p }) =>
                p ? (
                  <button
                    key={p.item.id}
                    type="button"
                    data-col={col}
                    data-minute={minute}
                    aria-label={describe(p.item)}
                    onClick={(event) => onOpen(p.item, event.currentTarget)}
                    className={cn(
                      "absolute overflow-hidden rounded-md border-l-4 px-2 py-1 text-left text-xs hover:z-10 hover:shadow-md focus-visible:z-10",
                      TONE[p.item.status],
                    )}
                    style={{
                      top: p.top * height + 1,
                      height: Math.max(p.height * height - 2, 22),
                      left: `calc(${(p.lane / p.lanes) * 100}% + 2px)`,
                      width: `calc(${100 / p.lanes}% - 4px)`,
                    }}
                  >
                    <span className="block font-semibold tnum">
                      {p.item.start}–{p.item.end}
                    </span>
                    <span className="block truncate">{p.item.service_name ?? "Запись"}</span>
                    <span className="block truncate text-steel">{who(p.item)}</span>
                  </button>
                ) : (
                  <button
                    key={`free-${minute}`}
                    type="button"
                    data-col={col}
                    data-minute={minute}
                    aria-label={`Записать к мастеру ${person.name} на ${clock(minute)}`}
                    onClick={(event) => onCreate(person.id, clock(minute), event.currentTarget)}
                    className="absolute inset-x-1 flex items-center justify-center rounded-md text-steel opacity-0 hover:bg-mist hover:opacity-100 focus-visible:opacity-100"
                    style={{ top: ((minute - range.from) / 60) * HOUR_PX + 2, height: HOUR_PX - 4 }}
                  >
                    <Plus className="size-4" aria-hidden />
                  </button>
                ),
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

/** Телефон: записи дня списком по времени. */
export function Agenda({
  day,
  staff,
  appointments,
  onOpen,
}: {
  day: string;
  staff: Staff[];
  appointments: Appointment[];
  onOpen: (item: Appointment, trigger: HTMLElement) => void;
}) {
  const items = appointments
    .filter((item) => item.day === day)
    .sort((a, b) => a.start.localeCompare(b.start));
  if (!items.length) {
    return (
      <Empty title="На этот день записей нет">
        Свободное время мастеров видит бот и записывает клиентов сам.
      </Empty>
    );
  }
  return (
    <ul className="flex flex-col gap-2">
      {items.map((item) => {
        const name = staff.find((person) => person.id === item.staff_id)?.name;
        return (
          <li key={item.id}>
            <button
              type="button"
              aria-label={describe(item, name)}
              onClick={(event) => onOpen(item, event.currentTarget)}
              className={cn(
                "flex min-h-11 w-full gap-3 rounded-md border-l-4 px-3 py-2 text-left text-sm",
                TONE[item.status],
              )}
            >
              <span className="w-12 shrink-0 font-semibold tnum">{item.start}</span>
              <span className="min-w-0">
                <span className="block truncate font-medium">{item.service_name ?? "Запись"}</span>
                <span className="block truncate text-steel">
                  {[who(item), name].filter(Boolean).join(" · ")}
                </span>
                {!ACTIVE.includes(item.status) || item.status === "pending" ? (
                  <span className="block text-xs">{STATUS_LABELS[item.status]}</span>
                ) : null}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function WeekView({
  days,
  staff,
  appointments,
  onOpenDay,
  onOpen,
}: {
  days: string[];
  staff: Staff[];
  appointments: Appointment[];
  onOpenDay: (day: string) => void;
  onOpen: (item: Appointment, trigger: HTMLElement) => void;
}) {
  return (
    <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {days.map((day) => {
        const items = appointments
          .filter((item) => item.day === day)
          .sort((a, b) => a.start.localeCompare(b.start));
        const active = items.filter((item) => ACTIVE.includes(item.status)).length;
        return (
          <li key={day} className="flex flex-col panel p-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="font-semibold">{dayTitle(day)}</h3>
              <span className="text-sm text-steel tnum">
                {active ? `записей: ${active}` : "записей нет"}
              </span>
            </div>
            <ul className="flex flex-1 flex-col gap-1">
              {items.slice(0, 6).map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-label={describe(
                      item,
                      staff.find((person) => person.id === item.staff_id)?.name,
                    )}
                    onClick={(event) => onOpen(item, event.currentTarget)}
                    className={cn(
                      "flex min-h-11 w-full items-center gap-2 rounded-md border-l-4 px-2 text-left text-sm sm:min-h-9",
                      TONE[item.status],
                    )}
                  >
                    <span className="font-semibold tnum">{item.start}</span>
                    <span className="truncate">{item.service_name ?? "Запись"}</span>
                  </button>
                </li>
              ))}
              {items.length > 6 && <li className="text-sm text-steel">и ещё {items.length - 6}</li>}
            </ul>
            <Button variant="ghost" className="mt-2 self-start" onClick={() => onOpenDay(day)}>
              Открыть день
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
