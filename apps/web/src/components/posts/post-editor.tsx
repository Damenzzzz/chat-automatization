"use client";

import { Check, ChevronLeft, Download, ImageUp, Send, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import useSWR from "swr";

import { usePostSettings } from "@/components/posts/channel-panel";
import {
  PLATFORMS,
  PUBLISH_ERRORS,
  fullText,
  STAGES,
  localInput,
  parseHashtags,
  stagesDone,
} from "@/components/posts/labels";
import { InstagramPreview, TelegramPreview } from "@/components/posts/post-preview";
import { useSession } from "@/components/shell/session";
import { StatusBadge, kindLabel } from "@/components/posts/post-calendar";
import { Button, buttonVariants } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { CopyButton } from "@/components/ui/copy";
import { SelectField, TextArea, TextField } from "@/components/ui/field";
import { confirmLeave, useUnsavedGuard } from "@/components/ui/form-footer";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { FormError, LoadError, Loading } from "@/components/ui/page";
import { MissingRecord } from "@/components/ui/missing-record";
import { api, apiFetch, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { isMissing } from "@/lib/record-param";
import { fullDate, money } from "@/lib/format";
import { cn } from "@/lib/utils";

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
  /** Пока в форме есть правки, свежая версия с сервера их не затирает. */
  const editingRef = useRef(false);
  const { data, error, isLoading, mutate } = useSWR(
    `/posts/${postId}`,
    () => unwrap(api.GET("/posts/{post_id}", { params: { path: { post_id: postId } } })),
    { isPaused: () => editingRef.current },
  );

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Button variant="ghost" className="-ml-3" onClick={() => confirmLeave() && onBack()}>
          <ChevronLeft aria-hidden />К плану
        </Button>
      </div>
      {isLoading && !data && <Loading />}
      {isMissing(error) ? (
        <MissingRecord title="Такого поста нет">
          Его могли удалить, или ссылка ведёт в другой магазин.
        </MissingRecord>
      ) : error ? (
        <LoadError error={error} retry={() => void mutate()} />
      ) : null}
      {data && (
        <EditorBody
          key={data.updated_at}
          editingRef={editingRef}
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
  editingRef,
  isOwner,
  notice,
  setNotice,
  onSaved,
  onDeleted,
}: {
  post: Post;
  editingRef: RefObject<boolean>;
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
  const [view, setView] = useState(platforms[0] ?? "telegram");
  const { shop } = useSession();

  const scheduledIso = when ? new Date(when).toISOString() : null;
  const dirty =
    topic !== post.topic ||
    body !== post.body ||
    parseHashtags(tags).join(" ") !== post.hashtags.join(" ") ||
    lang !== post.lang ||
    when !== localInput(post.scheduled_at) ||
    platforms.join() !== (post.platforms.length ? post.platforms : ["telegram"]).join();
  useUnsavedGuard(dirty && !busy);
  useEffect(() => {
    editingRef.current = dirty;
    return () => {
      editingRef.current = false;
    };
  }, [dirty, editingRef]);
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

  // Любая правка запланированного поста возвращает его в черновики.
  const savedNotice =
    post.status === "scheduled"
      ? "Правки сохранены, но пост снят с расписания. Запланируйте его снова."
      : "Сохранено.";

  /** Картинка возвращает пост целиком: набранный текст сохраняем раньше. */
  function keeping(action: () => Promise<Post>) {
    return async () => {
      if (!dirty) return action();
      await saveDraft();
      const saved = await action();
      setNotice(savedNotice);
      return saved;
    };
  }

  function togglePlatform(id: string) {
    setPlatforms((current) =>
      current.includes(id) ? current.filter((p) => p !== id) : [...current, id],
    );
  }

  const done = stagesDone(post);
  const current = STAGES.find((stage) => !done[stage.id])?.id;
  const shopName = shop?.name ?? "Ваш магазин";
  const channelName = settings?.telegram_channel_title ?? shopName;
  const shown = platforms.includes(view) || platforms.length === 0 ? view : platforms[0];
  const time = when
    ? new Date(when).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })
    : "без срока";

  return (
    <>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] xl:grid-cols-[minmax(0,1fr)_26rem]">
        <div className="min-w-0">
          <div className="mb-5">
            <p className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-steel">
              <StatusBadge status={post.status} />
              <span>{kindLabel(post.kind)}</span>
              {post.published_at && <span>вышел {fullDate(post.published_at)}</span>}
            </p>
            <h2 className="text-2xl wrap-anywhere sm:text-[2rem] sm:leading-10">{post.topic}</h2>
            <ol aria-label="Путь поста" className="mt-4 flex flex-wrap gap-x-1 gap-y-2">
              {STAGES.map((stage) => (
                <li
                  key={stage.id}
                  aria-current={current === stage.id ? "step" : undefined}
                  className={cn(
                    "flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm",
                    done[stage.id]
                      ? "text-ink"
                      : current === stage.id
                        ? "bg-sun-soft font-semibold text-ink"
                        : "text-steel",
                  )}
                >
                  {done[stage.id] ? (
                    <Check className="size-4 text-sky-deep" aria-label="готово" />
                  ) : null}
                  {stage.label}
                </li>
              ))}
            </ol>
          </div>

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

          <div className="divide-y divide-line panel">
            <section aria-labelledby="post-text" className="flex flex-col gap-4 p-5 sm:p-6">
              <h3 id="post-text" className="text-lg">
                Текст
              </h3>
              <TextField
                label="Тема"
                value={topic}
                maxLength={200}
                disabled={!editable}
                onChange={(event) => setTopic(event.target.value)}
              />
              {editable && (
                <div className="flex flex-col gap-3 rounded-[14px] bg-canvas p-3 sm:flex-row sm:items-end">
                  <div className="min-w-0 flex-1">
                    <TextField
                      label="Повод"
                      optional
                      placeholder="Например: скидка 10% до воскресенья"
                      hint="Скидки и сроки помощник напишет, только если они есть здесь."
                      value={occasion}
                      maxLength={300}
                      onChange={(event) => setOccasion(event.target.value)}
                    />
                  </div>
                  <Button
                    variant={post.body ? "secondary" : "primary"}
                    className="sm:mb-6"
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
              )}
              <TextArea
                label="Текст поста"
                rows={8}
                value={body}
                maxLength={2200}
                disabled={!editable}
                onChange={(event) => setBody(event.target.value)}
              />
              <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
                <TextField
                  label="Хэштеги"
                  hint="Через пробел, до пяти."
                  value={tags}
                  disabled={!editable}
                  onChange={(event) => setTags(event.target.value)}
                />
                <SelectField
                  label="Язык"
                  value={lang}
                  disabled={!editable}
                  onChange={(event) => setLang(event.target.value)}
                >
                  <option value="ru">Русский</option>
                  <option value="kk">Қазақша</option>
                </SelectField>
              </div>
              {post.products.length > 0 && (
                <div>
                  <p className="mb-2 text-sm font-medium">Товары в посте</p>
                  <ul className="flex flex-wrap gap-2">
                    {post.products.map((product) => (
                      <li key={product.id}>
                        <Chip>
                          {product.name}, {money(product.price)}
                        </Chip>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>

            {editable && (
              <section aria-labelledby="post-image" className="flex flex-col gap-3 p-5 sm:p-6">
                <h3 id="post-image" className="text-lg">
                  Картинка
                </h3>
                <p className="text-sm text-steel">
                  Карточка с ценой рисуется из каталога: фото товара, название, цена и имя магазина.
                </p>
                <input
                  ref={fileInput}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="sr-only"
                  aria-label="Фото с устройства"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void run(keeping(() => uploadImage(post.id, file)));
                  }}
                />
                <div className="flex flex-wrap gap-2">
                  {post.products.map((product) => (
                    <Button
                      key={`card-${product.id}`}
                      variant="secondary"
                      disabled={busy}
                      onClick={() =>
                        void run(
                          keeping(() =>
                            unwrap(
                              api.POST("/posts/{post_id}/image/card", {
                                ...path,
                                body: { product_id: product.id },
                              }),
                            ),
                          ),
                        )
                      }
                    >
                      Карточка с ценой «{product.name}»
                    </Button>
                  ))}
                  {post.products.map((product) =>
                    product.image ? (
                      <Button
                        key={`photo-${product.id}`}
                        variant="secondary"
                        disabled={busy}
                        onClick={() =>
                          void run(
                            keeping(() =>
                              unwrap(
                                api.POST("/posts/{post_id}/image/product", {
                                  ...path,
                                  body: { product_id: product.id },
                                }),
                              ),
                            ),
                          )
                        }
                      >
                        Фото «{product.name}»
                      </Button>
                    ) : null,
                  )}
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() => fileInput.current?.click()}
                  >
                    <ImageUp aria-hidden />
                    Загрузить фото
                  </Button>
                  {src && (
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        void run(keeping(() => unwrap(api.DELETE("/posts/{post_id}/image", path))))
                      }
                    >
                      Убрать картинку
                    </Button>
                  )}
                </div>
              </section>
            )}

            <section aria-labelledby="post-when" className="flex flex-col gap-4 p-5 sm:p-6">
              <h3 id="post-when" className="text-lg">
                Когда и где
              </h3>
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField
                  label="Когда выйдет"
                  type="datetime-local"
                  value={when}
                  disabled={!editable}
                  onChange={(event) => setWhen(event.target.value)}
                />
                <fieldset className="flex flex-col gap-1" disabled={!editable}>
                  <legend className="mb-1.5 text-sm font-medium">Где выйдет</legend>
                  <div className="flex flex-wrap gap-2">
                    {PLATFORMS.map((platform) => (
                      <label
                        key={platform.id}
                        className={cn(
                          "flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-3 text-sm has-focus-visible:outline-2 sm:min-h-10",
                          platforms.includes(platform.id) ? "bg-ink text-paper" : "bg-canvas",
                        )}
                      >
                        <input
                          type="checkbox"
                          className="size-4 accent-sky"
                          checked={platforms.includes(platform.id)}
                          onChange={() => togglePlatform(platform.id)}
                        />
                        {platform.label}
                      </label>
                    ))}
                  </div>
                </fieldset>
              </div>
              {platforms.includes("telegram") && settings && !settings.telegram_channel_title && (
                <p className="text-sm text-steel">
                  Telegram-канал ещё не подключён: подключите его на странице плана.
                </p>
              )}
              {platforms.includes("instagram") && (
                <p className="text-sm text-steel">
                  В Instagram сами не публикуем: в срок пришлём вам картинку и текст в Telegram.
                </p>
              )}
            </section>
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
            <div className="sticky bottom-0 z-10 -mx-4 mt-4 flex flex-wrap gap-2 bg-canvas/95 px-4 py-3 sm:static sm:mx-0 sm:bg-transparent sm:px-0">
              {editable && (
                <>
                  <Button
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
                    disabled={busy || !dirty}
                    onClick={() => void run(saveDraft, savedNotice)}
                  >
                    Сохранить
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
                    void run(async () => {
                      const cancelled = await unwrap(api.POST("/posts/{post_id}/cancel", path));
                      return dirty ? saveDraft() : cancelled;
                    }, "Публикация отменена.")
                  }
                >
                  Снять с публикации
                </Button>
              )}
              {editable && (
                <Button
                  variant="ghost"
                  className="text-alert sm:ml-auto"
                  disabled={busy}
                  onClick={() => setConfirm("delete")}
                >
                  <Trash2 aria-hidden />
                  Удалить
                </Button>
              )}
            </div>
          )}
        </div>

        <aside
          aria-label="Предпросмотр"
          className="flex flex-col gap-3 lg:sticky lg:top-4 lg:self-start"
        >
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-lg">Как увидят подписчики</h3>
          </div>
          <div
            role="group"
            aria-label="Где смотреть"
            className="flex self-start rounded-md bg-paper p-1"
          >
            {PLATFORMS.map((platform) => (
              <button
                key={platform.id}
                type="button"
                aria-pressed={shown === platform.id}
                onClick={() => setView(platform.id)}
                className={cn(
                  "min-h-11 rounded-[8px] px-3 text-sm font-medium sm:min-h-8",
                  shown === platform.id ? "bg-ink text-paper" : "hover:bg-haze",
                )}
              >
                {platform.id === "telegram" ? "Telegram" : "Instagram"}
              </button>
            ))}
          </div>
          {shown === "instagram" ? (
            <InstagramPreview account={shopName} src={src} text={preview} />
          ) : (
            <TelegramPreview channel={channelName} src={src} text={preview} time={time} />
          )}
          <div className="flex flex-wrap gap-2">
            {preview && <CopyButton value={preview} label="Скопировать текст" />}
            {src && (
              <a
                href={src}
                download={`post-${post.id}.jpg`}
                target="_blank"
                rel="noreferrer"
                className={buttonVariants({ variant: "secondary" })}
              >
                <Download aria-hidden />
                Скачать картинку
              </a>
            )}
          </div>
        </aside>
      </div>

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
