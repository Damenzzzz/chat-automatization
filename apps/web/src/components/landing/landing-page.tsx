import Link from "next/link";
import type { ReactNode } from "react";

import { ContactForm } from "@/components/landing/contact-form";
import { DayTrack } from "@/components/landing/day-track";
import { LandingHeader } from "@/components/landing/landing-header";
import { LiveChat } from "@/components/landing/live-chat";
import { Wordmark } from "@/components/shell/wordmark";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { skyCss } from "./day";

const PROOF: { who: "customer" | "bot"; text: ReactNode; note: string }[] = [
  {
    who: "customer",
    text: "Есть розовые пионы до 35 000?",
    note: "Бот ищет по вашему каталогу: по названию, описанию и смыслу вопроса, на русском и казахском.",
  },
  {
    who: "bot",
    text: (
      <>
        Да, есть букет «Розовое утро»: 15 розовых пионов за{" "}
        <mark className="rounded-[6px] bg-sun-soft px-1 text-ink">32&nbsp;000&nbsp;₸</mark>, в
        наличии 4 букета.
      </>
    ),
    note: "Перед отправкой Satushy сверяет каждую сумму с ценой в каталоге. Не совпала — ответ не уйдёт: бот переформулирует его или позовёт менеджера.",
  },
  {
    who: "customer",
    text: "Доставите в Каскелен?",
    note: "Ответа нет ни в каталоге, ни в базе знаний.",
  },
  {
    who: "bot",
    text: "Уточню у менеджера и сразу напишу вам.",
    note: "Бот не выдумывает, а зовёт человека. Вопрос появляется на экране «Сегодня»: ответите один раз — и в следующий раз бот ответит сам.",
  },
];

const SKILLS = [
  [
    "Заявки",
    "Бот собирает заказ с адресом и временем, заявка появляется в кабинете. Напоминания не дают о ней забыть, вебхук передаёт её в вашу CRM.",
  ],
  [
    "Голосовые",
    "Покупатель говорит голосом по-русски или по-казахски. Бот расшифровывает сообщение, узнаёт названия ваших товаров и отвечает.",
  ],
  [
    "Рассылки",
    "Сообщение тем, кто уже писал магазину. Цены в тексте сверяются с каталогом, а ответ «стоп» или «тоқта» отписывает человека.",
  ],
  [
    "Госзакупки",
    "Satushy находит лоты на goszakup.gov.kz по вашим словам, сумме и региону, разбирает условия и подбирает похожие товары из каталога. Заявку подаёте вы.",
  ],
  [
    "Сводка и остатки",
    "Сводка за день, предупреждение о заканчивающемся товаре и напоминание покупателю, который не дописал заказ.",
  ],
  ["Покупатели", "История заявок, метки и заметки по каждому покупателю, выгрузка в таблицу."],
];

const STEPS = [
  ["Загрузите каталог", "Excel, CSV или Google Таблица — колонки бот найдёт сам."],
  ["Расскажите о магазине", "Доставка, оплата, часы работы и тон общения."],
  ["Проверьте в песочнице", "Автотест задаст 20 вопросов по вашему каталогу."],
  ["Подключите каналы", "Telegram, WhatsApp или окно чата на сайте."],
  ["Пополните баланс", "Счёт для ТОО и ИП прямо из кабинета."],
];

const PRICE = [
  ["Ответ бота", "несколько тенге, цена видна у каждого сообщения"],
  ["Песочница и автотест", "бесплатно"],
  ["Ответы менеджера", "бесплатно"],
  ["Пополнение", "по счёту для ТОО и ИП"],
  ["Предупреждения", "когда остаётся 20% и 5% баланса"],
];

const FAQ = [
  {
    q: "Бот может ошибиться в цене?",
    a: "Цены и остатки бот берёт только из вашего каталога. Каждую сумму в ответе Satushy сверяет с каталогом перед отправкой. Не совпала — ответ не уйдёт: бот переформулирует его или передаст диалог менеджеру.",
  },
  {
    q: "Что будет, если бот не знает ответа?",
    a: "Он честно скажет, что уточнит, и позовёт менеджера. Вопрос появится на странице «Сегодня» — ответите один раз, и в следующий раз бот ответит сам.",
  },
  {
    q: "Могу ли я сам менять, как работает бот?",
    a: "Да. Satushy — сервис с кабинетом, а не бот под ключ. Тон и приветствие, базу знаний, автоматизации и каналы вы настраиваете сами и сразу проверяете в песочнице. Когда бот зовёт человека и что он отвечает на частые вопросы, тоже решаете вы.",
  },
  {
    q: "Нужен программист?",
    a: "Нет. Нужна таблица с товарами и доступ к каналу: токен Telegram-бота или номер WhatsApp Business. Мастер настройки проведёт по шагам.",
  },
  {
    q: "Можно вмешаться в разговор?",
    a: "Да. В «Диалогах» видно все переписки в реальном времени. Кнопка «Перехватить» останавливает бота, вы пишете сами и затем возвращаете диалог боту.",
  },
  {
    q: "Как устроена оплата?",
    a: "Абонентской платы нет. Вы пополняете баланс, с него списывается каждый ответ бота — обычно несколько тенге. Песочница и шаблонные ответы бесплатны.",
  },
  {
    q: "Кто видит переписки моих покупателей?",
    a: "Только сотрудники вашего магазина. Данные каждого магазина изолированы на уровне базы данных, ключи каналов хранятся в зашифрованном виде.",
  },
];

const TEAM = [
  [
    "Заявки и CRM",
    "Заявка из любого канала попадает в одну таблицу или CRM, менеджер сразу получает уведомление.",
  ],
  [
    "Отчёты и сверки",
    "Собираем данные из таблиц, учётных систем и выгрузок, сверяем и присылаем сводку по расписанию.",
  ],
  [
    "Документы",
    "Счета, накладные, договоры: распознаём с фото и сканов, заполняем по шаблону, раскладываем по папкам.",
  ],
  [
    "Распознавание фото",
    "Компьютерное зрение считает товары на полке, проверяет выкладку и находит то, что человек пропустит.",
  ],
  [
    "Поиск по документам",
    "Сотрудник задаёт вопрос обычными словами и получает ответ со ссылкой на регламент или договор.",
  ],
  [
    "Интеграции и кабинеты",
    "Связываем ваши сервисы между собой, а если готового решения нет — делаем свой кабинет.",
  ],
];

const WRAP = "w-full max-w-[84rem] px-5 sm:px-10";

function Title({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2 id={id} className="text-[2.25rem] leading-[1.05] font-extrabold sm:text-[3.25rem]">
      {children}
    </h2>
  );
}

function Rows({ items }: { items: string[][] }) {
  return (
    <dl className="border-b border-line">
      {items.map(([term, text]) => (
        <div
          key={term}
          className="grid gap-x-10 gap-y-1 border-t border-line py-5 sm:grid-cols-[13rem_minmax(0,1fr)]"
        >
          <dt className="display text-xl">{term}</dt>
          <dd className="max-w-prose text-lg text-steel">{text}</dd>
        </div>
      ))}
    </dl>
  );
}

function Chat({ standalone }: { standalone: boolean }) {
  return (
    <section
      id="chat"
      aria-labelledby="chat-title"
      className={cn(WRAP, "scroll-mt-20 pt-20 sm:pt-28")}
    >
      <div className="grid gap-x-16 gap-y-8 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
        <div>
          <Title id="chat-title">Спросите его сами</Title>
          <p className="mt-4 max-w-md text-lg text-steel">
            {standalone
              ? "Записанный пример демо-магазина «Цветы Пион». Нажмите на вопрос или напишите свой."
              : "Это настоящий бот демо-магазина «Цветы Пион». Напишите как покупатель: по-русски, по-казахски или вперемешку."}
          </p>
        </div>
        <LiveChat offline={standalone} className="h-[30rem] max-h-[80svh]" />
      </div>
    </section>
  );
}

function Trust() {
  return (
    <section id="trust" aria-labelledby="trust-title" className={cn(WRAP, "pt-24 sm:pt-32")}>
      <Title id="trust-title">Почему ему можно верить</Title>
      <p className="mt-4 max-w-xl text-lg text-steel">
        Один настоящий разговор из демо-магазина и то, что Satushy делает за каждой репликой.
      </p>
      <ol className="mt-10 border-b border-line">
        {PROOF.map((line, index) => (
          <li
            key={index}
            className="grid gap-x-16 gap-y-3 border-t border-line py-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
          >
            <p
              className={cn(
                "w-fit max-w-[32rem] self-start rounded-[20px] px-4 py-2.5 text-lg leading-snug",
                line.who === "customer"
                  ? "rounded-br-[6px] bg-mist lg:ml-auto"
                  : "rounded-bl-[6px] bg-sky-soft",
              )}
            >
              <span className="sr-only">{line.who === "customer" ? "Покупатель: " : "Бот: "}</span>
              {line.text}
            </p>
            <p className="max-w-prose self-center text-lg">{line.note}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Skills() {
  return (
    <section
      id="skills"
      aria-labelledby="skills-title"
      className={cn(WRAP, "scroll-mt-20 pt-24 sm:pt-32")}
    >
      <div className="grid gap-x-16 gap-y-8 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
        <div>
          <Title id="skills-title">Что ещё он умеет</Title>
          <p className="mt-4 max-w-md text-lg text-steel">
            Всё это уже есть в кабинете и включается без программиста.
          </p>
        </div>
        <Rows items={SKILLS} />
      </div>
    </section>
  );
}

function Start() {
  return (
    <section
      id="start"
      aria-labelledby="start-title"
      className={cn(WRAP, "scroll-mt-20 pt-24 sm:pt-32")}
    >
      <div className="grid gap-x-16 gap-y-8 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
        <div>
          <Title id="start-title">Подключение за один день</Title>
          <p className="mt-4 max-w-md text-lg text-steel">
            Мастер проведёт по пяти шагам, прерваться можно в любой момент.
          </p>
        </div>
        <ol className="border-b border-line">
          {STEPS.map(([title, text], index) => (
            <li
              key={title}
              className="grid grid-cols-[3rem_minmax(0,1fr)] gap-x-4 border-t border-line py-5"
            >
              <span className="display text-[2rem] leading-none text-sky-deep tnum">
                {index + 1}
              </span>
              <span>
                <span className="display block text-xl">{title}</span>
                <span className="mt-1 block text-lg text-steel">{text}</span>
              </span>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function Price() {
  return (
    <section
      id="price"
      aria-labelledby="price-title"
      className={cn(WRAP, "scroll-mt-20 pt-24 sm:pt-32")}
    >
      <div className="grid gap-x-16 gap-y-8 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
        <div>
          <Title id="price-title">Платите за ответы, а не за подписку</Title>
          <p className="mt-4 max-w-md text-lg text-steel">
            Пополняете баланс в тенге — с него списываются только ответы бота покупателям.
          </p>
        </div>
        <div>
          <p className="flex flex-wrap items-baseline gap-x-4">
            <span className="display text-[4.5rem] leading-none font-extrabold tnum">0&nbsp;₸</span>
            <span className="text-lg text-steel">абонентская плата</span>
          </p>
          <dl className="mt-8 border-b border-line">
            {PRICE.map(([name, value]) => (
              <div
                key={name}
                className="flex flex-wrap justify-between gap-x-6 gap-y-1 border-t border-line py-4"
              >
                <dt className="text-lg font-semibold">{name}</dt>
                <dd className="text-lg text-steel">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </section>
  );
}

function Faq() {
  return (
    <section
      id="faq"
      aria-labelledby="faq-title"
      className={cn(WRAP, "scroll-mt-20 pt-24 sm:pt-32")}
    >
      <div className="grid gap-x-16 gap-y-8 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
        <Title id="faq-title">Частые вопросы</Title>
        <div className="border-b border-line">
          {FAQ.map((item) => (
            <details key={item.q} className="group border-t border-line">
              <summary className="flex min-h-16 list-none items-center justify-between gap-4 py-3 text-lg font-semibold [&::-webkit-details-marker]:hidden">
                {item.q}
                <span
                  aria-hidden
                  className="display shrink-0 text-2xl leading-none text-sky-deep transition-transform group-open:rotate-45"
                >
                  +
                </span>
              </summary>
              <p className="max-w-prose pb-5 text-lg text-steel">{item.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

function Team() {
  return (
    <section
      id="team"
      aria-labelledby="team-title"
      className={cn(WRAP, "scroll-mt-20 pt-24 sm:pt-32")}
    >
      <div className="grid gap-x-16 gap-y-8 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
        <div>
          <Title id="team-title">Автоматизируем не только переписку</Title>
          <p className="mt-4 max-w-md text-lg text-steel">
            Satushy — IT-команда. Бот-продавец — наш готовый продукт, а под вашу задачу сделаем своё
            решение.
          </p>
        </div>
        <Rows items={TEAM} />
      </div>
    </section>
  );
}

/** Страница заканчивается рассветом: небо того же часа, что и в сцене. */
function Dawn({ standalone }: { standalone: boolean }) {
  return (
    <section
      id={standalone ? "contact" : "finish"}
      aria-labelledby="dawn-title"
      className="mt-24 scroll-mt-16 sm:mt-32"
      style={{ background: skyCss(7.2, false) }}
    >
      <div className={cn(WRAP, "pt-24 pb-20 sm:pt-40 sm:pb-28")}>
        {standalone ? (
          <div className="grid gap-x-16 gap-y-10 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:items-end">
            <div className="text-ink">
              <h2
                id="dawn-title"
                className="text-[2.5rem] leading-[1.02] font-extrabold sm:text-[4rem]"
              >
                Расскажите, что хотите автоматизировать
              </h2>
              <p className="mt-5 max-w-md text-lg font-medium">
                Подключить бота-продавца или решить другую задачу — опишите её своими словами. Мы
                свяжемся с вами по контакту, который вы оставите.
              </p>
            </div>
            <div className="panel rounded-[28px] p-5 sm:p-8">
              <ContactForm />
            </div>
          </div>
        ) : (
          <div className="max-w-3xl text-ink">
            <h2
              id="dawn-title"
              className="text-[2.75rem] leading-[1] font-extrabold sm:text-[4.5rem]"
            >
              Пусть первым ответит ваш магазин
            </h2>
            <p className="mt-5 max-w-lg text-lg font-medium">
              Каталог, каналы и песочница — за один день. Платите только за ответы.
            </p>
            <Link
              href="/signup"
              className={cn(buttonVariants({ variant: "dark" }), "mt-8 min-h-12 px-7 text-base")}
            >
              Подключить магазин
            </Link>
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * Лендинг — одни сутки лавки. `standalone` — отдельный сайт без сервиса: вместо входа и демо —
 * форма заявки. Кнопку демо-кабинета страница сервиса передаёт сама, чтобы её код не попадал
 * в сборку лендинга.
 */
export function LandingPage({
  standalone = false,
  demo = null,
}: {
  standalone?: boolean;
  demo?: ReactNode;
}) {
  return (
    <div data-landing className="min-h-svh overflow-x-clip bg-paper text-ink">
      <a
        href="#main"
        className="absolute top-2 left-2 z-50 -translate-y-20 rounded-md bg-paper px-3 py-2 text-sm text-ink focus:translate-y-0"
      >
        Перейти к содержимому
      </a>
      <LandingHeader standalone={standalone} />
      <main id="main">
        <DayTrack standalone={standalone} demo={demo} />
        <div className="relative z-[2] -mt-10 rounded-t-[40px] bg-paper">
          <Chat standalone={standalone} />
          <Trust />
          <Skills />
          {standalone && <Team />}
          <Start />
          <Price />
          <Faq />
        </div>
        <Dawn standalone={standalone} />
      </main>
      <footer className="bg-paper text-sm text-steel">
        <div className={cn(WRAP, "flex flex-wrap items-center justify-between gap-4 pt-8 pb-10")}>
          <Wordmark className="text-lg" />
          <p>
            {standalone
              ? "Автоматизация и чат-боты для бизнеса в Казахстане. © 2026 Satushy"
              : "Бот-продавец для магазинов Казахстана. © 2026 Satushy"}
          </p>
          {!standalone && (
            <Link href="/login" className="font-medium text-ink underline underline-offset-2">
              Войти в кабинет
            </Link>
          )}
        </div>
      </footer>
    </div>
  );
}
