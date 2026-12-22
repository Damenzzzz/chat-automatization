"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import useSWR, { useSWRConfig } from "swr";

import { useSession } from "@/components/shell/session";
import { BusinessForm } from "@/components/shop/business-form";
import { setAlerts, useAlertsEnabled } from "@/components/shell/attention";
import type { Member } from "@/components/shop/team";
import { TemplatesForm } from "@/components/shop/templates-form";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { FormError, LoadError, Loading, Page, PageHeader, Section } from "@/components/ui/page";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { parseIdentity } from "@/lib/identity";
import { cn } from "@/lib/utils";

const ROLES: Record<string, string> = {
  owner: "Владелец",
  manager: "Менеджер",
  admin: "Администратор",
};

function MemberRow({
  member,
  canRemove,
  onRemove,
}: {
  member: Member;
  canRemove: boolean;
  onRemove: (id: string) => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const removeButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);

  useEffect(() => {
    if (confirming) {
      cancelButton.current?.focus();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      removeButton.current?.focus();
    }
  }, [confirming]);

  async function confirm() {
    setRemoving(true);
    try {
      await onRemove(member.id);
    } finally {
      setRemoving(false);
      setConfirming(false);
    }
  }

  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5 text-sm">
      <div className="min-w-0">
        <p className="font-medium break-words">{member.name || member.phone || member.email}</p>
        <p className="break-words text-steel">
          {ROLES[member.role] ?? member.role}
          {member.name ? `, ${member.phone ?? member.email}` : ""}
          {member.is_active ? "" : ", доступ отключён"}
        </p>
      </div>
      {canRemove &&
        (confirming ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="danger" loading={removing} onClick={() => void confirm()}>
              Отключить доступ
            </Button>
            <Button
              ref={cancelButton}
              variant="ghost"
              disabled={removing}
              onClick={() => {
                restoreFocus.current = true;
                setConfirming(false);
              }}
            >
              Отмена
            </Button>
          </div>
        ) : (
          <Button ref={removeButton} variant="ghost" onClick={() => setConfirming(true)}>
            Убрать
          </Button>
        ))}
    </li>
  );
}

function Team() {
  const { me } = useSession();
  const { data, error, isLoading, mutate } = useSWR("/team", () => unwrap(api.GET("/team")));
  const [raw, setRaw] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [inputError, setInputError] = useState<string | null>(null);

  async function invite(event: FormEvent) {
    event.preventDefault();
    const identity = parseIdentity(raw);
    if (!identity) {
      setInputError("Введите казахстанский номер, например +7 700 123 45 67, или почту.");
      return;
    }
    setInputError(null);
    setBusy(true);
    setFailure(null);
    try {
      await unwrap(
        api.POST("/team/invite", {
          body: { ...identity, name: name.trim() || null, role: "manager" },
        }),
      );
      setRaw("");
      setName("");
      void mutate();
    } catch (problem) {
      setFailure(problem);
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setFailure(null);
    try {
      await unwrap(api.DELETE("/team/{user_id}", { params: { path: { user_id: id } } }));
      void mutate();
    } catch (problem) {
      setFailure(problem);
    }
  }

  if (isLoading) return <Loading />;
  if (error || !data) return <LoadError error={error} retry={() => void mutate()} />;

  return (
    <div className="flex max-w-2xl flex-col gap-5">
      <ul className="divide-y divide-line border-y border-line">
        {data.map((member) => (
          <MemberRow
            key={member.id}
            member={member}
            canRemove={member.id !== me?.user_id && member.is_active}
            onRemove={remove}
          />
        ))}
      </ul>
      <form onSubmit={invite} className="flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label="Телефон или почта менеджера"
            required
            value={raw}
            error={inputError}
            onChange={(event) => {
              setRaw(event.target.value);
              if (inputError) setInputError(null);
            }}
          />
          <TextField
            label="Имя"
            maxLength={200}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <FormError error={failure} />
        <div>
          <Button type="submit" variant="secondary" loading={busy}>
            Добавить менеджера
          </Button>
        </div>
      </form>
    </div>
  );
}

function TelegramNotifications() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [url, setUrl] = useState<string | null>(null);

  async function link() {
    setBusy(true);
    setError(null);
    try {
      const result = await unwrap(api.POST("/me/telegram/link"));
      setUrl(result.url);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex max-w-2xl flex-col gap-3">
      {url ? (
        <p className="text-sm">
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="font-medium underline underline-offset-2"
          >
            Откройте бота в Telegram
          </a>{" "}
          и нажмите Start. Ссылка одноразовая и скоро устареет.
        </p>
      ) : (
        <div>
          <Button variant="secondary" loading={busy} onClick={() => void link()}>
            Получать уведомления в Telegram
          </Button>
        </div>
      )}
      <FormError error={error} />
    </div>
  );
}

function BrowserAlerts() {
  const enabled = useAlertsEnabled();
  const [denied, setDenied] = useState(false);

  async function enable() {
    if ("Notification" in window && Notification.permission !== "granted") {
      setDenied((await Notification.requestPermission()) === "denied");
    }
    setAlerts(true);
  }

  return (
    <div className="max-w-2xl">
      <Switch
        checked={enabled}
        onChange={(next) => (next ? void enable() : setAlerts(false))}
        label="Звук и уведомления в браузере"
        hint="Когда новый покупатель ждёт ответа менеджера."
      />
      <p role="status" className="mt-1 text-sm text-steel">
        {enabled
          ? "Включено на этом устройстве. Работает, пока кабинет открыт во вкладке."
          : "Выключено. Настройка действует только на этом устройстве."}
        {denied && " Браузер запретил уведомления: останется только звук."}
      </p>
    </div>
  );
}

type Group = { id: string; title: string };

function useActiveGroup(groups: Group[]) {
  const [active, setActive] = useState(groups[0]?.id);
  const ids = groups.map((group) => group.id).join(",");
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.find((entry) => entry.isIntersecting);
        if (visible) setActive(visible.target.id);
      },
      { rootMargin: "-15% 0px -70% 0px" },
    );
    for (const id of ids.split(",")) {
      const node = document.getElementById(id);
      if (node) observer.observe(node);
    }
    return () => observer.disconnect();
  }, [ids]);
  return active;
}

function Contents({ groups }: { groups: Group[] }) {
  const active = useActiveGroup(groups);
  return (
    <nav aria-label="Разделы настроек" className="sticky top-6 hidden lg:block">
      <ul className="flex flex-col gap-0.5 border-l border-line">
        {groups.map((group) => (
          <li key={group.id}>
            <a
              href={`#${group.id}`}
              aria-current={active === group.id ? "true" : undefined}
              className={cn(
                "-ml-px flex min-h-10 items-center border-l-2 pl-4 text-sm",
                active === group.id
                  ? "border-ink font-semibold text-ink"
                  : "border-transparent text-steel hover:text-ink",
              )}
            >
              {group.title}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function SettingsView() {
  const { shop, isOwner } = useSession();
  const { mutate } = useSWRConfig();
  const groups: Group[] = isOwner
    ? [
        { id: "shop", title: "Магазин" },
        { id: "templates", title: "Шаблоны ответов" },
        { id: "team", title: "Команда" },
        { id: "alerts", title: "Уведомления" },
      ]
    : [{ id: "alerts", title: "Уведомления" }];
  return (
    <Page className="max-w-6xl">
      <PageHeader title="Настройки">
        {isOwner
          ? "Данные магазина, шаблоны, команда и уведомления."
          : "Уведомления о покупателях, которые ждут ответа."}
      </PageHeader>
      <div
        className={cn(
          "grid items-start gap-8",
          groups.length > 1 && "lg:grid-cols-[minmax(0,50rem)_11rem]",
        )}
      >
        <div className="min-w-0">
          {isOwner && (
            <>
              <Section id="shop" title="Магазин">
                {shop ? (
                  <BusinessForm
                    key={shop.id}
                    shop={shop}
                    saveLabel="Сохранить"
                    showSaved
                    onDone={(saved) => void mutate("/shop", saved, { revalidate: false })}
                  />
                ) : (
                  <Loading />
                )}
              </Section>
              <Section
                id="templates"
                title="Шаблоны ответов"
                description="Готовые ответы появятся кнопками под полем сообщения в диалогах."
              >
                {shop ? (
                  <TemplatesForm
                    key={shop.id}
                    templates={shop.reply_templates}
                    onDone={(saved) => void mutate("/shop", saved, { revalidate: false })}
                  />
                ) : (
                  <Loading />
                )}
              </Section>
              <Section
                id="team"
                title="Команда"
                description="Менеджер входит по коду на свой номер или почту и видит диалоги и заявки."
              >
                <Team />
              </Section>
            </>
          )}
          <Section
            id="alerts"
            title="Уведомления"
            description="Когда покупатель ждёт менеджера, пришла заявка или на балансе мало денег."
          >
            <div className="max-w-2xl divide-y divide-line">
              <div className="pb-5">
                <h3 className="text-base">Telegram</h3>
                <p className="mt-0.5 mb-3 text-sm text-steel">
                  Сообщение придёт, даже когда кабинет закрыт.
                </p>
                <TelegramNotifications />
              </div>
              <div className="pt-4">
                <BrowserAlerts />
              </div>
            </div>
          </Section>
        </div>
        {groups.length > 1 && <Contents groups={groups} />}
      </div>
    </Page>
  );
}
