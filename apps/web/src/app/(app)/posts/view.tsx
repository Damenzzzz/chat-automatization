"use client";

import { ChevronLeft, ChevronRight, Plus, Sparkles } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import useSWR from "swr";

import { ChannelPanel } from "@/components/posts/channel-panel";
import { NewPostModal, PlanModal } from "@/components/posts/create-modals";
import { addDays, gridDays, isoDay } from "@/components/posts/labels";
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
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                className="w-11 px-0"
                aria-label="Назад"
                onClick={() => shift(-1)}
              >
                <ChevronLeft aria-hidden />
              </Button>
              <h2 className="min-w-0 text-lg first-letter:uppercase">{title}</h2>
              <Button
                variant="ghost"
                className="w-11 px-0"
                aria-label="Вперёд"
                onClick={() => shift(1)}
              >
                <ChevronRight aria-hidden />
              </Button>
              <Button variant="ghost" onClick={() => setAnchor(new Date())}>
                Сегодня
              </Button>
            </div>
            <div className="flex gap-1 rounded-md border border-line p-1" role="group">
              {(["week", "month"] as const).map((value) => (
                <Button
                  key={value}
                  variant="ghost"
                  aria-pressed={mode === value}
                  className={cn(mode === value && "bg-haze")}
                  onClick={() => setMode(value)}
                >
                  {value === "week" ? "Неделя" : "Месяц"}
                </Button>
              ))}
            </div>
          </div>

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
