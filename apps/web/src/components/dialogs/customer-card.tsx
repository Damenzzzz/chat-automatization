"use client";

import { History } from "lucide-react";
import Link from "next/link";
import { useSWRConfig } from "swr";

import {
  CustomerLeadsList,
  CustomerMeta,
  CustomerNoteField,
  CustomerOptOutField,
  CustomerTagsField,
  customerInitial,
  invalidateCustomerQueries,
} from "@/components/customers/customer-fields";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

import { WaitForProduct } from "./wait-for-product";

export function CustomerCard({
  conversationId,
  customer,
  onSaved,
}: {
  conversationId: string;
  customer: Schemas["CustomerOut"];
  onSaved: () => void;
}) {
  const { mutate } = useSWRConfig();
  const name = customer.name || customer.phone || "Покупатель";

  async function saveNote(note: string) {
    await unwrap(
      api.PATCH("/conversations/{conversation_id}/customer", {
        params: { path: { conversation_id: conversationId } },
        body: { note },
      }),
    );
    onSaved();
    invalidateCustomerQueries(mutate);
  }

  async function saveTags(tags: string[]) {
    const saved = await unwrap(
      api.PATCH("/conversations/{conversation_id}/customer", {
        params: { path: { conversation_id: conversationId } },
        body: { tags },
      }),
    );
    onSaved();
    invalidateCustomerQueries(mutate);
    return saved.tags;
  }

  async function saveOptOut(marketing_opt_out: boolean) {
    await unwrap(
      api.PATCH("/conversations/{conversation_id}/customer", {
        params: { path: { conversation_id: conversationId } },
        body: { marketing_opt_out },
      }),
    );
    onSaved();
    invalidateCustomerQueries(mutate);
  }

  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className="display flex size-11 shrink-0 items-center justify-center rounded-full bg-sun text-lg"
        >
          {customerInitial(name)}
        </span>
        <div className="min-w-0">
          <Link
            href={`/customers?id=${customer.id}`}
            className="block truncate font-semibold underline-offset-2 hover:underline"
          >
            {name}
          </Link>
          {customer.phone && (
            <a href={`tel:${customer.phone}`} className="tnum underline underline-offset-2">
              {customer.phone}
            </a>
          )}
        </div>
      </div>
      <CustomerMeta
        channel={customer.channel}
        lang={customer.lang}
        firstSeenAt={customer.first_seen_at}
        dialogs={customer.dialogs}
      />
      <Link
        href={`/customers?id=${customer.id}`}
        className="inline-flex min-h-11 items-center gap-1.5 self-start font-medium text-sky-deep underline-offset-2 hover:underline sm:min-h-10"
      >
        <History className="size-4" aria-hidden />
        Вся история покупателя
      </Link>
      <CustomerLeadsList leads={customer.leads} />
      <WaitForProduct customerId={customer.id} />
      <CustomerOptOutField
        key={`optout-${customer.id}`}
        customerId={customer.id}
        optedOut={customer.marketing_opt_out}
        optedOutAt={customer.marketing_opt_out_at}
        onToggle={saveOptOut}
      />
      <CustomerTagsField
        key={`tags-${customer.id}`}
        customerId={customer.id}
        initialTags={customer.tags}
        onSave={saveTags}
      />
      <CustomerNoteField
        key={`note-${customer.id}`}
        customerId={customer.id}
        initialNote={customer.note}
        onSave={saveNote}
      />
    </div>
  );
}
