"use client";

import { Plus } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useRef, useState, type KeyboardEvent } from "react";
import useSWR from "swr";

import { CampaignDetail } from "@/components/marketing/campaign-detail";
import { CampaignList } from "@/components/marketing/campaign-list";
import { CampaignWizard } from "@/components/marketing/campaign-wizard";
import { TemplatesPanel } from "@/components/marketing/templates-panel";
import { useSession } from "@/components/shell/session";
import { Button } from "@/components/ui/button";
import { LoadError, Loading, Page, PageHeader } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { cn } from "@/lib/utils";

const TABS = [
  { id: "campaigns", label: "Рассылки" },
  { id: "templates", label: "Шаблоны WhatsApp" },
] as const;

type TabId = (typeof TABS)[number]["id"];

export function MarketingView() {
  const router = useRouter();
  const params = useSearchParams();
  const { isOwner } = useSession();

  const tab: TabId = params.get("tab") === "templates" ? "templates" : "campaigns";
  const selectedId = tab === "campaigns" ? params.get("id") : null;
  const mode = params.get("mode");
  const [editing, setEditing] = useState<Schemas["CampaignDetail"] | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const isWizard = tab === "campaigns" && isOwner && (mode === "new" || editing !== null);
  const showTabs = !selectedId && !isWizard;

  const { data, error, isLoading, mutate } = useSWR(
    tab === "campaigns" && !selectedId && !isWizard ? "/campaigns?limit=50" : null,
    () => unwrap(api.GET("/campaigns", { params: { query: { limit: 50 } } })),
  );

  function selectTab(next: TabId) {
    setEditing(null);
    router.replace(next === "campaigns" ? "/marketing" : "/marketing?tab=templates", {
      scroll: false,
    });
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let target = -1;
    if (event.key === "ArrowRight" || event.key === "End") target = TABS.length - 1;
    if (event.key === "ArrowLeft" || event.key === "Home") target = 0;
    if (target < 0 || target === index) return;
    event.preventDefault();
    selectTab(TABS[target].id);
    tabRefs.current[target]?.focus();
  }

  function openList() {
    setEditing(null);
    router.push("/marketing");
  }

  function openDetail(id: string) {
    setEditing(null);
    router.push(`/marketing?id=${id}`);
  }

  function startNew() {
    setEditing(null);
    router.push("/marketing?mode=new");
  }

  function startEdit(campaign: Schemas["CampaignDetail"]) {
    setEditing(campaign);
    router.push("/marketing?mode=new");
  }

  return (
    <Page className="max-w-[100rem]">
      <PageHeader
        title="Рассылки"
        actions={
          tab === "campaigns" && !selectedId && !isWizard && isOwner ? (
            <Button onClick={startNew}>
              <Plus aria-hidden />
              Новая рассылка
            </Button>
          ) : undefined
        }
      >
        Сообщения покупателям, которые уже писали вашему магазину.
      </PageHeader>

      {showTabs && (
        <div role="tablist" aria-label="Разделы рассылок" className="mb-5 flex flex-wrap gap-1.5">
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
                id={`marketing-tab-${item.id}`}
                aria-selected={active}
                aria-controls={`marketing-panel-${item.id}`}
                tabIndex={active ? 0 : -1}
                onClick={() => selectTab(item.id)}
                onKeyDown={(event) => onTabKeyDown(event, index)}
                className={cn(
                  "min-h-11 rounded-md px-3.5 text-sm font-medium transition-colors sm:min-h-10",
                  active
                    ? "bg-ink text-paper"
                    : "border border-line bg-paper text-ink hover:bg-mist",
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      )}

      {tab === "templates" ? (
        <div
          role="tabpanel"
          id="marketing-panel-templates"
          aria-labelledby="marketing-tab-templates"
        >
          <TemplatesPanel isOwner={isOwner} />
        </div>
      ) : isWizard ? (
        <CampaignWizard
          key={editing?.id ?? "new"}
          initial={editing}
          onCancel={openList}
          onDone={openDetail}
        />
      ) : selectedId ? (
        <CampaignDetail
          key={selectedId}
          campaignId={selectedId}
          isOwner={isOwner}
          onBack={openList}
          onEdit={startEdit}
        />
      ) : (
        <div
          role="tabpanel"
          id="marketing-panel-campaigns"
          aria-labelledby="marketing-tab-campaigns"
        >
          {isLoading && !data && <Loading />}
          {error ? <LoadError error={error} retry={() => void mutate()} /> : null}
          {data && (
            <CampaignList
              rows={data.items}
              isOwner={isOwner}
              onOpen={openDetail}
              onCreate={startNew}
            />
          )}
        </div>
      )}
    </Page>
  );
}
