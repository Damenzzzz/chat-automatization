export const OPT_OUT_FOOTER_RU = "Не хотите получать такие сообщения — напишите СТОП";
export const OPT_OUT_FOOTER_KK = "Мұндай хабарламаларды алғыңыз келмесе — ТОҚТА деп жазыңыз";

export const CAMPAIGN_STATUS: Record<string, string> = {
  draft: "Черновик",
  scheduled: "Запланирована",
  sending: "Отправляется",
  done: "Завершена",
  cancelled: "Остановлена",
};

export const SKIP_REASON_LABELS: Record<string, string> = {
  window_24h: "Прошло больше 23 часов с последнего сообщения покупателя",
  web_channel: "Виджет сайта не поддерживает рассылки",
  opt_out: "Отказались от рассылок",
  channel_paused: "Канал на паузе",
  channel_unavailable: "Канал отключён или не подключён",
  dialog_with_manager: "Диалог ведёт менеджер",
  cancelled: "Остановлено до отправки",
  shop_suspended: "Магазин приостановлен",
};

export const FAIL_REASON_LABELS: Record<string, string> = {
  send_failed: "Канал не принял сообщение",
  uncertain: "Неизвестно, дошло ли сообщение",
  template_unavailable: "Meta приостановила или отключила шаблон",
  meta_limit: "Meta ограничила рекламу этому покупателю",
  opt_out: "Покупатель отключил рекламу в WhatsApp",
  window_24h: "Окно 24 часа закрылось",
};

export const TEMPLATE_STATUS: Record<string, string> = {
  draft: "Черновик",
  pending: "На проверке в Meta",
  approved: "Одобрен",
  rejected: "Отклонён",
  paused: "Приостановлен Meta",
  disabled: "Отключён Meta",
};

export const TEMPLATE_CATEGORY: Record<string, string> = {
  MARKETING: "Реклама и акции",
  UTILITY: "Сервисное: заказ, запись, напоминание",
};

export const TEMPLATE_OPT_OUT_BUTTON = { ru: "Отписаться", kk: "Тоқта" } as const;
export const TEMPLATE_NAME_FALLBACK = { ru: "друзья", kk: "достар" } as const;
export const TEMPLATE_BODY_LIMIT = 1024;

export const META_PRICE_NOTE =
  "Meta берёт плату за каждое шаблонное сообщение со счёта вашего аккаунта WhatsApp Business. " +
  "Цена зависит от страны покупателя и вида шаблона, её показывает Meta в своём кабинете. " +
  "Баланс Satushy на это не тратится.";

export function templateProblems(body: string): string[] {
  const text = body.trim();
  if (!text) return ["template_body_empty"];
  const problems: string[] = [];
  if (/[{}]/.test(text.replace(/\{имя\}/gi, ""))) problems.push("template_unknown_variable");
  if (/^\{имя\}/i.test(text) || /\{имя\}$/i.test(text)) problems.push("template_variable_at_edge");
  if (/\{имя\}\s*\{имя\}/i.test(text)) problems.push("template_variables_adjacent");
  let index = 0;
  const metaText = text.replace(/\{имя\}/gi, () => `{{${++index}}}`);
  if (metaText.length > TEMPLATE_BODY_LIMIT) problems.push("template_body_too_long");
  return problems;
}

export function renderTemplatePreview(
  body: string,
  customerName: string | null,
  lang: "ru" | "kk",
): string {
  const name = (customerName ?? "").replace(/\s+/g, " ").trim() || TEMPLATE_NAME_FALLBACK[lang];
  return body.trim().replace(/\{имя\}/gi, name);
}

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

/** Что значит статус шаблона и что делать дальше — простыми словами. */
export const TEMPLATE_NEXT: Record<string, string> = {
  draft: "Meta его ещё не видела. Проверьте текст и отправьте на проверку.",
  pending:
    "Meta проверяет текст. Делать ничего не нужно: статус обновится сам, когда придёт ответ.",
  approved: "Можно выбрать в рассылке для покупателей WhatsApp, которые не писали больше 23 часов.",
  rejected: "Исправьте текст с учётом причины и отправьте на проверку ещё раз.",
  paused:
    "Meta приостановила шаблон из-за жалоб или низкой оценки, рассылки по нему не уходят. Подождите, пока пауза снимется, или сделайте новый шаблон.",
  disabled:
    "Meta отключила шаблон, рассылки по нему не уйдут. Сделайте новый шаблон с другим текстом.",
};
