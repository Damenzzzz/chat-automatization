"use client";

import { useState } from "react";

import type { Schemas } from "@/lib/api/client";
import { dollars, money, shortDay } from "@/lib/format";

type Day = Schemas["AdminSummaryDayOut"];

const WIDTH = 600;
const HEIGHT = 180;
const CHARGED = "#0098b0";
const COST = "#3a4a9a";

/** Столбик со скруглённым верхом, прижатый к оси. */
function bar(x: number, width: number, height: number): string {
  const r = Math.min(4, width / 2, height);
  const y = HEIGHT - height;
  return `M${x},${HEIGHT}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${HEIGHT}Z`;
}

function tickLabel(value: number): string {
  if (value >= 1_000_000) return `${String(value / 1_000_000).replace(".", ",")} млн`;
  if (value >= 1_000) return `${String(value / 1_000).replace(".", ",")} тыс.`;
  return String(value);
}

function niceStep(max: number): number {
  const raw = max / 3;
  const power = 10 ** Math.floor(Math.log10(raw));
  return ([1, 2, 5, 10].find((n) => n * power >= raw) ?? 10) * power;
}

export function RevenueChart({ days }: { days: Day[] }) {
  const [active, setActive] = useState<number | null>(null);
  const peak = Math.max(1, ...days.flatMap((d) => [d.charged_kzt, d.cost_kzt]));
  const step = niceStep(peak);
  const max = Math.max(step, Math.ceil(peak / step) * step);
  const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, index) => index * step);
  const totalCharged = days.reduce((sum, d) => sum + d.charged_kzt, 0);
  const totalCost = days.reduce((sum, d) => sum + d.cost_kzt, 0);
  const shown = active === null ? null : days[active];
  const every = days.length > 14 ? Math.ceil(days.length / 5) : days.length > 7 ? 2 : 1;
  const slot = days.length > 0 ? WIDTH / days.length : WIDTH;
  const barWidth = Math.max(1.5, Math.min(14, (slot - 6) / 2));
  const gap = 2;

  function barHeight(value: number) {
    if (value <= 0) return 0;
    return Math.max(3, (value / max) * HEIGHT);
  }

  return (
    <figure className="m-0">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-steel tnum">
          {totalCharged > 0 || totalCost > 0 ? (
            <>
              Всего списано {money(totalCharged)}, себестоимость {money(totalCost)}
            </>
          ) : (
            "За этот период списаний и расходов не было"
          )}
        </p>
        <div className="flex items-center gap-4 text-xs text-steel">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-xs" style={{ background: CHARGED }} />
            Списано
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-xs" style={{ background: COST }} />
            Себестоимость
          </span>
        </div>
      </div>

      <div className="relative pl-14">
        <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 left-14">
          {ticks.map((tick) => (
            <div
              key={tick}
              className="absolute inset-x-0 border-t border-line"
              style={{ bottom: `${(tick / max) * 100}%` }}
            >
              <span className="absolute -top-2 -left-14 w-12 text-right text-[11px] leading-none text-steel tnum">
                {tickLabel(tick)}
              </span>
            </div>
          ))}
        </div>
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`Списания и себестоимость по дням: всего списано ${money(totalCharged)}, себестоимость ${money(totalCost)}. Таблица с числами ниже.`}
          onPointerLeave={() => setActive(null)}
          className="relative block h-48 w-full overflow-visible select-none"
        >
          {days.map((day, index) => {
            const x0 = index * slot;
            const groupWidth = barWidth * 2 + gap;
            const startX = x0 + (slot - groupWidth) / 2;
            const chargedH = barHeight(day.charged_kzt);
            const costH = barHeight(day.cost_kzt);
            const dim = active !== null && active !== index;
            return (
              <g key={day.day} opacity={dim ? 0.45 : 1}>
                {chargedH > 0 && <path d={bar(startX, barWidth, chargedH)} fill={CHARGED} />}
                {costH > 0 && (
                  <path d={bar(startX + barWidth + gap, barWidth, costH)} fill={COST} />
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
          <line
            x1={0}
            y1={HEIGHT - 0.5}
            x2={WIDTH}
            y2={HEIGHT - 0.5}
            stroke="var(--control)"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {shown && active !== null && (
          <div
            aria-hidden
            className="pointer-events-none absolute top-0 z-10 w-max max-w-56 -translate-x-1/2 rounded-md bg-paper px-3 py-2 text-xs text-ink tnum ring-1 ring-control/40"
            style={{
              left: `calc(3.5rem + (100% - 3.5rem) * ${Math.min(0.88, Math.max(0.12, (active + 0.5) / days.length))})`,
            }}
          >
            <p className="font-semibold">{shortDay(shown.day)}</p>
            <p className="mt-1 flex items-center gap-1.5">
              <span className="size-2 rounded-xs" style={{ background: CHARGED }} />
              Списано {money(shown.charged_kzt)}
            </p>
            <p className="flex items-center gap-1.5">
              <span className="size-2 rounded-xs" style={{ background: COST }} />
              Себестоимость {money(shown.cost_kzt)}, {dollars(shown.cost_usd)}
            </p>
            <p className="mt-0.5 text-steel">Маржа {money(shown.margin_kzt)}</p>
          </div>
        )}
      </div>

      <div aria-hidden className="mt-2 flex pl-14 text-xs text-steel">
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
