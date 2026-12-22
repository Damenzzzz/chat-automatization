"use client";

import { Bot, Plus } from "lucide-react";
import { useEffect, useState, type KeyboardEvent } from "react";

import { cn } from "@/lib/utils";

import {
  ACTIVE,
  STATUS_LABELS,
  STATUS_TONE,
  clock,
  dayRange,
  dayTimeline,
  dayTitle,
  freeSpans,
  openHours,
  placeInColumn,
  plural,
  spanText,
  toMinutes,
  workHours,
  type Appointment,
  type Staff,
  type Status,
} from "./layout";

const HOUR_PX = 72;

export const EDGE: Record<Status, string> = {
  booked: "border-sky",
  pending: "border-sun",
  done: "border-haze",
  no_show: "border-alert",
  cancelled: "border-haze",
};

export const TONE: Record<Status, string> = Object.fromEntries(
  Object.entries(STATUS_TONE).map(([key, tone]) => [key, `${tone} ${EDGE[key as Status]}`]),
) as Record<Status, string>;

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

function localDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Сегодняшний день и минута на часах устройства; обновляется раз в минуту. */
export function useNow(): { today: string; minute: number } {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return { today: localDay(now), minute: now.getHours() * 60 + now.getMinutes() };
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

function hoursText(person: Staff, day: string): string {
  const spans = workHours(person, day);
  if (!spans.length) return "выходной";
  return spans.map(([from, to]) => `${clock(from)}–${clock(to)}`).join(", ");
}

export function DayGrid({
  day,
  staff,
  appointments,
  canCreate,
  selectedId,
  onOpen,
  onCreate,
}: {
  day: string;
  staff: Staff[];
  appointments: Appointment[];
  canCreate: boolean;
  selectedId?: string;
  onOpen: (item: Appointment, trigger: HTMLElement) => void;
  onCreate: (staffId: string, start: string, trigger: HTMLElement) => void;
}) {
  const now = useNow();
  const people = visibleStaff(staff, appointments);
  const range = dayRange(people, appointments, day);
  const hours = Array.from({ length: (range.to - range.from) / 60 }, (_, i) => range.from + i * 60);
  const height = hours.length * HOUR_PX;
  const span = range.to - range.from;
  const nowTop =
    now.today === day && now.minute >= range.from && now.minute <= range.to
      ? ((now.minute - range.from) / span) * height
      : null;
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
        style={{ gridTemplateColumns: `4rem repeat(${people.length}, minmax(12rem, 1fr))` }}
      >
        <div className="sticky left-0 z-20 border-b border-line bg-paper" />
        {people.map((person) => {
          const count = appointments.filter(
            (item) =>
              item.staff_id === person.id && item.day === day && ACTIVE.includes(item.status),
          ).length;
          return (
            <div key={person.id} className="min-w-0 border-b border-l border-line px-4 py-3">
              <h3 className="truncate text-base">{person.name}</h3>
              <p className="truncate text-xs text-steel tnum">
                {hoursText(person, day)}
                {count ? `, ${count} ${plural(count, ["визит", "визита", "визитов"])}` : ""}
              </p>
            </div>
          );
        })}
        <div className="sticky left-0 z-20 bg-paper" style={{ height }} aria-hidden>
          {hours.map((hour, index) => (
            <div
              key={hour}
              className="relative pr-3 text-right text-xs text-steel tnum"
              style={{ height: HOUR_PX }}
            >
              {index > 0 && <span className="absolute -top-2 right-3">{clock(hour)}</span>}
              {index === 0 && <span className="absolute top-1 right-3">{clock(hour)}</span>}
            </div>
          ))}
          {nowTop !== null && (
            <span
              className="absolute right-1 z-10 -translate-y-1/2 rounded-md bg-ink px-1.5 py-0.5 text-xs font-semibold text-paper tnum"
              style={{ top: nowTop }}
            >
              {clock(now.minute)}
            </span>
          )}
        </div>
        {people.map((person, col) => {
          const own = appointments.filter(
            (item) => item.staff_id === person.id && item.day === day,
          );
          const placed = placeInColumn(own, range);
          const free = canCreate ? openHours(person, appointments, day, range) : [];
          const work = workHours(person, day);
          const off: [number, number][] = [];
          let cursor = range.from;
          for (const [start, end] of work) {
            if (start > cursor) off.push([cursor, start]);
            cursor = Math.max(cursor, end);
          }
          if (cursor < range.to) off.push([cursor, range.to]);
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
              {off.map(([from, to]) => (
                <div
                  key={`off-${from}`}
                  aria-hidden
                  className="absolute inset-x-0 bg-canvas/80"
                  style={{
                    top: ((from - range.from) / span) * height,
                    height: ((to - from) / span) * height,
                  }}
                />
              ))}
              {entries.map(({ minute, placed: p }) =>
                p ? (
                  <button
                    key={p.item.id}
                    type="button"
                    data-col={col}
                    data-minute={minute}
                    aria-label={describe(p.item)}
                    aria-current={selectedId === p.item.id || undefined}
                    onClick={(event) => onOpen(p.item, event.currentTarget)}
                    className={cn(
                      "absolute z-[1] overflow-hidden rounded-[10px] border-l-4 px-2.5 py-1.5 text-left text-xs hover:z-10 focus-visible:z-10",
                      TONE[p.item.status],
                      selectedId === p.item.id && "z-10 ring-2 ring-ink",
                    )}
                    style={{
                      top: p.top * height + 1,
                      height: Math.max(p.height * height - 2, 24),
                      left: `calc(${(p.lane / p.lanes) * 100}% + 3px)`,
                      width: `calc(${100 / p.lanes}% - 6px)`,
                    }}
                  >
                    <span className="flex items-center gap-1 font-semibold tnum">
                      {p.item.start}–{p.item.end}
                      {p.item.created_by === "bot" && (
                        <Bot className="size-3.5 text-steel" aria-hidden />
                      )}
                      {p.item.status === "pending" && (
                        <span className="ml-auto rounded bg-sun px-1 font-semibold">ждёт</span>
                      )}
                    </span>
                    <span className="block truncate text-sm font-medium">
                      {p.item.service_name ?? "Запись"}
                    </span>
                    <span className="block truncate opacity-80">{who(p.item)}</span>
                  </button>
                ) : (
                  <button
                    key={`free-${minute}`}
                    type="button"
                    data-col={col}
                    data-minute={minute}
                    aria-label={`Записать к мастеру ${person.name} на ${clock(minute)}`}
                    onClick={(event) => onCreate(person.id, clock(minute), event.currentTarget)}
                    className="group absolute inset-x-1 flex items-start gap-1 rounded-[10px] px-2 py-1.5 text-xs text-steel/0 hover:bg-sky-soft hover:text-ink focus-visible:bg-sky-soft focus-visible:text-ink"
                    style={{ top: ((minute - range.from) / 60) * HOUR_PX + 2, height: HOUR_PX - 4 }}
                  >
                    <Plus
                      className="size-3.5 text-sky-deep/50 group-hover:text-sky-deep"
                      aria-hidden
                    />
                    <span className="tnum">Записать на {clock(minute)}</span>
                  </button>
                ),
              )}
              {nowTop !== null && (
                <div
                  aria-hidden
                  className="pointer-events-none absolute inset-x-0 h-0.5 bg-ink"
                  style={{ top: nowTop }}
                />
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function VisitRow({
  item,
  staffName,
  selected,
  onOpen,
}: {
  item: Appointment;
  staffName?: string;
  selected: boolean;
  onOpen: (item: Appointment, trigger: HTMLElement) => void;
}) {
  return (
    <button
      type="button"
      aria-label={describe(item, staffName)}
      aria-current={selected || undefined}
      onClick={(event) => onOpen(item, event.currentTarget)}
      className={cn(
        "flex min-h-14 w-full gap-3 rounded-[14px] border-l-4 px-3 py-2.5 text-left",
        TONE[item.status],
        selected && "ring-2 ring-ink",
      )}
    >
      <span className="w-12 shrink-0 font-semibold tnum">{item.start}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{item.service_name ?? "Запись"}</span>
        <span className="block truncate text-sm opacity-80">
          {staffName ? `${who(item)}, ${staffName}` : who(item)}
        </span>
        {item.status !== "booked" && (
          <span className="block text-sm font-semibold">{STATUS_LABELS[item.status]}</span>
        )}
      </span>
      <span className="shrink-0 text-sm tnum opacity-80">до {item.end}</span>
    </button>
  );
}

/** Телефон: день одного мастера лентой — визиты и свободные окна, или все визиты подряд. */
export function DayLine({
  day,
  staff,
  appointments,
  selectedId,
  onOpen,
  onCreate,
}: {
  day: string;
  staff: Staff[];
  appointments: Appointment[];
  selectedId?: string;
  onOpen: (item: Appointment, trigger: HTMLElement) => void;
  onCreate: (staffId: string, start: string, trigger: HTMLElement) => void;
}) {
  const now = useNow();
  const people = visibleStaff(staff, appointments);
  const [chosen, setChosen] = useState<string>(people.length === 1 ? people[0].id : "all");
  const person = people.find((item) => item.id === chosen);
  const nameOf = (id: string) => staff.find((item) => item.id === id)?.name;

  const segments = person
    ? dayTimeline(person, appointments, day)
    : appointments
        .filter((item) => item.day === day)
        .sort((a, b) => a.start.localeCompare(b.start))
        .map((item) => ({ kind: "visit" as const, item }));
  const startOf = (segment: (typeof segments)[number]) =>
    segment.kind === "visit" ? toMinutes(segment.item.start) : segment.from;
  const nowIndex =
    now.today === day ? segments.findIndex((segment) => startOf(segment) > now.minute) : -2;

  const marker = (
    <li key="now" className="flex items-center gap-2 py-1" aria-label="Сейчас">
      <span className="rounded-md bg-ink px-1.5 py-0.5 text-xs font-semibold text-paper tnum">
        {clock(now.minute)}
      </span>
      <span aria-hidden className="h-0.5 flex-1 bg-ink" />
    </li>
  );

  return (
    <div>
      {people.length > 1 && (
        <div
          role="group"
          aria-label="Мастер"
          className="relative -mx-4 mb-3 flex gap-1 overflow-x-auto px-4 pb-1"
        >
          {[{ id: "all", name: "Все мастера" }, ...people].map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={chosen === item.id}
              onClick={() => setChosen(item.id)}
              className={cn(
                "min-h-11 shrink-0 rounded-md px-3 text-sm whitespace-nowrap",
                chosen === item.id ? "bg-ink text-paper" : "bg-paper hover:bg-haze",
              )}
            >
              {item.name}
            </button>
          ))}
        </div>
      )}
      {person && (
        <p className="mb-3 text-sm text-steel tnum">
          {hoursText(person, day)}
          {workHours(person, day).length > 0 &&
            `, свободно ${spanText(
              freeSpans(person, appointments, day).reduce((sum, [a, b]) => sum + b - a, 0),
            )}`}
        </p>
      )}
      {!segments.length ? (
        <p className="panel px-4 py-6 text-sm text-steel">
          {person && !workHours(person, day).length
            ? `${person.name} в этот день не работает.`
            : "На этот день записей нет. Свободное время видит бот и записывает клиентов сам."}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {segments.map((segment, index) => {
            const row =
              segment.kind === "visit" ? (
                <li key={segment.item.id}>
                  <VisitRow
                    item={segment.item}
                    staffName={person ? undefined : nameOf(segment.item.staff_id)}
                    selected={selectedId === segment.item.id}
                    onOpen={onOpen}
                  />
                </li>
              ) : (
                <li key={`free-${segment.from}`}>
                  <button
                    type="button"
                    onClick={(event) =>
                      onCreate(segment.staffId, clock(segment.from), event.currentTarget)
                    }
                    aria-label={`Записать к мастеру ${person?.name ?? ""} на ${clock(segment.from)}`}
                    className="flex min-h-12 w-full items-center gap-3 rounded-[14px] px-3 text-left text-sm text-steel hover:bg-sky-soft hover:text-ink"
                  >
                    <span className="w-12 shrink-0 tnum">{clock(segment.from)}</span>
                    <span className="flex-1">
                      Свободно {spanText(segment.to - segment.from)}, до {clock(segment.to)}
                    </span>
                    <Plus className="size-4 text-sky-deep" aria-hidden />
                  </button>
                </li>
              );
            return index === nowIndex ? [marker, row] : [row];
          })}
          {nowIndex === -1 && marker}
        </ul>
      )}
    </div>
  );
}

export function WeekView({
  days,
  staff,
  appointments,
  selectedId,
  onOpenDay,
  onOpen,
}: {
  days: string[];
  staff: Staff[];
  appointments: Appointment[];
  selectedId?: string;
  onOpenDay: (day: string) => void;
  onOpen: (item: Appointment, trigger: HTMLElement) => void;
}) {
  const { today } = useNow();
  return (
    <ul className="divide-y divide-line panel">
      {days.map((day) => {
        const items = appointments
          .filter((item) => item.day === day)
          .sort((a, b) => a.start.localeCompare(b.start));
        const active = items.filter((item) => ACTIVE.includes(item.status)).length;
        const pending = items.filter((item) => item.status === "pending").length;
        return (
          <li key={day} className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:px-5">
            <button
              type="button"
              onClick={() => onOpenDay(day)}
              aria-label={`Открыть день ${dayTitle(day)}`}
              className="flex min-h-11 shrink-0 flex-col items-start rounded-md text-left hover:text-sky-deep sm:w-36"
            >
              <span className={cn("font-semibold", day === today && "text-sky-deep")}>
                {dayTitle(day)}
                {day === today ? ", сегодня" : ""}
              </span>
              <span className="text-sm text-steel tnum">
                {active
                  ? `${active} ${plural(active, ["визит", "визита", "визитов"])}`
                  : "записей нет"}
                {pending ? `, ждут ${pending}` : ""}
              </span>
            </button>
            {items.length > 0 && (
              <ul className="flex min-w-0 flex-1 flex-wrap gap-1.5">
                {items.map((item) => (
                  <li key={item.id} className="min-w-0">
                    <button
                      type="button"
                      aria-label={describe(
                        item,
                        staff.find((person) => person.id === item.staff_id)?.name,
                      )}
                      aria-current={selectedId === item.id || undefined}
                      onClick={(event) => onOpen(item, event.currentTarget)}
                      className={cn(
                        "flex min-h-11 max-w-full items-center gap-2 rounded-md border-l-4 px-2.5 text-left text-sm sm:min-h-9",
                        TONE[item.status],
                        selectedId === item.id && "ring-2 ring-ink",
                      )}
                    >
                      <span className="font-semibold tnum">{item.start}</span>
                      <span className="truncate">
                        {who(item)}
                        <span className="text-steel"> {item.service_name ?? "Запись"}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}
