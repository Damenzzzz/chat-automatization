"use client";

import { Pause, Play } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { api } from "@/lib/api/client";
import { errorText, unwrap } from "@/lib/api/errors";
import { cn } from "@/lib/utils";

import { BOT_TITLES, useBotState } from "./bot-state";
import { useSession } from "./session";

const line = "mt-0.5 flex min-h-7 items-center text-xs text-frame-muted max-lg:min-h-11";

export function BotCard({ onNavigate }: { onNavigate?: () => void }) {
  const { shop, isOwner, isAdmin, refresh } = useSession();
  const { data: state, mutate } = useBotState();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  if (!shop || isAdmin) return null;
  const paused = shop.bot_paused;
  const known = state?.status === "paused" && !paused ? undefined : state?.status;
  const status = paused ? "paused" : known;
  const action = paused ? "Включить бота" : "Поставить на паузу";

  async function toggle() {
    setBusy(true);
    setFailed(null);
    try {
      await unwrap(api.PATCH("/shop", { body: { bot_paused: !paused } }));
      refresh();
      void mutate();
    } catch (error) {
      setFailed(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  const link = (href: string, text: string, strong = false) => (
    <Link
      href={href}
      onClick={onNavigate}
      className={cn(
        line,
        "underline-offset-2 hover:text-frame-ink hover:underline",
        strong && "font-semibold text-frame-ink underline",
      )}
    >
      {text}
    </Link>
  );

  return (
    <section
      aria-label="Состояние бота"
      className="mx-3 mb-2 rounded-lg bg-frame-hover px-3 py-1.5"
    >
      <div className="flex min-h-8 items-center gap-2">
        <span
          aria-hidden
          className={cn(
            "size-2.5 shrink-0 rounded-full",
            status === "answering" ? "bg-paper" : status ? "bg-sun" : "bg-frame-line",
          )}
        />
        <p className="flex-1 truncate text-sm font-semibold text-frame-ink">
          {status ? BOT_TITLES[status] : "Бот"}
        </p>
        {isOwner && (paused || status !== "no_channel") && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void toggle()}
            aria-label={action}
            title={action}
            className="-mr-2 flex size-8 items-center justify-center rounded-md text-frame-ink hover:bg-frame disabled:opacity-60 max-lg:size-11"
          >
            {paused ? (
              <Play className="size-4" aria-hidden />
            ) : (
              <Pause className="size-4" aria-hidden />
            )}
          </button>
        )}
      </div>
      {status === "no_channel" && isOwner && link("/channels", "Подключить канал", true)}
      {status === "no_balance" && isOwner && link("/balance", "Пополнить баланс", true)}
      {!isOwner && status && status !== "answering" && (
        <p className={line}>Покупателям отвечаете вы</p>
      )}
      {failed && <p className="pb-1 text-xs font-medium text-frame-ink">{failed}</p>}
    </section>
  );
}
