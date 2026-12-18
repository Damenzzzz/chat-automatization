"use client";

import { X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";

import { count } from "@/lib/format";
import { cn } from "@/lib/utils";

import type { Bead, Sector } from "./dome-model";
import type { DomeScene } from "./dome-scene";

const DOT: Record<Bead["tone"], string> = {
  waiting: "bg-sun",
  bot: "bg-glow",
  human: "bg-paper",
  done: "bg-teal",
};

function canDraw(): boolean {
  return "WebGL2RenderingContext" in window;
}

function subscribe(): () => void {
  return () => {};
}

export function ShopDome({
  beads,
  sectors,
  label,
  hrefOf,
  className,
}: {
  beads: Bead[];
  sectors: Sector[];
  label: string;
  hrefOf?: (bead: Bead) => string;
  className?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const labels = useRef<(HTMLElement | null)[]>([]);
  const scene = useRef<DomeScene | null>(null);
  const latest = useRef(beads);
  const [ready, setReady] = useState(false);
  const supported = useSyncExternalStore(subscribe, canDraw, () => true);
  const [broken, setBroken] = useState(false);
  const failed = broken || !supported;
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    latest.current = beads;
    scene.current?.setBeads(beads);
  }, [beads]);

  useEffect(() => {
    const element = canvas.current;
    if (!element || !canDraw()) return;
    let cancelled = false;
    let created: DomeScene | null = null;
    import("./dome-scene")
      .then(({ createDomeScene }) => {
        if (cancelled) return;
        created = createDomeScene(element, {
          labels: () => labels.current,
          reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
          onHover: (id, x, y) => setHover(id ? { id, x, y } : null),
          onSelect: (id) => setSelectedId(id),
        });
        scene.current = created;
        created.setBeads(latest.current);
        setReady(true);
      })
      .catch(() => {
        if (!cancelled) setBroken(true);
      });
    return () => {
      cancelled = true;
      created?.dispose();
      scene.current = null;
    };
  }, []);

  const selected = beads.find((bead) => bead.id === selectedId) ?? null;
  const hovered = hover ? (beads.find((bead) => bead.id === hover.id) ?? null) : null;

  useEffect(() => {
    scene.current?.select(selected?.id ?? null);
  }, [selected?.id, ready]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;
    const step = 0.2;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, step],
      ArrowDown: [0, -step],
    };
    const move = moves[event.key];
    if (move) {
      event.preventDefault();
      scene.current?.nudge(move[0], move[1]);
    } else if (event.key === "Escape") {
      setSelectedId(null);
    }
  }

  if (failed) {
    return (
      <ul aria-label={label} className={cn("flex flex-wrap content-center gap-2 p-6", className)}>
        {sectors.map((sector) => (
          <li
            key={sector.key}
            className="rounded-full border border-paper/15 px-3 py-1.5 text-sm text-paper/80"
          >
            {sector.label} <span className="font-semibold text-paper tnum">{sector.count}</span>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div
      role="group"
      aria-label={label}
      tabIndex={0}
      onKeyDown={onKeyDown}
      className={cn(
        "relative overflow-hidden rounded-[inherit] outline-offset-[-3px] select-none",
        className,
      )}
    >
      <canvas
        ref={canvas}
        aria-hidden
        className={cn(
          "absolute inset-0 size-full touch-pan-y transition-opacity duration-700",
          ready ? "opacity-100" : "opacity-0",
        )}
      />
      {sectors.map((sector, index) => (
        <span
          key={sector.key}
          ref={(element) => {
            labels.current[index] = element;
          }}
          className={cn(
            "pointer-events-none absolute top-0 left-0 rounded-full px-2.5 py-1 text-xs whitespace-nowrap backdrop-blur-sm will-change-transform",
            sector.waiting > 0 ? "bg-sun font-semibold text-ink" : "bg-night/70 text-paper/85",
            !ready && "invisible",
          )}
        >
          {sector.label}
          {sector.count > 0 && <span className="ml-1.5 tnum">{count(sector.count)}</span>}
        </span>
      ))}
      {hovered && hover && hovered.id !== selected?.id && (
        <p
          className="pointer-events-none absolute top-0 left-0 z-10 max-w-56 rounded-lg bg-paper px-3 py-2 text-xs text-ink shadow-lg"
          style={{ transform: `translate(${hover.x + 14}px, ${hover.y + 14}px)` }}
        >
          <span className="block font-semibold">{hovered.name}</span>
          <span className="block text-steel">
            {hovered.channel}, {hovered.status}
          </span>
        </p>
      )}
      {selected && (
        <div className="absolute inset-x-3 bottom-3 z-10 flex animate-bubble items-start gap-3 rounded-2xl bg-paper p-3 pl-4 text-sm text-ink shadow-xl sm:left-auto sm:w-80">
          <span
            aria-hidden
            className={cn("mt-1.5 size-2.5 shrink-0 rounded-full", DOT[selected.tone])}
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
