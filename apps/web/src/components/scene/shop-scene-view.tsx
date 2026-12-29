"use client";

import { X } from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { cn } from "@/lib/utils";

import { css } from "./daylight";
import type { ShopGuest } from "./guests";
import type { Display, Framing } from "./layout";
import { park, unpark } from "./parking";
import type { ShopScene } from "./shop-scene";

export const TONE_DOT: Record<ShopGuest["tone"], string> = {
  waiting: "bg-sun",
  bot: "bg-sky",
  human: "bg-paper ring-1 ring-control",
  done: "bg-[#7e9b83]",
};

function subscribe(): () => void {
  return () => {};
}

function canDraw(): boolean {
  return "WebGL2RenderingContext" in window;
}

/**
 * Лавка-юрта с покупателями. three.js грузится отдельно; пока его нет, видно небо нужного часа.
 * Без WebGL вместо сцены показывается `fallback`.
 */
export function ShopSceneView({
  guests,
  hour,
  display,
  seller = true,
  framing,
  paused = false,
  label,
  hrefOf,
  bubbles = [],
  fallback,
  onReady,
  onPick,
  className,
}: {
  guests: ShopGuest[];
  hour: number;
  /** `null` — пустые полки. */
  display: Display | null;
  /** Продавец за прилавком. */
  seller?: boolean;
  framing?: Framing;
  /** Сцену закрыли целиком: кадры не нужны. */
  paused?: boolean;
  label: string;
  hrefOf?: (guest: ShopGuest) => string;
  /** Реплики над головами: `id` покупателя или `seller`. */
  bubbles?: { id: string; text: string }[];
  fallback?: ReactNode;
  onReady?: () => void;
  /** Нажатие на покупателя: вместо карточки сцены — своё действие. */
  onPick?: (guest: ShopGuest) => void;
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const labels = useRef(new Map<string, HTMLElement>());
  const scene = useRef<ShopScene | null>(null);
  const latest = useRef({ guests, hour, display, seller, framing, paused, onReady, onPick });
  const [ready, setReady] = useState(false);
  const [broken, setBroken] = useState(false);
  const supported = useSyncExternalStore(subscribe, canDraw, () => true);
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const failed = broken || !supported;

  useEffect(() => {
    latest.current = { guests, hour, display, seller, framing, paused, onReady, onPick };
  });

  useEffect(() => {
    const element = canvas.current;
    if (!element || !canDraw()) return;
    if (unpark(scene)) return () => park(scene);
    const build = new AbortController();
    import("./shop-scene")
      .then(async ({ createShopScene }) => {
        if (build.signal.aborted) return;
        const start = latest.current;
        const created = await createShopScene(
          element,
          {
            hour: start.hour,
            display: start.display,
            seller: start.seller,
            reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
            labels: () => labels.current,
            onHover: (id, x, y) => setHover(id ? { id, x, y } : null),
            onSelect: (id) => {
              const pick = latest.current.onPick;
              if (!pick) return setSelectedId(id);
              const guest = latest.current.guests.find((item) => item.id === id);
              if (guest) pick(guest);
            },
            onLight: (light) => {
              root.current?.style.setProperty("--zenith", css(light.zenith));
              root.current?.style.setProperty("--horizon", css(light.horizon));
            },
          },
          build.signal,
        );
        if (!created) return;
        // Пока сцена собиралась, данные могли прийти новые.
        const now = latest.current;
        if (now.framing) created.setFraming(now.framing);
        if (now.display !== start.display) created.setDisplay(now.display);
        created.setHour(now.hour);
        created.setSeller(now.seller);
        created.setGuests(now.guests);
        created.setPaused(now.paused);
        scene.current = created;
        await created.prepare();
        // Не `build.signal`: ушли и вернулись, пока сцена готовилась, — она та же и её пора показать.
        if (scene.current !== created) return;
        setReady(true);
        latest.current.onReady?.();
      })
      .catch(() => {
        if (!build.signal.aborted) setBroken(true);
      });
    return () => {
      build.abort();
      park(scene);
    };
  }, []);

  useEffect(() => scene.current?.setGuests(guests), [guests]);
  useEffect(() => scene.current?.setHour(hour), [hour]);
  useEffect(() => scene.current?.setSeller(seller), [seller]);
  const shown = useRef(display);
  useEffect(() => {
    if (shown.current === display) return;
    shown.current = display;
    scene.current?.setDisplay(display);
  }, [display]);
  const { x, y, distance, turn } = framing ?? {};
  useEffect(() => {
    if (x !== undefined || y !== undefined || distance !== undefined || turn !== undefined) {
      scene.current?.setFraming({
        ...(x !== undefined && { x }),
        ...(y !== undefined && { y }),
        ...(distance !== undefined && { distance }),
        ...(turn !== undefined && { turn }),
      });
    }
  }, [x, y, distance, turn]);
  useEffect(() => scene.current?.setPaused(paused), [paused, ready]);

  const selected = guests.find((guest) => guest.id === selectedId) ?? null;
  const hovered = hover ? (guests.find((guest) => guest.id === hover.id) ?? null) : null;
  useEffect(() => scene.current?.select(selected?.id ?? null), [selected?.id, ready]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-0.2, 0],
      ArrowRight: [0.2, 0],
      ArrowUp: [0, 0.1],
      ArrowDown: [0, -0.1],
    };
    const move = moves[event.key];
    if (move) {
      event.preventDefault();
      scene.current?.nudge(...move);
    } else if (event.key === "Escape") setSelectedId(null);
  }

  if (failed) return <div className={className}>{fallback}</div>;

  return (
    <div
      ref={root}
      role="group"
      aria-label={label}
      tabIndex={0}
      onKeyDown={onKeyDown}
      className={cn(
        "relative overflow-hidden rounded-[inherit] bg-[linear-gradient(var(--zenith,#14b0d2),var(--horizon,#bdeaf2)_62%,#9dbb86_62%)] outline-offset-[-4px] select-none",
        className,
      )}
    >
      <canvas
        ref={canvas}
        aria-hidden
        className={cn(
          "absolute inset-0 size-full touch-pan-y transition-opacity duration-500",
          ready ? "opacity-100" : "opacity-0",
        )}
      />
      {bubbles.map(({ id, text }) => (
        <p
          key={id}
          ref={(element) => {
            if (element) labels.current.set(id, element);
            return () => void labels.current.delete(id);
          }}
          className="group pointer-events-none invisible absolute top-0 left-0 z-[1] will-change-transform"
        >
          <span
            key={text}
            className={cn(
              "absolute bottom-2 left-0 block w-max max-w-[15rem] -translate-x-6 animate-bubble rounded-[18px] rounded-bl-[4px] px-3.5 py-2 text-sm leading-snug text-ink group-data-[side=end]:right-0 group-data-[side=end]:left-auto group-data-[side=end]:translate-x-6 group-data-[side=end]:rounded-br-[4px] group-data-[side=end]:rounded-bl-[18px]",
              id === "seller" ? "bg-sky" : "bg-paper",
            )}
          >
            {text}
          </span>
        </p>
      ))}
      {hovered && hover && hovered.id !== selected?.id && (
        <p
          className="pointer-events-none absolute top-0 left-0 z-10 max-w-56 rounded-md bg-ink px-3 py-2 text-xs text-paper"
          style={{ transform: `translate(${hover.x + 14}px, ${hover.y + 14}px)` }}
        >
          <span className="block font-semibold">{hovered.name}</span>
          <span className="block text-paper/75">
            {hovered.channel}, {hovered.status}
          </span>
        </p>
      )}
      {selected && (
        <div className="absolute inset-x-3 bottom-3 z-10 flex animate-bubble items-start gap-3 rounded-lg bg-paper p-3 pl-4 text-sm text-ink sm:left-auto sm:w-80">
          <span
            aria-hidden
            className={cn("mt-1.5 size-2.5 shrink-0 rounded-full", TONE_DOT[selected.tone])}
          />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{selected.name}</p>
            <p className="text-xs text-steel">
              {selected.channel}, {selected.status}
            </p>
            {selected.note && <p className="mt-1 line-clamp-2 break-words">{selected.note}</p>}
            {hrefOf && (
              <Link
                href={hrefOf(selected)}
                className="mt-1 inline-flex min-h-11 items-center font-medium text-sky-deep underline underline-offset-2 sm:min-h-9"
              >
                Открыть диалог
              </Link>
            )}
          </div>
          <button
            type="button"
            aria-label="Закрыть карточку"
            onClick={() => setSelectedId(null)}
            className="-mt-1 -mr-1 flex size-9 shrink-0 items-center justify-center rounded-md hover:bg-mist"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
      )}
    </div>
  );
}
