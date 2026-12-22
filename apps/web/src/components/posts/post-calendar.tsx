"use client";

import { POST_KIND, POST_STATUS, isoDay } from "@/components/posts/labels";
import type { Schemas } from "@/lib/api/client";
import { clock } from "@/lib/format";
import { cn } from "@/lib/utils";

type Post = Schemas["PostOut"];

const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const dayTitle = new Intl.DateTimeFormat("ru-RU", {
  weekday: "long",
  day: "numeric",
  month: "long",
});

export function StatusBadge({ status }: { status: string }) {
  const tone =
    status === "scheduled" || status === "publishing"
      ? "bg-sky-soft text-ink"
      : status === "failed"
        ? "bg-alert-soft text-alert"
        : status === "published"
          ? "bg-mist text-ink"
          : status === "draft"
            ? "bg-sun-soft text-ink"
            : "bg-haze text-steel";
  return (
    <span className={cn("inline-flex shrink-0 rounded-sm px-2 py-0.5 text-xs font-medium", tone)}>
      {POST_STATUS[status] ?? status}
    </span>
  );
}

function byDay(posts: Post[]): Map<string, Post[]> {
  const map = new Map<string, Post[]>();
  for (const post of posts) {
    if (!post.scheduled_at) continue;
    const key = isoDay(new Date(post.scheduled_at));
    map.set(key, [...(map.get(key) ?? []), post]);
  }
  return map;
}

function PostChip({ post, onOpen }: { post: Post; onOpen: (id: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(post.id)}
      className="flex min-h-11 w-full flex-col gap-1 rounded-md border border-line bg-paper p-2 text-left text-xs hover:border-control sm:min-h-10"
    >
      <span className="flex items-center justify-between gap-2 text-steel">
        <span className="tnum">{post.scheduled_at ? clock(post.scheduled_at) : ""}</span>
        <StatusBadge status={post.status} />
      </span>
      <span className="line-clamp-3 font-medium break-words text-ink">{post.topic}</span>
    </button>
  );
}

export function PostCalendar({
  posts,
  days,
  month,
  onOpen,
}: {
  posts: Post[];
  days: Date[];
  month: number | null;
  onOpen: (id: string) => void;
}) {
  const grouped = byDay(posts);
  const undated = posts.filter((post) => !post.scheduled_at);
  const today = isoDay(new Date());
  const feedDays = days.filter((day) => grouped.has(isoDay(day)));

  return (
    <>
      <div className="panel p-3 max-md:hidden">
        <div className="grid grid-cols-7 gap-2">
          {WEEKDAYS.map((name) => (
            <p key={name} className="px-1 text-xs text-steel">
              {name}
            </p>
          ))}
          {days.map((day) => {
            const key = isoDay(day);
            const items = grouped.get(key) ?? [];
            const outside = month !== null && day.getMonth() !== month;
            return (
              <div
                key={key}
                className={cn(
                  "flex min-h-28 flex-col gap-1.5 rounded-md border border-line p-1.5",
                  outside && "bg-mist",
                  key === today && "border-sky",
                )}
              >
                <p
                  className={cn("px-1 text-xs tnum", outside ? "text-steel" : "text-ink")}
                  aria-label={dayTitle.format(day)}
                >
                  {day.getDate()}
                </p>
                {items.map((post) => (
                  <PostChip key={post.id} post={post} onOpen={onOpen} />
                ))}
              </div>
            );
          })}
        </div>
      </div>

      <ul className="flex flex-col gap-4 md:hidden">
        {feedDays.map((day) => (
          <li key={isoDay(day)}>
            <h3 className="mb-2 text-sm font-medium first-letter:uppercase">
              {dayTitle.format(day)}
            </h3>
            <ul className="flex flex-col gap-2">
              {(grouped.get(isoDay(day)) ?? []).map((post) => (
                <li key={post.id}>
                  <PostChip post={post} onOpen={onOpen} />
                </li>
              ))}
            </ul>
          </li>
        ))}
        {feedDays.length === 0 && undated.length === 0 && (
          <li className="text-sm text-steel">В эти дни постов нет.</li>
        )}
      </ul>

      {undated.length > 0 && (
        <div className="mt-4">
          <h3 className="mb-2 text-sm font-medium">Без даты</h3>
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {undated.map((post) => (
              <li key={post.id}>
                <PostChip post={post} onOpen={onOpen} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

export function kindLabel(kind: string): string {
  return POST_KIND[kind] ?? POST_KIND.other;
}
