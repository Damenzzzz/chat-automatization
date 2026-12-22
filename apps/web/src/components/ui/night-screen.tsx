import Link from "next/link";
import type { ReactNode } from "react";

import { Wordmark } from "@/components/shell/wordmark";

const STARS = [
  [40, 30, 1.6],
  [96, 64, 1.1],
  [150, 22, 1.3],
  [222, 52, 1],
  [268, 18, 1.5],
  [330, 70, 1.1],
  [372, 34, 1.3],
  [18, 92, 1],
  [190, 96, 1.2],
];

/** Юрта ночью: лампа в двери горит, вокруг степь. Рисунок без three.js, чтобы открываться всегда. */
export function NightYurt({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 400 300" overflow="visible" aria-hidden className={className}>
      {STARS.map(([x, y, r]) => (
        <circle key={`${x}-${y}`} cx={x} cy={y} r={r} fill="#fff" opacity="0.8" />
      ))}
      <circle cx="318" cy="58" r="20" fill="#f4eedb" />
      <path d="M-2000 206 H0 Q120 186 230 200 T400 192 H2400 V900 H-2000 Z" fill="#1b2a6b" />
      <path d="M-2000 246 H0 Q140 226 260 238 T400 232 H2400 V900 H-2000 Z" fill="#24356a" />
      <ellipse cx="200" cy="232" rx="104" ry="12" fill="#121c50" />
      <rect x="112" y="150" width="176" height="82" rx="6" fill="#cfc8de" />
      <path d="M104 154 Q200 72 296 154 Z" fill="#e4dfee" />
      <path d="M104 154 Q200 72 296 154" fill="none" stroke="#b5283c" strokeWidth="3" />
      <path d="M176 96 Q200 84 224 96" fill="none" stroke="#9a6a3c" strokeWidth="6" />
      <rect x="110" y="150" width="180" height="14" fill="#b5283c" />
      {[0, 1, 2, 3, 4, 5, 6, 7].map((index) => (
        <circle key={index} cx={124 + index * 22} cy="157" r="3" fill="#ffc629" />
      ))}
      <rect x="182" y="176" width="36" height="56" rx="4" fill="#ffc629" />
      <rect
        x="182"
        y="176"
        width="36"
        height="56"
        rx="4"
        fill="none"
        stroke="#9a6a3c"
        strokeWidth="3"
      />
      <path d="M187 232 L170 252 H230 L213 232 Z" fill="#ffc629" opacity="0.28" />
    </svg>
  );
}

/** Экран, когда открыть страницу не удалось: что случилось и что сделать. */
export function NightScreen({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action: ReactNode;
}) {
  return (
    <main className="on-ink relative grid min-h-svh overflow-hidden bg-night text-paper lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <div className="relative z-[1] flex flex-col px-5 py-6 sm:px-10 sm:py-10">
        <Link href="/" aria-label="Satushy, на главную" className="self-start">
          <Wordmark tone="paper" />
        </Link>
        <div className="my-auto max-w-md py-10">
          <h1 className="text-[2rem] leading-tight sm:text-[3.25rem]">{title}</h1>
          <div className="mt-3 mb-7 text-lg text-paper/80">{children}</div>
          {action}
        </div>
      </div>
      <NightYurt className="w-full self-end max-lg:-mt-10 max-lg:max-h-72 lg:max-h-[80svh]" />
    </main>
  );
}
