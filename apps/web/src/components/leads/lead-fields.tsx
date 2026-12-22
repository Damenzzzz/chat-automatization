"use client";

import { X } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";

import { CANCEL_REASONS, LEAD_STATUS } from "@/components/dialogs/labels";
import { memberLabel, type Member } from "@/components/shop/team";
import { Button } from "@/components/ui/button";
import { control as fieldControl } from "@/components/ui/field";
import { cn } from "@/lib/utils";

import {
  fromLocalInput,
  isOpen,
  isOverdue,
  nextStep,
  toLocalInput,
  type LeadPatch,
  type LeadRow,
  type LeadStatus,
} from "./use-lead";

export const control = cn(fieldControl, "min-h-11 px-2.5 sm:min-h-10");
export const selectControl = cn(control, "caret pr-8");

const STATUS_TONE: Record<string, string> = {
  new: "bg-sun-soft",
  in_progress: "bg-sky-soft",
  done: "bg-teal/15",
  cancelled: "bg-haze",
};

/** В таблице поле выглядит как текст строки, рамка появляется при наведении. */
const quiet =
  "border-transparent bg-transparent text-sm hover:border-control not-hover:not-focus:bg-none";

type FieldProps = {
  lead: LeadRow;
  save: (patch: LeadPatch) => Promise<void>;
  /** В таблице подпись уже есть в шапке колонки, в карточке её надо показать. */
  labelled?: boolean;
};

function Labelled({
  label,
  visible,
  children,
}: {
  label: string;
  visible?: boolean;
  children: ReactNode;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className={visible ? "text-sm font-medium" : "sr-only"}>{label}</span>
      {children}
    </label>
  );
}

export function StatusField({ lead, save, labelled }: FieldProps) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Labelled label="Статус заявки" visible={labelled}>
        <select
          value={lead.status}
          onChange={(event) => void save({ status: event.target.value as LeadStatus })}
          className={cn(
            selectControl,
            !labelled && "border-transparent text-sm font-medium",
            !labelled && STATUS_TONE[lead.status],
          )}
        >
          {Object.entries(LEAD_STATUS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </Labelled>
      {lead.status === "cancelled" && (
        <Labelled label="Причина отказа" visible={labelled}>
          <select
            value={lead.cancel_reason ?? ""}
            onChange={(event) =>
              void save({
                cancel_reason: (event.target.value || null) as LeadPatch["cancel_reason"],
              })
            }
            className={cn(selectControl, !labelled && quiet)}
          >
            <option value="">Причина отказа</option>
            {Object.entries(CANCEL_REASONS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Labelled>
      )}
    </div>
  );
}

/** Главное действие строки: перевести заявку дальше одним нажатием. */
export function NextStepButton({
  lead,
  save,
  className,
}: Pick<FieldProps, "lead" | "save"> & { className?: string }) {
  const step = nextStep(lead.status);
  if (!step) return null;
  return (
    <Button
      variant={lead.status === "new" ? "primary" : "secondary"}
      aria-label={`${step.label}: заявка ${lead.number}`}
      onClick={() => void save({ status: step.status })}
      className={className}
    >
      {step.label}
    </Button>
  );
}

export function AssigneeField({ lead, save, labelled, team }: FieldProps & { team: Member[] }) {
  const known = !lead.assignee_id || team.some((member) => member.id === lead.assignee_id);
  return (
    <Labelled label="Ответственный" visible={labelled}>
      <select
        value={lead.assignee_id ?? ""}
        onChange={(event) => void save({ assignee_id: event.target.value || null })}
        className={cn(selectControl, !labelled && quiet, !lead.assignee_id && "text-steel")}
      >
        <option value="">Не назначен</option>
        {!known && lead.assignee_id && (
          <option value={lead.assignee_id}>{lead.assignee_name ?? "Сотрудник"}</option>
        )}
        {team.map((member) => (
          <option key={member.id} value={member.id}>
            {memberLabel(member)}
          </option>
        ))}
      </select>
    </Labelled>
  );
}

export function RemindField({ lead, save, labelled }: FieldProps) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const initial = toLocalInput(lead.remind_at);
  const [value, setValue] = useState(initial);
  const open = isOpen(lead.status);
  const overdue = isOverdue(lead);
  const showClosedHint = !open && Boolean(labelled);
  const noteId = overdue || showClosedHint ? `${id}-note` : undefined;

  function commit() {
    if (value === initial) return;
    void save({ remind_at: fromLocalInput(value) });
  }

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 flex-col gap-1.5">
        <label htmlFor={id} className={labelled ? "text-sm font-medium" : "sr-only"}>
          Напомнить
        </label>
        <div className="flex min-w-0 items-center gap-1">
          <input
            ref={inputRef}
            id={id}
            type="datetime-local"
            value={value}
            disabled={!open}
            aria-describedby={noteId}
            onChange={(event) => setValue(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") commit();
            }}
            className={cn(control, overdue && "border-ink bg-sun-soft")}
          />
          {lead.remind_at && open && (
            <button
              type="button"
              aria-label="Убрать напоминание"
              onClick={() => {
                setValue("");
                void save({ remind_at: null });
                inputRef.current?.focus();
              }}
              className="flex size-11 shrink-0 items-center justify-center rounded-md hover:bg-haze sm:size-10"
            >
              <X className="size-4" aria-hidden />
            </button>
          )}
        </div>
      </div>
      {overdue && (
        <p id={noteId} className="text-xs font-semibold">
          Пора напомнить
        </p>
      )}
      {!overdue && showClosedHint && (
        <p id={noteId} className="text-xs text-steel">
          Напоминание ставится только на открытую заявку.
        </p>
      )}
    </div>
  );
}

export function NoteField({ lead, save, labelled }: FieldProps) {
  const [value, setValue] = useState(lead.note ?? "");
  return (
    <Labelled label="Заметка" visible={labelled}>
      <textarea
        rows={labelled ? 2 : 1}
        maxLength={2000}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onBlur={() => {
          if (value.trim() !== (lead.note ?? "")) void save({ note: value });
        }}
        placeholder="Для команды"
        className={cn(control, "resize-y py-2 leading-normal")}
      />
    </Labelled>
  );
}
