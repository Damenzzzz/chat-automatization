"use client";

import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { SelectField, TextArea, TextField, focusFirstError } from "@/components/ui/field";
import { FormError } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

import { formatMoneyInput, parseMoney, splitWords } from "./tender-math";

export type TenderSearch = Schemas["TenderSearchOut"];
export type Tender = Schemas["TenderOut"];

export function MoneyField({
  label,
  value,
  onChange,
  hint,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <TextField
      label={label}
      optional
      inputMode="numeric"
      autoComplete="off"
      unit="₸"
      value={value}
      hint={hint}
      disabled={disabled}
      maxLength={20}
      onChange={(event) => onChange(event.target.value)}
      onBlur={() => onChange(formatMoneyInput(parseMoney(value)))}
    />
  );
}

export function SearchForm({
  search,
  onSaved,
  onCancel,
}: {
  search?: TenderSearch;
  onSaved: (saved: TenderSearch) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(search?.name ?? "");
  const [keywords, setKeywords] = useState(search?.keywords.join(", ") ?? "");
  const [minus, setMinus] = useState(search?.minus_words.join(", ") ?? "");
  const [regions, setRegions] = useState(search?.regions.join(", ") ?? "");
  const [amountMin, setAmountMin] = useState(formatMoneyInput(search?.amount_min ?? null));
  const [amountMax, setAmountMax] = useState(formatMoneyInput(search?.amount_max ?? null));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [problems, setProblems] = useState<Record<string, string>>({});

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const words = splitWords(keywords);
    const codes = splitWords(regions);
    const found: Record<string, string> = {};
    if (!name.trim()) found.name = "Назовите поиск, например «Бумага для школ».";
    if (words.length === 0) found.keywords = "Добавьте хотя бы одно слово.";
    else if (words.some((word) => word.length < 2)) found.keywords = "Слово — от двух букв.";
    else if (words.length > 10) found.keywords = "Не больше 10 слов.";
    if (codes.some((code) => !/^\d{2,9}$/.test(code)))
      found.regions = "Только цифры кода, от 2 до 9 знаков.";
    const min = parseMoney(amountMin);
    const max = parseMoney(amountMax);
    if (min !== null && max !== null && min > max) found.amount = "«От» больше, чем «до».";
    setProblems(found);
    if (Object.keys(found).length > 0) {
      focusFirstError(form);
      return;
    }
    const body = {
      name: name.trim(),
      keywords: words,
      minus_words: splitWords(minus),
      regions: codes,
      amount_min: min,
      amount_max: max,
      is_active: search?.is_active ?? true,
    };
    setBusy(true);
    setError(null);
    try {
      const saved = search
        ? await unwrap(
            api.PATCH("/tenders/searches/{search_id}", {
              params: { path: { search_id: search.id } },
              body,
            }),
          )
        : await unwrap(api.POST("/tenders/searches", { body }));
      onSaved(saved);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
      <TextField
        label="Название"
        value={name}
        maxLength={120}
        error={problems.name}
        onChange={(event) => setName(event.target.value)}
      />
      <TextArea
        label="Что вы продаёте"
        rows={2}
        value={keywords}
        error={problems.keywords}
        hint="Слова через запятую. Портал ищет их в названии и описании лота с учётом окончаний."
        onChange={(event) => setKeywords(event.target.value)}
      />
      <TextArea
        label="Не показывать, если в тексте есть"
        optional
        rows={2}
        value={minus}
        hint="Например: ремонт, аренда."
        onChange={(event) => setMinus(event.target.value)}
      />
      <TextField
        label="Места поставки"
        optional
        inputMode="numeric"
        value={regions}
        error={problems.regions}
        hint="Начало кода КАТО через запятую — его видно в карточке лота. Пусто — все регионы."
        onChange={(event) => setRegions(event.target.value)}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <MoneyField label="Сумма лота от" value={amountMin} onChange={setAmountMin} />
        <MoneyField label="до" value={amountMax} onChange={setAmountMax} />
      </div>
      {problems.amount && <p className="text-sm text-alert">{problems.amount}</p>}
      <FormError error={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={busy}>
          {search ? "Сохранить" : "Добавить поиск"}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
          Отмена
        </Button>
      </div>
    </form>
  );
}

function localInput(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function ManualForm({
  onSaved,
  onCancel,
}: {
  onSaved: (saved: Tender) => void;
  onCancel: () => void;
}) {
  const [portal, setPortal] = useState<"samruk" | "mitwork" | "other">("samruk");
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [customer, setCustomer] = useState("");
  const [amount, setAmount] = useState("");
  const [deadline, setDeadline] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [problems, setProblems] = useState<Record<string, string>>({});

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const found: Record<string, string> = {};
    if (title.trim().length < 3) found.title = "Напишите, что закупают — от трёх букв.";
    if (url.trim() && !/^https?:\/\/\S+$/i.test(url.trim()))
      found.url = "Ссылка начинается с https://";
    setProblems(found);
    if (Object.keys(found).length > 0) {
      focusFirstError(form);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const saved = await unwrap(
        api.POST("/tenders", {
          body: {
            portal,
            stage: "watching",
            title: title.trim(),
            url: url.trim() || null,
            customer_name: customer.trim() || null,
            amount_kzt: parseMoney(amount),
            deadline_at: localInput(deadline),
            description: description.trim() || null,
          },
        }),
      );
      onSaved(saved);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
      <SelectField
        label="Площадка"
        value={portal}
        onChange={(event) => setPortal(event.target.value as typeof portal)}
      >
        <option value="samruk">Самрук-Қазына</option>
        <option value="mitwork">mitwork</option>
        <option value="other">Другая</option>
      </SelectField>
      <TextField
        label="Что закупают"
        value={title}
        maxLength={1000}
        error={problems.title}
        onChange={(event) => setTitle(event.target.value)}
      />
      <TextField
        label="Ссылка на лот"
        optional
        type="url"
        inputMode="url"
        value={url}
        maxLength={2048}
        error={problems.url}
        onChange={(event) => setUrl(event.target.value)}
      />
      <TextField
        label="Заказчик"
        optional
        value={customer}
        maxLength={500}
        onChange={(event) => setCustomer(event.target.value)}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <MoneyField label="Сумма лота" value={amount} onChange={setAmount} />
        <TextField
          label="Приём заявок до"
          optional
          type="datetime-local"
          value={deadline}
          onChange={(event) => setDeadline(event.target.value)}
        />
      </div>
      <TextArea
        label="Описание"
        optional
        rows={3}
        maxLength={20_000}
        value={description}
        onChange={(event) => setDescription(event.target.value)}
      />
      <FormError error={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={busy}>
          Добавить лот
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
          Отмена
        </Button>
      </div>
    </form>
  );
}
