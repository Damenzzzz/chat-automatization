"use client";

import { Pencil, Trash2 } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { FormError } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { whenShort } from "@/lib/format";
import { cn } from "@/lib/utils";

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

  const [expanded, setExpanded] = useState(false);
  const label = article.title ?? "Статья без заголовка";
  const long = article.text.length > 280 || article.text.split("\n").length > 3;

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
    <article className="py-3 first:pt-1 last:pb-1">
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
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
            <h2 className="min-w-0 flex-1 basis-40 pt-2 text-base font-semibold break-words text-ink">
              {article.title ?? <span className="font-normal text-steel">Без заголовка</span>}
            </h2>
            {editable && (
              <div className="flex flex-wrap items-center gap-1">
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
                      <span className="max-sm:sr-only">Изменить</span>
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
                      <span className="max-sm:sr-only">Удалить</span>
                    </Button>
                  </>
                )}
              </div>
            )}
          </div>
          <p
            id={`kb-text-${article.id}`}
            className={cn(
              "mt-1 max-w-3xl text-sm leading-relaxed break-words whitespace-pre-line text-ink",
              long && !expanded && "line-clamp-3",
            )}
          >
            {article.text}
          </p>
          {long && (
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={`kb-text-${article.id}`}
              onClick={() => setExpanded(!expanded)}
              className="min-h-11 text-sm font-medium text-sky-deep underline-offset-2 hover:underline sm:min-h-8"
            >
              {expanded ? "Свернуть" : "Показать полностью"}
            </button>
          )}
          {error ? (
            <div className="mt-3">
              <FormError error={error} />
            </div>
          ) : null}
          <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-steel">
            <span>{sourceLabel(article.source)}</span>
            <span className="tnum">Обновлено {whenShort(article.updated_at)}</span>
            {article.indexing && (
              <Chip className="bg-sky-soft font-medium text-ink">Бот ещё запоминает</Chip>
            )}
          </p>
        </>
      )}
    </article>
  );
}
