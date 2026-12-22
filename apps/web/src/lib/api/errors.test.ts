import { describe, expect, it } from "vitest";

import { ApiError, errorText, unwrap } from "./errors";

function mockCall<T>(body: { data?: T; error?: unknown; status: number }) {
  return Promise.resolve({
    data: body.data,
    error: body.error,
    response: new Response(null, { status: body.status }),
  });
}

describe("unwrap", () => {
  it("возвращает данные при успешном ответе", async () => {
    const payload = { ok: true };
    await expect(unwrap(mockCall({ data: payload, status: 200 }))).resolves.toEqual(payload);
  });

  it("переводит известные коды ошибок API на русский", async () => {
    await expect(
      unwrap(mockCall({ error: { detail: "wrong_code" }, status: 400 })),
    ).rejects.toMatchObject({
      status: 400,
      code: "wrong_code",
      message: "Код неверный. Проверьте цифры или запросите новый.",
    });

    await expect(
      unwrap(mockCall({ error: { detail: "kb_text_empty" }, status: 422 })),
    ).rejects.toMatchObject({
      status: 422,
      code: "kb_text_empty",
      message: "Напишите текст статьи.",
    });

    await expect(
      unwrap(mockCall({ error: { detail: "forbidden" }, status: 403 })),
    ).rejects.toMatchObject({
      status: 403,
      code: "forbidden",
      message: "Этот раздел доступен только владельцу магазина.",
    });

    await expect(
      unwrap(mockCall({ error: { detail: "channel_disabled" }, status: 409 })),
    ).rejects.toMatchObject({
      status: 409,
      code: "channel_disabled",
      message:
        "Канал отключён. Подключите его снова на странице «Каналы», чтобы писать покупателям.",
    });
  });

  it("возвращает запасное сообщение для неизвестного кода по классу статуса", async () => {
    await expect(
      unwrap(mockCall({ error: { detail: "unknown_client_code" }, status: 409 })),
    ).rejects.toMatchObject({
      status: 409,
      code: "unknown_client_code",
      message: "Запрос не выполнен. Проверьте данные и попробуйте снова.",
    });

    await expect(
      unwrap(mockCall({ error: { detail: "unknown_server_code" }, status: 503 })),
    ).rejects.toMatchObject({
      status: 503,
      code: "unknown_server_code",
      message: "Сервер не ответил. Попробуйте ещё раз через минуту.",
    });
  });

  it("обрабатывает массив detail, пустую ошибку и null", async () => {
    await expect(
      unwrap(mockCall({ error: { detail: ["Первая ошибка", "Вторая ошибка"] }, status: 422 })),
    ).rejects.toMatchObject({
      code: null,
      message: "Первая ошибка. Вторая ошибка",
    });

    await expect(
      unwrap(
        mockCall({ error: { detail: [{ loc: ["body", "text"], msg: "required" }] }, status: 422 }),
      ),
    ).rejects.toMatchObject({
      code: null,
      message: "Проверьте заполненные поля.",
    });

    await expect(unwrap(mockCall({ error: null, status: 500 }))).rejects.toMatchObject({
      status: 500,
      code: null,
      message: "Сервер не ответил. Попробуйте ещё раз через минуту.",
    });
  });
});

describe("ошибки импорта каталога", () => {
  it.each([
    ["bad_csv", "Не удалось прочитать CSV"],
    ["bad_xlsx", "Excel-файл"],
    ["only_xlsx_or_csv", ".xlsx, .xls"],
    ["encrypted", "Снимите пароль"],
    ["ods", "LibreOffice"],
    ["markup", "веб-страница"],
    ["unknown_encoding", "UTF-8 или Windows-1251"],
    ["no_header", "названиями колонок"],
    ["no_data_rows", "добавьте строки с товарами"],
  ])("переводит код %s", async (code, fragment) => {
    await expect(unwrap(mockCall({ error: { detail: code }, status: 422 }))).rejects.toMatchObject({
      code,
      message: expect.stringContaining(fragment),
    });
  });
});

describe("errorText", () => {
  it("возвращает null для пустых ошибок", () => {
    expect(errorText(null)).toBeNull();
    expect(errorText(undefined)).toBeNull();
    expect(errorText("")).toBeNull();
  });

  it("возвращает текст ApiError и сообщение о сетевом сбое для прочих ошибок", () => {
    expect(errorText(new ApiError(404, "kb_not_found", "Статья не найдена."))).toBe(
      "Статья не найдена.",
    );
    expect(errorText(new TypeError("Failed to fetch"))).toBe(
      "Нет связи с сервером. Проверьте интернет и попробуйте снова.",
    );
    expect(errorText({ unexpected: true })).toBe(
      "Нет связи с сервером. Проверьте интернет и попробуйте снова.",
    );
  });
});
