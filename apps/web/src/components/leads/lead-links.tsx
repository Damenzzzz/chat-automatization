import { CalendarClock, MessageSquare, UserRound } from "lucide-react";
import Link from "next/link";

import type { Schemas } from "@/lib/api/client";
import { cn } from "@/lib/utils";

/** Куда ведёт заявка: диалог, в котором её оформили, покупатель и визит. */
export function LeadLinks({
  lead,
  className,
}: {
  lead: Pick<Schemas["LeadOut"], "conversation_id" | "customer_id" | "appointment_id">;
  className?: string;
}) {
  const links = [
    lead.conversation_id && {
      href: `/dialogs?id=${lead.conversation_id}`,
      label: "Открыть диалог",
      icon: MessageSquare,
    },
    lead.customer_id && {
      href: `/customers?id=${lead.customer_id}`,
      label: "Карточка покупателя",
      icon: UserRound,
    },
    lead.appointment_id && {
      href: `/schedule?id=${lead.appointment_id}`,
      label: "Визит по заявке",
      icon: CalendarClock,
    },
  ].filter((item) => !!item);
  if (links.length === 0) return null;
  return (
    <ul className={cn("flex flex-wrap gap-x-4 gap-y-1", className)}>
      {links.map(({ href, label, icon: Icon }) => (
        <li key={href}>
          <Link
            href={href}
            className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-sky-deep underline-offset-2 hover:underline sm:min-h-10"
          >
            <Icon className="size-4" aria-hidden />
            {label}
          </Link>
        </li>
      ))}
    </ul>
  );
}
