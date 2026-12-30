"use client";

import { useState, type FormEvent } from "react";
import useSWR from "swr";

import { FormFooter } from "@/components/ui/form-footer";
import { TextField, focusFirstError } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { FormError, LoadError, Loading, Section } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { ApiError, unwrap } from "@/lib/api/errors";

import { validBin } from "./tender-math";

type Profile = Schemas["TenderProfileIn"];
type Key = keyof Profile;

const EMPTY: Record<Key, string> = {
  name: "",
  bin: "",
  address: "",
  bank: "",
  iik: "",
  bik: "",
  director: "",
  phone: "",
  email: "",
};

const FIELDS: { key: Key; label: string; max: number; hint?: string; required?: boolean }[] = [
  {
    key: "name",
    label: "Название компании",
    max: 300,
    required: true,
    hint: "Как в документах: ТОО «…» или ИП …",
  },
  { key: "bin", label: "БИН или ИИН", max: 24, required: true },
  { key: "address", label: "Юридический адрес", max: 500 },
  { key: "director", label: "Руководитель", max: 200, hint: "Фамилия и инициалы — для подписи." },
  { key: "bank", label: "Банк", max: 300 },
  { key: "iik", label: "ИИК (IBAN)", max: 40, hint: "20 знаков, начинается с KZ." },
  { key: "bik", label: "БИК", max: 24 },
  { key: "phone", label: "Телефон", max: 32 },
  { key: "email", label: "Почта", max: 254 },
];

const MESSAGES: Partial<Record<Key, string>> = {
  name: "Напишите название компании.",
  bin: "БИН не проходит проверку: в нём 12 цифр, последняя — контрольная. Проверьте цифры.",
  iik: "ИИК не проходит проверку. Скопируйте его из выписки банка целиком.",
  bik: "БИК — 8 латинских букв и цифр, например CASPKZKA.",
};

function toForm(profile: Schemas["TenderProfileOut"] | null | undefined): Record<Key, string> {
  if (!profile) return EMPTY;
  return Object.fromEntries(
    (Object.keys(EMPTY) as Key[]).map((key) => [key, profile[key] ?? ""]),
  ) as Record<Key, string>;
}

function localErrors(form: Record<Key, string>): Key[] {
  const wrong: Key[] = [];
  if (!form.name.trim()) wrong.push("name");
  if (!validBin(form.bin)) wrong.push("bin");
  return wrong;
}

export function ProfileForm({ canEdit }: { canEdit: boolean }) {
  const { data, error, isLoading, mutate } = useSWR("/tenders/profile", () =>
    unwrap(api.GET("/tenders/profile")),
  );
  if (isLoading) return <Loading />;
  if (error && data === undefined) return <LoadError error={error} retry={() => void mutate()} />;
  return (
    <ProfileEditor
      key={data ? "profile" : "new"}
      profile={data ?? null}
      canEdit={canEdit}
      onSaved={(next) => void mutate(next, { revalidate: false })}
    />
  );
}

function ProfileEditor({
  profile,
  canEdit,
  onSaved,
}: {
  profile: Schemas["TenderProfileOut"] | null;
  canEdit: boolean;
  onSaved: (next: Schemas["TenderProfileOut"]) => void;
}) {
  const saved = toForm(profile);
  const [form, setForm] = useState(saved);
  const [wrong, setWrong] = useState<Key[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);
  const dirty = (Object.keys(EMPTY) as Key[]).some((key) => form[key] !== saved[key]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = event.currentTarget;
    const local = localErrors(form);
    setWrong(local);
    if (local.length) {
      requestAnimationFrame(() => focusFirstError(target));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body = Object.fromEntries(
        (Object.keys(EMPTY) as Key[]).map((key) => [key, form[key].trim() || null]),
      ) as Profile;
      const next = await unwrap(api.PUT("/tenders/profile", { body }));
      setDone(true);
      onSaved(next);
    } catch (failure) {
      if (failure instanceof ApiError && failure.fields.length) {
        setWrong(failure.fields.filter((field): field is Key => field in EMPTY));
        requestAnimationFrame(() => focusFirstError(target));
      } else {
        setError(failure);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      title="Реквизиты компании"
      description="Заполните один раз: они попадут в коммерческое предложение и техническую спецификацию."
    >
      {!canEdit && (
        <Notice className="mb-4">
          Реквизиты меняет владелец магазина. Вы видите их для проверки.
        </Notice>
      )}
      <form noValidate onSubmit={(event) => void submit(event)}>
        <fieldset disabled={!canEdit} className="grid gap-4 sm:grid-cols-2">
          {FIELDS.map((field) => (
            <TextField
              key={field.key}
              label={field.label}
              className={
                field.key === "name" || field.key === "address" ? "sm:col-span-2" : undefined
              }
              optional={!field.required}
              maxLength={field.max}
              inputMode={field.key === "bin" ? "numeric" : undefined}
              type={field.key === "email" ? "email" : field.key === "phone" ? "tel" : "text"}
              autoComplete="off"
              value={form[field.key]}
              hint={field.hint}
              error={
                wrong.includes(field.key) ? (MESSAGES[field.key] ?? "Проверьте поле.") : undefined
              }
              onChange={(event) => {
                setDone(false);
                setForm({ ...form, [field.key]: event.target.value });
              }}
            />
          ))}
        </fieldset>
        <FormError error={error} />
        {canEdit && (
          <div className="mt-5">
            <FormFooter
              dirty={dirty}
              busy={busy}
              saved={done}
              saveLabel="Сохранить реквизиты"
              savedLabel="Реквизиты сохранены"
              onReset={() => {
                setForm(saved);
                setWrong([]);
              }}
            />
          </div>
        )}
      </form>
    </Section>
  );
}
