const MESSAGES: Record<string, string> = {
  wrong_code: "Код неверный. Проверьте цифры или запросите новый.",
  code_expired: "Код устарел. Запросите новый.",
  too_many_requests: "Слишком много запросов. Подождите минуту и попробуйте снова.",
  too_many_attempts: "Слишком много попыток. Запросите новый код через несколько минут.",
  channel_unavailable: "Не удалось отправить код. Войдите по почте или попробуйте позже.",
  already_registered: "Такой номер или почта уже зарегистрированы. Войдите в кабинет.",
  user_disabled: "Доступ отключён. Обратитесь к владельцу магазина.",
  forbidden: "Этот раздел доступен только владельцу магазина.",
  telegram_token_invalid: "Telegram не принял токен. Скопируйте его из @BotFather целиком.",
  public_url_not_https:
    "У сервера нет HTTPS-адреса, а без него Telegram не подключается. Укажите PUBLIC_API_URL.",
  encryption_not_configured:
    "На сервере не задан ключ шифрования FERNET_KEY, сохранить ключи не получится.",
  domain_invalid: "Адрес сайта указан неверно. Пример: pion.kz",
  channel_in_use: "Этот бот или номер уже подключён к другому магазину.",
  channel_not_found: "Канал не найден. Обновите страницу.",
  channel_missing: "Этот диалог не связан с каналом, ответить в него нельзя.",
  channel_disabled:
    "Канал отключён. Подключите его снова на странице «Каналы», чтобы писать покупателям.",
  conversation_not_found: "Диалог не найден.",
  customer_not_found: "Покупатель не найден. Обновите страницу.",
  phone_invalid: "Укажите казахстанский номер в формате +7 700 123 45 67.",
  billing_requisites_not_configured:
    "Реквизиты Satushy ещё не заполнены, счёт выставить нельзя. Напишите в поддержку.",
  tenant_not_found: "Магазин не найден. Обновите список.",
  amount_required: "Укажите сумму пополнения или номер счёта.",
  invoice_not_found: "Счёт не найден в этом магазине. Проверьте номер.",
  invoice_already_paid: "Этот счёт уже оплачен. Повторного пополнения не было.",
  invoice_not_payable: "Этот счёт больше нельзя оплатить. Проверьте его статус.",
  amount_mismatch: "Сумма пополнения не совпадает с суммой счёта.",
  internal_tenant: "Статус внутреннего магазина Satushy нельзя изменить.",
  not_impersonating: "Режим входа от имени владельца уже завершён. Обновите страницу.",
  llm_unavailable: "Модель сейчас недоступна. На сервере не задан ключ GEMINI_API_KEY.",
  llm_failed: "Модель не ответила. Попробуйте ещё раз через минуту.",
  file_too_large: "Файл больше 20 МБ. Разделите его на части или удалите лишние колонки.",
  only_xlsx_or_csv: "Подойдёт файл Excel (.xlsx, .xls) или .csv.",
  empty_file: "Файл пустой. Проверьте, что в нём есть строки с товарами.",
  bad_csv:
    "Не удалось прочитать CSV. Сохраните таблицу из Excel как .xlsx или CSV и загрузите снова.",
  bad_xlsx:
    "Не удалось открыть Excel-файл. Откройте его в Excel, сохраните как .xlsx и загрузите снова.",
  unknown_encoding: "Кодировка файла не распознана. Сохраните CSV в UTF-8 или Windows-1251.",
  no_header: "В файле не найдена строка с названиями колонок.",
  no_data_rows: "В файле есть только названия колонок — добавьте строки с товарами.",
  encrypted: "Файл защищён паролем. Снимите пароль в Excel и загрузите снова.",
  ods: "Это файл LibreOffice (.ods). Сохраните его как .xlsx и загрузите снова.",
  markup: "Это веб-страница, а не таблица Excel. Откройте файл в Excel и сохраните как .xlsx.",
  sheet_not_public: "Таблица закрыта. Откройте в ней доступ «Все, у кого есть ссылка».",
  not_google_sheet: "Это не ссылка на Google Таблицу. Скопируйте адрес открытой таблицы целиком.",
  bad_gid: "Ссылка на лист повреждена. Откройте нужный лист и скопируйте адрес ещё раз.",
  sheet_download_failed:
    "Не удалось открыть таблицу. Откройте доступ по ссылке и попробуйте снова.",
  job_in_progress: "Этот файл уже загружается. Дождитесь окончания.",
  answer_empty: "Напишите ответ.",
  already_resolved: "На этот вопрос уже ответили.",
  no_previous_version: "Предыдущей версии нет.",
  telegram_not_connected: "Сначала подключите Telegram-бота на странице «Каналы».",
  cannot_remove_self: "Нельзя удалить самого себя.",
  shop_suspended: "Магазин заблокирован. Напишите в поддержку Satushy.",
  nothing_to_answer: "В диалоге пока нет вопроса покупателя, на который можно ответить.",
  demo_read_only:
    "В демо-магазине это отключено. Подключите свой магазин, чтобы настроить всё под себя.",
  demo_disabled: "Демо-режим выключен на этом сервере. Зарегистрируйте свой магазин.",
  settings_invalid: "Настройки не сохранены: проверьте значения в полях.",
  automation_busy: "Автоматизация уже запущена. Подождите минуту и запустите снова.",
  automation_disabled: "Автоматизация выключена. Включите её, чтобы запустить.",
  bot_paused: "Бот на паузе, поэтому покупателям он не пишет. Снимите паузу и отправьте снова.",
  followup_not_found: "Напоминание не найдено. Обновите страницу.",
  followup_decided: "По этому напоминанию решение уже принято.",
  step_not_found: "Шаг цепочки не найден. Обновите страницу.",
  wait_not_found: "Покупатель уже не ждёт этот товар. Обновите страницу.",
  already_waiting: "Этот покупатель уже ждёт товар: ему напишут, когда он появится.",
  step_decided: "По этому шагу уже решили: возможно, его отправил или пропустил коллега.",
  lead_webhook_not_found: "Сначала сохраните адрес вебхука.",
  webhook_url_invalid: "Адрес не подходит: введите полный URL без логина, пароля и фрагмента.",
  webhook_url_scheme: "Адрес не подходит: укажите адрес, который начинается с https://.",
  webhook_url_port: "Адрес не подходит: укажите порт 443 или порт от 1024 до 65535.",
  webhook_url_dns: "Адрес не подходит: имя сервера не удалось найти.",
  webhook_url_private: "Адрес не подходит: сервер должен быть доступен по публичному IP.",
  webhook_timeout: "Сервер не ответил вовремя.",
  site_url_invalid: "Ссылка не подходит. Вставьте адрес сайта, например pion.kz.",
  site_url_scheme: "Ссылка не подходит: нужен адрес сайта, который начинается с http или https.",
  site_url_port: "Ссылка не подходит: уберите из адреса номер порта после двоеточия.",
  site_url_dns: "Сайт с таким адресом не найден. Проверьте, нет ли опечатки.",
  site_url_private: "Этот адрес закрыт для чтения. Укажите сайт, который открывается из интернета.",
  site_other_host:
    "Сайт перенаправляет на другой адрес. Вставьте ссылку, на которой сайт открывается сразу.",
  site_redirects:
    "Сайт слишком много раз перенаправляет. Вставьте ссылку, где он открывается сразу.",
  site_unavailable:
    "Не получилось открыть сайт. Проверьте, что он работает, и попробуйте через несколько минут.",
  site_robots_denied:
    "Сайт просит роботов его не читать, и мы это уважаем. Заполните бота вручную ниже.",
  assemble_running: "Сайт уже читается. Дождитесь черновика.",
  assemble_no_draft: "Черновика больше нет: он хранится сутки. Прочитайте сайт заново.",
  assemble_llm_failed: "Не получилось разобрать страницы. Попробуйте ещё раз через минуту.",
  assemble_failed: "Не получилось собрать черновик. Попробуйте ещё раз через несколько минут.",
  webhook_network: "Не удалось подключиться к серверу получателя.",
  lead_not_found: "Заявка не найдена. Обновите страницу.",
  lead_not_cancelled: "Причину отказа можно указать только у отменённой заявки.",
  lead_closed: "Заявка закрыта — напоминание по ней поставить нельзя.",
  assignee_not_found: "Этого сотрудника нет в команде магазина.",
  assignee_invalid: "Ответственный указан неверно.",
  nothing_to_update: "Выберите, что изменить в отмеченных заявках.",
  slot_taken: "Это время у мастера уже занято. Выберите другое.",
  staff_not_found: "Мастер не найден. Обновите страницу.",
  appointment_not_found: "Запись не найдена. Обновите страницу.",
  exception_not_found: "Этот выходной уже удалён. Обновите страницу.",
  period_invalid: "Слишком длинный период: выберите не больше месяца.",
  product_not_found: "Товар не найден: возможно, его уже сняли с продажи. Обновите страницу.",
  product_name_required: "Укажите название товара.",
  product_name_taken: "Товар без артикула с таким названием уже есть в каталоге.",
  sku_taken: "Этот артикул уже закреплён за товаром.",
  kb_not_found: "Статья не найдена: возможно, её уже удалили. Обновите страницу.",
  kb_text_empty: "Напишите текст статьи.",
  niche_not_found: "Такой категории нет. Выберите категорию из списка.",
  tenders_source_missing:
    "Автопоиск по goszakup.gov.kz не подключён. Лоты можно добавлять вручную.",
  tenders_source_denied: "Портал госзакупок не принял токен. Проверьте GOSZAKUP_TOKEN на сервере.",
  tender_not_found: "Лот не найден. Обновите страницу.",
  tender_search_not_found: "Поиск не найден: возможно, его уже удалили. Обновите страницу.",
  tender_search_limit: "Поисков уже 20 — это предел. Удалите ненужный или объедините слова.",
  tender_portal_field: "Данные лота с портала меняются только на портале.",
  amount_range_invalid: "Сумма «от» больше суммы «до».",
  tender_profile_missing: "Сначала заполните реквизиты компании на вкладке «Реквизиты».",
  tender_calc_missing: "Сначала сохраните расчёт: из него берутся строки и цены.",
  tender_calc_too_large: "Сумма получилась слишком большой. Проверьте количество и цены.",
  tender_document_not_found: "Документ не найден: возможно, его уже удалили. Обновите страницу.",
  tender_document_type: "Подойдёт PDF, Word, Excel, фото (JPG, PNG) или ZIP-архив.",
  tender_document_limit: "Документов уже 1000 — это предел. Удалите ненужные.",
  title_required: "Напишите название.",
  keywords_required: "Добавьте хотя бы одно слово для поиска.",
  campaign_not_found: "Рассылка не найдена. Обновите список.",
  campaign_not_editable: "Отправленную или отменённую рассылку уже нельзя изменить.",
  campaign_not_sendable: "Эту рассылку уже запустили или отменили.",
  campaign_not_cancellable: "Остановить можно только запланированную или идущую рассылку.",
  campaign_confirm_required: "Подтвердите отправку с числом получателей.",
  campaign_audience_changed:
    "Число получателей изменилось. Проверьте аудиторию и подтвердите снова.",
  campaign_no_recipients: "Нет покупателей, которым можно отправить это сообщение.",
  campaign_template_not_approved:
    "Шаблон WhatsApp ещё не одобрен Meta. Дождитесь одобрения или уберите шаблон из рассылки.",
  template_not_found: "Шаблон не найден. Обновите список.",
  template_not_marketing: "Для рассылки подходит только рекламный шаблон.",
  template_not_editable: "Шаблон на проверке или одобрен, его уже нельзя изменить.",
  template_not_deletable: "Удалить можно только черновик или отклонённый шаблон.",
  template_lang_locked: "Язык шаблона, отправленного в Meta, изменить нельзя. Создайте новый.",
  template_not_submitted: "Шаблон ещё не отправлен на проверку.",
  template_channel_not_whatsapp: "Шаблоны нужны только для WhatsApp. Выберите канал WhatsApp.",
  template_channel_unavailable: "Канал WhatsApp отключён или не найден.",
  template_waba_missing:
    "У канала нет WhatsApp Business Account ID. Переподключите WhatsApp на странице «Каналы».",
  template_meta_unavailable: "Meta сейчас не отвечает. Попробуйте через минуту.",
  template_body_empty: "Напишите текст шаблона.",
  template_unknown_variable: "В шаблоне можно использовать только {имя}, без других скобок.",
  template_variable_at_edge: "Meta не принимает {имя} в самом начале или в самом конце текста.",
  template_variables_adjacent: "Два {имя} подряд Meta не примет. Разделите их словами.",
  template_body_too_long: "Текст шаблона длиннее 1024 знаков.",
  campaign_text_invalid:
    "Модель указала неподходящую цену или выдумала условия. Попробуйте ещё раз или напишите текст вручную.",
  owner_telegram_not_linked:
    "Не удалось отправить себе: подключите Telegram-бота и привяжите свой чат в настройках.",
  audience_filter_invalid: "Проверьте диапазон дней последнего сообщения.",
  post_not_found: "Пост не найден. Обновите план.",
  post_not_editable: "Пост уже публикуется или вышел, его нельзя изменить.",
  post_not_cancellable: "Снять можно только запланированный пост.",
  post_body_empty: "Сначала напишите текст поста.",
  post_image_required: "Для Instagram нужна картинка.",
  post_channel_not_connected: "Подключите Telegram-канал выше на этой странице.",
  post_time_invalid: "Выберите время в будущем, не дальше трёх месяцев.",
  post_confirm_required: "Подтвердите публикацию.",
  post_text_invalid:
    "Модель указала цену не из каталога или выдумала скидку. Попробуйте ещё раз или напишите текст сами.",
  post_channel_not_found:
    "Канал не найден. Проверьте адрес и что бот магазина добавлен в канал администратором.",
  post_channel_no_rights: "Бот есть в канале, но не может публиковать. Дайте ему право публикации.",
  telegram_bot_missing: "Сначала подключите Telegram-бота магазина в разделе «Каналы».",
  product_image_missing: "У товара нет фото в каталоге.",
  image_invalid_type: "Подойдёт фото в JPEG, PNG или WEBP.",
  image_too_large: "Фото слишком большое. Уменьшите его и загрузите снова.",
  image_empty: "Файл пустой. Выберите другое фото.",
  storage_unavailable: "Хранилище фото не отвечает. Попробуйте ещё раз через минуту.",
  photo_not_found: "Этого фото уже нет.",
  post_owner_not_linked:
    "Привяжите свой Telegram в настройках: туда придёт напоминание для Instagram.",
  plan_start_invalid: "План можно составить с сегодняшнего дня и не дальше трёх месяцев.",
};

export function apiMessage(code: string | null): string | null {
  return code ? (MESSAGES[code] ?? null) : null;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
    readonly fields: readonly string[] = [],
  ) {
    super(message);
  }
}

function validationFields(error: unknown): string[] {
  const detail = (error as { detail?: unknown } | undefined)?.detail;
  if (!Array.isArray(detail)) return [];
  return detail.flatMap((item) => {
    const loc: unknown = item?.loc;
    return Array.isArray(loc) && loc[0] === "body" && typeof loc[1] === "string" ? [loc[1]] : [];
  });
}

function readDetail(error: unknown): { code: string | null; message: string | null } {
  const detail = (error as { detail?: unknown } | undefined)?.detail;
  if (typeof detail === "string") return { code: detail, message: apiMessage(detail) };
  if (Array.isArray(detail)) {
    const lines = detail.map((item) => (typeof item === "string" ? item : null)).filter(Boolean);
    return { code: null, message: lines.length ? lines.join(". ") : "Проверьте заполненные поля." };
  }
  return { code: null, message: null };
}

export async function unwrap<T>(
  call: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  const { data, error, response } = await call;
  if (response.ok) return data as T;
  const { code, message } = readDetail(error);
  const fallback =
    response.status >= 500
      ? "Сервер не ответил. Попробуйте ещё раз через минуту."
      : "Запрос не выполнен. Проверьте данные и попробуйте снова.";
  throw new ApiError(response.status, code, message ?? fallback, validationFields(error));
}

export function errorText(error: unknown): string | null {
  if (!error) return null;
  if (error instanceof ApiError) return error.message;
  return "Нет связи с сервером. Проверьте интернет и попробуйте снова.";
}
