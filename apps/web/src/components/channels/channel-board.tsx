import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import type { ChannelState, Tone } from "./channel-state";

const DOT: Record<Tone, string> = {
  ok: "bg-sky",
  paused: "bg-sun",
  waiting: "bg-sun",
  error: "bg-alert",
  off: "border-2 border-control bg-paper",
  soon: "border-2 border-haze bg-paper",
};

const LABEL: Record<Tone, string> = {
  ok: "text-ink",
  paused: "text-ink",
  waiting: "text-ink",
  error: "font-semibold text-alert",
  off: "text-steel",
  soon: "text-steel",
};

export function sectionId(kind: string) {
  return `channel-${kind}`;
}

function reveal(kind: string) {
  const section = document.getElementById(sectionId(kind));
  section?.querySelectorAll("details").forEach((details) => (details.open = true));
}

export function ChannelBoard({ states }: { states: ChannelState[] }) {
  return (
    <ul aria-label="Состояние каналов" className="mb-6 panel px-4 sm:px-6">
      {states.map((state) => (
        <li
          key={state.kind}
          className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 border-b border-line py-3 last:border-b-0 md:grid-cols-[10rem_9rem_minmax(0,1fr)_auto]"
        >
          <p className="flex items-center gap-2.5 font-semibold">
            <span className={cn("size-2.5 shrink-0 rounded-full", DOT[state.tone])} aria-hidden />
            {state.title}
            <span className={cn("font-normal md:hidden", LABEL[state.tone])}>{state.label}</span>
          </p>
          <p className={cn("max-md:hidden", LABEL[state.tone])}>{state.label}</p>
          <p className="text-sm text-steel max-md:col-start-1 max-md:row-start-2 max-md:pl-5">
            {state.hint}
          </p>
          {state.action ? (
            <a
              href={`#${sectionId(state.kind)}`}
              onClick={() => reveal(state.kind)}
              aria-label={`${state.action}: ${state.title}`}
              className={cn(
                buttonVariants({ variant: state.tone === "error" ? "primary" : "secondary" }),
                "max-md:col-start-2 max-md:row-span-2 max-md:row-start-1",
              )}
            >
              {state.action}
            </a>
          ) : (
            <span className="max-md:hidden" />
          )}
        </li>
      ))}
    </ul>
  );
}
