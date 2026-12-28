"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { ChainsTab } from "@/components/chains/chains-tab";
import { StepLog } from "@/components/chains/step-log";
import { ServicesTab } from "@/components/services/services-tab";
import { Page, PageHeader } from "@/components/ui/page";
import { cn } from "@/lib/utils";

const TABS = [
  { key: "chains", label: "Цепочки", href: "/services" },
  { key: "services", label: "Сервисы", href: "/services?tab=services" },
  { key: "log", label: "Журнал", href: "/services?tab=log" },
] as const;

type Tab = (typeof TABS)[number]["key"];

export function tabOf(params: URLSearchParams): Tab {
  const tab = params.get("tab");
  const known = TABS.find((item) => item.key === tab);
  if (known) return known.key;
  return params.has("service") ? "services" : "chains";
}

export function ServicesView() {
  const params = useSearchParams();
  const tab = tabOf(new URLSearchParams(params.toString()));

  return (
    <Page>
      <PageHeader title="Автоматизации">
        Что магазин делает сам, пока вы заняты, и что ждёт вашего решения.
      </PageHeader>
      <nav aria-label="Разделы автоматизаций" className="mb-6 flex flex-wrap gap-1">
        {TABS.map((item) => (
          <Link
            key={item.key}
            href={item.href}
            scroll={false}
            aria-current={tab === item.key ? "page" : undefined}
            className={cn(
              "inline-flex min-h-11 items-center rounded-md px-3.5 text-sm font-medium sm:min-h-10",
              tab === item.key ? "bg-ink text-paper" : "text-ink hover:bg-haze",
            )}
          >
            {item.label}
          </Link>
        ))}
      </nav>
      {tab === "chains" && <ChainsTab />}
      {tab === "services" && <ServicesTab />}
      {tab === "log" && <StepLog />}
    </Page>
  );
}
