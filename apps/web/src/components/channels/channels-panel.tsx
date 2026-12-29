"use client";

import { CircleAlert, CircleCheck, Clock } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import useSWR from "swr";

import { useBotState } from "@/components/shell/bot-state";
import { Button } from "@/components/ui/button";
import { CopyRow } from "@/components/ui/copy";
import { TextField } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { FormError, LoadError, Loading } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

import { ChannelBoard, sectionId } from "./channel-board";
import { channelStates, type Kind } from "./channel-state";
import { WidgetLook } from "./widget-look";

type Channel = Schemas["ChannelOut"];

const KEY = "/channels";

const WHATSAPP_STEPS: { title: string; text: ReactNode }[] = [
  {
    title: "Номер",
    text: "Возьмите номер, на котором нет аккаунта WhatsApp, или удалите аккаунт в приложении на текущем номере. После подключения переписка идёт через кабинет Satushy, а не через телефон.",
  },
  {
    title: "Бизнес-портфолио",
    text: "На business.facebook.com создайте портфолио с названием как в документах ИП.",
  },
  {
    title: "Приложение",
    text: "На developers.facebook.com: My Apps, Create App, тип Business. Привяжите приложение к своему портфолио.",
  },
  {
    title: "Номер в WhatsApp",
    text: "В приложении добавьте продукт WhatsApp, затем API Setup, Add phone number. Введите номер и отображаемое имя магазина, подтвердите кодом из SMS или звонка.",
  },
  {
    title: "Постоянный токен",
    text: "Business Settings, Users, System users, Add (роль Admin). В Assign assets выберите приложение и WhatsApp-аккаунт, полный доступ. Generate token: срок Never, разрешения whatsapp_business_messaging и whatsapp_business_management. Скопируйте токен.",
  },
  {
    title: "Ключ приложения",
    text: "App Settings, Basic, App Secret, Show. Скопируйте: по нему мы проверяем, что сообщения пришли от Meta.",
  },
  { title: "Оплата Meta", text: "WhatsApp Manager, Payment settings: добавьте карту." },
  {
    title: "Ключи в Satushy",
    text: "Вставьте Phone number ID, WhatsApp Business Account ID, токен и App Secret в форму ниже и нажмите «Сохранить ключи».",
  },
  {
    title: "Вебхук",
    text: "Скопируйте отсюда Callback URL и Verify token. В приложении Meta: WhatsApp, Configuration, Webhook, Edit, Verify and save. В Webhook fields подпишитесь на messages.",
  },
  {
    title: "Режим Live",
    text: "Переведите приложение в Live. Нужна ссылка на политику конфиденциальности, шаблон дадим.",
  },
  {
    title: "Верификация бизнеса",
    text: "Business Settings, Security Center: загрузите документы ИП. Для входящих диалогов можно начать и без неё, но она повышает лимиты.",
  },
  {
    title: "Тест",
    text: "Напишите на номер с другого телефона. Бот ответит, а диалог появится в кабинете.",
  },
];

const TELEGRAM_STEPS = [
  "Откройте @BotFather в Telegram и отправьте команду /newbot.",
  "Придумайте имя и адрес бота. BotFather пришлёт токен — длинную строку с двоеточием.",
  "Вставьте токен ниже и нажмите «Подключить». Остальное мы настроим сами.",
];

const WEB_STEPS = [
  "Впишите адрес сайта и нажмите «Получить код».",
  "Скопируйте строку кода и вставьте её на все страницы сайта перед закрывающим тегом body.",
  "Откройте сайт: справа внизу появится чат. Напишите в него, чтобы проверить ответ бота.",
];

function Steps({ steps }: { steps: readonly string[] }) {
  return (
    <ol className="flex flex-col gap-2">
      {steps.map((step, index) => (
        <li key={step} className="flex gap-3 text-sm">
          <span className="w-5 shrink-0 text-right font-semibold text-steel tnum">{index + 1}</span>
          <span className="min-w-0 break-words">{step}</span>
        </li>
      ))}
    </ol>
  );
}

function Reveal({
  hidden,
  summary,
  children,
}: {
  hidden: boolean;
  summary: string;
  children: ReactNode;
}) {
  if (!hidden) return <>{children}</>;
  return (
    <details className="rounded-md bg-mist">
      <summary className="flex min-h-11 cursor-pointer items-center px-3 text-sm font-medium">
        {summary}
      </summary>
      <div className="flex flex-col gap-4 px-3 pb-3">{children}</div>
    </details>
  );
}

function PausedBadge({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-sun-soft px-2.5 py-0.5 text-sm font-medium text-ink">
      <span className="size-2 shrink-0 rounded-full bg-sun" aria-hidden />
      {label}
    </span>
  );
}

function Status({ channel }: { channel: Channel | undefined }) {
  if (!channel) return <p className="text-sm text-steel">Не подключён</p>;
  const suffix = channel.name ? `, ${channel.name}` : "";
  if (channel.status === "error") {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex items-center gap-1.5 text-sm font-medium text-alert">
          <CircleAlert className="size-4 shrink-0" aria-hidden />
          Ошибка подключения{suffix}
        </p>
        {channel.paused && <PausedBadge label="На паузе" />}
      </div>
    );
  }
  if (channel.paused) {
    return <PausedBadge label={`На паузе${suffix}`} />;
  }
  if (channel.status === "active") {
    return (
      <p className="flex items-center gap-1.5 text-sm font-medium">
        <CircleCheck className="size-4 shrink-0" aria-hidden />
        Работает{suffix}
      </p>
    );
  }
  return (
    <p className="flex items-center gap-1.5 text-sm text-steel">
      <Clock className="size-4 shrink-0" aria-hidden />
      Ждёт проверки{suffix}
    </p>
  );
}

function RenameModal({
  channel,
  onClose,
  onSaved,
}: {
  channel: Channel;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const [name, setName] = useState(channel.name ?? channel.domain ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const cleaned = name.trim();
    if (!cleaned) return;
    setBusy(true);
    setError(null);
    try {
      await unwrap(
        api.PATCH("/channels/{channel_id}", {
          params: { path: { channel_id: channel.id } },
          body: { name: cleaned },
        }),
      );
      await onSaved();
      onClose();
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  }

  return (
    <Modal title="Переименовать канал" onClose={onClose} busy={busy}>
      <form onSubmit={submit} className="grid gap-4">
        <TextField
          label="Название канала"
          maxLength={200}
          required
          autoFocus
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <FormError error={error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" loading={busy} disabled={!name.trim()}>
            Сохранить
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function DisconnectModal({
  channel,
  onClose,
  onDisconnected,
}: {
  channel: Channel;
  onClose: () => void;
  onDisconnected: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await unwrap(
        api.DELETE("/channels/{channel_id}", {
          params: { path: { channel_id: channel.id } },
        }),
      );
      await onDisconnected();
      onClose();
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  }

  return (
    <Modal
      title={channel.name ? `Отключить «${channel.name}»` : "Отключить канал"}
      onClose={onClose}
      busy={busy}
    >
      <div className="grid gap-4">
        <p className="text-sm text-steel">
          Бот перестанет отвечать в этом канале. История диалогов и заявки останутся в кабинете, а
          канал можно будет подключить снова в любой момент.
        </p>
        <FormError error={error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Отмена
          </Button>
          <Button variant="danger" loading={busy} onClick={() => void confirm()}>
            Отключить канал
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function ChannelActions({
  channel,
  refresh,
  check = false,
}: {
  channel: Channel;
  refresh: () => Promise<unknown>;
  check?: boolean;
}) {
  const checker = useCheck(channel, refresh);
  const [pausing, setPausing] = useState(false);
  const [pauseError, setPauseError] = useState<unknown>(null);
  const [modal, setModal] = useState<"rename" | "disconnect" | null>(null);
  const renameButton = useRef<HTMLButtonElement>(null);
  const disconnectButton = useRef<HTMLButtonElement>(null);
  const restoreTo = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!modal && restoreTo.current) {
      const target = restoreTo.current;
      restoreTo.current = null;
      if (target.isConnected) target.focus();
    }
  }, [modal]);

  async function togglePause() {
    setPausing(true);
    setPauseError(null);
    try {
      await unwrap(
        api.PATCH("/channels/{channel_id}", {
          params: { path: { channel_id: channel.id } },
          body: { paused: !channel.paused },
        }),
      );
      await refresh();
    } catch (failure) {
      setPauseError(failure);
    } finally {
      setPausing(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {channel.paused && (
        <p className="rounded-md border border-sun bg-sun-soft px-3 py-2 text-sm text-ink">
          Бот на паузе в этом канале: входящие сообщения сохраняются в диалогах, отвечать может
          менеджер.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {check && checker.button}
        <Button variant="secondary" loading={pausing} onClick={() => void togglePause()}>
          {channel.paused ? "Возобновить" : "Приостановить"}
        </Button>
        <Button
          ref={renameButton}
          variant="secondary"
          onClick={() => {
            restoreTo.current = renameButton.current;
            setModal("rename");
          }}
        >
          Переименовать
        </Button>
        <Button
          ref={disconnectButton}
          variant="danger"
          onClick={() => {
            restoreTo.current = disconnectButton.current;
            setModal("disconnect");
          }}
        >
          Отключить
        </Button>
      </div>
      <FormError error={pauseError} />
      {check && checker.result}
      {modal === "rename" && (
        <RenameModal channel={channel} onClose={() => setModal(null)} onSaved={refresh} />
      )}
      {modal === "disconnect" && (
        <DisconnectModal
          channel={channel}
          onClose={() => setModal(null)}
          onDisconnected={refresh}
        />
      )}
    </div>
  );
}

function ChannelBlock({
  kind,
  title,
  status,
  description,
  children,
}: {
  kind: Kind;
  title: string;
  status: ReactNode;
  description: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section id={sectionId(kind)} className="mb-4 scroll-mt-4 panel p-5 sm:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 className="text-lg">{title}</h2>
        {status}
      </div>
      <p className="mt-1 max-w-2xl text-sm text-steel">{description}</p>
      {children && <div className="mt-4 max-w-2xl">{children}</div>}
    </section>
  );
}

function useCheck(channel: Channel, onChecked: () => Promise<unknown>) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Schemas["CheckOut"] | null>(null);
  const [error, setError] = useState<unknown>(null);

  async function check() {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(
        await unwrap(
          api.POST("/channels/{channel_id}/check", {
            params: { path: { channel_id: channel.id } },
          }),
        ),
      );
      await onChecked();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return {
    button: (
      <Button variant="secondary" loading={busy} onClick={() => void check()}>
        Проверить подключение
      </Button>
    ),
    result: (
      <>
        <FormError error={error} />
        {result?.ok && (
          <Notice kind="success">
            Подключение работает{result.display_name ? `: ${result.display_name}` : ""}. Напишите на
            этот канал с другого аккаунта, чтобы проверить ответ бота.
          </Notice>
        )}
        {result && !result.ok && (
          <Notice kind="error">Не удалось подключиться: {result.error}</Notice>
        )}
      </>
    ),
  };
}

function TelegramBlock({
  channel,
  refresh,
}: {
  channel: Channel | undefined;
  refresh: () => Promise<unknown>;
}) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await unwrap(api.POST("/channels/telegram", { body: { token } }));
      setToken("");
      await refresh();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ChannelBlock
      kind="telegram"
      title="Telegram"
      status={<Status channel={channel} />}
      description={
        channel
          ? "Бот отвечает в Telegram от имени магазина."
          : "Свой бот магазина в Telegram. Около 5 минут."
      }
    >
      <div className="flex flex-col gap-4">
        {channel?.last_error && <Notice kind="error">{channel.last_error}</Notice>}
        {channel && <ChannelActions channel={channel} refresh={refresh} check />}
        {!channel && <Steps steps={TELEGRAM_STEPS} />}
        <Reveal
          hidden={Boolean(channel) && channel?.status !== "error"}
          summary="Сменить токен бота"
        >
          <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <TextField
              className="flex-1"
              label={channel ? "Новый токен бота" : "Токен бота"}
              placeholder="123456789:AAE..."
              autoComplete="off"
              spellCheck={false}
              required
              value={token}
              onChange={(event) => setToken(event.target.value)}
            />
            <Button type="submit" loading={busy} disabled={!token.trim()}>
              Подключить
            </Button>
          </form>
          <FormError error={error} />
        </Reveal>
      </div>
    </ChannelBlock>
  );
}

function WebBlock({ channels, refresh }: { channels: Channel[]; refresh: () => Promise<unknown> }) {
  const [domain, setDomain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await unwrap(api.POST("/channels/web", { body: { domain } }));
      setDomain("");
      await refresh();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  const summary =
    channels.find((channel) => channel.status === "error") ??
    channels.find((channel) => channel.paused) ??
    channels[0];

  return (
    <ChannelBlock
      kind="web"
      title="Сайт"
      status={<Status channel={summary} />}
      description="Чат на вашем сайте. Подойдут Tilda, WordPress и любой другой сайт, где можно вставить код. Около 5 минут."
    >
      <div className="flex flex-col gap-5">
        {channels.length === 0 && <Steps steps={WEB_STEPS} />}
        <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <TextField
            className="flex-1"
            label={channels.length ? "Добавить ещё один сайт" : "Адрес сайта"}
            placeholder="pion.kz"
            autoComplete="off"
            spellCheck={false}
            required
            value={domain}
            onChange={(event) => setDomain(event.target.value)}
          />
          <Button type="submit" loading={busy} disabled={!domain.trim()}>
            Получить код
          </Button>
        </form>
        <FormError error={error} />
        {channels.map((channel) => (
          <div key={channel.id} className="flex flex-col gap-3 border-t border-line pt-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="font-medium break-words">{channel.name || channel.domain}</p>
              <Status channel={channel} />
            </div>
            {channel.last_error && <Notice kind="error">{channel.last_error}</Notice>}
            {channel.snippet && (
              <div className="flex flex-col gap-2">
                <CopyRow label={`Код виджета для ${channel.domain}`} value={channel.snippet} />
                <p className="text-xs text-steel">
                  Вставьте эту строку перед закрывающим тегом body.
                </p>
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <WidgetLook channel={channel} refresh={refresh} />
            </div>
            <ChannelActions channel={channel} refresh={refresh} />
          </div>
        ))}
      </div>
    </ChannelBlock>
  );
}

function WhatsAppBlock({
  channel,
  refresh,
}: {
  channel: Channel | undefined;
  refresh: () => Promise<unknown>;
}) {
  const [form, setForm] = useState({
    phone_number_id: "",
    waba_id: "",
    access_token: "",
    app_secret: "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await unwrap(api.POST("/channels/whatsapp", { body: form }));
      setForm({ phone_number_id: "", waba_id: "", access_token: "", app_secret: "" });
      setSaved(true);
      await refresh();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  const set = (key: keyof typeof form) => (event: { target: { value: string } }) =>
    setForm({ ...form, [key]: event.target.value });

  return (
    <ChannelBlock
      kind="whatsapp"
      title="WhatsApp"
      status={<Status channel={channel} />}
      description="Подключается через ваше приложение Meta, 30–60 минут. Счета Meta за сообщения приходят вам напрямую."
    >
      <div className="flex flex-col gap-5">
        <Notice>
          С 1 октября 2026 ответы в окне 24 часов бесплатны только до 1 000 в месяц на номер, дальше
          каждое сообщение платное. Без карты в WhatsApp Manager доставка может остановиться.
        </Notice>
        {channel?.last_error && <Notice kind="error">{channel.last_error}</Notice>}
        {channel && <ChannelActions channel={channel} refresh={refresh} check />}
        <Reveal
          hidden={Boolean(channel) && channel?.status !== "error"}
          summary="Обновить ключи Meta"
        >
          <details className="group rounded-md bg-mist">
            <summary className="flex min-h-11 cursor-pointer items-center px-3 text-sm font-medium">
              Пошаговая инструкция, {WHATSAPP_STEPS.length} шагов
            </summary>
            <ol className="flex flex-col gap-3 px-3 pb-3">
              {WHATSAPP_STEPS.map((step, index) => (
                <li key={step.title} className="flex gap-3 text-sm">
                  <span className="w-5 shrink-0 text-right font-semibold text-steel tnum">
                    {index + 1}
                  </span>
                  <div className="min-w-0 flex-1 break-words">
                    <p className="font-medium">{step.title}</p>
                    <p className="text-steel">{step.text}</p>
                  </div>
                </li>
              ))}
            </ol>
          </details>
          <form onSubmit={submit} className="flex flex-col gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField
                label="Phone number ID"
                inputMode="numeric"
                pattern="\d{5,32}"
                required
                autoComplete="off"
                value={form.phone_number_id}
                onChange={set("phone_number_id")}
              />
              <TextField
                label="WhatsApp Business Account ID"
                inputMode="numeric"
                pattern="\d{5,32}"
                required
                autoComplete="off"
                value={form.waba_id}
                onChange={set("waba_id")}
              />
              <TextField
                label="Постоянный токен"
                type="password"
                required
                minLength={20}
                autoComplete="off"
                value={form.access_token}
                onChange={set("access_token")}
              />
              <TextField
                label="App Secret"
                type="password"
                required
                minLength={16}
                autoComplete="off"
                value={form.app_secret}
                onChange={set("app_secret")}
              />
            </div>
            <FormError error={error} />
            {saved && (
              <Notice kind="success">
                Ключи сохранены и зашифрованы. Теперь настройте вебхук.
              </Notice>
            )}
            <div>
              <Button type="submit" loading={busy}>
                Сохранить ключи
              </Button>
            </div>
          </form>
        </Reveal>
        {channel?.webhook_url && (
          <Reveal hidden={channel.status === "active"} summary="Адрес вебхука для Meta">
            <div className="flex flex-col gap-4">
              <CopyRow label="Callback URL" value={channel.webhook_url} />
              {channel.verify_token && (
                <CopyRow label="Verify token" value={channel.verify_token} secret />
              )}
            </div>
          </Reveal>
        )}
      </div>
    </ChannelBlock>
  );
}

export function ChannelsPanel() {
  const { data, error, isLoading, mutate } = useSWR(KEY, () => unwrap(api.GET("/channels")));
  const bot = useBotState();
  if (isLoading) return <Loading />;
  if (error || !data) return <LoadError error={error} retry={() => void mutate()} />;
  const refresh = () => {
    void bot.mutate();
    return mutate();
  };
  const latest = (type: string) => data.filter((channel) => channel.type === type).at(-1);
  const states = channelStates(data, bot.data?.status);
  const blocks: Record<Kind, ReactNode> = {
    telegram: <TelegramBlock channel={latest("telegram")} refresh={refresh} />,
    web: <WebBlock channels={data.filter((channel) => channel.type === "web")} refresh={refresh} />,
    whatsapp: <WhatsAppBlock channel={latest("whatsapp")} refresh={refresh} />,
    instagram: (
      <ChannelBlock
        kind="instagram"
        title="Instagram"
        status={<p className="text-sm text-steel">Скоро</p>}
        description="Вход через Instagram появится, когда Meta одобрит наше приложение. Нужен будет профессиональный аккаунт."
      />
    ),
  };
  return (
    <div>
      <ChannelBoard states={states} />
      {states.map((state) => (
        <Fragment key={state.kind}>{blocks[state.kind]}</Fragment>
      ))}
    </div>
  );
}
