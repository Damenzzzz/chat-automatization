"use client";

import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, type KeyboardEvent } from "react";

import { SummaryTab } from "@/components/admin/summary-tab";
import { useSession } from "@/components/shell/session";
import { Loading, Page, PageHeader } from "@/components/ui/page";
import { cn } from "@/lib/utils";

const TenantsTab = dynamic(
  () => import("@/components/admin/tenants-tab").then((mod) => mod.TenantsTab),
  { loading: () => <Loading label="Загружаем магазины" /> },
);
const SystemTab = dynamic(
  () => import("@/components/admin/system-tab").then((mod) => mod.SystemTab),
  { loading: () => <Loading label="Загружаем состояние системы" /> },
);
const PricingTab = dynamic(
  () => import("@/components/admin/pricing-tab").then((mod) => mod.PricingTab),
  { loading: () => <Loading label="Загружаем цены" /> },
);

const TABS = [
  { id: "summary", label: "Сводка" },
  { id: "tenants", label: "Магазины" },
  { id: "system", label: "Система" },
  { id: "pricing", label: "Цены" },
] as const;

type TabId = (typeof TABS)[number]["id"];

function resolveTab(raw: string | null): TabId {
  return TABS.some((tab) => tab.id === raw) ? (raw as TabId) : "summary";
}

function AdminDashboard() {
  const params = useSearchParams();
  const router = useRouter();
  const tab = resolveTab(params.get("tab"));
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  function selectTab(next: TabId) {
    router.replace(next === "summary" ? "/admin" : `/admin?tab=${next}`, { scroll: false });
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let target = -1;
    if (event.key === "ArrowRight") target = (index + 1) % TABS.length;
    else if (event.key === "ArrowLeft") target = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === "Home") target = 0;
    else if (event.key === "End") target = TABS.length - 1;
    if (target < 0) return;

    event.preventDefault();
    const next = TABS[target];
    selectTab(next.id);
    tabRefs.current[target]?.focus();
  }

  return (
    <Page className="max-w-6xl">
      <PageHeader title="Администрирование">Магазины, деньги и состояние сервиса.</PageHeader>
      <div
        role="tablist"
        aria-label="Разделы администрирования"
        className="relative mb-6 flex gap-6 overflow-x-auto border-b border-line"
      >
        {TABS.map((item, index) => {
          const active = item.id === tab;
          return (
            <button
              key={item.id}
              ref={(el) => {
                tabRefs.current[index] = el;
              }}
              type="button"
              role="tab"
              id={`admin-tab-${item.id}`}
              aria-selected={active}
              aria-controls={`admin-panel-${item.id}`}
              tabIndex={active ? 0 : -1}
              onClick={() => selectTab(item.id)}
              onKeyDown={(event) => onTabKeyDown(event, index)}
              className={cn(
                "-mb-px min-h-11 shrink-0 rounded-t-sm border-b-2 text-[15px] font-semibold transition-colors",
                active
                  ? "border-ink text-ink"
                  : "border-transparent text-steel hover:border-control hover:text-ink",
              )}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      <div role="tabpanel" id={`admin-panel-${tab}`} aria-labelledby={`admin-tab-${tab}`}>
        {tab === "summary" && <SummaryTab />}
        {tab === "tenants" && <TenantsTab />}
        {tab === "system" && <SystemTab />}
        {tab === "pricing" && <PricingTab />}
      </div>
    </Page>
  );
}

export function AdminView() {
  const { me, isAdmin } = useSession();
  const router = useRouter();

  useEffect(() => {
    if (me && !isAdmin) router.replace("/overview");
  }, [me, isAdmin, router]);

  return isAdmin ? (
    <AdminDashboard />
  ) : (
    <Page>
      <Loading label="Проверяем доступ" />
    </Page>
  );
}
