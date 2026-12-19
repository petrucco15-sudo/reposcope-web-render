import { renderMarkdown } from "./markdown.mjs";
import { codeContext } from "./github.mjs";

export function initAiPanel({ element, textNode, status, getCurrentReport, getAccount, authRequest, privateToggle, inputEl, renderConnections, showFree }) {
  const aiForm = element("ai-form");
  const answer = element("ai-answer");
  const review = element("ai-panel");
  const modelSelect = element("ai-model");
  const chat = element("chat-panel");
  const chatModel = element("chat-model");
  const chatInput = element("chat-question");
  const chatLog = element("chat-log");
  const chatScroll = element("chat-scroll");
  const chatOpen = element("chat-open");

  let aiRequest;
  let markdown = "";
  let aiModels = [];
  const codeSamples = new WeakMap();
  const turns = [];
  let chatRequest = null;

  function modelInfo() {
    const selected = aiModels.find(m => m.id === modelSelect.value);
    const extra = selected?.code ? " Для разбора отправятся до 24 путей и фрагменты до пяти публичных файлов. Код не запускается." : "";
    element("ai-data").textContent = (selected?.provider ?? "Провайдер") + " получит вопрос, метрики и начало публичного README." + extra;
    return selected;
  }

  function clearAnswer() {
    markdown = "";
    element("review-output").hidden = true;
    element("review-files").hidden = true;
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

  function syncChatPrompts() {
    const prompts = element("chat-prompts");
    if (!prompts) return;
    const report = getCurrentReport();
    const ready = Boolean(report && !report.privateMode && !privateToggle.checked && aiModels.length > 0);
    prompts.hidden = !ready || turns.length > 0 || Boolean(chatRequest);
  }

  function chatBusy(busy) {
    chatModel.disabled = chatInput.disabled = busy;
    element("chat-send").hidden = busy;
    element("chat-stop").hidden = !busy;
    syncChatPrompts();
  }

  function clearChat() {
    chatRequest?.abort();
    chatRequest = null;
    turns.length = 0;
    chatLog.replaceChildren();
    chatInput.value = "";
    if (chatInput.style) chatInput.style.height = "";
    status("chat-status", "");
    chatBusy(false);
  }

  function toggleChat(open, focus = true) {
    chat.hidden = !open;
    element("chat-dock").hidden = open || privateToggle.checked || location.protocol === "file:";
    chatOpen.setAttribute("aria-expanded", String(open));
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
      "Модель получит метрики, начало README, фрагменты до пяти публичных файлов и до трёх последних пар сообщений. Не отправляйте секреты.";
    element("chat-form").hidden = element("chat-settings").hidden = !ready;
    element("chat-start").hidden = !!valid;
    element("chat-dock").hidden = !chat.hidden || privateToggle.checked || location.protocol === "file:";
    syncChatPrompts();
  }

  function resetChat() {
    clearChat();
    toggleChat(false, false);
    syncChat();
  }

  async function loadAiStatus(message = "", isError = false) {
    aiRequest?.abort();
    element("ai-stop").hidden = true;
    modelSelect.disabled = element("question").disabled = false;
    const controller = new AbortController();
    aiRequest = controller;
    clearAnswer();
    aiForm.hidden = true;
    element("ai-run").disabled = false;
    status("ai-status", "Проверяем подключение…");
    try {
      const response = await fetch("/api/ai", { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) });
      if (!response.ok) throw new Error();
      const config = await response.json();
      if (controller.signal.aborted) return;
      renderConnections(config);
      aiModels = config.models ?? [];
      const previous = chatModel.value;
      chatModel.replaceChildren(...aiModels.map(m => new Option(m.label, m.id)));
      if (aiModels.some(m => m.id === previous)) chatModel.value = previous;
      else if (previous) clearChat();
      syncChat();
      modelSelect.replaceChildren(...aiModels.map(m => new Option(m.label, m.id)));
      element("model-picker").hidden = !aiModels.length;
      element("access-label").hidden = element("access-code").hidden = element("access-code").disabled = !!aiModels.length;
      modelInfo();
      aiForm.hidden = !config.enabled;
      status("ai-status", message || (config.enabled ? "" : config.connected?.length ? "Модели временно недоступны. Нажмите «Обновить модели» в настройках нейросетей." : "Подключите нейросеть в начале страницы."), isError && Boolean(message));
    } catch {
      if (!controller.signal.aborted) status("ai-status", "ИИ сейчас недоступен.", true);
    }
  }

  async function sourceFor(report, selected, controller) {
    let source = {};
    if (selected?.code && report.sourceFiles?.length) {
      source = codeSamples.get(report) ?? (getAccount()?.login
        ? await authRequest("code", report.repository.full_name, controller.signal)
        : await codeContext(report, controller.signal));
      if (source.snippets?.length) codeSamples.set(report, source);
    }
    controller.signal.throwIfAborted();
    return source;
  }

  async function sendQuestion(report, source, selected, question, controller, history = []) {
    const payload = {
      model: selected?.id,
      accessCode: selected ? undefined : element("access-code").value,
      question,
      context: {
        ...source,
        ...(history.length ? { conversation: history.slice(-3) } : {}),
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
        readme: report.readme.slice(0, selected ? 1400 : 6000),
      },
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

  // Review modal events
  element("ai-open").addEventListener("click", () => {
    const report = getCurrentReport();
    if (!report || report.privateMode) return;
    toggleChat(false, false);
    review.showModal();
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
    try {
      await navigator.clipboard.writeText(markdown);
      element("copy-md").textContent = "Скопировано";
      setTimeout(() => { element("copy-md").textContent = "Копировать Markdown"; }, 1800);
    } catch { status("ai-status", "Браузер запретил копирование. Можно скачать файл Markdown.", true); }
  });
  element("save-md").addEventListener("click", () => {
    const report = getCurrentReport();
    if (!markdown || !report || report.privateMode) return;
    const link = document.createElement("a");
    link.download = report.repository.full_name.replace("/", "-") + "-review.md";
    link.href = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  });
  modelSelect.addEventListener("change", () => {
    clearAnswer();
    modelInfo();
  });
  element("question").addEventListener("input", () => {
    if (!answer.hidden) clearAnswer();
  });
  element("question").addEventListener("keydown", event => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) {
      event.preventDefault();
      aiForm.requestSubmit?.();
    }
  });
  for (const chip of element("ai-prompts").querySelectorAll("button[data-prompt]")) {
    chip.addEventListener("click", () => {
      const field = element("question");
      if (field.disabled) return;
      field.value = chip.dataset.prompt;
      if (!answer.hidden) clearAnswer();
      field.focus();
    });
  }
  element("ai-stop").addEventListener("click", () => {
    aiRequest?.abort();
    status("ai-status", "Ожидание остановлено.");
  });

  aiForm.addEventListener("submit", async event => {
    event.preventDefault();
    const report = getCurrentReport();
    if (!report || report.privateMode) return;
    aiRequest?.abort();
    const controller = new AbortController();
    aiRequest = controller;
    const submitBtn = element("ai-run");
    submitBtn.disabled = true;
    clearAnswer();
    const selected = modelInfo();
    element("question").disabled = true;
    modelSelect.disabled = true;
    element("ai-stop").hidden = false;
    status("ai-status", selected?.code ? "Читаем публичные исходники…" : "Модель готовит ответ…");
    try {
      const source = await sourceFor(report, selected, controller);
      if (selected?.code && !source.snippets?.length) {
        status("ai-status", "Не удалось прочитать исходники. Проверьте доступность файлов и лимит GitHub. Запрос к ИИ не отправлен.", true);
        return;
      }
      if (source.snippets?.length) {
        element("review-count").textContent = "Файлы для разбора: " + source.snippets.length + " из " + report.sourceFiles.length + " подходящих";
        element("review-paths").replaceChildren(...source.snippets.map(file =>
          textNode("li", file.path + (file.startLine === file.endLine ? " · строка " + file.startLine : " · строки " + file.startLine + "–" + file.endLine) + (file.partial ? " · фрагмент" : ""))));
        element("review-files").hidden = false;
      }
      status("ai-status", "Модель разбирает код…");
      const { response, data } = await sendQuestion(report, source, selected, element("question").value, controller);
      if (controller.signal.aborted || getCurrentReport() !== report) return;
      if (!response.ok || typeof data?.answer !== "string" || !data.answer.trim()) {
        if ([401, 403, 404, 429, 503].includes(response.status)) return void loadAiStatus(data?.error, true);
        status("ai-status", data?.error || "Не удалось получить ответ. Попробуйте позже.", true);
        return;
      }
      if (Number.isFinite(data.remaining)) element("personal-message").textContent = (selected?.provider ?? "ИИ") + " · Осталось запросов: " + data.remaining;
      markdown = data.answer;
      renderMarkdown(answer, markdown);
      element("review-output").hidden = false;
      element("review-output").scrollIntoView({ block: "start" });
      answer.hidden = false;
      status("ai-status", selected?.code ? (data.cached ? "Повторный ответ из кэша." : "Разбор готов.") : "");
    } catch (error) {
      if (!controller.signal.aborted) {
        status("ai-status", error.name === "TimeoutError"
          ? "Время ожидания истекло. Попробуйте позже."
          : error.status ? error.message : "Не удалось получить ответ. Проверьте соединение.", true);
      }
    } finally {
      if (aiRequest === controller) {
        submitBtn.disabled = modelSelect.disabled = element("question").disabled = false;
        element("ai-stop").hidden = true;
      }
    }
  });

  // Chat drawer events
  function chatStatus(message, error = false) {
    status("chat-status", message, error);
    chatScroll.scrollTop = chatScroll.scrollHeight;
  }

  chatOpen.addEventListener("click", () => { syncChat(); toggleChat(true); });
  element("chat-close").addEventListener("click", () => toggleChat(false));
  element("chat-start").addEventListener("click", () => { toggleChat(false, false); inputEl.focus(); });
  element("chat-clear").addEventListener("click", () => { clearChat(); chatInput.focus(); });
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
      element("chat-form").requestSubmit?.();
    }
  });
  for (const chip of element("chat-prompts").querySelectorAll("button[data-prompt]")) {
    chip.addEventListener("click", () => {
      chatInput.value = chip.dataset.prompt;
      resizeChatInput();
      element("chat-form").requestSubmit?.();
    });
  }

  element("chat-form").addEventListener("submit", async event => {
    event.preventDefault();
    const report = getCurrentReport();
    const question = chatInput.value.trim();
    const selected = aiModels.find(m => m.id === chatModel.value);
    if (!question || !selected || !report || report.privateMode || privateToggle.checked || chatRequest) return;
    const controller = new AbortController();
    chatRequest = controller;
    chatBusy(true);
    chatInput.value = "";
    if (chatInput.style) chatInput.style.height = "";
    const bubble = textNode("p", question);
    bubble.className = "chat-question";
    chatLog.append(bubble);
    chatStatus(selected.code ? "Читаем код…" : "Модель готовит ответ…");
    try {
      const source = await sourceFor(report, selected, controller);
      if (selected.code && !source.snippets?.length) throw Object.assign(new Error("Не удалось прочитать исходники. Запрос модели не отправлен."), { status: 400 });
      chatStatus("Модель готовит ответ…");
      const { response, data } = await sendQuestion(report, source, selected, question, controller, turns);
      if (chatRequest !== controller || getCurrentReport() !== report) return;
      if (!response.ok || typeof data?.answer !== "string" || !data.answer.trim()) {
        throw Object.assign(new Error(data?.error || "Не удалось получить ответ."), { status: response.status });
      }
      const reply = document.createElement("article");
      reply.className = "chat-answer";
      renderMarkdown(reply, data.answer);
      chatLog.append(reply);
      turns.push({ question, answer: data.answer.slice(0, 900) });
      if (turns.length > 3) turns.shift();
      while (chatLog.childElementCount > 40) chatLog.firstElementChild.remove();
      status("chat-status", "");
      chatScroll.scrollTop = bubble.offsetTop - 12;
    } catch (error) {
      if (chatRequest !== controller) return;
      bubble.remove?.();
      chatInput.value = question;
      resizeChatInput();
      chatStatus(controller.signal.aborted ? "Ответ остановлен." : error.status ? error.message :
        error.name === "TimeoutError" ? "Время ожидания истекло." : "Не удалось подключиться. Попробуйте позже.", true);
    } finally {
      if (chatRequest === controller) {
        chatRequest = null;
        chatBusy(false);
        if (!chat.hidden && !review.open && (chat.contains(document.activeElement) || document.activeElement === document.body)) chatInput.focus({ preventScroll: true });
      }
    }
  });

  syncChat();

  return {
    loadAiStatus,
    clearAnswer,
    clearChat,
    resetChat,
    syncChat,
    abort() { aiRequest?.abort(); },
    resetModels() { aiModels = []; },
    closeReview() { if (review.open) review.close(); },
  };
}
