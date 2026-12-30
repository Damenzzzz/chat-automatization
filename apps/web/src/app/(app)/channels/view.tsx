"use client";

import { ChannelsPanel } from "@/components/channels/channels-panel";
import { useSession } from "@/components/shell/session";
import { Empty, Loading, Page, PageHeader } from "@/components/ui/page";

export function ChannelsView() {
  const { me, isOwner } = useSession();
  return (
    <Page>
      <PageHeader title="Каналы">
        Где бот отвечает покупателям. Все диалоги приходят в один кабинет.
      </PageHeader>
      {!me ? (
        <Loading />
      ) : isOwner ? (
        <ChannelsPanel />
      ) : (
        <Empty title="Каналы подключает владелец магазина">
          Если бота нужно подключить к мессенджеру или сайту, попросите владельца открыть этот
          раздел.
        </Empty>
      )}
    </Page>
  );
}
