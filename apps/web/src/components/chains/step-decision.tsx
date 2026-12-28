"use client";

import { useState } from "react";
import { useSWRConfig } from "swr";

import { Button } from "@/components/ui/button";
import { TextArea } from "@/components/ui/field";
import { FormError } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { ApiError, unwrap } from "@/lib/api/errors";
import { cn } from "@/lib/utils";

import { TEXT_MAX, type Step } from "./catalog";

export function refreshChains(mutate: ReturnType<typeof useSWRConfig>["mutate"]) {
  return mutate((key) => typeof key === "string" && key.startsWith("/chains"));
}

/** Решение по шагу, который ждёт владельца: поправить текст и отправить или пропустить. */
export function StepDecision({
  step,
  compact = false,
  className,
}: {
  step: Step;
  compact?: boolean;
  className?: string;
}) {
  const { mutate } = useSWRConfig();
  const [text, setText] = useState(step.message ?? "");
  const [busy, setBusy] = useState<"approve" | "dismiss" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const message = step.message !== null;
  const trimmed = text.trim();
  const label = step.customer?.name
    ? `Сообщение для ${step.customer.name}`
    : "Сообщение покупателю";

  async function decide(kind: "approve" | "dismiss") {
    setBusy(kind);
    setError(null);
    const path = { params: { path: { step_id: step.id } } };
    try {
      if (kind === "approve") {
        await unwrap(
          api.POST("/chains/steps/{step_id}/approve", {
            ...path,
            body: message && trimmed !== step.message ? { text: trimmed } : undefined,
          }),
        );
      } else {
        await unwrap(api.POST("/chains/steps/{step_id}/dismiss", path));
      }
      await refreshChains(mutate);
    } catch (failure) {
      setError(failure);
      if (failure instanceof ApiError && failure.code === "step_decided") {
        void refreshChains(mutate);
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      {message && (
        <TextArea
          label={label}
          className={cn(compact && "[&>label]:sr-only")}
          rows={compact ? 2 : 3}
          maxLength={TEXT_MAX}
          value={text}
          disabled={busy !== null}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && trimmed) {
              event.preventDefault();
              void decide("approve");
            }
          }}
        />
      )}
      <FormError error={error} />
      <div className="flex flex-wrap gap-2">
        <Button
          className={cn(compact && "px-3")}
          loading={busy === "approve"}
          disabled={busy !== null || (message && !trimmed)}
          onClick={() => void decide("approve")}
        >
          {message ? "Отправить" : "Готово"}
        </Button>
        <Button
          variant="ghost"
          className={cn(compact && "px-3")}
          loading={busy === "dismiss"}
          disabled={busy !== null}
          aria-label={`Пропустить: ${step.title}`}
          onClick={() => void decide("dismiss")}
        >
          Пропустить
        </Button>
      </div>
    </div>
  );
}
