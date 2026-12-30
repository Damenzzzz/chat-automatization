"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import useSWR, { useSWRConfig } from "swr";

import { useSession } from "@/components/shell/session";
import { BusinessForm } from "@/components/shop/business-form";
import { Button } from "@/components/ui/button";
import { confirmLeave } from "@/components/ui/form-footer";
import { FormError, Loading, Page } from "@/components/ui/page";
import { Stepper } from "@/components/ui/stepper";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { plural } from "@/lib/format";

import { SetupScene, stageOf } from "./setup-scene";

const CatalogImport = dynamic(
  () => import("@/components/catalog/catalog-import").then((mod) => mod.CatalogImport),
  { loading: () => <Loading label="Загружаем импорт каталога" /> },
);
const SiteImport = dynamic(
  () => import("@/components/bot/site-import").then((mod) => mod.SiteImport),
  { loading: () => <Loading label="Загружаем чтение сайта" /> },
);
const ProfileForm = dynamic(
  () => import("@/components/bot/profile-form").then((mod) => mod.ProfileForm),
  { loading: () => <Loading label="Загружаем настройки бота" /> },
);
const SandboxChat = dynamic(
  () => import("@/components/bot/sandbox").then((mod) => mod.SandboxChat),
  { loading: () => <Loading label="Загружаем песочницу" /> },
);
const Autotest = dynamic(() => import("@/components/bot/sandbox").then((mod) => mod.Autotest), {
  loading: () => <Loading label="Загружаем автопроверку" />,
});
const ChannelsPanel = dynamic(
  () => import("@/components/channels/channels-panel").then((mod) => mod.ChannelsPanel),
  { loading: () => <Loading label="Загружаем каналы" /> },
);

const STEPS = ["Бизнес", "Товары", "Характер бота", "Песочница", "Каналы"];

const TITLES = [
  {
    title: "Расскажите о магазине",
    text: "Так бот будет представляться покупателям и понимать, что вы продаёте.",
  },
  {
    title: "Загрузите товары",
    text: "ИИ подскажет, что в какой колонке лежит, а вы подтвердите. Позже файл можно загрузить снова: цены и остатки обновятся, а новые товары добавятся.",
  },
  { title: "Как бот разговаривает с покупателями", text: "Тон, приветствие и о чём молчать." },
  {
    title: "Проверьте бота",
    text: "Спросите то, что обычно спрашивают ваши покупатели. Ниже бот может проверить себя сам по вашему каталогу.",
  },
  {
    title: "Подключите каналы",
    text: "Начните с Telegram или сайта, они подключаются за пять минут. Бот начнёт отвечать покупателям после пополнения баланса.",
  },
];

function StepFooter({
  onNext,
  nextLabel = "Продолжить",
  onSkip,
  disabled,
  loading,
  error,
}: {
  onNext: () => void;
  nextLabel?: string;
  onSkip?: () => void;
  disabled?: boolean;
  loading?: boolean;
  error?: unknown;
}) {
  return (
    <div className="mt-8 flex flex-col gap-3 border-t border-line pt-5">
      <FormError error={error} />
      <div className="flex flex-wrap gap-2">
        <Button onClick={onNext} disabled={disabled} loading={loading}>
          {nextLabel}
        </Button>
        {onSkip && (
          <Button variant="ghost" disabled={loading} onClick={onSkip}>
            Пропустить пока
          </Button>
        )}
      </div>
    </div>
  );
}

export function SetupWizard() {
  const router = useRouter();
  const params = useSearchParams();
  const { shop, isOwner } = useSession();
  const { mutate } = useSWRConfig();
  const [finishing, setFinishing] = useState(false);
  const [advancing, setAdvancing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [uploaded, setUploaded] = useState(false);
  const requested = Number(params.get("step"));
  const reached = shop
    ? Math.max(shop.onboarding_step, shop.status === "onboarding" ? 1 : STEPS.length)
    : 1;
  const step = requested >= 1 && requested <= reached ? requested : Math.min(reached, STEPS.length);
  const channels = useSWR(shop && step === 5 ? "/channels" : null, () =>
    unwrap(api.GET("/channels")),
  );

  if (!shop) return <Loading className="px-8" />;

  const connected = (channels.data ?? []).some((channel) => channel.status === "active");
  const stage = stageOf(step, uploaded, connected);
  const left = STEPS.length - step;

  async function go(next: number) {
    setError(null);
    if (isOwner && next > shop!.onboarding_step) {
      setAdvancing(true);
      try {
        const saved = await unwrap(api.PATCH("/shop", { body: { onboarding_step: next } }));
        await mutate("/shop", saved, { revalidate: false });
      } catch (failure) {
        setError(failure);
        setAdvancing(false);
        return;
      }
      setAdvancing(false);
    }
    router.push(`/setup?step=${next}`);
    document.getElementById("content")?.focus();
  }

  async function finish() {
    setFinishing(true);
    setError(null);
    try {
      const saved = await unwrap(api.PATCH("/shop", { body: { onboarding_done: true } }));
      await mutate("/shop", saved, { revalidate: false });
      router.push("/overview");
    } catch (failure) {
      setError(failure);
      setFinishing(false);
    }
  }

  return (
    <Page className="max-w-[78rem]">
      <div className="flex items-center justify-between gap-x-6 text-sm text-steel">
        <p>
          <span className="max-sm:hidden">Настройка магазина, шаг</span>
          <span className="sm:hidden">Шаг</span> {step} из {STEPS.length}.{" "}
          <span className="max-sm:hidden">
            {left > 0
              ? `Осталось ${left} ${plural(left, "шаг", "шага", "шагов")}, всё сохраняется.`
              : "Последний шаг."}
          </span>
        </p>
        <Link
          href="/overview"
          className="inline-flex min-h-11 items-center font-medium text-ink underline underline-offset-2 sm:min-h-9"
        >
          {shop.status === "onboarding" ? "Доделать позже" : "Вернуться в кабинет"}
        </Link>
      </div>
      <div className="mb-4 sm:mt-2 sm:mb-6">
        <Stepper
          steps={STEPS}
          current={step}
          reached={reached}
          onSelect={(next) => {
            if (!confirmLeave()) return;
            setError(null);
            router.push(`/setup?step=${next}`);
            document.getElementById("content")?.focus();
          }}
        />
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:gap-10 xl:grid-cols-[minmax(0,1fr)_26rem]">
        <SetupScene
          step={step}
          stage={stage}
          niche={shop.niche}
          className="h-48 sm:h-64 lg:sticky lg:top-6 lg:order-2 lg:h-[34rem]"
        />
        <div className="min-w-0 lg:order-1">
          <h1 className="text-[2rem] leading-tight sm:text-[2.5rem]">{TITLES[step - 1].title}</h1>
          <p className="mt-2 mb-7 max-w-2xl text-steel">{TITLES[step - 1].text}</p>
          {step === 1 && (
            <>
              <BusinessForm
                shop={shop}
                saveLabel="Сохранить и продолжить"
                onDone={(saved) => {
                  void mutate("/shop", saved, { revalidate: false });
                  void go(2);
                }}
              />
              <div className="mt-3 max-w-2xl empty:hidden">
                <FormError error={error} />
              </div>
              {isOwner && (
                <section className="mt-10 max-w-2xl border-t border-line pt-6">
                  <h2 className="text-xl">Есть сайт? Бот прочитает его сам</h2>
                  <p className="mt-1 mb-4 text-sm text-steel">
                    Возьмём с сайта доставку, оплату, адрес, часы работы и товары с ценами. Вы
                    посмотрите черновик и добавите в бота только нужное.
                  </p>
                  <SiteImport />
                </section>
              )}
            </>
          )}
          {step === 2 && (
            <>
              <CatalogImport onDone={() => setUploaded(true)} />
              <StepFooter
                onNext={() => void go(3)}
                onSkip={uploaded ? undefined : () => void go(3)}
                disabled={!uploaded}
                loading={advancing}
                error={error}
              />
            </>
          )}
          {step === 3 && (
            <div className="max-w-2xl">
              <ProfileForm saveLabel="Сохранить и продолжить" onSaved={() => void go(4)} />
              <div className="mt-3 empty:hidden">
                <FormError error={error} />
              </div>
            </div>
          )}
          {step === 4 && (
            <>
              <SandboxChat niche={shop.niche} />
              <h2 className="mt-10 text-xl">Автопроверка</h2>
              <p className="mt-1 mb-4 text-sm text-steel">
                Мы зададим боту вопросы по вашему каталогу и проверим ответы.
              </p>
              <Autotest />
              <StepFooter onNext={() => void go(5)} loading={advancing} error={error} />
            </>
          )}
          {step === 5 && (
            <>
              <ChannelsPanel />
              <FormError error={error} />
              <div className="mt-8 border-t border-line pt-5">
                <Button loading={finishing} onClick={() => void finish()}>
                  Закончить настройку
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </Page>
  );
}
