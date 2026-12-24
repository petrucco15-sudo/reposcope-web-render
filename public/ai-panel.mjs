import { renderMarkdown } from "./markdown.mjs";
import { codeContext } from "./github.mjs";

const REVIEW_MODES = [
  {
    id: "audit",
    label: "Полный аудит",
    placeholder: "Например: как устроена обработка ошибок? Оставьте пустым для полного аудита выборки. Ctrl+Enter — отправить.",
    hint: "Структурированный аудит: зрелость, разбор кода, сильные стороны, риски с приоритетами и следующие шаги.",
  },
  {
    id: "bugs",
    label: "Баги и риски",
    placeholder: "Уточните модуль или оставьте пустым — проверим логические ошибки, крайние случаи, гонки и проверки границ.",
    hint: "Фокус на реальных багах, крайних случаях, гонках, обработке ошибок и проверках границ/null.",
  },
  {
    id: "architecture",
    label: "Архитектура",
    placeholder: "Спросите о конкретном модуле или оставьте пустым — разберём границы модулей, поток данных и узкие места.",
    hint: "Границы модулей, поток данных, связность и узкие места масштабирования по видимым файлам.",
  },
  {
    id: "tests",
    label: "План тестов",
    placeholder: "Укажите функции для проверки или оставьте пустым — составим матрицу unit-тестов, крайних случаев и ошибок.",
    hint: "Конкретная матрица тестов (unit / крайние случаи / пути ошибок) на основе видимых функций и веток.",
  },
  {
    id: "security",
    label: "Безопасность",
    placeholder: "Укажите точку входа или оставьте пустым — проверим валидацию, auth/сессии, XSS/SSRF и работу с секретами.",
    hint: "Валидация входных данных, auth/сессии, инъекции/XSS/SSRF, секреты и конфигурация по видимому коду.",
  },
];

const DEFAULT_CHAT_CHIPS = [
  { label: "С чего начать?", prompt: "С каких файлов лучше начать чтение кода?" },
  { label: "Главный модуль", prompt: "Как устроен главный модуль и поток данных?" },
  { label: "Слабые места", prompt: "Какие потенциальные риски или слабые места видны в выбранных файлах?" },
];

function startElapsedTimer(baseMessage, update, signal) {
  const startedAt = Date.now();
  let active = true;
  let label = baseMessage;
  const render = () => {
    if (!active) return;
    const elapsed = Math.floor((Date.now() - startedAt) / 1000);
    update(elapsed > 0 ? label + " " + elapsed + " с" : label);
  };
  render();
  const id = setInterval(render, 1000);
  const stop = () => {
    if (!active) return;
    active = false;
    clearInterval(id);
    signal?.removeEventListener?.("abort", stop);
  };
  signal?.addEventListener?.("abort", stop, { once: true });
  return {
    setLabel(nextLabel) {
      if (!active) return;
      label = nextLabel;
      render();
    },
    stop,
  };
}

async function copyText(value) {
  if (!value || !globalThis.navigator?.clipboard?.writeText) return false;
  try {
    await globalThis.navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

function downloadMarkdown(filename, content) {
  if (typeof Blob === "undefined" || typeof URL?.createObjectURL !== "function") return false;
  const link = document.createElement("a");
  link.download = filename;
  link.href = URL.createObjectURL(new Blob([content], { type: "text/markdown;charset=utf-8" }));
  link.click();
  const revokeTimer = setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  revokeTimer?.unref?.();
  return true;
}

function formatAnalyzedFile(file) {
  const start = Number.isSafeInteger(file?.startLine) && file.startLine > 0 ? file.startLine : 1;
  const end = Number.isSafeInteger(file?.endLine) && file.endLine >= start ? file.endLine : start;
  const range = start === end ? ":" + start : ":" + start + "–" + end;
  return String(file?.path ?? "") + range + (file?.partial ? " · фрагмент" : "");
}

const MAX_CACHE_ENTRIES = 40;
const AI_STATUS_TTL_MS = 30_000;
const MAX_HISTORY_Q = 400;
const MAX_HISTORY_A = 650;
const COMPACT_HISTORY_CHARS = 240;
const README_MENTION_RE = /(?:readme|документ|установк|лиценз)/i;

function lruGet(cache, key) {
  if (!cache.has(key)) return undefined;
  const value = cache.get(key);
  cache.delete(key);
  cache.set(key, value);
  return value;
}

function lruSet(cache, key, value, max = MAX_CACHE_ENTRIES) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > max) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
}

function normalizeCacheQuestion(question) {
  return String(question ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function reviewCacheKey(report, selected, mode, question) {
  return [
    String(report?.repository?.full_name ?? "").toLowerCase(),
    report?.commitSha || "",
    selected?.id || "legacy",
    mode,
    normalizeCacheQuestion(question),
  ].join("|");
}

function chatCacheKey(report, selected, question) {
  return [
    String(report?.repository?.full_name ?? "").toLowerCase(),
    report?.commitSha || "",
    selected?.id || "",
    normalizeCacheQuestion(question),
  ].join("|");
}

function stripEmptyFields(obj) {
  const clean = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value === null || value === undefined || value === "") continue;
    clean[key] = value;
  }
  return clean;
}

function trimConversation(history) {
  if (!Array.isArray(history) || !history.length) return [];
  const recent = history.slice(-3).map(turn => ({
    question: String(turn?.question ?? "").slice(0, MAX_HISTORY_Q),
    answer: String(turn?.answer ?? "").slice(0, MAX_HISTORY_A),
  }));
  const chars = recent.reduce((sum, turn) => sum + turn.question.length + turn.answer.length, 0);
  return recent.length > 2 && chars > COMPACT_HISTORY_CHARS ? recent.slice(-2) : recent;
}

function buildChatChips(report) {
  const chips = [...DEFAULT_CHAT_CHIPS];
  if (!report) return chips;
  if (report.hasTests === false) {
    chips.push({ label: "Покрыть тестами", prompt: "Как покрыть тестами главные модули?" });
  }
  if (Number.isFinite(report.ci?.checked) && report.ci.checked > 0 &&
      Number.isFinite(report.ci?.passed) && report.ci.passed < report.ci.checked) {
    chips.push({ label: "Сломанный CI", prompt: "Что проверить в сломанном CI?" });
  }
  if (Number.isFinite(report.score?.total) && report.score.total < 60) {
    chips.push({ label: "Поднять Health Score", prompt: "Топ-3 шага, чтобы поднять Health Score?" });
  }
  if (report.repository?.archived) {
    chips.push({ label: "Риски архива", prompt: "Какие риски использования этого архивного репозитория видны в коде?" });
  }
  return chips;
}

export function initAiPanel({ element, textNode, status, getCurrentReport, getAccount, authRequest, privateToggle, inputEl, renderConnections, showFree }) {
  const aiForm = element("ai-form");
  const answer = element("ai-answer");
  const review = element("ai-panel");
  const reviewFiles = element("review-files");
  const modelSelect = element("ai-model");
  const questionField = element("question");
  const chat = element("chat-panel");
  const chatModel = element("chat-model");
  const chatInput = element("chat-question");
  const chatLog = element("chat-log");
  const chatScroll = element("chat-scroll");
  const chatOpen = element("chat-open");

  let aiRequest = null;
  let markdown = "";
  let aiModels = [];
  let activeMode = "audit";
  let copyMdTimer = null;
  let lastChipKey = "";
  let cachedAiStatus = null;
  const reviewCache = new Map();
  const chatCache = new Map();
  const codeSamples = new WeakMap();
  const inFlightSources = new WeakMap();
  const turns = [];
  const chatTranscript = [];
  let chatRequest = null;

  const refreshModelsBtn = element("refresh-models");
  if (refreshModelsBtn) {
    const prevRefreshClick = refreshModelsBtn.onclick;
    if (typeof prevRefreshClick === "function") {
      refreshModelsBtn.onclick = function (...args) {
        cachedAiStatus = null;
        return prevRefreshClick.apply(this, args);
      };
    } else {
      refreshModelsBtn.addEventListener?.("click", () => { cachedAiStatus = null; });
    }
  }

  // Ensure the analyzed-files transparency bar carries the semantic class without relying on classList.
  if (reviewFiles) {
    reviewFiles.className = reviewFiles.className
      ? (reviewFiles.className.includes("ai-files-info") ? reviewFiles.className : reviewFiles.className + " ai-files-info")
      : "ai-files-info";
  }

  // Analysis Mode Selector (segmented pill buttons created dynamically above the question area).
  const modeBar = document.createElement("div");
  modeBar.id = "ai-modes";
  modeBar.className = "ai-modes period";
  modeBar.setAttribute("role", "group");
  modeBar.setAttribute("aria-label", "Режим анализа");
  if (modeBar.style) {
    modeBar.style.flexWrap = "wrap";
    modeBar.style.width = "fit-content";
    modeBar.style.maxWidth = "100%";
    modeBar.style.margin = ".35rem 0 .35rem";
  }

  const modeHint = textNode("p", REVIEW_MODES[0].hint);
  modeHint.id = "ai-mode-hint";
  modeHint.className = "muted ai-mode-hint";
  if (modeHint.style) modeHint.style.margin = "0 0 .5rem";

  const modeButtons = REVIEW_MODES.map(mode => {
    const btn = textNode("button", mode.label);
    btn.type = "button";
    btn.className = "ai-mode-btn";
    btn.dataset.mode = mode.id;
    btn.setAttribute("aria-pressed", String(mode.id === activeMode));
    if (btn.style) {
      btn.style.marginTop = "0";
      btn.style.padding = ".26rem .72rem";
      btn.style.fontSize = ".81rem";
      btn.style.minHeight = "2.05rem";
    }
    btn.addEventListener("click", () => {
      if (btn.disabled || activeMode === mode.id) return;
      setAnalysisMode(mode.id);
      if (!answer.hidden) clearAnswer();
    });
    return btn;
  });
  modeBar.append(...modeButtons);

  const modeAnchor = element("ai-prompts") || questionField;
  modeAnchor?.before?.(modeBar, modeHint);

  function setAnalysisMode(modeId) {
    const mode = REVIEW_MODES.find(item => item.id === modeId) ?? REVIEW_MODES[0];
    activeMode = mode.id;
    for (const btn of modeButtons) {
      btn.setAttribute("aria-pressed", String(btn.dataset.mode === activeMode));
    }
    questionField.placeholder = mode.placeholder;
    modeHint.textContent = mode.hint;
  }

  function setModesDisabled(disabled) {
    for (const btn of modeButtons) btn.disabled = disabled;
  }

  setAnalysisMode("audit");

  // Action Toolbar: add Regenerate button next to Copy Markdown / Save .md.
  const regenBtn = textNode("button", "Перегенерировать");
  regenBtn.type = "button";
  regenBtn.id = "ai-regenerate";
  regenBtn.className = "outline";
  element("save-md")?.after?.(regenBtn);

  // Compact chat toolbar: update Clear button text and add Export .md button.
  const chatClearBtn = element("chat-clear");
  if (chatClearBtn) chatClearBtn.textContent = "Очистить чат";
  const chatSettings = element("chat-settings");
  if (chatSettings?.style) chatSettings.style.flexWrap = "wrap";

  const chatExportBtn = textNode("button", "Экспорт .md");
  chatExportBtn.type = "button";
  chatExportBtn.id = "chat-export";
  chatExportBtn.className = "outline";
  chatExportBtn.disabled = true;
  chatClearBtn?.after?.(chatExportBtn);

  function syncChatToolbar() {
    chatExportBtn.disabled = chatTranscript.length === 0 || Boolean(chatRequest);
  }

  function renderAnalyzedFiles(files, totalEligible, confirmed = false) {
    if (!Array.isArray(files) || !files.length) {
      reviewFiles.hidden = true;
      element("review-paths").replaceChildren();
      return;
    }
    const suffix = Number.isFinite(totalEligible) && totalEligible > 0
      ? " из " + totalEligible + " подходящих"
      : "";
    element("review-count").textContent = (confirmed ? "Проанализировано файлов: " : "Файлы для разбора: ") + files.length + suffix;
    element("review-paths").replaceChildren(...files.map(file => textNode("li", formatAnalyzedFile(file))));
    reviewFiles.hidden = false;
  }

  function modelInfo() {
    const selected = aiModels.find(m => m.id === modelSelect.value);
    const extra = selected?.code ? " Для разбора отправятся до 40 путей и фрагменты до 12 публичных файлов. Код не запускается." : "";
    element("ai-data").textContent = (selected?.provider ?? "Провайдер") + " получит вопрос, метрики и начало публичного README." + extra;
    return selected;
  }

  function clearAnswer() {
    markdown = "";
    element("review-output").hidden = true;
    reviewFiles.hidden = true;
    element("review-paths").replaceChildren();
    answer.hidden = true;
    answer.textContent = "";
    status("ai-status", "");
  }

  function resizeChatInput() {
    if (!chatInput.style || !Number.isFinite(chatInput.scrollHeight)) return;
    chatInput.style.height = "auto";
    chatInput.style.height = Math.min(chatInput.scrollHeight, 180) + "px";
  }

  function renderDynamicChatChips(report) {
    const prompts = element("chat-prompts");
    if (!prompts) return;
    const key = report
      ? [
          report.repository?.full_name ?? "",
          report.hasTests === false ? "notests" : "",
          report.ci?.checked > 0 && report.ci?.passed < report.ci?.checked ? "badci" : "",
          Number.isFinite(report.score?.total) && report.score.total < 60 ? "lowscore" : "",
          report.repository?.archived ? "archived" : "",
        ].join("|")
      : "none";
    if (key === lastChipKey) return;
    lastChipKey = key;
    const chips = buildChatChips(report);
    prompts.replaceChildren(...chips.map(chip => {
      const btn = textNode("button", chip.label);
      btn.type = "button";
      btn.className = "chat-chip";
      btn.dataset.prompt = chip.prompt;
      btn.addEventListener("click", () => {
        if (chatInput.disabled || chatRequest) return;
        chatInput.value = chip.prompt;
        resizeChatInput();
        if (element("chat-form").requestSubmit) element("chat-form").requestSubmit();
        else void submitChat();
      });
      return btn;
    }));
  }

  function syncChatPrompts() {
    const prompts = element("chat-prompts");
    if (!prompts) return;
    const report = getCurrentReport();
    renderDynamicChatChips(report);
    const ready = Boolean(report && !report.privateMode && !privateToggle.checked && aiModels.length > 0);
    prompts.hidden = !ready || turns.length > 0 || Boolean(chatRequest);
  }

  function chatBusy(busy) {
    chatModel.disabled = chatInput.disabled = busy;
    element("chat-send").hidden = busy;
    element("chat-stop").hidden = !busy;
    syncChatToolbar();
    syncChatPrompts();
  }

  function clearChat() {
    chatRequest?.abort();
    chatRequest = null;
    turns.length = 0;
    chatTranscript.length = 0;
    chatLog.replaceChildren();
    chatInput.value = "";
    if (chatInput.style) chatInput.style.height = "";
    status("chat-status", "");
    chatBusy(false);
  }

  let chatCloseTimer = 0;
  function toggleChat(open, focus = true, immediate = false) {
    if (chatCloseTimer) { clearTimeout(chatCloseTimer); chatCloseTimer = 0; }
    const reduced = (() => {
      try { return Boolean(globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches); } catch { return true; }
    })();
    const paused = Boolean(document?.body?.classList?.contains?.("still"));
    const canAnimate = Boolean(chat.classList && typeof chat.animate === "function" && !reduced && !paused && !immediate);

    if (open) {
      chat.classList?.remove?.("is-closing");
      chat.hidden = false;
      element("chat-dock").hidden = true;
      chatOpen.setAttribute("aria-expanded", "true");
      if (canAnimate) {
        chat.classList.remove("is-open");
        void chat.offsetWidth;
        chat.classList.add("is-open");
      } else {
        chat.classList?.add?.("is-open");
      }
    } else {
      chatOpen.setAttribute("aria-expanded", "false");
      if (canAnimate && !chat.hidden) {
        chat.classList.remove("is-open");
        chat.classList.add("is-closing");
        chatCloseTimer = setTimeout(() => {
          chatCloseTimer = 0;
          chat.classList.remove("is-closing");
          chat.hidden = true;
          element("chat-dock").hidden = privateToggle.checked || location.protocol === "file:";
        }, 220);
      } else {
        chat.classList?.remove?.("is-open", "is-closing");
        chat.hidden = true;
        element("chat-dock").hidden = privateToggle.checked || location.protocol === "file:";
      }
    }

    if (focus) {
      const target = chatInput.disabled || element("chat-form").hidden ? element("chat-close") : chatInput;
      (open ? target : chatOpen).focus({ preventScroll: true });
    }
  }

  function syncChat() {
    const report = getCurrentReport();
    const valid = report && !report.privateMode && !privateToggle.checked;
    const ready = valid && aiModels.length > 0;
    element("chat-repo").textContent = valid ? report.repository.full_name : "RepoScope";
    chatOpen.title = valid ? "Открыть чат по " + report.repository.full_name : "Открыть чат с ИИ";
    element("chat-hint").textContent = !valid ? "Сначала проанализируйте публичный репозиторий. Затем здесь можно будет задавать вопросы о коде." :
      !ready ? "Нет доступных моделей. Проверьте подключения и лимиты." :
      "Модель получит метрики, начало README, фрагменты до 12 публичных файлов и до двух последних пар сообщений. Не отправляйте секреты.";
    element("chat-form").hidden = element("chat-settings").hidden = !ready;
    element("chat-start").hidden = !!valid;
    element("chat-dock").hidden = !chat.hidden || privateToggle.checked || location.protocol === "file:";
    syncChatToolbar();
    syncChatPrompts();
  }

  function resetChat() {
    clearChat();
    toggleChat(false, false, true);
    syncChat();
  }

  function applyAiConfig(config, msg, isError) {
    renderConnections(config);
    aiModels = config.models ?? [];
    const previous = chatModel.value;
    chatModel.replaceChildren(...aiModels.map(m => new Option(m.label, m.id)));
    if (aiModels.some(m => m.id === previous)) chatModel.value = previous;
    else if (previous) clearChat();
    syncChat();
    const previousModel = modelSelect.value;
    modelSelect.replaceChildren(...aiModels.map(m => new Option(m.label, m.id)));
    if (aiModels.some(m => m.id === previousModel)) modelSelect.value = previousModel;
    element("model-picker").hidden = !aiModels.length;
    element("access-label").hidden = element("access-code").hidden = element("access-code").disabled = !!aiModels.length;
    modelInfo();
    aiForm.hidden = !config.enabled;
    status("ai-status", msg || (config.enabled ? "" : config.connected?.length ? "Модели временно недоступны. Нажмите «Обновить модели» в настройках нейросетей." : "Подключите нейросеть в начале страницы."), isError && Boolean(msg));
  }

  async function loadAiStatus(message = "", isError = false, forceOrOptions = false) {
    let msg = message;
    let err = isError;
    let force = false;
    if (message && typeof message === "object") {
      force = Boolean(message.force);
      msg = message.message ?? "";
      err = Boolean(message.isError);
    } else if (typeof forceOrOptions === "boolean") {
      force = forceOrOptions;
    } else if (forceOrOptions && typeof forceOrOptions === "object") {
      force = Boolean(forceOrOptions.force);
    }
    aiRequest?.abort();
    aiRequest = null;
    element("ai-stop").hidden = true;
    modelSelect.disabled = questionField.disabled = regenBtn.disabled = false;
    setModesDisabled(false);
    clearAnswer();
    element("ai-run").disabled = false;
    const now = Date.now();
    if (!force && cachedAiStatus && cachedAiStatus.fetchFn === globalThis.fetch && (now - cachedAiStatus.fetchedAt) < AI_STATUS_TTL_MS) {
      applyAiConfig(cachedAiStatus.config, msg, err);
      return;
    }
    const controller = new AbortController();
    aiRequest = controller;
    aiForm.hidden = true;
    status("ai-status", "Проверяем подключение…");
    try {
      const response = await fetch("/api/ai", { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) });
      if (!response.ok) throw new Error();
      const config = await response.json();
      if (controller.signal.aborted) return;
      cachedAiStatus = { config, fetchedAt: Date.now(), fetchFn: globalThis.fetch };
      applyAiConfig(config, msg, err);
    } catch {
      if (!controller.signal.aborted) status("ai-status", "ИИ сейчас недоступен.", true);
    } finally {
      if (aiRequest === controller) aiRequest = null;
    }
  }

  function fetchSourcesDedup(report, signal) {
    if (codeSamples.has(report)) return Promise.resolve(codeSamples.get(report));
    const existing = inFlightSources.get(report);
    if (existing) {
      if (!signal) return existing;
      return new Promise((resolve, reject) => {
        if (signal.aborted) return reject(signal.reason || Object.assign(new Error("Aborted"), { name: "AbortError" }));
        const onAbort = () => reject(signal.reason || Object.assign(new Error("Aborted"), { name: "AbortError" }));
        signal.addEventListener("abort", onAbort, { once: true });
        existing.then(
          val => { signal.removeEventListener("abort", onAbort); resolve(val); },
          err => { signal.removeEventListener("abort", onAbort); reject(err); }
        );
      });
    }
    const fetchCtrl = new AbortController();
    const promise = (getAccount()?.login
      ? authRequest("code", report.repository.full_name, fetchCtrl.signal)
      : codeContext(report, fetchCtrl.signal))
      .then(result => {
        if (result?.snippets?.length) codeSamples.set(report, result);
        return result;
      })
      .finally(() => {
        if (inFlightSources.get(report) === promise) inFlightSources.delete(report);
      });
    inFlightSources.set(report, promise);
    if (!signal) return promise;
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        fetchCtrl.abort(signal.reason);
        return reject(signal.reason || Object.assign(new Error("Aborted"), { name: "AbortError" }));
      }
      const onAbort = () => reject(signal.reason || Object.assign(new Error("Aborted"), { name: "AbortError" }));
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        val => { signal.removeEventListener("abort", onAbort); resolve(val); },
        err => { signal.removeEventListener("abort", onAbort); reject(err); }
      );
    });
  }

  function prefetchSources(report) {
    if (!report || report.privateMode || !report.sourceFiles?.length) return;
    if (!aiModels.some(m => m.code) || codeSamples.has(report) || inFlightSources.has(report)) return;
    void fetchSourcesDedup(report, null).catch(() => {});
  }

  async function sourceFor(report, selected, controller) {
    let source = {};
    if (selected?.code && report.sourceFiles?.length) {
      source = codeSamples.get(report) ?? await fetchSourcesDedup(report, controller.signal);
    }
    controller.signal.throwIfAborted();
    return source;
  }

  async function sendQuestion(report, source, selected, question, controller, history = [], mode = undefined) {
    const trimmedHistory = trimConversation(history);
    const readmeText = typeof report.readme === "string" ? report.readme : "";
    const isFollowUp = history.length > 0;
    const includeReadme = Boolean(readmeText) && (!isFollowUp || README_MENTION_RE.test(String(question ?? "")));
    const readmeLimit = selected?.code ? 1000 : selected ? 1400 : 6000;
    const payload = {
      model: selected?.id,
      ...(selected && mode ? { mode } : {}),
      accessCode: selected ? undefined : element("access-code").value,
      question,
      context: stripEmptyFields({
        ...source,
        ...(trimmedHistory.length ? { conversation: trimmedHistory } : {}),
        privateMode: report.privateMode,
        commit: report.commitSha,
        repo: report.repository.full_name,
        description: report.repository.description,
        stars: report.repository.stargazers_count,
        languages: Object.keys(report.languages ?? {}).slice(0, 15),
        score: report.score,
        contributorsInSampleUpTo100: report.contributorCount,
        ci: report.ci,
        hasTests: report.hasTests,
        archived: report.repository.archived,
        issuesEnabled: report.repository.has_issues,
        issues: report.issueCount,
        pullRequests: report.pullCount,
        lastCommit: report.lastCommit,
        ...(includeReadme ? { readme: readmeText.slice(0, readmeLimit) } : {}),
      }),
    };
    // Keep source excerpts intact. Drop secondary metadata first for large Unicode reports.
    const size = () => new TextEncoder().encode(JSON.stringify(payload)).length;
    for (const field of ["readme", "description", "files", "score"]) {
      if (size() <= 24500) break;
      delete payload.context[field];
    }
    while (size() > 24500 && payload.context.conversation?.length) payload.context.conversation.shift();
    const response = await fetch("/api/ai", {
      method: "POST", redirect: "error", cache: "no-store", headers: { "Content-Type": "application/json" },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(51000)]),
      body: JSON.stringify(payload),
    });
    const data = await response.json().catch(() => null);
    if (!controller.signal.aborted && report === getCurrentReport() && data?.free) showFree(data.free);
    return { response, data };
  }

  async function runReview(options = {}) {
    const report = getCurrentReport();
    if (!report || report.privateMode || aiRequest) return;
    const { bypassCache = false } = options;
    const selected = modelInfo();
    const question = questionField.value;
    const cacheKey = reviewCacheKey(report, selected, activeMode, question);
    if (!bypassCache) {
      const cached = lruGet(reviewCache, cacheKey);
      if (cached) {
        clearAnswer();
        if (Array.isArray(cached.analyzedFiles) && cached.analyzedFiles.length) {
          renderAnalyzedFiles(cached.analyzedFiles, report.sourceFiles?.length, Boolean(cached.filesConfirmed));
        }
        markdown = cached.answer;
        renderMarkdown(answer, markdown);
        element("review-output").hidden = false;
        element("review-output").scrollIntoView({ block: "start" });
        answer.hidden = false;
        status("ai-status", "Ответ из локального кэша · 0 нейронов");
        return;
      }
    }
    const controller = new AbortController();
    aiRequest = controller;
    const submitBtn = element("ai-run");
    submitBtn.disabled = true;
    regenBtn.disabled = true;
    clearAnswer();
    questionField.disabled = true;
    modelSelect.disabled = true;
    setModesDisabled(true);
    element("ai-stop").hidden = false;
    const timer = startElapsedTimer(
      selected?.code ? "Читаем публичные исходники…" : "Анализируем код…",
      msg => status("ai-status", msg),
      controller.signal
    );
    try {
      const source = await sourceFor(report, selected, controller);
      if (selected?.code && !source.snippets?.length) {
        timer.stop();
        status("ai-status", "Не удалось прочитать исходники. Проверьте доступность файлов и лимит GitHub. Запрос к ИИ не отправлен.", true);
        return;
      }
      if (source.snippets?.length) {
        renderAnalyzedFiles(source.snippets, report.sourceFiles?.length, false);
      }
      timer.setLabel("Анализируем код…");
      const { response, data } = await sendQuestion(report, source, selected, question, controller, [], activeMode);
      timer.stop();
      if (controller.signal.aborted || getCurrentReport() !== report) return;
      if (!response.ok || typeof data?.answer !== "string" || !data.answer.trim()) {
        if ([401, 403, 404, 429, 503].includes(response.status)) return void loadAiStatus(data?.error, true, true);
        status("ai-status", data?.error || "Не удалось получить ответ. Попробуйте позже.", true);
        return;
      }
      const hasServerFiles = Array.isArray(data.analyzedFiles) && data.analyzedFiles.length > 0;
      if (hasServerFiles) {
        renderAnalyzedFiles(data.analyzedFiles, report.sourceFiles?.length, true);
      }
      lruSet(reviewCache, cacheKey, {
        answer: data.answer,
        analyzedFiles: hasServerFiles ? data.analyzedFiles : (source.snippets?.length ? source.snippets : []),
        filesConfirmed: hasServerFiles,
      });
      if (Number.isFinite(data.remaining)) element("personal-message").textContent = (selected?.provider ?? "ИИ") + " · Осталось запросов: " + data.remaining;
      markdown = data.answer;
      renderMarkdown(answer, markdown);
      element("review-output").hidden = false;
      element("review-output").scrollIntoView({ block: "start" });
      answer.hidden = false;
      status("ai-status", selected?.code ? (data.cached ? "Повторный ответ из кэша." : "Разбор готов.") : "");
    } catch (error) {
      timer.stop();
      if (!controller.signal.aborted) {
        status("ai-status", error.name === "TimeoutError"
          ? "Время ожидания истекло. Попробуйте позже."
          : error.status ? error.message : "Не удалось получить ответ. Проверьте соединение.", true);
      }
    } finally {
      timer.stop();
      if (aiRequest === controller || aiRequest === null) {
        if (aiRequest === controller) aiRequest = null;
        submitBtn.disabled = modelSelect.disabled = questionField.disabled = regenBtn.disabled = false;
        setModesDisabled(false);
        element("ai-stop").hidden = true;
      }
    }
  }

  // Review modal events
  element("ai-open").addEventListener("click", () => {
    const report = getCurrentReport();
    if (!report || report.privateMode) return;
    toggleChat(false, false);
    review.showModal();
    prefetchSources(report);
  });
  element("ai-close").addEventListener("click", () => review.close());
  review.addEventListener("click", event => {
    if (event.target === review) review.close();
  });
  review.addEventListener("close", () => {
    if (!element("ai-stop").hidden) element("ai-stop").click();
  });
  element("copy-md").addEventListener("click", async () => {
    if (!markdown) return;
    if (await copyText(markdown)) {
      element("copy-md").textContent = "Скопировано ✓";
      if (copyMdTimer) clearTimeout(copyMdTimer);
      copyMdTimer = setTimeout(() => {
        element("copy-md").textContent = "Копировать Markdown";
        copyMdTimer = null;
      }, 1800);
      copyMdTimer?.unref?.();
    } else {
      status("ai-status", "Браузер запретил копирование. Можно скачать файл Markdown.", true);
    }
  });
  element("save-md").addEventListener("click", () => {
    const report = getCurrentReport();
    if (!markdown || !report || report.privateMode) return;
    const filename = report.repository.full_name.replace(/\//g, "-") + "-review.md";
    if (!downloadMarkdown(filename, markdown)) {
      status("ai-status", "Скачивание файла недоступно в этой среде.", true);
    }
  });
  regenBtn.addEventListener("click", () => {
    if (regenBtn.disabled || aiRequest) return;
    void runReview({ bypassCache: true });
  });
  modelSelect.addEventListener("change", () => {
    clearAnswer();
    modelInfo();
  });
  questionField.addEventListener("input", () => {
    if (!answer.hidden) clearAnswer();
  });
  questionField.addEventListener("keydown", event => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) {
      event.preventDefault();
      if (aiForm.requestSubmit) aiForm.requestSubmit();
      else void runReview();
    }
  });
  for (const chip of element("ai-prompts").querySelectorAll("button[data-prompt]")) {
    chip.addEventListener("click", () => {
      if (questionField.disabled) return;
      questionField.value = chip.dataset.prompt;
      if (!answer.hidden) clearAnswer();
      questionField.focus();
    });
  }
  element("ai-stop").addEventListener("click", () => {
    aiRequest?.abort();
    status("ai-status", "Ожидание остановлено.");
  });

  aiForm.addEventListener("submit", event => {
    event.preventDefault();
    return runReview();
  });

  // Chat drawer events
  function chatStatus(message, error = false) {
    status("chat-status", message, error);
    chatScroll.scrollTop = chatScroll.scrollHeight;
  }

  function exportChatMarkdown() {
    const report = getCurrentReport();
    if (!chatTranscript.length || !report || report.privateMode) return;
    const repoName = report.repository.full_name;
    const lines = [
      "# Чат с ИИ — " + repoName,
      "",
      ...chatTranscript.flatMap((entry, index) => [
        "## Вопрос " + (index + 1),
        "",
        entry.question,
        "",
        "### Ответ" + (entry.model ? " (" + entry.model + ")" : ""),
        "",
        entry.answer,
        "",
      ]),
    ];
    const filename = repoName.replace(/\//g, "-") + "-ai-chat.md";
    if (!downloadMarkdown(filename, lines.join("\n").trim() + "\n")) {
      chatStatus("Экспорт файла недоступен в этой среде.", true);
    }
  }

  chatOpen.addEventListener("click", () => {
    syncChat();
    toggleChat(true);
    prefetchSources(getCurrentReport());
  });
  element("chat-close").addEventListener("click", () => toggleChat(false));
  element("chat-start").addEventListener("click", () => { toggleChat(false, false); inputEl.focus(); });
  element("chat-clear").addEventListener("click", () => { clearChat(); chatInput.focus(); });
  chatExportBtn.addEventListener("click", exportChatMarkdown);
  chatModel.addEventListener("change", clearChat);
  element("chat-stop").addEventListener("click", () => chatRequest?.abort());

  globalThis.addEventListener?.("keydown", event => {
    if (event.key === "Escape" && !chat.hidden && !review.open) toggleChat(false);
    if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey && !review.open && chat.hidden) {
      const active = document.activeElement;
      const tag = active?.tagName?.toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || active?.isContentEditable) return;
      event.preventDefault();
      inputEl.focus();
      inputEl.select?.();
    }
  });

  chatInput.addEventListener("input", resizeChatInput);
  chatInput.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (element("chat-form").requestSubmit) element("chat-form").requestSubmit();
      else void submitChat();
    }
  });

  function appendChatReply(question, rawReply, selected) {
    const reply = document.createElement("article");
    reply.className = "chat-answer";
    const replyBody = document.createElement("div");
    replyBody.className = "chat-answer-body";
    renderMarkdown(replyBody, rawReply);
    const copyReplyBtn = textNode("button", "Копировать");
    copyReplyBtn.type = "button";
    copyReplyBtn.className = "outline chat-copy";
    copyReplyBtn.setAttribute("aria-label", "Копировать ответ");
    if (copyReplyBtn.style) {
      copyReplyBtn.style.marginTop = ".55rem";
      copyReplyBtn.style.minHeight = "1.9rem";
      copyReplyBtn.style.padding = ".22rem .62rem";
      copyReplyBtn.style.fontSize = ".78rem";
    }
    let replyCopyTimer = null;
    copyReplyBtn.addEventListener("click", async () => {
      if (await copyText(rawReply)) {
        copyReplyBtn.textContent = "Скопировано ✓";
        if (replyCopyTimer) clearTimeout(replyCopyTimer);
        replyCopyTimer = setTimeout(() => {
          copyReplyBtn.textContent = "Копировать";
          replyCopyTimer = null;
        }, 1800);
        replyCopyTimer?.unref?.();
      } else {
        chatStatus("Браузер запретил копирование.", true);
      }
    });
    reply.append(replyBody, copyReplyBtn);
    chatLog.append(reply);
    turns.push({ question: question.slice(0, MAX_HISTORY_Q), answer: rawReply.slice(0, MAX_HISTORY_A) });
    if (turns.length > 3) turns.shift();
    chatTranscript.push({ question, answer: rawReply, model: selected.label });
    while (chatLog.childElementCount > 40) chatLog.firstElementChild.remove();
  }

  async function submitChat() {
    const report = getCurrentReport();
    const question = chatInput.value.trim();
    const selected = aiModels.find(m => m.id === chatModel.value);
    if (!question || !selected || !report || report.privateMode || privateToggle.checked || chatRequest) return;
    const isFirstTurn = turns.length === 0;
    const cacheKey = isFirstTurn ? chatCacheKey(report, selected, question) : "";
    if (isFirstTurn) {
      const cachedReply = lruGet(chatCache, cacheKey);
      if (typeof cachedReply === "string" && cachedReply.trim()) {
        chatInput.value = "";
        if (chatInput.style) chatInput.style.height = "";
        const bubble = textNode("p", question);
        bubble.className = "chat-question";
        chatLog.append(bubble);
        appendChatReply(question, cachedReply, selected);
        status("chat-status", "Из локального кэша · 0 нейронов");
        chatScroll.scrollTop = bubble.offsetTop - 12;
        syncChatToolbar();
        syncChatPrompts();
        return;
      }
    }
    const controller = new AbortController();
    chatRequest = controller;
    chatBusy(true);
    chatInput.value = "";
    if (chatInput.style) chatInput.style.height = "";
    const bubble = textNode("p", question);
    bubble.className = "chat-question";
    chatLog.append(bubble);
    const timer = startElapsedTimer(
      selected.code ? "Читаем код…" : "Анализируем код…",
      msg => chatStatus(msg),
      controller.signal
    );
    try {
      const source = await sourceFor(report, selected, controller);
      if (selected.code && !source.snippets?.length) throw Object.assign(new Error("Не удалось прочитать исходники. Запрос модели не отправлен."), { status: 400 });
      timer.setLabel("Анализируем код…");
      const { response, data } = await sendQuestion(report, source, selected, question, controller, turns);
      timer.stop();
      if (chatRequest !== controller || getCurrentReport() !== report) return;
      if (!response.ok || typeof data?.answer !== "string" || !data.answer.trim()) {
        throw Object.assign(new Error(data?.error || "Не удалось получить ответ."), { status: response.status });
      }
      const rawReply = data.answer;
      if (isFirstTurn && cacheKey) lruSet(chatCache, cacheKey, rawReply);
      appendChatReply(question, rawReply, selected);
      status("chat-status", "");
      chatScroll.scrollTop = bubble.offsetTop - 12;
    } catch (error) {
      timer.stop();
      if (chatRequest !== controller) return;
      bubble.remove?.();
      chatInput.value = question;
      resizeChatInput();
      chatStatus(controller.signal.aborted ? "Ответ остановлен." : error.status ? error.message :
        error.name === "TimeoutError" ? "Время ожидания истекло." : "Не удалось подключиться. Попробуйте позже.", true);
    } finally {
      timer.stop();
      if (chatRequest === controller) {
        chatRequest = null;
        chatBusy(false);
        if (!chat.hidden && !review.open && (chat.contains(document.activeElement) || document.activeElement === document.body)) chatInput.focus({ preventScroll: true });
      }
    }
  }

  element("chat-form").addEventListener("submit", event => {
    event.preventDefault();
    return submitChat();
  });

  syncChat();

  return {
    loadAiStatus,
    clearAnswer,
    clearChat() {
      cachedAiStatus = null;
      clearChat();
    },
    resetChat,
    syncChat,
    abort() {
      const active = aiRequest;
      aiRequest = null;
      active?.abort();
    },
    resetModels() { aiModels = []; },
    closeReview() { if (review.open) review.close(); },
  };
}
