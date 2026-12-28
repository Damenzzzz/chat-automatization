"use client";

import Link from "next/link";
import { useState, type KeyboardEvent } from "react";
import type { ScopedMutator } from "swr";

import { CHANNEL_NAMES, LEAD_STATUS } from "@/components/dialogs/labels";
import { Chip } from "@/components/ui/chip";
import { TextArea, TextField } from "@/components/ui/field";
import { FormError } from "@/components/ui/page";
import type { Schemas } from "@/lib/api/client";
import { money, plural, shortDay } from "@/lib/format";

export const MAX_TAGS = 10;
export const TAG_LENGTH = 30;

export const LANGS: Record<string, string> = {
  ru: "на русском",
  kk: "на казахском",
  mixed: "на русском и казахском",
};

export function invalidateCustomerQueries(mutate: ScopedMutator, excludeKey?: string) {
  void mutate(
    (key) =>
      typeof key === "string" &&
      key !== excludeKey &&
      (key.startsWith("/customers") ||
        key.startsWith("/conversations?") ||
        key === "/conversations/tags" ||
        key.startsWith("/leads")),
  );
}

export function customerInitial(label: string): string {
  return (
    label
      .replace(/[^\p{L}\p{N}]/gu, "")
      .charAt(0)
      .toUpperCase() || "П"
  );
}

export function CustomerMeta({
  channel,
  lang,
  firstSeenAt,
  dialogs,
}: {
  channel: string;
  lang: string | null | undefined;
  firstSeenAt: string;
  dialogs: number;
}) {
  const langLabel = lang ? LANGS[lang] : null;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5">
      <dt className="text-steel">Пишет</dt>
      <dd>{[CHANNEL_NAMES[channel] ?? channel, langLabel].filter(Boolean).join(", ")}</dd>
      <dt className="text-steel">С нами</dt>
      <dd>
        с {shortDay(firstSeenAt)}, {dialogs} {plural(dialogs, "диалог", "диалога", "диалогов")}
      </dd>
    </dl>
  );
}

export function CustomerLeadsList({ leads }: { leads: Schemas["LeadBrief"][] }) {
  if (leads.length === 0) return null;
  return (
    <div>
      <p className="mb-1.5 text-steel">Заявки покупателя</p>
      <ul className="flex flex-col gap-1">
        {leads.map((lead) => (
          <li key={lead.id}>
            <Link
              href={`/leads?id=${lead.id}`}
              className="-mx-2 flex min-h-11 items-center justify-between gap-3 rounded-md px-2 hover:bg-mist sm:min-h-9"
            >
              <span className="tnum">{money(lead.total_kzt)}</span>
              <span className="text-xs text-steel">
                {LEAD_STATUS[lead.status]?.toLowerCase() ?? lead.status},{" "}
                {shortDay(lead.created_at)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function CustomerTagsField({
  customerId,
  initialTags,
  onSave,
}: {
  customerId: string;
  initialTags: string[];
  onSave: (tags: string[]) => Promise<string[]>;
}) {
  const [tags, setTags] = useState(initialTags);
  const [tagInput, setTagInput] = useState("");
  const [error, setError] = useState<unknown>(null);

  async function saveTags(next: string[]) {
    const previous = tags;
    setTags(next);
    setError(null);
    try {
      const saved = await onSave(next);
      setTags(saved);
    } catch (failure) {
      setTags(previous);
      setError(failure);
    }
  }

  function addTag() {
    const text = tagInput
      .replace(/,/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, TAG_LENGTH)
      .trim();
    setTagInput("");
    if (!text || tags.length >= MAX_TAGS) return;
    if (tags.some((tag) => tag.toLowerCase() === text.toLowerCase())) return;
    void saveTags([...tags, text]);
  }

  function onTagKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      addTag();
    }
  }

  return (
    <div>
      {tags.length > 0 && (
        <ul className="mb-2 flex flex-wrap gap-1.5">
          {tags.map((tag) => (
            <li key={tag} className="max-w-full">
              <Chip
                onRemove={() => void saveTags(tags.filter((item) => item !== tag))}
                removeLabel={`Убрать метку «${tag}»`}
              >
                {tag}
              </Chip>
            </li>
          ))}
        </ul>
      )}
      {tags.length < MAX_TAGS ? (
        <TextField
          id={`tags-${customerId}`}
          label="Метки покупателя"
          value={tagInput}
          maxLength={TAG_LENGTH}
          onChange={(event) => setTagInput(event.target.value)}
          onKeyDown={onTagKey}
          onBlur={addTag}
          placeholder="Например: опт, постоянный"
          hint="Enter или запятая добавляет метку."
        />
      ) : (
        <p className="text-xs text-steel">Больше {MAX_TAGS} меток добавить нельзя.</p>
      )}
      {error ? (
        <div className="mt-2">
          <FormError error={error} />
        </div>
      ) : null}
    </div>
  );
}

export function CustomerNoteField({
  customerId,
  initialNote,
  onSave,
}: {
  customerId: string;
  initialNote: string | null | undefined;
  onSave: (note: string) => Promise<void>;
}) {
  const [note, setNote] = useState(initialNote ?? "");
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState<unknown>(null);

  async function save() {
    if (note.trim() === (initialNote ?? "")) return;
    setState("saving");
    setError(null);
    try {
      await onSave(note);
      setState("saved");
    } catch (failure) {
      setError(failure);
      setState("idle");
    }
  }

  return (
    <div>
      <TextArea
        id={`note-${customerId}`}
        label="Заметка для команды"
        rows={3}
        maxLength={2000}
        value={note}
        onChange={(event) => {
          setNote(event.target.value);
          setState("idle");
        }}
        onBlur={() => void save()}
        placeholder="Например: постоянный клиент, заказывает оптом"
        className="resize-none"
      />
      <p role="status" className="mt-1 min-h-4 text-xs text-steel">
        {state === "saving" ? "Сохраняем" : state === "saved" ? "Сохранено" : ""}
      </p>
      <FormError error={error} />
    </div>
  );
}

export function CustomerOptOutField({
  customerId,
  optedOut,
  optedOutAt,
  onToggle,
}: {
  customerId: string;
  optedOut: boolean;
  optedOutAt: string | null | undefined;
  onToggle: (next: boolean) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      await onToggle(!optedOut);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium text-ink">Рассылки</p>
          <p className="text-xs text-steel">
            {optedOut
              ? optedOutAt
                ? `Отказался от рассылок (${shortDay(optedOutAt)})`
                : "Отказался от рассылок"
              : "Может получать рассылки"}
          </p>
        </div>
        <button
          id={`optout-${customerId}`}
          type="button"
          disabled={busy}
          onClick={() => void toggle()}
          className="inline-flex min-h-11 items-center rounded-md border border-line bg-paper px-3 text-xs font-medium text-ink hover:border-control hover:bg-mist disabled:text-steel sm:min-h-9"
        >
          {optedOut ? "Разрешить рассылки" : "Запретить рассылки"}
        </button>
      </div>
      <FormError error={error} />
    </div>
  );
}
