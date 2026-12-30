"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import useSWR, { useSWRConfig } from "swr";

import { CustomerSummary, CustomerTimeline } from "@/components/customers/customer-history";
import {
  CustomerMeta,
  CustomerNoteField,
  CustomerOptOutField,
  CustomerTagsField,
  customerInitial,
  invalidateCustomerQueries,
} from "@/components/customers/customer-fields";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { insideBox, useFieldGuard } from "@/components/ui/field-guard";
import { MissingRecord } from "@/components/ui/missing-record";
import { FormError, LoadError, Loading } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { isMissing, looksLikeId } from "@/lib/record-param";

function ContactsForm({
  customer,
  onUpdated,
}: {
  customer: Schemas["CustomerDetail"];
  onUpdated: (saved: Schemas["CustomerDetail"]) => void;
}) {
  const { mutate } = useSWRConfig();
  const [name, setName] = useState(customer.name ?? "");
  const [phone, setPhone] = useState(customer.phone ?? "");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const updated = await unwrap(
        api.PATCH("/customers/{customer_id}", {
          params: { path: { customer_id: customer.id } },
          body: { name, phone },
        }),
      );
      onUpdated(updated);
      invalidateCustomerQueries(mutate, `/customers/${customer.id}`);
      setSaved(true);
    } catch (failure) {
      setError(failure);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="flex flex-col gap-3 border-t border-line pt-4"
    >
      <TextField
        id={`name-${customer.id}`}
        label="Имя"
        maxLength={200}
        value={name}
        onChange={(event) => {
          setName(event.target.value);
          setSaved(false);
        }}
        placeholder="Без имени"
      />
      <TextField
        id={`phone-${customer.id}`}
        label="Телефон"
        type="tel"
        maxLength={32}
        value={phone}
        onChange={(event) => {
          setPhone(event.target.value);
          setSaved(false);
        }}
        placeholder="+7 700 123 45 67"
      />
      <div className="flex items-center gap-3">
        <Button type="submit" variant="secondary" loading={saving}>
          Сохранить контакты
        </Button>
        <p role="status" className="text-xs text-steel">
          {saved ? "Сохранено" : ""}
        </p>
      </div>
      <FormError error={error} />
    </form>
  );
}

function DrawerBody({ customerId, onClose }: { customerId: string; onClose: () => void }) {
  const { mutate: mutateGlobal } = useSWRConfig();
  const valid = looksLikeId(customerId);
  const { data, error, isLoading, mutate } = useSWR(valid ? `/customers/${customerId}` : null, () =>
    unwrap(api.GET("/customers/{customer_id}", { params: { path: { customer_id: customerId } } })),
  );
  const rules = useSWR("/booking/settings", () => unwrap(api.GET("/booking/settings")));

  if (!valid || isMissing(error)) {
    return (
      <MissingRecord title="Такого покупателя нет" onClose={onClose}>
        Возможно, ссылка неполная или ведёт в другой магазин. Найдите покупателя поиском по имени
        или телефону.
      </MissingRecord>
    );
  }
  if (isLoading && !data) return <Loading />;
  if (error && !data) return <LoadError error={error} retry={() => void mutate()} />;
  if (!data) return null;

  const title = data.name || data.phone || "Без имени";

  async function saveTags(tags: string[]) {
    const updated = await unwrap(
      api.PATCH("/customers/{customer_id}", {
        params: { path: { customer_id: customerId } },
        body: { tags },
      }),
    );
    void mutate(updated, { revalidate: false });
    invalidateCustomerQueries(mutateGlobal, `/customers/${customerId}`);
    return updated.tags;
  }

  async function saveNote(note: string) {
    const updated = await unwrap(
      api.PATCH("/customers/{customer_id}", {
        params: { path: { customer_id: customerId } },
        body: { note },
      }),
    );
    void mutate(updated, { revalidate: false });
    invalidateCustomerQueries(mutateGlobal, `/customers/${customerId}`);
  }

  async function saveOptOut(marketing_opt_out: boolean) {
    const updated = await unwrap(
      api.PATCH("/customers/{customer_id}", {
        params: { path: { customer_id: customerId } },
        body: { marketing_opt_out },
      }),
    );
    void mutate(updated, { revalidate: false });
    invalidateCustomerQueries(mutateGlobal, `/customers/${customerId}`);
  }

  return (
    <div className="flex flex-col gap-5 text-sm">
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className="display flex size-11 shrink-0 items-center justify-center rounded-full bg-sun text-lg"
        >
          {customerInitial(title)}
        </span>
        <div className="min-w-0">
          <p className="truncate font-semibold">{title}</p>
          {data.phone && (
            <a href={`tel:${data.phone}`} className="tnum underline underline-offset-2">
              {data.phone}
            </a>
          )}
        </div>
      </div>

      <CustomerSummary customer={data} bookingEnabled={!!rules.data?.enabled} />

      <section aria-labelledby={`history-${data.id}`} className="border-t border-line pt-4">
        <h3 id={`history-${data.id}`} className="mb-2 text-base">
          История
        </h3>
        <CustomerTimeline customerId={data.id} />
      </section>

      <CustomerMeta
        channel={data.channel}
        lang={data.lang}
        firstSeenAt={data.first_seen_at}
        dialogs={data.dialogs}
      />

      <ContactsForm
        key={`contacts-${data.id}`}
        customer={data}
        onUpdated={(updated) => void mutate(updated, { revalidate: false })}
      />

      <div className="border-t border-line pt-4">
        <CustomerOptOutField
          key={`optout-${data.id}`}
          customerId={data.id}
          optedOut={data.marketing_opt_out}
          optedOutAt={data.marketing_opt_out_at}
          onToggle={saveOptOut}
        />
      </div>

      <div className="border-t border-line pt-4">
        <CustomerTagsField
          key={`tags-${data.id}`}
          customerId={data.id}
          initialTags={data.tags}
          onSave={saveTags}
        />
      </div>

      <div className="border-t border-line pt-4">
        <CustomerNoteField
          key={`note-${data.id}`}
          customerId={data.id}
          initialNote={data.note}
          onSave={saveNote}
        />
      </div>
    </div>
  );
}

export function CustomerDrawer({
  customerId,
  onClose,
}: {
  customerId: string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const leaving = useRef(false);
  const pressedInside = useRef(false);
  const { watch, mayClose } = useFieldGuard(dialog);
  const titleId = useId();

  // Кабинет прячет ушедшую страницу (Activity), а не размонтирует её: окно закрываем сами,
  // иначе невидимый модальный dialog держит остальной экран неактивным.
  useEffect(() => {
    const node = dialog.current;
    leaving.current = false;
    if (node && !node.open) node.showModal();
    return () => {
      leaving.current = true;
      if (node?.open) node.close();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onClose={() => {
        if (leaving.current || dialog.current?.open) return;
        onClose();
      }}
      onCancel={(event) => {
        if (event.target === event.currentTarget && !mayClose()) event.preventDefault();
      }}
      {...watch}
      onPointerDown={(event) => {
        pressedInside.current =
          event.target !== event.currentTarget || insideBox(event.currentTarget, event);
      }}
      onClick={(event) => {
        const inside = pressedInside.current || insideBox(event.currentTarget, event);
        pressedInside.current = false;
        if (event.target === dialog.current && !inside && mayClose()) dialog.current?.close();
      }}
      className="m-0 ml-auto h-dvh max-h-none w-full max-w-md bg-paper p-0 text-ink backdrop:bg-ink/25"
    >
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-5 py-4">
          <h2 id={titleId} className="text-lg">
            Карточка покупателя
          </h2>
          <Button
            variant="ghost"
            className="w-11 shrink-0 px-0"
            aria-label="Закрыть карточку"
            onClick={() => {
              if (mayClose()) dialog.current?.close();
            }}
          >
            <X aria-hidden />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          <DrawerBody customerId={customerId} onClose={() => dialog.current?.close()} />
        </div>
      </div>
    </dialog>
  );
}
