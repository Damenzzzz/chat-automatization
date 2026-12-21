"use client";

import { useRef, useState, type FormEvent } from "react";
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
  const code = delivery.status_code == null ? "" : ` · код ${delivery.status_code}`;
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
    <Section title="Последние доставки">
      {error ? (
        <LoadError error={error} retry={retry} />
      ) : !rows ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Empty title="Доставок пока нет">
          Сохраните адрес и нажмите «Проверить», чтобы увидеть результат здесь.
        </Empty>
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((row) => (
            <li key={row.id} className="grid gap-0.5 py-3 text-sm sm:grid-cols-3 sm:gap-3">
              <time dateTime={row.created_at} className="text-steel tnum">
                {DATE.format(new Date(row.created_at))}
              </time>
              <span>{EVENT_NAMES[row.event]}</span>
              <span className={row.success ? "text-ink" : "text-alert"}>{deliveryText(row)}</span>
            </li>
          ))}
        </ul>
      )}
    </Section>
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

  return (
    <>
      <Section
        title="Вебхук о заявках"
        description="Отправляйте новые заявки и изменения статуса на свой адрес. Например, в amoCRM, Bitrix24 или Google Таблицы через сервис, который принимает вебхуки."
      >
        {configRequest.error ? (
          <LoadError error={configRequest.error} retry={() => void configRequest.mutate()} />
        ) : !configRequest.data ? (
          <Loading />
        ) : (
          <div ref={section} className="space-y-5">
            {readOnly && <Notice>В демо-магазине настройки доступны для чтения.</Notice>}
            <form className="space-y-4" onSubmit={(event) => void save(event)}>
              <TextField
                label="Адрес вебхука"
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
                <legend className="text-sm font-medium">События</legend>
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
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="submit"
                    loading={action === "save"}
                    disabled={disabled || form.events.length === 0}
                  >
                    Сохранить
                  </Button>
                  {config && (
                    <Button
                      variant="secondary"
                      loading={action === "test"}
                      disabled={disabled || draft !== null}
                      onClick={() => void test()}
                    >
                      Проверить
                    </Button>
                  )}
                </div>
              )}
            </form>
            {!confirming && <FormError error={error} />}
            {saved && <Notice kind="success">Настройки сохранены</Notice>}
            {ping && (
              <Notice kind={ping.success ? "success" : "error"}>{deliveryText(ping)}</Notice>
            )}
            {config && !readOnly && (
              <div className="space-y-3 border-t border-line pt-4">
                {secret ? (
                  <>
                    <CopyRow label="Секрет подписи · виден один раз" value={secret} secret />
                    <Button variant="ghost" onClick={() => setSecret(null)}>
                      Скрыть секрет
                    </Button>
                  </>
                ) : (
                  <p className="text-sm text-steel">
                    Секрет показывается при создании и при выпуске нового.
                  </p>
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
              </div>
            )}
            <details className="text-sm">
              <summary className="flex min-h-11 cursor-pointer items-center font-medium text-sky-deep">
                Какие данные отправляются и как проверить подпись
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
          </div>
        )}
      </Section>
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
      <PageHeader title="Интеграции" />
      {!me ? <Loading /> : isOwner ? <WebhookSettings readOnly={me.demo} /> : null}
    </Page>
  );
}
