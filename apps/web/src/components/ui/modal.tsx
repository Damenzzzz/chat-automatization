"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";

import { Button } from "./button";

export function Modal({
  title,
  onClose,
  busy = false,
  children,
}: {
  title: string;
  onClose: () => void;
  busy?: boolean;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[min(32rem,calc(100%-2rem))] max-w-none panel p-5 text-ink backdrop:bg-ink/60"
    >
      <div className="mb-4 flex items-start justify-between gap-3">
        <h2 id={titleId} className="pt-2 text-lg wrap-anywhere">
          {title}
        </h2>
        <Button
          variant="ghost"
          className="w-11 shrink-0 px-0"
          aria-label="Закрыть"
          disabled={busy}
          onClick={() => dialog.current?.close()}
        >
          <X aria-hidden />
        </Button>
      </div>
      {children}
    </dialog>
  );
}
