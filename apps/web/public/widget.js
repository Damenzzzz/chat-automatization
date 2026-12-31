(function () {
  "use strict";

  const script = document.currentScript;
  if (!script || !window.fetch) return;

  const TEXTS = {
    ru: {
      title: "Онлайн-консультант",
      open: "Открыть чат",
      fold: "Свернуть чат",
      close: "Закрыть чат",
      unread: "новые сообщения",
      placeholder: "Напишите сообщение…",
      message: "Сообщение",
      send: "Отправить",
      typing: "Печатает",
      failed: "Не удалось отправить.",
      retry: "Повторить",
      down: "К новым сообщениям",
      restart: "Начать заново",
      restartAsk: "Переписка исчезнет с этого устройства. Начать новый диалог?",
      cancel: "Отмена",
      dismiss: "Скрыть подсказку",
      offline: "Сейчас отвечает менеджер. Он увидит сообщение и напишет сюда.",
      starters: "Частые вопросы",
      greeting: "Здравствуйте! Чем помочь?",
      today: "Сегодня",
      yesterday: "Вчера",
      products: "Товары из ответа",
      order: "Заказать",
      request: "Оставить заявку",
      stock: "В наличии: {} шт.",
      stockNone: "Нет в наличии",
      stockAsk: "Наличие уточнит менеджер",
      priceAsk: "Цену назовёт менеджер",
      name: "Имя",
      phone: "Телефон",
      qty: "Количество",
      comment: "Комментарий, если нужен",
      question: "Вопрос, если есть",
      total: "Итого:",
      submit: "Отправить заявку",
      ordered: "Заявка №{} принята.",
      calls: "Менеджер свяжется с вами.",
      call: "Оставить телефон",
      callTitle: "Оставьте телефон, и менеджер свяжется с вами",
      callSubmit: "Отправить",
      called: "Телефон передан менеджеру.",
      phoneBad: "Проверьте телефон: нужен казахстанский номер, например +7 701 123 45 67.",
      qtyBad: "Укажите количество от 1.",
      few: "Осталось только {} шт. Измените количество.",
      ended: "Товар закончился.",
      priceBad: "Цена изменилась, теперь {}. Если подходит, отправьте ещё раз.",
      gone: "Этого товара больше нет в продаже.",
      often: "Слишком много заявок подряд. Попробуйте позже.",
      helped: "Помог ли ответ?",
      yes: "Да",
      no: "Нет",
      thanks: "Спасибо за ответ!",
      photo: "Фото",
      attach: "Прикрепить фото",
      detach: "Убрать фото",
      photoBad: "Фото не подошло: нужен JPEG, PNG или WebP до 10 МБ.",
    },
    kk: {
      title: "Онлайн-кеңесші",
      open: "Чатты ашу",
      fold: "Чатты жию",
      close: "Чатты жабу",
      unread: "жаңа хабарламалар",
      placeholder: "Хабарлама жазыңыз…",
      message: "Хабарлама",
      send: "Жіберу",
      typing: "Жазып жатыр",
      failed: "Жіберілмеді.",
      retry: "Қайталау",
      down: "Жаңа хабарламаларға",
      restart: "Қайта бастау",
      restartAsk: "Хат алмасу осы құрылғыдан өшеді. Жаңа диалог бастайсыз ба?",
      cancel: "Бас тарту",
      dismiss: "Жасыру",
      offline: "Қазір менеджер жауап береді. Ол хабарламаны көріп, осында жазады.",
      starters: "Жиі қойылатын сұрақтар",
      greeting: "Сәлеметсіз бе! Қандай көмек керек?",
      today: "Бүгін",
      yesterday: "Кеше",
      products: "Жауаптағы тауарлар",
      order: "Тапсырыс беру",
      request: "Өтінім қалдыру",
      stock: "Қолда бар: {} дана",
      stockNone: "Қазір жоқ",
      stockAsk: "Бар-жоғын менеджер нақтылайды",
      priceAsk: "Бағасын менеджер айтады",
      name: "Атыңыз",
      phone: "Телефон",
      qty: "Саны",
      comment: "Түсініктеме, қажет болса",
      question: "Сұрағыңыз, болса",
      total: "Барлығы:",
      submit: "Өтінім жіберу",
      ordered: "№{} өтінім қабылданды.",
      calls: "Менеджер сізге хабарласады.",
      call: "Телефон қалдыру",
      callTitle: "Телефоныңызды қалдырыңыз, менеджер хабарласады",
      callSubmit: "Жіберу",
      called: "Телефоныңыз менеджерге берілді.",
      phoneBad: "Телефонды тексеріңіз: қазақстандық нөмір керек, мысалы +7 701 123 45 67.",
      qtyBad: "Санын 1-ден бастап жазыңыз.",
      few: "Тек {} дана қалды. Санын өзгертіңіз.",
      ended: "Тауар таусылды.",
      priceBad: "Баға өзгерді, енді {}. Келіссеңіз, қайта жіберіңіз.",
      gone: "Бұл тауар енді сатылмайды.",
      often: "Өтінім тым көп жіберілді. Кейінірек көріңіз.",
      helped: "Жауап көмектесті ме?",
      yes: "Иә",
      no: "Жоқ",
      thanks: "Жауабыңызға рақмет!",
      photo: "Фото",
      attach: "Фото тіркеу",
      detach: "Фотоны алып тастау",
      photoBad: "Фото жарамады: 10 МБ-қа дейінгі JPEG, PNG немесе WebP керек.",
    },
  };
  const CHAT = "M4 5h16v11H10l-5 4v-4H4zM8.5 10.5h.01M12 10.5h.01M15.5 10.5h.01";
  const CROSS = "M6 6l12 12M18 6L6 18";
  const DOWN = "M12 5v14M6 13l6 6 6-6";
  const RESTART = "M4 12a8 8 0 1 0 2.5-5.8M4 4v4.5h4.5";
  const SEND = "M5 12h13M12 5.5l6.5 6.5-6.5 6.5";
  const PHOTO = "M4 7h3.5L9 5h6l1.5 2H20v12H4zM12 9.5a3.25 3.25 0 1 0 .01 0";
  const DONE = "M5 12.5l4.5 4.5L19 7.5";
  const DEFAULT_COLOR = "#006c82";
  const INK = "#14213d";
  const MAX_HISTORY = 50;
  const PHOTO_SIDE = 1600;
  const PEEK_MS = 4000;
  const RECENT_MS = 15 * 60 * 1000;
  const KEEP_MS = 3 * 24 * 3600 * 1000;
  const QUIET_MS = 3 * 60 * 1000;
  const RATE_UNTIL_MS = 24 * 3600 * 1000;

  function boot(tag) {
    const key = tag.getAttribute("data-key");
    const api = (tag.getAttribute("data-api") || "").replace(/\/+$/, "");
    if (!key || !api || document.getElementById("satushy-widget")) return;

    const preview = parse(tag.getAttribute("data-preview"));
    const fixed = {
      color: tag.getAttribute("data-color"),
      title: tag.getAttribute("data-title"),
    };
    const base = `${api}/widget/${encodeURIComponent(key)}`;
    const storageKey = `satushy:${key}`;
    const configKey = `${storageKey}:config`;
    const inviteKey = `${storageKey}:invited`;
    const mobile = window.matchMedia ? window.matchMedia("(max-width:480px)") : { matches: false };

    let config = preview || parse(read("localStorage", configKey)) || {};
    let lang = language();
    let t = TEXTS[lang];
    let state = load();
    let opening = null;
    let configured = null;
    let stream = null;
    let retryDelay = 1000;
    let retryTimer = null;
    let typingTimer = null;
    let awaiting = false;
    let peeking = false;
    let pinned = true;
    let rateTimer = null;
    let sheetFor = null;
    let sheetOpener = null;
    let sheetKey = "";
    let sheetId = "";
    let picked = null;
    /** Снимки видны до перезагрузки страницы: в историю браузера они не попадают. */
    const shots = new Map();

    const host = el("div");
    host.id = "satushy-widget";
    const root = host.attachShadow({ mode: "open" });
    root.appendChild(styles());

    const launcher = button("launcher", icon(CHAT, 26));
    launcher.setAttribute("aria-expanded", "false");
    launcher.setAttribute("aria-haspopup", "dialog");
    const badge = el("span", "badge");
    badge.setAttribute("aria-hidden", "true");
    launcher.appendChild(badge);

    const invite = el("div", "invite");
    invite.hidden = true;
    const inviteOpen = button("invite-open");
    const inviteClose = button("invite-close", icon(CROSS, 14));
    invite.append(inviteOpen, inviteClose);

    const panel = el("section", "panel");
    panel.hidden = true;
    panel.setAttribute("role", "dialog");

    const header = el("header", "header");
    const heading = el("h2", "title");
    const restart = button("tool", icon(RESTART, 18));
    const close = button("tool", icon(CROSS, 18));
    header.append(heading, restart, close);

    const log = el("div", "log");
    log.setAttribute("role", "log");
    log.setAttribute("aria-live", "polite");
    log.tabIndex = 0;

    const typing = el("div", "typing");
    typing.setAttribute("role", "status");
    typing.append(el("i"), el("i"), el("i"));
    const typingText = el("span", "sr");
    typing.appendChild(typingText);
    typing.hidden = true;

    const down = button("down", icon(DOWN, 18));
    down.hidden = true;

    const confirm = el("div", "confirm");
    confirm.setAttribute("role", "alertdialog");
    confirm.hidden = true;
    const confirmText = el("p");
    const confirmYes = button("solid");
    const confirmNo = button("plain");
    const confirmRow = el("div", "row");
    confirmRow.append(confirmYes, confirmNo);
    confirm.append(confirmText, confirmRow);

    const form = el("form", "form");
    const input = el("textarea", "input");
    input.rows = 1;
    input.maxLength = 2000;
    input.setAttribute("enterkeyhint", "send");
    const submit = el("button", "send");
    submit.type = "submit";
    submit.appendChild(icon(SEND, 20));
    const attach = button("attach", icon(PHOTO, 22));
    const picker = el("input");
    picker.type = "file";
    picker.accept = "image/*";
    picker.hidden = true;
    const draft = el("div", "draft");
    draft.hidden = true;
    const detach = button("attach", icon(CROSS, 18));
    form.append(draft, picker, attach, input, submit);

    const sheet = el("form", "sheet");
    sheet.noValidate = true;
    sheet.hidden = true;
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-labelledby", "sheet-title");
    const sheetTitle = el("h3");
    sheetTitle.id = "sheet-title";
    const fields = {
      name: field("input", "name", { autocomplete: "name", maxlength: 100 }),
      phone: field("input", "phone", {
        type: "tel",
        autocomplete: "tel",
        maxlength: 32,
        placeholder: "+7 701 123 45 67",
      }),
      qty: field("input", "qty", { type: "number", inputmode: "numeric", min: 1 }),
      comment: field("textarea", "comment", { rows: 2, maxlength: 500 }),
    };
    const sheetTotal = el("p", "total");
    const sheetError = el("p", "error");
    sheetError.id = "sheet-error";
    sheetError.setAttribute("role", "alert");
    const sheetSend = el("button", "solid");
    sheetSend.type = "submit";
    const sheetCancel = button("plain");
    const sheetRow = el("div", "row");
    sheetRow.append(sheetSend, sheetCancel);
    sheet.append(
      sheetTitle,
      ...Object.keys(fields).map((name) => fields[name].box),
      sheetError,
      sheetRow,
    );
    fields.qty.box.after(sheetTotal);

    const tail = el("div", "tail");

    const body = el("div", "body");
    body.append(log, down);
    panel.append(header, body, typing, confirm, form, sheet);
    root.append(panel, invite, launcher);

    look();
    draw();
    document.body.appendChild(host);

    launcher.addEventListener("click", () => setOpen(panel.hidden));
    inviteOpen.addEventListener("click", () => setOpen(true));
    inviteClose.addEventListener("click", () => {
      invite.hidden = true;
      launcher.focus();
    });
    close.addEventListener("click", () => {
      setOpen(false);
      launcher.focus();
    });
    restart.addEventListener("click", () => {
      confirm.hidden = !confirm.hidden;
      if (!confirm.hidden) confirmYes.focus();
    });
    confirmNo.addEventListener("click", () => {
      confirm.hidden = true;
      input.focus();
    });
    confirmYes.addEventListener("click", startOver);
    down.addEventListener("click", () => scrollDown(true));
    sheet.addEventListener("submit", (event) => {
      event.preventDefault();
      sendSheet();
    });
    sheetCancel.addEventListener("click", () => closeSheet(true));
    fields.qty.input.addEventListener("input", showTotal);
    log.addEventListener("scroll", () => {
      pinned = atBottom();
      if (pinned) down.hidden = true;
    });
    // Картинка получает высоту после загрузки: свежий ответ не должен уехать за край.
    log.addEventListener("load", () => pinned && scrollDown(true), true);
    root.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !panel.hidden) {
        event.stopPropagation();
        if (!confirm.hidden) {
          confirm.hidden = true;
          input.focus();
          return;
        }
        if (!sheet.hidden) return closeSheet(true);
        setOpen(false);
        launcher.focus();
      } else if (event.key === "Tab" && !panel.hidden && mobile.matches) {
        trap(event);
      }
    });
    attach.addEventListener("click", () => picker.click());
    picker.addEventListener("change", () => {
      pick(picker.files[0]);
      picker.value = "";
    });
    detach.addEventListener("click", () => {
      pick(null);
      input.focus();
    });
    input.addEventListener("paste", (event) => {
      const files = Array.from((event.clipboardData && event.clipboardData.files) || []);
      const file = files.find((item) => item.type.indexOf("image/") === 0);
      if (!file) return;
      event.preventDefault();
      pick(file);
    });
    input.addEventListener("input", grow);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        submitForm();
      }
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      submitForm();
    });
    window.addEventListener("storage", (event) => {
      if (event.key === storageKey) adopt();
    });
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", fitViewport);
      window.visualViewport.addEventListener("scroll", fitViewport);
    }

    if (preview) {
      launcher.hidden = false;
      setOpen(true, false);
      window.addEventListener("message", (event) => {
        if (event.source !== window.parent || !event.data || !event.data.satushyPreview) return;
        config = event.data.satushyPreview;
        lang = language();
        t = TEXTS[lang];
        look();
        draw();
      });
      return;
    }
    launcher.hidden = !read("localStorage", configKey);
    const reveal = setTimeout(() => (launcher.hidden = false), 2500);
    whenIdle(() => {
      loadConfig().then(() => {
        clearTimeout(reveal);
        launcher.hidden = false;
        scheduleInvite();
        peek();
      });
    });

    function language() {
      if (config.language === "ru" || config.language === "kk") return config.language;
      const wanted = (document.documentElement.lang || navigator.language || "").toLowerCase();
      return wanted.indexOf("kk") === 0 ? "kk" : "ru";
    }

    function loadConfig() {
      if (!configured) {
        configured = fetch(`${base}/config`, { credentials: "omit" })
          .then((response) => {
            if (!response.ok) throw new Error(String(response.status));
            return response.json();
          })
          .then((fresh) => {
            config = fresh;
            write("localStorage", configKey, JSON.stringify(fresh));
            lang = language();
            t = TEXTS[lang];
            look();
            draw();
          })
          .catch(() => {
            configured = null;
          });
      }
      return configured;
    }

    function look() {
      const accent = hex(fixed.color) || hex(config.color) || DEFAULT_COLOR;
      const onAccent = contrast(accent, "#ffffff") >= 4.5 ? "#ffffff" : INK;
      const strip = mix(accent, onAccent === INK ? "#ffffff" : "#000000", 0.22);
      host.style.setProperty("--accent", accent);
      host.style.setProperty("--on-accent", onAccent);
      host.style.setProperty("--strip", strip);
      host.style.setProperty("--accent-text", contrast(accent, "#ffffff") >= 4.5 ? accent : INK);
      host.setAttribute("data-side", config.side === "left" ? "left" : "right");
      host.lang = lang;

      const title = fixed.title || config.title || t.title;
      heading.textContent = title;
      panel.setAttribute("aria-label", title);
      label(close, t.close);
      label(restart, t.restart);
      label(down, t.down);
      label(submit, t.send);
      label(attach, t.attach);
      label(detach, t.detach);
      label(inviteClose, t.dismiss);
      input.placeholder = t.placeholder;
      input.setAttribute("aria-label", t.message);
      typingText.textContent = t.typing;
      confirmText.textContent = t.restartAsk;
      confirmYes.textContent = t.restart;
      confirmNo.textContent = t.cancel;
      inviteOpen.textContent = config.invite || "";
      fields.name.label.textContent = t.name;
      fields.phone.label.textContent = t.phone;
      fields.qty.label.textContent = t.qty;
      sheetCancel.textContent = t.cancel;
      showUnread();
    }

    function texts() {
      return (config.texts && config.texts[lang]) || {};
    }

    function draw() {
      const keep = atBottom();
      log.replaceChildren();
      const hello = el("div", "bubble bot");
      hello.appendChild(rich(texts().greeting || t.greeting));
      log.appendChild(hello);
      if (!state.messages.length) drawStarters();
      let day = null;
      state.messages.forEach((message) => {
        const next = message.at ? new Date(message.at).toDateString() : day;
        if (message.at && next !== day) log.appendChild(dayLine(message.at));
        day = next;
        render(message);
      });
      restart.hidden = !state.messages.length;
      drawTail();
      if (keep) scrollDown(true);
    }

    /** Последней строкой: «оставьте телефон», пока бот молчит, или вопрос об ответе. */
    function drawTail() {
      clearTimeout(rateTimer);
      tail.remove();
      const offline = config.online === false;
      const wait = offline && !state.contacted ? null : rateDelay();
      if (offline) {
        const note = el("p", "note");
        note.textContent = t.offline;
        tail.replaceChildren(note);
        if (!state.contacted) {
          const call = button("starter");
          call.textContent = t.call;
          call.addEventListener("click", () => openSheet(null, call));
          tail.appendChild(call);
        }
        log.appendChild(tail);
      }
      if (wait === null || panel.hidden) return;
      if (wait > 0) rateTimer = setTimeout(drawTail, wait);
      else askRating();
    }

    /** Через сколько спросить, помог ли ответ; null — не спрашивать. */
    function rateDelay() {
      const last = state.messages[state.messages.length - 1];
      if (preview || !last || state.rated || (state.asked && state.asked !== last.id)) return null;
      const quiet = Date.now() - (last.at || 0);
      if (quiet > RATE_UNTIL_MS) return null;
      if (last.order) return 0;
      const replies = state.messages.filter((message) => message.role === "bot").length;
      return last.role === "bot" && replies > 1 ? Math.max(0, QUIET_MS - quiet) : null;
    }

    function askRating() {
      const keep = atBottom();
      const text = el("p", "note");
      text.textContent = t.helped;
      const row = el("div", "row");
      [true, false].forEach((helpful) => {
        const answer = button("plain");
        answer.textContent = helpful ? t.yes : t.no;
        answer.addEventListener("click", () => {
          Array.from(row.children).forEach((item) => (item.disabled = true));
          post("rating", { helpful: helpful })
            .then((response) => {
              if (!response.ok) throw new Error(String(response.status));
              state.rated = true;
              save();
              text.textContent = t.thanks;
              row.remove();
              log.focus();
            })
            .catch(() => {
              text.textContent = `${t.failed} ${t.helped}`;
              Array.from(row.children).forEach((item) => (item.disabled = false));
            });
        });
        row.appendChild(answer);
      });
      tail.replaceChildren(text, row);
      log.appendChild(tail);
      state.asked = state.messages[state.messages.length - 1].id;
      save();
      if (keep) scrollDown(true);
    }

    function drawStarters() {
      const items = texts().starters || [];
      if (!items.length) return;
      const list = el("div", "starters");
      list.setAttribute("role", "group");
      list.setAttribute("aria-label", t.starters);
      items.forEach((text) => {
        const starter = button("starter");
        starter.textContent = text;
        starter.addEventListener("click", () => {
          say(text);
          input.focus();
        });
        list.appendChild(starter);
      });
      log.appendChild(list);
    }

    function dayLine(at) {
      const line = el("p", "note");
      const day = new Date(at).toDateString();
      const now = new Date();
      if (day === now.toDateString()) line.textContent = t.today;
      else if (day === new Date(now.getTime() - 86400000).toDateString())
        line.textContent = t.yesterday;
      else
        line.textContent = new Date(at).toLocaleDateString(lang, { day: "numeric", month: "long" });
      return line;
    }

    function setOpen(open, focus) {
      panel.hidden = !open;
      invite.hidden = true;
      launcher.setAttribute("aria-expanded", String(open));
      if (mobile.matches && open) panel.setAttribute("aria-modal", "true");
      else panel.removeAttribute("aria-modal");
      if (open) {
        if (!preview) loadConfig();
        state.unread = 0;
        save();
        fitViewport();
        if (state.session) connect();
        drawTail();
        scrollDown(true);
        if (focus !== false) input.focus();
      } else if (!wantsStream()) {
        disconnect();
      }
      showUnread();
    }

    function showUnread() {
      const count = panel.hidden ? state.unread || 0 : 0;
      badge.textContent = count > 9 ? "9+" : count ? String(count) : "";
      badge.hidden = !count;
      label(launcher, panel.hidden ? (count ? `${t.open}, ${t.unread}: ${count}` : t.open) : t.fold);
    }

    function scheduleInvite() {
      if (!config.invite || state.messages.length || read("sessionStorage", inviteKey)) return;
      setTimeout(
        () => {
          if (!panel.hidden || state.messages.length || read("sessionStorage", inviteKey))
            return;
          write("sessionStorage", inviteKey, "1");
          invite.hidden = false;
        },
        Math.max(5, config.invite_delay || 20) * 1000,
      );
    }

    /** Ответ менеджера мог прийти, пока покупателя не было на сайте. */
    function peek() {
      const last = state.messages[state.messages.length - 1];
      if (!state.session || !panel.hidden || !last || Date.now() - (last.at || 0) > KEEP_MS) return;
      peeking = true;
      connect();
      setTimeout(() => {
        peeking = false;
        if (!wantsStream()) disconnect();
      }, PEEK_MS);
    }

    /** После свежей переписки ждём ответ и в свёрнутом чате: менеджер отвечает не сразу. */
    function wantsStream() {
      const last = state.messages[state.messages.length - 1];
      const recent = last && Date.now() - (last.at || 0) < RECENT_MS;
      return !preview && (!panel.hidden || awaiting || peeking || Boolean(recent));
    }

    function submitForm() {
      const text = input.value.trim();
      const file = picked;
      if (!text && !file) return;
      input.value = "";
      grow();
      pick(null);
      say(text, file);
    }

    function pick(file) {
      picked = file || null;
      draft.hidden = !picked;
      draft.replaceChildren();
      if (picked) draft.append(shot(URL.createObjectURL(picked)), detach);
      if (picked) input.focus();
    }

    function shot(url) {
      const image = el("img", "shot");
      image.alt = t.photo;
      image.src = url;
      return image;
    }

    function say(text, file) {
      const id = randomId(16);
      if (file) shots.set(id, URL.createObjectURL(file));
      remember({ id: id, role: "customer", text: text, photo: Boolean(file), at: Date.now() });
      deliver({ id: id, text: text, file: file });
    }

    /** Меньше трафика покупателю; заодно снимок теряет координаты и модель телефона. */
    function shrink(file) {
      return Promise.resolve()
        .then(() => createImageBitmap(file))
        .then((image) => {
          const scale = Math.min(1, PHOTO_SIDE / Math.max(image.width, image.height));
          const canvas = el("canvas");
          canvas.width = Math.round(image.width * scale);
          canvas.height = Math.round(image.height * scale);
          const paint = canvas.getContext("2d");
          paint.fillStyle = "#fff";
          paint.fillRect(0, 0, canvas.width, canvas.height);
          paint.drawImage(image, 0, 0, canvas.width, canvas.height);
          return new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.88));
        })
        .then((small) => small || file)
        .catch(() => file);
    }

    function upload(message) {
      return shrink(message.file).then((file) => {
        const data = new FormData();
        data.append("id", message.id);
        data.append("text", message.text);
        if (message.page) data.append("page_url", message.page.url);
        if (message.page) data.append("page_title", message.page.title);
        data.append("file", file, "photo");
        return post("photos", data);
      });
    }

    function deliver(message) {
      if (preview) return;
      showTyping(config.online !== false);
      message.page = page();
      (message.file ? upload(message) : post("messages", message))
        .then((response) => {
          if (response.status === 413 || response.status === 415) {
            showTyping(false);
            renderFailure();
            return;
          }
          if (!response.ok) throw new Error(String(response.status));
          connect();
        })
        .catch(() => {
          showTyping(false);
          renderFailure(message);
        });
    }

    function post(path, data, retried) {
      const plain = data instanceof FormData;
      return ensureSession()
        .then((session) =>
          fetch(`${base}/${path}`, {
            method: "POST",
            credentials: "omit",
            headers: Object.assign(
              { "X-Widget-Session": session },
              plain ? {} : { "Content-Type": "application/json" },
            ),
            body: plain ? data : JSON.stringify(data),
          }),
        )
        .then((response) =>
          dropSession(response) && !retried ? post(path, data, true) : response,
        );
    }

    function page() {
      if (location.protocol.indexOf("http") !== 0) return undefined;
      const h1 = document.querySelector("h1");
      const title = ((h1 && h1.textContent) || document.title || "").replace(/\s+/g, " ").trim();
      return {
        url: (location.origin + location.pathname).slice(0, 500),
        title: title.slice(0, 200),
      };
    }

    function ensureSession() {
      if (state.session && state.session.indexOf(".") > 0) return Promise.resolve(state.session);
      if (!opening) {
        opening = fetch(`${base}/session`, { method: "POST", credentials: "omit" })
          .then((response) => {
            if (!response.ok) throw new Error(String(response.status));
            return response.json();
          })
          .then((fresh) => {
            state.session = fresh.session;
            state.lastEventId = null;
            write("localStorage", storageKey, JSON.stringify(state));
            return state.session;
          })
          .finally(() => {
            opening = null;
          });
      }
      return opening;
    }

    function dropSession(response) {
      if (response.status !== 400) return false;
      state.session = null;
      write("localStorage", storageKey, JSON.stringify(state));
      return true;
    }

    function startOver() {
      disconnect();
      showTyping(false);
      confirm.hidden = true;
      closeSheet();
      pick(null);
      shots.clear();
      state = empty();
      write("localStorage", storageKey, JSON.stringify(state));
      draw();
      input.focus();
    }

    function connect() {
      if (stream || !wantsStream()) return;
      clearTimeout(retryTimer);
      const controller = new AbortController();
      stream = controller;
      ensureSession()
        .then((session) => {
          const headers = { "X-Widget-Session": session };
          if (state.lastEventId) headers["Last-Event-ID"] = state.lastEventId;
          return fetch(`${base}/stream`, {
            credentials: "omit",
            headers: headers,
            signal: controller.signal,
          });
        })
        .then((response) => {
          dropSession(response);
          if (!response.ok || !response.body) throw new Error(String(response.status));
          retryDelay = 1000;
          return readEvents(response.body.getReader());
        })
        .catch(() => undefined)
        .then(() => {
          if (stream !== controller) return;
          stream = null;
          if (wantsStream()) {
            retryTimer = setTimeout(connect, retryDelay);
            retryDelay = Math.min(retryDelay * 2, 15000);
          }
        });
    }

    function disconnect() {
      clearTimeout(retryTimer);
      if (stream) {
        stream.abort();
        stream = null;
      }
    }

    function readEvents(reader) {
      const decoder = new TextDecoder();
      let buffer = "";
      function pump() {
        return reader.read().then((chunk) => {
          if (chunk.done) return undefined;
          buffer += decoder.decode(chunk.value, { stream: true });
          const parts = buffer.split("\n\n");
          buffer = parts.pop();
          parts.forEach(handleEvent);
          return pump();
        });
      }
      return pump();
    }

    function handleEvent(raw) {
      let id = null;
      let data = "";
      raw.split("\n").forEach((line) => {
        if (line.indexOf("id: ") === 0) id = line.slice(4);
        else if (line.indexOf("data: ") === 0) data += line.slice(6);
      });
      const message = data && parse(data);
      if (!message) return;
      showTyping(false);
      if (id) state.lastEventId = later(state.lastEventId, id);
      const fresh = remember({
        id: id || randomId(8),
        role: "bot",
        text: message.text || "",
        cards: message.cards || [],
        at: id ? Number(id.split("-")[0]) : Date.now(),
      });
      if (panel.hidden) {
        if (fresh) state.unread = (state.unread || 0) + 1;
        save();
        showUnread();
        if (!wantsStream()) disconnect();
      }
    }

    function remember(message) {
      if (state.messages.some((known) => known.id === message.id)) return false;
      const first = !state.messages.length;
      const bottom = atBottom();
      const previous = state.messages[state.messages.length - 1];
      state.messages = state.messages.concat(message).slice(-MAX_HISTORY);
      save();
      if (first) draw();
      else {
        if (previous && new Date(previous.at || 0).toDateString() !== new Date(message.at).toDateString())
          log.appendChild(dayLine(message.at));
        render(message);
        drawTail();
      }
      if (message.role !== "bot" || bottom || first) scrollDown(true);
      else down.hidden = false;
      return true;
    }

    function render(message) {
      if (message.text || message.photo) {
        const bubble = el("div", `bubble ${message.role}`);
        if (message.role === "done") bubble.appendChild(icon(DONE, 20));
        if (message.photo) {
          const url = shots.get(message.id);
          const mark = el("p");
          mark.textContent = t.photo;
          bubble.appendChild(url ? shot(url) : mark);
        }
        bubble.appendChild(rich(message.text));
        if (message.at) {
          const time = el("time");
          time.dateTime = new Date(message.at).toISOString();
          time.textContent = new Date(message.at).toLocaleTimeString("ru", {
            hour: "2-digit",
            minute: "2-digit",
          });
          bubble.appendChild(time);
        }
        log.appendChild(bubble);
      }
      const cards = message.cards || [];
      const goods = cards.filter((card) => card.product_id);
      cards.filter((card) => !card.product_id).forEach((card) => log.appendChild(renderCard(card)));
      if (!goods.length) return;
      const list = el("div", goods.length > 1 ? "goods" : "goods one");
      list.setAttribute("role", "group");
      list.setAttribute("aria-label", t.products);
      goods.forEach((card) => list.appendChild(renderProduct(card)));
      log.appendChild(list);
    }

    function photo(card) {
      let src = card.image_url || "";
      if (/^products\/[\w-]+\/photo\?v=\w+$/.test(src)) src = `${base}/${src}`;
      else if (src.indexOf("https://") !== 0) return null;
      const image = el("img", "photo");
      image.src = src;
      image.alt = "";
      image.loading = "lazy";
      image.addEventListener("error", () => image.remove());
      return image;
    }

    function renderProduct(card) {
      const box = el("div", "product");
      const image = photo(card);
      if (image) box.appendChild(image);
      const about = el("div", "about");
      const title = el("p", "name");
      title.textContent = card.title;
      const price = el("p", "price");
      price.textContent = card.price === null ? t.priceAsk : money(card.price);
      about.append(title, price);
      if (!config.service) {
        const stock = el("p", "stock");
        stock.textContent =
          card.stock === null
            ? t.stockAsk
            : card.stock > 0
              ? t.stock.replace("{}", card.stock)
              : t.stockNone;
        about.appendChild(stock);
      }
      if (card.stock !== 0) {
        const order = button("action");
        order.textContent = config.service ? t.request : t.order;
        order.setAttribute("aria-label", `${order.textContent}: ${card.title}`);
        order.addEventListener("click", () => openSheet(card, order));
        about.appendChild(order);
      }
      box.appendChild(about);
      return box;
    }

    function field(tag, name, attributes) {
      const box = el("div", `field ${name}`);
      const caption = el("label");
      const control = el(tag);
      control.id = caption.htmlFor = `sheet-${name}`;
      Object.keys(attributes).forEach((key) => control.setAttribute(key, attributes[key]));
      box.append(caption, control);
      return { box: box, label: caption, input: control };
    }

    /** Форма заказа с карточки или, без карточки, телефон для связи. */
    function openSheet(card, opener) {
      if (preview) return;
      sheetFor = card;
      sheetOpener = opener;
      sheetTitle.textContent = card ? card.title : t.callTitle;
      fields.comment.label.textContent = card ? t.comment : t.question;
      fields.comment.input.value = "";
      fields.qty.box.hidden = !card || Boolean(config.service);
      fields.qty.input.value = "1";
      fields.qty.input.max = (card && card.stock) || 1000;
      sheetSend.textContent = card ? t.submit : t.callSubmit;
      confirm.hidden = true;
      form.hidden = true;
      sheet.hidden = false;
      complain("");
      showTotal();
      fields[fields.name.input.value ? "phone" : "name"].input.focus();
      scrollDown(true);
    }

    function closeSheet(back) {
      if (sheet.hidden) return;
      sheet.hidden = true;
      form.hidden = false;
      if (back) (sheetOpener && sheetOpener.isConnected ? sheetOpener : input).focus();
    }

    function showTotal() {
      const qty = Number(fields.qty.input.value);
      sheetTotal.hidden = !sheetFor || sheetFor.price === null || !(qty >= 1);
      if (!sheetTotal.hidden) sheetTotal.textContent = `${t.total} ${money(sheetFor.price * qty)}`;
    }

    function complain(text, name) {
      sheetError.textContent = text;
      Object.keys(fields).forEach((key) => {
        const control = fields[key].input;
        control.removeAttribute("aria-invalid");
        control.removeAttribute("aria-describedby");
        if (key !== name) return;
        control.setAttribute("aria-invalid", "true");
        control.setAttribute("aria-describedby", sheetError.id);
        control.focus();
      });
    }

    function sendSheet() {
      if (sheetSend.disabled) return;
      const card = sheetFor;
      const data = {
        name: fields.name.input.value.trim(),
        phone: fields.phone.input.value.trim(),
        comment: fields.comment.input.value.trim(),
      };
      if (!/^([78]\d{10}|\d{10})$/.test(data.phone.replace(/\D/g, "")))
        return complain(t.phoneBad, "phone");
      if (card) {
        data.product_id = card.product_id;
        data.price = card.price;
        data.qty = Number(fields.qty.input.value);
        if (!Number.isInteger(data.qty) || data.qty < 1) return complain(t.qtyBad, "qty");
        if (card.stock !== null && data.qty > card.stock)
          return complain(t.few.replace("{}", card.stock), "qty");
      }
      // Повтор той же формы уходит с тем же номером: сервер не заведёт вторую заявку.
      const key = JSON.stringify(data);
      if (key !== sheetKey) sheetId = randomId(16);
      sheetKey = key;
      complain("");
      sheetSend.disabled = true;
      const session = state.session;
      post(card ? "orders" : "contact", Object.assign({ id: sheetId }, data))
        .then((response) => response.json().then((answer) => ({ ok: response.ok, answer: answer })))
        .then((result) => {
          if (session && session !== state.session && !state.session) return;
          if (result.ok) finishSheet(card, data, result.answer);
          else refuse(card, result.answer);
        })
        .catch(() => complain(t.failed))
        .then(() => (sheetSend.disabled = false));
    }

    function finishSheet(card, data, answer) {
      closeSheet();
      sheetKey = "";
      let text = `${t.called} ${t.calls}`;
      if (card) {
        const total = answer.total_kzt === null ? "" : `, ${money(answer.total_kzt)}`;
        const qty = config.service ? "" : ` × ${data.qty}`;
        text = `${t.ordered.replace("{}", answer.number)}\n${card.title}${qty}${total}\n${t.calls}`;
      } else state.contacted = true;
      const id = `${card ? "order" : "contact"}-${sheetId}`;
      remember({ id: id, role: "done", text: text, order: Boolean(card), at: Date.now() });
      connect();
      log.focus();
    }

    function refuse(card, answer) {
      const code = answer.detail;
      if (code === "phone_invalid") return complain(t.phoneBad, "phone");
      if (code === "too_many_requests") return complain(t.often);
      if (card && code === "price_changed") {
        card.price = answer.price;
        complain(t.priceBad.replace("{}", card.price === null ? t.priceAsk : money(card.price)));
      } else if (card && code === "not_enough_stock") {
        card.stock = answer.stock;
        fields.qty.input.max = answer.stock;
        if (answer.stock) complain(t.few.replace("{}", answer.stock), "qty");
        else complain(t.ended);
      } else return complain(code === "product_unavailable" ? t.gone : t.failed);
      showTotal();
      save();
      draw();
    }

    function renderCard(card) {
      const box = el("div", "card");
      const image = photo(card);
      if (image) box.appendChild(image);
      const caption = el("div", "caption");
      caption.appendChild(rich(card.caption || ""));
      box.appendChild(caption);
      (card.buttons || []).forEach((item) => {
        const action = button("action");
        action.textContent = item.title;
        action.addEventListener("click", () => {
          action.disabled = true;
          const id = randomId(16);
          remember({ id: id, role: "customer", text: item.title, at: Date.now() });
          deliver({ id: id, payload: item.payload });
        });
        box.appendChild(action);
      });
      return box;
    }

    function renderFailure(message) {
      const row = el("div", "failure");
      row.setAttribute("role", "alert");
      const text = el("span");
      text.textContent = message ? `${t.failed} ` : t.photoBad;
      const again = button("retry");
      again.textContent = t.retry;
      again.addEventListener("click", () => {
        row.remove();
        deliver(message);
      });
      row.append(text);
      if (message) row.append(again);
      log.appendChild(row);
      scrollDown(true);
    }

    function showTyping(visible) {
      clearTimeout(typingTimer);
      typing.hidden = !visible;
      awaiting = visible;
      if (visible) {
        typingTimer = setTimeout(() => {
          showTyping(false);
          if (!wantsStream()) disconnect();
        }, 60000);
        scrollDown(true);
      }
    }

    function atBottom() {
      return log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    }

    function scrollDown(force) {
      if (!force && !atBottom()) return;
      log.scrollTop = log.scrollHeight;
      pinned = true;
      down.hidden = true;
    }

    function grow() {
      input.style.height = "auto";
      input.style.height = `${Math.min(input.scrollHeight + 2, 120)}px`;
    }

    /** На телефоне клавиатура уменьшает видимую область, а не страницу. */
    function fitViewport() {
      const view = window.visualViewport;
      if (!view || !mobile.matches || panel.hidden) {
        panel.style.height = "";
        panel.style.top = "";
        return;
      }
      const bottom = atBottom();
      panel.style.height = `${view.height}px`;
      panel.style.top = `${view.offsetTop}px`;
      if (bottom) scrollDown(true);
    }

    function trap(event) {
      const items = Array.from(
        panel.querySelectorAll("button, input, textarea, a[href], [tabindex='0']"),
      ).filter((node) => !node.closest("[hidden]"));
      const edge = event.shiftKey ? items[0] : items[items.length - 1];
      if (root.activeElement !== edge) return;
      event.preventDefault();
      (event.shiftKey ? items[items.length - 1] : items[0]).focus();
    }

    function empty() {
      return { session: null, lastEventId: null, unread: 0, messages: [] };
    }

    function load() {
      if (preview) return empty();
      const saved = parse(read("localStorage", storageKey));
      if (!saved || !Array.isArray(saved.messages)) return empty();
      saved.messages.forEach((message, index) => {
        if (!message.id) message.id = `old-${index}`;
      });
      return saved;
    }

    /** Другая вкладка могла дописать свои сообщения: сохраняем обе половины. */
    function merge(other) {
      const known = new Map();
      other.messages.concat(state.messages).forEach((message) => known.set(message.id, message));
      state.messages = Array.from(known.values())
        .sort((a, b) => (a.at || 0) - (b.at || 0))
        .slice(-MAX_HISTORY);
      ["contacted", "asked", "rated"].forEach((flag) => (state[flag] = state[flag] || other[flag]));
      state.lastEventId = later(state.lastEventId, other.lastEventId);
    }

    function save() {
      if (preview) return;
      const other = load();
      if (other.session === state.session) merge(other);
      write("localStorage", storageKey, JSON.stringify(state));
    }

    function adopt() {
      const other = load();
      if (other.session === state.session) {
        merge(other);
        state.unread = other.unread;
      } else {
        disconnect();
        state = other;
        if (!panel.hidden && state.session) connect();
      }
      const last = state.messages[state.messages.length - 1];
      if (last && last.role === "bot") showTyping(false);
      draw();
      showUnread();
    }
  }

  function later(a, b) {
    if (!a || !b) return a || b || null;
    const [am, as] = a.split("-").map(Number);
    const [bm, bs] = b.split("-").map(Number);
    return bm > am || (bm === am && bs > as) ? b : a;
  }

  /** Сумма не рвётся между строками. */
  function glue(text) {
    return text.replace(/\b\d{1,3}(?: \d{3})+\b(?: ₸)?|\d ₸/g, (sum) => sum.replace(/ /g, "\u00a0"));
  }

  /** Ссылки и телефоны собираются узлами: текст ответа никогда не становится разметкой. */
  function rich(text) {
    const box = document.createDocumentFragment();
    const pattern =
      /https?:\/\/[^\s<>"«»]+|(?:\+7|\b8)[\s(-]*7\d{2}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}\b/g;
    let from = 0;
    let match;
    while ((match = pattern.exec(text))) {
      const value = match[0].replace(/[.,;:!?)\]]+$/, "");
      box.appendChild(document.createTextNode(glue(text.slice(from, match.index))));
      const link = el("a");
      if (/^https?:/.test(value)) {
        link.href = value;
        link.target = "_blank";
        link.rel = "noopener noreferrer nofollow";
      } else {
        link.href = `tel:+7${value.replace(/\D/g, "").slice(1)}`;
      }
      link.textContent = value;
      box.appendChild(link);
      from = match.index + value.length;
      pattern.lastIndex = from;
    }
    box.appendChild(document.createTextNode(glue(text.slice(from))));
    return box;
  }

  function whenIdle(run) {
    const soon = () =>
      window.requestIdleCallback ? window.requestIdleCallback(run, { timeout: 2000 }) : setTimeout(run, 200);
    if (document.readyState === "complete") soon();
    else window.addEventListener("load", soon, { once: true });
  }

  function read(store, key) {
    try {
      return window[store].getItem(key);
    } catch {
      return null;
    }
  }

  function write(store, key, value) {
    try {
      window[store].setItem(key, value);
    } catch {
      return;
    }
  }

  function parse(value) {
    try {
      return value ? JSON.parse(value) : null;
    } catch {
      return null;
    }
  }

  function el(tag, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  function button(className, child) {
    const node = el("button", className);
    node.type = "button";
    if (child) node.appendChild(child);
    return node;
  }

  function label(node, text) {
    node.setAttribute("aria-label", text);
    if (node.className !== "launcher") node.title = text;
  }

  function randomId(size) {
    const bytes = new Uint8Array(size);
    window.crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => `0${byte.toString(16)}`.slice(-2)).join("");
  }

  function money(value) {
    return `${value.toLocaleString("ru")} ₸`;
  }

  function hex(value) {
    if (!value || !/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)) return null;
    return value.length === 4 ? `#${value.slice(1).replace(/./g, "$&$&")}` : value;
  }

  function channels(color) {
    return [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  }

  function luminance(color) {
    const [r, g, b] = channels(color).map((value) => {
      const share = value / 255;
      return share <= 0.04045 ? share / 12.92 : Math.pow((share + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function contrast(a, b) {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (light + 0.05) / (dark + 0.05);
  }

  function mix(a, b, share) {
    const other = channels(b);
    return `rgb(${channels(a)
      .map((value, index) => Math.round(value + (other[index] - value) * share))
      .join(",")})`;
  }

  function icon(path, size) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("aria-hidden", "true");
    const shape = document.createElementNS(ns, "path");
    shape.setAttribute("d", path);
    svg.appendChild(shape);
    return svg;
  }

  function styles() {
    const style = el("style");
    style.textContent = `
:host{all:initial;font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:${INK};--edge:20px}
*{box-sizing:border-box;font:inherit;margin:0}
[hidden]{display:none!important}
button{cursor:pointer;border:0;background:none;color:inherit;padding:0;touch-action:manipulation}
svg{display:block;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
:focus-visible{outline:2px solid var(--accent-text);outline-offset:2px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.launcher{position:fixed;right:var(--edge);bottom:var(--edge);z-index:2147483000;width:60px;height:60px;border-radius:50%;background:var(--accent);color:var(--on-accent);display:grid;place-items:center;box-shadow:0 2px 4px rgba(20,33,61,.2),0 10px 24px rgba(20,33,61,.24);transition:transform .15s}
.launcher:hover{transform:translateY(-2px)}.launcher:active{transform:none}
.badge{position:absolute;top:-3px;right:-3px;min-width:22px;height:22px;padding:0 6px;border-radius:11px;background:#ffc93c;color:${INK};border:2px solid #fff;font-size:12px;line-height:18px;font-weight:700;text-align:center}
.invite{position:fixed;right:calc(var(--edge) + 72px);bottom:calc(var(--edge) + 8px);z-index:2147483000;display:flex;align-items:center;max-width:min(260px,calc(100vw - 120px));background:#fff;border-radius:14px 14px 4px 14px;box-shadow:0 2px 4px rgba(20,33,61,.12),0 10px 28px rgba(20,33,61,.2);animation:up .25s ease-out}
.invite-open{padding:11px 4px 11px 14px;text-align:left}.invite-close{display:grid;place-items:center;width:36px;height:40px;color:#5a6680}
.panel{position:fixed;right:var(--edge);bottom:calc(var(--edge) + 74px);z-index:2147483000;width:380px;height:600px;max-height:calc(100dvh - 114px);display:flex;flex-direction:column;background:#fff;border-radius:18px;overflow:hidden;box-shadow:0 2px 6px rgba(20,33,61,.12),0 18px 50px rgba(20,33,61,.28);transform-origin:100% 100%;animation:up .22s ease-out}
.header{position:relative;z-index:1;display:flex;align-items:center;gap:2px;padding:12px 8px 12px 18px;background:var(--accent);color:var(--on-accent)}
.header::after{content:"";position:absolute;inset:100% 0 auto;height:12px;background:radial-gradient(circle at 12px 0,var(--accent) 11.5px,transparent 12px) 0 0/48px 12px repeat-x,radial-gradient(circle at 36px 0,var(--strip) 11.5px,transparent 12px) 0 0/48px 12px repeat-x}
.title{flex:1;min-width:0;font-size:17px;font-weight:700;line-height:1.25;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tool{width:40px;height:40px;display:grid;place-items:center;border-radius:10px}.tool:hover{background:var(--strip)}.header :focus-visible{outline-color:currentColor;outline-offset:-3px}
.body{position:relative;flex:1;min-height:0;display:flex}
.log{flex:1;overflow-y:auto;overscroll-behavior:contain;padding:28px 14px 14px;display:flex;flex-direction:column;gap:8px;background:#f1f5f8}
.log>*{flex-shrink:0}.log:focus-visible{outline-offset:-3px}
.bubble{max-width:84%;padding:9px 13px;border-radius:16px;white-space:pre-wrap;overflow-wrap:anywhere}
.bubble.customer{align-self:flex-end;background:var(--accent);color:var(--on-accent);border-bottom-right-radius:5px}
.bubble.bot{align-self:flex-start;background:#fff;border-bottom-left-radius:5px}
.bubble a,.caption a{color:inherit;font-weight:600;text-decoration:underline;text-underline-offset:2px}
a[href^="tel:"]{white-space:nowrap}
.bubble time{float:right;margin:7px -3px -4px 10px;font-size:11px;line-height:1.3;opacity:.72}
.note{align-self:center;max-width:90%;padding:2px 0;text-align:center;font-size:13px;color:#56627a}
.starters{align-self:flex-end;display:flex;flex-direction:column;align-items:flex-end;gap:7px;max-width:88%;padding-top:6px}
.starter{min-height:40px;padding:8px 14px;border:1.5px solid var(--accent);border-radius:16px 16px 5px 16px;background:#fff;color:var(--accent-text);font-weight:600;text-align:left}
.starter:hover{background:var(--accent);color:var(--on-accent)}
.card{align-self:flex-start;width:84%;background:#fff;border-radius:16px;overflow:hidden}
.photo{display:block;width:100%;height:170px;object-fit:cover}
.caption{padding:10px 13px;white-space:pre-wrap;overflow-wrap:anywhere}
.action{display:block;width:calc(100% - 26px);min-height:40px;margin:0 13px 12px;padding:7px 10px;border-radius:12px;background:var(--accent);color:var(--on-accent);font-weight:600}
.action:disabled{opacity:.5;cursor:default}
.goods{align-self:stretch;display:flex;flex-direction:column;background:#fff;border-radius:16px;overflow:hidden}
.product{display:flex;gap:12px;padding:12px}.product+.product{border-top:1px solid #e6ebf1}
.goods .photo{flex:none;width:76px;height:76px;border-radius:10px;background:#f1f5f8}
.goods.one .product{flex-direction:column}.goods.one .photo{width:100%;height:170px}
.about{flex:1;min-width:0}.name{overflow-wrap:anywhere}.price{font-weight:700;font-variant-numeric:tabular-nums}.stock{font-size:13px;color:#56627a}
.about .action{width:auto;min-height:44px;margin:8px 0 0;padding:7px 16px}
.bubble.done{align-self:stretch;max-width:none;display:grid;grid-template-columns:20px 1fr;gap:2px 10px;background:#fff;border:1.5px solid var(--accent)}
.done svg{grid-row:span 9;color:var(--accent-text);margin-top:1px}.done time{grid-column:2;float:none;margin:0}
.tail{display:flex;flex-direction:column;align-items:center;gap:8px;padding-top:6px}.tail .row{margin:0}.tail .plain{min-width:64px;min-height:44px;background:#fff;border:1px solid #8a96ab}.tail .starter{min-height:44px;border-radius:14px}
.sheet{flex:0 1 auto;min-height:0;overflow-y:auto;display:grid;grid-template-columns:1fr 1fr;gap:10px 12px;padding:14px 16px max(14px,env(safe-area-inset-bottom));border-top:1px solid #dde4ec;background:#fff}
.sheet>*{grid-column:1/-1}.sheet .qty{grid-column:1}.sheet .total{grid-column:2;align-self:end;padding-bottom:11px;font-weight:700;font-variant-numeric:tabular-nums}
.sheet h3{font-weight:700;line-height:1.3;overflow-wrap:anywhere}.sheet .row{margin:0}.sheet .solid,.sheet .plain{min-height:44px}.solid:disabled{opacity:.55;cursor:default}
.field label{display:block;margin-bottom:3px;font-size:13px;color:#56627a}
.field input,.field textarea{display:block;width:100%;min-height:44px;padding:9px 12px;border:1px solid #8a96ab;border-radius:12px;background:#fff;color:${INK};font-size:16px;line-height:22px;resize:none}
.field [aria-invalid]{border-color:#b3261e}.error{font-size:14px;color:#b3261e}.error:empty{display:none}
.typing{display:flex;gap:5px;padding:4px 18px 12px;background:#f1f5f8}
.typing i{width:7px;height:7px;border-radius:50%;background:#7a879e;animation:dot 1.2s infinite}.typing i:nth-child(2){animation-delay:.15s}.typing i:nth-child(3){animation-delay:.3s}
.down{position:absolute;right:14px;bottom:12px;width:40px;height:40px;border-radius:50%;display:grid;place-items:center;background:#fff;box-shadow:0 2px 10px rgba(20,33,61,.25)}
.failure{align-self:flex-end;font-size:13px;color:#b3261e}.retry{min-height:32px;text-decoration:underline;font-weight:600}
.confirm{padding:14px 16px;border-top:1px solid #dde4ec;background:#fff}.row{display:flex;gap:8px;margin-top:10px}
.solid,.plain{min-height:40px;padding:0 14px;border-radius:12px;font-weight:600}.solid{background:${INK};color:#fff}.plain:hover{background:#f1f5f8}
.form{display:flex;flex-wrap:wrap;align-items:flex-end;gap:8px;padding:10px 10px max(10px,env(safe-area-inset-bottom));border-top:1px solid #dde4ec;background:#fff}
.input{flex:1;min-width:0;resize:none;min-height:44px;max-height:120px;padding:10px 13px;border:1px solid #8a96ab;border-radius:14px;color:${INK};background:#fff;font-size:16px;line-height:22px}
.input::placeholder{color:#5f6b82}.input:focus-visible{outline-offset:-1px}
.attach{flex:none;width:44px;height:44px;display:grid;place-items:center;border-radius:14px;color:#56627a}.attach:hover{background:#f1f5f8}
.draft{flex:0 0 100%;display:flex;align-items:center;gap:8px}.draft .shot{height:64px}.shot{display:block;max-width:100%;max-height:220px;border-radius:10px}.bubble .shot{margin:2px 0 6px}
.send{flex:none;width:44px;height:44px;display:grid;place-items:center;border-radius:14px;background:var(--accent);color:var(--on-accent)}
:host([data-side=left]) .launcher,:host([data-side=left]) .panel{right:auto;left:var(--edge);transform-origin:0 100%}
:host([data-side=left]) .invite{right:auto;left:calc(var(--edge) + 72px);border-radius:14px 14px 14px 4px}
@keyframes up{from{opacity:0;transform:translateY(10px) scale(.98)}}
@keyframes dot{0%,60%,100%{transform:none;opacity:.5}30%{transform:translateY(-4px);opacity:1}}
@media (max-width:480px){:host{--edge:16px}.panel,:host([data-side=left]) .panel{inset:0;width:100%;height:100dvh;max-height:none;border-radius:0}.header{padding-top:max(12px,env(safe-area-inset-top))}.panel:not([hidden])~.launcher{display:none}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
@media print{.launcher,.panel,.invite{display:none}}`;
    return style;
  }

  if (document.body) boot(script);
  else document.addEventListener("DOMContentLoaded", () => boot(script));
})();
