"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import useSWR from "swr";

import { logHref, type Step } from "@/components/chains/catalog";
import { StepDecision } from "@/components/chains/step-decision";
import { useNeedsOwner } from "@/components/chains/use-steps";
import { CHANNEL_NAMES, customerName } from "@/components/dialogs/labels";
import { NextStepButton } from "@/components/leads/lead-fields";
import { useLeadEdit, type LeadRow } from "@/components/leads/use-lead";
import { useBotState } from "@/components/shell/bot-state";
import { useSession } from "@/components/shell/session";
import { deadlineDate, timeLeft } from "@/components/tenders/tender-math";
import { buttonVariants } from "@/components/ui/button";
import { FormError, LoadError, Loading } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { money, plural, waitedFor, whenShort } from "@/lib/format";
import { cn } from "@/lib/utils";

type Range = { date_from: string; date_to: string };

const LOW_BALANCE_DAYS = 5;
const MAX_WAITING = 5;
const MAX_LEADS = 3;
const MAX_STEPS = 3;
const TENDER_HOURS = 72;
const TENDER_WORK = ["new", "watching", "preparing"];

type Figure = { value: string; unit: string; note: string };

function Row({
  urgent,
  figure,
  title,
  text,
  below,
  children,
}: {
  urgent?: boolean;
  figure?: Figure;
  title: ReactNode;
  text?: ReactNode;
  below?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li
      className={cn(
        "grid grid-cols-[4rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 border-l-4 py-3 pr-4 pl-3 sm:grid-cols-[4.5rem_minmax(0,1fr)_auto] sm:gap-x-4 sm:pr-5 sm:pl-4",
        urgent ? "border-sun bg-sun-soft/40" : "border-transparent",
      )}
    >
      <span className="flex flex-col self-start pt-0.5">
        {figure ? (
          <>
            <span className="flex items-baseline gap-1">
              <span className="display text-xl leading-none tnum">{figure.value}</span>
              <span className="text-xs text-steel">{figure.unit}</span>
            </span>
            <span className="mt-0.5 text-xs text-steel">{figure.note}</span>
          </>
        ) : (
          <span
            aria-hidden
            className={cn(
              "mt-1.5 size-2.5 rounded-full",
              urgent ? "border border-ink bg-sun" : "bg-sky",
            )}
          />
        )}
      </span>
      <div className="min-w-0">
        <p className="text-sm font-semibold break-words">{title}</p>
        {text && <p className="text-sm break-words text-steel">{text}</p>}
      </div>
      <div className="col-start-2 flex flex-wrap gap-2 empty:hidden sm:col-start-auto sm:justify-end">
        {children}
      </div>
      {below && <div className="col-start-2 min-w-0 sm:col-end-4">{below}</div>}
    </li>
  );
}

function Go({ href, primary, children }: { href: string; primary?: boolean; children: string }) {
  return (
    <Link
      href={href}
      className={cn(buttonVariants({ variant: primary ? "primary" : "secondary" }), "px-3")}
    >
      {children}
    </Link>
  );
}

function waited(value: string | null | undefined): Figure | undefined {
  const text = waitedFor(value);
  const match = /^(\d+) (.+)$/.exec(text);
  return match ? { value: match[1], unit: match[2], note: "ждёт" } : undefined;
}

function NewLead({ source }: { source: LeadRow }) {
  const { lead, error, save } = useLeadEdit(source);
  return (
    <Row
      figure={waited(lead.created_at)}
      title={
        <>
          {lead.contact_name || "Без имени"}
          {lead.total_kzt !== null && (
            <span className="font-normal">, {money(lead.total_kzt)}</span>
          )}
        </>
      }
      text={
        <>
          Новая заявка № {lead.number}
          {lead.contact_phone && (
            <>
              ,{" "}
              <a href={`tel:${lead.contact_phone}`} className="tnum underline underline-offset-2">
                {lead.contact_phone}
              </a>
            </>
          )}
        </>
      }
    >
      <NextStepButton lead={lead} save={save} className="px-3" />
      {error ? <FormError error={error} /> : null}
    </Row>
  );
}

function ChainStepRow({ step, editable }: { step: Step; editable: boolean }) {
  const who = step.customer?.name;
  return (
    <Row
      urgent
      figure={waited(step.due_at)}
      title={who ? `${step.title}: ${who}` : step.title}
      text={step.summary}
      below={editable ? <StepDecision step={step} compact /> : undefined}
    >
      {step.link ? (
        <Go href={step.link.href}>Открыть</Go>
      ) : !editable ? (
        <Go href={logHref({ chain: step.chain, status: "needs_owner" })}>В журнал</Go>
      ) : null}
    </Row>
  );
}

function leadHref(lead: LeadRow): string {
  return lead.conversation_id ? `/dialogs?id=${lead.conversation_id}` : `/leads?id=${lead.id}`;
}

/** Что требует человека прямо сейчас: сверху то, что останавливает продажи. */
export function Queue({ range }: { range: Range }) {
  const { me, shop, isOwner } = useSession();
  const waiting = useSWR("/conversations?filter=human", () =>
    unwrap(api.GET("/conversations", { params: { query: { filter: "human" } } })),
  );
  const leads = useSWR("/leads?status=new&badge", () =>
    unwrap(api.GET("/leads", { params: { query: { status: "new" } } })),
  );
  const due = useSWR("/leads?due=true", () =>
    unwrap(api.GET("/leads", { params: { query: { due: true, limit: MAX_LEADS } } })),
  );
  const tenders = useSWR("/tenders?queue", () => {
    const now = Date.now();
    return unwrap(
      api.GET("/tenders", {
        params: {
          query: {
            open_only: true,
            sort: "deadline",
            limit: 5,
            deadline_from: new Date(now).toISOString(),
            deadline_to: new Date(now + TENDER_HOURS * 3_600_000).toISOString(),
          },
        },
      }),
    );
  });
  const unanswered = useSWR(`/analytics/unanswered?${range.date_from}&${range.date_to}`, () =>
    unwrap(api.GET("/analytics/unanswered", { params: { query: range } })),
  );
  const bot = useBotState();
  const chainSteps = useNeedsOwner();

  if (!waiting.data && waiting.isLoading) return <Loading className="px-4 sm:px-5" />;

  const sources = [waiting, chainSteps, leads, due, tenders, unanswered, bot];
  const firstError = sources.find((source) => source.error)?.error;
  function retryAll() {
    for (const source of sources) if (source.error) void source.mutate();
  }

  const dialogs = (waiting.data?.items ?? [])
    .filter((row) => row.waiting)
    .sort((a, b) => (a.last_message_at ?? "").localeCompare(b.last_message_at ?? ""));
  const steps = [...(chainSteps.data?.items ?? [])].sort((a, b) =>
    a.due_at.localeCompare(b.due_at),
  );
  const stepsTotal = chainSteps.data?.total ?? 0;
  const reminders = due.data?.items ?? [];
  const fresh = (leads.data?.items ?? []).filter(
    (lead) => !reminders.some((other) => other.id === lead.id),
  );
  const lots = (tenders.data?.items ?? []).filter((row) => TENDER_WORK.includes(row.stage));
  const questions = unanswered.data?.total ?? 0;
  const top = unanswered.data?.groups[0];
  const days = isOwner ? bot.data?.days_left : null;
  const empty = isOwner && bot.data?.status === "no_balance";
  const offline = bot.data?.status === "no_channel";
  const check = bot.data?.check;
  const mistakes = check && !check.outdated ? check.total - check.correct : 0;
  const low = !empty && days !== null && days !== undefined && days <= LOW_BALANCE_DAYS;
  const nothing =
    !dialogs.length &&
    !steps.length &&
    !fresh.length &&
    !reminders.length &&
    !lots.length &&
    !questions &&
    !mistakes &&
    !low &&
    !empty &&
    !offline &&
    !shop?.bot_paused;

  if (nothing) {
    if (firstError) {
      return (
        <div className="px-4 sm:px-5">
          <LoadError error={firstError} retry={retryAll} />
        </div>
      );
    }
    return (
      <p className="px-4 py-5 text-sm text-steel sm:px-5">
        Всё разобрано: никто не ждёт менеджера, новых заявок нет.
        {bot.data?.status === "answering" && " Бот отвечает сам."}
      </p>
    );
  }

  return (
    <>
      {firstError ? (
        <div className="px-4 sm:px-5">
          <LoadError error={firstError} retry={retryAll} />
        </div>
      ) : null}
      <ul className="divide-y divide-line">
        {empty && (
          <Row
            urgent
            title="Баланс закончился"
            text="Бот передаёт все диалоги менеджеру. Пополните баланс, и он вернётся к работе."
          >
            <Go href="/balance" primary>
              Пополнить
            </Go>
          </Row>
        )}
        {offline && (
          <Row
            urgent
            title="Бот ещё нигде не отвечает"
            text="Подключите сайт или Telegram, и покупатели начнут получать ответы."
          >
            <Go href={isOwner ? "/channels" : "/bot"} primary>
              {isOwner ? "Подключить канал" : "Проверить бота"}
            </Go>
          </Row>
        )}
        {shop?.bot_paused && (
          <Row
            urgent
            title="Бот на паузе"
            text="Покупатели не получают ответа, пока вы не ответите сами или не включите бота."
          >
            <Go href="/dialogs">К диалогам</Go>
          </Row>
        )}
        {dialogs.slice(0, MAX_WAITING).map((row) => (
          <Row
            key={row.id}
            urgent
            figure={waited(row.last_message_at)}
            title={`${customerName(row)}, ${CHANNEL_NAMES[row.channel ?? ""] ?? "чат"}`}
            text={row.preview ?? "Голосовое сообщение"}
          >
            <Go href={`/dialogs?id=${row.id}&filter=human`} primary>
              Ответить
            </Go>
          </Row>
        ))}
        {dialogs.length > MAX_WAITING && (
          <Row urgent title={`Ещё ${dialogs.length - MAX_WAITING} ждут ответа`}>
            <Go href="/dialogs?filter=human">Все</Go>
          </Row>
        )}
        {steps.slice(0, MAX_STEPS).map((step) => (
          <ChainStepRow key={step.id} step={step} editable={Boolean(me && !me.demo)} />
        ))}
        {stepsTotal > MAX_STEPS && (
          <Row
            urgent
            title={`Ещё ${stepsTotal - MAX_STEPS} ${plural(stepsTotal - MAX_STEPS, "шаг цепочки ждёт", "шага цепочек ждут", "шагов цепочек ждут")} вас`}
          >
            <Go href={logHref({ status: "needs_owner" })}>Все</Go>
          </Row>
        )}
        {reminders.map((lead) => (
          <Row
            key={lead.id}
            urgent
            title={`Пора напомнить: ${lead.contact_name || "без имени"}`}
            text={
              lead.note ||
              `Заявка № ${lead.number}${lead.remind_at ? `, напоминание на ${whenShort(lead.remind_at)}` : ""}`
            }
          >
            <Go href={leadHref(lead)}>Написать</Go>
          </Row>
        ))}
        {fresh.slice(0, MAX_LEADS).map((lead) => (
          <NewLead key={lead.id} source={lead} />
        ))}
        {fresh.length > MAX_LEADS && (
          <Row
            title={`Ещё ${fresh.length - MAX_LEADS} ${plural(fresh.length - MAX_LEADS, "новая заявка", "новые заявки", "новых заявок")}`}
          >
            <Go href="/leads?status=new">Все заявки</Go>
          </Row>
        )}
        {lots.map((lot) => {
          const left = timeLeft(lot.deadline_at);
          return (
            <Row
              key={lot.id}
              figure={
                left && !left.over
                  ? { value: left.value, unit: left.unit, note: "осталось" }
                  : undefined
              }
              title={`Закупка: ${lot.title}`}
              text={[
                lot.deadline_at && `Приём заявок до ${deadlineDate(lot.deadline_at)}`,
                lot.amount_kzt !== null && `сумма лота ${money(lot.amount_kzt)}`,
              ]
                .filter(Boolean)
                .join(", ")}
            >
              <Go href={`/tenders?id=${lot.id}`}>Открыть лот</Go>
            </Row>
          );
        })}
        {questions > 0 && (
          <Row
            figure={{
              value: String(questions),
              unit: "",
              note: plural(questions, "вопрос", "вопроса", "вопросов"),
            }}
            title="Бот не знал ответа"
            text={top ? `Чаще всего: «${top.question}»` : "Ответьте один раз, и бот запомнит."}
          >
            <Go href="#unanswered">Научить бота</Go>
          </Row>
        )}
        {mistakes > 0 && (
          <Row
            figure={{
              value: String(mistakes),
              unit: "",
              note: plural(mistakes, "ошибка", "ошибки", "ошибок"),
            }}
            title="Бот ошибся на проверке"
            text="Напишите верные ответы, пока так не ответил покупателю."
          >
            <Go href="/bot">Разобрать</Go>
          </Row>
        )}
        {low && (
          <Row
            figure={{ value: String(days), unit: "дн", note: "хватит" }}
            title={`Баланса хватит примерно на ${days} дн.`}
            text={`На счёте ${money(bot.data?.balance_kzt)}. Пополните заранее, чтобы бот не остановился.`}
          >
            <Go href="/balance">Пополнить</Go>
          </Row>
        )}
      </ul>
    </>
  );
}
