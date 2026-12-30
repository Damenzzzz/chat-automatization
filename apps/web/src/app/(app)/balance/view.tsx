"use client";

import { Download } from "lucide-react";
import { useState, type FormEvent } from "react";
import useSWR from "swr";

import { LedgerHistory } from "@/components/billing/ledger-history";
import { useSession } from "@/components/shell/session";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { FormError, LoadError, Loading, Page, PageHeader, Section } from "@/components/ui/page";
import { api, apiFetch, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, fullDate, money, plural } from "@/lib/format";
import { cn } from "@/lib/utils";

const PRESETS = [10_000, 30_000, 50_000, 100_000];
const MIN_AMOUNT = 1_000;
const LOW_SHARE = 0.2;

function forecast(days: number | null | undefined): string | null {
  if (days === null || days === undefined) return null;
  if (days > 365) return "При таком расходе хватит больше чем на год.";
  if (days === 0) return "При таком расходе хватит меньше чем на день.";
  return `При таком расходе хватит примерно на ${count(days)} ${plural(days, "день", "дня", "дней")}.`;
}

function Hero({ data }: { data: Schemas["BalanceOut"] }) {
  const empty = data.balance_kzt <= 0;
  const low =
    !empty && data.last_topup_kzt ? data.balance_kzt <= data.last_topup_kzt * LOW_SHARE : false;
  const perReply = data.replies_7d ? Math.ceil(data.spent_7d_kzt / data.replies_7d) : null;
  const ahead = forecast(data.days_left);
  return (
    <div>
      <h2 className="sr-only">Текущий баланс</h2>
      <p
        className={cn(
          "display text-[3.25rem] leading-none break-words tnum sm:text-[4.5rem]",
          empty && "text-steel",
        )}
      >
        {money(data.balance_kzt)}
      </p>
      {empty ? (
        <p className="mt-4 max-w-md rounded-md bg-sun-soft px-3.5 py-3 text-sm">
          Баланс закончился. Бот не отвечает покупателям, сообщения ждут менеджера. После пополнения
          диалоги вернутся к боту сами.
        </p>
      ) : (
        <p className="mt-3 max-w-md">
          {low && <span className="font-semibold">Баланс заканчивается. </span>}
          {ahead ?? "Бот ещё не отвечал покупателям: расход появится после первых ответов."}
        </p>
      )}
      {data.replies_7d > 0 && (
        <p className="mt-3 max-w-md text-sm text-steel tnum">
          За 7 дней {count(data.replies_7d)} {plural(data.replies_7d, "ответ", "ответа", "ответов")}{" "}
          на {money(data.spent_7d_kzt)}
          {perReply ? `, около ${money(perReply)} за ответ` : ""}.
        </p>
      )}
    </div>
  );
}

async function downloadInvoice(amount: number) {
  const response = await apiFetch(new Request(`/api/billing/invoice?amount_kzt=${amount}`));
  if (!response.ok) {
    const json: unknown = await response.json().catch(() => ({}));
    await unwrap(Promise.resolve({ error: json, response }));
    return;
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = `satushy-schet-${amount}.pdf`;
  link.click();
  URL.revokeObjectURL(url);
}

function InvoiceForm() {
  const [amount, setAmount] = useState("30000");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);
  const value = Number(amount.replace(/\D/g, ""));
  const tooSmall = Boolean(amount) && value < MIN_AMOUNT;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (value < MIN_AMOUNT) return;
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      await downloadInvoice(value);
      setDone(true);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div
        role="group"
        aria-label="Готовые суммы"
        className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-2"
      >
        {PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            aria-pressed={value === preset}
            onClick={() => setAmount(String(preset))}
            className={cn(
              "min-h-11 plush rounded-md px-3 text-sm font-semibold tnum",
              value === preset ? "bg-ink text-paper" : "bg-mist hover:bg-haze",
            )}
          >
            {money(preset)}
          </button>
        ))}
      </div>
      <TextField
        label="Сумма"
        unit="₸"
        inputMode="numeric"
        value={amount}
        error={tooSmall ? `Минимальная сумма счёта ${money(MIN_AMOUNT)}.` : null}
        onChange={(event) => setAmount(event.target.value.replace(/\D/g, "").slice(0, 9))}
      />
      <FormError error={error} />
      {done && (
        <Notice kind="success">
          Счёт скачан. Оплатите его со счёта ИП или ТОО. Баланс пополним, как только деньги
          поступят.
        </Notice>
      )}
      <Button
        type="submit"
        loading={busy}
        disabled={value < MIN_AMOUNT}
        className="min-h-12 w-full text-base sm:min-h-12"
      >
        <Download aria-hidden />
        Скачать счёт на {money(value >= MIN_AMOUNT ? value : MIN_AMOUNT)}
      </Button>
    </form>
  );
}

function Notifications() {
  const { data, error, isLoading, mutate } = useSWR("/notifications", () =>
    unwrap(api.GET("/notifications")),
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [readError, setReadError] = useState<unknown>(null);

  if (isLoading && !data) return <Loading />;
  if (error && !data) return <LoadError error={error} retry={() => void mutate()} />;
  if (!data?.length)
    return (
      <p className="mt-2 text-sm text-steel">
        Предупредим, когда останется 20% и 5% от пополнения.
      </p>
    );

  async function read(id: string) {
    setBusyId(id);
    setReadError(null);
    try {
      await unwrap(
        api.POST("/notifications/{notification_id}/read", {
          params: { path: { notification_id: id } },
        }),
      );
      void mutate();
    } catch (failure) {
      setReadError(failure);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <FormError error={readError} />
      <ul className="divide-y divide-line">
        {data.slice(0, 10).map((item) => (
          <li
            key={item.id}
            className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-3 text-sm"
          >
            <div className="min-w-0 flex-1 basis-60">
              <p className={cn("break-words", item.read_at ? "text-steel" : "font-medium")}>
                {item.text}
              </p>
              <p className="mt-0.5 text-xs text-steel">{fullDate(item.created_at)}</p>
            </div>
            {!item.read_at && (
              <Button
                variant="ghost"
                loading={busyId === item.id}
                disabled={busyId !== null}
                onClick={() => void read(item.id)}
              >
                Прочитано
              </Button>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

export function BalanceView() {
  const { isOwner, me } = useSession();
  const { data, error, isLoading, mutate } = useSWR("/balance", () => unwrap(api.GET("/balance")));
  return (
    <Page className="max-w-6xl">
      <PageHeader title="Баланс">
        Каждый ответ бота покупателю оплачивается с баланса. Песочница бесплатна.
      </PageHeader>
      <section
        aria-label="Баланс и пополнение"
        className="grid gap-8 panel p-6 sm:p-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:gap-12"
      >
        <div className="min-w-0">
          {isLoading && <Loading />}
          {error ? <LoadError error={error} retry={() => void mutate()} /> : null}
          {data && <Hero data={data} />}
        </div>
        {isOwner && (
          <div className="min-w-0 border-line max-lg:border-t max-lg:pt-6 lg:border-l lg:pl-12">
            <h2 className="text-xl">Пополнить</h2>
            <p className="mt-1 mb-4 text-sm text-steel">
              Выставим счёт на реквизиты вашего ИП или ТОО.
            </p>
            <InvoiceForm />
          </div>
        )}
      </section>
      <div className="mt-4 grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        {me?.role === "owner" && (
          <Section title="История" className="mb-0">
            <LedgerHistory tenantId={me.tenant_id} />
          </Section>
        )}
        <section aria-labelledby="notices-title" className="px-1 py-2 lg:px-2">
          <h2 id="notices-title" className="text-lg">
            Уведомления
          </h2>
          <Notifications />
        </section>
      </div>
    </Page>
  );
}
