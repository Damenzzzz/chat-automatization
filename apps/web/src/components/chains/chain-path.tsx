import Link from "next/link";
import type { CSSProperties } from "react";

import { cn } from "@/lib/utils";

import { fixLabel, gapOf, ownerSteps, type Chain, type Settings } from "./catalog";

const DRAW_STEP_MS = 140;

type Node = { text: string; owner: boolean };

function Segment({ on, draw, index }: { on: boolean; draw: boolean; index: number }) {
  return (
    <span
      aria-hidden
      data-line={on ? "on" : "off"}
      style={{ "--draw-delay": `${index * DRAW_STEP_MS}ms` } as CSSProperties}
      className={cn(
        "block w-0.5 flex-1 rounded-full sm:h-0.5 sm:w-auto",
        on ? "bg-sky-deep" : "bg-haze",
        draw && on && "animate-draw",
      )}
    />
  );
}

function Dot({ first, owner, on }: { first: boolean; owner: boolean; on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative z-[1] shrink-0 rounded-full",
        first ? "size-3.5" : "size-3",
        owner
          ? "border-2 border-ink bg-sun"
          : on
            ? "bg-sky-deep"
            : "border-2 border-control bg-paper",
      )}
    />
  );
}

function Fix({
  gap,
  className,
}: {
  gap: NonNullable<ReturnType<typeof gapOf>>;
  className?: string;
}) {
  return (
    <Link
      href={gap.missing.href}
      className={cn("text-sm font-medium text-sky-deep underline underline-offset-4", className)}
    >
      {fixLabel(gap.missing.code)}
    </Link>
  );
}

/**
 * Путь цепочки: событие и шаги на одной линии. Линия у включённой цепочки — небо, у выключенной —
 * дымка; там, где не хватает канала или записи, она обрывается и стоит ссылка, как это исправить.
 */
export function ChainPath({
  chain,
  settings,
  draw,
}: {
  chain: Chain;
  settings?: Settings;
  draw: boolean;
}) {
  const owner = ownerSteps(chain, settings);
  const gap = gapOf(chain);
  const nodes: Node[] = [
    { text: chain.title, owner: false },
    ...chain.then.map((text, index) => ({ text, owner: owner.has(index) })),
  ];
  const brokenAfter = gap ? gap.at : null;

  return (
    <ol className="flex min-w-0 flex-col sm:flex-row" aria-label={`Цепочка «${chain.title}»`}>
      {nodes.map((node, index) => {
        const first = index === 0;
        const last = index === nodes.length - 1;
        const reached = brokenAfter === null || index <= brokenAfter;
        const lineOn = chain.enabled && reached && (brokenAfter === null || index < brokenAfter);
        const breakHere = brokenAfter === index && !last;
        return (
          <li key={index} className="flex min-w-0 gap-3 sm:flex-[1_1_0] sm:flex-col sm:gap-2.5">
            <div className="flex w-3.5 shrink-0 flex-col items-center sm:h-3.5 sm:w-auto sm:flex-row">
              <Dot first={first} owner={node.owner} on={chain.enabled && reached} />
              {!last && !breakHere && <Segment on={lineOn} draw={draw} index={index} />}
              {breakHere && gap && (
                <>
                  <span
                    aria-hidden
                    className={cn(
                      "block h-3 w-0.5 rounded-full sm:h-0.5 sm:w-3",
                      chain.enabled ? "bg-sky-deep" : "bg-haze",
                    )}
                  />
                  <Fix gap={gap} className="ml-2 whitespace-nowrap max-sm:hidden" />
                </>
              )}
            </div>
            <div className={cn("min-w-0 pb-4 sm:pr-4 sm:pb-0", last && "pb-0")}>
              {first ? (
                <>
                  <h3 className="text-base leading-snug break-words">{node.text}</h3>
                  <p className="mt-0.5 text-sm break-words text-steel">{chain.when}</p>
                </>
              ) : (
                <p className="text-sm break-words text-ink">
                  {node.text}
                  {node.owner && (
                    <span className="mt-1 flex w-fit rounded-sm bg-sun-soft px-1.5 text-xs font-medium">
                      решаете вы
                    </span>
                  )}
                </p>
              )}
              {breakHere && gap && (
                <p className="mt-1.5 text-sm break-words text-steel">
                  {gap.missing.text}. <Fix gap={gap} className="sm:hidden" />
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
