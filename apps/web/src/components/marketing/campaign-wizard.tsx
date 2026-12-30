"use client";

import { Check, ChevronLeft, Send, Sparkles } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import useSWR, { useSWRConfig } from "swr";

import { CHANNEL_NAMES } from "@/components/dialogs/labels";
import {
  CAMPAIGN_CHANNELS,
  META_PRICE_NOTE,
  SKIP_REASON_LABELS,
  TEMPLATE_STATUS,
  renderPreviewText,
  type CampaignChannelId,
} from "@/components/marketing/labels";
import { TemplatePreview } from "@/components/marketing/templates-panel";
import { useSession } from "@/components/shell/session";
import { Button } from "@/components/ui/button";
import { SelectField, TextArea, TextField } from "@/components/ui/field";
import { useUnsavedGuard } from "@/components/ui/form-footer";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { FormError, Loading, Section } from "@/components/ui/page";
import { Stepper } from "@/components/ui/stepper";
import { api, type Schemas } from "@/lib/api/client";
import { ApiError, unwrap } from "@/lib/api/errors";
import { count, fullDate, money, plural } from "@/lib/format";
import { cn } from "@/lib/utils";

const STEPS = ["Кому", "Что написать", "Проверка"];

function parseDays(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isInteger(num) && num >= 0 ? num : null;
}

export function CampaignWizard({
  initial,
  onCancel,
  onDone,
}: {
  initial?: Schemas["CampaignDetail"] | null;
  onCancel: () => void;
  onDone: (campaignId: string) => void;
}) {
  const { mutate: mutateGlobal } = useSWRConfig();
  const shopName = useSession().shop?.name ?? "Ваш магазин";
  const [step, setStep] = useState(1);
  const [reached, setReached] = useState(initial ? 3 : 1);

  const [campaignId, setCampaignId] = useState<string | null>(initial?.id ?? null);
  const [name, setName] = useState(initial?.name ?? "");
  const [lang, setLang] = useState<"ru" | "kk">(initial?.lang === "kk" ? "kk" : "ru");
  const [body, setBody] = useState(initial?.body ?? "");

  const initFilter = initial?.audience_filter;
  const [tags, setTags] = useState<string[]>(initFilter?.tags ?? []);
  const [channels, setChannels] = useState<CampaignChannelId[]>(
    (initFilter?.channels as CampaignChannelId[] | undefined) ?? [],
  );
  const [maxDays, setMaxDays] = useState(
    initFilter?.last_contact_max_days !== null && initFilter?.last_contact_max_days !== undefined
      ? String(initFilter.last_contact_max_days)
      : "",
  );
  const [minDays, setMinDays] = useState(
    initFilter?.last_contact_min_days !== null && initFilter?.last_contact_min_days !== undefined
      ? String(initFilter.last_contact_min_days)
      : "",
  );
  const [hasLeads, setHasLeads] = useState<"any" | "yes" | "no">(
    initFilter?.has_leads === true ? "yes" : initFilter?.has_leads === false ? "no" : "any",
  );

  const [templateId, setTemplateId] = useState<string | null>(initial?.template_id ?? null);
  const [preview, setPreview] = useState<Schemas["CampaignPreviewOut"] | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<unknown>(null);

  const [occasion, setOccasion] = useState("");
  const [productQuery, setProductQuery] = useState("");
  const [selectedProducts, setSelectedProducts] = useState<string[]>([]);
  const [suggesting, setSuggesting] = useState(false);
  const [suggestError, setSuggestError] = useState<unknown>(null);

  const [previewWithoutName, setPreviewWithoutName] = useState(false);
  const [testSending, setTestSending] = useState(false);
  const [testSent, setTestSent] = useState(false);
  const [testError, setTestError] = useState<unknown>(null);

  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);

  useUnsavedGuard(
    !saving && !sending && (name !== (initial?.name ?? "") || body !== (initial?.body ?? "")),
  );

  const { data: availableTags } = useSWR("/conversations/tags", () =>
    unwrap(api.GET("/conversations/tags")),
  );
  const { data: catalog } = useSWR(
    step === 2 ? `/products?limit=50&q=${productQuery.trim()}` : null,
    () =>
      unwrap(
        api.GET("/products", {
          params: { query: { q: productQuery.trim() || undefined, limit: 50 } },
        }),
      ),
  );

  const minVal = parseDays(minDays);
  const maxVal = parseDays(maxDays);
  const daysInvalid = minVal !== null && maxVal !== null && minVal > maxVal;

  const { data: templates } = useSWR("/templates", () => unwrap(api.GET("/templates")));
  const approvedTemplates = (templates ?? []).filter(
    (item) => item.status === "approved" && item.category === "MARKETING",
  );
  const selectedTemplate = (templates ?? []).find((item) => item.id === templateId) ?? null;
  const previewQuery = templateId ? { template_id: templateId } : {};

  function buildFilter(): Schemas["AudienceFilter"] {
    return {
      tags,
      channels,
      last_contact_min_days: minVal,
      last_contact_max_days: maxVal,
      has_leads: hasLeads === "yes" ? true : hasLeads === "no" ? false : null,
    };
  }

  async function refreshPreview() {
    if (daysInvalid) {
      setPreview(null);
      return;
    }
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const result = await unwrap(
        api.POST("/campaigns/preview", { params: { query: previewQuery }, body: buildFilter() }),
      );
      setPreview(result);
    } catch (failure) {
      setPreviewError(failure);
    } finally {
      setPreviewLoading(false);
    }
  }

  const filterKey = JSON.stringify({ tags, channels, minVal, maxVal, hasLeads, templateId });

  useEffect(() => {
    if (daysInvalid) return;
    let active = true;
    const timer = setTimeout(() => {
      setPreviewLoading(true);
      setPreviewError(null);
      void unwrap(
        api.POST("/campaigns/preview", {
          params: { query: previewQuery },
          body: {
            tags,
            channels,
            last_contact_min_days: minVal,
            last_contact_max_days: maxVal,
            has_leads: hasLeads === "yes" ? true : hasLeads === "no" ? false : null,
          },
        }),
      )
        .then((result) => {
          if (active) setPreview(result);
        })
        .catch((failure) => {
          if (active) setPreviewError(failure);
        })
        .finally(() => {
          if (active) setPreviewLoading(false);
        });
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, daysInvalid]);

  function toggleChannel(id: CampaignChannelId) {
    setChannels((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }

  function toggleTag(tag: string) {
    setTags((prev) => (prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag]));
  }

  function toggleProduct(id: string) {
    setSelectedProducts((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (prev.length >= 10) return prev;
      return [...prev, id];
    });
  }

  function goStep(target: number) {
    setFieldError(null);
    if (target > 1) {
      if (!name.trim()) {
        setFieldError("Укажите название рассылки.");
        return;
      }
      if (daysInvalid) {
        setFieldError("«Не писал последние» должно быть меньше, чем «писал за последние».");
        return;
      }
    }
    if (target > 2 && !body.trim()) {
      setFieldError("Напишите текст сообщения.");
      return;
    }
    setStep(target);
    setReached((prev) => Math.max(prev, target));
  }

  async function suggestText() {
    if (occasion.trim().length < 2) {
      setSuggestError(new ApiError(422, null, "Коротко опишите повод рассылки."));
      return;
    }
    setSuggesting(true);
    setSuggestError(null);
    try {
      const result = await unwrap(
        api.POST("/campaigns/suggest-text", {
          body: {
            occasion: occasion.trim(),
            product_ids: selectedProducts,
            lang,
          },
        }),
      );
      setBody(result.text);
    } catch (failure) {
      setSuggestError(failure);
    } finally {
      setSuggesting(false);
    }
  }

  async function sendTest() {
    setTestSending(true);
    setTestSent(false);
    setTestError(null);
    try {
      await unwrap(
        api.POST("/campaigns/test-send", {
          body: {
            body: body.trim(),
            lang,
            sample_name: previewWithoutName ? "" : (preview?.sample_customer_name ?? undefined),
          },
        }),
      );
      setTestSent(true);
    } catch (failure) {
      setTestError(failure);
    } finally {
      setTestSending(false);
    }
  }

  async function persistDraft(): Promise<string> {
    const payload = {
      name: name.trim(),
      body: body.trim(),
      lang,
      audience_filter: buildFilter(),
      template_id: templateId,
    };
    if (campaignId) {
      const updated = await unwrap(
        api.PATCH("/campaigns/{campaign_id}", {
          params: { path: { campaign_id: campaignId } },
          body: payload,
        }),
      );
      return updated.id;
    }
    const created = await unwrap(api.POST("/campaigns", { body: payload }));
    setCampaignId(created.id);
    return created.id;
  }

  async function saveDraftAndExit() {
    setSaving(true);
    setSubmitError(null);
    try {
      const id = await persistDraft();
      void mutateGlobal((key) => typeof key === "string" && key.startsWith("/campaigns"));
      onDone(id);
    } catch (failure) {
      setSubmitError(failure);
    } finally {
      setSaving(false);
    }
  }

  async function confirmAndSend() {
    if (!preview) return;
    setSending(true);
    setSubmitError(null);
    try {
      const id = await persistDraft();
      await unwrap(
        api.POST("/campaigns/{campaign_id}/send", {
          params: { path: { campaign_id: id } },
          body: { confirm: true, expected_recipients: preview.eligible },
        }),
      );
      void mutateGlobal((key) => typeof key === "string" && key.startsWith("/campaigns"));
      setConfirmOpen(false);
      onDone(id);
    } catch (failure) {
      setSubmitError(failure);
      if (failure instanceof ApiError && failure.code === "campaign_audience_changed") {
        void refreshPreview();
      }
    } finally {
      setSending(false);
    }
  }

  const activePreview = daysInvalid ? null : preview;
  const eligible = activePreview?.eligible ?? 0;
  const skipped = activePreview?.skipped ?? 0;
  const skipEntries = Object.entries(activePreview?.skip_reasons ?? {});
  const previewName = previewWithoutName
    ? null
    : (activePreview?.sample_customer_name ?? "Айгерим");
  const recipientsWord = plural(eligible, "покупателю", "покупателям", "покупателям");

  const summary = (
    <aside
      aria-label="Итог рассылки"
      className="flex flex-col divide-y divide-line panel lg:sticky lg:top-4 lg:self-start"
    >
      <section aria-labelledby="sum-who" className="p-5">
        <h3 id="sum-who" className="text-base">
          Кому
        </h3>
        {previewLoading && !activePreview && <Loading label="Считаем получателей" />}
        <FormError error={previewError} />
        {daysInvalid && (
          <p className="mt-2 text-sm text-alert">
            Проверьте дни: «не писал последние» больше, чем «писал за последние».
          </p>
        )}
        {activePreview && (
          <div className="mt-2 flex flex-col gap-3">
            <p className="flex items-baseline gap-2">
              <span
                className={cn(
                  "display text-[2.5rem] leading-none tnum",
                  previewLoading && "opacity-60",
                )}
                aria-live="polite"
              >
                {count(eligible)}
              </span>
              <span className="text-steel">
                {plural(
                  eligible,
                  "покупатель получит",
                  "покупателя получат",
                  "покупателей получат",
                )}
              </span>
            </p>
            {Object.keys(activePreview.by_channel).length > 0 && (
              <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                {Object.entries(activePreview.by_channel).map(([ch, n]) => (
                  <li key={ch}>
                    {CHANNEL_NAMES[ch] ?? ch} <span className="font-semibold tnum">{count(n)}</span>
                  </li>
                ))}
              </ul>
            )}

            {skipped > 0 && (
              <div className="rounded-[14px] bg-canvas p-3">
                <p className="text-sm font-semibold">
                  Не получат: <span className="tnum">{count(skipped)}</span>
                </p>
                <ul className="mt-1.5 flex flex-col gap-1.5 text-sm">
                  {skipEntries.map(([reason, n]) => (
                    <li key={reason} className="flex items-baseline justify-between gap-3">
                      <span className="text-steel">{SKIP_REASON_LABELS[reason] ?? reason}</span>
                      <span className="shrink-0 font-medium tnum">{count(n)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {(activePreview.template_reachable > 0 || templateId) && (
              <div className="rounded-[14px] bg-sun-soft p-3 text-sm">
                <p>
                  {count(activePreview.template_reachable)}{" "}
                  {plural(
                    activePreview.template_reachable,
                    "покупатель WhatsApp не писал",
                    "покупателя WhatsApp не писали",
                    "покупателей WhatsApp не писали",
                  )}{" "}
                  больше 23 часов. Им можно отправить только шаблон, одобренный Meta.
                </p>
                {approvedTemplates.length > 0 || selectedTemplate ? (
                  <div className="mt-2">
                    <SelectField
                      label="Шаблон для них"
                      value={templateId ?? ""}
                      onChange={(event) => setTemplateId(event.target.value || null)}
                    >
                      <option value="">Без шаблона, пропустить их</option>
                      {selectedTemplate && selectedTemplate.status !== "approved" && (
                        <option value={selectedTemplate.id}>
                          {selectedTemplate.title},{" "}
                          {TEMPLATE_STATUS[selectedTemplate.status] ?? selectedTemplate.status}
                        </option>
                      )}
                      {approvedTemplates.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.title}, {item.lang === "kk" ? "қазақша" : "русский"}
                        </option>
                      ))}
                    </SelectField>
                  </div>
                ) : (
                  <p className="mt-2">
                    Одобренных шаблонов пока нет.{" "}
                    <Link href="/marketing?tab=templates" className="font-medium underline">
                      Создать шаблон
                    </Link>
                  </p>
                )}
                {selectedTemplate && selectedTemplate.status !== "approved" && (
                  <p className="mt-2 text-alert">
                    Этот шаблон сейчас не одобрен, запустить рассылку с ним нельзя.
                  </p>
                )}
                {activePreview.via_template > 0 && (
                  <p className="mt-2">Получат шаблон: {count(activePreview.via_template)}</p>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      <section aria-labelledby="sum-what" className="p-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h3 id="sum-what" className="text-base">
            Что увидит покупатель
          </h3>
          {body.trim() && (
            <button
              type="button"
              aria-pressed={previewWithoutName}
              onClick={() => setPreviewWithoutName((v) => !v)}
              className="min-h-11 rounded-md px-2 text-sm font-medium text-sky-deep hover:bg-haze sm:min-h-8"
            >
              {previewWithoutName ? "Показать с именем" : "Показать без имени"}
            </button>
          )}
        </div>
        <div className="rounded-[18px] bg-canvas p-3">
          <p className="mb-2 flex items-center gap-2 text-sm font-semibold">
            <span
              aria-hidden
              className="flex size-7 items-center justify-center rounded-full bg-sky text-xs font-bold"
            >
              {(shopName.trim()[0] ?? "S").toUpperCase()}
            </span>
            {shopName}
          </p>
          {body.trim() ? (
            <div className="max-w-[92%] rounded-[16px] rounded-tl-[4px] bg-paper px-3 py-2 text-sm whitespace-pre-wrap text-ink">
              {renderPreviewText(body, previewName, lang)}
            </div>
          ) : (
            <p className="px-1 py-3 text-sm text-steel">
              Здесь появится сообщение, как его увидит покупатель.
            </p>
          )}
        </div>
        {body.trim() && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button variant="secondary" loading={testSending} onClick={() => void sendTest()}>
              Отправить себе
            </Button>
            {testSent && (
              <span role="status" className="text-sm text-steel">
                Отправлено вам в Telegram
              </span>
            )}
          </div>
        )}
        <div className="mt-2">
          <FormError error={testError} />
        </div>
      </section>

      <section aria-labelledby="sum-when" className="p-5 text-sm">
        <h3 id="sum-when" className="mb-1.5 text-base">
          Когда
        </h3>
        {preview?.quiet_hours_now && preview.next_allowed_at ? (
          <p>
            Сейчас тихие часы (21:00–09:00 по времени магазина). Если запустить сейчас, отправка
            начнётся {fullDate(preview.next_allowed_at)}.
          </p>
        ) : (
          <p>Сразу после запуска. С 21:00 до 09:00 по времени магазина не пишем, ждём утра.</p>
        )}
      </section>

      <section aria-labelledby="sum-cost" className="p-5 text-sm">
        <h3 id="sum-cost" className="mb-1.5 text-base">
          Сколько стоит
        </h3>
        <p>
          С баланса Satushy рассылка не списывается. Ответы бота тем, кто напишет в ответ, — как
          обычно.
        </p>
        {(activePreview?.via_template ?? 0) > 0 && (
          <p className="mt-2 text-steel">{META_PRICE_NOTE}</p>
        )}
      </section>
    </aside>
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <Button variant="ghost" className="-ml-3" onClick={onCancel}>
          <ChevronLeft aria-hidden />
          Все рассылки
        </Button>
        <div className="w-full max-w-xl">
          <Stepper steps={STEPS} current={step} reached={reached} onSelect={goStep} />
        </div>
      </div>

      {fieldError && <Notice kind="error">{fieldError}</Notice>}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem] xl:grid-cols-[minmax(0,1fr)_25rem]">
        <div className="flex min-w-0 flex-col gap-4">
          {step === 1 && (
            <Section
              title="Кому отправить"
              description="В рассылку попадают только покупатели, которые сами писали магазину."
              className="mb-0"
            >
              <div className="flex flex-col gap-5">
                <TextField
                  id="campaign-name"
                  label="Название рассылки"
                  value={name}
                  maxLength={200}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Например: Новое поступление пионов"
                  hint="Видите только вы, покупатели его не получат."
                />

                <div>
                  <p className="mb-1.5 text-sm font-medium text-ink">Каналы</p>
                  <div className="flex flex-wrap gap-2" role="group" aria-label="Каналы">
                    {CAMPAIGN_CHANNELS.map((ch) => {
                      const active = channels.includes(ch.id);
                      return (
                        <button
                          key={ch.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => toggleChannel(ch.id)}
                          className={cn(
                            "inline-flex min-h-11 items-center gap-1.5 rounded-md px-3.5 text-sm sm:min-h-10",
                            active ? "bg-ink text-paper" : "bg-canvas text-ink hover:bg-haze",
                          )}
                        >
                          {active && <Check className="size-3.5" aria-hidden />}
                          {ch.label}
                        </button>
                      );
                    })}
                  </div>
                  <p className="mt-1.5 text-sm text-steel">
                    Ничего не выбрано — все каналы. В WhatsApp и Instagram можно написать только в
                    течение 23 часов после сообщения покупателя, в виджет сайта рассылка не идёт.
                  </p>
                </div>

                {availableTags && availableTags.length > 0 && (
                  <div>
                    <p className="mb-1.5 text-sm font-medium text-ink">Метки покупателей</p>
                    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Метки">
                      {availableTags.slice(0, 20).map((item) => {
                        const active = tags.includes(item.tag);
                        return (
                          <button
                            key={item.tag}
                            type="button"
                            aria-pressed={active}
                            onClick={() => toggleTag(item.tag)}
                            className={cn(
                              "inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-md px-3 text-sm sm:min-h-9",
                              active ? "bg-ink text-paper" : "bg-canvas text-ink hover:bg-haze",
                            )}
                          >
                            <span className="truncate">{item.tag}</span>
                            <span className={cn("tnum", active ? "text-haze" : "text-steel")}>
                              {item.count}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <TextField
                    id="campaign-max-days"
                    label="Писал за последние"
                    unit="дней"
                    type="number"
                    min={0}
                    max={3650}
                    optional
                    value={maxDays}
                    onChange={(event) => setMaxDays(event.target.value)}
                    placeholder="30"
                    hint="Например, 30 — писали в последний месяц."
                  />
                  <TextField
                    id="campaign-min-days"
                    label="Не писал последние"
                    unit="дней"
                    type="number"
                    min={0}
                    max={3650}
                    optional
                    value={minDays}
                    onChange={(event) => setMinDays(event.target.value)}
                    placeholder="7"
                    error={daysInvalid ? "Должно быть меньше, чем «писал за последние»." : null}
                    hint="Например, 7 — молчат уже неделю."
                  />
                </div>

                <SelectField
                  id="campaign-has-leads"
                  label="Заявки покупателя"
                  value={hasLeads}
                  onChange={(event) => setHasLeads(event.target.value as "any" | "yes" | "no")}
                >
                  <option value="any">Неважно</option>
                  <option value="yes">Были заявки</option>
                  <option value="no">Не было заявок</option>
                </SelectField>

                <div className="flex items-center justify-between gap-3 border-t border-line pt-4 lg:justify-end">
                  {activePreview && (
                    <p className="text-sm text-steel lg:hidden">
                      Сейчас:{" "}
                      <span className="text-base font-semibold text-ink tnum">
                        {count(eligible)}
                      </span>
                    </p>
                  )}
                  <Button className="ml-auto" onClick={() => goStep(2)}>
                    Дальше: текст
                  </Button>
                </div>
              </div>
            </Section>
          )}

          {step === 2 && (
            <Section
              title="Что написать"
              description="Укажите повод и при желании товары: помощник предложит текст с ценами из каталога."
              className="mb-0"
            >
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-3 rounded-[14px] bg-canvas p-3 sm:p-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
                    <TextField
                      id="campaign-occasion"
                      label="Повод"
                      value={occasion}
                      maxLength={300}
                      onChange={(event) => setOccasion(event.target.value)}
                      placeholder="Например: привезли свежие пионы и тюльпаны"
                    />
                    <SelectField
                      id="campaign-lang"
                      label="Язык сообщения"
                      value={lang}
                      onChange={(event) => setLang(event.target.value as "ru" | "kk")}
                    >
                      <option value="ru">Русский</option>
                      <option value="kk">Казахский</option>
                    </SelectField>
                  </div>

                  <div>
                    <TextField
                      id="campaign-product-search"
                      label="Товары каталога"
                      optional
                      value={productQuery}
                      onChange={(event) => setProductQuery(event.target.value)}
                      placeholder="Найти товар по названию или артикулу"
                    />
                    {catalog && catalog.items.length > 0 && (
                      <ul className="mt-2 max-h-48 divide-y divide-line overflow-y-auto rounded-md bg-paper">
                        {catalog.items.slice(0, 20).map((product) => {
                          const picked = selectedProducts.includes(product.id);
                          return (
                            <li key={product.id}>
                              <button
                                type="button"
                                aria-pressed={picked}
                                onClick={() => toggleProduct(product.id)}
                                className={cn(
                                  "flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm",
                                  picked ? "bg-sky-soft" : "hover:bg-mist",
                                )}
                              >
                                <span className="flex min-w-0 items-center gap-2 font-medium">
                                  {picked && (
                                    <Check className="size-4 shrink-0 text-sky-deep" aria-hidden />
                                  )}
                                  <span className="truncate">{product.name}</span>
                                </span>
                                <span className="shrink-0 text-xs text-steel tnum">
                                  {money(product.price)}
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <Button
                      variant={body.trim() ? "secondary" : "primary"}
                      loading={suggesting}
                      onClick={() => void suggestText()}
                    >
                      <Sparkles aria-hidden />
                      Предложить текст
                    </Button>
                    {selectedProducts.length > 0 && (
                      <span className="text-sm text-steel">
                        Выбрано товаров: {selectedProducts.length}
                      </span>
                    )}
                  </div>
                  <FormError error={suggestError} />
                </div>

                <TextArea
                  id="campaign-body"
                  label="Сообщение покупателю"
                  rows={6}
                  maxLength={2000}
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  placeholder="Здравствуйте, {имя}! К нам поступили свежие букеты."
                  hint="{имя} заменится на имя покупателя. Строка про отказ (СТОП) добавится в конце сама."
                />
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
                  <Button
                    variant="ghost"
                    onClick={() => setBody((prev) => `${prev}${prev ? " " : ""}{имя}`)}
                  >
                    Вставить {"{имя}"}
                  </Button>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="secondary" onClick={() => goStep(1)}>
                      Назад
                    </Button>
                    <Button onClick={() => goStep(3)}>Дальше: проверка</Button>
                  </div>
                </div>
              </div>
            </Section>
          )}

          {step === 3 && (
            <Section
              title="Проверка"
              description="Посмотрите итог справа: кому уйдёт, что увидят и когда. Перед каждым сообщением правила канала и отказ проверятся ещё раз."
              className="mb-0"
            >
              <dl className="divide-y divide-line border-y border-line text-sm">
                <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-3">
                  <dt className="text-steel">Название</dt>
                  <dd className="font-medium wrap-anywhere">{name.trim()}</dd>
                </div>
                <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-3">
                  <dt className="text-steel">Получат</dt>
                  <dd className="font-semibold tnum">
                    {count(eligible)} {plural(eligible, "покупатель", "покупателя", "покупателей")}
                  </dd>
                </div>
                <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-3">
                  <dt className="text-steel">Язык</dt>
                  <dd>{lang === "kk" ? "Казахский" : "Русский"}</dd>
                </div>
              </dl>

              {selectedTemplate && (activePreview?.via_template ?? 0) > 0 && (
                <div className="mt-5">
                  <h3 className="text-base">Шаблон для тех, кто давно не писал</h3>
                  <p className="mt-1 mb-3 text-sm text-steel">
                    {count(activePreview?.via_template ?? 0)}{" "}
                    {plural(
                      activePreview?.via_template ?? 0,
                      "покупатель WhatsApp получит",
                      "покупателя WhatsApp получат",
                      "покупателей WhatsApp получат",
                    )}{" "}
                    этот шаблон вместо текста.
                  </p>
                  <TemplatePreview
                    body={selectedTemplate.body}
                    lang={selectedTemplate.lang === "kk" ? "kk" : "ru"}
                    category={selectedTemplate.category}
                  />
                </div>
              )}

              {eligible === 0 && (
                <Notice kind="info" className="mt-4">
                  По этим условиям некому отправить сообщение. Вернитесь к шагу «Кому» и измените
                  условия.
                </Notice>
              )}

              <div className="mt-4">
                <FormError error={submitError} />
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
                <Button variant="secondary" onClick={() => goStep(2)}>
                  Назад
                </Button>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    loading={saving}
                    onClick={() => void saveDraftAndExit()}
                  >
                    Сохранить черновик
                  </Button>
                  <Button
                    disabled={eligible === 0 || previewLoading}
                    onClick={() => {
                      setSubmitError(null);
                      setConfirmOpen(true);
                    }}
                  >
                    <Send aria-hidden />
                    Отправить рассылку
                  </Button>
                </div>
              </div>
            </Section>
          )}
        </div>
        {summary}
      </div>

      {confirmOpen && (
        <Modal title="Подтвердите отправку" busy={sending} onClose={() => setConfirmOpen(false)}>
          <p className="text-sm text-ink">
            Отправить рассылку «{name.trim()}»{" "}
            <strong className="tnum">
              {count(eligible)} {recipientsWord}
            </strong>
            ?
          </p>
          <p className="mt-2 text-xs text-steel">
            Перед отправкой каждому покупателю правила канала и отказ проверятся ещё раз.
          </p>
          <div className="mt-3">
            <FormError error={submitError} />
          </div>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button variant="secondary" disabled={sending} onClick={() => setConfirmOpen(false)}>
              Отмена
            </Button>
            <Button loading={sending} onClick={() => void confirmAndSend()}>
              Отправить {count(eligible)} {recipientsWord}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
