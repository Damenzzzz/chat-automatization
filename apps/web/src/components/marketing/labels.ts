export const OPT_OUT_FOOTER_RU = "Не хотите получать такие сообщения — напишите СТОП";
export const OPT_OUT_FOOTER_KK = "Мұндай хабарламаларды алғыңыз келмесе — ТОҚТА деп жазыңыз";

export const CAMPAIGN_STATUS: Record<string, string> = {
  draft: "Черновик",
  scheduled: "Запланирована",
  sending: "Отправляется",
  done: "Отправлена",
  cancelled: "Остановлена",
};

export const SKIP_REASON_LABELS: Record<string, string> = {
  window_24h: "Прошло больше 23 часов (шаблоны WhatsApp пока недоступны)",
  web_channel: "Виджет сайта не поддерживает рассылки",
  opt_out: "Отказались от рассылок",
  channel_paused: "Канал на паузе",
  channel_unavailable: "Канал отключён или не подключён",
  dialog_with_manager: "Диалог ведёт менеджер",
  cancelled: "Остановлено до отправки",
  shop_suspended: "Магазин приостановлен",
};

export const CAMPAIGN_CHANNELS = [
  { id: "telegram", label: "Telegram" },
  { id: "whatsapp", label: "WhatsApp" },
  { id: "instagram", label: "Instagram" },
  { id: "web", label: "Сайт" },
] as const;

export type CampaignChannelId = (typeof CAMPAIGN_CHANNELS)[number]["id"];

export function renderPreviewText(
  template: string,
  customerName: string | null,
  lang: "ru" | "kk",
): string {
  const cleanName = (customerName ?? "").replace(/\s+/g, " ").trim();
  let body: string;
  if (cleanName) {
    body = template.replace(/\{имя\}/gi, cleanName).trim();
  } else {
    body = template
      .replace(/(^|[\n.!?]\s*)\{имя\}\s*,\s*(\S)/gi, (_, prefix: string, ch: string) => {
        return `${prefix}${ch.toUpperCase()}`;
      })
      .replace(/,\s*\{имя\}\s*,/gi, ",")
      .replace(/,\s*\{имя\}(?=\s*[!?.:;,\n]|$)/gi, "")
      .replace(/\{имя\}/gi, "")
      .replace(/[ \t]+([!?,.:;])/g, "$1")
      .split("\n")
      .map((line) => line.replace(/[ \t]{2,}/g, " ").trim())
      .join("\n")
      .trim();
  }
  const footer = lang === "kk" ? OPT_OUT_FOOTER_KK : OPT_OUT_FOOTER_RU;
  if (body.toLowerCase().includes(footer.toLowerCase())) return body;
  return body ? `${body}\n\n${footer}` : footer;
}
