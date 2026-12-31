"use client";

import { CircleCheck, CircleX, ImagePlus, RotateCcw, SendHorizontal, X } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import useSWR, { useSWRConfig } from "swr";

import { HowBotFound } from "@/components/dialogs/trace";
import type { TraceStep } from "@/components/dialogs/trace-summary";
import { BOT_STATE_KEY } from "@/components/shell/bot-state";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { TextArea } from "@/components/ui/field";
import { FormError } from "@/components/ui/page";
import { api, apiFetch, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { fullDate, money } from "@/lib/format";
import { imageUrl } from "@/lib/image-url";
import { cn } from "@/lib/utils";

import { tryQuestions } from "./try-questions";

type Line = {
  from: "me" | "bot" | "note";
  text: string;
  photo?: string;
  steps?: TraceStep[];
  cards?: Schemas["CardOut"][];
};
type Picked = { file: File; url: string };

async function sendPhoto(
  file: File,
  message: string,
  session: string,
): Promise<Schemas["ChatOut"]> {
  const body = new FormData();
  body.append("session_id", session);
  body.append("message", message);
  body.append("file", file);
  const response = await apiFetch(new Request("/api/sandbox/photo", { method: "POST", body }));
  const json: unknown = await response.json().catch(() => ({}));
  return unwrap(
    Promise.resolve(
      response.ok ? { data: json as Schemas["ChatOut"], response } : { error: json, response },
    ),
  );
}

/** Карточка, которая уйдёт покупателю следом за ответом: снимок, название и цена. */
function SentCard({ card }: { card: Schemas["CardOut"] }) {
  return (
    <figure className="mt-1 w-56 max-w-full overflow-hidden rounded-2xl bg-mist text-left text-sm whitespace-normal">
      {card.image && (
        // eslint-disable-next-line @next/next/no-img-element -- адреса фото магазинов заранее неизвестны
        <img
          src={imageUrl(card.image)}
          alt={`Фото: ${card.name}`}
          className="max-h-56 w-full object-cover"
        />
      )}
      <figcaption className="px-3 py-2">
        <span className="block font-medium">{card.name}</span>
        <span className="tnum">{card.price === null ? "Цена не указана" : money(card.price)}</span>
      </figcaption>
    </figure>
  );
}

export function SandboxChat({
  stage = false,
  niche,
  extra,
}: {
  stage?: boolean;
  niche?: string | null;
  extra?: ReactNode;
}) {
  const [session, setSession] = useState(() => crypto.randomUUID().replaceAll("-", ""));
  const [lines, setLines] = useState<Line[]>([]);
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<Picked | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const log = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const suggestions = tryQuestions(niche);

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [lines, busy]);

  function pick(file: File | undefined) {
    if (!file) return;
    setPicked({ file, url: URL.createObjectURL(file) });
    inputRef.current?.focus();
  }

  function paste(event: ClipboardEvent) {
    const file = [...event.clipboardData.files].find((item) => item.type.startsWith("image/"));
    if (!file) return;
    event.preventDefault();
    pick(file);
  }

  async function send(message: string, photo: Picked | null = null) {
    const value = message.trim();
    if ((!value && !photo) || busy) return;
    setText("");
    setPicked(null);
    setError(null);
    setLines((current) => [...current, { from: "me", text: value, photo: photo?.url }]);
    setBusy(true);
    try {
      const turn = photo
        ? await sendPhoto(photo.file, value, session)
        : await unwrap(
            api.POST("/sandbox/chat", { body: { message: value, session_id: session } }),
          );
      setLines((current) => [
        ...current,
        turn.reply
          ? {
              from: "bot",
              text: turn.reply,
              steps: (turn.trace ?? []) as TraceStep[],
              cards: turn.cards,
            }
          : {
              from: "note",
              text: "Бот передал диалог менеджеру и молчит. Начните новый диалог, чтобы проверить дальше.",
            },
      ]);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void send(text, picked);
    inputRef.current?.focus();
  }

  function restart() {
    setSession(crypto.randomUUID().replaceAll("-", ""));
    setLines([]);
    setPicked(null);
    setError(null);
    inputRef.current?.focus();
  }

  return (
    <div
      className={cn(
        "flex flex-col",
        stage ? "h-full min-h-0" : "h-[28rem] rounded-md border border-line",
      )}
    >
      {stage ? (
        <div className="flex items-center justify-between gap-2 px-3 pt-2 sm:px-6 sm:pt-4">
          <button
            type="button"
            className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm font-medium hover:bg-mist disabled:text-steel disabled:hover:bg-transparent sm:min-h-9"
            disabled={lines.length === 0 && !error}
            onClick={restart}
          >
            <RotateCcw className="size-4" aria-hidden />
            Новый диалог
          </button>
          {extra}
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2 border-b border-line bg-mist px-3 py-2">
          <p className="text-sm text-steel">Покупатели этого не видят, деньги не списываются.</p>
          <button
            type="button"
            className="min-h-11 shrink-0 text-sm font-medium underline underline-offset-2 sm:min-h-9"
            onClick={restart}
          >
            Новый диалог
          </button>
        </div>
      )}
      <div
        ref={log}
        role="log"
        aria-label="Переписка в песочнице"
        className={cn(
          "flex flex-1 flex-col overflow-y-auto overscroll-contain",
          stage ? "gap-3 px-4 py-4 sm:px-8 sm:py-5" : "gap-2 p-3",
        )}
      >
        {lines.length === 0 &&
          (stage ? (
            <div className="my-auto flex max-w-lg flex-col items-start gap-5 py-2 sm:py-6 lg:mt-0">
              <div>
                <h2 className="text-2xl sm:text-[2rem] sm:leading-tight">
                  Спросите бота, как покупатель
                </h2>
                <p className="mt-2 text-steel">
                  Он ответит по вашему каталогу и правилам, как в WhatsApp или Instagram. Покупатели
                  этого не видят, деньги не списываются.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {suggestions.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => void send(suggestion)}
                    className="min-h-11 plush rounded-full bg-mist px-4 py-2 text-left text-sm font-medium hover:bg-sky-soft"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="my-auto flex flex-col items-start gap-2">
              <p className="text-sm text-steel">Напишите как покупатель или начните с примера:</p>
              {suggestions.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => void send(suggestion)}
                  className="min-h-11 rounded-lg border border-control px-3 py-1.5 text-left text-sm hover:bg-mist sm:min-h-10"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          ))}
        {lines.map((line, index) =>
          line.from === "bot" && stage ? (
            <div key={index} className="flex max-w-[85%] flex-col items-end gap-1 self-end">
              <p className="rounded-2xl rounded-br-md bg-sky-soft px-4 py-2.5 break-words whitespace-pre-wrap">
                {line.text}
              </p>
              {line.cards?.map((card) => (
                <SentCard key={card.id} card={card} />
              ))}
              <div className="w-full max-w-md self-end">
                <HowBotFound steps={line.steps ?? []} />
              </div>
            </div>
          ) : (
            <div
              key={index}
              className={cn(
                "max-w-[85%] break-words whitespace-pre-wrap",
                stage ? "rounded-2xl px-4 py-2.5" : "rounded-lg px-3 py-2 text-sm",
                line.from === "me" &&
                  (stage ? "self-start rounded-bl-md bg-mist" : "self-start border border-line"),
                line.from === "bot" && "self-end bg-sky-soft",
                line.from === "note" && "max-w-full self-center text-center text-sm text-steel",
              )}
            >
              {line.photo && (
                // eslint-disable-next-line @next/next/no-img-element -- снимок из памяти браузера
                <img
                  src={line.photo}
                  alt="Ваше фото"
                  className={cn("max-h-56 max-w-full rounded-lg", line.text && "mb-2")}
                />
              )}
              {line.text}
              {line.cards?.map((card) => (
                <SentCard key={card.id} card={card} />
              ))}
            </div>
          ),
        )}
        {busy && (
          <p role="status" className="flex items-center gap-2 self-end text-sm text-steel">
            {stage && (
              <span aria-hidden className="flex gap-1">
                {[0, 1, 2].map((dot) => (
                  <span
                    key={dot}
                    className="size-1.5 animate-typing rounded-full bg-steel"
                    style={{ animationDelay: `${dot * 150}ms` }}
                  />
                ))}
              </span>
            )}
            Бот думает
          </p>
        )}
      </div>
      {error ? (
        <div className={stage ? "px-4 pb-2 sm:px-8" : "px-3 pb-2"}>
          <FormError error={error} />
        </div>
      ) : null}
      <form
        onSubmit={submit}
        onPaste={paste}
        className={cn(
          "flex flex-wrap gap-2",
          stage ? "border-t border-line p-3 sm:px-6 sm:py-4" : "border-t border-line p-2",
        )}
      >
        {picked && (
          <div className="flex basis-full items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element -- снимок из памяти браузера */}
            <img src={picked.url} alt="Выбранное фото" className="h-16 max-w-32 rounded-md" />
            <Button
              variant="ghost"
              aria-label="Убрать фото"
              onClick={() => {
                setPicked(null);
                inputRef.current?.focus();
              }}
            >
              <X aria-hidden />
            </Button>
          </div>
        )}
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          aria-label="Фото для бота"
          hidden
          onChange={(event) => {
            pick(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
        <Button
          variant="ghost"
          aria-label="Прикрепить фото"
          onClick={() => fileRef.current?.click()}
          className={stage ? "min-h-12 px-3" : "px-3"}
        >
          <ImagePlus aria-hidden />
        </Button>
        <label htmlFor="sandbox-message" className="sr-only">
          Сообщение боту
        </label>
        <input
          ref={inputRef}
          id="sandbox-message"
          value={text}
          maxLength={2000}
          onChange={(event) => setText(event.target.value)}
          placeholder={stage ? "Напишите как покупатель" : "Сообщение"}
          className={cn(
            "min-w-0 flex-1 rounded-md border border-control bg-paper px-3 text-base text-ink hover:border-ink focus-visible:border-sky-deep",
            stage ? "min-h-12" : "min-h-11 sm:min-h-10",
          )}
        />
        <Button
          type="submit"
          aria-label="Отправить"
          disabled={(!text.trim() && !picked) || busy}
          className={stage ? "min-h-12 px-4" : "px-3"}
        >
          <SendHorizontal aria-hidden />
        </Button>
      </form>
    </div>
  );
}

type Item = {
  question: string;
  answer: string;
  correct: boolean;
  reason: string;
  kind?: string;
};
type Report = { total: number; correct: number; items: Item[]; checked_at?: string };

const CHECK_KEY = "/sandbox/autotest";

/** Ответ владельца на вопрос, где бот ошибся, становится статьёй базы знаний. */
function Teach({ question }: { question: string }) {
  const { mutate } = useSWRConfig();
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [learned, setLearned] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await unwrap(
        api.POST("/kb", { body: { title: question.slice(0, 200), text: answer.trim() } }),
      );
      setLearned(true);
      void mutate(BOT_STATE_KEY);
      void mutate((key) => typeof key === "string" && key.startsWith("/kb"));
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  if (learned)
    return (
      <p role="status" className="mt-3 font-medium">
        Ответ в базе знаний. Проверьте бота ещё раз через минуту.
      </p>
    );
  return (
    <form onSubmit={submit} className="mt-3 flex flex-col items-start gap-2">
      <TextArea
        label="Как правильно ответить"
        className="w-full"
        rows={2}
        maxLength={4000}
        value={answer}
        onChange={(event) => setAnswer(event.target.value)}
      />
      <FormError error={error} />
      <Button type="submit" variant="secondary" loading={busy} disabled={!answer.trim()}>
        Научить бота
      </Button>
    </form>
  );
}

export function Autotest({ count = 20 }: { count?: number }) {
  const { mutate: mutateGlobal } = useSWRConfig();
  const { data: report, mutate } = useSWR(
    CHECK_KEY,
    async () => (await unwrap(api.GET("/sandbox/autotest"))) as unknown as Report | null,
    { revalidateOnFocus: false },
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const result = await unwrap(api.POST("/sandbox/autotest", { body: { count } }));
      await mutate(result as unknown as Report, { revalidate: false });
      void mutateGlobal(BOT_STATE_KEY);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  const failed = report?.items.filter((item) => !item.correct) ?? [];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" loading={busy} onClick={() => void run()}>
          {report ? "Проверить ещё раз" : `Задать боту ${count} вопросов`}
        </Button>
        {busy && (
          <p role="status" className="text-sm text-steel">
            Вопросы составляются из вашего каталога, это занимает 1–2 минуты.
          </p>
        )}
      </div>
      <FormError error={error} />
      {report && (
        <div>
          <p className="display text-xl">
            <span className="tnum">
              {report.correct} из {report.total}
            </span>{" "}
            ответов верны
          </p>
          {report.checked_at && (
            <p className="text-sm text-steel">Проверка {fullDate(report.checked_at)}</p>
          )}
          {failed.length === 0 ? (
            <Notice kind="success" className="mt-3">
              Ошибок нет.
            </Notice>
          ) : (
            <p className="mt-1 text-sm text-steel">
              Откройте вопрос и напишите верный ответ. Цены и наличие правьте в каталоге.
            </p>
          )}
          <ul className="mt-4 divide-y divide-line border-y border-line">
            {[...failed, ...report.items.filter((item) => item.correct)].map((item, index) => (
              <li key={index}>
                <details>
                  <summary className="flex min-h-11 cursor-pointer items-start gap-2 py-2.5 text-sm">
                    {item.correct ? (
                      <CircleCheck className="mt-0.5 size-4 shrink-0 text-steel" aria-hidden />
                    ) : (
                      <CircleX className="mt-0.5 size-4 shrink-0 text-alert" aria-hidden />
                    )}
                    <span className="sr-only">{item.correct ? "Верно: " : "Неверно: "}</span>
                    <span className="min-w-0 break-words">{item.question}</span>
                  </summary>
                  <div className="pb-3 pl-6 text-sm break-words">
                    <p className="whitespace-pre-wrap">{item.answer || "Бот не ответил."}</p>
                    <p className="mt-1 text-steel">{item.reason}</p>
                    {!item.correct && <Teach question={item.question} />}
                  </div>
                </details>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
