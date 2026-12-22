"use client";

import { MessageSquare, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import useSWR, { useSWRConfig } from "swr";

import {
  CustomerLeadsList,
  CustomerMeta,
  CustomerNoteField,
  CustomerOptOutField,
  CustomerTagsField,
  customerInitial,
  invalidateCustomerQueries,
} from "@/components/customers/customer-fields";
import { CHANNEL_NAMES } from "@/components/dialogs/labels";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { FormError, LoadError, Loading } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { whenShort } from "@/lib/format";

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

function DrawerBody({ customerId }: { customerId: string }) {
  const { mutate: mutateGlobal } = useSWRConfig();
  const { data, error, isLoading, mutate } = useSWR(`/customers/${customerId}`, () =>
    unwrap(api.GET("/customers/{customer_id}", { params: { path: { customer_id: customerId } } })),
  );

  if (isLoading && !data) return <Loading />;
  if (error) return <LoadError error={error} retry={() => void mutate()} />;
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

      {data.leads.length > 0 && (
        <div className="border-t border-line pt-4">
          <CustomerLeadsList leads={data.leads} />
        </div>
      )}

      {data.conversations.length > 0 && (
        <div className="border-t border-line pt-4">
          <p className="mb-2 text-steel">Диалоги</p>
          <ul className="flex flex-col gap-1.5">
            {data.conversations.map((conv) => (
              <li key={conv.id}>
                <Link
                  href={`/dialogs?id=${conv.id}`}
                  className="flex min-h-11 items-center justify-between gap-3 rounded-md border border-line px-3 py-2 hover:bg-mist"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <MessageSquare className="size-4 shrink-0 text-steel" aria-hidden />
                    <span className="truncate font-medium">
                      {CHANNEL_NAMES[conv.channel] ?? conv.channel}
                    </span>
                    <span className="text-xs text-steel">
                      {conv.mode === "human" ? "менеджер" : "бот"}
                      {conv.status === "closed" ? ", закрыт" : ""}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs text-steel tnum">
                    {whenShort(conv.last_message_at)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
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
  const titleId = useId();

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialog.current) dialog.current?.close();
      }}
      className="m-0 ml-auto h-dvh max-h-none w-full max-w-md border-l border-line bg-paper p-0 text-ink backdrop:bg-ink/60"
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
            onClick={() => dialog.current?.close()}
          >
            <X aria-hidden />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          <DrawerBody customerId={customerId} />
        </div>
      </div>
    </dialog>
  );
}
