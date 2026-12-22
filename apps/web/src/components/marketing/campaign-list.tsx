"use client";

import { Plus } from "lucide-react";

import { CAMPAIGN_STATUS } from "@/components/marketing/labels";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/page";
import type { Schemas } from "@/lib/api/client";
import { count, whenShort } from "@/lib/format";
import { cn } from "@/lib/utils";

type Row = Schemas["CampaignRow"];

function StatusBadge({ status }: { status: string }) {
  const tone =
    status === "sending"
      ? "bg-sky-soft text-ink"
      : status === "scheduled"
        ? "bg-sun-soft text-ink"
        : status === "cancelled"
          ? "bg-alert-soft text-alert"
          : status === "done"
            ? "bg-mist text-ink"
            : "bg-haze text-steel";
  return (
    <span className={cn("inline-flex rounded-sm px-2 py-0.5 text-xs font-medium", tone)}>
      {CAMPAIGN_STATUS[status] ?? status}
    </span>
  );
}

/** Доля отправленных, недоставленных и пропущенных одной полосой. */
function DeliveryBar({ row }: { row: Row }) {
  const total = Math.max(row.total, row.sent + row.failed + row.skipped, 1);
  const parts = [
    { value: row.sent, tone: "bg-sky" },
    { value: row.failed, tone: "bg-alert" },
    { value: row.skipped, tone: "bg-haze" },
  ];
  return (
    <span aria-hidden className="flex h-1.5 w-full min-w-16 overflow-hidden rounded-full bg-mist">
      {parts.map((part, index) =>
        part.value ? (
          <span
            key={index}
            className={part.tone}
            style={{ width: `${(part.value / total) * 100}%` }}
          />
        ) : null,
      )}
    </span>
  );
}

export function CampaignList({
  rows,
  isOwner,
  onOpen,
  onCreate,
}: {
  rows: Row[];
  isOwner: boolean;
  onOpen: (id: string) => void;
  onCreate: () => void;
}) {
  if (rows.length === 0) {
    return (
      <Empty
        title="Рассылок пока нет"
        action={
          isOwner ? (
            <Button onClick={onCreate}>
              <Plus aria-hidden />
              Новая рассылка
            </Button>
          ) : undefined
        }
      >
        Выберите покупателей, которые писали магазину, проверьте текст и отправьте сообщение.
      </Empty>
    );
  }

  return (
    <>
      <div className="relative overflow-x-auto panel max-md:hidden">
        <table className="w-full text-sm">
          <caption className="sr-only">Список рассылок</caption>
          <thead className="text-left text-steel">
            <tr className="border-b border-line">
              <th scope="col" className="py-2.5 pr-3 pl-4 font-normal">
                Название
              </th>
              <th scope="col" className="py-2.5 pr-3 font-normal">
                Статус
              </th>
              <th scope="col" className="py-2.5 pr-3 text-right font-normal">
                Отправлено
              </th>
              <th scope="col" className="py-2.5 pr-3 text-right font-normal">
                Не доставлено
              </th>
              <th scope="col" className="py-2.5 pr-3 text-right font-normal">
                Пропущено
              </th>
              <th scope="col" className="py-2.5 pr-4 text-right font-normal">
                Дата
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.id}
                className="cursor-pointer border-b border-line align-middle last:border-b-0 hover:bg-mist"
                onClick={(event) => {
                  if ((event.target as HTMLElement).closest("a, button")) return;
                  onOpen(row.id);
                }}
              >
                <th scope="row" className="py-3 pr-3 pl-4 text-left font-medium">
                  <button
                    type="button"
                    onClick={() => onOpen(row.id)}
                    className="min-h-10 text-left break-words underline-offset-2 hover:underline"
                  >
                    {row.name}
                  </button>
                </th>
                <td className="py-3 pr-3 whitespace-nowrap">
                  <span className="flex flex-col items-start gap-1.5">
                    <StatusBadge status={row.status} />
                    <DeliveryBar row={row} />
                  </span>
                </td>
                <td className="py-3 pr-3 text-right whitespace-nowrap tnum">{count(row.sent)}</td>
                <td className="py-3 pr-3 text-right whitespace-nowrap text-steel tnum">
                  {count(row.failed)}
                </td>
                <td className="py-3 pr-3 text-right whitespace-nowrap text-steel tnum">
                  {count(row.skipped)}
                </td>
                <td className="py-3 pr-4 text-right whitespace-nowrap text-steel tnum">
                  {whenShort(row.sent_at ?? row.scheduled_at ?? row.created_at) || "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="divide-y divide-line panel md:hidden">
        {rows.map((row) => (
          <li key={row.id} className="px-4 py-3">
            <div className="flex items-start justify-between gap-3">
              <button
                type="button"
                onClick={() => onOpen(row.id)}
                className="min-h-11 flex-1 text-left font-medium break-words underline-offset-2 hover:underline"
              >
                {row.name}
              </button>
              <StatusBadge status={row.status} />
            </div>
            <div className="mt-2">
              <DeliveryBar row={row} />
            </div>
            <div className="mt-2 grid grid-cols-3 gap-2 text-xs">
              <div>
                <p className="text-steel">Отправлено</p>
                <p className="mt-0.5 text-sm font-medium tnum">{count(row.sent)}</p>
              </div>
              <div>
                <p className="text-steel">Ошибки</p>
                <p className="mt-0.5 text-sm font-medium tnum">{count(row.failed)}</p>
              </div>
              <div>
                <p className="text-steel">Пропущено</p>
                <p className="mt-0.5 text-sm font-medium tnum">{count(row.skipped)}</p>
              </div>
            </div>
            <p className="mt-2 text-xs text-steel tnum">
              {whenShort(row.sent_at ?? row.scheduled_at ?? row.created_at)}
            </p>
          </li>
        ))}
      </ul>
    </>
  );
}
