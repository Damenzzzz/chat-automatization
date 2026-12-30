"use client";

import { Search } from "lucide-react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import useSWR from "swr";

import { useSeason } from "@/components/festive/season";
import { ArticleCard } from "@/components/knowledge/article-card";
import { ArticleForm } from "@/components/knowledge/article-form";
import { UnansweredQuestions, useUnanswered } from "@/components/knowledge/unanswered-questions";
import { useSession } from "@/components/shell/session";
import { Button } from "@/components/ui/button";
import { Empty, LoadError, Loading, Page, PageHeader } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, plural } from "@/lib/format";
import { useRecordParam } from "@/lib/record-param";

const HolidayForm = dynamic(() =>
  import("@/components/festive/holiday-form").then((mod) => mod.HolidayForm),
);

const PAGE_SIZE = 30;
const STARTERS = ["Доставка", "Оплата", "Возврат и обмен", "Адрес и график"] as const;

export function KnowledgeView() {
  const params = useSearchParams();
  return (
    <Knowledge
      key={params.toString()}
      query={params.get("q") ?? ""}
      openNew={params.get("new") === "1"}
      question={params.get("question")}
    />
  );
}

function Knowledge({
  query,
  openNew,
  question,
}: {
  query: string;
  openNew: boolean;
  question: string | null;
}) {
  const { me } = useSession();
  const editable = Boolean(me && !me.demo);
  const newLink = useRecordParam("new");
  const season = useSeason();
  const questions = useUnanswered().data?.groups.length ?? 0;
  const [input, setInput] = useState(query);
  const [q, setQ] = useState(query);
  const [offset, setOffset] = useState(0);
  const [draft, setDraft] = useState<{ id: number; title: string } | null>(
    openNew ? { id: 1, title: "" } : null,
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(input.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [input]);

  const { data, error, isLoading, mutate } = useSWR(
    `/kb?q=${q}&offset=${offset}`,
    () =>
      unwrap(
        api.GET("/kb", {
          params: { query: { q: q || undefined, offset, limit: PAGE_SIZE } },
        }),
      ),
    {
      keepPreviousData: true,
      refreshInterval: (current) => (current?.items.some((item) => item.indexing) ? 5000 : 0),
    },
  );

  const total = data?.total ?? 0;
  const noArticles = Boolean(data && total === 0 && !q);

  function closeDraft() {
    setDraft(null);
    // Иначе та же ссылка во второй раз ничего не откроет: адрес уже такой.
    if (openNew) newLink.close();
  }

  function openDraft(title = "") {
    setDraft((prev) => ({ id: (prev?.id ?? 0) + 1, title }));
  }

  return (
    <Page>
      <PageHeader
        title="База знаний"
        actions={
          editable ? (
            <Button
              variant={draft || questions > 0 ? "secondary" : "primary"}
              onClick={() => (draft ? closeDraft() : openDraft(""))}
            >
              {draft ? "Скрыть форму" : "Добавить статью"}
            </Button>
          ) : undefined
        }
      >
        {data && total > 0
          ? `В базе ${count(total)} ${plural(total, "статья", "статьи", "статей")}. Бот отвечает покупателям о доставке, оплате и условиях по ним.`
          : "Ответы о доставке, оплате, возврате и графике, на которые опирается бот."}
      </PageHeader>

      <UnansweredQuestions editable={editable} focusId={question} onLearned={() => void mutate()} />

      {editable && season && <HolidayForm onDone={() => void mutate()} />}

      {editable && draft && (
        <section aria-label="Новая статья" className="mb-4 panel p-4 sm:p-6">
          <h2 className="mb-3 text-lg">Новая статья</h2>
          <ArticleForm
            key={draft.id}
            initialTitle={draft.title}
            onCancel={closeDraft}
            onDone={() => {
              setOffset(0);
              void mutate();
              closeDraft();
            }}
          />
        </section>
      )}

      {!noArticles && <h2 className="mt-2 mb-3 text-xl">Что бот уже знает</h2>}

      {!noArticles && (
        <div className="relative mb-3 max-w-md">
          <label htmlFor="kb-search" className="sr-only">
            Поиск по заголовку или тексту
          </label>
          <Search className="absolute top-3.5 left-3 size-4 text-steel sm:top-3" aria-hidden />
          <input
            id="kb-search"
            type="search"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder="Поиск по заголовку или тексту"
            className="min-h-11 w-full rounded-md border border-control/70 bg-paper pr-3 pl-9 text-base text-ink hover:border-ink focus-visible:border-sky-deep sm:min-h-10"
          />
        </div>
      )}

      {isLoading && !data && <Loading />}
      {error ? <LoadError error={error} retry={() => void mutate()} /> : null}

      {noArticles && (
        <section aria-label="С чего начать" className="panel p-5 sm:p-6">
          <h2 className="text-lg">База знаний пока пустая</h2>
          <p className="mt-1.5 max-w-2xl text-sm text-steel">
            Добавьте правила магазина — стоимость и сроки доставки, способы оплаты, условия возврата
            и адрес. Бот будет отвечать покупателям по этим статьям, а не переводить диалог на
            менеджера.
          </p>
          {editable && (
            <div className="mt-4 flex flex-wrap gap-2">
              {STARTERS.map((starter) => (
                <Button key={starter} variant="secondary" onClick={() => openDraft(starter)}>
                  {starter}
                </Button>
              ))}
            </div>
          )}
        </section>
      )}

      {data && total === 0 && q && (
        <Empty title="Ничего не нашлось">Попробуйте другое слово или очистите поиск.</Empty>
      )}

      {data && data.items.length > 0 && (
        <>
          <div className="divide-y divide-line panel px-4 py-2 sm:px-5">
            {data.items.map((article) => (
              <ArticleCard
                key={article.id}
                article={article}
                editable={editable}
                onChanged={() => {
                  if (offset > 0 && data.items.length === 1) {
                    setOffset(Math.max(0, offset - PAGE_SIZE));
                  }
                  void mutate();
                }}
              />
            ))}
          </div>
          {total > PAGE_SIZE && (
            <nav
              aria-label="Страницы базы знаний"
              className="mt-4 flex flex-wrap items-center gap-3"
            >
              <Button
                variant="secondary"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              >
                Назад
              </Button>
              <p className="text-sm text-steel tnum">
                {count(offset + 1)}–{count(Math.min(offset + PAGE_SIZE, total))} из {count(total)}
              </p>
              <Button
                variant="secondary"
                disabled={offset + PAGE_SIZE >= total}
                onClick={() => setOffset(offset + PAGE_SIZE)}
              >
                Дальше
              </Button>
            </nav>
          )}
        </>
      )}
    </Page>
  );
}
