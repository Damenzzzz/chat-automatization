"use client";

import dynamic from "next/dynamic";
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import useSWR from "swr";

import type { TenantActionKind } from "@/app/(app)/admin/tenant-action";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { TextField } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Empty, LoadError, Loading, Section } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { money } from "@/lib/format";

const LedgerHistory = dynamic(
  () => import("@/components/billing/ledger-history").then((mod) => mod.LedgerHistory),
  { loading: () => <Loading label="Загружаем журнал" /> },
);
const TenantAction = dynamic(() =>
  import("@/app/(app)/admin/tenant-action").then((mod) => mod.TenantAction),
);
const TenantUsage = dynamic(
  () => import("@/app/(app)/admin/tenant-usage").then((mod) => mod.TenantUsage),
  { loading: () => <Loading label="Загружаем расход и маржу" /> },
);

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

function MoreMenu({ tenant, onSelect }: { tenant: Tenant; onSelect: (action: Action) => void }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const items = menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    items?.[0]?.focus();

    function handleOutside(event: PointerEvent) {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("pointerdown", handleOutside);
    return () => document.removeEventListener("pointerdown", handleOutside);
  }, [open]);

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [],
    );
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);

    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(current + 1) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(current - 1 + items.length) % items.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  }

  function pick(action: Action) {
    setOpen(false);
    onSelect(action);
  }

  return (
    <div ref={wrapRef} className="relative">
      <Button
        ref={triggerRef}
        variant="ghost"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((prev) => !prev)}
      >
        Ещё
      </Button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={`Действия для «${tenant.name}»`}
          onKeyDown={handleMenuKeyDown}
          className="absolute left-0 z-20 mt-1 grid min-w-44 gap-0.5 rounded-lg border border-line bg-paper p-1 shadow-md md:right-0 md:left-auto"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => pick("usage")}
            className="flex min-h-11 items-center rounded-md px-3 text-left text-sm text-ink hover:bg-mist sm:min-h-10"
          >
            Расход и маржа
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => pick("journal")}
            className="flex min-h-11 items-center rounded-md px-3 text-left text-sm text-ink hover:bg-mist sm:min-h-10"
          >
            Журнал
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => pick("status")}
            className="flex min-h-11 items-center rounded-md px-3 text-left text-sm text-ink hover:bg-mist sm:min-h-10"
          >
            {tenant.status === "suspended" ? "Разблокировать" : "Заблокировать"}
          </button>
        </div>
      )}
    </div>
  );
}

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
              className="max-w-52 font-semibold wrap-anywhere max-md:col-span-2 max-md:max-w-none md:py-1.5 md:pr-3"
            >
              <button
                type="button"
                onClick={() => onAction(tenant, "usage")}
                className="min-h-11 text-left font-semibold wrap-anywhere underline-offset-2 hover:underline sm:min-h-10"
              >
                {tenant.name}
              </button>
            </td>
            <td role="cell" className="md:py-3 md:pr-3">
              <Chip className={statusStyles[tenant.status]}>{statusLabels[tenant.status]}</Chip>
            </td>
            <td role="cell" className="md:py-3 md:pr-3">
              <p className="text-xs text-steel md:hidden" aria-hidden>
                Баланс
              </p>
              <p className="font-semibold tnum">{money(tenant.balance_kzt)}</p>
              <p className="mt-0.5 text-xs text-steel tnum">
                За 30 дней списано {money(tenant.spent_30d_kzt)}
              </p>
            </td>
            <td role="cell" className="max-md:col-span-2 md:py-3 md:pr-3">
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
            <td role="cell" className="max-md:col-span-2 md:py-1.5">
              <div className="flex flex-wrap gap-1">
                <Button variant="ghost" onClick={() => onAction(tenant, "topup")}>
                  Пополнить
                </Button>
                <Button variant="ghost" onClick={() => onAction(tenant, "impersonate")}>
                  Войти как владелец
                </Button>
                <MoreMenu tenant={tenant} onSelect={(action) => onAction(tenant, action)} />
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function TenantsTab() {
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
    <div>
      {notice && (
        <Notice kind="success" className="mb-4 wrap-anywhere tnum">
          {notice}
        </Notice>
      )}
      <Section title="Магазины">
        <form onSubmit={search} className="mb-4 flex flex-wrap items-end gap-2">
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
        <Modal title={`${selected.tenant.name}: расход и маржа`} onClose={() => setSelected(null)}>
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
    </div>
  );
}
