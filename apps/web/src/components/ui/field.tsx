import { CircleAlert } from "lucide-react";
import {
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";

import { cn } from "@/lib/utils";

export const control =
  "w-full min-w-0 rounded-md border border-control/70 bg-paper px-3 text-base text-ink transition-colors hover:border-ink focus-visible:border-sky-deep disabled:bg-mist disabled:text-steel aria-invalid:border-alert";

/** Счётчик появляется, когда до предела осталось меньше пятой части. */
const COUNTER_FROM = 0.8;

type Common = {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  /** Подпись «необязательно» рядом с названием поля. */
  optional?: boolean;
};

function remaining(value: unknown, max: number | undefined): number | null {
  if (typeof value !== "string" || !max || value.length < max * COUNTER_FROM) return null;
  return Math.max(0, max - value.length);
}

/** Ставит курсор, когда поле появилось и разблокировано: после сохранения это бывает не в первом кадре. */
export function focusWhenReady(find: () => HTMLElement | null | undefined, frames = 30) {
  requestAnimationFrame(() => {
    const target = find();
    if (target && !target.matches(":disabled")) target.focus();
    else if (frames > 1) focusWhenReady(find, frames - 1);
  });
}

/** После неудачной проверки ставит курсор в первое поле с ошибкой. */
export function focusFirstError(form: HTMLFormElement) {
  focusWhenReady(() => form.querySelector<HTMLElement>('[aria-invalid="true"]'));
}

function Frame({
  id,
  label,
  hint,
  error,
  optional,
  left,
  className,
  children,
}: Common & { id: string; left?: number | null; className?: string; children: ReactNode }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {label}
        {optional && <span className="font-normal text-steel"> (необязательно)</span>}
      </label>
      {children}
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-steel">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="flex gap-1.5 text-xs font-medium text-alert">
          <CircleAlert className="mt-px size-4 shrink-0" aria-hidden />
          <span className="min-w-0">{error}</span>
        </p>
      )}
      {left !== null && left !== undefined && (
        <p className="text-xs text-steel tnum">Осталось символов: {left}</p>
      )}
    </div>
  );
}

function describedBy(id: string, hint: ReactNode, error?: string | null) {
  return (
    [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") ||
    undefined
  );
}

export function TextField({
  id: propId,
  label,
  hint,
  error,
  optional,
  unit,
  className,
  ...props
}: Common & { unit?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const generatedId = useId();
  const id = propId ?? generatedId;
  const input = (
    <input
      id={id}
      className={cn(control, "min-h-11 sm:min-h-10", unit && "pr-11 tnum")}
      aria-invalid={error ? true : undefined}
      aria-describedby={describedBy(id, hint, error)}
      {...props}
    />
  );
  return (
    <Frame
      id={id}
      label={label}
      hint={hint}
      error={error}
      optional={optional}
      left={remaining(props.value, props.maxLength)}
      className={className}
    >
      {unit ? (
        <div className="relative">
          {input}
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-steel"
          >
            {unit}
          </span>
        </div>
      ) : (
        input
      )}
    </Frame>
  );
}

export function TextArea({
  id: propId,
  label,
  hint,
  error,
  optional,
  className,
  rows = 3,
  ...props
}: Common & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const generatedId = useId();
  const id = propId ?? generatedId;
  return (
    <Frame
      id={id}
      label={label}
      hint={hint}
      error={error}
      optional={optional}
      left={remaining(props.value, props.maxLength)}
      className={className}
    >
      <textarea
        id={id}
        rows={rows}
        className={cn(control, "field-sizing-content max-h-80 py-2 leading-normal")}
        style={{ minHeight: `calc(${rows}lh + 1.125rem)` }}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, hint, error)}
        {...props}
      />
    </Frame>
  );
}

export function SelectField({
  id: propId,
  label,
  hint,
  error,
  optional,
  className,
  children,
  ...props
}: Common & SelectHTMLAttributes<HTMLSelectElement>) {
  const generatedId = useId();
  const id = propId ?? generatedId;
  return (
    <Frame
      id={id}
      label={label}
      hint={hint}
      error={error}
      optional={optional}
      className={className}
    >
      <select
        id={id}
        className={cn(control, "min-h-11 caret pr-9 sm:min-h-10")}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, hint, error)}
        {...props}
      >
        {children}
      </select>
    </Frame>
  );
}
