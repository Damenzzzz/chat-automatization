import type { CSSProperties, ReactNode } from "react";

import { cn } from "@/lib/utils";

/** Раздел-лист: при плавной смене разделов стоит на экране, пока следующий наезжает сверху. */
export function Stage({
  first = false,
  className,
  style,
  children,
}: {
  first?: boolean;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div
      data-stop
      className={cn(
        "stage",
        first && "relative z-[2] -mt-10 in-data-flow:z-auto in-data-flow:mt-0",
      )}
    >
      <div data-flow-pin className="stage-pin">
        <div
          data-flow-sheet
          className={cn(
            "stage-sheet",
            first && "rounded-t-[40px] in-data-flow:rounded-none",
            className,
          )}
          style={style}
        >
          <div data-flow-inner className="stage-inner">
            {children}
          </div>
          <i data-flow-dim aria-hidden className="stage-dim" />
        </div>
      </div>
    </div>
  );
}
