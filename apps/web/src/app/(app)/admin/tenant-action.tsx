"use client";

import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { SelectField, TextField } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { FormError } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { money } from "@/lib/format";

export type TenantActionKind = "topup" | "status" | "impersonate";

function TopupFields() {
  const [byInvoice, setByInvoice] = useState(false);
  return (
    <>
      <SelectField
        label="Как зачислить"
        value={byInvoice ? "invoice" : "amount"}
        onChange={(event) => setByInvoice(event.target.value === "invoice")}
      >
        <option value="amount">По сумме</option>
        <option value="invoice">По номеру счёта</option>
      </SelectField>
      {byInvoice ? (
        <TextField
          label="Номер счёта"
          name="invoice_no"
          maxLength={64}
          pattern={".*\\S.*"}
          required
        />
      ) : (
        <>
          <TextField
            label="Сумма в тенге"
            name="amount_kzt"
            type="number"
            inputMode="numeric"
            min={1}
            max={1_000_000_000}
            step={1}
            required
          />
          <SelectField label="Способ оплаты" name="provider">
            <option value="invoice">Банковский перевод</option>
            <option value="kaspi">Kaspi</option>
          </SelectField>
        </>
      )}
    </>
  );
}

export function TenantAction({
  tenant,
  action,
  onClose,
  onSuccess,
}: {
  tenant: Schemas["AdminTenantOut"];
  action: TenantActionKind;
  onClose: () => void;
  onSuccess: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const suspended = tenant.status === "suspended";
  const labels = {
    topup: "Пополнить",
    status: suspended ? "Разблокировать" : "Заблокировать",
    impersonate: "Войти как владелец",
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const dialog = event.currentTarget.closest("dialog");
    const fields = new FormData(event.currentTarget);
    const params = { path: { tenant_id: tenant.id } };
    setBusy(true);
    setError(null);
    try {
      if (action === "impersonate") {
        await unwrap(api.POST("/admin/impersonate/{tenant_id}", { params }));
        window.location.replace(new URL("/overview", window.location.origin));
        return;
      }
      if (action === "topup") {
        const invoiceNo = fields.get("invoice_no");
        const body: Schemas["TopupIn"] =
          typeof invoiceNo === "string"
            ? { invoice_no: invoiceNo.trim(), provider: "invoice" }
            : {
                amount_kzt: Number(fields.get("amount_kzt")),
                provider: fields.get("provider") === "kaspi" ? "kaspi" : "invoice",
              };
        const result = await unwrap(api.POST("/admin/tenants/{tenant_id}/topup", { params, body }));
        onSuccess(`Зачислено ${money(result.amount_kzt)}. Баланс — ${money(result.balance_kzt)}.`);
      } else {
        const status = suspended ? "active" : "suspended";
        await unwrap(api.PUT("/admin/tenants/{tenant_id}/status", { params, body: { status } }));
        onSuccess(`Магазин «${tenant.name}» ${suspended ? "разблокирован" : "заблокирован"}.`);
      }
      dialog?.close();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`${labels[action]} · ${tenant.name}`} onClose={onClose} busy={busy}>
      <form onSubmit={submit} className="grid gap-4">
        {action === "topup" && (
          <fieldset disabled={busy} className="grid min-w-0 gap-4">
            <TopupFields />
          </fieldset>
        )}
        {action === "status" && (
          <p className="text-sm text-steel">
            {suspended
              ? "Владелец и сотрудники снова смогут войти в кабинет."
              : "Владелец и сотрудники потеряют доступ к кабинету. Бот перестанет отвечать."}
          </p>
        )}
        {action === "impersonate" && (
          <p className="text-sm text-steel">Все изменения от имени владельца попадут в журнал.</p>
        )}
        <FormError error={error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="secondary"
            disabled={busy}
            onClick={(event) => event.currentTarget.closest("dialog")?.close()}
          >
            Отмена
          </Button>
          <Button type="submit" loading={busy}>
            {labels[action]}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
