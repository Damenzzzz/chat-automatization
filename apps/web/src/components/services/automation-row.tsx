"use client";

import { ChevronDown, Zap } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useSWRConfig } from "swr";

import { useSession } from "@/components/shell/session";
import { buttonVariants } from "@/components/ui/button";
import { FormError } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { whenShort } from "@/lib/format";
import { cn } from "@/lib/utils";

import { BOT, ICONS, schedule, type Automation, type Kind } from "./catalog";
import { ServicePanel } from "./service-panel";
import { Toggle } from "./toggle";

export const FOR_CUSTOMER: string[] = [BOT, "followup", "booking_reminders"];

function Row({
  icon: Icon,
  title,
  text,
  when,
  side,
  children,
}: {
  icon: (typeof ICONS)[keyof typeof ICONS];
  title: string;
  text: string;
  when: ReactNode;
  side: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="border-b border-line py-4 last:border-b-0">
      <div className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-3 sm:grid-cols-[1.25rem_minmax(0,1fr)_auto] sm:gap-x-4">
        <Icon className="mt-1 size-5 text-steel" aria-hidden />
        <div className="min-w-0">
          <h3 className="text-base">{title}</h3>
          <p className="mt-0.5 max-w-2xl text-sm break-words">{text}</p>
          <p className="mt-1 text-sm text-steel">{when}</p>
        </div>
        <div className="col-start-2 mt-2 flex flex-wrap items-center gap-2 sm:col-start-3 sm:row-start-1 sm:mt-0 sm:flex-col sm:items-end">
          {side}
        </div>
      </div>
      {children}
    </li>
  );
}

export function BotRow() {
  const { shop } = useSession();
  return (
    <Row
      icon={ICONS[BOT]}
      title="Бот-консультант"
      text="Отвечает покупателям по каталогу и базе знаний, оформляет заявки."
      when={
        shop?.bot_paused ? (
          <span className="font-medium text-ink">На паузе: отвечают менеджеры.</span>
        ) : (
          "Круглые сутки, во всех подключённых каналах."
        )
      }
      side={
        <Link href="/bot" className={buttonVariants({ variant: "secondary" })}>
          Настроить бота
        </Link>
      }
    />
  );
}

export function AutomationRow({
  item,
  open,
  onOpen,
}: {
  item: Automation;
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  const { isOwner } = useSession();
  const { mutate } = useSWRConfig();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const panelId = `automation-${item.kind}`;

  async function toggle(enabled: boolean) {
    setBusy(true);
    setError(null);
    try {
      await unwrap(
        api.PUT("/automations/{kind}", {
          params: { path: { kind: item.kind } },
          body: { enabled },
        }),
      );
      await mutate("/automations");
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Row
      icon={ICONS[item.kind as Kind] ?? Zap}
      title={item.title}
      text={item.description}
      when={
        <>
          {schedule(item) &&
            `${item.enabled ? "Срабатывает" : "Когда включите, будет срабатывать"} ${schedule(item)}.`}
          {item.last_run_at
            ? ` Последний раз ${whenShort(item.last_run_at).replace(/\.?$/, ".")}`
            : ""}
          {item.pending > 0 && (
            <span className="mt-1.5 flex w-fit rounded-full bg-sun-soft px-2 py-0.5 font-medium text-ink tnum">
              Ждут решения: {item.pending}
            </span>
          )}
        </>
      }
      side={
        <>
          <Toggle
            checked={item.enabled}
            disabled={!isOwner || busy}
            label={`${item.title}: включить или выключить`}
            onChange={(next) => void toggle(next)}
          />
          <button
            type="button"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => onOpen(!open)}
            className={cn(buttonVariants({ variant: "ghost" }), "px-3")}
          >
            {open ? "Свернуть" : "Настроить"}
            <ChevronDown className={cn("transition-transform", open && "rotate-180")} aria-hidden />
          </button>
        </>
      }
    >
      <FormError error={error} />
      {open && (
        <div id={panelId} className="mt-4 rounded-lg bg-mist p-4 sm:ml-8 sm:p-5">
          <ServicePanel item={item} />
        </div>
      )}
    </Row>
  );
}
