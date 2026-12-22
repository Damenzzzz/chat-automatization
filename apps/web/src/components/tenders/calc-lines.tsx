"use client";

import { CircleAlert, ListPlus, Trash2 } from "lucide-react";
import { useId, useState, type InputHTMLAttributes } from "react";

import { Button } from "@/components/ui/button";
import { TextArea, control } from "@/components/ui/field";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";

import { formatMoneyInput, parseMoney, type CalcLineDraft } from "./tender-math";

const COLUMNS = "md:grid-cols-[1.5rem_minmax(0,1fr)_4.5rem_5.5rem_8rem_8.5rem_5.75rem] md:gap-x-3";

function Cell({
  label,
  name,
  error,
  className,
  align,
  ...props
}: {
  label: string;
  name: string;
  error?: string;
  align?: "right";
} & Omit<InputHTMLAttributes<HTMLInputElement>, "name">) {
  const id = useId();
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <label htmlFor={id} className="text-xs text-steel md:sr-only">
        {label}
      </label>
      <input
        id={id}
        aria-label={name}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        autoComplete="off"
        className={cn(control, "min-h-11 sm:min-h-10", align === "right" && "text-right tnum")}
        {...props}
      />
      {error && (
        <p id={`${id}-error`} className="flex gap-1 text-xs font-medium text-alert">
          <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
          {error}
        </p>
      )}
    </div>
  );
}

export function LinesHead() {
  return (
    <div
      aria-hidden
      className={cn(
        "hidden border-y border-line px-5 py-2 text-xs text-steel sm:px-6 md:grid",
        COLUMNS,
      )}
    >
      <span>№</span>
      <span>Что поставляете</span>
      <span>Ед.</span>
      <span className="text-right">Кол-во</span>
      <span className="text-right">Закупка за ед., ₸</span>
      <span className="text-right">Сумма</span>
      <span />
    </div>
  );
}

export function LineRow({
  line,
  index,
  cost,
  errors,
  removable,
  onChange,
  onRemove,
}: {
  line: CalcLineDraft;
  index: number;
  cost: number | null | undefined;
  errors: { name?: string; quantity?: string };
  removable: boolean;
  onChange: (patch: Partial<CalcLineDraft>) => void;
  onRemove: () => void;
}) {
  const [showSpec, setShowSpec] = useState(() => Boolean(line.spec.trim()));
  const number = index + 1;
  return (
    <li
      className={cn(
        "grid grid-cols-6 gap-x-3 gap-y-2 px-5 py-3 sm:px-6 md:items-start md:gap-y-2",
        COLUMNS,
      )}
    >
      <span className="hidden pt-2.5 text-sm text-steel tnum md:block">{number}</span>
      <Cell
        className="col-span-6 md:col-span-1"
        label={`Строка ${number}: наименование`}
        name={`Наименование, строка ${number}`}
        value={line.name}
        maxLength={300}
        error={errors.name}
        onChange={(event) => onChange({ name: event.target.value })}
      />
      <Cell
        className="col-span-2 md:col-span-1"
        label="Ед."
        name={`Единица, строка ${number}`}
        value={line.unit}
        maxLength={20}
        onChange={(event) => onChange({ unit: event.target.value })}
      />
      <Cell
        className="col-span-2 md:col-span-1"
        label="Кол-во"
        name={`Количество, строка ${number}`}
        inputMode="decimal"
        align="right"
        value={line.quantity}
        maxLength={16}
        error={errors.quantity}
        onChange={(event) => onChange({ quantity: event.target.value })}
      />
      <Cell
        className="col-span-2 md:col-span-1"
        label="Закупка, ₸"
        name={`Закупочная цена за единицу, строка ${number}`}
        inputMode="numeric"
        align="right"
        value={line.unitCost}
        maxLength={20}
        onChange={(event) => onChange({ unitCost: event.target.value })}
        onBlur={() => onChange({ unitCost: formatMoneyInput(parseMoney(line.unitCost)) })}
      />
      <p className="col-span-4 flex items-baseline gap-2 self-center md:col-span-1 md:block md:self-start md:pt-2.5 md:text-right">
        <span className="text-xs text-steel md:sr-only">Сумма</span>
        <span
          className={cn(
            "font-semibold whitespace-nowrap tnum",
            (cost === null || cost === undefined) && "font-normal text-steel",
          )}
        >
          {cost === null || cost === undefined ? "—" : money(cost)}
        </span>
      </p>
      <div className="col-span-2 flex justify-end gap-1 md:col-span-1">
        <Button
          variant="ghost"
          aria-expanded={showSpec}
          aria-label={`Характеристики для спецификации, строка ${number}`}
          title="Характеристики для спецификации"
          className={cn("w-11 px-0", line.spec.trim() && "text-sky-deep")}
          onClick={() => setShowSpec(!showSpec)}
        >
          <ListPlus aria-hidden />
        </Button>
        <Button
          variant="ghost"
          className="w-11 px-0"
          aria-label={`Убрать строку ${number}`}
          disabled={!removable}
          onClick={onRemove}
        >
          <Trash2 aria-hidden />
        </Button>
      </div>
      {showSpec && (
        <TextArea
          label="Характеристики для спецификации"
          optional
          className="col-span-6 md:col-start-2 md:col-end-6"
          rows={2}
          maxLength={2000}
          value={line.spec}
          onChange={(event) => onChange({ spec: event.target.value })}
        />
      )}
    </li>
  );
}
