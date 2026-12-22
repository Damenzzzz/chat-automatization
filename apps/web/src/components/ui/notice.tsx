import { CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

const kinds = {
  error: { icon: CircleAlert, box: "bg-alert-soft text-ink [&>svg]:text-alert" },
  warning: { icon: TriangleAlert, box: "bg-sun-soft text-ink" },
  success: { icon: CircleCheck, box: "bg-sky-soft text-ink [&>svg]:text-sky-deep" },
  info: { icon: Info, box: "bg-mist text-ink [&>svg]:text-steel" },
};

export function Notice({
  kind = "info",
  children,
  className,
}: {
  kind?: keyof typeof kinds;
  children: ReactNode;
  className?: string;
}) {
  const { icon: Icon, box } = kinds[kind];
  return (
    <div
      role={kind === "error" ? "alert" : "status"}
      className={cn("flex items-start gap-2.5 rounded-md px-3.5 py-3 text-sm", box, className)}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0">{children}</div>
    </div>
  );
}
