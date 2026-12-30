"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import useSWR, { useSWRConfig } from "swr";

import { useSession } from "@/components/shell/session";
import { Button } from "@/components/ui/button";
import { TextArea, TextField } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { Empty, FormError, LoadError, Loading } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { apiMessage, unwrap } from "@/lib/api/errors";
import { money, plural } from "@/lib/format";

type State = Schemas["AssembleOut"];
type Draft = Schemas["Draft"];
type Applied = Schemas["ApplyOut"];
type RuleKey = Schemas["DraftRule"]["key"];

const KEY = "/bot-assemble";
const RULE_LABELS: Record<RuleKey, string> = {
  delivery: "Доставка",
  payment: "Оплата",
  discounts: "Скидки",
  handoff: "Когда звать менеджера",
};

export function progressText(state: State): string {
  const progress = state.progress;
  if (!progress || progress.stage === "queued") return "Готовимся читать сайт";
  if (progress.stage === "thinking") return "Страницы прочитаны, собираем черновик";
  const read = progress.pages_read ?? 0;
  return `Читаем страницы: ${read} из ${progress.pages_limit ?? 8}`;
}

export function appliedText(result: Applied): string {
  const parts: string[] = [];
  if (result.profile_version) parts.push("настройки");
  const articles = result.articles_added ?? 0;
  const products = result.products_added ?? 0;
  if (articles) parts.push(`${articles} ${plural(articles, "статью", "статьи", "статей")}`);
  if (products) parts.push(`${products} ${plural(products, "товар", "товара", "товаров")}`);
  const skipped = (result.articles_skipped ?? 0) + (result.products_skipped ?? 0);
  const added = parts.length
    ? `Добавили в бота ${parts.join(", ")}.`
    : "Нового ничего не добавили.";
  return skipped ? `${added} Уже были в боте и остались как есть: ${skipped}.` : added;
}

function Check({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex min-h-11 items-center gap-2.5 text-sm font-medium text-ink sm:min-h-10">
      <input
        type="checkbox"
        className="size-4 shrink-0"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      {children}
    </label>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-t border-line pt-4 first:border-t-0 first:pt-0">
      <h3 className="text-base">{title}</h3>
      {children}
    </section>
  );
}

type Text = { on: boolean; text: string };
type Article = { id: string; on: boolean; title: string; text: string };

function DraftEditor({
  draft,
  onApplied,
  onRestart,
}: {
  draft: Draft;
  onApplied: (result: Applied) => void;
  onRestart: () => void;
}) {
  const { mutate } = useSWRConfig();
  const [about, setAbout] = useState<Text>({ on: !!draft.about, text: draft.about ?? "" });
  const [greeting, setGreeting] = useState<Text>({
    on: !!draft.greeting,
    text: draft.greeting ?? "",
  });
  const [rules, setRules] = useState(() =>
    (draft.rules ?? []).map((rule) => ({ key: rule.key, on: true, text: rule.text })),
  );
  const [articles, setArticles] = useState<Article[]>(() =>
    (draft.articles ?? []).map((a) => ({ id: a.id, on: true, title: a.title, text: a.text })),
  );
  const [products, setProducts] = useState<Record<string, boolean>>(() =>
    Object.fromEntries((draft.products ?? []).map((p) => [p.id, true])),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const chosen =
    (about.on && about.text.trim() ? 1 : 0) +
    (greeting.on && greeting.text.trim() ? 1 : 0) +
    rules.filter((r) => r.on && r.text.trim()).length +
    articles.filter((a) => a.on && a.title.trim() && a.text.trim()).length +
    Object.values(products).filter(Boolean).length;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await unwrap(
        api.POST("/bot-assemble/apply", {
          body: {
            about: about.on ? about.text.trim() || null : null,
            greeting: greeting.on ? greeting.text.trim() || null : null,
            rules: rules
              .filter((r) => r.on && r.text.trim())
              .map((r) => ({ key: r.key, text: r.text.trim() })),
            articles: articles
              .filter((a) => a.on && a.title.trim() && a.text.trim())
              .map((a) => ({ title: a.title.trim(), text: a.text.trim() })),
            products: Object.entries(products)
              .filter(([, on]) => on)
              .map(([id]) => ({ id })),
          },
        }),
      );
      await mutate(
        (key) =>
          typeof key === "string" &&
          (key.startsWith("/bot-profile") || key.startsWith("/kb") || key.startsWith("/products")),
      );
      onApplied(result);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  const empty =
    !draft.about &&
    !draft.greeting &&
    !(draft.rules ?? []).length &&
    !(draft.articles ?? []).length &&
    !(draft.products ?? []).length;

  if (empty) {
    return (
      <Empty
        title="На сайте не нашлось, что взять"
        action={
          <Button variant="secondary" onClick={onRestart}>
            Попробовать другую ссылку
          </Button>
        }
      >
        Мы прочитали {draft.pages} {plural(draft.pages ?? 0, "страницу", "страницы", "страниц")}, но
        не нашли условий, контактов или товаров с ценами. Дайте ссылку прямо на страницу доставки,
        контактов или каталога, или заполните бота вручную.
      </Empty>
    );
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-5">
      <p className="text-sm text-steel">
        Прочитали {draft.pages} {plural(draft.pages ?? 0, "страницу", "страницы", "страниц")}.
        Снимите галочки с лишнего и поправьте текст: в бота попадёт только отмеченное.
        {draft.dropped
          ? ` ${draft.dropped} ${plural(draft.dropped, "пункт", "пункта", "пунктов")} убрали: их не было на страницах дословно.`
          : ""}
      </p>

      {(draft.about || draft.greeting) && (
        <Part title="Рассказ и приветствие">
          {draft.about && (
            <>
              <Check checked={about.on} onChange={(on) => setAbout({ ...about, on })}>
                Рассказ о магазине
              </Check>
              {about.on && (
                <TextArea
                  label="Рассказ о магазине"
                  className="[&>label]:sr-only"
                  value={about.text}
                  maxLength={1000}
                  onChange={(event) => setAbout({ ...about, text: event.target.value })}
                />
              )}
            </>
          )}
          {draft.greeting && (
            <>
              <Check checked={greeting.on} onChange={(on) => setGreeting({ ...greeting, on })}>
                Приветствие
              </Check>
              {greeting.on && (
                <TextArea
                  label="Приветствие"
                  className="[&>label]:sr-only"
                  rows={2}
                  value={greeting.text}
                  maxLength={2000}
                  onChange={(event) => setGreeting({ ...greeting, text: event.target.value })}
                />
              )}
            </>
          )}
        </Part>
      )}

      {rules.length > 0 && (
        <Part title="Правила">
          {rules.map((rule, index) => (
            <div key={rule.key} className="flex flex-col gap-1">
              <Check
                checked={rule.on}
                onChange={(on) => setRules(rules.map((r, i) => (i === index ? { ...r, on } : r)))}
              >
                {RULE_LABELS[rule.key]}
              </Check>
              {rule.on && (
                <TextArea
                  label={RULE_LABELS[rule.key]}
                  className="[&>label]:sr-only"
                  rows={2}
                  value={rule.text}
                  maxLength={1000}
                  onChange={(event) =>
                    setRules(
                      rules.map((r, i) => (i === index ? { ...r, text: event.target.value } : r)),
                    )
                  }
                />
              )}
            </div>
          ))}
        </Part>
      )}

      {articles.length > 0 && (
        <Part title="База знаний">
          {articles.map((article, index) => {
            const update = (patch: Partial<Article>) =>
              setArticles(articles.map((a, i) => (i === index ? { ...a, ...patch } : a)));
            return (
              <div key={article.id} className="flex flex-col gap-2">
                <Check checked={article.on} onChange={(on) => update({ on })}>
                  {article.title || "Без заголовка"}
                </Check>
                {article.on && (
                  <div className="flex flex-col gap-2 pl-6.5">
                    <TextField
                      label="Заголовок"
                      value={article.title}
                      maxLength={200}
                      onChange={(event) => update({ title: event.target.value })}
                    />
                    <TextArea
                      label="Текст"
                      value={article.text}
                      maxLength={4000}
                      onChange={(event) => update({ text: event.target.value })}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </Part>
      )}

      {(draft.products ?? []).length > 0 && (
        <Part title="Товары">
          <p className="text-sm text-steel">
            Цену берём, только если она написана на странице. Остаток укажете потом в разделе
            «Товары».
          </p>
          <ul className="flex flex-col">
            {(draft.products ?? []).map((product) => (
              <li key={product.id} className="flex items-center justify-between gap-3">
                <Check
                  checked={products[product.id] ?? false}
                  onChange={(on) => setProducts({ ...products, [product.id]: on })}
                >
                  {product.name}
                </Check>
                <span className="shrink-0 text-sm text-steel tnum">
                  {product.price != null ? money(product.price) : "цены нет"}
                </span>
              </li>
            ))}
          </ul>
        </Part>
      )}

      <FormError error={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={busy} disabled={chosen === 0}>
          Добавить в бота
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onRestart}>
          Прочитать заново
        </Button>
      </div>
    </form>
  );
}

function StartForm({ initial, onStart }: { initial: string; onStart: (url: string) => void }) {
  const [url, setUrl] = useState(initial);
  return (
    <form
      className="flex flex-col gap-3 sm:flex-row sm:items-end"
      onSubmit={(event) => {
        event.preventDefault();
        if (url.trim()) onStart(url.trim());
      }}
    >
      <TextField
        label="Адрес сайта"
        className="sm:flex-1"
        type="text"
        inputMode="url"
        autoComplete="url"
        placeholder="pion.kz"
        value={url}
        maxLength={500}
        onChange={(event) => setUrl(event.target.value)}
      />
      <Button type="submit" disabled={!url.trim()}>
        Прочитать сайт
      </Button>
    </form>
  );
}

export function SiteImport({ onDone }: { onDone?: (result: Applied) => void }) {
  const { shop, isOwner } = useSession();
  const { data, error, isLoading, mutate } = useSWR(
    isOwner ? KEY : null,
    () => unwrap(api.GET("/bot-assemble")),
    {
      refreshInterval: (current) => (current?.status === "reading" ? 1500 : 0),
      revalidateOnFocus: false,
    },
  );
  const [starting, setStarting] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const [applied, setApplied] = useState<Applied | null>(null);

  if (!isOwner) return null;
  if (isLoading) return <Loading label="Проверяем, читали ли сайт" />;
  if (error && data === undefined) return <LoadError error={error} retry={() => void mutate()} />;

  async function start(url: string) {
    setStarting(true);
    setActionError(null);
    setApplied(null);
    try {
      const state = await unwrap(api.POST("/bot-assemble", { body: { url } }));
      await mutate(state, { revalidate: false });
    } catch (failure) {
      setActionError(failure);
    } finally {
      setStarting(false);
    }
  }

  async function reset() {
    setActionError(null);
    setApplied(null);
    try {
      await unwrap(api.DELETE("/bot-assemble"));
      await mutate({ status: "idle" }, { revalidate: false });
    } catch (failure) {
      setActionError(failure);
    }
  }

  const state = data ?? { status: "idle" as const };
  const initial = state.url ?? shop?.links.website ?? "";

  if (applied) {
    return (
      <div className="flex flex-col gap-3">
        <Notice kind="success">{appliedText(applied)}</Notice>
        <div>
          <Button variant="secondary" onClick={() => void reset()}>
            Прочитать другой сайт
          </Button>
        </div>
      </div>
    );
  }

  if (state.status === "reading") {
    return (
      <div className="flex flex-col gap-3">
        <Loading label={progressText(state)} className="py-0 text-ink" />
        <p className="text-sm text-steel">
          Обычно это меньше минуты. Страницу можно не держать открытой: черновик сохранится на
          сутки.
        </p>
        <div>
          <Button variant="ghost" onClick={() => void reset()}>
            Остановить
          </Button>
        </div>
        <FormError error={actionError} />
      </div>
    );
  }

  if (state.status === "ready" && state.draft) {
    return (
      <div className="flex flex-col gap-3">
        <DraftEditor
          key={state.started_at ?? "draft"}
          draft={state.draft}
          onRestart={() => void reset()}
          onApplied={(result) => {
            setApplied(result);
            onDone?.(result);
          }}
        />
        <FormError error={actionError} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {state.status === "failed" && (
        <Notice kind="warning">
          {apiMessage(state.error ?? null) ??
            "Не получилось прочитать сайт. Попробуйте ещё раз через несколько минут."}
        </Notice>
      )}
      <StartForm key={initial} initial={initial} onStart={(url) => void start(url)} />
      {starting && <Loading label="Запускаем чтение" className="py-0" />}
      <FormError error={actionError} />
    </div>
  );
}
