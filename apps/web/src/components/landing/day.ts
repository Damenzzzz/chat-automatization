import { daylightAt, type Rgb } from "@/components/scene/daylight";
import type { ShopGuest } from "@/components/scene/guests";
import type { Display } from "@/components/scene/layout";

export type Bubble = { id: string; text: string };

/** Число и знак тенге не разрываются переносом строки. */
export function tidy(bubble: Bubble): Bubble {
  return {
    ...bubble,
    text: bubble.text.replace(/(\d) (?=\d{3}\b)/g, "$1\u00a0").replace(/ ₸/g, "\u00a0₸"),
  };
}

export type Phase = {
  id: string;
  hour: number;
  guests: ShopGuest[];
  bubbles: Bubble[];
};

export type Step = Phase & {
  clock: string;
  channel: string;
  title: string;
  text: string;
  list?: string[];
};

/** Вопросы, на которые чат лендинга отвечает и без сервера. */
export const ASKS = {
  peony: "Есть розовые пионы до 35 000?",
  roses: "51 раушан қанша тұрады?",
  mother: "Анама гүл керек, 25 мыңға дейін",
  delivery: "Сколько стоит доставка?",
} as const;

function guest(
  id: string,
  tone: ShopGuest["tone"],
  channel: string,
  note: string,
  status: string,
): ShopGuest {
  return { id, tone, name: note, note, channel, status };
}

const ASK_STATUS = "нажмите, чтобы спросить бота";

/** Пары «вопрос — ответ» первого экрана: цены — из каталога демо-магазина «Цветы Пион». */
export const HERO_PAIRS: { guest: string; ask: string; answer: string }[] = [
  {
    guest: "peony",
    ask: ASKS.peony,
    answer: "Да, «Розовое утро»: 15 пионов за 32 000 ₸, в наличии 4.",
  },
  {
    guest: "roses",
    ask: ASKS.roses,
    answer: "51 қызыл раушан — 45 000 ₸, қазір 6 букет бар.",
  },
  {
    guest: "mother",
    ask: ASKS.mother,
    answer: "«Нәзік» — 23 500 ₸, «Көктем» — 19 000 ₸. Екеуі де бар.",
  },
  {
    guest: "delivery",
    ask: ASKS.delivery,
    answer: "По Алматы 2 000 ₸, от 30 000 ₸ — бесплатно.",
  },
];

export const HERO: Phase = {
  id: "hero",
  hour: 9,
  guests: [
    guest("peony", "bot", "Instagram", ASKS.peony, ASK_STATUS),
    guest("roses", "bot", "WhatsApp", ASKS.roses, ASK_STATUS),
    guest("mother", "bot", "Telegram", ASKS.mother, ASK_STATUS),
    guest("delivery", "bot", "на сайте", ASKS.delivery, ASK_STATUS),
  ],
  bubbles: [],
};

const KASKELEN = "Доставите в Каскелен?";

export const STEPS: Step[] = [
  {
    id: "came",
    hour: 10.25,
    clock: "10:15",
    channel: "Instagram",
    title: "Пришёл покупатель, бот ответил с ценой",
    text: "Бот находит букет в каталоге, называет цену и остаток и присылает карточку товара.",
    guests: [guest("peony", "bot", "Instagram", ASKS.peony, ASK_STATUS)],
    bubbles: [
      { id: "peony", text: ASKS.peony },
      { id: "seller", text: "Да, «Розовое утро»: 15 пионов за 32 000 ₸, в наличии 4." },
    ],
  },
  {
    id: "voice",
    hour: 13.67,
    clock: "13:40",
    channel: "WhatsApp",
    title: "Голосовое на казахском",
    text: "Бот расшифровывает голосовое сообщение и отвечает на языке покупателя.",
    guests: [
      guest("peony", "bot", "Instagram", ASKS.peony, ASK_STATUS),
      guest("roses", "bot", "WhatsApp", ASKS.roses, ASK_STATUS),
    ],
    bubbles: [
      { id: "roses", text: "Голосовое: «51 раушан қанша?»" },
      { id: "seller", text: "51 қызыл раушан — 45 000 ₸, қазір 6 букет бар." },
    ],
  },
  {
    id: "human",
    hour: 16.33,
    clock: "16:20",
    channel: "Telegram",
    title: "Не знает ответа — зовёт вас",
    text: "Про доставку в Каскелен в базе ничего нет. Бот не выдумывает: обещает уточнить, а покупатель ждёт менеджера и смотрит на вас.",
    guests: [
      guest("peony", "bot", "Instagram", ASKS.peony, ASK_STATUS),
      guest("kaskelen", "waiting", "Telegram", KASKELEN, "ждёт менеджера"),
    ],
    bubbles: [
      { id: "kaskelen", text: KASKELEN },
      { id: "seller", text: "Уточню у менеджера и сразу напишу вам." },
    ],
  },
  {
    id: "parcel",
    hour: 17.5,
    clock: "17:30",
    channel: "Заявка",
    title: "Ушёл с заказом",
    text: "Покупательница с пионами оставила адрес и время. Заявка уже в кабинете, бот не забыл ни одной детали.",
    guests: [
      guest("peony", "done", "Instagram", ASKS.peony, "заявка оформлена"),
      guest("kaskelen", "waiting", "Telegram", KASKELEN, "ждёт менеджера"),
    ],
    bubbles: [{ id: "peony", text: "Рақмет! Завтра к 12:00." }],
  },
  {
    id: "closed",
    hour: 23.68,
    clock: "23:41",
    channel: "Ночью",
    title: "Магазин закрыт, горит только лампа",
    text: "Покупатель пишет сразу в три магазина и покупает там, где ответили первым. Обычно это вечер, когда менеджер уже дома.",
    guests: [
      guest("kaskelen", "waiting", "Telegram", KASKELEN, "ждёт менеджера"),
      guest("night", "bot", "WhatsApp", "Ертеңге жеткізесіздер ме?", ASK_STATUS),
    ],
    bubbles: [
      { id: "night", text: "Ертеңге жеткізесіздер ме?" },
      { id: "seller", text: "Иә, ертең 10:00-ден 21:00-ге дейін жеткіземіз." },
    ],
  },
  {
    id: "dawn",
    hour: 31,
    clock: "07:00",
    channel: "Утро",
    title: "Утром вас ждёт короткий список",
    text: "Бот работал всю ночь. Вам осталось то, что может решить только человек.",
    list: [
      "Две заявки с адресом и временем",
      "Один покупатель ждёт менеджера",
      "Один новый вопрос для базы знаний",
    ],
    guests: [guest("kaskelen", "waiting", "Telegram", KASKELEN, "ждёт менеджера")],
    bubbles: [],
  },
];

export type Sphere = {
  id: string;
  label: string;
  kind: "goods" | "services";
  display: Display;
  ask: string;
  answer: string;
};

/** Сферы для игрушки «Чем вы торгуете?»: ответы без чисел, которых нет в настоящем каталоге. */
export const SPHERES: Sphere[] = [
  {
    id: "flowers",
    label: "Цветы",
    kind: "goods",
    display: "flowers",
    ask: ASKS.peony,
    answer: "Да, «Розовое утро»: 15 пионов за 32 000 ₸, в наличии 4.",
  },
  {
    id: "auto",
    label: "Автозапчасти",
    kind: "goods",
    display: "auto",
    ask: "Масло 5W-30 на Camry бар ма?",
    answer: "Бар, сіздің моторға екі түрі сәйкес. Бағасын жіберейін бе?",
  },
  {
    id: "electronics",
    label: "Электроника",
    kind: "goods",
    display: "electronics",
    ask: "Чем эти наушники отличаются?",
    answer: "У первых шумоподавление, у вторых дольше батарея. Сравнить цены?",
  },
  {
    id: "clothes",
    label: "Одежда и обувь",
    kind: "goods",
    display: "clothes",
    ask: "Есть 42-й размер?",
    answer: "Есть в чёрном и бежевом. Отложить для вас?",
  },
  {
    id: "food",
    label: "Торты и продукты",
    kind: "goods",
    display: "food",
    ask: "Можно заказать торт на субботу?",
    answer: "Да, принимаем к дате. Какой вес и надпись?",
  },
  {
    id: "home",
    label: "Товары для дома",
    kind: "goods",
    display: "goods",
    ask: "Шкаф соберёте после доставки?",
    answer: "Да, сборка есть. Какой у вас адрес?",
  },
  {
    id: "beauty",
    label: "Салон красоты",
    kind: "services",
    display: "beauty",
    ask: "Можно к мастеру в субботу?",
    answer: "Запишу вашу заявку на субботу. Удобнее утром или вечером?",
  },
  {
    id: "clinic",
    label: "Клиника",
    kind: "services",
    display: "beauty",
    ask: "Тіс дәрігеріне жазылуға бола ма?",
    answer: "Иә, өтінім қалдырайын. Қай күн ыңғайлы?",
  },
  {
    id: "service",
    label: "Автосервис",
    kind: "services",
    display: "auto",
    ask: "Шиномонтаж сегодня успеете?",
    answer: "Передам мастеру, он подтвердит время. Какая машина?",
  },
];

export const TOY_HOUR = 12.5;

export function toyPhase(sphere: Sphere): Phase {
  return {
    id: "toy",
    hour: TOY_HOUR,
    guests: [
      guest("toy-a", "bot", "WhatsApp", sphere.ask, "спрашивает"),
      guest("toy-b", "bot", "Instagram", sphere.ask, "выбирает"),
    ],
    bubbles: [
      { id: "toy-a", text: sphere.ask },
      { id: "seller", text: sphere.answer },
    ],
  };
}

/**
 * Какой отрезок страницы сейчас главный: последний, чей верх уже поднялся выше линии чтения.
 * До первого — первый.
 */
export function phaseAt(tops: number[], line: number): number {
  let found = 0;
  tops.forEach((top, index) => {
    if (top <= line) found = index;
  });
  return found;
}

function luminance([r, g, b]: Rgb): number {
  const lin = (value: number) =>
    value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

export const INK: Rgb = [0x14 / 255, 0x21 / 255, 0x3d / 255];
export const PAPER: Rgb = [1, 1, 1];

/** Цвет текста поверх неба часа: тот, у которого худший контраст с небом, землёй и горизонтом лучше. */
export function textTone(hour: number): "ink" | "paper" {
  const light = daylightAt(hour);
  const worst = (color: Rgb) =>
    Math.min(...[light.zenith, light.horizon, light.ground].map((part) => contrast(color, part)));
  return worst(INK) >= worst(PAPER) ? "ink" : "paper";
}

/** Небо часа для фона без WebGL; `land: false` — одно небо без земли. */
export function skyCss(hour: number, land = true): string {
  const { zenith, horizon, ground } = daylightAt(hour);
  const rgb = ([r, g, b]: Rgb) =>
    `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)})`;
  if (!land) return `linear-gradient(${rgb(zenith)}, ${rgb(horizon)})`;
  return `linear-gradient(${rgb(zenith)}, ${rgb(horizon)} 62%, ${rgb(ground)} 62%)`;
}
