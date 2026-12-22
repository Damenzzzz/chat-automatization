"use client";

const page = {
  margin: 0,
  minHeight: "100svh",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: "24px",
  boxSizing: "border-box",
  background: "#f7f7f5",
  color: "#1c1c1a",
  fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
} as const;

const button = {
  minHeight: "44px",
  padding: "0 20px",
  border: "none",
  borderRadius: "10px",
  background: "#1c1c1a",
  color: "#ffffff",
  font: "inherit",
  fontWeight: 600,
  cursor: "pointer",
} as const;

export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="ru">
      <body style={page}>
        <main style={{ maxWidth: "420px" }}>
          <h1 style={{ margin: "0 0 8px", fontSize: "24px", lineHeight: 1.25 }}>
            Satushy не открылся
          </h1>
          <p style={{ margin: "0 0 20px", lineHeight: 1.5, color: "#55554f" }}>
            Ваши данные в порядке. Обновите страницу или попробуйте ещё раз через минуту.
          </p>
          <button type="button" style={button} onClick={() => retry()}>
            Попробовать снова
          </button>
        </main>
      </body>
    </html>
  );
}
