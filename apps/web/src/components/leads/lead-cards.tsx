"use client";

import { Phone } from "lucide-react";
import Link from "next/link";

import { CHANNEL_NAMES } from "@/components/dialogs/labels";
import { LeadCard } from "@/components/dialogs/lead-card";
import type { Member } from "@/components/shop/team";
import { buttonVariants } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { FormError } from "@/components/ui/page";
import { count, fullDate, money, whenShort } from "@/lib/format";
import { cn } from "@/lib/utils";

import { AssigneeField, NextStepButton, NoteField, RemindField, StatusField } from "./lead-fields";
import {
  GROUP_TITLES,
  groupLeads,
  isOpen,
  isOverdue,
  sum,
  useLeadEdit,
  type LeadRow,
} from "./use-lead";

function Card({ source, team }: { source: LeadRow; team: Member[] }) {
  const { lead, error, save } = useLeadEdit(source);
  const overdue = isOverdue(lead);
  return (
    <li
      className={cn(
        "border-l-4 bg-paper py-4 pr-4 pl-3",
        overdue ? "border-sun" : "border-transparent",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold break-words">{lead.contact_name || "Без имени"}</p>
          <p className="text-xs text-steel">
            <span className="tnum">№ {lead.number}</span>, {fullDate(lead.created_at)}
            {lead.channel ? `, ${CHANNEL_NAMES[lead.channel] ?? lead.channel}` : ""}
          </p>
        </div>
        <p
          className={cn(
            "display shrink-0 text-2xl",
            !isOpen(lead.status) && "text-steel",
            lead.status === "cancelled" && "line-through decoration-2",
          )}
        >
          {lead.total_kzt === null ? "" : money(lead.total_kzt)}
        </p>
      </div>
      {overdue && lead.remind_at && (
        <p className="mt-2 inline-flex rounded-sm bg-sun px-1.5 py-0.5 text-xs font-semibold">
          Пора напомнить, срок был {whenShort(lead.remind_at)}
        </p>
      )}
      {lead.tags.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {lead.tags.map((tag) => (
            <Chip key={tag}>{tag}</Chip>
          ))}
        </div>
      )}
      <div className="mt-3 flex gap-2">
        {lead.contact_phone && (
          <a
            href={`tel:${lead.contact_phone}`}
            aria-label={`Позвонить: ${lead.contact_phone}`}
            className={cn(buttonVariants({ variant: "secondary" }), "w-12 shrink-0 px-0")}
          >
            <Phone aria-hidden />
          </a>
        )}
        <NextStepButton lead={lead} save={save} className="flex-1" />
      </div>
      <FormError error={error} />
      <details className="group mt-2">
        <summary className="flex min-h-11 items-center text-sm font-medium text-sky-deep">
          <span className="group-open:hidden">Состав, статус и заметка</span>
          <span className="hidden group-open:inline">Свернуть</span>
        </summary>
        <div className="flex flex-col gap-4 pt-2">
          <LeadCard lead={lead} managed={false} />
          {lead.conversation_id && (
            <Link
              href={`/dialogs?id=${lead.conversation_id}`}
              className="inline-flex min-h-11 items-center self-start text-sm font-medium underline underline-offset-2"
            >
              Открыть диалог
            </Link>
          )}
          <StatusField lead={lead} save={save} labelled />
          <AssigneeField lead={lead} save={save} team={team} labelled />
          <RemindField key={lead.remind_at ?? "none"} lead={lead} save={save} labelled />
          <NoteField key={lead.note ?? ""} lead={lead} save={save} labelled />
        </div>
      </details>
    </li>
  );
}

/** Заявки на телефоне: главное и следующий шаг сверху, остальные поля — по нажатию. */
export function LeadCards({ rows, team }: { rows: LeadRow[]; team: Member[] }) {
  const groups = groupLeads(rows);
  return (
    <div className="flex flex-col gap-5 md:hidden">
      {groups.map(({ group, rows: items }) => (
        <section key={group} aria-label={GROUP_TITLES[group]}>
          {groups.length > 1 && (
            <h2 className="mb-2 flex items-baseline gap-2 px-1 font-sans text-sm font-semibold tracking-normal">
              {GROUP_TITLES[group]}
              <span className="font-normal text-steel tnum">{count(items.length)}</span>
              {group !== "closed" && sum(items) > 0 && (
                <span className="font-normal text-steel tnum">на {money(sum(items))}</span>
              )}
            </h2>
          )}
          <ul className="divide-y divide-line overflow-hidden rounded-[20px]">
            {items.map((lead) => (
              <Card key={lead.id} source={lead} team={team} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
