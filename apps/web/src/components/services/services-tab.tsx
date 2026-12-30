"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import useSWR from "swr";

import { CLOSE, confirmLeave } from "@/components/ui/form-footer";
import { Empty, LoadError, Loading } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { withParam } from "@/lib/record-param";

import { AutomationRow, BotRow, FOR_CUSTOMER } from "./automation-row";
import { type Automation } from "./catalog";

function Group({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="mb-6">
      <h2 id={id} className="text-xl">
        {title}
      </h2>
      <p className="mt-1 mb-3 text-sm text-steel">{description}</p>
      <ul className="panel px-4 sm:px-6">{children}</ul>
    </section>
  );
}

export function ServicesTab() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { data, error, mutate } = useSWR("/automations", () => unwrap(api.GET("/automations")));
  const opened = params.get("service");

  function open(kind: string, next: boolean) {
    if (!confirmLeave(CLOSE)) return;
    const query = withParam(params.toString(), "service", next ? kind : null);
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }

  const row = (item: Automation) => (
    <AutomationRow
      key={item.kind}
      item={item}
      open={opened === item.kind}
      onOpen={(next) => open(item.kind, next)}
    />
  );
  const forCustomer = data?.filter((item) => FOR_CUSTOMER.includes(item.kind)) ?? [];
  const forYou = data?.filter((item) => !FOR_CUSTOMER.includes(item.kind)) ?? [];

  return (
    <>
      {error && <LoadError error={error} retry={() => void mutate()} />}
      {!data && !error && <Loading />}
      {data && data.length === 0 && <Empty title="Автоматизаций пока нет" />}
      {data && data.length > 0 && (
        <>
          <Group
            id="for-customer"
            title="Для покупателя"
            description="Что покупатель получает без вашего участия."
          >
            <BotRow />
            {forCustomer.map(row)}
          </Group>
          {forYou.length > 0 && (
            <Group
              id="for-you"
              title="Для вас"
              description="Что Satushy присылает вам и менеджерам в Telegram, чтобы ничего не упустить."
            >
              {forYou.map(row)}
            </Group>
          )}
        </>
      )}
    </>
  );
}
