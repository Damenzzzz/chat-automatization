import { cn } from "@/lib/utils";

const COLORS = ["var(--sun)", "var(--glow)", "#ff7a6b", "var(--teal)"];

function bulbs(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const x = ((index + 0.5) / count) * 100;
    // Провод провисает дугами между креплениями: две дуги на всю ширину.
    const sag = Math.sin(((x % 50) / 50) * Math.PI);
    return { x, y: 2 + sag * 11, color: COLORS[index % COLORS.length], delay: (index % 4) * 0.5 };
  });
}

export function Garland({ count = 12, className }: { count?: number; className?: string }) {
  return (
    <div aria-hidden className={cn("pointer-events-none absolute inset-x-0 top-0 h-7", className)}>
      <svg
        viewBox="0 0 100 28"
        preserveAspectRatio="none"
        className="absolute inset-0 size-full"
        fill="none"
      >
        <path
          d="M0 2 Q25 26 50 2 Q75 26 100 2"
          stroke="currentColor"
          strokeOpacity="0.35"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {bulbs(count).map((bulb) => (
        <span
          key={bulb.x}
          className="absolute h-2.5 w-2 animate-bulb rounded-full rounded-t-sm"
          style={{
            left: `calc(${bulb.x}% - 0.25rem)`,
            top: `${bulb.y}px`,
            background: bulb.color,
            color: bulb.color,
            animationDelay: `${bulb.delay}s`,
          }}
        />
      ))}
    </div>
  );
}
