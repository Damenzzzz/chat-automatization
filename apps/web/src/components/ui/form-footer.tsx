"use client";

import { Check } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

import { cn } from "@/lib/utils";

import { Button } from "./button";

const LEAVE = "Изменения не сохранены. Уйти со страницы?";
export const CLOSE = "Изменения не сохранены. Закрыть без сохранения?";
const unsaved = new Set<object>();

/** Для переходов не по ссылке: `false` — человек решил остаться с правками. */
export function confirmLeave(question = LEAVE): boolean {
  return unsaved.size === 0 || window.confirm(question);
}

/** Не даёт потерять правки: спрашивает при закрытии вкладки и при переходе по ссылке. */
export function useUnsavedGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const mark = {};
    unsaved.add(mark);
    const beforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]");
      if (!(link instanceof HTMLAnchorElement) || link.target === "_blank") return;
      if (link.hasAttribute("download") || link.getAttribute("href")?.startsWith("#")) return;
      if (window.confirm(LEAVE)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      unsaved.delete(mark);
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty]);
}

/** Низ формы: пока есть правки, полоса с кнопкой прилипает к экрану. ⌘S сохраняет. */
export function FormFooter({
  dirty,
  busy,
  saved,
  saveLabel = "Сохранить",
  savedLabel = "Сохранено",
  onReset,
  children,
}: {
  dirty: boolean;
  busy: boolean;
  saved?: boolean;
  saveLabel?: string;
  savedLabel?: string;
  onReset?: () => void;
  children?: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  useUnsavedGuard(dirty && !busy);

  useEffect(() => {
    if (!dirty || busy) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.code !== "KeyS") return;
      const form = root.current?.closest("form");
      if (!form || !form.contains(document.activeElement)) return;
      event.preventDefault();
      form.requestSubmit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dirty, busy]);

  return (
    <div
      ref={root}
      data-form-footer=""
      data-dirty={dirty || undefined}
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-2",
        dirty &&
          "sticky bottom-3 z-10 -mx-2 rounded-lg border border-line bg-paper p-2 shadow-[0_8px_24px_-12px_rgb(19_32_59/0.35)] max-lg:bottom-[calc(4.25rem+env(safe-area-inset-bottom))]",
      )}
    >
      {children}
      <Button type="submit" loading={busy}>
        {saveLabel}
      </Button>
      {dirty && onReset && (
        <Button variant="ghost" disabled={busy} onClick={onReset}>
          Отменить правки
        </Button>
      )}
      <p role="status" className="flex items-center gap-1.5 text-sm text-steel">
        {dirty ? (
          "Есть несохранённые правки"
        ) : saved ? (
          <>
            <Check className="size-4 text-sky-deep" aria-hidden />
            {savedLabel}
          </>
        ) : null}
      </p>
    </div>
  );
}
