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
    },
  };
  const CHAT = "M4 5h16v11H10l-5 4v-4H4zM8.5 10.5h.01M12 10.5h.01M15.5 10.5h.01";
  const CROSS = "M6 6l12 12M18 6L6 18";
  const DOWN = "M12 5v14M6 13l6 6 6-6";
  const RESTART = "M4 12a8 8 0 1 0 2.5-5.8M4 4v4.5h4.5";
  const SEND = "M5 12h13M12 5.5l6.5 6.5-6.5 6.5";
  const DEFAULT_COLOR = "#006c82";
  const INK = "#14213d";
  const MAX_HISTORY = 50;
  const PEEK_MS = 4000;
  const RECENT_MS = 15 * 60 * 1000;
  const KEEP_MS = 3 * 24 * 3600 * 1000;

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
    form.append(input, submit);

    const body = el("div", "body");
    body.append(log, down);
    panel.append(header, body, typing, confirm, form);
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
    log.addEventListener("scroll", () => {
      if (atBottom()) down.hidden = true;
    });
    root.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !panel.hidden) {
        event.stopPropagation();
        if (!confirm.hidden) {
          confirm.hidden = true;
          input.focus();
          return;
        }
        setOpen(false);
        launcher.focus();
      } else if (event.key === "Tab" && !panel.hidden && mobile.matches) {
        trap(event);
      }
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
      label(inviteClose, t.dismiss);
      input.placeholder = t.placeholder;
      input.setAttribute("aria-label", t.message);
      typingText.textContent = t.typing;
      confirmText.textContent = t.restartAsk;
      confirmYes.textContent = t.restart;
      confirmNo.textContent = t.cancel;
      inviteOpen.textContent = config.invite || "";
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
      if (config.online === false) {
        const note = el("p", "note");
        note.textContent = t.offline;
        log.appendChild(note);
      }
      if (!state.messages.length) drawStarters();
      let day = null;
      state.messages.forEach((message) => {
        const next = message.at ? new Date(message.at).toDateString() : day;
        if (message.at && next !== day) log.appendChild(dayLine(message.at));
        day = next;
        render(message);
      });
      restart.hidden = !state.messages.length;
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
      if (!text) return;
      input.value = "";
      grow();
      say(text);
    }

    function say(text) {
      const id = randomId(16);
      remember({ id: id, role: "customer", text: text, at: Date.now() });
      deliver({ id: id, text: text });
    }

    function deliver(message, retried) {
      if (preview) return;
      showTyping(config.online !== false);
      message.page = page();
      ensureSession()
        .then((session) =>
          fetch(`${base}/messages`, {
            method: "POST",
            credentials: "omit",
            headers: { "Content-Type": "application/json", "X-Widget-Session": session },
            body: JSON.stringify(message),
          }),
        )
        .then((response) => {
          if (dropSession(response) && !retried) return deliver(message, true);
          if (!response.ok) throw new Error(String(response.status));
          connect();
          return undefined;
        })
        .catch(() => {
          showTyping(false);
          renderFailure(message);
        });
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
      }
      if (message.role === "customer" || bottom || first) scrollDown(true);
      else down.hidden = false;
      return true;
    }

    function render(message) {
      if (message.text) {
        const bubble = el("div", `bubble ${message.role === "customer" ? "customer" : "bot"}`);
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
      (message.cards || []).forEach((card) => log.appendChild(renderCard(card)));
    }

    function renderCard(card) {
      const box = el("div", "card");
      if (card.image_url && card.image_url.indexOf("https://") === 0) {
        const image = el("img", "photo");
        image.src = card.image_url;
        image.alt = card.title || "";
        image.loading = "lazy";
        image.addEventListener("error", () => image.remove());
        box.appendChild(image);
      }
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
      text.textContent = `${t.failed} `;
      const again = button("retry");
      again.textContent = t.retry;
      again.addEventListener("click", () => {
        row.remove();
        deliver(message);
      });
      row.append(text, again);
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
        panel.querySelectorAll("button, textarea, a[href], [tabindex='0']"),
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

  /** Ссылки и телефоны собираются узлами: текст ответа никогда не становится разметкой. */
  function rich(text) {
    const box = document.createDocumentFragment();
    const pattern =
      /https?:\/\/[^\s<>"«»]+|(?:\+7|\b8)[\s(-]*7\d{2}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}\b/g;
    let from = 0;
    let match;
    while ((match = pattern.exec(text))) {
      const value = match[0].replace(/[.,;:!?)\]]+$/, "");
      box.appendChild(document.createTextNode(text.slice(from, match.index)));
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
    box.appendChild(document.createTextNode(text.slice(from)));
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
.typing{display:flex;gap:5px;padding:4px 18px 12px;background:#f1f5f8}
.typing i{width:7px;height:7px;border-radius:50%;background:#7a879e;animation:dot 1.2s infinite}.typing i:nth-child(2){animation-delay:.15s}.typing i:nth-child(3){animation-delay:.3s}
.down{position:absolute;right:14px;bottom:12px;width:40px;height:40px;border-radius:50%;display:grid;place-items:center;background:#fff;box-shadow:0 2px 10px rgba(20,33,61,.25)}
.failure{align-self:flex-end;font-size:13px;color:#b3261e}.retry{min-height:32px;text-decoration:underline;font-weight:600}
.confirm{padding:14px 16px;border-top:1px solid #dde4ec;background:#fff}.row{display:flex;gap:8px;margin-top:10px}
.solid,.plain{min-height:40px;padding:0 14px;border-radius:12px;font-weight:600}.solid{background:${INK};color:#fff}.plain:hover{background:#f1f5f8}
.form{display:flex;align-items:flex-end;gap:8px;padding:10px 10px max(10px,env(safe-area-inset-bottom));border-top:1px solid #dde4ec;background:#fff}
.input{flex:1;resize:none;min-height:44px;max-height:120px;padding:10px 13px;border:1px solid #8a96ab;border-radius:14px;color:${INK};background:#fff;font-size:16px;line-height:22px}
.input::placeholder{color:#5f6b82}.input:focus-visible{outline-offset:-1px}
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
