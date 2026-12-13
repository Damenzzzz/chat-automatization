"use client";

import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { TextArea, TextField } from "@/components/ui/field";
import { FormError } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

const TITLE_MAX = 200;
const TEXT_MAX = 4000;

export function ArticleForm({
  article,
  initialTitle = "",
  onDone,
  onCancel,
}: {
  article?: Schemas["KbItem"];
  initialTitle?: string;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(article ? (article.title ?? "") : initialTitle);
  const [text, setText] = useState(article ? article.text : "");
  const [textError, setTextError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanText = text.trim();
    if (!cleanText) {
      setTextError("Напишите текст статьи.");
      return;
    }
    const cleanTitle = title.trim() || null;
    setSaving(true);
    setTextError(null);
    setError(null);
    try {
      if (article) {
        await unwrap(
          api.PATCH("/kb/{chunk_id}", {
            params: { path: { chunk_id: article.id } },
            body: { title: cleanTitle, text: cleanText },
          }),
        );
      } else {
        await unwrap(
          api.POST("/kb", {
            body: { title: cleanTitle, text: cleanText },
          }),
        );
      }
      onDone();
    } catch (failure) {
      setError(failure);
      setSaving(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
      <TextField
        label="Заголовок"
        maxLength={TITLE_MAX}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        placeholder="Например: Доставка и самовывоз"
        hint="Необязательно, до 200 символов."
      />
      <TextArea
        label="Текст статьи"
        required
        rows={5}
        maxLength={TEXT_MAX}
        value={text}
        error={textError}
        onChange={(event) => {
          setText(event.target.value);
          if (textError) setTextError(null);
        }}
        placeholder="Напишите условия, тарифы, сроки или ответ на частый вопрос — бот будет опираться на этот текст."
        hint={`${text.length} / ${TEXT_MAX}`}
      />
      <FormError error={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={saving}>
          {article ? "Сохранить" : "Добавить статью"}
        </Button>
        <Button type="button" variant="ghost" disabled={saving} onClick={onCancel}>
          Отмена
        </Button>
      </div>
    </form>
  );
}
