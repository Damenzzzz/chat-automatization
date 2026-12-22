"use client";

import { Bookmark, Heart, MessageCircle, Send } from "lucide-react";

import { cn } from "@/lib/utils";

function Avatar({ name, className }: { name: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-10 shrink-0 items-center justify-center rounded-full bg-sky font-display font-bold text-ink",
        className,
      )}
    >
      {name.trim().charAt(0).toUpperCase() || "S"}
    </span>
  );
}

/** Пост так, как его увидят в Telegram-канале: без картинки — просто текст. */
export function TelegramPreview({
  channel,
  src,
  text,
  time,
}: {
  channel: string;
  src: string | null;
  text: string;
  time: string;
}) {
  return (
    <div className="rounded-[20px] bg-canvas p-3 sm:p-4">
      <div className="mb-3 flex items-center gap-2.5">
        <Avatar name={channel} />
        <p className="min-w-0">
          <span className="block truncate font-semibold">{channel}</span>
          <span className="block text-xs text-steel">канал</span>
        </p>
      </div>
      <div className="max-w-sm overflow-hidden rounded-[16px] rounded-bl-[4px] bg-paper">
        {src && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt="Картинка поста" className="aspect-[4/5] w-full object-cover" />
        )}
        <div className="px-3 pt-2 pb-1.5">
          <p className="text-sm break-words whitespace-pre-line">{text || "Текста пока нет"}</p>
          <p className="mt-1 text-right text-xs text-steel tnum">{time}</p>
        </div>
      </div>
    </div>
  );
}

/** Пост в ленте Instagram: картинка обязательна, подпись под ней. */
export function InstagramPreview({
  account,
  src,
  text,
}: {
  account: string;
  src: string | null;
  text: string;
}) {
  return (
    <div className="max-w-sm overflow-hidden rounded-[20px] border border-line bg-paper">
      <div className="flex items-center gap-2.5 px-3 py-2.5">
        <Avatar name={account} className="size-8 text-sm ring-2 ring-sun ring-offset-2" />
        <span className="truncate text-sm font-semibold">{account}</span>
      </div>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="Картинка поста" className="aspect-[4/5] w-full object-cover" />
      ) : (
        <div className="flex aspect-[4/5] items-center justify-center bg-mist p-6 text-center text-sm text-steel">
          Для Instagram нужна картинка: загрузите фото или сделайте карточку с ценой.
        </div>
      )}
      <div aria-hidden className="flex items-center gap-3.5 px-3 pt-2.5 text-ink">
        <Heart className="size-6" />
        <MessageCircle className="size-6" />
        <Send className="size-6" />
        <Bookmark className="ml-auto size-6" />
      </div>
      <p className="px-3 pt-2 pb-3 text-sm break-words whitespace-pre-line">
        {text || "Текста пока нет"}
      </p>
    </div>
  );
}
