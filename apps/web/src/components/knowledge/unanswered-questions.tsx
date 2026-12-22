"use client";

import { useState, type FormEvent } from "react";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { TextArea } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { FormError, LoadError, Loading } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, plural, whenShort } from "@/lib/format";

type Group = Schemas["UnansweredGroupOut"];
type Outcome = { question: string; learned: boolean };

const DAYS = 30;
const SHOWN = 5;

function localDate(date: Date): string {
  const shifted = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return shifted.toISOString().slice(0, 10);
}

export function lastDays(days: number, now = new Date()) {
  const from = new Date(now.getTime() - (days - 1) * 86_400_000);
  return { date_from: localDate(from), date_to: localDate(now) };
}

function Question({
  group,
  editable,
  onResolved,
}: {
  group: Group;
  editable: boolean;
  onResolved: (outcome: Outcome) => void;
}) {
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState<"answer" | "hide" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const body = { also_resolve: group.ids.slice(1) };
  const path = { params: { path: { unanswered_id: group.ids[0] } } };

  async function run(kind: "answer" | "hide") {
    setBusy(kind);
    setError(null);
    try {
      if (kind === "answer") {
        await unwrap(
          api.POST("/unanswered/{unanswered_id}/answer", {
            ...path,
            body: { ...body, answer: answer.trim() },
          }),
        );
      } else {
        await unwrap(api.POST("/unanswered/{unanswered_id}/dismiss", { ...path, body }));
      }
      onResolved({ question: group.question, learned: kind === "answer" });
    } catch (failure) {
      setError(failure);
      setBusy(null);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (answer.trim()) void run("answer");
  }

  return (
    <li className="grid gap-x-6 gap-y-3 py-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className="min-w-0">
        <p className="text-base font-medium break-words">{group.question}</p>
        <p className="mt-0.5 text-sm text-steel tnum">
          Спросили {count(group.count)} {plural(group.count, "раз", "раза", "раз")}
          {group.last_asked_at ? `, последний ${whenShort(group.last_asked_at)}` : ""}
        </p>
        {group.examples.length > 1 && (
          <p className="mt-1 text-sm break-words text-steel">
            Ещё так: {group.examples.slice(1, 3).join("; ")}
          </p>
        )}
      </div>
      {editable && (
        <form onSubmit={submit} className="flex min-w-0 flex-col gap-2">
          <TextArea
            label={`Ответ на вопрос: ${group.question}`}
            className="[&>label]:sr-only"
            rows={2}
            maxLength={4000}
            placeholder="Напишите ответ так, как сказали бы покупателю"
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <FormError error={error} />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              loading={busy === "answer"}
              disabled={!answer.trim() || busy !== null}
            >
              Научить бота
            </Button>
            <Button
              variant="ghost"
              loading={busy === "hide"}
              disabled={busy !== null}
              aria-label={`Скрыть вопрос без ответа: ${group.question}`}
              onClick={() => void run("hide")}
            >
              Скрыть
            </Button>
          </div>
        </form>
      )}
    </li>
  );
}

export function useUnanswered() {
  const [range] = useState(() => lastDays(DAYS));
  return useSWR(`/analytics/unanswered?${range.date_from}&${range.date_to}`, () =>
    unwrap(api.GET("/analytics/unanswered", { params: { query: range } })),
  );
}

export function UnansweredQuestions({
  editable,
  onLearned,
}: {
  editable: boolean;
  onLearned: () => void;
}) {
  const { data, error, isLoading, mutate } = useUnanswered();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [all, setAll] = useState(false);

  if (isLoading) return <Loading label="Ищем вопросы без ответа" />;
  if (error || !data) return <LoadError error={error} retry={() => void mutate()} />;

  const groups = data.groups;
  const asked = groups.reduce((sum, group) => sum + group.count, 0);
  const shown = all ? groups : groups.slice(0, SHOWN);

  return (
    <>
      {outcome && (
        <Notice kind={outcome.learned ? "success" : "info"} className="mb-4">
          {outcome.learned
            ? `Бот запомнил ответ на «${outcome.question}». Начнёт отвечать через минуту.`
            : `Вопрос «${outcome.question}» скрыт.`}
        </Notice>
      )}
      {groups.length > 0 && (
        <section aria-labelledby="unanswered-title" className="mb-6 panel px-4 py-5 sm:px-6">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 id="unanswered-title" className="text-xl">
              Бот не знал ответа
            </h2>
            <span className="rounded-full bg-sun-soft px-2.5 py-0.5 text-sm font-medium tnum">
              {count(groups.length)} {plural(groups.length, "вопрос", "вопроса", "вопросов")}
            </span>
          </div>
          <p className="mt-1 max-w-2xl text-sm text-steel">
            {editable
              ? `Покупатели спросили ${count(asked)} ${plural(asked, "раз", "раза", "раз")} за ${DAYS} дней, и диалог ушёл менеджеру. Ответьте один раз — бот запомнит и дальше ответит сам.`
              : `Покупатели спросили ${count(asked)} ${plural(asked, "раз", "раза", "раз")} за ${DAYS} дней, и диалог ушёл менеджеру.`}
          </p>
          <ul className="mt-2 divide-y divide-line">
            {shown.map((group) => (
              <Question
                key={group.ids[0]}
                group={group}
                editable={editable}
                onResolved={(result) => {
                  setOutcome(result);
                  void mutate();
                  if (result.learned) onLearned();
                }}
              />
            ))}
          </ul>
          {groups.length > shown.length && (
            <Button variant="secondary" className="mt-2" onClick={() => setAll(true)}>
              Показать ещё {count(groups.length - shown.length)}
            </Button>
          )}
        </section>
      )}
    </>
  );
}
