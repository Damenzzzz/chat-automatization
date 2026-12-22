"use client";

import { ArrowUp } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import type { Schemas } from "@/lib/api/client";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";

type Draft =
  | { from: "customer"; text: string }
  | { from: "bot"; text: string; cards: Schemas["DemoCard"][] }
  | { from: "note"; text: string };

type Bubble = Draft & { id: number };

const GREETING =
  "Сәлеметсіз бе! Это бот магазина «Цветы Пион». Спросите про букет, цену или доставку — на казахском или русском.";

const SUGGESTIONS = [
  "Есть розовые пионы до 35 000?",
  "51 раушан қанша тұрады?",
  "Анама гүл керек, 25 мыңға дейін",
  "Сколько стоит доставка?",
];

type Canned = { text: string; cards: Schemas["DemoCard"][] };

function card(id: string, name: string, price: number, stock: number): Schemas["DemoCard"] {
  return { id, name, sku: null, price, stock, category: null };
}

/** Ответы для лендинга без сервера: тот же демо-магазин, заранее записанные реплики. */
const CANNED: Record<string, Canned> = {
  "Есть розовые пионы до 35 000?": {
    text: "Да, есть букет «Розовое утро»: 15 розовых пионов за 32 000 ₸, в наличии 4 букета. Оформить доставку?",
    cards: [card("canned-1", "Розовое утро, 15 пионов", 32000, 4)],
  },
  "51 раушан қанша тұрады?": {
    text: "51 қызыл раушан — 45 000 ₸, қазір 6 букет бар. Жеткізуді рәсімдейін бе?",
    cards: [card("canned-2", "51 красная роза", 45000, 6)],
  },
  "Анама гүл керек, 25 мыңға дейін": {
    text: "Анаңызға екі букет ұсынамын: «Нәзік» — 23 500 ₸ және «Көктем» — 19 000 ₸. Екеуі де бар.",
    cards: [
      card("canned-3", "Нәзік, розы и эустома", 23500, 3),
      card("canned-4", "Көктем, тюльпаны", 19000, 7),
    ],
  },
  "Сколько стоит доставка?": {
    text: "По Алматы доставка стоит 2 000 ₸, при заказе от 30 000 ₸ — бесплатно. Привозим с 10:00 до 21:00.",
    cards: [],
  },
};

const CANNED_FALLBACK =
  "Это пример без подключения к настоящему магазину. Оставьте заявку внизу страницы — покажем бота на вашем каталоге.";

function keepNumbers(text: string): string {
  return text.replace(/(\d) (?=\d{3}\b)/g, "$1\u00a0").replace(/ ₸/g, "\u00a0₸");
}

function sessionId(): string {
  const fresh = () =>
    crypto.randomUUID?.().replaceAll("-", "") ?? Math.random().toString(36).slice(2, 18);
  try {
    const saved = sessionStorage.getItem("satushy-demo-chat");
    if (saved) return saved;
    const id = fresh();
    sessionStorage.setItem("satushy-demo-chat", id);
    return id;
  } catch {
    return fresh();
  }
}

function Card({ card }: { card: Schemas["DemoCard"] }) {
  return (
    <li className="flex min-w-0 animate-bubble items-baseline justify-between gap-4 border-t border-line py-2.5 first:border-t-0">
      <span className="min-w-0">
        <span className="block font-medium">{card.name}</span>
        <span className="block text-sm text-steel">
          {card.stock ? `в наличии ${card.stock} шт.` : "под заказ"}
        </span>
      </span>
      {card.price !== null && (
        <span className="display shrink-0 text-lg tnum">{money(card.price)}</span>
      )}
    </li>
  );
}

export function LiveChat({
  className,
  offline = false,
  ask,
}: {
  className?: string;
  offline?: boolean;
  /** Вопрос, который чат задаст сам сразу после приветствия. */
  ask?: string;
}) {
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);
  const log = useRef<HTMLOListElement>(null);
  const counter = useRef(0);
  const session = useRef<string | null>(null);
  const asked = useRef(false);

  useEffect(() => {
    const timer = setTimeout(
      () => setBubbles([{ id: 0, from: "bot", text: GREETING, cards: [] }]),
      ask ? 0 : 450,
    );
    return () => clearTimeout(timer);
  }, [ask]);

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight, behavior: "smooth" });
  }, [bubbles, busy]);

  async function send(message: string) {
    const clean = message.trim();
    if (!clean || busy) return;
    session.current ??= sessionId();
    const push = (bubble: Draft) =>
      setBubbles((list) => [...list, { ...bubble, id: ++counter.current }]);
    push({ from: "customer", text: clean });
    setText("");
    setBusy(true);
    const slowTimer = setTimeout(() => setSlow(true), 3500);
    try {
      if (offline) {
        // Сервера нет: отвечаем записанной репликой с паузой, как будто бот печатает.
        await new Promise((resolve) => setTimeout(resolve, 900));
        const canned = CANNED[clean];
        if (canned) push({ from: "bot", text: keepNumbers(canned.text), cards: canned.cards });
        else push({ from: "note", text: CANNED_FALLBACK });
        return;
      }
      const [{ api }, { errorText, unwrap }] = await Promise.all([
        import("@/lib/api/client"),
        import("@/lib/api/errors"),
      ]);
      try {
        const reply = await unwrap(
          api.POST("/demo/chat", { body: { message: clean, session_id: session.current } }),
        );
        push({
          from: "bot",
          text: keepNumbers(reply.reply ?? "Передал вопрос менеджеру, он скоро ответит."),
          cards: reply.cards,
        });
      } catch (failure) {
        push({
          from: "note",
          text: errorText(failure) ?? "Бот сейчас недоступен. Попробуйте через минуту.",
        });
      }
    } catch {
      push({
        from: "note",
        text: "Бот сейчас недоступен. Попробуйте через минуту.",
      });
    } finally {
      clearTimeout(slowTimer);
      setSlow(false);
      setBusy(false);
    }
  }

  const greeted = bubbles.length > 0;
  useEffect(() => {
    if (!ask || !greeted || asked.current) return;
    asked.current = true;
    void send(ask);
    // send читает только ref-ы и состояние текущего рендера
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask, greeted]);

  function submit(event: FormEvent) {
    event.preventDefault();
    void send(text);
  }

  const talking = bubbles.some((bubble) => bubble.from === "customer");

  return (
    <section
      aria-label="Чат с ботом демо-магазина"
      className={cn("flex min-h-0 flex-col text-ink", className)}
    >
      <p className="flex items-center gap-2 text-sm text-steel">
        <span aria-hidden className="size-2 rounded-full bg-sky" />
        <span>
          <span className="font-semibold text-ink">Цветы Пион</span>,{" "}
          {busy ? "бот печатает" : offline ? "записанный пример" : "отвечает бот Satushy"}
        </span>
      </p>

      <ol
        ref={log}
        aria-live="polite"
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto py-5"
      >
        {bubbles.map((bubble) =>
          bubble.from === "note" ? (
            <li
              key={bubble.id}
              className="max-w-prose animate-bubble self-center text-center text-sm text-steel"
            >
              {bubble.text}
            </li>
          ) : (
            <li
              key={bubble.id}
              className={cn(
                "flex max-w-[min(34rem,90%)] animate-bubble flex-col gap-1",
                bubble.from === "customer" ? "self-end" : "self-start",
              )}
            >
              <p
                className={cn(
                  "rounded-[20px] px-4 py-2.5 text-base leading-snug whitespace-pre-line sm:text-lg",
                  bubble.from === "customer"
                    ? "rounded-br-[6px] bg-mist"
                    : "rounded-bl-[6px] bg-sky-soft",
                )}
              >
                <span className="sr-only">{bubble.from === "customer" ? "Вы: " : "Бот: "}</span>
                {bubble.text}
              </p>
              {bubble.from === "bot" && bubble.cards.length > 0 && (
                <ul aria-label="Товары из каталога" className="px-4">
                  {bubble.cards.map((card) => (
                    <Card key={card.id} card={card} />
                  ))}
                </ul>
              )}
            </li>
          ),
        )}
        {busy && (
          <li className="flex flex-col gap-1 self-start" role="status">
            <span className="flex gap-1 rounded-[20px] rounded-bl-[6px] bg-sky-soft px-4 py-3.5">
              {[0, 1, 2].map((dot) => (
                <span
                  key={dot}
                  className="size-1.5 animate-typing rounded-full bg-sky-deep"
                  style={{ animationDelay: `${dot * 150}ms` }}
                />
              ))}
              <span className="sr-only">Бот печатает</span>
            </span>
            {slow && (
              <span className="px-1 text-sm text-steel">ищет в каталоге и сверяет цены</span>
            )}
          </li>
        )}
      </ol>

      {!talking && !ask && (
        <div className="-mx-1 flex flex-wrap gap-2 px-1 pb-4">
          {SUGGESTIONS.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              onClick={() => void send(suggestion)}
              className="min-h-11 plush rounded-full border border-control bg-paper px-4 text-sm text-ink hover:bg-mist sm:min-h-10"
            >
              {suggestion}
            </button>
          ))}
        </div>
      )}

      <form onSubmit={submit} className="flex items-center gap-2 border-t border-line pt-4">
        <label htmlFor="demo-chat-input" className="sr-only">
          Сообщение боту
        </label>
        <input
          id="demo-chat-input"
          value={text}
          maxLength={500}
          autoComplete="off"
          onChange={(event) => setText(event.target.value)}
          placeholder="Напишите как покупатель"
          className="min-h-12 min-w-0 flex-1 rounded-xl border border-control bg-paper px-4 text-base text-ink"
        />
        <button
          type="submit"
          disabled={busy || !text.trim()}
          aria-label="Отправить"
          className="flex size-12 shrink-0 plush items-center justify-center rounded-xl bg-sky text-ink hover:bg-[#1fc0d9] disabled:bg-haze disabled:text-steel"
        >
          <ArrowUp className="size-5" aria-hidden />
        </button>
      </form>
    </section>
  );
}
