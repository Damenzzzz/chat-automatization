"use client";

import { ImageOff, ReceiptText } from "lucide-react";
import { useState } from "react";

import type { Schemas } from "@/lib/api/client";

type Photo = Schemas["PhotoOut"];

const PROBLEMS = {
  expired: "Фото удалено: срок хранения вышел",
  failed: "Фото не загрузилось из канала",
};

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
          width={photo.width ?? undefined}
          height={photo.height ?? undefined}
          loading="lazy"
          onError={() => setBroken(true)}
          className="h-auto max-h-80 w-auto max-w-full rounded-lg"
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
