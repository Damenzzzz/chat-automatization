"use client";

import Link from "next/link";

import { FestiveToggle } from "@/components/festive/festive-shell";
import { Wordmark } from "@/components/shell/wordmark";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { useDayLook } from "./day-look";

/** Шапка прозрачная над небом и белая над листом; цвет текста меняется вместе с часом сцены. */
export function LandingHeader({ standalone }: { standalone: boolean }) {
  const { tone, sheet } = useDayLook();
  const night = tone === "paper" && !sheet;
  const links = [
    ["#day", "Как работает"],
    ["#chat", "Спросить бота"],
    ["#skills", "Возможности"],
    standalone ? ["#team", "Не только боты"] : ["#price", "Оплата"],
  ];
  return (
    <header
      className={cn(
        "fixed inset-x-0 top-0 z-30 transition-colors duration-300",
        sheet ? "bg-paper text-ink" : night ? "on-ink text-paper" : "text-ink",
      )}
    >
      <div className="flex w-full items-center justify-between gap-4 px-5 py-3 sm:px-10">
        <Link href="/" aria-label="Satushy, на главную" className="flex min-h-11 items-center">
          <Wordmark tone={night ? "paper" : "ink"} />
        </Link>
        <nav aria-label="Разделы страницы" className="hidden items-center gap-1 lg:flex">
          {links.map(([href, label]) => (
            <a
              key={href}
              href={href}
              className="flex min-h-10 items-center rounded-md px-3 text-[0.9375rem] font-semibold hover:bg-current/10"
            >
              {label}
            </a>
          ))}
        </nav>
        <div className="flex items-center gap-1 sm:gap-2">
          <FestiveToggle className="text-current hover:bg-current/10" />
          {standalone ? (
            <a href="#contact" className={buttonVariants({ variant: "primary" })}>
              Оставить заявку
            </a>
          ) : (
            <>
              <Link
                href="/login"
                className="flex min-h-11 items-center rounded-md px-3 text-[0.9375rem] font-semibold hover:bg-current/10"
              >
                Войти
              </Link>
              <Link
                href="/signup"
                className={cn(buttonVariants({ variant: "primary" }), "max-sm:hidden")}
              >
                Подключить магазин
              </Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
