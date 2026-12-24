import { equalSecret, findSecretSection, hasSecret, maskEnvReferences, readJson, readLimited, serializeSafePayload } from "./secrets.mjs";
import { ANALYSIS_MODES, LEGACY_SYSTEM_PROMPT, MODELS, aiConfig, checkEvidence, finalText, narrowEvidenceContext, parseRetryAfter, providers, resolveAnalysisMode, reviewPrompt } from "./ai-prompts.mjs";

const HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'self'; connect-src 'self' https://api.github.com; img-src 'self' data: https://avatars.githubusercontent.com; style-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

function json(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers: { ...HEADERS, "Cache-Control": "no-store", ...headers } });
}

// Shared process budgets: the reverse proxy's forwarding headers are not trusted as identities.
function budget(maximum) {
  let resetAt = 0;
  let used = 0;
  return () => {
    const now = Date.now();
    if (now >= resetAt) {
      resetAt = now + 60_000;
      used = 0;
    }
    if (used >= maximum) return Math.ceil((resetAt - now) / 1000);
    used++;
    return 0;
  };
}

function busy(seconds) {
  const wait = Math.max(1, Number(seconds) || 1);
  return json({ error: `Слишком много запросов. Повторите через ${wait} с.`, retry: wait }, 429, { "Retry-After": String(wait) });
}

const aiBudget = budget(10);
let activeAi = 0;

const AI_CACHE_LIMIT = 128;
const AI_CACHE_TTL_MS = 3_600_000;
const AI_CACHE_TTL_SECONDS = 3600;
const AI_SHARED_CACHE_TIMEOUT_MS = 350;
const AI_SHARED_CACHE_PREFIX = "rs:ai:v1:";

const sharedCacheClients = new Map();

function setLocalCache(aiResults, fingerprint, answer, analyzedFiles, now = Date.now()) {
  for (const [k, v] of aiResults) if (v.until <= now) aiResults.delete(k);
  if (aiResults.has(fingerprint)) aiResults.delete(fingerprint);
  while (aiResults.size >= AI_CACHE_LIMIT) aiResults.delete(aiResults.keys().next().value);
  aiResults.set(fingerprint, { answer, analyzedFiles, until: now + AI_CACHE_TTL_MS });
}

function getSyncSharedCacheClient(env, pool) {
  if (env?.__aiCacheClient) return env.__aiCacheClient;
  if (pool?.cacheClient) return pool.cacheClient;
  return null;
}

async function resolveSharedCacheClient(env, pool) {
  const direct = getSyncSharedCacheClient(env, pool);
  if (direct) return direct;
  const url = typeof env?.QUOTA_URL === "string" ? env.QUOTA_URL.trim() : "";
  if (!url) return null;
  if (!sharedCacheClients.has(url)) {
    const promise = import("@redis/client")
      .then(({ createClient }) => {
        const client = createClient({
          ...(url.startsWith("unix:") ? {} : { url }),
          disableOfflineQueue: true,
          commandsQueueMaxLength: 100,
          socket: {
            ...(url.startsWith("unix:") ? { path: url.slice(5) } : {}),
            connectTimeout: AI_SHARED_CACHE_TIMEOUT_MS,
            reconnectStrategy: n => Math.min(1000 + n * 500, 15000),
          },
        });
        client.on("error", () => {});
        client.connect().catch(() => {});
        return client;
      })
      .catch(() => null);
    sharedCacheClients.set(url, promise);
  }
  return sharedCacheClients.get(url);
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function readSharedCache(env, pool, cacheKey) {
  try {
    const client = getSyncSharedCacheClient(env, pool) ?? await resolveSharedCacheClient(env, pool);
    if (!client || client.isReady === false || typeof client.get !== "function") return null;
    const raw = await withTimeout(
      typeof client.withCommandOptions === "function"
        ? client.withCommandOptions({ timeout: AI_SHARED_CACHE_TIMEOUT_MS }).get(cacheKey)
        : client.get(cacheKey),
      AI_SHARED_CACHE_TIMEOUT_MS
    );
    if (typeof raw !== "string" || !raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.answer !== "string" || !parsed.answer || hasSecret(parsed.answer)) return null;
    const analyzedFiles = Array.isArray(parsed.analyzedFiles) ? sanitizeAnalyzedFiles(parsed.analyzedFiles) : [];
    return { answer: parsed.answer, analyzedFiles };
  } catch {
    return null;
  }
}

async function writeSharedCache(env, pool, cacheKey, value) {
  try {
    const client = getSyncSharedCacheClient(env, pool) ?? await resolveSharedCacheClient(env, pool);
    if (!client || client.isReady === false || typeof client.set !== "function") return;
    const payload = JSON.stringify({
      answer: value.answer,
      ...(value.analyzedFiles?.length ? { analyzedFiles: value.analyzedFiles } : {}),
    });
    if (payload.length > 64 * 1024) return;
    await withTimeout(
      typeof client.withCommandOptions === "function"
        ? client.withCommandOptions({ timeout: AI_SHARED_CACHE_TIMEOUT_MS }).set(cacheKey, payload, { EX: AI_CACHE_TTL_SECONDS })
        : client.set(cacheKey, payload, { EX: AI_CACHE_TTL_SECONDS }),
      AI_SHARED_CACHE_TIMEOUT_MS
    );
  } catch {
    // Best-effort cache write; silently ignore errors.
  }
}

const states = new WeakMap();
function stateFor(keys) {
  if (!states.has(keys)) {
    states.set(keys, {
      aiResults: new Map(),
      aiPending: new Map(),
      clodexActive: 0,
      pausedModels: new Map(),
      remaining: {},
      providerLimits: { CLODEX: budget(10), Cloudflare: budget(30), OpenRouter: budget(10), Groq: budget(10) },
    });
  }
  return states.get(keys);
}

function finishModel(result) {
  const { status = 200, retry, ...body } = result;
  if (status >= 400 && retry) body.retry = retry;
  return json(body, status, retry ? { "Retry-After": String(retry) } : {});
}

async function joinPending(entry, requestSignal) {
  if (requestSignal?.aborted) return { status: 499, error: "Запрос отменён." };
  entry.waiters++;
  let left = false;
  const leave = () => {
    if (left) return;
    left = true;
    entry.waiters--;
    if (entry.waiters <= 0) entry.controller.abort();
  };
  let onAbort;
  const abortPromise = requestSignal ? new Promise(resolve => {
    onAbort = () => {
      leave();
      resolve({ status: 499, error: "Запрос отменён." });
    };
    requestSignal.addEventListener("abort", onAbort, { once: true });
  }) : null;
  try {
    return abortPromise ? await Promise.race([entry.promise, abortPromise]) : await entry.promise;
  } finally {
    if (requestSignal && onAbort) requestSignal.removeEventListener("abort", onAbort);
    leave();
  }
}

function sanitizeAnalyzedFiles(snippets) {
  if (!Array.isArray(snippets)) return [];
  const files = [];
  for (const file of snippets.slice(0, 24)) {
    if (!file || typeof file !== "object" || typeof file.path !== "string") continue;
    const path = file.path.trim();
    if (!path || path.length > 200 || !/^[\w./@+\-[\]() ]{1,200}$/.test(path) || hasSecret(path)) continue;
    const startLine = Number.isSafeInteger(file.startLine) && file.startLine > 0 ? file.startLine : 1;
    const lineCount = typeof file.text === "string" && file.text.length ? file.text.split(/\r?\n/).length : 1;
    const endLine = Number.isSafeInteger(file.endLine) && file.endLine >= startLine
      ? file.endLine
      : startLine + lineCount - 1;
    files.push({ path, startLine, endLine, partial: Boolean(file.partial) });
  }
  return files;
}

async function modelAnswer(choice, source, question, context, state, pool, address, requestSignal, mode = "audit", env = {}) {
  const { aiResults, aiPending, pausedModels, providerLimits } = state;
  const { provider, model, task, id, code } = choice;
  const activeMode = resolveAnalysisMode(mode);
  if (provider === "CLODEX" && !model.endsWith(":free")) return json({ error: "Доступны только бесплатные модели." }, 403);
  const [base, key] = source;
  const quick = id === "flash" || id === "clodex-glm";
  if (context.readme != null && typeof context.readme !== "string") return json({ error: "Неверный формат README." }, 400);
  const compact = { readme: (context.readme ?? "").slice(0, quick ? 800 : 2200) };
  for (const field of ["repo", "commit", "description", "languages", "stars", "forks", "license", "branch", "score", "contributorsInSampleUpTo100", "ci", "hasTests", "archived", "issuesEnabled", "issues", "pullRequests", "lastCommit", "files", "snippets"]) {
    if (Object.hasOwn(context, field)) compact[field] = context[field];
  }
  if (Array.isArray(context.conversation)) {
    compact.conversation = context.conversation.slice(-3)
      .filter(pair => typeof pair?.question === "string" && typeof pair?.answer === "string")
      .map(pair => ({ question: pair.question.slice(0, 600), answer: pair.answer.slice(0, 900) }));
  }
  if (Array.isArray(context.score?.breakdown)) {
    const { total, preliminary, breakdown } = context.score;
    delete compact.score;
    compact.healthScoreOutOf100 = total;
    compact.preliminary = preliminary;
    compact.facts = breakdown.filter(row => Array.isArray(row) && row[0] !== "Участники")
      .map(([label, , , description]) => ({ label, description }));
  }
  if (!code) { delete compact.files; delete compact.snippets; }
  if (code && Array.isArray(compact.snippets)) compact.snippets = maskEnvReferences(compact.snippets);

  const secretSection = findSecretSection(question, compact);
  if (secretSection) {
    return json({ error: `Обнаружен возможный секрет в ${secretSection}. Запрос к ИИ не отправлен.` }, 400);
  }
  const trimmedQuestion = question.trim();
  const defaultQuestion = activeMode === "audit" ? task : ANALYSIS_MODES[activeMode].task;
  const effectiveQuestion = trimmedQuestion || defaultQuestion;
  const serialized = serializeSafePayload({ context: compact, question: effectiveQuestion });
  if (serialized.error) return json({ error: serialized.error }, 400);
  if (new TextEncoder().encode(serialized.text).length > 26000) return json({ error: "Слишком большой контекст." }, 413);

  // Narrow and compact the context only after every input field has passed the secret scan.
  const { evidence } = narrowEvidenceContext(question, compact, serialized.text);
  if (compact.conversation?.length && !/readme|документ|установк|лиценз/i.test(question)) {
    delete compact.readme;
  }
  if (evidence.length === 0 && trimmedQuestion && Array.isArray(compact.snippets)) {
    const matched = compact.snippets.filter(f => typeof f?.path === "string" && f.path && trimmedQuestion.includes(f.path));
    if (matched.length > 0 && matched.length < compact.snippets.length) {
      delete compact.snippets;
      compact.snippets = matched;
    }
  }
  if (Array.isArray(compact.snippets)) {
    compact.snippets = compact.snippets.map(file =>
      typeof file?.text === "string"
        ? { ...file, text: file.text.replace(/[ \t]+(\r?)(?=\n|$)/g, "$1") }
        : file
    );
  }
  for (const [k, v] of Object.entries(compact)) {
    if (
      v === null ||
      v === undefined ||
      v === "" ||
      (Array.isArray(v) && v.length === 0) ||
      (typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0)
    ) {
      delete compact[k];
    }
  }

  const analyzedFiles = sanitizeAnalyzedFiles(compact.snippets);
  const exact = evidence.length > 0;
  const isFollowUp = Array.isArray(compact.conversation) && compact.conversation.length > 0;
  const maxTokens = exact
    ? 260
    : isFollowUp
      ? (provider === "CLODEX" ? 800 : 900)
      : trimmedQuestion.length > 0 && trimmedQuestion.length <= 160
        ? (provider === "CLODEX" ? 950 : 1100)
        : (provider === "CLODEX" ? 1200 : 1350);

  let input;
  if (exact) {
    input = JSON.stringify({ context: compact, evidenceRefs: evidence.map(row => row.ref), question: trimmedQuestion });
    if (new TextEncoder().encode(input).length > 26000) {
      input = JSON.stringify({ context: compact, question: trimmedQuestion });
    }
  } else {
    input = JSON.stringify({ context: compact, question: effectiveQuestion });
  }

  const systemPrompt = reviewPrompt(id, exact, activeMode);
  const normalizedQuestion = trimmedQuestion.replace(/\s+/g, " ").toLowerCase();
  const cachePayload = exact
    ? { context: compact, evidenceRefs: evidence.map(row => row.ref), question: normalizedQuestion }
    : { context: compact, question: normalizedQuestion || defaultQuestion };
  const digestBytes = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode([id, provider, model, activeMode, exact ? "1" : "0", JSON.stringify(cachePayload)].join("\n"))
    )
  );
  const fingerprint = btoa(String.fromCharCode(...digestBytes));
  const fingerprintHex = Array.from(digestBytes, b => b.toString(16).padStart(2, "0")).join("");
  const sharedCacheKey = AI_SHARED_CACHE_PREFIX + fingerprintHex;

  const now = Date.now();
  for (const [k, v] of aiResults) if (v.until <= now) aiResults.delete(k);
  const hit = aiResults.get(fingerprint);
  if (hit && hit.until > now) {
    aiResults.delete(fingerprint);
    aiResults.set(fingerprint, hit);
    return json({
      answer: hit.answer,
      cached: true,
      ...(hit.analyzedFiles?.length ? { analyzedFiles: hit.analyzedFiles } : {}),
    });
  }

  if (aiPending.has(fingerprint)) {
    return finishModel(await joinPending(aiPending.get(fingerprint), requestSignal));
  }

  const hasSharedCache = Boolean(env?.__aiCacheClient || pool?.cacheClient || env?.QUOTA_URL);
  if (hasSharedCache) {
    const sharedHit = await readSharedCache(env, pool, sharedCacheKey);
    if (sharedHit) {
      setLocalCache(aiResults, fingerprint, sharedHit.answer, sharedHit.analyzedFiles);
      return json({
        answer: sharedHit.answer,
        cached: true,
        ...(sharedHit.analyzedFiles?.length ? { analyzedFiles: sharedHit.analyzedFiles } : {}),
      });
    }
    if (aiPending.has(fingerprint)) {
      return finishModel(await joinPending(aiPending.get(fingerprint), requestSignal));
    }
  }

  if (provider === "CLODEX" && state.clodexActive >= 2) return busy(3);
  if (aiPending.size >= 12) return busy(5);
  if (pausedModels.get(id) > Date.now()) return busy(Math.ceil((pausedModels.get(id) - Date.now()) / 1000));

  const controller = new AbortController();
  const call = async () => {
    let ticket;
    if (pool) {
      const bytes = new TextEncoder().encode(input + systemPrompt).length;
      try { ticket = await pool.reserve(address, id, bytes, maxTokens); }
      catch { return { status: 503, error: "Счётчик квоты недоступен. Запрос модели не отправлен." }; }
      if (ticket.retry) {
        return {
          status: 429,
          retry: ticket.retry,
          ...(ticket.reason ? { reason: ticket.reason } : {}),
          error: `Достигнут лимит бесплатных запросов. Повторите через ${ticket.retry} с. или подключите личный ключ.`,
        };
      }
      if (controller.signal.aborted) {
        await ticket.record({ prompt_tokens: 0, completion_tokens: 0 });
        return { status: 499, error: "Запрос отменён." };
      }
    }
    const retry = providerLimits[provider]();
    if (retry) {
      await ticket?.record({ prompt_tokens: 0, completion_tokens: 0 });
      const wait = Math.max(1, Number(retry) || 1);
      return { status: 429, retry: wait, error: `Слишком много запросов. Повторите через ${wait} с.` };
    }
    const timeoutSignal = AbortSignal.timeout(45000);
    const signal = AbortSignal.any([controller.signal, timeoutSignal]);
    try {
      const response = await fetch(base + "/chat/completions", {
        method: "POST",
        redirect: "error",
        signal,
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          temperature: 0.1,
          ...(provider === "Cloudflare" ? { chat_template_kwargs: { enable_thinking: false } } : {}),
          ...(id === "deep" ? { reasoning_effort: "low" } : {}),
          ...(id === "architecture" ? { reasoning_effort: "low", reasoning_format: "hidden" } : {}),
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: input },
          ],
        }),
      });
      const remaining = response.headers.get("x-ratelimit-remaining-requests") ?? response.headers.get("x-ratelimit-remaining");
      if (/^[0-9]{1,12}$/.test(remaining)) state.remaining[provider] = Number(remaining);
      else delete state.remaining[provider];
      if ([400, 401, 402, 403, 404, 413, 422, 429].includes(response.status)) await ticket?.record({ prompt_tokens: 0, completion_tokens: 0 });
      if ([401, 403, 404].includes(response.status)) {
        await response.body?.cancel();
        pausedModels.set(id, Date.now() + 60000);
        return { status: response.status, error: response.status === 404 ? "Модель недоступна." : "Проверьте ключ и права доступа к модели." };
      }
      if (!response.ok) {
        const failure = await readLimited(response, 16384).then(bytes => bytes ? JSON.parse(new TextDecoder().decode(bytes)) : {}).catch(() => ({}));
        console.warn("AI upstream", id, response.status, Number(failure?.errors?.[0]?.code ?? failure?.error?.code));
        if ([402, 429].includes(response.status)) {
          const message = String(failure?.error?.message ?? "");
          const cause = /credit|key limit|budget|balance/i.test(message) ? "budget" :
            /verif|captcha/i.test(message) ? "verification" :
            /upstream|overload|capacity/i.test(message) ? "capacity" :
            /free|per.day/i.test(message) ? "free-quota" : "rate";
          console.warn("AI limit", id, cause);
          const seconds = parseRetryAfter(response.headers.get("Retry-After"), 60);
          pausedModels.set(id, Date.now() + seconds * 1000);
          const errorByCause = {
            budget: `Исчерпан лимит ключа провайдера. Повторите через ${seconds} с. или проверьте баланс.`,
            verification: `Провайдер запросил проверку аккаунта. Повторите через ${seconds} с.`,
            capacity: `Модель перегружена — смените её или повторите через ${seconds} с.`,
            "free-quota": `Дневной лимит бесплатных запросов исчерпан. Повторите через ${seconds} с. или подключите личный ключ.`,
            rate: `Провайдер временно ограничил запросы. Повторите через ${seconds} с.`,
          };
          return { status: 429, retry: seconds, cause, error: errorByCause[cause] };
        }
        throw new Error();
      }
      const result = JSON.parse(new TextDecoder().decode(await readLimited(response, 256 * 1024)));
      const item = result.choices?.[0];
      const answer = checkEvidence(finalText(item?.message?.content), evidence);
      const usage = result.usage;
      const hasUsage = Number.isSafeInteger(usage?.prompt_tokens) && usage.prompt_tokens >= 0 && usage.prompt_tokens < 1000000 &&
        Number.isSafeInteger(usage?.completion_tokens) && usage.completion_tokens >= 0 && usage.completion_tokens < 1000000;
      if (hasUsage) {
        await ticket?.record(usage);
      } else if (answer) {
        await ticket?.record({
          prompt_tokens: Math.ceil((input.length + systemPrompt.length) / 3.5),
          completion_tokens: Math.ceil(answer.length / 3),
        });
      }
      if (answer && hasSecret(answer)) return { status: 502, error: "Ответ скрыт, так как может содержать секрет." };
      if (!answer) {
        console.warn("AI empty", id);
        throw new Error();
      }
      if (item.finish_reason === "length") {
        return {
          answer: answer + "\n\nОтвет сокращён по лимиту модели. Уточните вопрос или укажите конкретный файл.",
          remaining: state.remaining[provider],
          ...(analyzedFiles.length ? { analyzedFiles } : {}),
        };
      }
      setLocalCache(aiResults, fingerprint, answer, analyzedFiles);
      if (hasSharedCache) {
        await writeSharedCache(env, pool, sharedCacheKey, { answer, analyzedFiles });
      }
      return {
        answer,
        remaining: state.remaining[provider],
        ...(analyzedFiles.length ? { analyzedFiles } : {}),
      };
    } catch {
      if (controller.signal.aborted) return { status: 499, error: "Запрос отменён." };
      return timeoutSignal.aborted
        ? { status: 504, error: "Модель не успела ответить. Выберите другую модель." }
        : { status: 502, error: "Провайдер не вернул ответ. Попробуйте другую модель." };
    }
  };
  if (provider === "CLODEX") state.clodexActive++;
  const promise = call().finally(() => {
    aiPending.delete(fingerprint);
    if (provider === "CLODEX") state.clodexActive--;
  });
  const entry = { promise, controller, waiters: 0 };
  aiPending.set(fingerprint, entry);
  return finishModel(await joinPending(entry, requestSignal));
}

async function handleAi(request, env, address) {
  const sources = providers(env);
  const state = stateFor(env);
  const { pausedModels } = state;
  const available = MODELS.filter(m => sources[m.provider] && !(pausedModels.get(m.id) > Date.now()));
  if (Object.keys(sources).length) {
    if (request.method === "GET") {
      return json({
        enabled: !!available.length,
        remaining: state.remaining,
        paused: MODELS.filter(m => sources[m.provider] && pausedModels.get(m.id) > Date.now()).map(m => ({ label: m.label, until: pausedModels.get(m.id) })),
        models: available.map(({ id, label, provider, code }) => ({ id, label, provider, code })),
      });
    }
    if (request.method !== "POST") return json({ error: "Метод не поддерживается." }, 405, { Allow: "GET, POST" });
    const payload = await readJson(request);
    if (payload.error) return json({ error: payload.error }, payload.status);
    const { model, context, question = "", mode } = payload.data ?? {};
    const choice = MODELS.find(m => m.id === model && sources[m.provider]);
    if (!choice || typeof question !== "string" || question.length > 600 || context?.privateMode !== false ||
        typeof context.repo !== "string" || !/^[\w.-]{1,39}\/[\w.-]{1,100}$/.test(context.repo)) {
      return json({ error: "Выберите доступную модель и публичный проект." }, 400);
    }
    return modelAnswer(choice, sources[choice.provider], question, context, state, choice.provider === "Cloudflare" ? env.freePool : null, address, request.signal, mode, env);
  }
  const config = aiConfig(env);
  if (request.method === "GET") return json({ enabled: Boolean(config) });
  if (request.method !== "POST") return json({ error: "Метод не поддерживается." }, 405, { Allow: "GET, POST" });
  if (!config) return json({ error: "Модель пока не подключена." }, 503);

  const payload = await readJson(request);
  if (payload.error) return json({ error: payload.error }, payload.status);
  const { accessCode, question, context } = payload.data ?? {};
  if (typeof accessCode !== "string" || accessCode.length > 256 || !await equalSecret(accessCode, config.accessCode)) {
    return json({ error: "Неверный код доступа к ИИ." }, 403);
  }
  if (context?.privateMode === true) {
    return json({ error: "Приватные репозитории не отправляются во внешний ИИ." }, 400);
  }
  if (typeof question !== "string" || question.length > 600 ||
      typeof context?.repo !== "string" || !/^[\w.-]{1,39}\/[\w.-]{1,100}$/.test(context.repo)) {
    return json({ error: "Укажите репозиторий и вопрос длиной до 600 символов." }, 400);
  }
  if (context.readme != null && typeof context.readme !== "string") {
    return json({ error: "Неверный формат README." }, 400);
  }
  const compact = {};
  for (const field of ["repo", "commit", "description", "languages", "stars", "forks", "license", "branch", "score", "contributorsInSampleUpTo100", "ci", "hasTests", "archived", "issuesEnabled", "issues", "pullRequests", "lastCommit"]) {
    if (Object.hasOwn(context, field)) compact[field] = context[field];
  }
  if (typeof context.readme === "string") compact.readme = context.readme.slice(0, 4000);
  const secretSection = findSecretSection(question, compact);
  if (secretSection) {
    return json({ error: `Обнаружен возможный секрет в ${secretSection}. Запрос к ИИ не отправлен.` }, 400);
  }
  const serialized = serializeSafePayload({
    question: question.trim() || "Кратко оцени состояние проекта и предложи три ближайших улучшения.",
    context: compact,
  });
  if (serialized.error) return json({ error: serialized.error }, 400);

  if (activeAi >= 2) return busy(5);
  const retry = aiBudget();
  if (retry) return busy(retry);
  activeAi++;
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(24_000)]);
  try {
    const upstream = await fetch(config.endpoint, {
      method: "POST",
      headers: { Authorization: "Bearer " + config.apiKey, "Content-Type": "application/json" },
      redirect: "error",
      signal,
      body: JSON.stringify({
        model: config.model,
        max_tokens: 1200,
        messages: [
          { role: "system", content: LEGACY_SYSTEM_PROMPT },
          { role: "user", content: serialized.text },
        ],
      }),
    });
    if (!upstream.ok) await upstream.body?.cancel();
    if (upstream.status === 402 || upstream.status === 429) {
      return busy(parseRetryAfter(upstream.headers.get("retry-after"), 60));
    }
    if (!upstream.ok) throw new Error("Provider rejected the request");
    const completion = JSON.parse(new TextDecoder().decode(await readLimited(upstream, 256 * 1024)));
    const answer = finalText(completion.choices?.[0]?.message?.content);
    if (answer && hasSecret(answer)) return json({ error: "Ответ скрыт, так как может содержать секрет." }, 502);
    if (typeof answer !== "string" || !answer.trim()) throw new Error("Provider returned no text");
    return json({ answer: answer.trim().slice(0, 10000) });
  } catch {
    return signal.aborted
      ? json({ error: "Модель не ответила вовремя. Повторите запрос." }, 504)
      : json({ error: "Модель не смогла ответить. Проверьте конфигурацию провайдера." }, 502);
  } finally {
    activeAi--;
  }
}

export default {
  async fetch(request, env = {}, address = "") {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/api/ai") return handleAi(request, env, address);
    if (path === "/api/health") {
      if (request.method === "GET") return json({ status: "ok" });
      if (request.method === "HEAD") return new Response(null, { headers: { ...HEADERS, "Cache-Control": "no-store" } });
      return json({ error: "Метод не поддерживается." }, 405, { Allow: "GET, HEAD" });
    }
    if (path.startsWith("/api/github/")) return json({ error: "Общий доступ к GitHub отключён. Обновите страницу." }, 410);

    if (request.method !== "GET" && request.method !== "HEAD") {
      return json({ error: "Метод не поддерживается." }, 405, { Allow: "GET, HEAD" });
    }
    const asset = Object.hasOwn(assets, path) ? assets[path] : null;
    if (!asset) return json({ error: "Страница не найдена." }, 404);
    const [contentType, content, base64] = asset;
    const body = request.method === "HEAD" ? null : base64 ? Uint8Array.from(atob(content), c => c.charCodeAt(0)) : content;
    return new Response(body, {
      headers: { ...HEADERS, "Content-Type": contentType, "Cache-Control": "public, max-age=0, must-revalidate" },
    });
  },
};
