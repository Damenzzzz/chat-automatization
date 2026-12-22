"use client";

import { Send } from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { FormError, LoadError, Loading, Section } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

export const SETTINGS_KEY = "/posts/settings";

export function usePostSettings() {
  return useSWR(SETTINGS_KEY, () => unwrap(api.GET("/posts/settings")));
}

export function ChannelPanel({ isOwner }: { isOwner: boolean }) {
  const { data, error, isLoading, mutate } = usePostSettings();
  const [channel, setChannel] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<unknown>(null);
  const [open, setOpen] = useState(false);

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setFormError(null);
    try {
      const value = channel.trim();
      const settings = await unwrap(
        api.PUT("/posts/telegram-channel", {
          body: { channel: value.startsWith("@") || value.startsWith("-") ? value : `@${value}` },
        }),
      );
      await mutate(settings, { revalidate: false });
      setChannel("");
    } catch (err) {
      setFormError(err);
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    setFormError(null);
    try {
      await mutate(await unwrap(api.DELETE("/posts/telegram-channel")), { revalidate: false });
    } catch (err) {
      setFormError(err);
    } finally {
      setBusy(false);
    }
  }

  if (data && !open) {
    return (
      <div className="mb-6 flex flex-wrap items-center gap-x-6 gap-y-2 rounded-[20px] bg-paper px-5 py-3 text-sm">
        {data.telegram_channel_title ? (
          <p className="flex items-center gap-2">
            <Send className="size-4 text-sky-deep" aria-hidden />
            Telegram-канал{" "}
            <span className="font-semibold wrap-anywhere">{data.telegram_channel_title}</span>
          </p>
        ) : (
          <p className="flex items-center gap-2 font-medium">
            <Send className="size-4 text-steel" aria-hidden />
            Telegram-канал не подключён
          </p>
        )}
        <p className="min-w-0 basis-full text-steel sm:flex-1 sm:basis-auto">
          Сами в Instagram не публикуем: в срок пришлём вам в Telegram картинку и текст.
        </p>
        {isOwner && (
          <Button
            variant={data.telegram_channel_title ? "ghost" : "secondary"}
            onClick={() => setOpen(true)}
          >
            {data.telegram_channel_title ? "Настроить" : "Подключить канал"}
          </Button>
        )}
      </div>
    );
  }

  return (
    <Section
      title="Куда выходят посты"
      actions={
        open ? (
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Свернуть
          </Button>
        ) : undefined
      }
    >
      {isLoading && !data && <Loading />}
      {error ? <LoadError error={error} retry={() => void mutate()} /> : null}
      {data && (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-3">
            <h3 className="font-medium">Telegram-канал</h3>
            {data.telegram_channel_title ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm">
                  Посты выходят в канал{" "}
                  <span className="font-medium wrap-anywhere">{data.telegram_channel_title}</span>.
                </p>
                {isOwner && (
                  <Button variant="secondary" disabled={busy} onClick={() => void disconnect()}>
                    Отключить
                  </Button>
                )}
              </div>
            ) : !data.bot_connected ? (
              <p className="text-sm text-steel">
                Сначала подключите Telegram-бота магазина в разделе{" "}
                <Link href="/channels" className="underline underline-offset-2">
                  «Каналы»
                </Link>
                , затем добавьте его администратором своего канала.
              </p>
            ) : isOwner ? (
              <form onSubmit={(event) => void connect(event)} className="flex flex-col gap-3">
                <TextField
                  label="Адрес канала"
                  placeholder="@my_shop"
                  value={channel}
                  maxLength={64}
                  onChange={(event) => setChannel(event.target.value)}
                  hint="Добавьте бота магазина администратором канала с правом публиковать сообщения."
                  required
                />
                <div>
                  <Button type="submit" disabled={busy || channel.trim().length < 2}>
                    Подключить канал
                  </Button>
                </div>
              </form>
            ) : (
              <p className="text-sm text-steel">Канал пока не подключён.</p>
            )}
          </div>
          <div className="flex flex-col gap-3">
            <h3 className="font-medium">Instagram</h3>
            <p className="text-sm text-steel">
              Сами в Instagram не публикуем. В назначенное время пришлём вам в Telegram картинку и
              готовый текст — останется сохранить и выложить.
            </p>
            {!data.owner_telegram_linked && (
              <Notice kind="info">
                Чтобы получать напоминания, привяжите свой Telegram в{" "}
                <Link href="/settings" className="underline underline-offset-2">
                  настройках
                </Link>
                .
              </Notice>
            )}
          </div>
        </div>
      )}
      {formError ? (
        <div className="mt-3">
          <FormError error={formError} />
        </div>
      ) : null}
    </Section>
  );
}
