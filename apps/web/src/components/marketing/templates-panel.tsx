"use client";

import { Plus, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import useSWR from "swr";

import {
  META_PRICE_NOTE,
  TEMPLATE_BODY_LIMIT,
  TEMPLATE_CATEGORY,
  TEMPLATE_OPT_OUT_BUTTON,
  TEMPLATE_NEXT,
  TEMPLATE_STATUS,
  renderTemplatePreview,
  templateProblems,
} from "@/components/marketing/labels";
import { Button, buttonVariants } from "@/components/ui/button";
import { SelectField, TextArea, TextField } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Empty, FormError, LoadError, Loading, Section } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { apiMessage, unwrap } from "@/lib/api/errors";
import { cn } from "@/lib/utils";

type Template = Schemas["TemplateOut"];
type Lang = "ru" | "kk";
type Category = "MARKETING" | "UTILITY";

const EDITABLE = new Set(["draft", "rejected"]);

function StatusBadge({ status }: { status: string }) {
  const tone =
    status === "approved"
      ? "bg-sky-soft text-ink"
      : status === "pending"
        ? "bg-sun-soft text-ink"
        : status === "rejected" || status === "paused" || status === "disabled"
          ? "bg-alert-soft text-alert"
          : "bg-haze text-steel";
  return (
    <span className={cn("inline-flex rounded-sm px-2 py-0.5 text-xs font-medium", tone)}>
      {TEMPLATE_STATUS[status] ?? status}
    </span>
  );
}

export function TemplatePreview({
  body,
  lang,
  category,
}: {
  body: string;
  lang: Lang;
  category: string;
}) {
  return (
    <div className="max-w-md rounded-[18px] bg-canvas p-3 text-sm text-ink">
      <p className="rounded-[14px] rounded-tl-[4px] bg-paper px-3 py-2 whitespace-pre-wrap">
        {renderTemplatePreview(body, "Айгерим", lang) || "…"}
      </p>
      {category === "MARKETING" && (
        <p className="mt-1 rounded-[14px] bg-paper px-3 py-2 text-center font-medium text-sky-deep">
          {TEMPLATE_OPT_OUT_BUTTON[lang]}
        </p>
      )}
    </div>
  );
}

function TemplateForm({
  initial,
  channels,
  onSaved,
  onCancel,
}: {
  initial: Template | null;
  channels: Schemas["ChannelOut"][];
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [channelId, setChannelId] = useState(initial?.channel_id ?? channels[0]?.id ?? "");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [lang, setLang] = useState<Lang>(initial?.lang === "kk" ? "kk" : "ru");
  const [category, setCategory] = useState<Category>(
    initial?.category === "UTILITY" ? "UTILITY" : "MARKETING",
  );
  const [body, setBody] = useState(initial?.body ?? "");
  const [busy, setBusy] = useState<"save" | "submit" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [touched, setTouched] = useState(false);

  const problems = templateProblems(body);
  const bodyError = touched && problems.length ? apiMessage(problems[0]) : null;
  const titleError = touched && !title.trim() ? "Назовите шаблон, чтобы найти его в списке." : null;

  async function save(event: FormEvent<HTMLFormElement>, submit: boolean) {
    event.preventDefault();
    setTouched(true);
    if (problems.length || !title.trim()) return;
    setBusy(submit ? "submit" : "save");
    setError(null);
    try {
      const saved = initial
        ? await unwrap(
            api.PATCH("/templates/{template_id}", {
              params: { path: { template_id: initial.id } },
              body: {
                title: title.trim(),
                body: body.trim(),
                category,
                ...(initial.submitted ? {} : { lang }),
              },
            }),
          )
        : await unwrap(
            api.POST("/templates", {
              body: { channel_id: channelId, title: title.trim(), lang, category, body },
            }),
          );
      if (submit) {
        await unwrap(
          api.POST("/templates/{template_id}/submit", {
            params: { path: { template_id: saved.id } },
          }),
        );
      }
      onSaved();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(null);
    }
  }

  const submitRef = useRef(false);

  return (
    <form
      noValidate
      onSubmit={(event) => void save(event, submitRef.current)}
      className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]"
    >
      <div className="flex flex-col gap-4">
        {!initial && channels.length > 1 && (
          <SelectField
            label="Номер WhatsApp"
            value={channelId}
            onChange={(event) => setChannelId(event.target.value)}
          >
            {channels.map((channel) => (
              <option key={channel.id} value={channel.id}>
                {channel.name ?? "WhatsApp"}
              </option>
            ))}
          </SelectField>
        )}
        <TextField
          label="Название для себя"
          hint="Покупатель его не увидит."
          value={title}
          maxLength={200}
          error={titleError}
          onChange={(event) => setTitle(event.target.value)}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label="Язык"
            value={lang}
            disabled={initial?.submitted}
            hint={initial?.submitted ? "Язык отправленного шаблона не меняется." : undefined}
            onChange={(event) => setLang(event.target.value === "kk" ? "kk" : "ru")}
          >
            <option value="ru">Русский</option>
            <option value="kk">Қазақша</option>
          </SelectField>
          <SelectField
            label="Вид"
            value={category}
            onChange={(event) =>
              setCategory(event.target.value === "UTILITY" ? "UTILITY" : "MARKETING")
            }
          >
            {Object.entries(TEMPLATE_CATEGORY).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </SelectField>
        </div>
        <TextArea
          label="Текст"
          hint="Можно вставить {имя}, но не в самом начале и не в самом конце. Без имени подставим «друзья»."
          rows={6}
          value={body}
          maxLength={TEMPLATE_BODY_LIMIT}
          error={bodyError}
          onChange={(event) => setBody(event.target.value)}
        />
        {category === "MARKETING" && (
          <p className="text-sm text-steel">
            Meta проверяет рекламные шаблоны строже. Под текстом будет кнопка «
            {TEMPLATE_OPT_OUT_BUTTON[lang]}»: нажатие отписывает покупателя от рассылок.
          </p>
        )}
        <FormError error={error} />
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            loading={busy === "submit"}
            disabled={busy !== null}
            onClick={() => {
              submitRef.current = true;
            }}
          >
            Отправить на проверку
          </Button>
          <Button
            type="submit"
            variant="secondary"
            loading={busy === "save"}
            disabled={busy !== null}
            onClick={() => {
              submitRef.current = false;
            }}
          >
            Сохранить черновик
          </Button>
          <Button variant="ghost" disabled={busy !== null} onClick={onCancel}>
            Отмена
          </Button>
        </div>
      </div>
      <aside className="flex flex-col gap-2">
        <p className="text-sm font-medium">Как увидит покупатель</p>
        <TemplatePreview body={body} lang={lang} category={category} />
      </aside>
    </form>
  );
}

function TemplateCard({
  template,
  isOwner,
  onEdit,
  onChanged,
}: {
  template: Template;
  isOwner: boolean;
  onEdit: () => void;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<"submit" | "refresh" | "delete" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const editable = EDITABLE.has(template.status);

  async function run(kind: "submit" | "refresh" | "delete") {
    setBusy(kind);
    setError(null);
    try {
      const path = { params: { path: { template_id: template.id } } };
      if (kind === "submit") await unwrap(api.POST("/templates/{template_id}/submit", path));
      if (kind === "refresh") await unwrap(api.POST("/templates/{template_id}/refresh", path));
      if (kind === "delete") await unwrap(api.DELETE("/templates/{template_id}", path));
      setConfirmDelete(false);
      onChanged();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(null);
    }
  }

  return (
    <li className="grid gap-4 p-5 sm:p-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="text-lg wrap-anywhere">{template.title}</h3>
          <StatusBadge status={template.status} />
        </div>
        <p className="mt-1 flex flex-wrap gap-x-3 text-sm text-steel">
          <span>{template.channel_name ?? "WhatsApp"}</span>
          <span>{template.lang === "kk" ? "қазақша" : "русский"}</span>
          <span>{TEMPLATE_CATEGORY[template.category] ?? template.category}</span>
        </p>
        {TEMPLATE_NEXT[template.status] && (
          <p className="mt-3 max-w-xl text-sm">{TEMPLATE_NEXT[template.status]}</p>
        )}
        {template.rejection_reason && (
          <Notice kind="error" className="mt-3">
            {template.status === "rejected"
              ? `Причина отказа: ${template.rejection_reason}`
              : template.rejection_reason}
          </Notice>
        )}
        <div className="mt-2">
          <FormError error={error} />
        </div>
        {isOwner && (
          <div className="mt-3 flex flex-wrap gap-2">
            {editable && (
              <>
                <Button loading={busy === "submit"} onClick={() => void run("submit")}>
                  Отправить на проверку
                </Button>
                <Button variant="secondary" onClick={onEdit}>
                  Изменить
                </Button>
                <Button variant="ghost" onClick={() => setConfirmDelete(true)}>
                  Удалить
                </Button>
              </>
            )}
            {template.submitted && (
              <Button
                variant="secondary"
                loading={busy === "refresh"}
                onClick={() => void run("refresh")}
              >
                <RefreshCw aria-hidden />
                Обновить статус
              </Button>
            )}
          </div>
        )}
      </div>
      <TemplatePreview
        body={template.body}
        lang={template.lang === "kk" ? "kk" : "ru"}
        category={template.category}
      />
      {confirmDelete && (
        <Modal
          title="Удалить шаблон?"
          busy={busy === "delete"}
          onClose={() => setConfirmDelete(false)}
        >
          <p className="text-sm text-steel">
            Шаблон пропадёт из списка Satushy. Рассылки, которые его выбрали, станут без шаблона.
          </p>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirmDelete(false)}>
              Оставить
            </Button>
            <Button variant="danger" loading={busy === "delete"} onClick={() => void run("delete")}>
              Удалить
            </Button>
          </div>
        </Modal>
      )}
    </li>
  );
}

export function TemplatesPanel({ isOwner }: { isOwner: boolean }) {
  const templates = useSWR("/templates", () => unwrap(api.GET("/templates")));
  const channels = useSWR(isOwner ? "/channels" : null, () => unwrap(api.GET("/channels")));
  const [editing, setEditing] = useState<Template | "new" | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  const whatsapp = (channels.data ?? []).filter((channel) => channel.type === "whatsapp");

  function open(target: Template | "new") {
    openerRef.current = document.activeElement as HTMLElement | null;
    setEditing(target);
  }

  function close() {
    setEditing(null);
    requestAnimationFrame(() => openerRef.current?.focus());
  }

  function changed() {
    close();
    void templates.mutate();
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="max-w-3xl text-sm">
        <p>
          Покупателю, который не писал больше 23 часов, WhatsApp разрешает отправить только шаблон,
          заранее одобренный Meta. Напишите текст, отправьте на проверку и выберите шаблон в
          рассылке.
        </p>
        <p className="mt-1 text-steel">{META_PRICE_NOTE}</p>
      </div>

      {editing ? (
        <Section title={editing === "new" ? "Новый шаблон" : "Изменить шаблон"} className="mb-0">
          <TemplateForm
            initial={editing === "new" ? null : editing}
            channels={whatsapp}
            onSaved={changed}
            onCancel={close}
          />
        </Section>
      ) : (
        isOwner &&
        whatsapp.length > 0 && (
          <div>
            <Button onClick={() => open("new")}>
              <Plus aria-hidden />
              Новый шаблон
            </Button>
          </div>
        )
      )}

      {templates.isLoading && !templates.data && <Loading label="Загружаем шаблоны" />}
      {templates.error ? (
        <LoadError error={templates.error} retry={() => void templates.mutate()} />
      ) : null}
      {channels.error ? (
        <LoadError error={channels.error} retry={() => void channels.mutate()} />
      ) : null}

      {templates.data && templates.data.length === 0 && !editing && (
        <Empty
          title="Шаблонов пока нет"
          action={
            isOwner && channels.data && whatsapp.length === 0 ? (
              <Link href="/channels" className={buttonVariants({ variant: "secondary" })}>
                Подключить WhatsApp
              </Link>
            ) : undefined
          }
        >
          {isOwner && channels.data && whatsapp.length === 0
            ? "Шаблоны нужны только для WhatsApp. Сначала подключите номер."
            : "Напишите текст, отправьте его на проверку в Meta, и после одобрения выберите шаблон в рассылке."}
        </Empty>
      )}

      {templates.data && templates.data.length > 0 && (
        <ul className="divide-y divide-line panel">
          {templates.data.map((template) => (
            <TemplateCard
              key={template.id}
              template={template}
              isOwner={isOwner}
              onEdit={() => open(template)}
              onChanged={() => void templates.mutate()}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
