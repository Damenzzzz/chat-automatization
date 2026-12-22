"use client";

import { useId, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { Section } from "@/components/ui/page";
import type { Schemas } from "@/lib/api/client";

import { MoneyField, type Tender } from "./forms";
import { formatMoneyInput, parseMoney } from "./tender-math";

export const LOSS_REASONS = [
  "Цена выше, чем у победителя",
  "Отклонили по документам",
  "Не подошла техническая спецификация",
  "Не успели подать",
  "Закупку отменили",
];

export function Outcome({
  tender,
  save,
}: {
  tender: Tender;
  save: (patch: Schemas["TenderPatch"]) => Promise<void>;
}) {
  const listId = useId();
  const won = tender.stage === "won";
  const [amount, setAmount] = useState(formatMoneyInput(tender.result_amount_kzt));
  const [reason, setReason] = useState(tender.loss_reason ?? "");
  const [busy, setBusy] = useState(false);
  const dirty =
    parseMoney(amount) !== tender.result_amount_kzt ||
    (!won && reason.trim() !== (tender.loss_reason ?? ""));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      await save(
        won
          ? { result_amount_kzt: parseMoney(amount) }
          : { result_amount_kzt: parseMoney(amount), loss_reason: reason.trim() || null },
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      title={won ? "Итог: выиграли" : "Итог: не выиграли"}
      description={
        won
          ? "Сумма договора попадёт в итоги на вкладке «Итоги»."
          : "Причина поможет увидеть, что чаще всего мешает выиграть."
      }
    >
      <form className="grid gap-4 sm:grid-cols-2" onSubmit={(event) => void submit(event)}>
        <MoneyField
          label={won ? "Сумма договора" : "Цена победителя"}
          value={amount}
          onChange={setAmount}
          hint={won ? "Если пусто, в итогах будет ваша цена предложения." : undefined}
        />
        {!won && (
          <>
            <TextField
              label="Причина"
              optional
              list={listId}
              maxLength={500}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
            <datalist id={listId}>
              {LOSS_REASONS.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
          </>
        )}
        {dirty && (
          <div className="sm:col-span-2">
            <Button type="submit" variant="secondary" loading={busy}>
              Сохранить итог
            </Button>
          </div>
        )}
      </form>
    </Section>
  );
}
