"use client";

import { ChevronLeft, ChevronRight, Plus, Sparkles } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import useSWR from "swr";

import { ChannelPanel } from "@/components/posts/channel-panel";
import { NewPostModal, PlanModal } from "@/components/posts/create-modals";
import { addDays, gridDays, isoDay, nextOccasion } from "@/components/posts/labels";
import { PostCalendar } from "@/components/posts/post-calendar";
import { PostEditor } from "@/components/posts/post-editor";
import { useSession } from "@/components/shell/session";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Empty, LoadError, Loading, Page, PageHeader } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { cn } from "@/lib/utils";

type Mode = "week" | "month";

const monthTitle = new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric" });
const dayShort = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short" });
const dayLong = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long" });

export function PostsView() {
  const router = useRouter();
  const params = useSearchParams();
  const { isOwner } = useSession();
  const selectedId = params.get("id");

  const [mode, setMode] = useState<Mode>("week");
  const [anchor, setAnchor] = useState(() => new Date());
  const [dialog, setDialog] = useState<"plan" | "new" | null>(null);
  const [planned, setPlanned] = useState<number | null>(null);

  const days = gridDays(anchor, mode);
  const start = isoDay(days[0]);
  const end = isoDay(days[days.length - 1]);
  const key = `/posts?start=${start}&end=${end}`;
  const { data, error, isLoading, mutate } = useSWR(selectedId ? null : key, () =>
    unwrap(api.GET("/posts", { params: { query: { start, end } } })),
  );

  function shift(direction: 1 | -1) {
    setAnchor((current) =>
      mode === "week"
        ? addDays(current, 7 * direction)
        : new Date(current.getFullYear(), current.getMonth() + direction, 1),
    );
  }

  function open(id: string) {
    router.push(`/posts?id=${id}`);
  }

  const occasion = nextOccasion(new Date());
  const items = data?.items ?? [];
  const counts = (
    [
      ["Идеи без текста", items.filter((p) => p.status === "idea").length],
      ["Черновики", items.filter((p) => p.status === "draft").length],
      ["Запланированы", items.filter((p) => p.status === "scheduled").length],
      ["Вышли", items.filter((p) => p.status === "published").length],
      ["Не вышли", items.filter((p) => p.status === "failed").length],
    ] as const
  ).filter(([, count]) => count > 0);

  const title =
    mode === "month"
      ? monthTitle.format(anchor)
      : `${dayShort.format(days[0])} — ${dayShort.format(days[6])}`;

  return (
    <Page className="max-w-[100rem]">
      <PageHeader
        title="Посты"
        actions={
          !selectedId && isOwner ? (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => setDialog("plan")}>
                <Sparkles aria-hidden />
                Составить план
              </Button>
              <Button variant="secondary" onClick={() => setDialog("new")}>
                <Plus aria-hidden />
                Новый пост
              </Button>
            </div>
          ) : undefined
        }
      >
        План публикаций для Telegram-канала и Instagram из вашего каталога.
      </PageHeader>

      {selectedId ? (
        <PostEditor
          key={selectedId}
          postId={selectedId}
          isOwner={isOwner}
          onBack={() => router.push("/posts")}
          onChanged={() => void mutate()}
        />
      ) : (
        <>
          <ChannelPanel isOwner={isOwner} />
          {planned !== null && (
            <Notice kind="success" className="mb-4">
              Добавили идей в план: {planned}. Откройте пост, чтобы написать текст.
            </Notice>
          )}
          {occasion && isOwner && (
            <p className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
              <span>
                Скоро повод: <span className="font-semibold">{occasion.title}</span>,{" "}
                {dayLong.format(occasion.date)}.
              </span>
              <button
                type="button"
                onClick={() => setDialog("plan")}
                className="min-h-11 rounded-md px-2 font-semibold text-sky-deep underline underline-offset-2 hover:bg-haze sm:min-h-8"
              >
                Добавить в план
              </button>
            </p>
          )}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              <h2 className="mr-2 min-w-0 basis-full text-2xl first-letter:uppercase sm:basis-auto sm:text-[2rem] sm:leading-10">
                {title}
              </h2>
              <Button
                variant="ghost"
                className="w-11 shrink-0 px-0"
                aria-label="Назад"
                onClick={() => shift(-1)}
              >
                <ChevronLeft aria-hidden />
              </Button>
              <Button
                variant="ghost"
                className="w-11 shrink-0 px-0"
                aria-label="Вперёд"
                onClick={() => shift(1)}
              >
                <ChevronRight aria-hidden />
              </Button>
              <Button variant="ghost" className="shrink-0" onClick={() => setAnchor(new Date())}>
                Сегодня
              </Button>
            </div>
            <div className="flex rounded-md bg-paper p-1" role="group" aria-label="Вид">
              {(["week", "month"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={mode === value}
                  onClick={() => setMode(value)}
                  className={cn(
                    "min-h-11 rounded-[8px] px-3 text-sm font-medium sm:min-h-8",
                    mode === value ? "bg-ink text-paper" : "hover:bg-haze",
                  )}
                >
                  {value === "week" ? "Неделя" : "Месяц"}
                </button>
              ))}
            </div>
          </div>
          {data && data.items.length > 0 && (
            <p className="mb-4 flex flex-wrap gap-x-5 gap-y-1 text-sm text-steel">
              {counts.map(([label, count]) => (
                <span key={label}>
                  {label}: <span className="font-semibold text-ink tnum">{count}</span>
                </span>
              ))}
            </p>
          )}

          {isLoading && !data && <Loading />}
          {error ? <LoadError error={error} retry={() => void mutate()} /> : null}
          {data && data.items.length === 0 ? (
            <Empty
              title="В эти дни постов нет"
              action={
                isOwner ? (
                  <Button onClick={() => setDialog("plan")}>
                    <Sparkles aria-hidden />
                    Составить план
                  </Button>
                ) : undefined
              }
            >
              Помощник предложит темы по товарам, частым вопросам и праздникам.
            </Empty>
          ) : null}
          {data && data.items.length > 0 && (
            <PostCalendar
              posts={data.items}
              days={days}
              month={mode === "month" ? anchor.getMonth() : null}
              onOpen={open}
            />
          )}
        </>
      )}

      {dialog === "plan" && (
        <PlanModal
          onClose={() => setDialog(null)}
          onDone={(posts) => {
            setDialog(null);
            setPlanned(posts.length);
            void mutate();
          }}
        />
      )}
      {dialog === "new" && (
        <NewPostModal
          onClose={() => setDialog(null)}
          onDone={(post) => {
            setDialog(null);
            open(post.id);
          }}
        />
      )}
    </Page>
  );
}
