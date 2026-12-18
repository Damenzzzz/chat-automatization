const CAST: [channel: string, name: string, question: string][] = [
  ["whatsapp", "Айгерим", "Есть розовые пионы до 35 000?"],
  ["instagram", "Динара", "Сәлеметсіз бе, бағасы қанша?"],
  ["telegram", "Асель", "Нужен букет невесты на субботу"],
  ["whatsapp", "Тимур", "Можно оплатить через Kaspi?"],
  ["web", "Жанна", "Сколько стоят 25 тюльпанов?"],
  ["whatsapp", "Мадина", "51 раушан қанша тұрады?"],
  ["instagram", "Алия", "Ромашки есть в наличии?"],
  ["web", "Ержан", "Белый и пудровый, бюджет около 600 тысяч"],
  ["telegram", "Нурлан", "Kaspi Red арқылы бөліп төлеуге бола ма?"],
  ["whatsapp", "Данияр", "Доставка сегодня до 18:00 возможна?"],
  ["instagram", "Ернар", "А в коробке можно собрать?"],
  ["telegram", "Бекзат", "Доставляете в Каскелен?"],
  ["whatsapp", "Сауле", "Букет на юбилей маме, что посоветуете?"],
  ["web", "Арман", "Открытку можно добавить?"],
];

const CYCLE = 18;
const WAITED_MS = 4 * 60_000;

export type DemoRow = {
  id: string;
  channel: string;
  customer_name: string;
  customer_phone: null;
  mode: string;
  last_message_at: string;
  preview: string;
  waiting: boolean;
  lead_status: string | null;
};

export function demoRows(step: number, now: number): DemoRow[] {
  const rows: DemoRow[] = [];
  CAST.forEach(([channel, name, question], index) => {
    const moment = (step + index * 5) % CYCLE;
    const asksHuman = index % 5 === 3;
    const leaves = index % 3 === 2;
    if (moment < 3 || moment > 15 || (leaves && moment > 9)) return;
    const waiting = asksHuman && (moment === 6 || moment === 7);
    const withManager = asksHuman && (moment === 8 || moment === 9);
    let lead: string | null = null;
    if (!leaves && moment >= 12) lead = "done";
    else if (!leaves && moment >= 8) lead = "new";
    rows.push({
      id: `demo-${index}`,
      channel,
      customer_name: name,
      customer_phone: null,
      mode: waiting || withManager ? "human" : "bot",
      last_message_at: new Date(now - (waiting ? WAITED_MS : 0)).toISOString(),
      preview: question,
      waiting,
      lead_status: lead,
    });
  });
  return rows;
}
