"use client";

import { Pencil, Trash2 } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { FormError } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { whenShort } from "@/lib/format";

import { ArticleForm } from "./article-form";

export function sourceLabel(source: string): string {
  if (source === "manual") return "Вручную";
  if (source === "unanswered") return "Из вопросов покупателей";
  return "При настройке";
}

export function ArticleCard({
  article,
  editable,
  onChanged,
}: {
  article: Schemas["KbItem"];
  editable: boolean;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const label = article.title ?? "Статья без заголовка";

  async function remove() {
    setRemoving(true);
    setError(null);
    try {
      await unwrap(
        api.DELETE("/kb/{chunk_id}", {
          params: { path: { chunk_id: article.id } },
        }),
      );
      onChanged();
    } catch (failure) {
      setError(failure);
      setRemoving(false);
    }
  }

  return (
    <article className="py-4 first:pt-2 last:pb-2">
      {editing ? (
        <div className="rounded-lg bg-mist p-3 sm:p-4">
          <ArticleForm
            article={article}
            onCancel={() => setEditing(false)}
            onDone={() => {
              setEditing(false);
              onChanged();
            }}
          />
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h2 className="min-w-0 flex-1 text-base font-semibold break-words text-ink">
              {article.title ?? <span className="font-normal text-steel">Без заголовка</span>}
            </h2>
            <div className="flex flex-wrap items-center gap-1.5">
              <Chip>{sourceLabel(article.source)}</Chip>
              {article.indexing && (
                <Chip className="bg-sky-soft font-medium text-ink">Индексируется</Chip>
              )}
            </div>
          </div>
          <p className="mt-2 text-sm leading-relaxed break-words whitespace-pre-line text-ink">
            {article.text}
          </p>
          {error ? (
            <div className="mt-3">
              <FormError error={error} />
            </div>
          ) : null}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-steel tnum">Обновлено {whenShort(article.updated_at)}</p>
            {editable && (
              <div className="flex flex-wrap items-center gap-1.5">
                {confirming ? (
                  <>
                    <Button variant="danger" loading={removing} onClick={() => void remove()}>
                      Удалить статью
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={removing}
                      onClick={() => setConfirming(false)}
                    >
                      Отмена
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      variant="ghost"
                      aria-label={`Изменить: ${label}`}
                      onClick={() => {
                        setError(null);
                        setConfirming(false);
                        setEditing(true);
                      }}
                      className="px-3"
                    >
                      <Pencil aria-hidden />
                      Изменить
                    </Button>
                    <Button
                      variant="ghost"
                      aria-label={`Удалить: ${label}`}
                      onClick={() => {
                        setError(null);
                        setConfirming(true);
                      }}
                      className="px-3 text-steel hover:text-alert"
                    >
                      <Trash2 aria-hidden />
                      Удалить
                    </Button>
                  </>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </article>
  );
}
