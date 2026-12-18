"use client";

import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { useSWRConfig } from "swr";

import { useSession } from "@/components/shell/session";
import { BusinessForm } from "@/components/shop/business-form";
import { Button } from "@/components/ui/button";
import { FormError, Loading, Page } from "@/components/ui/page";
import { Stepper } from "@/components/ui/stepper";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

const CatalogImport = dynamic(
  () => import("@/components/catalog/catalog-import").then((mod) => mod.CatalogImport),
  { loading: () => <Loading label="Загружаем импорт каталога" /> },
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
    <div className="mt-6 flex flex-col gap-3 border-t border-line pt-5">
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

  if (!shop) return <Loading className="px-8" />;

  const reached = Math.max(shop.onboarding_step, shop.status === "onboarding" ? 1 : STEPS.length);
  const requested = Number(params.get("step"));
  const step = requested >= 1 && requested <= reached ? requested : Math.min(reached, STEPS.length);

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
    <Page>
      <h1 className="text-2xl">Настройка магазина</h1>
      <p className="mt-1.5 mb-5 text-steel">
        Шаг {step} из {STEPS.length}: {STEPS[step - 1].toLowerCase()}. Можно прервать и вернуться,
        всё сохранится.
      </p>
      <Stepper
        steps={STEPS}
        current={step}
        reached={reached}
        onSelect={(next) => {
          setError(null);
          router.push(`/setup?step=${next}`);
          document.getElementById("content")?.focus();
        }}
      />
      <div className="mt-8">
        {step === 1 && (
          <BusinessForm
            shop={shop}
            saveLabel="Сохранить и продолжить"
            onDone={(saved) => {
              void mutate("/shop", saved, { revalidate: false });
              void go(2);
            }}
          />
        )}
        {step === 2 && (
          <>
            <h2 className="text-lg">Загрузите товары</h2>
            <p className="mt-1 mb-5 max-w-2xl text-sm text-steel">
              ИИ подскажет, что в какой колонке лежит, а вы подтвердите. Позже файл можно загрузить
              снова: цены и остатки обновятся, а новые товары добавятся.
            </p>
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
            <h2 className="mb-5 text-lg">Как бот разговаривает с покупателями</h2>
            <ProfileForm saveLabel="Сохранить и продолжить" onSaved={() => void go(4)} />
            <div className="mt-3 empty:hidden">
              <FormError error={error} />
            </div>
          </div>
        )}
        {step === 4 && (
          <>
            <div className="grid gap-8 lg:grid-cols-2">
              <div>
                <h2 className="text-lg">Поговорите с ботом</h2>
                <p className="mt-1 mb-4 text-sm text-steel">
                  Спросите то, что обычно спрашивают ваши покупатели.
                </p>
                <SandboxChat />
              </div>
              <div>
                <h2 className="text-lg">Автопроверка</h2>
                <p className="mt-1 mb-4 text-sm text-steel">
                  Мы зададим боту вопросы по вашему каталогу и проверим ответы.
                </p>
                <Autotest />
              </div>
            </div>
            <StepFooter onNext={() => void go(5)} loading={advancing} error={error} />
          </>
        )}
        {step === 5 && (
          <>
            <h2 className="mb-2 text-lg">Подключите каналы</h2>
            <p className="mb-4 max-w-2xl text-sm text-steel">
              Начните с Telegram или сайта, они подключаются за пять минут. Бот начнёт отвечать
              покупателям после пополнения баланса.
            </p>
            <ChannelsPanel />
            <FormError error={error} />
            <div className="border-t border-line pt-5">
              <Button loading={finishing} onClick={() => void finish()}>
                Закончить настройку
              </Button>
            </div>
          </>
        )}
      </div>
    </Page>
  );
}
