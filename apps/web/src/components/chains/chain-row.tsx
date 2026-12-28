"use client";

import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useSWRConfig } from "swr";

import { buttonVariants } from "@/components/ui/button";
import { FormError } from "@/components/ui/page";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { cn } from "@/lib/utils";

import { CHAINS_KEY, firedText, logHref, type Chain, type Settings } from "./catalog";
import { ChainPath } from "./chain-path";
import { ChainSettings } from "./chain-settings";

export function ChainRow({
  chain,
  waiting,
  open,
  editable,
  readOnlyNote,
  onOpen,
}: {
  chain: Chain;
  waiting: number;
  open: boolean;
  editable: boolean;
  readOnlyNote: string;
  onOpen: (open: boolean) => void;
}) {
  const { mutate } = useSWRConfig();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [draw, setDraw] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [preview, setPreview] = useState<Settings | undefined>(undefined);
  const shown = { ...chain, enabled: enabled ?? chain.enabled };
  const panelId = `chain-${chain.kind}`;

  async function toggle(next: boolean) {
    setBusy(true);
    setError(null);
    setEnabled(next);
    if (next) setDraw((count) => count + 1);
    try {
      await unwrap(
        api.PUT("/chains/{kind}", {
          params: { path: { kind: chain.kind } },
          body: { enabled: next },
        }),
      );
      await mutate(CHAINS_KEY);
    } catch (failure) {
      setError(failure);
    } finally {
      setEnabled(null);
      setBusy(false);
    }
  }

  return (
    <li
      className="border-b border-line py-5 last:border-b-0"
      data-enabled={shown.enabled}
      data-chain={chain.kind}
    >
      <div className="grid gap-x-6 gap-y-3 sm:grid-cols-[minmax(0,1fr)_auto]">
        <ChainPath key={draw} chain={shown} settings={preview} draw={draw > 0} />
        <Switch
          checked={shown.enabled}
          disabled={!editable || busy}
          onChange={(next) => void toggle(next)}
          className="w-full gap-3 self-start sm:w-auto sm:justify-end sm:py-0"
          label={
            <>
              <span className="sr-only">{chain.title}: </span>
              {shown.enabled ? "Включена" : "Выключена"}
            </>
          }
        />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        {(waiting === 0 || shown.stats.done_30d > 0) && (
          <span className="text-steel tnum">{firedText(shown)}</span>
        )}
        {waiting > 0 && (
          <Link
            href={logHref({ chain: chain.kind, status: "needs_owner" })}
            className="inline-flex min-h-11 items-center gap-1.5 font-medium text-ink underline decoration-sun decoration-2 underline-offset-4 sm:min-h-0"
          >
            <span aria-hidden className="size-2 rounded-full bg-sun" />
            Ждёт вас: {waiting}
          </Link>
        )}
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => {
            if (open) setPreview(undefined);
            onOpen(!open);
          }}
          className={cn(buttonVariants({ variant: "ghost" }), "-ml-2 px-2 sm:ml-auto")}
        >
          {open ? "Свернуть" : editable ? "Настроить" : "Настройки"}
          <ChevronDown className={cn("transition-transform", open && "rotate-180")} aria-hidden />
        </button>
      </div>
      <FormError error={error} />
      {open && (
        <div id={panelId} className="mt-3 rounded-lg bg-mist p-4 sm:p-5">
          <ChainSettings
            chain={chain}
            editable={editable}
            readOnlyNote={readOnlyNote}
            onPreview={setPreview}
          />
        </div>
      )}
    </li>
  );
}
