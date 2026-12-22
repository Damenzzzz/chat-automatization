"use client";

import type { ShopGuest } from "@/components/scene/guests";
import { displayFor } from "@/components/scene/layout";
import { ShopSceneView } from "@/components/scene/shop-scene-view";
import { useShopHour } from "@/components/scene/use-shop-hour";
import { cn } from "@/lib/utils";

export type Stage = { goods: boolean; seller: boolean; guest: boolean };

/** Что стоит в лавке на этом шаге: пустая юрта, товар, продавец, первый покупатель. */
export function stageOf(step: number, uploaded: boolean, connected: boolean): Stage {
  return {
    goods: step >= 3 || (step === 2 && uploaded),
    seller: step >= 4,
    guest: step === 5 && connected,
  };
}

export function stageCaption(step: number, stage: Stage): string {
  if (stage.guest) return "Пришёл первый покупатель. Продавец уже с ним говорит.";
  if (step === 5) return "Подключите канал, и к прилавку подойдёт первый покупатель.";
  if (step === 4) return "Продавец за прилавком. Спросите его о том, что спрашивают у вас.";
  if (step === 3) return "Товар на месте. Осталось научить продавца говорить по-вашему.";
  if (stage.goods) return "Товар лёг на прилавок.";
  if (step === 2) return "Загрузите каталог, и товар ляжет на прилавок.";
  return "Юрта стоит, полки пока пустые.";
}

const FIRST: ShopGuest = {
  id: "first",
  tone: "bot",
  name: "Первый покупатель",
  note: "",
  channel: "канал",
  status: "с ботом",
};

export function SetupScene({
  step,
  stage,
  niche,
  className,
}: {
  step: number;
  stage: Stage;
  niche: string | null | undefined;
  className?: string;
}) {
  const hour = useShopHour() ?? 11;
  const caption = stageCaption(step, stage);
  return (
    <figure className={cn("flex flex-col overflow-hidden rounded-[28px] bg-paper", className)}>
      <ShopSceneView
        guests={stage.guest ? [FIRST] : []}
        hour={hour}
        display={stage.goods ? displayFor(niche) : null}
        seller={stage.seller}
        bubbles={stage.seller ? [{ id: "seller", text: "Сәлеметсіз бе! Чем помочь?" }] : []}
        framing={{ x: 0, y: 0.02, distance: 12.5 }}
        label={`Ваша лавка. ${caption}`}
        className="min-h-0 flex-1 rounded-none"
        fallback={<div className="h-full bg-sky" />}
      />
      <figcaption aria-live="polite" className="px-5 py-3 text-sm font-medium text-ink sm:py-4">
        {caption}
      </figcaption>
    </figure>
  );
}
