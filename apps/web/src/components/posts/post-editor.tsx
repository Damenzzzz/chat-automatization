"use client";

import { Download, ImageUp, Send, Sparkles, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import useSWR from "swr";

import { usePostSettings } from "@/components/posts/channel-panel";
import {
  PLATFORMS,
  PUBLISH_ERRORS,
  fullText,
  localInput,
  parseHashtags,
} from "@/components/posts/labels";
import { StatusBadge, kindLabel } from "@/components/posts/post-calendar";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { CopyButton } from "@/components/ui/copy";
import { SelectField, TextArea, TextField } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { FormError, LoadError, Loading, Section } from "@/components/ui/page";
import { api, apiFetch, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { fullDate, money } from "@/lib/format";

type Post = Schemas["PostOut"];

const EDITABLE = ["idea", "draft", "scheduled", "failed", "cancelled"];

export function imageSrc(post: Post): string | null {
  if (post.image_source === "product") return post.image_url;
  if (post.image_version) return `/api/posts/${post.id}/image?v=${post.image_version}`;
  return null;
}

async function uploadImage(postId: string, file: File): Promise<Post> {
  const body = new FormData();
  body.append("file", file);
  const response = await apiFetch(
    new Request(`/api/posts/${postId}/image/upload`, { method: "POST", body }),
  );
  const json: unknown = await response.json().catch(() => ({}));
  return unwrap(
    Promise.resolve(response.ok ? { data: json as Post, response } : { error: json, response }),
  );
}

export function PostEditor({
  postId,
  isOwner,
  onBack,
  onChanged,
}: {
  postId: string;
  isOwner: boolean;
  onBack: () => void;
  onChanged: () => void;
}) {
  const [notice, setNotice] = useState<string | null>(null);
  const { data, error, isLoading, mutate } = useSWR(`/posts/${postId}`, () =>
    unwrap(api.GET("/posts/{post_id}", { params: { path: { post_id: postId } } })),
  );

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Button variant="secondary" onClick={onBack}>
          К плану
        </Button>
      </div>
      {isLoading && !data && <Loading />}
      {error ? <LoadError error={error} retry={() => void mutate()} /> : null}
      {data && (
        <EditorBody
          key={data.updated_at}
          post={data}
          isOwner={isOwner}
          notice={notice}
          setNotice={setNotice}
          onSaved={(post) => {
            void mutate(post, { revalidate: false });
            onChanged();
          }}
          onDeleted={() => {
            onChanged();
            onBack();
          }}
        />
      )}
    </div>
  );
}

function EditorBody({
  post,
  isOwner,
  notice,
  setNotice,
  onSaved,
  onDeleted,
}: {
  post: Post;
  isOwner: boolean;
  notice: string | null;
  setNotice: (value: string | null) => void;
  onSaved: (post: Post) => void;
  onDeleted: () => void;
}) {
  const settings = usePostSettings().data;
  const editable = isOwner && EDITABLE.includes(post.status);
  const [topic, setTopic] = useState(post.topic);
  const [body, setBody] = useState(post.body);
  const [tags, setTags] = useState(post.hashtags.join(" "));
  const [lang, setLang] = useState(post.lang);
  const [when, setWhen] = useState(localInput(post.scheduled_at));
  const [platforms, setPlatforms] = useState<string[]>(
    post.platforms.length ? post.platforms : ["telegram"],
  );
  const [occasion, setOccasion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [confirm, setConfirm] = useState<"publish" | "delete" | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const scheduledIso = when ? new Date(when).toISOString() : null;
  const dirty =
    topic !== post.topic ||
    body !== post.body ||
    parseHashtags(tags).join(" ") !== post.hashtags.join(" ") ||
    lang !== post.lang ||
    when !== localInput(post.scheduled_at) ||
    platforms.join() !== (post.platforms.length ? post.platforms : ["telegram"]).join();
  const src = imageSrc(post);
  const preview = fullText(body, parseHashtags(tags));

  async function run(action: () => Promise<Post | null>, done?: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await action();
      if (done) setNotice(done);
      if (result) onSaved(result);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function saveDraft(): Promise<Post> {
    return unwrap(
      api.PATCH("/posts/{post_id}", {
        params: { path: { post_id: post.id } },
        body: {
          topic: topic.trim() || post.topic,
          body,
          hashtags: parseHashtags(tags),
          lang: lang === "kk" ? "kk" : "ru",
          platforms,
          scheduled_at: scheduledIso,
        },
      }),
    );
  }

  const path = { params: { path: { post_id: post.id } } };

  function togglePlatform(id: string) {
    setPlatforms((current) =>
      current.includes(id) ? current.filter((p) => p !== id) : [...current, id],
    );
  }

  return (
    <>
      <Section
        title={post.topic}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={post.status} />
            <span>{kindLabel(post.kind)}</span>
            {post.published_at && <span>вышел {fullDate(post.published_at)}</span>}
          </span>
        }
      >
        {post.error && (
          <Notice kind="error" className="mb-4">
            {PUBLISH_ERRORS[post.error] ?? "Пост не вышел."}
          </Notice>
        )}
        {post.reminded_at && (
          <Notice kind="success" className="mb-4">
            Напоминание для Instagram отправлено вам в Telegram {fullDate(post.reminded_at)}.
          </Notice>
        )}
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
          <div className="flex flex-col gap-4">
            <TextField
              label="Тема"
              value={topic}
              maxLength={200}
              disabled={!editable}
              onChange={(event) => setTopic(event.target.value)}
            />
            <TextArea
              label="Текст поста"
              rows={8}
              value={body}
              maxLength={2200}
              disabled={!editable}
              onChange={(event) => setBody(event.target.value)}
            />
            {editable && (
              <div className="flex flex-col gap-3 rounded-md border border-line p-3">
                <TextField
                  label="Повод"
                  optional
                  placeholder="Например: скидка 10% до воскресенья"
                  hint="Скидки и сроки помощник напишет, только если они есть здесь."
                  value={occasion}
                  maxLength={300}
                  onChange={(event) => setOccasion(event.target.value)}
                />
                <div>
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        if (dirty) await saveDraft();
                        return unwrap(
                          api.POST("/posts/{post_id}/write", {
                            ...path,
                            body: { lang: lang === "kk" ? "kk" : "ru", occasion },
                          }),
                        );
                      }, "Текст готов. Проверьте его перед публикацией.")
                    }
                  >
                    <Sparkles aria-hidden />
                    {post.body ? "Написать заново" : "Написать текст"}
                  </Button>
                </div>
              </div>
            )}
            <TextField
              label="Хэштеги"
              hint="Через пробел, до пяти."
              value={tags}
              disabled={!editable}
              onChange={(event) => setTags(event.target.value)}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <SelectField
                label="Язык"
                value={lang}
                disabled={!editable}
                onChange={(event) => setLang(event.target.value)}
              >
                <option value="ru">Русский</option>
                <option value="kk">Қазақша</option>
              </SelectField>
              <TextField
                label="Когда выйдет"
                type="datetime-local"
                value={when}
                disabled={!editable}
                onChange={(event) => setWhen(event.target.value)}
              />
            </div>
            <fieldset className="flex flex-col gap-2" disabled={!editable}>
              <legend className="mb-1 text-sm font-medium">Где выйдет</legend>
              {PLATFORMS.map((platform) => (
                <label key={platform.id} className="flex min-h-11 items-center gap-3 sm:min-h-10">
                  <input
                    type="checkbox"
                    className="size-5"
                    checked={platforms.includes(platform.id)}
                    onChange={() => togglePlatform(platform.id)}
                  />
                  <span className="text-sm">{platform.label}</span>
                </label>
              ))}
              {platforms.includes("telegram") && settings && !settings.telegram_channel_title && (
                <p className="text-sm text-steel">Telegram-канал ещё не подключён.</p>
              )}
            </fieldset>
            {post.products.length > 0 && (
              <div>
                <p className="mb-2 text-sm font-medium">Товары в посте</p>
                <ul className="flex flex-wrap gap-2">
                  {post.products.map((product) => (
                    <li key={product.id}>
                      <Chip>
                        {product.name} · {money(product.price)}
                      </Chip>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-3">
            <p className="text-sm font-medium">Как увидят подписчики</p>
            <div className="overflow-hidden rounded-md border border-line bg-paper">
              {src ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={src} alt="Картинка поста" className="aspect-[4/5] w-full object-cover" />
              ) : (
                <div className="flex aspect-[4/5] items-center justify-center bg-mist p-6 text-center text-sm text-steel">
                  Картинки пока нет
                </div>
              )}
              <p className="p-3 text-sm break-words whitespace-pre-line">
                {preview || "Текста пока нет"}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {preview && <CopyButton value={preview} label="Скопировать текст" />}
              {src && (
                <a
                  href={src}
                  download={`post-${post.id}.jpg`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-h-11 items-center gap-2 rounded-md border border-line bg-paper px-4 text-sm font-semibold hover:bg-mist sm:min-h-10"
                >
                  <Download className="size-4" aria-hidden />
                  Скачать картинку
                </a>
              )}
            </div>
            {editable && (
              <div className="flex flex-col gap-2 rounded-md border border-line p-3">
                <p className="text-sm font-medium">Картинка</p>
                <input
                  ref={fileInput}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="sr-only"
                  aria-label="Фото с устройства"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void run(() => uploadImage(post.id, file));
                  }}
                />
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => fileInput.current?.click()}
                >
                  <ImageUp aria-hidden />
                  Загрузить фото
                </Button>
                {post.products.map((product) => (
                  <div key={product.id} className="flex flex-wrap gap-2">
                    {product.image && (
                      <Button
                        variant="secondary"
                        disabled={busy}
                        onClick={() =>
                          void run(() =>
                            unwrap(
                              api.POST("/posts/{post_id}/image/product", {
                                ...path,
                                body: { product_id: product.id },
                              }),
                            ),
                          )
                        }
                      >
                        Фото «{product.name}»
                      </Button>
                    )}
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() =>
                        void run(() =>
                          unwrap(
                            api.POST("/posts/{post_id}/image/card", {
                              ...path,
                              body: { product_id: product.id },
                            }),
                          ),
                        )
                      }
                    >
                      Карточка с ценой «{product.name}»
                    </Button>
                  </div>
                ))}
                {src && (
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      void run(() => unwrap(api.DELETE("/posts/{post_id}/image", path)))
                    }
                  >
                    Убрать картинку
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>

        {notice && (
          <Notice kind="success" className="mt-4">
            {notice}
          </Notice>
        )}
        {error ? (
          <div className="mt-4">
            <FormError error={error} />
          </div>
        ) : null}

        {isOwner && (
          <div className="mt-6 flex flex-wrap gap-2 border-t border-line pt-4">
            {editable && (
              <>
                <Button disabled={busy || !dirty} onClick={() => void run(saveDraft, "Сохранено.")}>
                  Сохранить
                </Button>
                <Button
                  variant="secondary"
                  disabled={busy || !when || platforms.length === 0}
                  onClick={() =>
                    void run(async () => {
                      if (dirty) await saveDraft();
                      return unwrap(
                        api.POST("/posts/{post_id}/schedule", {
                          ...path,
                          body: { scheduled_at: scheduledIso ?? "", platforms },
                        }),
                      );
                    }, "Пост запланирован.")
                  }
                >
                  Запланировать
                </Button>
                <Button
                  variant="secondary"
                  disabled={busy || platforms.length === 0}
                  onClick={() => setConfirm("publish")}
                >
                  <Send aria-hidden />
                  Опубликовать сейчас
                </Button>
              </>
            )}
            {post.status === "scheduled" && (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  void run(
                    () => unwrap(api.POST("/posts/{post_id}/cancel", path)),
                    "Публикация отменена.",
                  )
                }
              >
                Снять с публикации
              </Button>
            )}
            {editable && (
              <Button variant="danger" disabled={busy} onClick={() => setConfirm("delete")}>
                <Trash2 aria-hidden />
                Удалить
              </Button>
            )}
          </div>
        )}
      </Section>

      {confirm === "publish" && (
        <Modal title="Опубликовать сейчас?" onClose={() => setConfirm(null)} busy={busy}>
          <div className="flex flex-col gap-3 text-sm">
            {platforms.includes("telegram") && (
              <p>
                Пост сразу выйдет в Telegram-канал
                {settings?.telegram_channel_title ? ` «${settings.telegram_channel_title}»` : ""}.
              </p>
            )}
            {platforms.includes("instagram") && (
              <p>В Instagram сами не публикуем: пришлём вам в Telegram картинку и текст.</p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" disabled={busy} onClick={() => setConfirm(null)}>
                Отмена
              </Button>
              <Button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    if (dirty) await saveDraft();
                    const result = await unwrap(
                      api.POST("/posts/{post_id}/publish", {
                        ...path,
                        body: { confirm: true, platforms },
                      }),
                    );
                    setConfirm(null);
                    return result;
                  }, "Пост отправлен на публикацию.").finally(() => setConfirm(null))
                }
              >
                Опубликовать
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {confirm === "delete" && (
        <Modal title="Удалить пост?" onClose={() => setConfirm(null)} busy={busy}>
          <p className="text-sm">Текст и картинка этого поста удалятся из плана.</p>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button variant="secondary" disabled={busy} onClick={() => setConfirm(null)}>
              Отмена
            </Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await unwrap(api.DELETE("/posts/{post_id}", path));
                  setConfirm(null);
                  onDeleted();
                  return null;
                }).finally(() => setConfirm(null))
              }
            >
              Удалить
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
