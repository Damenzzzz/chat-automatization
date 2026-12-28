"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { useSWRConfig } from "swr";

import { focusFirstError, SelectField, TextArea, TextField } from "@/components/ui/field";
import { FormFooter } from "@/components/ui/form-footer";
import { Notice } from "@/components/ui/notice";
import { FormError } from "@/components/ui/page";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

import {
  CHAINS_KEY,
  META,
  TEXT_MAX,
  TEXT_MIN,
  writesToCustomer,
  type Chain,
  type Field,
  type Settings,
} from "./catalog";

type Draft = Record<string, string | boolean>;

function toDraft(chain: Chain, settings: Settings): Draft {
  const draft: Draft = {};
  for (const field of META[chain.kind]?.fields ?? []) {
    const value = settings[field.key] ?? chain.defaults[field.key];
    draft[field.key] = field.kind === "bool" ? Boolean(value) : String(value ?? "");
  }
  if (writesToCustomer(chain)) draft.mode = String(settings.mode ?? "approve");
  return draft;
}

function toSettings(chain: Chain, draft: Draft): Settings {
  const settings: Settings = { ...draft };
  for (const field of META[chain.kind]?.fields ?? []) {
    if (field.kind === "number") settings[field.key] = Number(draft[field.key]);
    if (field.kind === "text") settings[field.key] = String(draft[field.key]).trim();
  }
  return settings;
}

function check(chain: Chain, draft: Draft): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const field of META[chain.kind]?.fields ?? []) {
    const value = draft[field.key];
    if (field.kind === "number") {
      const text = String(value).trim();
      const number = Number(text);
      if (!/^\d+$/.test(text) || number < field.min || number > field.max) {
        errors[field.key] = `Укажите целое число от ${field.min} до ${field.max}.`;
      }
    }
    if (field.kind === "text" && String(value).trim().length < TEXT_MIN) {
      errors[field.key] = `Напишите хотя бы ${TEXT_MIN} символов.`;
    }
  }
  return errors;
}

function Input({
  field,
  value,
  error,
  disabled,
  onChange,
}: {
  field: Field;
  value: string | boolean;
  error?: string;
  disabled: boolean;
  onChange: (next: string | boolean) => void;
}) {
  if (field.kind === "bool") {
    return (
      <Switch
        checked={Boolean(value)}
        disabled={disabled}
        label={field.label}
        hint={field.hint}
        onChange={onChange}
      />
    );
  }
  if (field.kind === "recipients") {
    return (
      <SelectField
        label={field.label}
        value={String(value)}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        hint="Свой Telegram каждый привязывает в настройках."
      >
        <option value="owner">Только владельцу</option>
        <option value="team">Владельцу и менеджерам</option>
      </SelectField>
    );
  }
  if (field.kind === "number") {
    return (
      <TextField
        label={field.label}
        unit={field.unit}
        inputMode="numeric"
        autoComplete="off"
        value={String(value)}
        error={error}
        hint={field.hint}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }
  return (
    <TextArea
      label={field.label}
      rows={3}
      maxLength={TEXT_MAX}
      value={String(value)}
      error={error}
      hint={field.hint}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

function ModeChoice({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (next: string) => void;
}) {
  const name = useId();
  const options = [
    [
      "approve",
      "Сначала показать мне",
      "Сообщение ждёт в журнале и на «Сегодня», пока вы его не отправите.",
    ],
    ["auto", "Отправлять самому", "Бот пишет покупателю сразу, кроме ночи и паузы бота."],
  ];
  return (
    <fieldset className="min-w-0">
      <legend className="text-sm font-medium text-ink">Как отправлять покупателю</legend>
      <div className="mt-1.5 flex flex-col gap-1">
        {options.map(([key, label, hint]) => (
          <label key={key} className="flex min-h-11 items-start gap-2.5 py-1.5 text-base">
            <input
              type="radio"
              name={name}
              value={key}
              checked={value === key}
              disabled={disabled}
              onChange={() => onChange(key)}
              className="mt-1 size-5 shrink-0 accent-ink"
            />
            <span className="min-w-0">
              <span className="block">{label}</span>
              <span className="block text-sm text-steel">{hint}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function ChainSettings({
  chain,
  editable,
  readOnlyNote,
  onPreview,
}: {
  chain: Chain;
  editable: boolean;
  readOnlyNote: string;
  onPreview: (settings: Settings) => void;
}) {
  const { mutate } = useSWRConfig();
  const [saved, setSaved] = useState(() => toDraft(chain, chain.settings));
  const [draft, setDraft] = useState(saved);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const fields = META[chain.kind]?.fields ?? [];
  const writes = writesToCustomer(chain);

  function change(key: string, value: string | boolean) {
    const next = { ...draft, [key]: value };
    setDraft(next);
    setDone(false);
    if (errors[key]) setErrors((current) => ({ ...current, [key]: "" }));
    onPreview(toSettings(chain, next));
  }

  function reset() {
    setDraft(saved);
    setErrors({});
    onPreview(toSettings(chain, saved));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable || !dirty) return;
    const found = check(chain, draft);
    setErrors(found);
    if (Object.keys(found).length) {
      if (form.current) focusFirstError(form.current);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await unwrap(
        api.PUT("/chains/{kind}", {
          params: { path: { kind: chain.kind } },
          body: { settings: toSettings(chain, draft) },
        }),
      );
      const fresh = toDraft(next, next.settings);
      setSaved(fresh);
      setDraft(fresh);
      setDone(true);
      await mutate(CHAINS_KEY);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  const disabled = !editable || busy;

  return (
    <form
      ref={form}
      noValidate
      aria-label={`Настройки цепочки «${chain.title}»`}
      onSubmit={(event) => void submit(event)}
      className="flex max-w-2xl flex-col gap-4"
    >
      {writes && (
        <Notice kind="warning">
          Эта цепочка пишет покупателям от имени магазина.{" "}
          {draft.mode === "auto"
            ? "Сообщения уходят без вашей проверки — перечитайте тексты."
            : "Каждое сообщение вы увидите до отправки."}
        </Notice>
      )}
      {fields.length === 0 && !writes && (
        <p className="text-sm text-steel">У этой цепочки нет настроек: её можно только включить.</p>
      )}
      {fields.map((field) => (
        <Input
          key={field.key}
          field={field}
          value={draft[field.key]}
          error={errors[field.key]}
          disabled={disabled}
          onChange={(value) => change(field.key, value)}
        />
      ))}
      {writes && (
        <ModeChoice
          value={String(draft.mode)}
          disabled={disabled}
          onChange={(value) => change("mode", value)}
        />
      )}
      <FormError error={error} />
      {editable ? (
        <FormFooter dirty={dirty} busy={busy} saved={done} onReset={reset} />
      ) : (
        <p className="text-sm text-steel">{readOnlyNote}</p>
      )}
    </form>
  );
}
