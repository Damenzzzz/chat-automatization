"use client";

import { Check, ChevronDown, Globe } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { BOT_TITLES, useBotState } from "@/components/shell/bot-state";
import { useSession } from "@/components/shell/session";
import { Button, buttonVariants } from "@/components/ui/button";
import { LoadError } from "@/components/ui/page";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

import { botParts, nextPart, type Part, type PartState, type PartTarget } from "./bot-build";

const OWNER_ONLY = ["/channels", "/balance"];
const STATE_NAMES: Record<PartState, string> = {
  ready: "готово",
  attention: "нужно внимание",
  missing: "не готово",
};

export type BoardPlace = Extract<PartTarget, { open: string }>["open"];

function allowed(target: PartTarget, isOwner: boolean) {
  return isOwner || !("href" in target) || !OWNER_ONLY.includes(target.href);
}

function Marker({ state }: { state: PartState }) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative z-10 grid size-7 shrink-0 place-items-center rounded-full text-sm font-bold",
        state === "ready" && "bg-sky",
        state === "attention" && "bg-sun",
        state === "missing" && "border-2 border-dashed border-control bg-paper",
      )}
    >
      {state === "ready" && <Check className="size-4" strokeWidth={3} />}
      {state === "attention" && "!"}
    </span>
  );
}

function PartItem({
  part,
  last,
  isOwner,
  onOpen,
}: {
  part: Part;
  last: boolean;
  isOwner: boolean;
  onOpen: (place: BoardPlace) => void;
}) {
  const body = (
    <>
      <Marker state={part.state} />
      <span className="min-w-0">
        <span className="block font-semibold">
          {part.title}
          <span className="sr-only">, {STATE_NAMES[part.state]}</span>
        </span>
        <span className="mt-0.5 block text-sm break-words text-steel">{part.text}</span>
      </span>
    </>
  );
  const box = "flex w-full gap-3 rounded-lg p-2 text-left lg:h-full lg:flex-col lg:gap-2.5 lg:pr-4";
  return (
    <li className="relative">
      {!last && (
        <span
          aria-hidden
          className={cn(
            "absolute top-9 bottom-[-0.5rem] left-[1.3125rem] border-l-2 lg:top-[1.3125rem] lg:right-[-0.5rem] lg:bottom-auto lg:left-9 lg:border-t-2 lg:border-l-0",
            part.state === "ready" ? "border-sky" : "border-dashed border-control",
          )}
        />
      )}
      {!allowed(part.target, isOwner) ? (
        <div className={box}>{body}</div>
      ) : "href" in part.target ? (
        <Link href={part.target.href} className={cn(box, "hover:bg-mist")}>
          {body}
        </Link>
      ) : (
        <button
          type="button"
          className={cn(box, "hover:bg-mist")}
          onClick={() => "open" in part.target && onOpen(part.target.open)}
        >
          {body}
        </button>
      )}
    </li>
  );
}

/** Из чего собран бот: пять частей по порядку и одно следующее дело. */
export function BotBoard({ onOpen }: { onOpen: (place: BoardPlace) => void }) {
  const { isOwner } = useSession();
  const { data, error, mutate } = useBotState();
  const [expanded, setExpanded] = useState(false);

  if (!data) {
    return (
      <section aria-label="Состояние бота" className="panel p-5 sm:p-6">
        {error ? (
          <LoadError error={error} retry={() => void mutate()} />
        ) : (
          <div role="status" className="flex flex-col gap-3 lg:min-h-36">
            <span className="sr-only">Проверяем, из чего собран бот</span>
            <Skeleton className="h-7 w-48" />
            <Skeleton className="h-5 w-full max-w-md" />
          </div>
        )}
      </section>
    );
  }

  const parts = botParts(data);
  const next = nextPart(parts);
  const ready = parts.filter((part) => part.state === "ready").length;
  const target = next?.target;
  return (
    <section aria-labelledby="bot-board-title" className="panel p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="max-w-2xl min-w-0">
          <h2 id="bot-board-title" className="text-2xl">
            {BOT_TITLES[data.status]}
          </h2>
          <p className="mt-1 text-steel">
            {next?.step?.why ?? "Все пять частей на месте. Дальше бот работает сам."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {next?.step &&
            target &&
            allowed(target, isOwner) &&
            ("href" in target ? (
              <Link href={target.href} className={buttonVariants()}>
                {next.step.label}
              </Link>
            ) : (
              <Button onClick={() => onOpen(target.open)}>{next.step.label}</Button>
            ))}
          {isOwner && (
            <Button variant="secondary" onClick={() => onOpen("site")}>
              <Globe aria-hidden />
              Собрать с сайта
            </Button>
          )}
        </div>
      </div>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls="bot-board-parts"
        onClick={() => setExpanded((value) => !value)}
        className="mt-3 -mb-2 flex min-h-11 w-full items-center justify-between gap-3 text-left text-sm font-medium lg:hidden"
      >
        Готово частей: {ready} из {parts.length}
        <ChevronDown
          aria-hidden
          className={cn("size-4 text-steel transition-transform", expanded && "rotate-180")}
        />
      </button>
      <ol
        id="bot-board-parts"
        className={cn(
          "-mx-2 mt-4 grid gap-2 lg:mt-5 lg:-mb-2 lg:grid-cols-5",
          !expanded && "max-lg:hidden",
        )}
      >
        {parts.map((part, index) => (
          <PartItem
            key={part.key}
            part={part}
            last={index === parts.length - 1}
            isOwner={isOwner}
            onOpen={onOpen}
          />
        ))}
      </ol>
    </section>
  );
}
