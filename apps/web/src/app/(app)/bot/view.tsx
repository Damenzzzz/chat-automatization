"use client";

import { ChevronDown, SlidersHorizontal } from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState, type ReactNode } from "react";
import useSWR, { useSWRConfig } from "swr";

import { BotBoard, type BoardPlace } from "@/components/bot/bot-board";
import { NichePreset } from "@/components/bot/niche-preset";
import { PROFILE_KEY, ProfileForm } from "@/components/bot/profile-form";
import { Autotest, SandboxChat } from "@/components/bot/sandbox";
import { SelfCheck } from "@/components/bot/self-check";
import { BOT_STATE_KEY } from "@/components/shell/bot-state";
import { useSession } from "@/components/shell/session";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { FormError, LoadError, Loading, Page, PageHeader } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { fullDate } from "@/lib/format";

const SiteImport = dynamic(
  () => import("@/components/bot/site-import").then((module) => module.SiteImport),
  { loading: () => <Loading /> },
);

type SettingsPart = Exclude<BoardPlace, "site">;

const VERSIONS_KEY = "/bot-profile/versions";

function Versions() {
  const { mutate: mutateGlobal } = useSWRConfig();
  const { data, error, isLoading, mutate } = useSWR(VERSIONS_KEY, () =>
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
      void mutateGlobal(BOT_STATE_KEY);
    } catch (failure) {
      setRollbackError(failure);
    } finally {
      setBusy(null);
    }
  }

  if (isLoading && !data) return <Loading />;
  if (error && !data) return <LoadError error={error} retry={() => void mutate()} />;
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

function BotSettings({
  sheet = false,
  focus,
}: {
  sheet?: boolean;
  /** Куда перейти: `at` меняется при каждом нажатии, чтобы сработало и повторное. */
  focus: { part: SettingsPart; at: number } | null;
}) {
  const { mutate } = useSWRConfig();
  const profile = useRef<HTMLHeadingElement>(null);
  const check = useRef<HTMLHeadingElement>(null);
  const refresh = () => {
    void mutate(VERSIONS_KEY);
    void mutate(BOT_STATE_KEY);
  };

  useEffect(() => {
    if (!focus) return;
    const heading = (focus.part === "check" ? check : profile).current;
    if (!heading?.checkVisibility?.()) return;
    heading.scrollIntoView({ block: "start" });
    heading.focus({ preventScroll: true });
  }, [focus]);

  return (
    <div className="flex flex-col">
      <h2
        ref={profile}
        tabIndex={-1}
        className={sheet ? "sr-only" : "mb-1 scroll-mt-6 text-xl outline-none"}
      >
        Характер
      </h2>
      <p className="mb-5 text-sm text-steel">
        Тон, приветствие и правила. После сохранения бот сразу отвечает по-новому.
      </p>
      <ProfileForm onSaved={refresh} />
      <div className="mt-8 border-t border-line pt-5 pb-5">
        <h2 ref={check} tabIndex={-1} className="scroll-mt-6 text-lg outline-none">
          Проверка
        </h2>
        <p className="mt-1 mb-4 text-sm text-steel">
          Мы зададим боту вопросы по вашему каталогу и проверим ответы.
        </p>
        <Autotest />
        <SelfCheck />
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
  const { mutate } = useSWRConfig();
  const [sheet, setSheet] = useState(false);
  const [site, setSite] = useState(false);
  const [focus, setFocus] = useState<{ part: SettingsPart; at: number } | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const aside = useRef<HTMLElement>(null);

  function open(place: BoardPlace) {
    if (place === "site") return setSite(true);
    setFocus((current) => ({ part: place, at: (current?.at ?? 0) + 1 }));
    if (!aside.current?.checkVisibility?.()) setSheet(true);
  }

  return (
    <Page className="max-w-7xl">
      <PageHeader title="Сборка бота">
        <span className="max-lg:hidden">
          Из чего он собран, как отвечает и что поправить, чтобы работал без вас.
        </span>
      </PageHeader>
      <div className="mb-6">
        <BotBoard onOpen={open} />
      </div>
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_24rem] xl:grid-cols-[minmax(0,1fr)_27rem] xl:gap-8">
        <section
          aria-label="Песочница"
          className="-mx-2 h-[calc(100dvh-17rem)] min-h-[24rem] overflow-hidden panel sm:mx-0 lg:sticky lg:top-6 lg:h-[calc(100dvh-7rem)] lg:min-h-[34rem]"
        >
          <SandboxChat
            stage
            niche={shop?.niche}
            extra={
              <Button
                ref={opener}
                variant="secondary"
                className="lg:hidden"
                onClick={() => {
                  setFocus(null);
                  setSheet(true);
                }}
              >
                <SlidersHorizontal aria-hidden />
                Настроить бота
              </Button>
            }
          />
        </section>
        <aside
          ref={aside}
          aria-label="Настройки бота"
          className="hidden min-w-0 panel p-6 lg:block"
        >
          <BotSettings focus={focus} />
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
          <BotSettings sheet focus={focus} />
        </Modal>
      )}
      {site && (
        <Modal title="Собрать бота с сайта" onClose={() => setSite(false)} className="sm:max-w-2xl">
          <p className="mb-4 text-sm text-steel">
            Прочитаем сайт магазина и предложим правила, ответы и товары. В бота попадёт только то,
            что вы отметите.
          </p>
          <SiteImport
            onDone={() => {
              for (const key of [PROFILE_KEY, VERSIONS_KEY, BOT_STATE_KEY]) void mutate(key);
            }}
          />
        </Modal>
      )}
    </Page>
  );
}
