"use client";

import { useState } from "react";
import useSWR from "swr";

import { useSession } from "@/components/shell/session";
import { FormError } from "@/components/ui/page";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

/** Тот же сервис, что «Самопроверка бота» в автоматизациях, рядом с отчётом проверки. */
export function SelfCheck() {
  const { isOwner } = useSession();
  const { data, mutate } = useSWR(isOwner ? "/automations" : null, () =>
    unwrap(api.GET("/automations")),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const item = data?.find(({ kind }) => kind === "self_check");
  if (!item) return null;

  async function change(enabled: boolean) {
    setBusy(true);
    setError(null);
    try {
      await unwrap(
        api.PUT("/automations/{kind}", {
          params: { path: { kind: "self_check" } },
          body: { enabled },
        }),
      );
      await mutate();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 border-t border-line pt-2">
      <Switch
        checked={item.enabled}
        disabled={busy}
        onChange={(next) => void change(next)}
        label="Проверять самому после изменений"
        hint="Не чаще раза в день. Напишем в Telegram, только если бот ошибся."
      />
      <FormError error={error} />
    </div>
  );
}
