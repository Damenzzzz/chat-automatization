"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import useSWR from "swr";

import { useSession } from "@/components/shell/session";
import { Button } from "@/components/ui/button";
import { CopyRow } from "@/components/ui/copy";
import { TextField } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import {
  Empty,
  FormError,
  LoadError,
  Loading,
  Page,
  PageHeader,
  Section,
} from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { apiMessage, unwrap } from "@/lib/api/errors";
import { count, plural } from "@/lib/format";
import { cn } from "@/lib/utils";

const PATH = "/integrations/webhook";
const HISTORY = "/integrations/webhook/deliveries";
const EVENTS = [
  { value: "lead.created", label: "Новая заявка" },
  { value: "lead.status_changed", label: "Изменение статуса" },
] as const;
const EVENT_NAMES = {
  "lead.created": "Новая заявка",
  "lead.status_changed": "Изменение статуса",
  ping: "Проверка",
};
const DATE = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short" });
const INITIAL: Schemas["WebhookIn"] = {
  url: "",
  events: ["lead.created", "lead.status_changed"],
  is_active: true,
};
const SIGNATURE_EXAMPLE = `время = заголовок("X-Satushy-Timestamp")
если время вне допустимого окна: отклонить
данные = байты(время + ".") + исходное_тело_запроса
ожидание = "sha256=" + hex(HMAC_SHA256(секрет, данные))
подпись = заголовок("X-Satushy-Signature")
если не constant_time_equal(ожидание, подпись): отклонить`;

function deliveryText(delivery: Schemas["WebhookTest"]) {
  const code = delivery.status_code == null ? "" : `, код ${delivery.status_code}`;
  if (delivery.success) return `Доставлено${code}`;
  if (code) return `Не доставлено${code}`;
  return apiMessage(delivery.failure) ?? "Не удалось доставить";
}

function DeliveryJournal({
  rows,
  error,
  retry,
}: {
  rows: Schemas["DeliveryOut"][] | undefined;
  error: unknown;
  retry: () => void;
}) {
  return (
    <Section
      title="Журнал доставок"
      description="Последние отправки на ваш адрес. Если строка красная, получатель не принял заявку."
    >
      {error ? (
        <LoadError error={error} retry={retry} />
      ) : !rows ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Empty title="Доставок пока нет">
          Сохраните адрес и нажмите «Отправить проверку», чтобы увидеть результат здесь.
        </Empty>
      ) : (
        <ul aria-label="Журнал доставок" className="divide-y divide-line">
          {rows.map((row) => (
            <li
              key={row.id}
              className="grid grid-cols-[0.625rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-0.5 py-3 text-sm sm:grid-cols-[0.625rem_9rem_12rem_minmax(0,1fr)]"
            >
              <span
                aria-hidden
                className={cn("size-2.5 rounded-full", row.success ? "bg-sky" : "bg-alert")}
              />
              <time dateTime={row.created_at} className="text-steel tnum">
                {DATE.format(new Date(row.created_at))}
              </time>
              <span className="max-sm:col-start-2">{EVENT_NAMES[row.event]}</span>
              <span
                className={cn(
                  "max-sm:col-start-2",
                  row.success ? "text-ink" : "font-medium text-alert",
                )}
              >
                {deliveryText(row)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

type Webhook = Schemas["WebhookOut"];

export function webhookState(config: Webhook | null | undefined): {
  tone: "off" | "paused" | "error" | "ok" | "waiting";
  text: string;
} {
  if (!config) return { tone: "off", text: "Не настроен" };
  if (!config.is_active) return { tone: "paused", text: "Выключен" };
  if (config.last_success === false || config.consecutive_failures > 0) {
    const times = config.consecutive_failures;
    return {
      tone: "error",
      text:
        times > 1
          ? `Не доставляется: ${count(times)} ${plural(times, "раз", "раза", "раз")} подряд`
          : "Последняя доставка не прошла",
    };
  }
  if (config.last_success && config.last_delivery_at) {
    return {
      tone: "ok",
      text: `Работает, последняя доставка ${DATE.format(new Date(config.last_delivery_at))}`,
    };
  }
  return { tone: "waiting", text: "Сохранён, доставок ещё не было" };
}

const TONE = {
  off: "border-2 border-control bg-paper",
  paused: "bg-control",
  error: "bg-alert",
  ok: "bg-sky",
  waiting: "bg-sun",
};

function Step({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="border-t border-line pt-5">
      <h3 className="mb-3 text-base">{title}</h3>
      {children}
    </div>
  );
}

function WebhookSettings({ readOnly }: { readOnly: boolean }) {
  const configRequest = useSWR(PATH, () => unwrap(api.GET(PATH)));
  const history = useSWR(HISTORY, () => unwrap(api.GET(HISTORY)));
  const [draft, setDraft] = useState<Schemas["WebhookIn"] | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [ping, setPing] = useState<Schemas["WebhookTest"] | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [action, setAction] = useState<"save" | "test" | "rotate" | "delete" | null>(null);
  const [confirming, setConfirming] = useState<"rotate" | "delete" | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const section = useRef<HTMLDivElement>(null);

  const config = configRequest.data?.webhook;
  const form = draft ?? config ?? INITIAL;
  const disabled = readOnly || action !== null;

  function change(fields: Partial<Schemas["WebhookIn"]>) {
    setDraft({ url: form.url, is_active: form.is_active, events: form.events, ...fields });
    setSaved(false);
    setError(null);
    setPing(null);
  }

  function closeConfirmation(deleted = false) {
    setConfirming(null);
    requestAnimationFrame(() => {
      if (deleted) section.current?.querySelector("input")?.focus();
      else opener.current?.focus();
    });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAction("save");
    setError(null);
    setSaved(false);
    setPing(null);
    try {
      const result = await unwrap(
        api.PUT(PATH, { body: { url: form.url, events: form.events, is_active: form.is_active } }),
      );
      setSecret(result.secret ?? null);
      await configRequest.mutate({ webhook: result.webhook }, { revalidate: false });
      setDraft(null);
      setSaved(true);
    } catch (failure) {
      setError(failure);
    } finally {
      setAction(null);
    }
  }

  async function test() {
    setAction("test");
    setError(null);
    setSaved(false);
    setPing(null);
    try {
      const result = await unwrap(api.POST("/integrations/webhook/test"));
      setPing(result);
      await Promise.all([configRequest.mutate(), history.mutate()]);
    } catch (failure) {
      setError(failure);
    } finally {
      setAction(null);
    }
  }

  async function confirm() {
    if (!confirming) return;
    const deleting = confirming === "delete";
    setAction(confirming);
    setError(null);
    setSaved(false);
    try {
      if (deleting) {
        await unwrap(api.DELETE(PATH));
        await configRequest.mutate({ webhook: null }, { revalidate: false });
        setDraft(null);
        setSecret(null);
        setPing(null);
      } else {
        const result = await unwrap(api.POST("/integrations/webhook/secret"));
        setSecret(result.secret);
      }
      closeConfirmation(deleting);
    } catch (failure) {
      setError(failure);
    } finally {
      setAction(null);
    }
  }

  const state = webhookState(config);

  return (
    <>
      <section aria-labelledby="webhook-title" className="mb-4 panel p-5 sm:p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
          <h2 id="webhook-title" className="text-xl">
            Заявки в вашу CRM
          </h2>
          {configRequest.data && (
            <p
              className={cn(
                "flex items-center gap-2 text-sm",
                state.tone === "error" ? "font-medium text-alert" : "text-ink",
              )}
            >
              <span aria-hidden className={cn("size-2.5 rounded-full", TONE[state.tone])} />
              {state.text}
            </p>
          )}
        </div>
        <p className="mt-1.5 max-w-2xl text-sm text-steel">
          Как только бот оформит заявку или менеджер сменит её статус, Satushy сразу отправит её на
          ваш адрес. Так заявки сами попадают в amoCRM, Bitrix24 или Google Таблицу через
          сервис-посредник, например Make, — переносить их руками не нужно.
        </p>
        {configRequest.error && configRequest.data === undefined ? (
          <LoadError error={configRequest.error} retry={() => void configRequest.mutate()} />
        ) : !configRequest.data ? (
          <Loading />
        ) : (
          <div ref={section} className="mt-5 max-w-2xl space-y-5">
            {readOnly && <Notice>В демо-магазине настройки доступны для чтения.</Notice>}
            <Step title="Куда отправлять">
              <form className="space-y-4" onSubmit={(event) => void save(event)}>
                <TextField
                  label="Адрес вебхука"
                  hint="Его выдаёт ваша CRM или сервис-посредник в настройках входящих вебхуков."
                  placeholder="https://example.com/webhook"
                  type="url"
                  autoComplete="off"
                  maxLength={2048}
                  required
                  disabled={disabled}
                  value={form.url}
                  onChange={(event) => change({ url: event.target.value })}
                />
                <fieldset disabled={disabled}>
                  <legend className="text-sm font-medium">Что отправлять</legend>
                  {EVENTS.map(({ value, label }) => (
                    <label key={value} className="flex min-h-11 items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="size-4 accent-sky-deep"
                        checked={form.events.includes(value)}
                        onChange={(event) =>
                          change({
                            events: event.target.checked
                              ? [...form.events, value]
                              : form.events.filter((item) => item !== value),
                          })
                        }
                      />
                      {label}
                    </label>
                  ))}
                </fieldset>
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-sky-deep"
                    disabled={disabled}
                    checked={form.is_active}
                    onChange={(event) => change({ is_active: event.target.checked })}
                  />
                  Вебхук включён
                </label>
                {!readOnly && (
                  <Button
                    type="submit"
                    loading={action === "save"}
                    disabled={disabled || form.events.length === 0}
                  >
                    Сохранить
                  </Button>
                )}
              </form>
              <div className="mt-3 space-y-3 empty:hidden">
                {!confirming && <FormError error={error} />}
                {saved && <Notice kind="success">Настройки сохранены</Notice>}
              </div>
            </Step>
            {config && !readOnly && (
              <Step title="Секрет подписи">
                <p className="mb-3 text-sm text-steel">
                  По нему ваша система поймёт, что заявка пришла от Satushy. Секрет показываем
                  только сразу после выпуска: сохраните его у получателя.
                </p>
                <div className="space-y-3">
                  {secret && (
                    <>
                      <CopyRow label="Секрет подписи, виден один раз" value={secret} secret />
                      <Button variant="ghost" onClick={() => setSecret(null)}>
                        Скрыть секрет
                      </Button>
                    </>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="secondary"
                      disabled={disabled}
                      onClick={(event) => {
                        opener.current = event.currentTarget;
                        setError(null);
                        setConfirming("rotate");
                      }}
                    >
                      Выпустить новый секрет
                    </Button>
                  </div>
                </div>
              </Step>
            )}
            {config && !readOnly && (
              <Step title="Проверка">
                <p className="mb-3 text-sm text-steel">
                  Отправим на адрес тестовое событие без данных покупателей и покажем, что ответил
                  получатель.
                </p>
                <Button
                  variant="secondary"
                  loading={action === "test"}
                  disabled={disabled || draft !== null}
                  title={draft !== null ? "Сначала сохраните адрес" : undefined}
                  onClick={() => void test()}
                >
                  Отправить проверку
                </Button>
                {ping && (
                  <Notice kind={ping.success ? "success" : "error"} className="mt-3">
                    {deliveryText(ping)}
                  </Notice>
                )}
              </Step>
            )}
            <details className="border-t border-line pt-3 text-sm">
              <summary className="flex min-h-11 cursor-pointer items-center font-medium text-sky-deep">
                Для программиста: какие данные отправляются и как проверить подпись
              </summary>
              <p className="mb-2 text-steel">
                В запросе приходят событие, магазин, товары и сумма в тенге, контакты покупателя,
                адрес, комментарий, канал и даты заявки. Проверка отправляет событие ping без данных
                заявки. Один и тот же идентификатор доставки может прийти повторно.
              </p>
              <pre className="overflow-x-auto rounded-md bg-mist p-3 text-xs">
                <code>{SIGNATURE_EXAMPLE}</code>
              </pre>
            </details>
            {config && !readOnly && (
              <div className="border-t border-line pt-4">
                <Button
                  variant="danger"
                  disabled={disabled}
                  onClick={(event) => {
                    opener.current = event.currentTarget;
                    setError(null);
                    setConfirming("delete");
                  }}
                >
                  Удалить вебхук
                </Button>
              </div>
            )}
          </div>
        )}
      </section>
      <DeliveryJournal
        rows={history.data}
        error={history.error}
        retry={() => void history.mutate()}
      />
      {confirming && (
        <Modal
          title={confirming === "delete" ? "Удалить вебхук?" : "Выпустить новый секрет?"}
          onClose={() => closeConfirmation()}
          busy={disabled}
        >
          <p className="mb-4 text-sm text-steel">
            {confirming === "delete"
              ? "Отправка заявок на этот адрес прекратится."
              : "Прежний секрет перестанет действовать. Обновите его на стороне получателя."}
          </p>
          <FormError error={error} />
          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              variant="secondary"
              autoFocus
              disabled={disabled}
              onClick={() => closeConfirmation()}
            >
              Отмена
            </Button>
            <Button
              variant={confirming === "delete" ? "danger" : "primary"}
              loading={action === confirming}
              onClick={() => void confirm()}
            >
              {confirming === "delete" ? "Удалить" : "Выпустить"}
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}

export function IntegrationsView() {
  const { me, isOwner } = useSession();
  return (
    <Page>
      <PageHeader title="Интеграции">
        Заявки из Satushy сами попадают в вашу CRM или таблицу.
      </PageHeader>
      {!me ? (
        <Loading />
      ) : isOwner ? (
        <WebhookSettings readOnly={me.demo} />
      ) : (
        <Empty title="Интеграции настраивает владелец магазина">
          Если заявки должны попадать в CRM, попросите владельца открыть этот раздел.
        </Empty>
      )}
    </Page>
  );
}
