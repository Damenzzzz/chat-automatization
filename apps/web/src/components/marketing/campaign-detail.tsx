"use client";

import { ArrowLeft, Pencil, Square } from "lucide-react";
import { useState } from "react";
import useSWR, { useSWRConfig } from "swr";

import { CHANNEL_NAMES } from "@/components/dialogs/labels";
import {
  CAMPAIGN_STATUS,
  FAIL_REASON_LABELS,
  SKIP_REASON_LABELS,
  TEMPLATE_STATUS,
  renderPreviewText,
} from "@/components/marketing/labels";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { FormError, LoadError, Loading, Section } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, fullDate, money } from "@/lib/format";

function MetricCard({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="rounded-lg border border-line bg-paper p-4">
      <p className="text-xs text-steel">{label}</p>
      <p className="display mt-1 text-2xl tnum">{value}</p>
      {detail && <p className="mt-0.5 text-xs text-steel tnum">{detail}</p>}
    </div>
  );
}

function AudienceSummary({ filter }: { filter: Schemas["AudienceFilter"] }) {
  const parts: string[] = [];
  if (filter.channels && filter.channels.length > 0) {
    parts.push(`Каналы: ${filter.channels.map((c) => CHANNEL_NAMES[c] ?? c).join(", ")}`);
  } else {
    parts.push("Каналы: все");
  }
  if (filter.tags && filter.tags.length > 0) {
    parts.push(`Метки: ${filter.tags.join(", ")}`);
  }
  if (filter.last_contact_max_days !== null && filter.last_contact_max_days !== undefined) {
    parts.push(`Писали не раньше ${filter.last_contact_max_days} дн. назад`);
  }
  if (filter.last_contact_min_days !== null && filter.last_contact_min_days !== undefined) {
    parts.push(`Писали не позже ${filter.last_contact_min_days} дн. назад`);
  }
  if (filter.has_leads === true) parts.push("Только с заявками");
  if (filter.has_leads === false) parts.push("Только без заявок");

  return (
    <ul className="flex flex-col gap-1 text-sm text-steel">
      {parts.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

export function CampaignDetail({
  campaignId,
  isOwner,
  onBack,
  onEdit,
}: {
  campaignId: string;
  isOwner: boolean;
  onBack: () => void;
  onEdit: (campaign: Schemas["CampaignDetail"]) => void;
}) {
  const { mutate: mutateGlobal } = useSWRConfig();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<unknown>(null);

  const { data, error, isLoading, mutate } = useSWR(
    `/campaigns/${campaignId}`,
    () =>
      unwrap(
        api.GET("/campaigns/{campaign_id}", {
          params: { path: { campaign_id: campaignId } },
        }),
      ),
    {
      refreshInterval: (latest) =>
        latest && (latest.status === "sending" || latest.status === "scheduled") ? 5000 : 0,
    },
  );

  async function stopCampaign() {
    setCancelling(true);
    setCancelError(null);
    try {
      const updated = await unwrap(
        api.POST("/campaigns/{campaign_id}/cancel", {
          params: { path: { campaign_id: campaignId } },
        }),
      );
      void mutate(updated, { revalidate: false });
      void mutateGlobal((key) => typeof key === "string" && key.startsWith("/campaigns"));
      setConfirmCancel(false);
    } catch (failure) {
      setCancelError(failure);
    } finally {
      setCancelling(false);
    }
  }

  if (isLoading && !data) return <Loading />;
  if (error) return <LoadError error={error} retry={() => void mutate()} />;
  if (!data) return null;

  const stats = data.stats;
  const skipEntries = Object.entries(stats.skip_reasons ?? {});
  const failEntries = Object.entries(stats.fail_reasons ?? {});
  const lang = data.lang === "kk" ? "kk" : "ru";
  const canCancel = isOwner && (data.status === "sending" || data.status === "scheduled");

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="ghost" onClick={onBack}>
          <ArrowLeft aria-hidden />
          Все рассылки
        </Button>
        <div className="flex flex-wrap gap-2">
          {isOwner && data.status === "draft" && (
            <Button variant="secondary" onClick={() => onEdit(data)}>
              <Pencil aria-hidden />
              Изменить и отправить
            </Button>
          )}
          {canCancel && (
            <Button variant="danger" onClick={() => setConfirmCancel(true)}>
              <Square aria-hidden />
              Остановить рассылку
            </Button>
          )}
        </div>
      </div>

      <section className="panel p-5 sm:p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 className="text-xl break-words">{data.name}</h2>
          <span className="text-sm font-medium text-steel">
            {CAMPAIGN_STATUS[data.status] ?? data.status}
          </span>
        </div>
        <p className="mt-1 text-sm text-steel tnum">
          {data.sent_at
            ? `Запущена ${fullDate(data.sent_at)}`
            : data.scheduled_at
              ? `Запланирована на ${fullDate(data.scheduled_at)}`
              : `Создана ${fullDate(data.created_at)}`}
        </p>
        {data.template && (
          <p className="mt-2 text-sm text-steel">
            Шаблон WhatsApp для тех, кто давно не писал: {data.template.title} ·{" "}
            {TEMPLATE_STATUS[data.template.status] ?? data.template.status}
            {stats.sent_via_template > 0 &&
              `, отправлено шаблоном: ${count(stats.sent_via_template)}`}
          </p>
        )}
        {data.status === "scheduled" && data.scheduled_at && (
          <Notice kind="info" className="mt-4">
            Рассылка ждёт окончания тихих часов и начнётся {fullDate(data.scheduled_at)}.
          </Notice>
        )}
      </section>

      {data.status !== "draft" && (
        <Section title="Итоги рассылки">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            <MetricCard label="Отправлено" value={count(stats.sent)} />
            <MetricCard label="Не дошло или неизвестно" value={count(stats.failed)} />
            <MetricCard label="Пропущено" value={count(stats.skipped)} />
            <MetricCard label="Ответили за 3 дня после рассылки" value={count(stats.replied_3d)} />
            <MetricCard
              label="Заявки за 3 дня после рассылки"
              value={count(stats.leads_3d)}
              detail={
                stats.leads_3d > 0 ? `На сумму ${money(stats.leads_3d_total_kzt)}` : undefined
              }
            />
            <MetricCard label="Отказались от рассылок" value={count(stats.opted_out)} />
          </div>

          {failEntries.length > 0 && (
            <div className="mt-4 border-t border-line pt-4">
              <p className="mb-2 text-sm font-medium text-ink">Почему часть сообщений не дошла</p>
              <ul className="flex flex-col gap-1.5 text-sm">
                {failEntries.map(([reason, amount]) => (
                  <li key={reason} className="flex items-baseline justify-between gap-3">
                    <span className="text-steel">{FAIL_REASON_LABELS[reason] ?? reason}</span>
                    <span className="shrink-0 font-medium tnum">{count(amount)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {skipEntries.length > 0 && (
            <div className="mt-4 border-t border-line pt-4">
              <p className="mb-2 text-sm font-medium text-ink">
                Почему часть покупателей пропустили
              </p>
              <ul className="flex flex-col gap-1.5 text-sm">
                {skipEntries.map(([reason, amount]) => (
                  <li key={reason} className="flex items-baseline justify-between gap-3">
                    <span className="text-steel">{SKIP_REASON_LABELS[reason] ?? reason}</span>
                    <span className="shrink-0 font-medium tnum">{count(amount)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Section>
      )}

      <Section title="Текст сообщения">
        <div className="max-w-xl rounded-2xl bg-sky-soft p-4 text-sm whitespace-pre-wrap text-ink">
          {renderPreviewText(data.body, "Айгерим", lang)}
        </div>
        <p className="mt-2 text-xs text-steel">
          Язык: {lang === "kk" ? "казахский" : "русский"}. Показан пример с именем «Айгерим».
        </p>
      </Section>

      <Section title="Аудитория">
        <AudienceSummary filter={data.audience_filter} />
      </Section>

      {confirmCancel && (
        <Modal
          title="Остановить рассылку?"
          busy={cancelling}
          onClose={() => setConfirmCancel(false)}
        >
          <p className="text-sm text-steel">
            Покупателям, которым сообщение ещё не ушло, оно отправлено не будет. Уже отправленные
            сообщения останутся в диалогах.
          </p>
          <div className="mt-4">
            <FormError error={cancelError} />
          </div>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button
              variant="secondary"
              disabled={cancelling}
              onClick={() => setConfirmCancel(false)}
            >
              Не останавливать
            </Button>
            <Button variant="danger" loading={cancelling} onClick={() => void stopCampaign()}>
              Остановить
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
