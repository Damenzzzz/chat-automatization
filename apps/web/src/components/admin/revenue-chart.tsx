"use client";

import { useState } from "react";

import type { Schemas } from "@/lib/api/client";
import { dollars, money, shortDay } from "@/lib/format";

type Day = Schemas["AdminSummaryDayOut"];

const WIDTH = 600;
const HEIGHT = 160;

export function RevenueChart({ days }: { days: Day[] }) {
  const [active, setActive] = useState<number | null>(null);
  const max = Math.max(1, ...days.flatMap((d) => [d.charged_kzt, d.cost_kzt]));
  const totalCharged = days.reduce((sum, d) => sum + d.charged_kzt, 0);
  const totalCost = days.reduce((sum, d) => sum + d.cost_kzt, 0);
  const shown = active === null ? null : days[active];
  const every = days.length > 14 ? Math.ceil(days.length / 5) : days.length > 7 ? 2 : 1;
  const slot = days.length > 0 ? WIDTH / days.length : WIDTH;
  const barWidth = Math.max(1.5, Math.min(14, (slot - 4) / 2));
  const gap = Math.min(2, slot * 0.08);

  function barHeight(value: number) {
    if (value <= 0) return 0;
    return Math.max(3, (value / max) * (HEIGHT - 8));
  }

  return (
    <figure className="m-0">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p aria-live="off" className="min-h-5 text-sm text-steel tnum">
          {shown ? (
            <>
              <span className="font-medium text-ink">{shortDay(shown.day)}:</span> списано{" "}
              {money(shown.charged_kzt)}, себестоимость {money(shown.cost_kzt)} (
              {dollars(shown.cost_usd)}), маржа {money(shown.margin_kzt)}
            </>
          ) : totalCharged > 0 || totalCost > 0 ? (
            <>
              Всего списано {money(totalCharged)}, себестоимость {money(totalCost)}
            </>
          ) : (
            "За этот период списаний и расходов не было"
          )}
        </p>
        <div className="flex items-center gap-4 text-xs text-steel">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-xs bg-sky" />
            Списано
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-xs bg-ink" />
            Себестоимость
          </span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Списания и себестоимость по дням: всего списано ${money(totalCharged)}, себестоимость ${money(totalCost)}. Таблица с числами ниже.`}
        onPointerLeave={() => setActive(null)}
        className="h-44 w-full select-none"
      >
        <line
          x1={0}
          y1={HEIGHT - 1}
          x2={WIDTH}
          y2={HEIGHT - 1}
          stroke="var(--control)"
          vectorEffect="non-scaling-stroke"
        />
        {days.map((day, index) => {
          const x0 = index * slot;
          const groupWidth = barWidth * 2 + gap;
          const startX = x0 + (slot - groupWidth) / 2;
          const chargedH = barHeight(day.charged_kzt);
          const costH = barHeight(day.cost_kzt);
          return (
            <g key={day.day}>
              {index === active && (
                <rect x={x0} y={0} width={slot} height={HEIGHT - 1} fill="var(--mist)" />
              )}
              {chargedH > 0 && (
                <rect
                  x={startX}
                  y={HEIGHT - 1 - chargedH}
                  width={barWidth}
                  height={chargedH}
                  fill="var(--sky)"
                />
              )}
              {costH > 0 && (
                <rect
                  x={startX + barWidth + gap}
                  y={HEIGHT - 1 - costH}
                  width={barWidth}
                  height={costH}
                  fill="var(--ink)"
                />
              )}
              <rect
                x={x0}
                y={0}
                width={slot}
                height={HEIGHT}
                fill="transparent"
                onPointerEnter={() => setActive(index)}
                onPointerDown={() => setActive(index)}
              />
            </g>
          );
        })}
      </svg>

      <div aria-hidden className="mt-1.5 flex text-xs text-steel">
        {days.map((day, index) => (
          <span
            key={day.day}
            className="min-w-0 flex-1 overflow-visible text-center whitespace-nowrap"
          >
            {index % every === 0 ? shortDay(day.day).replace(".", "") : ""}
          </span>
        ))}
      </div>

      <details className="mt-3 text-sm">
        <summary className="inline-flex min-h-11 items-center font-medium sm:min-h-9">
          Показать таблицей
        </summary>
        <div className="overflow-x-auto">
          <table className="mt-2 w-full max-w-lg text-sm">
            <thead className="text-left text-steel">
              <tr>
                <th scope="col" className="py-1 pr-3 font-normal">
                  День
                </th>
                <th scope="col" className="py-1 pr-3 text-right font-normal">
                  Списано
                </th>
                <th scope="col" className="py-1 pr-3 text-right font-normal">
                  Себестоимость
                </th>
                <th scope="col" className="py-1 text-right font-normal">
                  Маржа
                </th>
              </tr>
            </thead>
            <tbody className="tnum">
              {days.map((day) => (
                <tr key={day.day} className="border-t border-line">
                  <td className="py-1 pr-3">{shortDay(day.day)}</td>
                  <td className="py-1 pr-3 text-right">{money(day.charged_kzt)}</td>
                  <td className="py-1 pr-3 text-right">{money(day.cost_kzt)}</td>
                  <td className="py-1 text-right">{money(day.margin_kzt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
