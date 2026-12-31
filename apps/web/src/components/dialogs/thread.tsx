"use client";

import {
  ArrowLeft,
  CalendarClock,
  Mic,
  Package,
  SendHorizontal,
  ShoppingBag,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  TriangleAlert,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import useSWR, { useSWRConfig } from "swr";

import { Button, buttonVariants } from "@/components/ui/button";
import { CustomerPhoto } from "./customer-photo";
import { Notice } from "@/components/ui/notice";
import { FormError, LoadError, Loading } from "@/components/ui/page";
import { MissingRecord } from "@/components/ui/missing-record";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { isMissing } from "@/lib/record-param";
import { useSession } from "@/components/shell/session";
import { memberLabel, useTeam } from "@/components/shop/team";
import { STATUS_LABELS, type Status } from "@/components/schedule/layout";
import { clock, fullDate, money, shortDay } from "@/lib/format";
import { imageUrl } from "@/lib/image-url";
import { cn } from "@/lib/utils";

import { CHANNEL_NAMES, customerName, LEAD_STATUS, PAUSED } from "./labels";
import { CustomerCard } from "./customer-card";
import { LeadCard } from "./lead-card";
import { Kbd, plainKey } from "./keys";
import { HowBotFound } from "./trace";

type Message = Schemas["MessageOut"];
type Detail = Schemas["ConversationDetail"];

function ProductCard({ card }: { card: Schemas["CardOut"] }) {
  const stock =
    card.stock === null || card.stock === undefined
      ? null
      : card.stock > 0
        ? `В наличии: ${card.stock}`
        : "Нет в наличии";
  return (
    <div className="flex w-full max-w-xs gap-3 rounded-xl bg-paper p-2 text-left text-ink">
      <div className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-sm bg-mist">
        {card.image ? (
          // eslint-disable-next-line @next/next/no-img-element -- адреса фото магазинов заранее неизвестны
          <img src={imageUrl(card.image)} alt="" className="size-full object-cover" />
        ) : (
          <Package className="size-5 text-steel" aria-hidden />
        )}
      </div>
      <div className="min-w-0 text-sm">
        <p className="line-clamp-2 font-medium">{card.name}</p>
        <p className="tnum">{money(card.price)}</p>
        <p className="text-xs text-steel">{[stock, card.sku].filter(Boolean).join(", ")}</p>
      </div>
    </div>
  );
}

function Bubble({
  message,
  conversationId,
  fresh,
}: {
  message: Message;
  conversationId: string;
  fresh?: boolean;
}) {
  if (message.role === "system") {
    return <p className="max-w-md self-center text-center text-xs text-steel">{message.content}</p>;
  }
  const fromCustomer = message.role === "customer";
  return (
    <div
      className={cn(
        "flex max-w-[88%] flex-col gap-1.5 sm:max-w-[78%]",
        fresh && "animate-bubble",
        fromCustomer ? "items-start self-start" : "items-end self-end",
      )}
    >
      <div
        className={cn(
          "rounded-[1.25rem] px-4 py-2.5 text-[0.9375rem] leading-relaxed whitespace-pre-wrap sm:text-base",
          "[overflow-wrap:anywhere]",
          fromCustomer && "rounded-bl-md bg-paper",
          message.role === "bot" && "rounded-br-md bg-sky-soft",
          message.role === "manager" && "rounded-br-md bg-ink text-paper",
        )}
      >
        {message.voice && (
          <span
            className={cn(
              "mb-1 flex items-center gap-1 text-xs",
              message.role === "manager" ? "text-haze" : "text-steel",
            )}
          >
            <Mic className="size-3.5" aria-hidden />
            Голосовое, расшифровка
          </span>
        )}
        {message.photos.map((photo, index) => (
          <CustomerPhoto key={photo.id ?? index} photo={photo} conversationId={conversationId} />
        ))}
        {message.content ||
          (message.photos.length === 0 && <span className="text-steel">Без текста</span>)}
      </div>
      {message.cards.map((card) => (
        <ProductCard key={card.id} card={card} />
      ))}
      <p className="flex items-center gap-1.5 px-1 text-xs text-steel">
        <span>
          {message.role === "bot" ? "Бот, " : message.role === "manager" ? "Менеджер, " : ""}
          {clock(message.created_at)}
        </span>
        {message.delivered === false && (
          <span className="flex items-center gap-1 font-medium text-alert">
            <TriangleAlert className="size-3.5" aria-hidden />
            Не доставлено
          </span>
        )}
      </p>
      {message.role === "bot" && (
        <HowBotFound
          steps={message.steps}
          model={message.model}
          latencyMs={message.latency_ms}
          tokensIn={message.tokens_in}
          tokensOut={message.tokens_out}
          cachedTokens={message.cached_tokens}
          modelCalls={message.model_calls}
          delivered={message.delivered}
        />
      )}
      {message.role === "manager" && message.delivered === false && (
        <p className="text-xs text-alert">
          {String(message.steps[0]?.error ?? "Канал недоступен")}
        </p>
      )}
    </div>
  );
}

function Messages({ detail }: { detail: Detail }) {
  const log = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const last = detail.messages.at(-1)?.id;
  const [initial] = useState(() => new Set(detail.messages.map((message) => message.id)));
  useEffect(() => {
    const box = log.current;
    if (!box) return;
    const toEnd = () => {
      if (pinned.current) box.scrollTop = box.scrollHeight;
    };
    pinned.current = true;
    toEnd();
    // Фото и разбор ответа меняют высоту уже после показа.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(toEnd);
    observer.observe(box);
    if (box.firstElementChild) observer.observe(box.firstElementChild);
    return () => observer.disconnect();
  }, [last, detail.id]);

  const days: string[] = [];
  return (
    <div
      ref={log}
      onScroll={({ currentTarget: box }) => {
        pinned.current = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
      }}
      role="log"
      aria-label="Переписка"
      aria-live="polite"
      tabIndex={0}
      className="min-h-0 flex-1 overflow-y-auto bg-canvas px-4 py-5 sm:px-8"
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
        {detail.messages.map((message) => {
          const day = shortDay(message.created_at);
          const showDay = !days.includes(day);
          if (showDay) days.push(day);
          return (
            <div key={message.id} className="contents">
              {showDay && (
                <p className="self-center rounded-full bg-haze px-3 py-0.5 text-xs text-steel">
                  {day}
                </p>
              )}
              <Bubble
                message={message}
                conversationId={detail.id}
                fresh={!initial.has(message.id)}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Недописанные ответы: переход к другому диалогу их не стирает. */
const replies = new Map<string, string>();

function Composer({ id, human, onSent }: { id: string; human: boolean; onSent: () => void }) {
  const { shop } = useSession();
  const [text, setReply] = useState(() => replies.get(id) ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [draft, setDraft] = useState<Schemas["DraftOut"] | null>(null);
  const [drafting, setDrafting] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const templates = shop?.reply_templates ?? [];

  function setText(value: string) {
    setReply(value);
    if (value) replies.set(id, value);
    else replies.delete(id);
  }

  async function send(event?: FormEvent) {
    event?.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await unwrap(
        api.POST("/conversations/{conversation_id}/reply", {
          params: { path: { conversation_id: id } },
          body: { text },
        }),
      );
      setText("");
      setDraft(null);
      onSent();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  async function suggest() {
    setDrafting(true);
    setError(null);
    try {
      setDraft(
        await unwrap(
          api.POST("/conversations/{conversation_id}/draft", {
            params: { path: { conversation_id: id } },
          }),
        ),
      );
    } catch (failure) {
      setError(failure);
    } finally {
      setDrafting(false);
    }
  }

  function insert(value: string) {
    setText(text.trim() ? `${text.trimEnd()}\n${value}` : value);
    field.current?.focus();
  }

  function keydown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Escape") {
      event.currentTarget.blur();
      return;
    }
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    const touch = window.matchMedia("(pointer: coarse)").matches;
    if (event.metaKey || event.ctrlKey || (!event.shiftKey && !touch)) {
      event.preventDefault();
      void send();
    }
  }

  return (
    <form onSubmit={send} className="flex flex-col gap-2 border-t border-line bg-paper p-3">
      <FormError error={error} />
      {draft && (
        <div className="rounded-xl bg-sky-soft p-3 text-sm">
          <p className="flex flex-wrap items-baseline justify-between gap-x-3 font-medium">
            Черновик бота
            <span className="text-xs font-normal text-steel">
              {draft.verified
                ? "цены сверены с каталогом"
                : "проверьте суммы: бот не нашёл их в каталоге"}
            </span>
          </p>
          <p className="mt-1 [overflow-wrap:anywhere] whitespace-pre-wrap">{draft.text}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              variant="dark"
              className="min-h-9 px-3 sm:min-h-9"
              onClick={() => {
                insert(draft.text);
                setDraft(null);
              }}
            >
              Вставить
            </Button>
            <Button
              variant="secondary"
              className="min-h-9 px-3 sm:min-h-9"
              loading={drafting}
              onClick={() => void suggest()}
            >
              Другой вариант
            </Button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-1.5">
        {!draft && (
          <button
            type="button"
            disabled={drafting}
            onClick={() => void suggest()}
            className="flex min-h-8 items-center gap-1.5 rounded-full border border-sky bg-sky-soft px-3 text-xs font-medium hover:bg-paper disabled:opacity-60"
          >
            <Sparkles className="size-3.5" aria-hidden />
            {drafting ? "Бот пишет черновик" : "Черновик от бота"}
          </button>
        )}
        {templates.map((template) => (
          <button
            key={template.title}
            type="button"
            title={template.text}
            onClick={() => insert(template.text)}
            className="min-h-8 rounded-full border border-line bg-paper px-3 text-xs hover:border-control"
          >
            {template.title}
          </button>
        ))}
      </div>
      <div className="flex items-end gap-2">
        <label htmlFor="manager-reply" className="sr-only">
          Ваш ответ покупателю
        </label>
        <textarea
          id="manager-reply"
          ref={field}
          rows={2}
          maxLength={4000}
          value={text}
          readOnly={busy}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={keydown}
          placeholder={human ? "Ответ покупателю" : "Напишите сами, и диалог перейдёт к вам"}
          className="min-w-0 flex-1 resize-none rounded-md border border-control px-3 py-2 text-base hover:border-ink"
        />
        <Button type="submit" loading={busy} disabled={!text.trim()}>
          <SendHorizontal aria-hidden />
          <span className="max-sm:sr-only">Отправить</span>
        </Button>
      </div>
      <p className="text-xs text-steel max-sm:hidden">
        <Kbd>Enter</Kbd> отправляет, <Kbd>Shift</Kbd>+<Kbd>Enter</Kbd> переносит строку.
        {!human && " Пока вы не написали, отвечает бот."}
      </p>
    </form>
  );
}

function LeadsPanel({ detail }: { detail: Detail }) {
  if (!detail.leads.length) return null;
  return (
    <div className="flex flex-col gap-6">
      {detail.leads.map((lead) => (
        <div key={lead.id} className="flex flex-col gap-2">
          <LeadCard lead={lead} />
          <div className="flex flex-wrap gap-x-4">
            <Link
              href={`/leads?id=${lead.id}`}
              className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-sky-deep underline-offset-2 hover:underline sm:min-h-10"
            >
              <ShoppingBag className="size-4" aria-hidden />
              Заявка № {lead.number}
            </Link>
            {lead.appointment_id && (
              <Link
                href={`/schedule?id=${lead.appointment_id}`}
                className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-sky-deep underline-offset-2 hover:underline sm:min-h-10"
              >
                <CalendarClock className="size-4" aria-hidden />
                Визит по заявке
              </Link>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function VisitsPanel({ detail }: { detail: Detail }) {
  if (!detail.appointments.length) return null;
  return (
    <div>
      <h2 className="mb-2 text-lg">Визиты</h2>
      <ul className="-mx-2 flex flex-col">
        {detail.appointments.map((visit) => (
          <li key={visit.id}>
            <Link
              href={`/schedule?id=${visit.id}`}
              className="flex min-h-11 flex-col justify-center rounded-md px-2 py-2 text-sm hover:bg-mist"
            >
              <span className="font-medium wrap-anywhere">
                {visit.service_name ?? "Визит"}, {visit.staff_name}
              </span>
              <span className="text-xs text-steel tnum">
                {fullDate(visit.starts_at)}
                {STATUS_LABELS[visit.status as Status]
                  ? `, ${STATUS_LABELS[visit.status as Status].toLowerCase()}`
                  : ""}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function RatingPanel({ detail }: { detail: Detail }) {
  if (detail.helpful === null || !detail.rated_at) return null;
  const Icon = detail.helpful ? ThumbsUp : ThumbsDown;
  return (
    <div className="flex items-start gap-2 text-sm">
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <p>
        <span className="font-medium">
          {detail.helpful ? "Покупатель: ответ помог" : "Покупатель: ответ не помог"}
        </span>
        <span className="block text-xs text-steel tnum">{fullDate(detail.rated_at)}</span>
      </p>
    </div>
  );
}

export function Thread({ id, listHref = "/dialogs" }: { id: string; listHref?: string }) {
  const { mutate: mutateGlobal } = useSWRConfig();
  const key = `/conversations/${id}`;
  const { data, error, isLoading, mutate } = useSWR(key, () =>
    unwrap(
      api.GET("/conversations/{conversation_id}", { params: { path: { conversation_id: id } } }),
    ),
  );
  const team = useTeam();
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<unknown>(null);
  const [assignee, setAssignee] = useState<string | null | undefined>(undefined);

  function refreshAll() {
    void mutate();
    void mutateGlobal((item) => typeof item === "string" && item.startsWith("/conversations?"));
  }

  async function setMode(path: "takeover" | "release") {
    setSwitching(true);
    setSwitchError(null);
    try {
      const params = { params: { path: { conversation_id: id } } };
      await unwrap(
        path === "takeover"
          ? api.POST("/conversations/{conversation_id}/takeover", params)
          : api.POST("/conversations/{conversation_id}/release", params),
      );
      refreshAll();
    } catch (failure) {
      setSwitchError(failure);
    } finally {
      setSwitching(false);
    }
  }

  async function assign(value: string) {
    setAssignee(value || null);
    setSwitchError(null);
    try {
      await unwrap(
        api.PATCH("/conversations/{conversation_id}", {
          params: { path: { conversation_id: id } },
          body: { assignee_id: value || null },
        }),
      );
      await mutate();
      void mutateGlobal((item) => typeof item === "string" && item.startsWith("/conversations?"));
    } catch (failure) {
      setSwitchError(failure);
    } finally {
      setAssignee(undefined);
    }
  }

  useEffect(() => {
    function onKey(event: globalThis.KeyboardEvent) {
      const key = plainKey(event);
      if (!data || switching) return;
      if (key === "r" && data.channel) {
        event.preventDefault();
        document.getElementById("manager-reply")?.focus();
      } else if (key === "t") {
        event.preventDefault();
        void setMode(data.mode === "human" ? "release" : "takeover");
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (isMissing(error)) {
    return (
      <div className="px-6 py-4">
        <MissingRecord title="Такого диалога нет">
          Его могли удалить, или ссылка ведёт в другой магазин. Выберите диалог в списке.
        </MissingRecord>
        <Link href={listHref} className={cn(buttonVariants({ variant: "secondary" }), "mt-3")}>
          Все диалоги
        </Link>
      </div>
    );
  }
  if (isLoading) return <Loading className="px-6" />;
  if (!data) {
    return (
      <div className="px-6">
        <LoadError error={error} retry={() => void mutate()} />
      </div>
    );
  }

  const human = data.mode === "human";
  const lead = data.leads[0];
  const assigneeId = assignee === undefined ? data.assignee_id : assignee;
  const outsider =
    data.assignee_id && !team.some((member) => member.id === data.assignee_id)
      ? { id: data.assignee_id, label: data.assignee_name ?? "Сотрудник" }
      : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <section
        aria-label={`Диалог: ${customerName(data)}`}
        className="flex min-h-0 min-w-0 flex-1 flex-col"
      >
        <header
          className={cn(
            "flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-3 transition-colors duration-300 sm:px-6",
            human ? "on-ink border-ink bg-ink text-paper" : "border-line bg-paper text-ink",
          )}
        >
          <Link
            href={listHref}
            aria-label="К списку диалогов"
            className="-ml-2 flex size-11 items-center justify-center rounded-md lg:hidden"
          >
            <ArrowLeft className="size-5" aria-hidden />
          </Link>
          <div className="min-w-0 flex-1 basis-44 max-sm:basis-[calc(100%-4rem)]">
            <h2 className="truncate text-xl">{customerName(data)}</h2>
            <p className={cn("truncate text-sm", human ? "text-sun" : "text-steel")}>
              {human ? "Отвечаете вы" : "Отвечает бот"},{" "}
              <span className={human ? "text-haze" : undefined}>
                {CHANNEL_NAMES[data.channel ?? ""] ?? data.channel}
              </span>
            </p>
          </div>
          <label className="flex min-w-0 items-center gap-2 text-xs max-sm:flex-1">
            <span className={cn("max-2xl:sr-only", human ? "text-haze" : "text-steel")}>
              Ответственный
            </span>
            <select
              value={assigneeId ?? ""}
              disabled={assignee !== undefined}
              onChange={(event) => void assign(event.target.value)}
              className="min-h-11 w-full min-w-0 rounded-md border border-control bg-paper px-2 text-base text-ink hover:border-ink sm:min-h-10 sm:max-w-44 sm:text-sm"
            >
              <option value="">Не назначен</option>
              {outsider && <option value={outsider.id}>{outsider.label}</option>}
              {team.map((member) => (
                <option key={member.id} value={member.id}>
                  {memberLabel(member)}
                </option>
              ))}
            </select>
          </label>
          <Button
            variant={human ? "onInk" : "primary"}
            loading={switching}
            onClick={() => void setMode(human ? "release" : "takeover")}
            className="max-sm:flex-1"
            title={human ? "Вернуть боту (T)" : "Перехватить (T)"}
          >
            {human ? "Вернуть боту" : "Перехватить"}
          </Button>
        </header>
        {data.paused_reason && PAUSED[data.paused_reason] && (
          <Notice className="m-3 mb-0">{PAUSED[data.paused_reason]}</Notice>
        )}
        {switchError ? (
          <div className="m-3 mb-0">
            <FormError error={switchError} />
          </div>
        ) : null}
        <details className="border-b border-line xl:hidden">
          <summary className="flex min-h-11 items-center px-4 text-sm font-medium sm:px-6">
            Покупатель
            {lead
              ? `, заявка: ${LEAD_STATUS[lead.status].toLowerCase()}${lead.total_kzt ? ` на ${money(lead.total_kzt)}` : ""}`
              : ""}
          </summary>
          <div className="flex flex-col gap-6 px-4 pb-4 sm:px-6">
            <CustomerCard
              conversationId={id}
              customer={data.customer}
              onSaved={() => void mutate()}
            />
            <RatingPanel detail={data} />
            <LeadsPanel detail={data} />
            <VisitsPanel detail={data} />
          </div>
        </details>
        <Messages detail={data} />
        {data.channel ? (
          <Composer key={id} id={id} human={human} onSent={refreshAll} />
        ) : (
          <p className="border-t border-line bg-paper px-4 py-3 text-sm text-steel sm:px-6">
            Диалог не связан с каналом, ответить в него нельзя.
          </p>
        )}
      </section>
      <aside
        aria-label="Покупатель"
        className="hidden w-72 shrink-0 flex-col gap-6 overflow-y-auto border-l border-line bg-paper p-5 xl:flex 2xl:w-80"
      >
        <CustomerCard conversationId={id} customer={data.customer} onSaved={() => void mutate()} />
        <RatingPanel detail={data} />
        {lead && (
          <div>
            <h2 className="mb-3 text-lg">{data.leads.length > 1 ? "Заявки" : "Заявка"}</h2>
            <LeadsPanel detail={data} />
          </div>
        )}
        <VisitsPanel detail={data} />
      </aside>
    </div>
  );
}
