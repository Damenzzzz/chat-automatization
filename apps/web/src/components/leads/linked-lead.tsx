"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import useSWR from "swr";

import { CHANNEL_NAMES } from "@/components/dialogs/labels";
import { LeadCard } from "@/components/dialogs/lead-card";
import type { Member } from "@/components/shop/team";
import { Button } from "@/components/ui/button";
import { MissingRecord } from "@/components/ui/missing-record";
import { FormError, LoadError, Loading } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { fullDate, money } from "@/lib/format";
import { isMissing, looksLikeId } from "@/lib/record-param";

import { AssigneeField, NextStepButton, NoteField, RemindField, StatusField } from "./lead-fields";
import { LeadLinks } from "./lead-links";
import { nextStep, useLeadEdit, type LeadRow } from "./use-lead";

function LinkedLeadBody({ source, team }: { source: LeadRow; team: Member[] }) {
  const { lead, error, save } = useLeadEdit(source);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold break-words">{lead.contact_name || "Без имени"}</p>
          <p className="text-xs text-steel">
            {fullDate(lead.created_at)}
            {lead.channel ? `, ${CHANNEL_NAMES[lead.channel] ?? lead.channel}` : ""}
          </p>
          {lead.contact_phone && (
            <a href={`tel:${lead.contact_phone}`} className="tnum underline underline-offset-2">
              {lead.contact_phone}
            </a>
          )}
        </div>
        <p className="display shrink-0 text-2xl tnum">
          {lead.total_kzt === null ? "" : money(lead.total_kzt)}
        </p>
      </div>
      {nextStep(lead.status) && <NextStepButton lead={lead} save={save} className="self-start" />}
      <FormError error={error} />
      <LeadLinks lead={lead} />
      <div className="grid gap-6 md:grid-cols-2">
        <LeadCard lead={lead} managed={false} />
        <div className="flex min-w-0 flex-col gap-4">
          <StatusField lead={lead} save={save} labelled />
          <AssigneeField lead={lead} save={save} team={team} labelled />
          <RemindField key={lead.remind_at ?? "none"} lead={lead} save={save} labelled />
          <NoteField key={lead.note ?? ""} lead={lead} save={save} labelled />
        </div>
      </div>
    </div>
  );
}

/** Заявка, открытая по ссылке (`/leads?id=`): стоит над доской, даже если её нет на этой странице. */
export function LinkedLead({
  id,
  team,
  onClose,
}: {
  id: string;
  team: Member[];
  onClose: () => void;
}) {
  const valid = looksLikeId(id);
  const titleId = useId();
  const section = useRef<HTMLElement>(null);
  const { data, error, isLoading, mutate } = useSWR(valid ? `/leads/${id}` : null, () =>
    unwrap(api.GET("/leads/{lead_id}", { params: { path: { lead_id: id } } })),
  );

  useEffect(() => {
    section.current?.scrollIntoView?.({ block: "nearest" });
    section.current?.focus({ preventScroll: true });
  }, [id]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (
        event.key === "Escape" &&
        !(event.target as HTMLElement).closest("input, textarea, select")
      ) {
        onClose();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (!valid || isMissing(error)) {
    return (
      <div className="mb-5">
        <MissingRecord title="Такой заявки нет" onClose={onClose}>
          Её могли удалить, или ссылка ведёт в другой магазин. Поищите заявку по имени, телефону или
          номеру.
        </MissingRecord>
      </div>
    );
  }

  return (
    <section
      ref={section}
      tabIndex={-1}
      aria-labelledby={titleId}
      className="mb-5 scroll-mt-4 panel p-5 outline-none"
    >
      <div className="mb-4 flex items-start justify-between gap-3">
        <h2 id={titleId} className="pt-1.5 text-xl">
          {data ? `Заявка № ${data.number}` : "Заявка"}
        </h2>
        <Button
          variant="ghost"
          className="w-11 shrink-0 px-0"
          aria-label="Закрыть заявку"
          onClick={onClose}
        >
          <X aria-hidden />
        </Button>
      </div>
      {isLoading && !data && <Loading />}
      {error && !isMissing(error) ? <LoadError error={error} retry={() => void mutate()} /> : null}
      {data && <LinkedLeadBody key={data.id} source={data} team={team} />}
    </section>
  );
}
