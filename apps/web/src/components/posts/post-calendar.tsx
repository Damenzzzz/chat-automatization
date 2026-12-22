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

/** Цвет по смыслу: черновик ждёт владельца — солнце, запланирован — небо. */
export const STATUS_TONE: Record<string, string> = {
  idea: "bg-canvas text-steel",
  draft: "bg-sun-soft text-ink",
  scheduled: "bg-sky-soft text-ink",
  publishing: "bg-sky-soft text-ink",
  published: "bg-mist text-ink",
  failed: "bg-alert-soft text-alert",
  cancelled: "bg-mist text-steel",
};

export function StatusBadge({ status }: { status: string }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 rounded-sm px-2 py-0.5 text-xs font-medium",
        STATUS_TONE[status] ?? "bg-haze text-steel",
      )}
    >
      {POST_STATUS[status] ?? status}
    </span>
  );
}

export function postImage(post: Post): string | null {
  if (post.image_source === "product") return post.image_url;
  if (post.image_version) return `/api/posts/${post.id}/image?v=${post.image_version}`;
  return null;
}

function byDay(posts: Post[]): Map<string, Post[]> {
  const map = new Map<string, Post[]>();
  for (const post of posts) {
    if (!post.scheduled_at) continue;
    const key = isoDay(new Date(post.scheduled_at));
    map.set(key, [...(map.get(key) ?? []), post]);
  }
  for (const list of map.values()) {
    list.sort((a, b) => (a.scheduled_at ?? "").localeCompare(b.scheduled_at ?? ""));
  }
  return map;
}

function describe(post: Post): string {
  return [
    post.scheduled_at ? clock(post.scheduled_at) : null,
    post.topic,
    POST_STATUS[post.status] ?? post.status,
  ]
    .filter(Boolean)
    .join(", ");
}

/** Пост в плане: картинка, если есть, время, состояние и тема. */
function PostTile({
  post,
  onOpen,
  compact = false,
}: {
  post: Post;
  onOpen: (id: string) => void;
  compact?: boolean;
}) {
  const src = postImage(post);
  return (
    <button
      type="button"
      aria-label={describe(post)}
      onClick={() => onOpen(post.id)}
      className={cn(
        "flex w-full overflow-hidden rounded-[14px] text-left hover:ring-2 hover:ring-control focus-visible:ring-2",
        STATUS_TONE[post.status] ?? "bg-canvas",
        compact ? "min-h-11 flex-row items-stretch" : "flex-col",
      )}
    >
      {src && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt=""
          loading="lazy"
          className={cn(
            "shrink-0 object-cover",
            compact ? "w-16 self-stretch" : "aspect-square w-full",
          )}
        />
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 p-2.5">
        <span className="flex items-center justify-between gap-2 text-xs">
          <span className="font-semibold tnum">
            {post.scheduled_at ? clock(post.scheduled_at) : "без срока"}
          </span>
          <span className="truncate">{POST_STATUS[post.status] ?? post.status}</span>
        </span>
        <span
          className={cn(
            "font-medium break-words text-ink",
            compact ? "line-clamp-2 text-sm" : "line-clamp-3 text-sm",
          )}
        >
          {post.topic}
        </span>
      </span>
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
      <div className="overflow-hidden panel max-md:hidden">
        <div className="grid grid-cols-7">
          {WEEKDAYS.map((name, index) => (
            <p
              key={name}
              className={cn(
                "border-b border-line px-3 pt-3 pb-2 text-xs text-steel",
                index > 0 && "border-l",
              )}
            >
              {name}
            </p>
          ))}
          {days.map((day, index) => {
            const key = isoDay(day);
            const items = grouped.get(key) ?? [];
            const outside = month !== null && day.getMonth() !== month;
            return (
              <div
                key={key}
                className={cn(
                  "flex min-w-0 flex-col gap-2 p-2",
                  month === null ? "min-h-64" : "min-h-32",
                  index % 7 > 0 && "border-l border-line",
                  index >= 7 && "border-t border-line",
                  outside && "bg-canvas/60",
                )}
              >
                <p
                  className="px-1"
                  aria-label={dayTitle.format(day)}
                  aria-current={key === today ? "date" : undefined}
                >
                  <span
                    className={cn(
                      "inline-flex min-w-8 items-center justify-center rounded-md px-1.5 font-display font-bold tnum",
                      month === null ? "h-8 text-xl" : "h-7 text-base",
                      key === today ? "bg-sky text-ink" : outside ? "text-steel" : "text-ink",
                    )}
                  >
                    {day.getDate()}
                  </span>
                </p>
                {items.map((post) => (
                  <PostTile key={post.id} post={post} onOpen={onOpen} compact={month !== null} />
                ))}
              </div>
            );
          })}
        </div>
      </div>

      <ul className="flex flex-col gap-5 md:hidden">
        {feedDays.map((day) => (
          <li key={isoDay(day)}>
            <h3
              className={cn(
                "mb-2 text-base first-letter:uppercase",
                isoDay(day) === today && "text-sky-deep",
              )}
            >
              {dayTitle.format(day)}
            </h3>
            <ul className="flex flex-col gap-2">
              {(grouped.get(isoDay(day)) ?? []).map((post) => (
                <li key={post.id}>
                  <PostTile post={post} onOpen={onOpen} compact />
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
        <section className="mt-6" aria-labelledby="undated-title">
          <h3 id="undated-title" className="mb-1 text-lg">
            Без даты
          </h3>
          <p className="mb-3 text-sm text-steel">Назначьте день, чтобы пост вышел сам.</p>
          <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {undated.map((post) => (
              <li key={post.id}>
                <PostTile post={post} onOpen={onOpen} compact />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export function kindLabel(kind: string): string {
  return POST_KIND[kind] ?? POST_KIND.other;
}
