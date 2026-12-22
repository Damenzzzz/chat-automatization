import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** Переключатель «включено / выключено» с подписью. Вся строка — цель нажатия. */
export function Switch({
  checked,
  onChange,
  label,
  hint,
  disabled,
  className,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "flex min-h-11 w-full items-center justify-between gap-4 rounded-md py-2 text-left disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-10",
        className,
      )}
    >
      <span className="min-w-0">
        <span className="block text-sm font-medium text-ink">{label}</span>
        {hint && <span className="mt-0.5 block text-sm text-steel">{hint}</span>}
      </span>
      <span
        aria-hidden
        className={cn(
          "relative h-6 w-11 shrink-0 rounded-full transition-colors",
          checked ? "bg-sky" : "bg-haze",
        )}
      >
        <span
          className={cn(
            "absolute top-0.5 left-0.5 size-5 rounded-full bg-paper shadow-[inset_0_-2px_0_rgb(20_33_61/0.18)] transition-transform",
            checked && "translate-x-5",
          )}
        />
      </span>
    </button>
  );
}
