"use client";

import { ImageOff, ReceiptText } from "lucide-react";
import { useState } from "react";

import type { Schemas } from "@/lib/api/client";

type Photo = Schemas["PhotoOut"];

const PROBLEMS = {
  expired: "Фото удалено: срок хранения вышел",
  failed: "Фото не загрузилось из канала",
};

const MAX_HEIGHT = 320;

/** Место под фото занято до загрузки: иначе диалог уезжает от последнего сообщения. */
function frame({ width, height }: Photo) {
  if (!width || !height) return undefined;
  return {
    aspectRatio: `${width} / ${height}`,
    width: Math.round(Math.min(width, (MAX_HEIGHT * width) / height)),
  };
}

export function CustomerPhoto({ photo, conversationId }: { photo: Photo; conversationId: string }) {
  const [broken, setBroken] = useState(false);
  if (!photo.id || photo.problem || broken) {
    return (
      <p className="mb-1 flex items-center gap-1.5 text-sm text-steel">
        <ImageOff className="size-4 shrink-0" aria-hidden />
        {photo.problem ? PROBLEMS[photo.problem] : "Фото не открылось"}
      </p>
    );
  }
  const src = `/api/conversations/${conversationId}/photos/${photo.id}`;
  return (
    <figure className="mb-1.5 flex flex-col gap-1.5">
      <a href={src} target="_blank" rel="noreferrer" className="block w-fit rounded-lg">
        {/* eslint-disable-next-line @next/next/no-img-element -- фото отдаёт api по сессии сотрудника */}
        <img
          src={src}
          alt={photo.alt}
          style={frame(photo)}
          onError={() => setBroken(true)}
          className="h-auto max-w-full rounded-lg"
        />
      </a>
      {photo.shot === "receipt" && (
        <figcaption className="flex items-center gap-1.5 text-sm font-medium">
          <ReceiptText className="size-4 shrink-0" aria-hidden />
          Похоже на чек. Бот оплату не подтверждает, проверьте её сами
        </figcaption>
      )}
    </figure>
  );
}
