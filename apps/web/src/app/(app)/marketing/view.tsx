"use client";

import { Plus } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import useSWR from "swr";

import { CampaignDetail } from "@/components/marketing/campaign-detail";
import { CampaignList } from "@/components/marketing/campaign-list";
import { CampaignWizard } from "@/components/marketing/campaign-wizard";
import { useSession } from "@/components/shell/session";
import { Button } from "@/components/ui/button";
import { LoadError, Loading, Page, PageHeader } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

export function MarketingView() {
  const router = useRouter();
  const params = useSearchParams();
  const { isOwner } = useSession();

  const selectedId = params.get("id");
  const mode = params.get("mode");
  const [editing, setEditing] = useState<Schemas["CampaignDetail"] | null>(null);

  const isWizard = isOwner && (mode === "new" || editing !== null);

  const { data, error, isLoading, mutate } = useSWR(
    !selectedId && !isWizard ? "/campaigns?limit=50" : null,
    () => unwrap(api.GET("/campaigns", { params: { query: { limit: 50 } } })),
  );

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
          !selectedId && !isWizard && isOwner ? (
            <Button onClick={startNew}>
              <Plus aria-hidden />
              Новая рассылка
            </Button>
          ) : undefined
        }
      >
        Сообщения покупателям, которые уже писали вашему магазину.
      </PageHeader>

      {isWizard ? (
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
        <>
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
        </>
      )}
    </Page>
  );
}
