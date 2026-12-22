"use client";

import { Check } from "lucide-react";
import { useState, type ReactNode } from "react";

import { money } from "@/lib/format";
import { cn } from "@/lib/utils";

import type { Tender } from "./forms";
import { DeadlineFigure, useNow } from "./lot-list";
import { FINALS, TRACK, decision, timeLeft, type Stage } from "./tender-math";

const STEP_NAMES: Record<Stage, string> = {
  new: "Новый",
  watching: "Слежу",
  preparing: "Готовлю заявку",
  submitted: "Заявка подана",
  won: "Выиграли",
  lost: "Не выиграли",
  skipped: "Не участвуем",
};

function Figure({
  label,
  children,
  note,
  className,
}: {
  label: string;
  children: ReactNode;
  note?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 px-4 py-3.5 sm:px-6 lg:block lg:py-5",
        className,
      )}
    >
      <dt className="text-sm text-steel">{label}</dt>
      <dd className="flex justify-end text-right lg:mt-1.5 lg:block lg:text-left">{children}</dd>
      {note && (
        <dd className="col-span-2 mt-1 text-right text-xs text-steel lg:text-left">{note}</dd>
      )}
    </div>
  );
}

function Big({ children, tone }: { children: ReactNode; tone?: "alert" | "quiet" }) {
  if (tone === "quiet")
    return <span className="block text-base text-steel lg:pt-1">{children}</span>;
  return (
    <span
      className={cn(
        "display block text-2xl leading-tight font-extrabold whitespace-nowrap tnum sm:text-[2rem]",
        tone === "alert" && "text-alert",
      )}
    >
      {children}
    </span>
  );
}

/** Главное в карточке: сколько осталось, сколько стоит лот, наша цена и что остаётся нам. */
export function DecisionPanel({ tender }: { tender: Tender }) {
  const now = useNow();
  const left = timeLeft(tender.deadline_at, now);
  const urgent = Boolean(left?.urgent) && !["won", "lost", "skipped"].includes(tender.stage);
  const numbers = decision(tender);
  const over = numbers.reserve !== null && numbers.reserve < 0;
  return (
    <dl className="grid divide-y divide-line overflow-hidden panel lg:grid-cols-4 lg:divide-x lg:divide-y-0">
      <Figure label="Осталось" className={cn(urgent && "border-l-4 border-l-sun bg-sun-soft/60")}>
        <DeadlineFigure
          value={tender.deadline_at}
          now={now}
          className="max-lg:items-end max-lg:text-right"
        />
      </Figure>
      <Figure
        label="Сумма лота"
        note={tender.amount_kzt !== null ? "столько готов платить заказчик" : undefined}
      >
        {tender.amount_kzt === null ? (
          <Big tone="quiet">Не указана</Big>
        ) : (
          <Big>{money(tender.amount_kzt)}</Big>
        )}
      </Figure>
      <Figure
        label="Наша цена"
        note={
          numbers.reserve === null ? (
            numbers.price === null ? (
              <a href="#calc" className="text-sky-deep underline underline-offset-2">
                Посчитать ниже
              </a>
            ) : null
          ) : over ? (
            <span className="font-semibold text-alert">
              выше суммы лота на {money(-numbers.reserve)}
            </span>
          ) : (
            `запас до суммы лота ${money(numbers.reserve)}`
          )
        }
      >
        {numbers.price === null ? (
          <Big tone="quiet">Не посчитана</Big>
        ) : (
          <Big tone={over ? "alert" : undefined}>{money(numbers.price)}</Big>
        )}
      </Figure>
      <Figure
        label="Прибыль"
        note={
          numbers.percent !== null
            ? `${String(numbers.percent).replace(".", ",")} % от нашей цены`
            : undefined
        }
      >
        {numbers.profit === null ? (
          <Big tone="quiet">
            {numbers.price === null ? "Не посчитана" : "Укажите себестоимость"}
          </Big>
        ) : (
          <Big tone={numbers.profit < 0 ? "alert" : undefined}>{money(numbers.profit)}</Big>
        )}
      </Figure>
    </dl>
  );
}

function Step({
  stage,
  current,
  passed,
  busy,
  onPick,
}: {
  stage: Stage;
  current: boolean;
  passed: boolean;
  busy: boolean;
  onPick: (stage: Stage) => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={current}
      disabled={busy}
      onClick={() => !current && onPick(stage)}
      className={cn(
        "flex min-h-11 items-center gap-2 rounded-md px-3 text-sm whitespace-nowrap disabled:cursor-wait sm:min-h-9",
        current ? "bg-ink font-semibold text-paper" : "text-ink hover:bg-haze",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "flex size-4 shrink-0 items-center justify-center rounded-full",
          current && "bg-sky",
          passed && "bg-sky-soft text-sky-deep",
          !current && !passed && "border border-control",
        )}
      >
        {passed && <Check className="size-3" strokeWidth={3} />}
      </span>
      {STEP_NAMES[stage]}
    </button>
  );
}

/** Этапы — дорожка: смена в один клик, итог — развилка «выиграли» или «нет». */
export function StageTrack({
  tender,
  save,
}: {
  tender: Tender;
  save: (stage: Stage) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const stage = tender.stage as Stage;
  const reached = TRACK.indexOf(stage);
  const finished = FINALS.includes(stage);

  async function pick(next: Stage) {
    setBusy(true);
    try {
      await save(next);
    } finally {
      setBusy(false);
    }
  }

  const step = (key: Stage, passed: boolean) => (
    <Step
      key={key}
      stage={key}
      current={stage === key}
      passed={passed}
      busy={busy}
      onPick={(next) => void pick(next)}
    />
  );

  return (
    <div>
      <div role="group" aria-label="Этап лота" className="flex flex-wrap items-center gap-1">
        <ol className="contents">
          {TRACK.map((key, index) => (
            <li key={key} className="flex items-center gap-1">
              {index > 0 && <span aria-hidden className="hidden h-px w-3 bg-control sm:block" />}
              {step(key, finished || (reached >= 0 && index < reached))}
            </li>
          ))}
        </ol>
        <span aria-hidden className="mx-1 hidden h-5 w-px bg-line sm:block" />
        {FINALS.map((key) => step(key, false))}
        {step("skipped", false)}
      </div>
    </div>
  );
}
