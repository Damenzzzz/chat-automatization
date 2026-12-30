"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { useFieldGuard } from "@/components/ui/field-guard";
import { cn } from "@/lib/utils";

/**
 * Панель рядом с рабочим списком: на широком экране стоит справа и не закрывает сетку,
 * на телефоне выезжает снизу листом. Escape и «Закрыть» возвращают к списку.
 */
export function SidePanel({
  title,
  onClose,
  busy = false,
  children,
  className,
}: {
  title: ReactNode;
  onClose: () => void;
  busy?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const panel = useRef<HTMLElement>(null);
  const { watch, mayClose } = useFieldGuard(panel);
  const close = () => {
    if (mayClose()) onClose();
  };
  const closeRef = useRef(close);

  useEffect(() => {
    closeRef.current = close;
  });

  useEffect(() => {
    heading.current?.focus();
  }, [title]);

  useEffect(() => {
    if (busy) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") closeRef.current();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy]);

  return (
    <>
      <div
        aria-hidden
        className="fixed inset-0 z-40 bg-ink/40 lg:hidden"
        onClick={() => !busy && close()}
      />
      <section
        ref={panel}
        {...watch}
        role="dialog"
        aria-modal={false}
        aria-labelledby={titleId}
        className={cn(
          "fixed inset-x-0 bottom-0 z-50 max-h-[88dvh] overflow-y-auto rounded-t-[28px] bg-paper px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-ink",
          "lg:sticky lg:top-4 lg:z-auto lg:max-h-[calc(100dvh-2rem)] lg:self-start lg:rounded-[20px] lg:p-6",
          className,
        )}
      >
        <div aria-hidden className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-haze lg:hidden" />
        <div className="mb-4 flex items-start justify-between gap-3">
          <h2
            ref={heading}
            id={titleId}
            tabIndex={-1}
            className="pt-1.5 text-xl wrap-anywhere outline-none"
          >
            {title}
          </h2>
          <Button
            variant="ghost"
            className="w-11 shrink-0 px-0"
            aria-label="Закрыть"
            disabled={busy}
            onClick={close}
          >
            <X aria-hidden />
          </Button>
        </div>
        {children}
      </section>
    </>
  );
}
