"use client";

import { Bell, ChevronDown } from "lucide-react";
import Link from "next/link";
import { Fragment, useState } from "react";

import { CHANNEL_NAMES } from "@/components/dialogs/labels";
import { LeadCard } from "@/components/dialogs/lead-card";
import type { Member } from "@/components/shop/team";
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
  nextStep,
  sum,
  useLeadEdit,
  type LeadRow,
} from "./use-lead";

const COLUMNS = 6;

function Customer({ lead }: { lead: LeadRow }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="flex flex-wrap items-baseline gap-x-3">
        <span className="font-semibold break-words">{lead.contact_name || "Без имени"}</span>
        {lead.contact_phone && (
          <a href={`tel:${lead.contact_phone}`} className="tnum underline underline-offset-2">
            {lead.contact_phone}
          </a>
        )}
      </span>
      <span className="text-xs text-steel">
        <span className="tnum">№ {lead.number}</span>, {fullDate(lead.created_at)}
        {lead.channel ? `, ${CHANNEL_NAMES[lead.channel] ?? lead.channel}` : ""}
      </span>
      <Reminder lead={lead} />
      {lead.tags.length > 0 && (
        <span className="flex flex-wrap gap-1">
          {lead.tags.map((tag) => (
            <Chip key={tag} className="max-w-36">
              {tag}
            </Chip>
          ))}
        </span>
      )}
      {lead.note && <span className="line-clamp-2 text-xs text-steel">{lead.note}</span>}
    </div>
  );
}

function Reminder({ lead }: { lead: LeadRow }) {
  if (!lead.remind_at || !isOpen(lead.status)) return null;
  const overdue = isOverdue(lead);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 self-start rounded-sm text-xs tnum",
        overdue ? "bg-sun px-1.5 py-0.5 font-semibold" : "text-steel",
      )}
    >
      <Bell className="size-3.5" aria-hidden />
      {overdue ? "Пора напомнить" : `Напомнить ${whenShort(lead.remind_at)}`}
    </span>
  );
}

function Row({
  source,
  team,
  checked,
  onToggle,
  open,
  onOpen,
}: {
  source: LeadRow;
  team: Member[];
  checked: boolean;
  onToggle: (id: string) => void;
  open: boolean;
  onOpen: (id: string) => void;
}) {
  const { lead, error, save } = useLeadEdit(source);
  const details = `lead-details-${lead.id}`;
  return (
    <Fragment>
      <tr
        className={cn(
          "border-b border-line align-top",
          isOverdue(lead) && "bg-sun-soft/50",
          !isOpen(lead.status) && "text-steel",
        )}
      >
        <td
          className={cn(
            "border-l-4 py-3 pr-2 pl-3",
            isOverdue(lead) ? "border-sun" : "border-transparent",
          )}
        >
          <input
            type="checkbox"
            checked={checked}
            onChange={() => onToggle(lead.id)}
            aria-label={`Выбрать заявку ${lead.number}`}
            className="mt-1 size-5 accent-ink"
          />
        </td>
        <td className="py-3 pr-4 text-ink">
          <Customer lead={lead} />
        </td>
        <td className="display py-3 pr-5 text-right text-xl whitespace-nowrap text-ink tnum">
          {lead.total_kzt === null ? (
            <span className="font-sans text-sm font-normal text-steel">без суммы</span>
          ) : (
            money(lead.total_kzt)
          )}
        </td>
        <td className="w-48 py-2 pr-2">
          {nextStep(lead.status) ? (
            <NextStepButton lead={lead} save={save} className="w-full" />
          ) : (
            <StatusField lead={lead} save={save} />
          )}
        </td>
        <td className="w-48 py-2 pr-2">
          <AssigneeField lead={lead} save={save} team={team} />
        </td>
        <td className="w-14 py-2 pr-3">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={details}
            aria-label={`Подробности заявки ${lead.number}`}
            onClick={() => onOpen(lead.id)}
            className="flex size-10 items-center justify-center rounded-md hover:bg-haze"
          >
            <ChevronDown
              className={cn("size-5 transition-transform", open && "rotate-180")}
              aria-hidden
            />
          </button>
        </td>
      </tr>
      {error ? (
        <tr className="border-b border-line">
          <td colSpan={COLUMNS} className="px-4 py-2">
            <FormError error={error} />
          </td>
        </tr>
      ) : null}
      {open && (
        <tr id={details} className="border-b border-line bg-mist">
          <td colSpan={COLUMNS} className="px-4 py-4">
            <div className="grid max-w-4xl grid-cols-2 gap-8">
              <div className="flex min-w-0 flex-col gap-3">
                <LeadCard lead={lead} managed={false} />
                {lead.conversation_id && (
                  <Link
                    href={`/dialogs?id=${lead.conversation_id}`}
                    className="inline-flex min-h-10 items-center self-start text-sm font-medium underline underline-offset-2"
                  >
                    Открыть диалог
                  </Link>
                )}
              </div>
              <div className="flex min-w-0 flex-col gap-4">
                {nextStep(lead.status) && <StatusField lead={lead} save={save} labelled />}
                <RemindField key={lead.remind_at ?? "none"} lead={lead} save={save} labelled />
                <NoteField key={lead.note ?? ""} lead={lead} save={save} labelled />
              </div>
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

export function LeadTable({
  rows,
  team,
  selected,
  onToggle,
  onToggleAll,
}: {
  rows: LeadRow[];
  team: Member[];
  selected: Set<string>;
  onToggle: (id: string) => void;
  onToggleAll: () => void;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const all = rows.length > 0 && rows.every((lead) => selected.has(lead.id));
  const groups = groupLeads(rows);

  function toggleDetails(id: string) {
    const next = new Set(expanded);
    if (!next.delete(id)) next.add(id);
    setExpanded(next);
  }
  const heading = "py-2.5 pr-3 font-normal";
  return (
    <div className="relative overflow-x-auto panel max-md:hidden">
      <table className="w-full min-w-[44rem] text-sm">
        <caption className="sr-only">Заявки</caption>
        <thead className="text-left text-steel">
          <tr className="border-b border-line">
            <th scope="col" className="border-l-4 border-transparent py-2.5 pr-2 pl-3 font-normal">
              <input
                type="checkbox"
                checked={all}
                onChange={onToggleAll}
                aria-label="Выбрать все заявки на странице"
                className="size-5 align-middle accent-ink"
              />
            </th>
            <th scope="col" className={heading}>
              Покупатель
            </th>
            <th scope="col" className={cn(heading, "pr-5 text-right")}>
              Сумма
            </th>
            <th scope="col" className={cn(heading, "pl-2.5")}>
              Статус
            </th>
            <th scope="col" className={cn(heading, "pl-2.5")}>
              Ответственный
            </th>
            <th scope="col" className="py-2.5">
              <span className="sr-only">Подробности</span>
            </th>
          </tr>
        </thead>
        {groups.map(({ group, rows: items }) => (
          <tbody key={group}>
            {groups.length > 1 && (
              <tr className="border-b border-line bg-canvas">
                <th
                  scope="colgroup"
                  colSpan={COLUMNS}
                  className="py-2 pl-4 text-left text-sm font-semibold"
                >
                  {GROUP_TITLES[group]}
                  <span className="ml-2 font-normal text-steel tnum">{count(items.length)}</span>
                  {group !== "closed" && sum(items) > 0 && (
                    <span className="ml-2 font-normal text-steel tnum">на {money(sum(items))}</span>
                  )}
                </th>
              </tr>
            )}
            {items.map((lead) => (
              <Row
                key={lead.id}
                source={lead}
                team={team}
                checked={selected.has(lead.id)}
                onToggle={onToggle}
                open={expanded.has(lead.id)}
                onOpen={toggleDetails}
              />
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}
