export function initConnections({ element, onReloadAi, onClearChat, isPublicReportReady, hasRequestedRepo }) {
  const connections = element("connections");
  const personalMessage = element("personal-message");
  const providerForms = [...connections.querySelectorAll("form")];
  const creditText = value => Number.isFinite(value)
    ? "OpenRouter · Остаток лимита ключа: " + value + " USD"
    : "OpenRouter не указал остаток лимита ключа.";

  function showFree(free) {
    for (const id of ["free-summary", "free-report"]) {
      const node = element(id);
      node.hidden = !free;
      if (!free) continue;
      if (free.unavailable) {
        node.textContent = "Счётчик временно недоступен. Бесплатные запросы приостановлены.";
        continue;
      }
      const since = new Date(free.since).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow" });
      const count = free.estimate === null ? "Остаток неизвестен" : "Осталось ≈ " + free.estimate.toLocaleString("ru-RU") + " из 10 000 нейронов";
      node.textContent = "Gemma 4 и GLM 4.7 Flash · Без ключа · " + count + " на всех до 03:00 МСК. Оценка по расходу сайта с " + since + " МСК, без учёта других приложений.";
    }
    element("minute-budget").textContent = free && !free.unavailable && Number.isFinite(free.requests)
      ? "До 4 запросов в минуту, 8 за 10 минут и 18 в сутки с одной сети. На весь сайт: до 40 за 10 минут и 2 000 нейронов в час с учётом резерва. Сейчас " + free.requests + " из 30 запросов в минуту доступно."
      : "";
  }

  function renderConnections(config) {
    showFree(config.free);
    const summaryNode = element("connections-summary");
    if (summaryNode) {
      const connected = config.connected ?? [];
      summaryNode.textContent = connected.length
        ? "Личные ключи и лимиты · подключено: " + connected.join(", ")
        : config.free && !config.free.unavailable
          ? "Личные ключи и лимиты · общий бесплатный доступ"
          : "Личные ключи и лимиты";
    }
    for (const form of providerForms) {
      const linked = config.connected?.includes(form.dataset.provider);
      form.dataset.action = linked ? "disconnect" : "connect";
      for (const field of form.querySelectorAll("input")) field.hidden = field.disabled = !!linked;
      form.querySelector("button").textContent = linked ? "Отключить" : form.dataset.provider === "OpenRouter" ? "Войти через OpenRouter" : "Подключить";
      if (form.querySelector("[data-limits]")) form.querySelector("[data-limits]").hidden = !linked;
    }
    const lines = (config.models ?? []).map(m => m.provider + " · " + m.label);
    for (const m of config.paused ?? []) lines.push(m.label + " · пауза до " + new Date(m.until).toLocaleTimeString());
    if (lines.length) lines.unshift("Модели подключённых сервисов. Доступ проверяется при первом запросе.");
    for (const [provider, n] of Object.entries(config.remaining ?? {})) lines.push(provider + " · Осталось запросов по последнему ответу: " + n);
    if (config.credit !== undefined) lines.push(creditText(config.credit));
    element("personal-info").textContent = lines.join("\n");
  }

  async function refreshConnections(changed = false) {
    if (changed && isPublicReportReady()) return onReloadAi();
    try {
      const res = await fetch("/api/ai");
      if (!res.ok) throw Error();
      renderConnections(await res.json());
    } catch {
      if (changed || connections.open) personalMessage.textContent = "Не удалось проверить подключения.";
    }
  }

  let connecting = false;
  async function changeProvider(form, action) {
    if (connecting) return;
    connecting = true;
    const provider = form.dataset.provider;
    const payload = { provider, action };
    if (action === "connect") {
      payload.key = form.querySelector("[data-token]")?.value.trim();
      payload.account = form.querySelector("[data-account]")?.value.trim();
    }
    form.reset();
    personalMessage.textContent = "Подождите…";
    try {
      const res = await fetch("/api/personal", {
        method: "POST", redirect: "error", cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) throw new Error(data?.error || "Не удалось выполнить запрос. Проверьте подключение и данные.");
      if (data.url) return location.assign(data.url);
      if (action === "limits") return void (personalMessage.textContent = creditText(data.credit));
      onClearChat();
      personalMessage.textContent = provider + (action === "connect" ? " · Ключ добавлен в сессию." : " отключён.");
      await refreshConnections(true);
    } catch (error) {
      personalMessage.textContent = error.message || "Не удалось выполнить запрос. Проверьте подключение и данные.";
    } finally {
      connecting = false;
    }
  }

  for (const form of providerForms) {
    form.addEventListener("submit", event => {
      event.preventDefault();
      void changeProvider(form, form.dataset.action ?? "connect");
    });
  }
  connections.querySelector("[data-limits]").addEventListener("click", event => changeProvider(event.target.form, "limits"));
  element("refresh-models").onclick = () => refreshConnections(true);

  if (location.protocol !== "file:" && !hasRequestedRepo) void refreshConnections();
  if (["#connected", "#failed"].includes(location.hash)) {
    personalMessage.textContent = location.hash === "#connected" ? "OpenRouter подключён." : "Вход не завершён. Попробуйте снова.";
    history.replaceState(null, "", location.pathname);
    connections.open = true;
  }

  return {
    showFree,
    renderConnections,
    refreshConnections,
    resetForms() { for (const form of providerForms) form.reset(); },
  };
}
