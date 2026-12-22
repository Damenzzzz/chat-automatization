"use client";

import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import useSWR, { useSWRConfig } from "swr";

import { NichePreset } from "@/components/bot/niche-preset";
import { PROFILE_KEY, ProfileForm } from "@/components/bot/profile-form";
import { Autotest, SandboxChat } from "@/components/bot/sandbox";
import { useSession } from "@/components/shell/session";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { FormError, LoadError, Loading, Page, PageHeader } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { fullDate } from "@/lib/format";

function Versions() {
  const { mutate: mutateGlobal } = useSWRConfig();
  const { data, error, isLoading, mutate } = useSWR("/bot-profile/versions", () =>
    unwrap(api.GET("/bot-profile/versions")),
  );
  const [busy, setBusy] = useState<number | null>(null);
  const [rollbackError, setRollbackError] = useState<unknown>(null);

  async function rollback(version: number) {
    setBusy(version);
    setRollbackError(null);
    try {
      await unwrap(api.POST("/bot-profile/rollback", { body: { version } }));
      void mutate();
      void mutateGlobal(PROFILE_KEY);
    } catch (failure) {
      setRollbackError(failure);
    } finally {
      setBusy(null);
    }
  }

  if (isLoading && !data) return <Loading />;
  if (error) return <LoadError error={error} retry={() => void mutate()} />;
  if (!data?.length)
    return <p className="text-sm text-steel">Версии появятся после первого сохранения.</p>;
  return (
    <>
      <FormError error={rollbackError} />
      <ul className="divide-y divide-line">
        {data.slice(0, 10).map((item) => (
          <li
            key={item.version}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5 text-sm"
          >
            <span>
              <span className="font-medium tnum">Версия {item.version}</span>
              <span className="text-steel">, {fullDate(item.created_at)}</span>
            </span>
            {item.is_active ? (
              <span className="text-steel">Сейчас работает</span>
            ) : (
              <Button
                variant="ghost"
                loading={busy === item.version}
                onClick={() => void rollback(item.version)}
              >
                Вернуть эту версию
              </Button>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

function Fold({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="group border-t border-line">
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 py-3 font-semibold [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown
          className="size-4 shrink-0 text-steel transition-transform group-open:rotate-180"
          aria-hidden
        />
      </summary>
      <div className="pb-5">{children}</div>
    </details>
  );
}

function BotSettings({ sheet = false }: { sheet?: boolean }) {
  const { mutate } = useSWRConfig();
  const refresh = () => void mutate("/bot-profile/versions");
  return (
    <div className="flex flex-col">
      {!sheet && <h2 className="mb-1 text-xl">Характер</h2>}
      <p className="mb-5 text-sm text-steel">
        Тон, приветствие и правила. После сохранения бот сразу отвечает по-новому.
      </p>
      <ProfileForm onSaved={refresh} />
      <div className="mt-8 border-t border-line pt-5 pb-5">
        <h2 className="text-lg">Автопроверка</h2>
        <p className="mt-1 mb-4 text-sm text-steel">
          Мы зададим боту вопросы по вашему каталогу и проверим ответы.
        </p>
        <Autotest />
      </div>
      <Fold title="Начать с заготовки для сферы">
        <NichePreset onApplied={refresh} />
      </Fold>
      <Fold title="Прошлые версии">
        <Versions />
      </Fold>
    </div>
  );
}

export function BotView() {
  const { shop } = useSession();
  const [sheet, setSheet] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <Page className="max-w-7xl">
      <PageHeader title="Бот и песочница">
        <span className="max-lg:hidden">
          Проверьте, как бот отвечает покупателям, и поправьте его характер.
        </span>
      </PageHeader>
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_24rem] xl:grid-cols-[minmax(0,1fr)_27rem] xl:gap-8">
        <section
          aria-label="Песочница"
          className="-mx-2 h-[calc(100dvh-17rem)] min-h-[24rem] overflow-hidden panel sm:mx-0 lg:sticky lg:top-6 lg:h-[calc(100dvh-12rem)] lg:min-h-[34rem]"
        >
          <SandboxChat
            stage
            niche={shop?.niche}
            extra={
              <Button
                ref={opener}
                variant="secondary"
                className="lg:hidden"
                onClick={() => setSheet(true)}
              >
                <SlidersHorizontal aria-hidden />
                Настроить бота
              </Button>
            }
          />
        </section>
        <aside aria-label="Настройки бота" className="hidden min-w-0 panel p-6 lg:block">
          <BotSettings />
        </aside>
      </div>
      {sheet && (
        <Modal
          title="Характер бота"
          onClose={() => {
            setSheet(false);
            opener.current?.focus();
          }}
        >
          <BotSettings sheet />
        </Modal>
      )}
    </Page>
  );
}
