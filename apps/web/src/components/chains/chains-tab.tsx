"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";

import { useSession } from "@/components/shell/session";
import { CLOSE, confirmLeave } from "@/components/ui/form-footer";
import { SkeletonRows } from "@/components/ui/skeleton";
import { Empty, LoadError, Loading } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { withParam } from "@/lib/record-param";

import { CHAINS_KEY, groupChains, needsOwnerByChain } from "./catalog";
import { ChainRow } from "./chain-row";
import { useNeedsOwner } from "./use-steps";

export function ChainsTab() {
  const { me, isOwner } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const opened = params.get("chain");
  const { data, error, mutate } = useSWR(CHAINS_KEY, () => unwrap(api.GET("/chains")));
  const waiting = needsOwnerByChain(useNeedsOwner().data?.items);
  const demo = Boolean(me?.demo);
  const editable = isOwner && !demo;
  const readOnlyNote = demo
    ? "В демо-магазине цепочки только для просмотра."
    : "Цепочки включает и настраивает владелец магазина.";

  function open(kind: string, next: boolean) {
    if (!confirmLeave(CLOSE)) return;
    const query = withParam(params.toString(), "chain", next ? kind : null);
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }

  if (error && !data) return <LoadError error={error} retry={() => void mutate()} />;
  if (!data) {
    return (
      <>
        <Loading label="Загружаем цепочки" className="pb-2" />
        <SkeletonRows rows={5} className="panel px-4 sm:px-6" />
      </>
    );
  }
  if (data.length === 0) {
    return (
      <Empty title="Цепочек пока нет">Они появятся здесь, когда станут доступны магазину.</Empty>
    );
  }

  return (
    <>
      {groupChains(data).map((group) => (
        <section key={group.key} aria-labelledby={`chains-${group.key}`} className="mb-7">
          <h2 id={`chains-${group.key}`} className="mb-3 text-xl">
            {group.title}
          </h2>
          <ul className="panel px-4 sm:px-6">
            {group.items.map((chain) => (
              <ChainRow
                key={chain.kind}
                chain={chain}
                waiting={waiting[chain.kind] ?? 0}
                open={opened === chain.kind}
                editable={editable}
                readOnlyNote={readOnlyNote}
                onOpen={(next) => open(chain.kind, next)}
              />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
