"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import useSWR from "swr";

import { useSession } from "@/components/shell/session";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/field";
import { Empty, LoadError, Loading } from "@/components/ui/page";
import { SkeletonRows } from "@/components/ui/skeleton";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, whenShort } from "@/lib/format";
import { withParam } from "@/lib/record-param";
import { cn } from "@/lib/utils";

import { CHAINS_KEY, STATUS_LABEL, type ChainKind, type Step, type StepStatus } from "./catalog";
import { StepDecision } from "./step-decision";

export const PAGE_SIZE = 20;

const STATUSES = Object.keys(STATUS_LABEL) as StepStatus[];

const LINK_LABEL: Record<string, string> = {
  lead: "Открыть заявку",
  appointment: "Открыть запись",
  post: "Открыть пост",
  product: "Открыть товар",
  tender: "Открыть лот",
  unanswered: "Ответить на вопрос",
  catalog: "Открыть каталог",
};

export function stepsKey(query: { status?: string; chain?: string; offset: number }): string {
  return `/chains/steps?status=${query.status ?? ""}&chain=${query.chain ?? ""}&offset=${query.offset}`;
}

function StatusMark({ status }: { status: StepStatus }) {
  return (
    <span
      className={cn(
        "inline-flex w-fit items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap",
        status === "needs_owner" && "bg-sun-soft text-ink",
        status === "scheduled" && "bg-sky-soft text-ink",
        status === "failed" && "bg-alert-soft text-ink",
        (status === "done" || status === "skipped" || status === "dismissed") &&
          "bg-mist text-steel",
      )}
    >
      {status === "needs_owner" && <span aria-hidden className="size-1.5 rounded-full bg-sun" />}
      {STATUS_LABEL[status]}
    </span>
  );
}

function when(step: Step): string {
  if (step.done_at) return whenShort(step.done_at);
  if (step.status === "scheduled") return `на ${whenShort(step.due_at)}`;
  return whenShort(step.due_at);
}

function StepRow({ step, chain, editable }: { step: Step; chain?: string; editable: boolean }) {
  const links = [
    step.link && { href: step.link.href, label: LINK_LABEL[step.link.type] ?? "Открыть" },
    step.customer && {
      href: `/customers?id=${step.customer.id}`,
      label: step.customer.name || "Покупатель",
    },
  ].filter(Boolean) as { href: string; label: string }[];

  return (
    <li
      className={cn(
        "grid gap-x-6 gap-y-3 border-b border-line py-4 last:border-b-0",
        step.status === "needs_owner" && "lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]",
      )}
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="text-base break-words">{step.title}</h3>
          <StatusMark status={step.status} />
          <span className="text-sm text-steel tnum">{when(step)}</span>
        </div>
        {chain && <p className="text-sm text-steel">Цепочка «{chain}»</p>}
        <p className="mt-1 text-sm break-words">{step.summary}</p>
        {step.reason && <p className="mt-0.5 text-sm break-words text-steel">{step.reason}</p>}
        {step.message && step.status !== "needs_owner" && (
          <p className="mt-2 max-w-xl rounded-lg rounded-tl-sm bg-sky-soft p-3 text-sm break-words whitespace-pre-wrap">
            {step.message}
          </p>
        )}
        {links.length > 0 && (
          <p className="mt-1 flex flex-wrap gap-x-4">
            {links.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className="inline-flex min-h-11 items-center text-sm font-medium break-words text-sky-deep underline underline-offset-4 sm:min-h-8"
              >
                {link.label}
              </Link>
            ))}
          </p>
        )}
      </div>
      {step.status === "needs_owner" && editable && <StepDecision key={step.id} step={step} />}
    </li>
  );
}

export function StepLog() {
  const { me } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const status = (STATUSES as string[]).includes(params.get("status") ?? "")
    ? (params.get("status") as StepStatus)
    : undefined;
  const chain = params.get("chain") || undefined;
  const [page, setPage] = useState({ filter: `${status}|${chain}`, offset: 0 });
  const offset = page.filter === `${status}|${chain}` ? page.offset : 0;
  const chains = useSWR(CHAINS_KEY, () => unwrap(api.GET("/chains")));
  const { data, error, isLoading, mutate } = useSWR(
    stepsKey({ status, chain, offset }),
    () =>
      unwrap(
        api.GET("/chains/steps", {
          params: {
            query: { status, chain: chain as ChainKind | undefined, limit: PAGE_SIZE, offset },
          },
        }),
      ),
    { keepPreviousData: true },
  );
  const titles = Object.fromEntries((chains.data ?? []).map((item) => [item.kind, item.title]));
  const editable = Boolean(me && !me.demo);
  const filtered = Boolean(status || chain);

  function filter(key: "status" | "chain", value: string) {
    const query = withParam(params.toString(), key, value || null);
    router.replace(`${pathname}?${query}`, { scroll: false });
  }

  function go(next: number) {
    setPage({ filter: `${status}|${chain}`, offset: next });
  }

  const total = data?.total ?? 0;
  const items = data?.items ?? [];

  return (
    <section aria-label="Журнал шагов">
      <div className="mb-4 grid max-w-2xl gap-3 sm:grid-cols-2">
        <SelectField
          label="Что показать"
          value={status ?? ""}
          onChange={(event) => filter("status", event.target.value)}
        >
          <option value="">Все шаги</option>
          {STATUSES.map((key) => (
            <option key={key} value={key}>
              {STATUS_LABEL[key]}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Цепочка"
          value={chain ?? ""}
          onChange={(event) => filter("chain", event.target.value)}
        >
          <option value="">Все цепочки</option>
          {(chains.data ?? []).map((item) => (
            <option key={item.kind} value={item.kind}>
              {item.title}
            </option>
          ))}
        </SelectField>
      </div>
      {error ? <LoadError error={error} retry={() => void mutate()} /> : null}
      {isLoading && !data && (
        <>
          <Loading label="Загружаем журнал" className="pb-2" />
          <SkeletonRows rows={4} className="panel px-4 sm:px-6" />
        </>
      )}
      {data && items.length === 0 && filtered && (
        <Empty
          title="Таких шагов нет"
          action={
            <Button
              variant="secondary"
              onClick={() => router.replace(`${pathname}?tab=log`, { scroll: false })}
            >
              Показать все шаги
            </Button>
          }
        >
          Попробуйте другой фильтр.
        </Empty>
      )}
      {data && items.length === 0 && !filtered && (
        <Empty title="Журнал пока пуст">
          Здесь появится каждый шаг включённых цепочек: что магазин сделал сам и что ждёт вас.
        </Empty>
      )}
      {items.length > 0 && (
        <>
          <ul className="panel px-4 sm:px-6" aria-label="Шаги цепочек">
            {items.map((step) => (
              <StepRow key={step.id} step={step} chain={titles[step.chain]} editable={editable} />
            ))}
          </ul>
          <nav
            aria-label="Страницы журнала"
            className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2"
          >
            <p className="text-sm text-steel tnum">
              {count(offset + 1)}–{count(offset + items.length)} из {count(total)}
            </p>
            {total > PAGE_SIZE && (
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  disabled={offset === 0}
                  onClick={() => go(Math.max(0, offset - PAGE_SIZE))}
                >
                  Назад
                </Button>
                <Button
                  variant="secondary"
                  disabled={offset + PAGE_SIZE >= total}
                  onClick={() => go(offset + PAGE_SIZE)}
                >
                  Дальше
                </Button>
              </div>
            )}
          </nav>
        </>
      )}
    </section>
  );
}
