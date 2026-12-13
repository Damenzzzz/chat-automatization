"use client";

import { ChevronDown } from "lucide-react";
import { useId, useState } from "react";

import { Chip } from "@/components/ui/chip";
import { Notice } from "@/components/ui/notice";
import { count, money } from "@/lib/format";
import { cn } from "@/lib/utils";

import { summarizeTrace, type TraceInput, type TraceTone } from "./trace-summary";

function formatSeconds(latencyMs: number): string {
  return `${(latencyMs / 1000).toFixed(1).replace(".", ",")} с`;
}

const LINE_TONES: Record<TraceTone, string> = {
  normal: "text-ink",
  muted: "text-steel",
  warn: "font-medium text-ink",
  error: "font-medium text-alert",
};

function Metric({ label, value, span }: { label: string; value: string; span?: boolean }) {
  return (
    <div className={cn("min-w-0", span && "col-span-2")}>
      <dt className="text-[11px] leading-tight text-steel">{label}</dt>
      <dd className="mt-0.5 text-xs font-medium [overflow-wrap:anywhere] text-ink tnum">{value}</dd>
    </div>
  );
}

export function HowBotFound(props: TraceInput) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const { model, latencyMs, tokensIn, tokensOut, cachedTokens, thoughtTokens, modelCalls } = props;
  const summary = summarizeTrace(props);

  if (summary.isEmpty) {
    return <p className="mt-0.5 text-xs text-steel">Разбор хода не сохранился</p>;
  }

  const callsValue =
    modelCalls !== null && modelCalls !== undefined
      ? modelCalls === 0
        ? "0 (без модели)"
        : count(modelCalls)
      : summary.noModel
        ? "0 (без модели)"
        : null;

  const costValue =
    summary.chargeKzt !== null
      ? summary.priceKzt !== null && summary.chargeKzt < summary.priceKzt
        ? `${money(summary.chargeKzt)} из ${money(summary.priceKzt)}`
        : money(summary.chargeKzt)
      : null;

  const hasMetrics =
    callsValue !== null ||
    costValue !== null ||
    tokensIn != null ||
    tokensOut != null ||
    (cachedTokens != null && cachedTokens > 0) ||
    (thoughtTokens != null && thoughtTokens > 0) ||
    latencyMs != null ||
    Boolean(model);

  const primaryWarning = summary.reasons.find((r) => r.tone === "error" || r.tone === "warn");
  const extraReasons = summary.reasons.filter((r) => r !== primaryWarning);

  return (
    <div className="mt-1 w-full max-w-full min-w-0 text-xs">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((current) => !current)}
        className="flex min-h-11 w-full flex-wrap items-center justify-end gap-x-2 gap-y-1 rounded-md px-2 py-1.5 text-right font-medium text-steel transition-colors hover:bg-mist hover:text-ink sm:min-h-9"
      >
        {summary.statusLabel && (
          <Chip
            className={cn(
              summary.status === "error" && "bg-alert-soft text-alert",
              summary.status === "unanswered" && "bg-sun-soft text-ink",
              summary.status === "shortcut" && "bg-sky-soft text-ink",
            )}
          >
            {summary.statusLabel}
          </Chip>
        )}
        {summary.chargeKzt !== null && <span className="tnum">{money(summary.chargeKzt)}</span>}
        {latencyMs != null && <span className="tnum">{formatSeconds(latencyMs)}</span>}
        <span className="inline-flex items-center gap-1">
          <span>Как бот нашёл ответ</span>
          <ChevronDown
            aria-hidden
            className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-180")}
          />
        </span>
      </button>

      {open && (
        <div
          id={panelId}
          className="mt-1 flex w-full min-w-0 flex-col gap-3 rounded-md border border-line bg-paper p-3 text-left text-ink"
        >
          {hasMetrics && (
            <dl className="grid grid-cols-2 gap-2 rounded-sm bg-mist p-2.5">
              {callsValue !== null && <Metric label="Вызовов модели" value={callsValue} />}
              {costValue !== null && <Metric label="Стоимость" value={costValue} />}
              {tokensIn != null && <Metric label="Токены вход" value={count(tokensIn)} />}
              {tokensOut != null && <Metric label="Токены выход" value={count(tokensOut)} />}
              {cachedTokens != null && cachedTokens > 0 && (
                <Metric label="Из кэша" value={count(cachedTokens)} />
              )}
              {thoughtTokens != null && thoughtTokens > 0 && (
                <Metric label="Размышления" value={count(thoughtTokens)} />
              )}
              {latencyMs != null && <Metric label="Время" value={formatSeconds(latencyMs)} />}
              {model && <Metric label="Модель" value={model} span />}
            </dl>
          )}

          {primaryWarning && (
            <Notice
              kind={primaryWarning.tone === "error" ? "error" : "info"}
              className={cn(
                "px-2.5 py-2 text-xs",
                primaryWarning.tone === "warn" && "border-sun bg-sun-soft text-ink",
              )}
            >
              {primaryWarning.text}
            </Notice>
          )}

          {extraReasons.length > 0 && (
            <ul className="flex flex-col gap-1 text-xs text-steel">
              {extraReasons.map((reason, index) => (
                <li
                  key={index}
                  className={cn(
                    "[overflow-wrap:anywhere]",
                    reason.tone === "warn" && "font-medium text-ink",
                    reason.tone === "error" && "font-medium text-alert",
                  )}
                >
                  • {reason.text}
                </li>
              ))}
            </ul>
          )}

          {summary.lines.length > 0 ? (
            <ol className="flex list-decimal flex-col gap-1.5 pl-4 text-xs leading-relaxed">
              {summary.lines.map((line, index) => (
                <li key={index} className={cn("[overflow-wrap:anywhere]", LINE_TONES[line.tone])}>
                  {line.text}
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-xs text-steel">Подробные шаги для этого ответа не записаны.</p>
          )}
        </div>
      )}
    </div>
  );
}
