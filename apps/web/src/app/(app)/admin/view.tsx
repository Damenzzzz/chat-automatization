"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import useSWR from "swr";

import { useSession } from "@/components/shell/session";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { TextField } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Empty, LoadError, Loading, Page, PageHeader, Section } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { money } from "@/lib/format";

import type { TenantActionKind } from "./tenant-action";

const LedgerHistory = dynamic(
  () => import("@/components/billing/ledger-history").then((mod) => mod.LedgerHistory),
  { loading: () => <Loading label="Загружаем журнал" /> },
);
const TenantAction = dynamic(() => import("./tenant-action").then((mod) => mod.TenantAction));
const TenantUsage = dynamic(() => import("./tenant-usage").then((mod) => mod.TenantUsage), {
  loading: () => <Loading label="Загружаем расход и маржу" />,
});

const PAGE_SIZE = 25;
const date = new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium" });

type Tenant = Schemas["AdminTenantOut"];
type Action = TenantActionKind | "journal" | "usage";

const statusLabels: Record<Tenant["status"], string> = {
  active: "Активен",
  onboarding: "Настраивается",
  suspended: "Заблокирован",
};

const statusStyles: Record<Tenant["status"], string> = {
  active: "bg-sky-soft",
  onboarding: "bg-mist",
  suspended: "bg-sun-soft",
};

function TenantTable({
  items,
  onAction,
}: {
  items: Tenant[];
  onAction: (tenant: Tenant, action: Action) => void;
}) {
  return (
    <table role="table" aria-label="Магазины" className="w-full text-left text-sm max-md:block">
      <thead className="max-md:sr-only">
        <tr role="row" className="border-b border-line text-xs text-steel">
          <th scope="col" className="pr-3 pb-3">
            Магазин
          </th>
          <th scope="col" className="pr-3 pb-3">
            Статус
          </th>
          <th scope="col" className="pr-3 pb-3">
            Баланс
          </th>
          <th scope="col" className="pr-3 pb-3">
            Последнее пополнение
          </th>
          <th scope="col" className="pb-3">
            Действия
          </th>
        </tr>
      </thead>
      <tbody role="rowgroup" className="divide-y divide-line max-md:block">
        {items.map((tenant) => (
          <tr
            role="row"
            key={tenant.id}
            className="align-top max-md:grid max-md:grid-cols-2 max-md:items-start max-md:gap-3 max-md:py-4"
          >
            <td
              role="cell"
              className="max-w-52 font-semibold wrap-anywhere max-md:col-span-2 max-md:max-w-none md:py-4 md:pr-3"
            >
              {tenant.name}
            </td>
            <td role="cell" className="md:py-4 md:pr-3">
              <Chip className={statusStyles[tenant.status]}>{statusLabels[tenant.status]}</Chip>
            </td>
            <td role="cell" className="md:py-4 md:pr-3">
              <p className="text-xs text-steel md:hidden" aria-hidden>
                Баланс
              </p>
              <p className="font-semibold tnum">{money(tenant.balance_kzt)}</p>
              <p className="mt-1 text-xs text-steel tnum">
                За 30 дней списано {money(tenant.spent_30d_kzt)}
              </p>
            </td>
            <td role="cell" className="max-md:col-span-2 md:py-4 md:pr-3">
              <p className="text-xs text-steel md:hidden" aria-hidden>
                Последнее пополнение
              </p>
              {tenant.last_topup_at ? (
                <time dateTime={tenant.last_topup_at} className="tnum">
                  {date.format(new Date(tenant.last_topup_at))}
                </time>
              ) : (
                <span className="text-steel">Пополнений нет</span>
              )}
            </td>
            <td role="cell" className="max-md:col-span-2 md:py-3">
              <div className="grid max-w-[22rem] grid-cols-2 gap-2 md:flex md:flex-wrap max-md:[&>button]:px-1.5">
                <Button variant="secondary" onClick={() => onAction(tenant, "topup")}>
                  Пополнить
                </Button>
                <Button variant="secondary" onClick={() => onAction(tenant, "journal")}>
                  Журнал
                </Button>
                <Button variant="secondary" onClick={() => onAction(tenant, "usage")}>
                  Расход и маржа
                </Button>
                <Button variant="ghost" onClick={() => onAction(tenant, "status")}>
                  {tenant.status === "suspended" ? "Разблокировать" : "Заблокировать"}
                </Button>
                <Button variant="ghost" onClick={() => onAction(tenant, "impersonate")}>
                  Войти как владелец
                </Button>
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Tenants() {
  const [{ q, offset }, setQuery] = useState({ q: "", offset: 0 });
  const [selected, setSelected] = useState<{ tenant: Tenant; action: Action } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const key = `/admin/tenants?q=${encodeURIComponent(q)}&offset=${offset}`;
  const { data, error, isLoading, mutate } = useSWR(key, () =>
    unwrap(api.GET("/admin/tenants", { params: { query: { q, limit: PAGE_SIZE, offset } } })),
  );

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = new FormData(event.currentTarget).get("q");
    setQuery({ q: String(input ?? "").trim(), offset: 0 });
  }

  function open(tenant: Tenant, action: Action) {
    setNotice(null);
    setSelected({ tenant, action });
  }

  function done(message: string) {
    setNotice(message);
    void mutate();
  }

  return (
    <Page className="max-w-6xl">
      <PageHeader title="Администрирование" />
      {notice && (
        <Notice kind="success" className="mb-4 wrap-anywhere tnum">
          {notice}
        </Notice>
      )}
      <Section title="Магазины">
        <form onSubmit={search} className="mb-4 flex items-end gap-2">
          <TextField
            label="Название магазина"
            type="search"
            name="q"
            maxLength={200}
            className="w-full max-w-sm"
          />
          <Button type="submit" variant="secondary">
            Найти
          </Button>
        </form>
        {isLoading && <Loading label="Загружаем магазины" />}
        {error && <LoadError error={error} retry={() => void mutate()} />}
        {data && data.items.length === 0 && (
          <Empty title={q ? "Магазины не найдены" : "Магазинов пока нет"} />
        )}
        {data && data.items.length > 0 && <TenantTable items={data.items} onAction={open} />}
        {data && (offset > 0 || data.next_offset !== null) && (
          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              variant="secondary"
              disabled={offset === 0}
              onClick={() => setQuery({ q, offset: Math.max(0, offset - PAGE_SIZE) })}
            >
              Назад
            </Button>
            <Button
              variant="secondary"
              disabled={data.next_offset === null}
              onClick={() => {
                if (data.next_offset !== null) setQuery({ q, offset: data.next_offset });
              }}
            >
              Дальше
            </Button>
          </div>
        )}
      </Section>
      {selected?.action === "usage" && (
        <Modal title={`Расход и маржа · ${selected.tenant.name}`} onClose={() => setSelected(null)}>
          <TenantUsage tenantId={selected.tenant.id} />
        </Modal>
      )}
      {selected &&
        selected.action !== "usage" &&
        (selected.action === "journal" ? (
          <Modal title={`Журнал «${selected.tenant.name}»`} onClose={() => setSelected(null)}>
            <LedgerHistory tenantId={selected.tenant.id} admin />
          </Modal>
        ) : (
          <TenantAction
            tenant={selected.tenant}
            action={selected.action}
            onClose={() => setSelected(null)}
            onSuccess={done}
          />
        ))}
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
    <Tenants />
  ) : (
    <Page>
      <Loading label="Проверяем доступ" />
    </Page>
  );
}
