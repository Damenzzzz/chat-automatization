"use client";

import dynamic from "next/dynamic";
import { useState, type ReactNode } from "react";
import useSWR from "swr";

import type { TenantActionKind } from "@/app/(app)/admin/tenant-action";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Empty, LoadError, Loading, Section } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, dollars, fullDate, money } from "@/lib/format";
import { cn } from "@/lib/utils";

import { RevenueChart } from "./revenue-chart";

const TenantAction = dynamic(() =>
  import("@/app/(app)/admin/tenant-action").then((mod) => mod.TenantAction),
);
const TenantUsage = dynamic(
  () => import("@/app/(app)/admin/tenant-usage").then((mod) => mod.TenantUsage),
  { loading: () => <Loading label="Загружаем расход и маржу" /> },
);

const PERIODS = [
  { days: 7, label: "7 дней" },
  { days: 30, label: "30 дней" },
  { days: 90, label: "90 дней" },
] as const;

type AttentionReason = Schemas["AttentionItemOut"]["reasons"][number];

const REASON_LABELS: Record<AttentionReason, string> = {
  balance_empty: "Баланс закончился",
  balance_low: "Мало средств на балансе",
  channel_error: "Ошибка подключения канала",
  no_channel: "Нет подключённого канала",
  quiet: "Нет диалогов больше 3 дней",
  onboarding_stuck: "Настройка дольше 3 дней",
  webhook_disabled: "Отключён вебхук о заявках",
};

const ACTION_LABELS: Record<string, string> = {
  "billing.topup": "Пополнение баланса",
  "pricing.update": "Изменение цен",
  "tenant.active": "Разблокировка магазина",
  "tenant.suspended": "Блокировка магазина",
  "impersonation.start": "Вход от имени владельца",
  "impersonation.stop": "Выход из режима владельца",
  "GET /leads/export": "Выгрузка заявок",
  "GET /customers/export": "Выгрузка покупателей",
};

const AUDIT_PAGE_SIZE = 10;

export function formatPeriodDelta(current: number, previous: number, days: number): string {
  if (previous === 0) return "нет данных за прошлый период";
  const pct = Math.round(((current - previous) / Math.abs(previous)) * 100);
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct} % к прошлым ${days} дням`;
}

function formatAuditDetails(details: Record<string, unknown>): string | null {
  const parts: string[] = [];
  if (typeof details.amount_kzt === "number") parts.push(money(details.amount_kzt));
  if (typeof details.invoice_no === "string" && details.invoice_no) {
    parts.push(`счёт ${details.invoice_no}`);
  }
  if (typeof details.markup === "string") parts.push(`наценка ×${details.markup}`);
  if (typeof details.kzt_per_usd === "string" && details.kzt_per_usd !== "None") {
    parts.push(`курс ${details.kzt_per_usd} ₸`);
  }
  if (typeof details.rows === "number") parts.push(`строк: ${count(details.rows)}`);
  return parts.length ? parts.join(", ") : null;
}

function KpiCard({ label, value, note }: { label: string; value: string; note: ReactNode }) {
  return (
    <div className="min-w-0 lg:px-6 lg:first:pl-0 lg:last:pr-0">
      <dt className="text-sm text-steel">{label}</dt>
      <dd className="mt-1">
        <span className="display block text-2xl leading-tight wrap-anywhere tnum sm:text-[2rem]">
          {value}
        </span>
        <span className="mt-1.5 flex flex-col text-xs text-steel tnum">{note}</span>
      </dd>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-steel">{label}</dt>
      <dd className="mt-0.5 font-semibold tnum">{value}</dd>
    </div>
  );
}

function attentionAction(item: Schemas["AttentionItemOut"]): TenantActionKind {
  return item.reasons.includes("balance_empty") || item.reasons.includes("balance_low")
    ? "topup"
    : "impersonate";
}

function asAdminTenant(item: Schemas["AttentionItemOut"]): Schemas["AdminTenantOut"] {
  return {
    id: item.tenant_id,
    name: item.name,
    status: item.status,
    created_at: item.created_at,
    balance_kzt: item.balance_kzt,
    last_topup_at: null,
    spent_30d_kzt: 0,
  };
}

export function SummaryTab() {
  const [days, setDays] = useState<number>(30);
  const [auditItems, setAuditItems] = useState<Schemas["AdminAuditItemOut"][]>([]);
  const [auditCursor, setAuditCursor] = useState<string | null>(null);
  const [loadingMoreAudit, setLoadingMoreAudit] = useState(false);
  const [auditMoreError, setAuditMoreError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<{
    tenant: Schemas["AdminTenantOut"];
    action: TenantActionKind | "usage";
  } | null>(null);

  const summary = useSWR(
    `/admin/summary?days=${days}`,
    () => unwrap(api.GET("/admin/summary", { params: { query: { days } } })),
    { keepPreviousData: true },
  );
  const attention = useSWR("/admin/attention", () => unwrap(api.GET("/admin/attention")));
  const audit = useSWR(`/admin/audit?limit=${AUDIT_PAGE_SIZE}`, () =>
    unwrap(api.GET("/admin/audit", { params: { query: { limit: AUDIT_PAGE_SIZE } } })),
  );

  const allAudit = auditItems.length > 0 ? auditItems : (audit.data?.items ?? []);
  const nextBefore = auditItems.length > 0 ? auditCursor : (audit.data?.next_before ?? null);

  async function loadMoreAudit() {
    if (!nextBefore || loadingMoreAudit) return;
    setLoadingMoreAudit(true);
    setAuditMoreError(null);
    try {
      const page = await unwrap(
        api.GET("/admin/audit", {
          params: { query: { limit: AUDIT_PAGE_SIZE, before: nextBefore } },
        }),
      );
      const base = auditItems.length > 0 ? auditItems : (audit.data?.items ?? []);
      setAuditItems([...base, ...page.items]);
      setAuditCursor(page.next_before);
    } catch (failure) {
      setAuditMoreError(failure);
    } finally {
      setLoadingMoreAudit(false);
    }
  }

  function handleActionDone(message: string) {
    setNotice(message);
    setAuditItems([]);
    setAuditCursor(null);
    void summary.mutate();
    void attention.mutate();
    void audit.mutate();
  }

  const s = summary.data;

  return (
    <div className="grid gap-4">
      {notice && (
        <Notice kind="success" className="wrap-anywhere tnum">
          {notice}
        </Notice>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-steel">
          {s ? `Курс: ${s.kzt_per_usd.replace(".", ",")} ₸ за $1` : "Показатели сервиса"}
        </p>
        <div role="group" aria-label="Период" className="flex flex-wrap gap-1">
          {PERIODS.map((period) => (
            <button
              key={period.days}
              type="button"
              aria-pressed={period.days === days}
              onClick={() => setDays(period.days)}
              className={cn(
                "min-h-11 rounded-md px-3 text-sm sm:min-h-9",
                period.days === days ? "bg-ink text-paper" : "hover:bg-haze",
              )}
            >
              {period.label}
            </button>
          ))}
        </div>
      </div>

      {summary.isLoading && !s && <Loading label="Загружаем сводку" />}
      {summary.error && <LoadError error={summary.error} retry={() => void summary.mutate()} />}

      {s && (
        <>
          {s.tenants.total === 0 ? (
            <div className="panel p-5">
              <Empty title="Подключённых магазинов пока нет">
                Когда появятся первые магазины, здесь отобразятся выручка, маржа и активность.
              </Empty>
            </div>
          ) : (
            <>
              <div className="panel p-5 sm:p-6">
                <dl className="grid grid-cols-2 gap-x-4 gap-y-5 lg:grid-cols-4 lg:gap-0 lg:divide-x lg:divide-line">
                  <KpiCard
                    label="Выручка"
                    value={money(s.current.charged_kzt)}
                    note={formatPeriodDelta(s.current.charged_kzt, s.previous.charged_kzt, days)}
                  />
                  <KpiCard
                    label="Себестоимость"
                    value={money(s.current.cost_kzt)}
                    note={
                      <>
                        <span>{dollars(s.current.cost_usd)}</span>
                        <span>
                          {formatPeriodDelta(s.current.cost_kzt, s.previous.cost_kzt, days)}
                        </span>
                      </>
                    }
                  />
                  <KpiCard
                    label="Маржа"
                    value={money(s.current.margin_kzt)}
                    note={
                      <>
                        <span>{dollars(s.current.margin_usd)}</span>
                        <span>
                          {formatPeriodDelta(s.current.margin_kzt, s.previous.margin_kzt, days)}
                        </span>
                      </>
                    }
                  />
                  <KpiCard
                    label="Активные магазины"
                    value={count(s.tenants.active)}
                    note={
                      <>
                        <span>
                          из {count(s.tenants.total)}, с диалогами за 7 дней:{" "}
                          {count(s.tenants.active_7d)}
                        </span>
                        <span>новых: {count(s.current.new_tenants)}</span>
                      </>
                    }
                  />
                </dl>

                <dl className="mt-6 grid grid-cols-2 gap-3 border-t border-line pt-4 text-sm sm:grid-cols-4 sm:gap-4">
                  <Stat label="Пополнения" value={money(s.current.topups_kzt)} />
                  <Stat label="Диалоги" value={count(s.current.dialogs)} />
                  <Stat label="Ответы бота" value={count(s.current.bot_replies)} />
                  <Stat label="Заявки" value={count(s.current.leads)} />
                </dl>
              </div>
            </>
          )}

          <Section title="Списания и себестоимость по дням" className="mb-0">
            <RevenueChart days={s.daily} />
          </Section>
        </>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Нужна помощь" className="mb-0">
          {attention.isLoading && <Loading label="Проверяем магазины" />}
          {attention.error && (
            <LoadError error={attention.error} retry={() => void attention.mutate()} />
          )}
          {attention.data && attention.data.items.length === 0 && (
            <Empty title="Магазинов с проблемами нет" />
          )}
          {attention.data && attention.data.items.length > 0 && (
            <ul className="divide-y divide-line">
              {attention.data.items.map((item) => {
                const action = attentionAction(item);
                const tenant = asAdminTenant(item);
                return (
                  <li
                    key={item.tenant_id}
                    className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <button
                          type="button"
                          onClick={() => setSelected({ tenant, action: "usage" })}
                          className="min-h-11 text-left font-semibold wrap-anywhere underline-offset-2 hover:underline sm:min-h-0"
                        >
                          {item.name}
                        </button>
                        <span className="text-xs text-steel tnum">{money(item.balance_kzt)}</span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {item.reasons.map((reason) => (
                          <Chip
                            key={reason}
                            className={
                              reason === "balance_empty" || reason === "channel_error"
                                ? "bg-alert-soft text-alert"
                                : "bg-sun-soft text-ink"
                            }
                          >
                            {REASON_LABELS[reason] ?? reason}
                          </Chip>
                        ))}
                      </div>
                    </div>
                    <Button
                      variant="secondary"
                      onClick={() => setSelected({ tenant, action })}
                      className="shrink-0"
                    >
                      {action === "topup" ? "Пополнить" : "Войти как владелец"}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        <Section title="Последние действия" className="mb-0">
          {audit.isLoading && <Loading label="Загружаем действия" />}
          {audit.error && <LoadError error={audit.error} retry={() => void audit.mutate()} />}
          {audit.data && allAudit.length === 0 && <Empty title="Действий пока нет" />}
          {allAudit.length > 0 && (
            <>
              <ul className="divide-y divide-line text-sm">
                {allAudit.map((entry) => {
                  const who = entry.actor_name || entry.actor_email || "Администратор";
                  const details = formatAuditDetails(entry.details);
                  return (
                    <li key={entry.id} className="py-3 first:pt-0 last:pb-0">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="font-medium wrap-anywhere">
                          {ACTION_LABELS[entry.action] ?? entry.action}
                        </span>
                        <time dateTime={entry.created_at} className="text-xs text-steel tnum">
                          {fullDate(entry.created_at)}
                        </time>
                      </div>
                      <p className="mt-0.5 text-xs wrap-anywhere text-steel">
                        {entry.tenant_name}, {who}
                        {details ? `, ${details}` : ""}
                      </p>
                    </li>
                  );
                })}
              </ul>
              {auditMoreError ? (
                <LoadError error={auditMoreError} retry={() => void loadMoreAudit()} />
              ) : null}
              {nextBefore && (
                <div className="mt-4">
                  <Button
                    variant="secondary"
                    loading={loadingMoreAudit}
                    onClick={() => void loadMoreAudit()}
                  >
                    Показать ещё
                  </Button>
                </div>
              )}
            </>
          )}
        </Section>
      </div>

      {selected?.action === "usage" && (
        <Modal title={`${selected.tenant.name}: расход и маржа`} onClose={() => setSelected(null)}>
          <TenantUsage tenantId={selected.tenant.id} />
        </Modal>
      )}
      {selected && selected.action !== "usage" && (
        <TenantAction
          tenant={selected.tenant}
          action={selected.action}
          onClose={() => setSelected(null)}
          onSuccess={handleActionDone}
        />
      )}
    </div>
  );
}
