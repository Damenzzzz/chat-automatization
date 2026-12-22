"use client";

import { useState, type FormEvent } from "react";

import { isoDay } from "@/components/posts/labels";
import { Button } from "@/components/ui/button";
import { SelectField, TextField } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { FormError } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

export function PlanModal({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: (posts: Schemas["PostOut"][]) => void;
}) {
  const [start, setStart] = useState(isoDay(new Date()));
  const [count, setCount] = useState("5");
  const [lang, setLang] = useState<"ru" | "kk">("ru");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await unwrap(
        api.POST("/posts/plan", { body: { start, count: Number(count), lang } }),
      );
      onDone(result.items);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <Modal title="План на неделю" onClose={onClose} busy={busy}>
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
        <p className="text-sm text-steel">
          Помощник предложит темы по вашим товарам, базе знаний и праздникам. Тексты напишете потом
          для каждого поста отдельно.
        </p>
        <TextField
          label="С какого дня"
          type="date"
          value={start}
          min={isoDay(new Date())}
          onChange={(event) => setStart(event.target.value)}
          required
        />
        <SelectField
          label="Сколько постов"
          value={count}
          onChange={(event) => setCount(event.target.value)}
        >
          {[3, 4, 5, 6, 7].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Язык"
          value={lang}
          onChange={(event) => setLang(event.target.value === "kk" ? "kk" : "ru")}
        >
          <option value="ru">Русский</option>
          <option value="kk">Қазақша</option>
        </SelectField>
        <FormError error={error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" disabled={busy || !start}>
            {busy ? "Составляем план" : "Составить план"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function NewPostModal({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: (post: Schemas["PostOut"]) => void;
}) {
  const [topic, setTopic] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onDone(
        await unwrap(api.POST("/posts", { body: { topic: topic.trim(), body: "", lang: "ru" } })),
      );
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <Modal title="Новый пост" onClose={onClose} busy={busy}>
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
        <TextField
          label="О чём пост"
          placeholder="Например: привезли пионы из Голландии"
          value={topic}
          maxLength={200}
          onChange={(event) => setTopic(event.target.value)}
          required
        />
        <FormError error={error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" disabled={busy || !topic.trim()}>
            Создать
          </Button>
        </div>
      </form>
    </Modal>
  );
}
