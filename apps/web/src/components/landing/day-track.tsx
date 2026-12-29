"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { FestiveLayer } from "@/components/festive/festive-shell";
import { isDark } from "@/components/scene/daylight";
import type { ShopGuest } from "@/components/scene/guests";
import type { Framing } from "@/components/scene/layout";
import { ShopSceneView } from "@/components/scene/shop-scene-view";
import { buttonVariants } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { StillYurt } from "@/components/ui/yurt";
import { cn } from "@/lib/utils";

import {
  HERO,
  HERO_PAIRS,
  phaseAt,
  skyCss,
  SPHERES,
  STEPS,
  textTone,
  toyPhase,
  TOY_HOUR,
  tidy,
  type Bubble,
  type Sphere,
  type Step,
} from "./day";
import { setDayLook } from "./day-look";
import { LiveChat } from "./live-chat";

const WIDE: Framing = { x: 0.3, y: 0.09, distance: 17 };
const NARROW: Framing = { x: 0.06, y: 0.3, distance: 31 };
const TOY_WIDE = 15;
const TOY_NARROW = 26;
/** Камера обходит юрту: у каждого отрезка дня свой поворот. */
const TURNS = [0, 0.26, -0.24, 0.3, 0.06, 0.24, -0.02, 0];
/** На телефоне поворот меньше: иначе покупатель уходит за край. */
const NARROW_TURN = 0.3;
const PAIR_MS = 7000;
const ANSWER_MS = 1800;

function subscribeWidth(update: () => void) {
  const query = window.matchMedia("(min-width: 1024px)");
  query.addEventListener("change", update);
  return () => query.removeEventListener("change", update);
}

function useWide(): boolean {
  return useSyncExternalStore(
    subscribeWidth,
    () => window.matchMedia("(min-width: 1024px)").matches,
    () => true,
  );
}

function calm(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Реплики первого экрана: пара «вопрос — ответ» сменяется редко и по одной. */
function useHeroBubbles(active: boolean): Bubble[] {
  const [pair, setPair] = useState(0);
  const [answered, setAnswered] = useState(true);
  useEffect(() => {
    if (!active || calm()) return;
    let answer = 0;
    const timer = window.setInterval(() => {
      setPair((value) => (value + 1) % HERO_PAIRS.length);
      setAnswered(false);
      answer = window.setTimeout(() => setAnswered(true), ANSWER_MS);
    }, PAIR_MS);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(answer);
    };
  }, [active]);
  const current = HERO_PAIRS[pair];
  return [
    { id: current.guest, text: current.ask },
    ...(answered ? [{ id: "seller", text: current.answer }] : []),
  ];
}

function StepText({ step, first }: { step: Step; first: boolean }) {
  const ink = textTone(step.hour) === "ink";
  return (
    <section
      data-phase
      data-stop
      data-hour={step.hour}
      aria-labelledby={`step-${step.id}`}
      className="pointer-events-none relative flex min-h-svh px-5 pt-24 pb-16 sm:px-10 lg:items-center lg:py-24"
    >
      <div className={cn("max-w-[30rem]", ink ? "text-ink" : "on-ink text-paper")}>
        {first && (
          <h2 id="day-title" className="sr-only">
            Один день магазина с Satushy
          </h2>
        )}
        <p className="flex flex-wrap items-baseline gap-x-4">
          <time
            data-flow-clock
            className="display text-[4.5rem] leading-none font-extrabold tnum sm:text-[6.5rem]"
          >
            {step.clock}
          </time>
          <span className="text-lg font-semibold">{step.channel}</span>
        </p>
        <h3
          id={`step-${step.id}`}
          className="mt-4 text-[1.75rem] leading-[1.1] font-extrabold sm:text-[2.25rem]"
        >
          {step.title}
        </h3>
        <p className="mt-3 text-lg font-medium">{step.text}</p>
        {step.list && (
          <ul className="mt-6 text-lg font-semibold max-lg:rounded-lg max-lg:bg-paper max-lg:px-4 max-lg:text-ink">
            {step.list.map((item) => (
              <li
                key={item}
                className={cn(
                  "border-t py-2.5 max-lg:border-line max-lg:first:border-t-0",
                  ink ? "border-ink/25" : "border-paper/30",
                )}
              >
                {item}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function SphereButton({
  sphere,
  chosen,
  onChoose,
}: {
  sphere: Sphere;
  chosen: boolean;
  onChoose: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={chosen}
      onClick={onChoose}
      className={cn(
        "min-h-11 plush rounded-full border px-4 text-[0.9375rem] font-semibold sm:min-h-10",
        chosen
          ? "border-ink bg-ink text-paper"
          : "border-transparent bg-paper text-ink hover:bg-mist",
      )}
    >
      {sphere.label}
    </button>
  );
}

/**
 * Сутки лавки: сцена прилипает к экрану, прокрутка меняет час и покупателей, текст идёт рядом.
 * Отрезки с `data-phase` — первый экран, шаги дня и выбор сферы, по порядку.
 */
export function DayTrack({ standalone, demo }: { standalone: boolean; demo: ReactNode }) {
  const track = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState(0);
  const [covered, setCovered] = useState(false);
  const [sphere, setSphere] = useState(SPHERES[0]);
  const [asking, setAsking] = useState<string | null>(null);
  const wide = useWide();
  const toy = phase === STEPS.length + 1;
  const current = phase === 0 ? HERO : toy ? toyPhase(sphere) : STEPS[phase - 1];
  const heroBubbles = useHeroBubbles(phase === 0);

  useEffect(() => {
    const root = track.current;
    if (!root) return;
    const parts = [...root.querySelectorAll<HTMLElement>("[data-phase]")];
    let frame = 0;
    const measure = () => {
      frame = 0;
      const line = window.innerHeight * 0.55;
      const next = phaseAt(
        parts.map((part) => part.getBoundingClientRect().top),
        line,
      );
      const bottom = parts[parts.length - 1].getBoundingClientRect().bottom;
      setPhase(next);
      setCovered(bottom < 2);
      const hour = next === 0 ? HERO.hour : next <= STEPS.length ? STEPS[next - 1].hour : TOY_HOUR;
      setDayLook({
        tone: textTone(hour),
        sheet: bottom < 72,
      });
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  const framing = wide ? WIDE : NARROW;
  const distance = toy ? (wide ? TOY_WIDE : TOY_NARROW) : framing.distance;

  return (
    <div ref={track} id="day" className="flow-day relative scroll-mt-0">
      <div data-flow-scene className="sticky top-0 -mb-[100lvh] h-lvh overflow-hidden">
        <ShopSceneView
          guests={current.guests}
          hour={current.hour}
          display={toy ? sphere.display : "flowers"}
          framing={{ ...framing, distance, turn: TURNS[phase] * (wide ? 1 : NARROW_TURN) }}
          paused={covered}
          bubbles={(phase === 0 ? heroBubbles : current.bubbles).map(tidy)}
          onPick={(guest: ShopGuest) => setAsking(guest.note)}
          label="Лавка-юрта магазина с покупателями. Стрелки поворачивают юрту, нажатие на покупателя открывает чат с его вопросом."
          className="size-full"
          fallback={<StillYurt night={isDark(current.hour)} sky={skyCss(current.hour)} />}
        />
        <FestiveLayer />
        <i data-flow-scene-dim aria-hidden className="stage-dim" />
      </div>

      <section
        data-phase
        data-stop
        data-hour={HERO.hour}
        aria-labelledby="hero-title"
        className="pointer-events-none relative flex min-h-svh flex-col px-5 pt-24 pb-10 sm:px-10 sm:pt-32 lg:justify-center lg:pt-24"
      >
        <div className="max-w-[38rem] text-ink">
          <h1
            id="hero-title"
            className="text-[2.75rem] leading-[0.98] font-extrabold sm:text-[4.5rem] xl:text-[4.75rem]"
          >
            Сатушы, который знает весь каталог
          </h1>
          <p className="mt-5 max-w-[32rem] text-lg leading-snug font-medium sm:text-xl">
            Отвечает покупателям вашего магазина днём и ночью, по-русски и по-казахски. Цены и
            остатки берёт только из вашей таблицы.
          </p>
          <div className="pointer-events-auto mt-7 flex flex-wrap items-start gap-3">
            {standalone ? (
              <>
                <a
                  href="#contact"
                  className={cn(buttonVariants({ variant: "dark" }), "min-h-12 px-6 text-base")}
                >
                  Оставить заявку
                </a>
                <a
                  href="#chat"
                  className={cn(buttonVariants({ variant: "glass" }), "min-h-12 px-6 text-base")}
                >
                  Спросить бота
                </a>
              </>
            ) : (
              <>
                {demo}
                <Link
                  href="/signup"
                  className={cn(buttonVariants({ variant: "glass" }), "min-h-12 px-6 text-base")}
                >
                  Подключить магазин
                </Link>
              </>
            )}
          </div>
          <p className="mt-6 font-semibold">WhatsApp, Instagram, Telegram и чат на сайте</p>
        </div>
      </section>

      {STEPS.map((step, index) => (
        <StepText key={step.id} step={step} first={index === 0} />
      ))}

      <section
        data-phase
        data-stop
        data-hour={TOY_HOUR + 24}
        id="niche"
        aria-labelledby="niche-title"
        className="pointer-events-none relative flex min-h-svh scroll-mt-0 px-5 pt-24 pb-24 sm:px-10 lg:items-center"
      >
        <div className="w-full max-w-[30rem] min-w-0 text-ink">
          <h2
            id="niche-title"
            className="text-[2.25rem] leading-[1.05] font-extrabold sm:text-[3.25rem]"
          >
            Чем вы торгуете?
          </h2>
          <p className="mt-3 text-lg font-medium">
            Выберите сферу: на прилавке появится ваш товар, а покупатели спросят своё. Юрту можно
            повернуть, а товар подбросить нажатием.
          </p>
          {(["goods", "services"] as const).map((kind) => (
            <div
              key={kind}
              role="group"
              aria-labelledby={`niche-${kind}`}
              className="pointer-events-auto mt-5"
            >
              <p id={`niche-${kind}`} className="mb-2 font-semibold">
                {kind === "goods" ? "Товары" : "Услуги"}
              </p>
              <div className="-mx-5 flex items-center gap-2 overflow-x-auto px-5 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
                {SPHERES.filter((item) => item.kind === kind).map((item) => (
                  <SphereButton
                    key={item.id}
                    sphere={item}
                    chosen={item.id === sphere.id}
                    onChoose={() => setSphere(item)}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>

      {asking && (
        <Modal title="Спросите бота" onClose={() => setAsking(null)}>
          <LiveChat
            key={asking}
            ask={asking}
            offline={standalone}
            className="h-[min(30rem,65svh)]"
          />
        </Modal>
      )}
    </div>
  );
}
