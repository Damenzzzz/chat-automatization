/** Юрта в рамке 400 × 300, рисунком: для экранов, где three.js нет или он не запустится. */
export function Yurt({ night = false }: { night?: boolean }) {
  return (
    <>
      <ellipse cx="200" cy="232" rx="104" ry="12" fill={night ? "#121c50" : "#6f8f63"} />
      <rect x="112" y="150" width="176" height="82" rx="6" fill={night ? "#cfc8de" : "#e9ebe4"} />
      <path d="M104 154 Q200 72 296 154 Z" fill={night ? "#e4dfee" : "#f7f8f4"} />
      <path d="M104 154 Q200 72 296 154" fill="none" stroke="#b5283c" strokeWidth="3" />
      <path d="M176 117 Q200 104 224 117" fill="none" stroke="#9a6a3c" strokeWidth="6" />
      <rect x="110" y="150" width="180" height="14" fill="#b5283c" />
      {[0, 1, 2, 3, 4, 5, 6, 7].map((index) => (
        <circle key={index} cx={124 + index * 22} cy="157" r="3" fill="#ffc629" />
      ))}
      <rect x="182" y="176" width="36" height="56" rx="4" fill={night ? "#ffc629" : "#8a5a34"} />
      <rect
        x="182"
        y="176"
        width="36"
        height="56"
        rx="4"
        fill="none"
        stroke="#9a6a3c"
        strokeWidth="3"
      />
    </>
  );
}

/** Замена живой лавке на лендинге, когда у компьютера нет видеокарты. */
export function StillYurt({ night, sky }: { night: boolean; sky: string }) {
  return (
    <div className="relative size-full" style={{ background: sky }}>
      <svg
        viewBox="90 100 220 150"
        aria-hidden
        className="absolute bottom-[5%] left-1/2 w-[min(72%,20rem)] -translate-x-1/2 lg:right-[8%] lg:bottom-[14%] lg:left-auto lg:w-[38%] lg:translate-x-0"
      >
        <Yurt night={night} />
      </svg>
    </div>
  );
}
