"use client";

import { X } from "lucide-react";
import { useId, useLayoutEffect, useRef, type ReactNode } from "react";

import { cn } from "@/lib/utils";

import { Button } from "./button";
import { insideBox, useFieldGuard } from "./field-guard";

/** На широком экране — окно по центру, на телефоне — лист снизу. */
export function Modal({
  title,
  onClose,
  busy = false,
  children,
  className,
}: {
  title: string;
  onClose: () => void;
  busy?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const { watch, mayClose } = useFieldGuard(dialog);
  /** Нажали внутри, отпустили снаружи — это выделение текста, а не закрытие. */
  const pressedInside = useRef(false);

  // Кабинет держит прежние страницы скрытыми: незакрытое окно заблокировало бы следующую.
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element?.open) element?.showModal();
    return () => {
      if (element?.open) element.close();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onClose={() => {
        if (!dialog.current?.open) onClose();
      }}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        if (busy || !mayClose()) event.preventDefault();
      }}
      {...watch}
      onPointerDown={(event) => {
        pressedInside.current =
          event.target !== event.currentTarget || insideBox(event.currentTarget, event);
      }}
      onClick={(event) => {
        const inside = pressedInside.current || insideBox(event.currentTarget, event);
        pressedInside.current = false;
        if (event.target !== event.currentTarget || inside || busy) return;
        if (mayClose()) dialog.current?.close();
      }}
      className={cn(
        "m-auto max-h-[calc(100dvh-2rem)] w-[min(32rem,calc(100%-2rem))] max-w-none animate-sheet overflow-y-auto overscroll-contain rounded-[28px] bg-paper p-6 text-ink",
        "max-sm:mb-0 max-sm:max-h-[92dvh] max-sm:w-full max-sm:rounded-b-none max-sm:px-4 max-sm:pt-3 max-sm:pb-[calc(1.25rem+env(safe-area-inset-bottom))] [&_[data-form-footer]]:bottom-0",
        className,
      )}
    >
      <div aria-hidden className="mx-auto mb-2 h-1 w-10 rounded-full bg-haze sm:hidden" />
      <div className="mb-4 flex items-start justify-between gap-3">
        <h2 id={titleId} className="pt-1.5 text-xl wrap-anywhere">
          {title}
        </h2>
        <Button
          variant="ghost"
          className="-mr-2 w-11 shrink-0 px-0"
          aria-label="Закрыть"
          disabled={busy}
          onClick={() => {
            if (mayClose()) dialog.current?.close();
          }}
        >
          <X aria-hidden />
        </Button>
      </div>
      {children}
    </dialog>
  );
}
