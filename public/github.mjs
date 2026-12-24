const API = "https://api.github.com";
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9_.-]{1,100}$/;

export function parseTarget(value) {
  const input = String(value ?? "").trim();
  let path = input;
  if (/^@[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(input)) {
    path = input.slice(1);
  } else if (/^git@github\.com:/i.test(input)) {
    path = input.slice("git@github.com:".length);
  } else if (/^(?:https?:\/\/|(?:www\.)?github\.com\/)/i.test(input)) {
    let url;
    try {
      url = new URL(input.includes("://") ? input : "https://" + input);
    } catch {
      throw new Error("Укажите ссылку на github.com.");
    }
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
        url.port || !["github.com", "www.github.com"].includes(url.hostname)) {
      throw new Error("Укажите ссылку на github.com.");
    }
    path = url.pathname;
  }
  const [owner, name, ...rest] = path.replace(/^\/+|\/+$/g, "").split("/");
  if (!OWNER.test(owner) || rest.length || (name !== undefined &&
      (!REPO.test(name) || name === "." || name === ".." || ["",".",".."].includes(name.replace(/\.git$/i, ""))))) {
    throw new Error("Укажите имя в формате владелец/репозиторий или ссылку на репозиторий GitHub.");
  }
  return { owner, repo: name?.replace(/\.git$/i, "") };
}

class GitHubError extends Error {
  constructor(response) {
    const status = response.status;
    super(status === 404 ? "GitHub не нашёл публичный репозиторий или профиль."
      : status === 429 || (status === 403 && response.headers.get("x-ratelimit-remaining") === "0")
        ? "Лимит GitHub API исчерпан. Попробуйте позже."
        : "GitHub не смог обработать запрос. Попробуйте позже.");
    this.status = status;
    this.rateLimited = status === 429 || (status === 403 && response.headers.get("x-ratelimit-remaining") === "0");
  }
}

function githubSignal(parent, ms) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    const timer = AbortSignal.timeout(ms);
    if (!parent) return { signal: timer, timedOut: () => timer.aborted, cleanup() {} };
    if (typeof AbortSignal.any === "function") {
      return { signal: AbortSignal.any([parent, timer]), timedOut: () => timer.aborted && !parent.aborted, cleanup() {} };
    }
  }
  const controller = new AbortController();
  let didTimeout = false;
  const onAbort = () => controller.abort(parent?.reason);
  if (parent) {
    if (parent.aborted) controller.abort(parent.reason);
    else parent.addEventListener("abort", onAbort, { once: true });
  }
  const timerId = setTimeout(() => {
    didTimeout = true;
    controller.abort(new DOMException("Timeout", "TimeoutError"));
  }, ms);
  return {
    signal: controller.signal,
    timedOut: () => didTimeout && !parent?.aborted,
    cleanup() {
      clearTimeout(timerId);
      parent?.removeEventListener?.("abort", onAbort);
    },
  };
}

function waitDelay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => { clearTimeout(id); reject(signal.reason); };
    const id = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

const gh_CACHE_MAX = 200;
const gh_BLOB_CACHE_MAX = 128;
const gh_TTL_MS = 90_000;
const gh_BLOB_TTL_MS = 300_000;
const gh_BLOB_RE = /^\/repos\/[^/]+\/[^/]+\/git\/blobs\/([0-9a-f]{40})$/i;

const gh_cache = new Map();
const gh_blobCache = new Map();
const gh_inflight = new Map();
let gh_lastFetchRef = null;
let gh_guestRemaining = null;

export function clearGithubCache() {
  gh_cache.clear();
  gh_blobCache.clear();
  gh_inflight.clear();
  gh_guestRemaining = null;
}

function gh_syncFetchRef() {
  if (globalThis.fetch !== gh_lastFetchRef) {
    gh_lastFetchRef = globalThis.fetch;
    clearGithubCache();
  }
}

function gh_lruGet(map, key) {
  const entry = map.get(key);
  if (!entry) return undefined;
  map.delete(key);
  map.set(key, entry);
  return entry;
}

function gh_lruSet(map, key, value, max) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    map.delete(map.keys().next().value);
  }
}

function gh_noteGuestRateLimit(path, response) {
  if (path.startsWith("/search/") || response.headers.get("x-ratelimit-resource") === "search") return;
  const raw = response.headers.get("x-ratelimit-remaining");
  if (raw === null || raw === "") return;
  const remaining = Number(raw);
  if (Number.isInteger(remaining) && remaining >= 0) gh_guestRemaining = remaining;
}

function gh_canCacheResponse(response, isBlob) {
  const cc = response.headers.get("cache-control") ?? "";
  if (/\bno-store\b/i.test(cc)) return false;
  if (isBlob) return true;
  return Boolean(
    (response.url && response.url.startsWith(API + "/")) ||
    response.headers.get("etag") ||
    response.headers.get("last-modified") ||
    response.headers.get("x-ratelimit-remaining") !== null ||
    response.headers.get("x-ratelimit-limit") !== null ||
    response.headers.get("x-github-request-id") ||
    cc
  );
}

function gh_raceAbort(promise, signal, onAbort) {
  if (!signal) return promise;
  if (signal.aborted) {
    onAbort?.();
    return Promise.reject(signal.reason);
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const handleAbort = () => {
      if (settled) return;
      settled = true;
      onAbort?.();
      reject(signal.reason);
    };
    signal.addEventListener("abort", handleAbort, { once: true });
    promise.then(
      value => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", handleAbort);
        resolve(value);
      },
      error => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", handleAbort);
        reject(error);
      },
    );
  });
}

function gh_releaseInflight(entry, signal) {
  entry.waiters = Math.max(0, entry.waiters - 1);
  if (entry.waiters === 0) entry.controller.abort(signal?.reason);
}

async function gh_fetchRaw(path, signal, token, retries, staleEntry) {
  const headers = { Accept: "application/vnd.github+json" };
  if (token) headers.Authorization = "Bearer " + token;
  else if (staleEntry?.etag) headers["If-None-Match"] = staleEntry.etag;
  let response;
  let lastTimedOut = false;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await waitDelay(350 * attempt, signal);
    const guard = githubSignal(signal, 10000);
    response = undefined;
    lastTimedOut = false;
    try {
      response = await fetch(API + path, {
        headers,
        credentials: "omit", referrerPolicy: "no-referrer",
        redirect: token ? "error" : "follow", cache: "no-store",
        signal: guard.signal,
      });
    } catch (error) {
      if (signal?.aborted) { guard.cleanup(); throw error; }
      lastTimedOut = guard.timedOut() || error?.name === "TimeoutError";
    } finally {
      guard.cleanup();
    }
    if (response) {
      if (!token && response.url && !response.url.startsWith(API + "/")) {
        throw new Error("Не удалось связаться с GitHub.");
      }
      if (!token && attempt < retries && [502, 503, 504].includes(response.status)) continue;
      break;
    }
  }

  if (!response) {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      throw new Error("Нет подключения к интернету. Проверьте сеть и повторите попытку.");
    }
    if (lastTimedOut) {
      throw new Error("GitHub не ответил вовремя (таймаут соединения). Повторите попытку или проверьте сеть/VPN.");
    }
    throw new Error("Не удалось связаться с GitHub (api.github.com). Возможно, соединение сброшено сетью, VPN или расширением браузера — попробуйте повторить запрос.");
  }
  if (!token && response.status === 304 && staleEntry) {
    return { response, result: { body: staleEntry.body, link: staleEntry.link }, notModified: true };
  }
  if (!response.ok) throw new GitHubError(response);
  if (response.status === 204) return { response, result: { body: [], link: "" }, notModified: false };
  const link = response.headers.get("link") ?? "";
  // Limit decompressed bytes, even if the upstream does not send Content-Length.
  if (response.body?.pipeThrough && typeof TransformStream === "function") {
    let bytes = 0;
    const stream = response.body.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > 5 * 1024 * 1024) throw new Error("Слишком большой ответ GitHub.");
        controller.enqueue(chunk);
      },
    }));
    return { response, result: { body: await new Response(stream).json(), link }, notModified: false };
  }
  const text = await response.text();
  if (new TextEncoder().encode(text).length > 5 * 1024 * 1024) throw new Error("Слишком большой ответ GitHub.");
  return { response, result: { body: JSON.parse(text), link }, notModified: false };
}

async function github(path, signal, token, retries = token ? 0 : 2) {
  if (token) {
    const { result } = await gh_fetchRaw(path, signal, token, retries, null);
    return result;
  }
  gh_syncFetchRef();
  if (signal?.aborted) throw signal.reason;

  const fetchRef = globalThis.fetch;
  const blobMatch = gh_BLOB_RE.exec(path);
  const blobKey = blobMatch ? blobMatch[1].toLowerCase() : null;
  const cacheMap = blobKey ? gh_blobCache : gh_cache;
  const cacheKey = blobKey ?? path;
  const cacheMax = blobKey ? gh_BLOB_CACHE_MAX : gh_CACHE_MAX;
  const ttlMs = blobKey ? gh_BLOB_TTL_MS : gh_TTL_MS;

  const cached = gh_lruGet(cacheMap, cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { body: cached.body, link: cached.link };
  }

  const existing = gh_inflight.get(cacheKey);
  if (existing) {
    existing.waiters += 1;
    return gh_raceAbort(existing.promise, signal, () => gh_releaseInflight(existing, signal));
  }

  const controller = new AbortController();
  const entry = { controller, waiters: 1, promise: null };
  entry.promise = (async () => {
    try {
      const { response, result, notModified } = await gh_fetchRaw(path, controller.signal, undefined, retries, cached);
      if (globalThis.fetch === fetchRef && gh_lastFetchRef === fetchRef) {
        gh_noteGuestRateLimit(path, response);
        if (notModified && cached) {
          gh_lruSet(cacheMap, cacheKey, {
            body: cached.body,
            link: cached.link,
            etag: response.headers.get("etag") || cached.etag,
            expiresAt: Date.now() + ttlMs,
          }, cacheMax);
        } else if (gh_canCacheResponse(response, Boolean(blobKey))) {
          gh_lruSet(cacheMap, cacheKey, {
            body: result.body,
            link: result.link,
            etag: response.headers.get("etag") || null,
            expiresAt: Date.now() + ttlMs,
          }, cacheMax);
        }
      }
      return result;
    } catch (error) {
      if (error?.status === 404 && globalThis.fetch === fetchRef && gh_lastFetchRef === fetchRef) {
        cacheMap.delete(cacheKey);
      }
      throw error;
    }
  })().finally(() => {
    if (gh_inflight.get(cacheKey) === entry) gh_inflight.delete(cacheKey);
  });
  entry.promise.catch(() => {});
  gh_inflight.set(cacheKey, entry);
  return gh_raceAbort(entry.promise, signal, () => gh_releaseInflight(entry, signal));
}

export async function listRepos(owner, page, signal, token) {
  const { body, link } = await github("/users/" + owner + "/repos?sort=pushed&per_page=30&page=" + page, signal, token);
  return { repositories: body.filter(repo => !token || (repo.private === false && repo.visibility === "public")).map(repo => repo.full_name), hasNext: link.includes('rel="next"') };
}

function decodeReadme(contents) {
  if (typeof contents?.content !== "string" || contents.encoding !== "base64") return "";
  try {
    const base64 = contents.content.replace(/\s/g, "");
    const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return "";
  }
}

// A mention is evidence of a reference only. Keep it independent of Health Score.
// Match complete words, including Russian case endings, without stemming unrelated words.
const hardNoun = "(?:а|у|ом|е|ы|и|ов|ам|ами|ах)?";
const kaNoun = "(?:ка|ки|ке|ку|кой|кою|ок|кам|ками|ках)";
const adjective = "(?:ый|ий|ая|ое|ые|ого|ой|ому|ую|ым|ою|ом|ых|ыми)";
const aiPatterns = [
  /ии|ai|llms?|ллм|artificial intelligence|neural networks?|large language models?/,
  /искусственн[а-яё]+[\s-]+интеллект(?:а|у|ом|е|ы|ов|ам|ами|ах)?/,
  /(?:нейро|нейронн[а-яё]+[\s-]+)сет(?:ь|и|ью|ей|ям|ями|ях)/,
  "нейросетев" + adjective,
  "(?:нейрон|нейросет|нейрош|(?:ии|айи|гпт|джипити|чатгпт|жпт|gpt|chatgpt)[- ]?ш)" + kaNoun,
  /нейр[оу]х(?:а|и|е|у|ой|ою|ам|ами|ах)?|нейро(?:сет|н)оч(?:ка|ки|ке|ку|кой|кою|ек|кам|ками|ках)/,
  "(?:нейрослоп|нейропомощник|нейроассистент|нейробот|нейрогенератор|нейрокодер|нейропромпт|нейрокодинг|ии[- ]?слоп|вайб[- ]?кодинг|вайб[- ]?к[оа]дер|вайб[- ]?код)" + hardNoun,
  /(?:за|на|по|с|про)?вайб[- ]?код(?:ить|ил[аио]?|им|ишь|ит|ят|ю|ил[аио]?сь|ишься|ь|ьте|ено|ен[аы]?|енн[а-яё]+)|vibe[- ]?cod(?:e|ing|er|ed)|ai[- ]?slop/,
  /(?:(?:чат|chat|яндекс|yandex)[ .-]?)?(?:гпт|джи[ .-]?пи[ .-]?ти|жпт|жипити|гепете|gpt)(?:[- ]?[0-9][a-zа-я0-9]*(?:\.[0-9]+)*)?/,
  "(?:чат[- ]?(?:гпт|джипити|жпт|gpt)|яндекс[- ]?(?:гпт|gpt)|жпт|жипити|чатик[- ]?гпт|антропик|шедеврум|кодекс[- ]?бот)" + hardNoun,
  /джипитиха|джипитихой|джипитишн(?:ый|ая|ое|ые)|чатгптшн(?:ый|ая|ое|ые)|гпт[- ]?чат(?:а|у|ом|е)?/,
  /опен[ -]?(?:аи|ай|эй[ -]?ай)|open[- ]?ai|anthropic|антропик|джемини|гемини|джеминай|джимини|джемени|джиминай|антигравити|gemini(?:[ -]?cli)?/,
  "(?:клод[ -]?код|клауд[ -]?код|клод|клауд|ко[- ]?(?:пайлот|пилот)|копайлэт|гига[- ]?чат|грок|дип[- ]?с[ие]к|дип[- ]?сикер|квен|куэн|кувен|кьюэн|кьювен|квэн|в(?:и|ай)ндс[её]рф|код[- ]?рэббит|код[- ]?реббит|табнайн)" + hardNoun,
  /перплексит[иы]|перплекси|мидд?ж[оё]рни|мидж[оеё]рней|миджорн[ие]й|стейбл[ -]?дифф?ьюж[еэ]н(?:а|у|ом|е)?|далл[ -]?и|далл[ -]?е|суно|ол+ам(?:а|ы|е|у|ой|ою)|шедеврум(?:а|у|ом|е)?/,
  /(?:больш|генеративн)[а-яё]+[ -]+языков[а-яё]+[ -]+модел(?:ь|и|ью|ей|ям|ями|ях)|(?:нейро|ллм[- ]?)модел(?:ь|и|ью|ей|ям|ями|ях)/,
  /алис(?:а|у|ой|е|ы)[ -]от яндекса|яндекс[ -]алис(?:а|у|ой|е|ы)|(?:сбер|модель)[ -]кандинск(?:ий|ого|ому|им|ом)/,
  /(?:яндекс[ -]?)?алис(?:а|у|ой|е|ы)[ -]?(?:про|ai|ии)|(?:сбер[ -]?)?кандинск(?:ий|ого|ому|им|ом)[ -]?(?:ai|ии|[23]\.\d+)/,
  /codex|copilot|claude(?:[ -]?code)?|deepseek|grok[0-9]*|giga[- ]?chat|qwen[0-9]*|ollama|llama[0-9]*|mistral[ -]?ai|perplexity|midjourney|stable diffusion|coderabbit(?:ai)?|tabnine|aider|hugging[ -]?face|windsurf|suno|dall[- ]?e|google antigravity|githubcopilot/,
  /(?:cursor|курсор|кодекс|devin|девин)[ .-](?:ai|ии|agent|агент|bot|бот|cli|ide)|(?:cursor|devin|jules)(?=\[bot\])/,
  // Ambiguous names need context, e.g. «курсор мыши» and «Гражданский кодекс».
  "(?:openai|опенай|редактор|ассистент|агент|модель|ide|бот|чат|через|с помощью|написано в|создано в)[ -]+(?:курсор|керсор|кодекс|девин|мистраль|cursor|antigravity)" + hardNoun,
  /(?:с помощью|через|модель|бот|чат|генерация в|ответ от) (?:мистрал(?:ем|е|я|ью|ь)|алис(?:а|у|ой|е|ы)|кандинск(?:ий|им|ом|ого)|лам(?:а|ой|е|ы|у)|соннет(?:а|ом|е)?|опус(?:а|ом|е)?|хайку)/,
  /(?:написан[аоы]?|сделан[аоы]?|создан[аоы]?|сгенерирован[аоы]?|разработан[аоы]?|кодил[аи]?|(?:на)?писал[аи]?)[ -]+(?:(?:в|с|при помощи|с помощью) )?(?:курсор(?:ом|е|а)?|кодекс(?:ом|е|а)?|алис(?:ой|е|ы)|мистрал(?:ем|е|я|ью)|кандинск(?:им|ом|ого)|лам(?:ой|е|ы)|cursor)/,
  /(?:нейросеточн|нейроночн|иишн|гптшн|вайбкодерск)(?:ый|ий|ая|ое|ие|ые|ого|ой|ому|ую|ым|им|ою|ом|ых|их|ыми|ими)/,
  /(?:гпт|джипити|chatgpt|gpt|клод|claude|дипсик|deepseek|копилот|copilot|codex)[- ]?(?:шк(?:а|и|е|у|ой)|шн(?:ый|ая|ое|ые)|бот|агент|ом|а|у|е)/,
];
const aiTerms = new RegExp(
  "(?<![\\p{L}\\p{N}])(?:" + aiPatterns.map(p => typeof p === "string" ? p : p.source).join("|") +
  ")(?![\\p{L}\\p{N}])", "iu"
);
// AI coding agents are identified by stable account, bot and e-mail identities.
// A human-looking name alone («Claude Dupont», «Devin», «Jules») is never treated as an agent.
const NOREPLY = String.raw`@users\.noreply\.github\.com$`;
const AI_AGENTS = [
  { id: "claude", label: "Claude", vendor: "Anthropic", login: "claude",
    avatar: "https://avatars.githubusercontent.com/u/81847?v=4", profile: "https://github.com/claude",
    logins: /^(?:claude|claude\[bot\]|claude-code\[bot\]|anthropic-claude\[bot\])$/i,
    emails: new RegExp(String.raw`^(?:noreply|claude)@anthropic\.com$|^\d+\+claude(?:\[bot\])?` + NOREPLY, "i"),
    names: /^claude[ -](?:code|opus|sonnet|haiku|fable|instant|\d)/i,
    marker: /generated with \[?claude code|claude\.(?:ai|com)\/(?:code|claude-code)/i },
  { id: "copilot", label: "GitHub Copilot", vendor: "GitHub",
    logins: /^(?:copilot|copilot\[bot\]|copilot-swe-agent\[bot\]|github-copilot\[bot\]|copilot-pull-request-reviewer\[bot\])$/i,
    emails: new RegExp(String.raw`^\d+\+(?:copilot|copilot-swe-agent\[bot\]|github-copilot\[bot\])` + NOREPLY, "i"),
    names: /^(?:github[ -])?copilot(?:[ -](?:app|agent|coding agent|swe agent|chat))?$/i },
  { id: "cursor", label: "Cursor Agent", vendor: "Cursor",
    logins: /^(?:cursor\[bot\]|cursoragent|cursor-agent|cursor-ai\[bot\])$/i,
    emails: new RegExp(String.raw`^(?:cursoragent|cursor-agent)@cursor\.(?:com|sh|so)$|^\d+\+(?:cursor\[bot\]|cursoragent)` + NOREPLY, "i"),
    names: /^cursor[ -](?:agent|ai|bot)$/i },
  { id: "codex", label: "OpenAI Codex", vendor: "OpenAI",
    logins: /^(?:chatgpt-codex-connector\[bot\]|codex\[bot\]|openai-codex\[bot\])$/i,
    emails: new RegExp(String.raw`^(?:noreply|codex)@openai\.com$|^\d+\+(?:chatgpt-codex-connector\[bot\]|codex\[bot\])` + NOREPLY, "i"),
    names: /^(?:openai[ -])?codex(?:[ -](?:cli|agent))?$|^chatgpt(?:[ -]codex)?$/i },
  { id: "devin", label: "Devin", vendor: "Cognition",
    logins: /^devin-ai-integration\[bot\]$/i,
    emails: new RegExp(String.raw`^devin@cognition(?:-labs)?\.ai$|^\d+\+devin-ai-integration\[bot\]` + NOREPLY, "i"),
    names: /^devin[ -]ai$/i },
  { id: "jules", label: "Jules", vendor: "Google",
    logins: /^google-labs-jules\[bot\]$/i,
    emails: new RegExp(String.raw`^jules@google\.com$|^\d+\+google-labs-jules\[bot\]` + NOREPLY, "i"),
    names: /^google[ -]labs[ -]jules$/i },
  { id: "gemini", label: "Gemini", vendor: "Google",
    logins: /^(?:gemini-code-assist\[bot\]|gemini-cli\[bot\]|google-gemini\[bot\])$/i,
    emails: new RegExp(String.raw`^\d+\+gemini-(?:code-assist|cli)\[bot\]` + NOREPLY, "i"),
    names: /^gemini[ -](?:cli|code assist|\d)/i },
  { id: "antigravity", label: "Google Antigravity", vendor: "Google",
    logins: /^antigravity(?:-agent)?\[bot\]$/i, names: /^(?:google[ -])?antigravity(?:[ -]agent)?$/i },
  { id: "aider", label: "Aider", vendor: "Aider", emails: /@aider\.chat$/i, names: /\(aider\)$|^aider(?:[ (/]|$)/i },
  { id: "openhands", label: "OpenHands", vendor: "All Hands AI",
    logins: /^(?:openhands-agent|openhands-ai\[bot\]|all-hands-bot)$/i, emails: /^openhands@all-hands\.dev$/i,
    names: /^openhands(?:[ -]agent)?$/i },
  { id: "amazonq", label: "Amazon Q Developer", vendor: "AWS",
    logins: /^amazon-q-developer\[bot\]$/i, names: /^amazon q(?: developer)?$/i },
  { id: "lovable", label: "Lovable", vendor: "Lovable",
    logins: /^(?:lovable-dev\[bot\]|gpt-engineer-app\[bot\])$/i,
    emails: new RegExp(String.raw`^\d+\+(?:lovable-dev|gpt-engineer-app)\[bot\]` + NOREPLY, "i") },
  { id: "v0", label: "v0", vendor: "Vercel", logins: /^(?:v0\[bot\]|vercel-v0\[bot\])$/i },
  { id: "replit", label: "Replit Agent", vendor: "Replit", logins: /^replit-agent\[bot\]$/i, names: /^replit[ -]agent$/i },
  { id: "windsurf", label: "Windsurf", vendor: "Codeium",
    logins: /^(?:windsurf|codeium)(?:-ai)?\[bot\]$/i, names: /^(?:windsurf|cascade)[ -]agent$/i },
  { id: "sweep", label: "Sweep", vendor: "Sweep AI", logins: /^sweep-ai\[bot\]$/i },
  { id: "coderabbit", label: "CodeRabbit", vendor: "CodeRabbit", logins: /^coderabbitai\[bot\]$/i },
  { id: "sourcery", label: "Sourcery", vendor: "Sourcery", logins: /^sourcery-ai\[bot\]$/i },
  { id: "qodo", label: "Qodo", vendor: "Qodo", logins: /^(?:qodo-merge-pro|codiumai-pr-agent)\[bot\]$/i },
];
// Other bots count only when their account name names an AI role, e.g. «acme-ai[bot]» or «review-gpt[bot]».
const GENERIC_AI_BOT = /(?:^|[-_])(?:ai|gpt|llm|copilot|agent|codex|claude|gemini|devin)(?=[-_]|\[bot\]$)/i;
const SAFE_AVATAR = /^https:\/\/avatars\.githubusercontent\.com\/[\w/?=.&-]+$/;
const SAFE_PROFILE = /^https:\/\/github\.com\/[\w.\[\]/-]+$/;

function noreplyIdentity(email) {
  const match = /^(\d+)\+([^@\s]+)@users\.noreply\.github\.com$/i.exec(String(email ?? ""));
  if (!match) return null;
  const login = match[2];
  return {
    login,
    avatar: "https://avatars.githubusercontent.com/u/" + match[1] + "?v=4",
    profile: /\[bot\]$/i.test(login)
      ? "https://github.com/apps/" + encodeURIComponent(login.replace(/\[bot\]$/i, ""))
      : "https://github.com/" + encodeURIComponent(login),
  };
}

export function matchAiAgent({ login, email, name } = {}) {
  const cleanLogin = typeof login === "string" ? login.trim() : "";
  const cleanEmail = typeof email === "string" ? email.trim() : "";
  const cleanName = typeof name === "string" ? name.trim() : "";
  for (const agent of AI_AGENTS) {
    if ((cleanLogin && agent.logins?.test(cleanLogin)) ||
        (cleanEmail && agent.emails?.test(cleanEmail)) ||
        (cleanName && agent.names?.test(cleanName))) return agent;
  }
  if (/\[bot\]$/i.test(cleanLogin) && GENERIC_AI_BOT.test(cleanLogin)) {
    return { id: "bot:" + cleanLogin.toLowerCase(), label: cleanLogin, vendor: "ИИ-бот", generic: true };
  }
  return null;
}

// Combine contributor accounts with authors, committers, Co-authored-by trailers and
// tool signatures found in a sample of recent commits.
export function detectAiAgents(contributors, commits) {
  const found = new Map();
  const entry = agent => {
    if (!found.has(agent.id)) {
      found.set(agent.id, {
        id: agent.id, label: agent.label, vendor: agent.vendor,
        login: agent.login ?? null, avatarUrl: agent.avatar ?? null, profileUrl: agent.profile ?? null,
        contributor: false, contributions: null, models: new Set(), shas: new Set(),
        roles: { author: 0, coauthor: 0, committer: 0, signature: 0 }, exampleSha: null,
      });
    }
    return found.get(agent.id);
  };
  const adopt = (item, { login, avatar, profile }) => {
    if (login && !item.login) item.login = login;
    if (avatar && SAFE_AVATAR.test(avatar) && !item.avatarUrl) item.avatarUrl = avatar;
    if (profile && SAFE_PROFILE.test(profile) && !item.profileUrl) item.profileUrl = profile;
  };
  const noteModel = (item, name) => {
    const value = String(name ?? "").trim().slice(0, 60);
    if (value && value.toLowerCase() !== item.label.toLowerCase() && item.models.size < 5) item.models.add(value);
  };

  for (const user of Array.isArray(contributors) ? contributors : []) {
    const agent = matchAiAgent({ login: user?.login, email: user?.email, name: user?.name });
    if (!agent) continue;
    const item = entry(agent);
    item.contributor = true;
    item.contributions = (item.contributions ?? 0) + (Number.isFinite(user.contributions) ? user.contributions : 0);
    adopt(item, { login: user.login, avatar: user.avatar_url, profile: user.html_url });
  }

  const sample = Array.isArray(commits) ? commits.filter(Boolean) : [];
  let withAi = 0;
  for (const commit of sample) {
    const touched = new Set();
    const message = String(commit.commit?.message ?? "");
    for (const [role, person, account] of [
      ["author", commit.commit?.author, commit.author],
      ["committer", commit.commit?.committer, commit.committer],
    ]) {
      const agent = matchAiAgent({ login: account?.login, email: person?.email, name: person?.name });
      if (!agent) continue;
      const item = entry(agent);
      if (role === "author" || !touched.has(agent.id)) item.roles[role]++;
      touched.add(agent.id);
      noteModel(item, person?.name);
      adopt(item, { login: account?.login, avatar: account?.avatar_url, profile: account?.html_url });
    }
    for (const trailer of message.matchAll(/^[ \t]*co-authored-by:[ \t]*(.+?)[ \t]*<([^<>\s]+)>[ \t]*$/gim)) {
      const [, name, email] = trailer;
      const identity = noreplyIdentity(email);
      const agent = matchAiAgent({ login: identity?.login, email, name });
      if (!agent) continue;
      const item = entry(agent);
      if (!touched.has(agent.id + ":co")) item.roles.coauthor++;
      touched.add(agent.id + ":co");
      touched.add(agent.id);
      noteModel(item, name);
      if (identity) adopt(item, identity);
    }
    for (const agent of AI_AGENTS) {
      if (agent.marker?.test(message) && !touched.has(agent.id)) {
        entry(agent).roles.signature++;
        touched.add(agent.id);
      }
    }
    const ids = [...touched].filter(id => !id.endsWith(":co"));
    if (ids.length) withAi++;
    for (const id of ids) {
      const item = found.get(id);
      if (commit.sha) item.shas.add(commit.sha);
      if (!item.exampleSha && /^[0-9a-f]{7,40}$/i.test(commit.sha ?? "")) item.exampleSha = commit.sha;
    }
  }

  const agents = [...found.values()].map(({ models, shas, ...item }) => ({
    ...item, models: [...models], commits: shas.size,
  })).sort((a, b) => (b.commits + (b.contributions ?? 0)) - (a.commits + (a.contributions ?? 0)));
  return { agents, sample: { scanned: sample.length, withAi } };
}

export function describeAiAgent(agent, scanned = 0) {
  const name = agent.vendor && !agent.generic && !agent.label.includes(agent.vendor)
    ? agent.label + " (" + agent.vendor + ")" : agent.label;
  const parts = [];
  if (agent.commits && scanned) {
    const roles = [
      ["автор", agent.roles.author], ["соавтор", agent.roles.coauthor],
      ["коммитер", agent.roles.committer], ["подпись в сообщении", agent.roles.signature],
    ].filter(([, count]) => count).map(([label, count]) => label + " " + count).join(", ");
    parts.push("в " + agent.commits + " из " + scanned + " последних коммитов (" + roles + ")");
  }
  if (agent.contributor) parts.push("в списке участников" + (agent.contributions ? ", " + agent.contributions + " комм." : ""));
  return name + (parts.length ? " — " + parts.join("; ") : "");
}


const aiNegation = /(?<![\p{L}\p{N}])(?:без\s+(?:использования\s+|применения\s+|помощи\s+)?(?:ии|ai|нейро\w*|гпт|gpt|chatgpt|llm|ллм)|не\s+использует(?:ся)?\s+(?:ии|ai|нейро\w*|llm)|no\s+ai(?:\s+used)?|without\s+(?:any\s+)?ai|ai[- ]?free|written\s+by\s+hand|hand[- ]?coded|написан[аоы]?\s+вручную|сделан[аоы]?\s+вручную|ручками)(?![\p{L}\p{N}])/iu;
const aiVibeSlop = /(?<![\p{L}\p{N}])(?:нейрослоп\w*|ии[- ]?слоп\w*|(?:за|на|по|с|про)?вайб[- ]?код(?:инг\w*|ер\w*|ить|ил[аио]?|им|ишь|ит|ят|ю|ено|ен[аы]?|енн[а-яё]+)?|vibe[- ]?cod(?:e|ing|er|ed)|ai[- ]?slop)(?![\p{L}\p{N}])/iu;
const aiUsageCue = /(?<![\p{L}\p{N}])(?:написан[аоы]?|сделан[аоы]?|создан[аоы]?|сгенерирован[аоы]?|разработан[аоы]?|построен[аоы]?|собран[аоы]?|помог[а-яё]*|использует(?:ся)?|используем|применяет(?:ся)?|работает\s+на|на\s+основе|на\s+базе|при\s+помощи|с\s+помощью|через|built\s+(?:with|by|using|in)|made\s+(?:with|by|using)|created\s+(?:with|by|using)|generated\s+(?:with|by|using)|written\s+(?:with|by|using)|developed\s+(?:with|by|using)|coded\s+(?:with|by|using)|powered\s+by|uses|using|assisted\s+by|co[- ]authored[- ]by)(?![\p{L}\p{N}])/iu;
const aiForTarget = /(?<![\p{L}\p{N}])(?:для\s+(?:ии|ai|нейро\w*|llm|chatgpt|гпт|claude|gemini)|for\s+(?:ai|llms?|chatgpt|openai|claude|gemini)|(?:api|sdk|client|wrapper|proxy|клиент|об[её]ртк\w*|прокси)\s+(?:для|for)\s+)/iu;

const aiSelfVibe = /(?<![\p{L}\p{N}])(?:(?:на|за|с|по)вайб[- ]?ко(?:дил[аио]?|жен[аоы]?|женный)|(?:я|мы)\s+вайб[- ]?кодил[аи]?|(?:this|our|my|the)\s+(?:project|app|repo(?:sitory)?|code(?:base)?|site|website|tool|library|extension|game|bot)\s+(?:is|was|has\s+been)\s+(?:(?:fully|entirely|completely|100%|mostly|partially|largely)\s+)?vibe[- ]?cod(?:ed|ing)|(?:i|we)\s+vibe[- ]?coded|vibe[- ]?coded\s+(?:with|by|using|in)(?![\p{L}\p{N}])|(?:fully|entirely|completely|100%)\s+vibe[- ]?coded)/iu;

const aiAntiSlop = /(?<![\p{L}\p{N}])(?:unslop\w*|turns?\s+vibecod\w*|finds?\s+(?:the\s+)?(?:ai[- ]?)?slop|fix(?:es|ed|ing)?\s+(?:the\s+)?(?:ai[- ]?slop|vibecod\w*)|remove(?:s|d|ing)?\s+(?:the\s+)?(?:ai[- ]?slop|vibecod\w*)|clean(?:s|ed|ing)?\s+(?:up\s+)?(?:ai[- ]?slop|vibecod\w*)|detect(?:s|ed|ing)?\s+(?:ai[- ]?slop|vibecod\w*)|prevent(?:s|ed|ing)?\s+(?:ai[- ]?slop|vibecod\w*)|fight(?:s|ing)?\s+(?:ai[- ]?slop|vibecod\w*)|against\s+(?:ai[- ]?slop|vibecod\w*)|бор(?:ется|ьба)\s+с|убира(?:ет|ем)|исправля(?:ет|ем)|очища(?:ет|ем)|против\s+(?:вайб|нейрослоп|ии[- ]?слоп))(?![\p{L}\p{N}])/iu;

function findAIUsageInReadme(readme) {
  // Strip markdown image alt text so captions like "![A vibecoded dashboard](...)" don't trigger false positives.
  const withoutImages = String(readme ?? "").replace(/!\[[^\]]*\]\([^)]*\)/g, " ");
  // Split original text into sentences/lines so negation or "for AI" in one place doesn't mask real usage elsewhere.
  const segments = withoutImages.split(/(?:\r?\n|[.!?]+(?:\s+|$))/);
  for (const segment of segments) {
    const raw = segment.trim();
    if (!raw) continue;
    const norm = raw.replace(/[‐‑‒–—−]/g, "-").replace(/[\u00a0\u202f]/g, " ");
    if (aiNegation.test(norm) || aiAntiSlop.test(norm)) continue;
    // Vibe-coding words describe authorship only with an explicit claim («this app was vibe-coded»,
    // «навайбкодил»), not when a tool talks about vibecoded inputs or examples.
    const vibe = aiVibeSlop.exec(norm);
    if (vibe && (aiSelfVibe.test(norm) || aiUsageCue.test(norm))) return raw.slice(vibe.index, vibe.index + vibe[0].length);
    const match = aiTerms.exec(norm);
    if (!match || (vibe && match.index === vibe.index)) continue;
    // Require explicit self-usage or AI-authorship context, and skip "written for AI" / API wrapper descriptions.
    if (aiForTarget.test(norm) && !/(?:built|made|created|generated|written|developed|coded)\s+(?:with|by)|написан|сделан|создан|сгенерирован/iu.test(norm)) {
      continue;
    }
    if (aiUsageCue.test(norm)) {
      return raw.slice(match.index, match.index + match[0].length);
    }
  }
  return null;
}

// Short human-readable evidence lines: AI agents first, then an explicit README claim.
export function aiMentions(readme, contributors, commits) {
  const { agents, sample } = detectAiAgents(contributors, commits);
  const sources = agents.slice(0, 10).map(agent => describeAiAgent(agent, sample.scanned));
  const readmeHit = findAIUsageInReadme(readme);
  if (readmeHit) sources.push("README · «" + readmeHit.slice(0, 60) + "»");
  return sources;
}

function searchCount(result) {
  return result?.body?.incomplete_results === false && Number.isSafeInteger(result.body.total_count) ? result.body.total_count : null;
}

function testEvidence(tree) {
  // A filename is evidence of test files, not proof the tests pass.
  if (!Array.isArray(tree?.tree)) return { hasTests: null, testPath: null, testCount: null };
  const testFiles = tree.tree.filter(file => file.type === "blob" &&
    !/(^|\/)(vendor|node_modules|dist|build|\.venv)\//i.test(file.path) &&
    /\.(?:[cm]?[jt]sx?|py|go|rs|rb|php|java|kt|cs|cpp|swift|scala)$/i.test(file.path) &&
    (/(^|\/)(tests?|__tests__|spec)\//i.test(file.path) ||
     /(?:^|\/)test_|[._](?:test|spec)\.|Tests?\.(?:java|kt|cs|php|swift|scala)$/.test(file.path)))
    .map(file => file.path);
  return {
    hasTests: testFiles.length ? true : tree.truncated ? null : false,
    testPath: testFiles[0] ?? null,
    testCount: testFiles.length ? testFiles.length : tree.truncated ? null : 0,
  };
}

function summarizeRuns(data, fullName) {
  const runs = data?.workflow_runs;
  if (!Array.isArray(runs)) return null;
  const completed = runs.filter(run => run.status === "completed" &&
    ["success", "failure", "timed_out", "action_required", "startup_failure"].includes(run.conclusion));
  const latest = runs[0];
  return {
    checked: completed.length,
    passed: completed.filter(run => run.conclusion === "success").length,
    latest: latest?.conclusion ?? latest?.status ?? null,
    url: Number.isSafeInteger(latest?.id) ? "https://github.com/" + fullName + "/actions/runs/" + latest.id : null,
    runs: runs.slice(0, 5).map(run => ({
      id: Number.isSafeInteger(run.id) ? run.id : null,
      name: String(run.name || "GitHub Actions").slice(0, 80),
      status: run.status ?? null,
      conclusion: run.conclusion ?? null,
      sha: typeof run.head_sha === "string" && /^[0-9a-f]{7,40}$/i.test(run.head_sha) ? run.head_sha.slice(0, 7) : null,
      createdAt: run.created_at ?? run.updated_at ?? null,
      url: Number.isSafeInteger(run.id) ? "https://github.com/" + fullName + "/actions/runs/" + run.id : null,
    })),
  };
}

export function extractRepoSignals(tree, contributors) {
  const blobs = Array.isArray(tree?.tree) ? tree.tree.filter(item => item?.type === "blob" && typeof item.path === "string") : null;
  const findFirst = re => blobs ? (blobs.find(item => re.test(item.path))?.path ?? null) : null;
  const workflows = blobs
    ? blobs.filter(item => /^\.github\/workflows\/[^/.\s][^/]*\.ya?ml$/i.test(item.path)).map(item => item.path).sort().slice(0, 8)
    : [];
  const manifests = blobs
    ? blobs.filter(item => /^(?:package\.json|Cargo\.toml|pyproject\.toml|go\.mod|pom\.xml|build\.gradle(?:\.kts)?|Gemfile|composer\.json|pubspec\.yaml|requirements\.txt)$/i.test(item.path))
      .map(item => item.path).slice(0, 5)
    : [];

  let busFactor = null;
  const validContribs = Array.isArray(contributors)
    ? contributors.filter(c => Number.isFinite(c?.contributions) && c.contributions > 0)
    : [];
  if (validContribs.length) {
    const sorted = [...validContribs].sort((a, b) => b.contributions - a.contributions);
    const total = sorted.reduce((sum, c) => sum + c.contributions, 0);
    if (total > 0) {
      let cumulative = 0;
      let coreCount = 0;
      for (const c of sorted) {
        cumulative += c.contributions;
        coreCount++;
        if (cumulative / total >= 0.5) break;
      }
      busFactor = {
        coreCount,
        topShare: Math.round((sorted[0].contributions / total) * 100),
        topAuthor: sorted[0].login || sorted[0].name || "Аноним",
        totalCommitsSampled: total,
      };
    }
  }

  return {
    available: Boolean(blobs),
    treeTruncated: Boolean(tree?.truncated),
    workflows,
    manifests,
    security: findFirst(/^(?:\.github\/)?security\.md$/i),
    contributing: findFirst(/^(?:\.github\/)?contributing\.md$/i),
    changelog: findFirst(/^(?:changelog|changes|history|releases)(?:\.md|\.txt)?$/i),
    codeOfConduct: findFirst(/^(?:\.github\/)?code_of_conduct\.md$/i),
    templates: findFirst(/^\.github\/(?:issue_template|pull_request_template)/i),
    dependencyBot: findFirst(/^(?:\.github\/dependabot\.ya?ml|(?:\.github\/)?renovate\.json5?|\.renovaterc(?:\.json)?)$/i),
    docker: findFirst(/^(?:Dockerfile(?:\.[^/]+)?|(?:docker-)?compose\.ya?ml|\.devcontainer\/devcontainer\.json)$/i),
    lockfile: findFirst(/^(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|go\.sum|Gemfile\.lock|composer\.lock|Pipfile\.lock)$/i),
    linter: findFirst(/^(?:tsconfig\.json|eslint\.config\.[^/]+|\.eslintrc[^/]*|biome\.jsonc?|ruff\.toml|\.prettierrc[^/]*|\.golangci\.ya?ml|clippy\.toml|\.editorconfig)$/i),
    busFactor,
  };
}

export function healthScore(report, now = Date.now()) {
  const { repository, lastCommit, contributorCount, releaseCount, hasReadme, hasTests, testCount, ci } = report;
  const breakdown = [];
  const warnings = [];
  function add(label, points, max, explanation) {
    breakdown.push([label, points, max, explanation ?? "Нет данных для проверки."]);
  }

  // An empty repository (409) and an unavailable date have different meanings.
  const days = Math.max(0, Math.floor((now - Date.parse(lastCommit)) / 86_400_000));
  const staleRepo = Number.isFinite(days) && days > 365;
  if (lastCommit === null) {
    add("Активность", 0, 25, "В репозитории нет коммитов.");
  } else if (!Number.isFinite(days)) {
    add("Активность", null, 25);
  } else {
    const activityPoints = days <= 14 ? 25 : days <= 30 ? 20 : days <= 90 ? 12 : days <= 180 ? 6 : days <= 365 ? 2 : 0;
    add("Активность", activityPoints, 25,
      `Дней с последнего коммита: ${days}. До 14 дней — максимум, старше года — 0.`);
  }

  const latestCiFailed = Boolean(ci?.checked > 0 && ["failure", "timed_out", "startup_failure", "action_required"].includes(ci.latest));
  const latestCiHardCap = Boolean(ci?.checked > 0 && ["failure", "timed_out", "startup_failure"].includes(ci.latest));
  if (ci?.checked > 0) {
    const baseCi = Math.round(25 * ci.passed / ci.checked);
    const ciPoints = latestCiFailed ? Math.max(0, baseCi - 5) : baseCi;
    add("GitHub Actions", ciPoints, 25, latestCiFailed
      ? `Успешных запусков при push в основную ветку: ${ci.passed} из ${ci.checked}. Последний запуск не прошёл (штраф −5).`
      : `Успешных запусков при push в основную ветку: ${ci.passed} из ${ci.checked}. Выборка до 5 запусков.`);
  } else if (ci && ci.checked === 0) {
    add("GitHub Actions", 0, 25, "На основной ветке нет завершённых запусков GitHub Actions — отсутствие CI снижает оценку.");
  } else {
    add("GitHub Actions", null, 25);
  }

  if (hasTests == null) {
    add("Файлы тестов", null, 15);
  } else if (hasTests === false) {
    add("Файлы тестов", 0, 15, "Привычные пути и имена файлов тестов не найдены.");
  } else if (Number.isFinite(testCount)) {
    add("Файлы тестов", testCount >= 3 ? 15 : 9, 15,
      `Найдено файлов тестов: ${testCount}. Максимум от 3 файлов.`);
  } else {
    add("Файлы тестов", 12, 15, "Найдены признаки тестов по именам файлов.");
  }

  if (contributorCount == null) {
    add("Участники", null, 10);
  } else {
    const contribPoints = contributorCount >= 10 ? 10 : contributorCount >= 5 ? 8 : contributorCount >= 3 ? 6 : contributorCount >= 2 ? 4 : contributorCount >= 1 ? 2 : 0;
    add("Участники", contribPoints, 10,
      `Участников в выборке: ${contributorCount}. Максимум от 10 участников.`);
  }

  if (releaseCount == null) {
    add("Релизы", null, 10);
  } else if (releaseCount === 0) {
    add("Релизы", 0, 10, "Релизы на GitHub не найдены.");
  } else {
    const publishedTime = Date.parse(report.releases?.[0]?.published_at);
    if (Number.isFinite(publishedTime)) {
      const relDays = Math.max(0, Math.floor((now - publishedTime) / 86_400_000));
      if (relDays <= 180 && releaseCount >= 2) {
        add("Релизы", 10, 10, `Опубликовано релизов: ${releaseCount}, последний ${relDays} дн. назад.`);
      } else if (relDays <= 365) {
        add("Релизы", 7, 10, `Последний релиз ${relDays} дн. назад. Для максимума нужны от 2 релизов и выпуск за последние 180 дней.`);
      } else {
        add("Релизы", 3, 10, `Последний релиз ${relDays} дн. назад (старше года) — устаревшие релизы снижают балл.`);
      }
    } else {
      add("Релизы", releaseCount >= 2 ? 7 : 5, 10,
        releaseCount >= 2 ? "Есть опубликованные релизы (дата последнего недоступна)." : "Опубликован один релиз (дата недоступна).");
    }
  }

  if (hasReadme == null) {
    add("README", null, 8);
  } else if (hasReadme === false) {
    add("README", 0, 8, "README не найден.");
  } else if (typeof report.readme === "string") {
    const len = report.readme.trim().length;
    const headings = (report.readme.match(/^#{1,3}\s+\S/gm) ?? []).length;
    if (len >= 800 && headings >= 2) {
      add("README", 8, 8, "Подробный README с разделами.");
    } else if (len >= 150) {
      add("README", 4, 8, "Краткий README — для максимума нужны структура и разделы от 800 символов.");
    } else {
      add("README", 1, 8, "README слишком короткий (заглушка).");
    }
  } else {
    add("README", 4, 8, "README найден (текст не передан для оценки глубины).");
  }

  const unknownLicense = repository.license?.spdx_id === "NOASSERTION";
  add("Лицензия", unknownLicense || repository.license === undefined ? null : repository.license ? 7 : 0, 7,
    unknownLicense ? "GitHub не распознал тип лицензии." : repository.license === undefined ? undefined : repository.license?.name || "GitHub не определил лицензию.");

  if (repository.archived) warnings.push("Репозиторий в архиве. Оценка сопровождения не рассчитывается.");
  if (latestCiFailed) {
    warnings.push(latestCiHardCap
      ? "Среди последних запусков GitHub Actions есть ошибки: последний запуск не прошёл (штраф −5, потолок 75)."
      : "Среди последних запусков GitHub Actions есть ошибки: последний запуск требует действия (штраф −5).");
  } else if (ci && ci.passed < ci.checked) {
    warnings.push("Среди последних запусков GitHub Actions есть ошибки.");
  } else if (ci && ci.checked === 0) {
    warnings.push("GitHub Actions на основной ветке не настроены или не запускались.");
  }
  if (staleRepo) warnings.push("Последний коммит старше года — итоговая оценка ограничена 55 баллами.");
  if (hasTests === false) warnings.push("Не найдены файлы тестов по стандартным путям.");
  if (contributorCount === 1) warnings.push("В истории коммитов один участник (высокий bus factor).");
  if (hasReadme === false) warnings.push("Отсутствует README.");
  if (!unknownLicense && repository.license === null) warnings.push("Лицензия не указана — правовые условия использования не определены.");

  // Issue volume alone says nothing about maintenance; incomplete metrics do not earn points.
  const coverage = breakdown.reduce((sum, [, points, weight]) => sum + (points == null ? 0 : weight), 0);
  const earned = breakdown.reduce((sum, [, points]) => sum + (points ?? 0), 0);
  if (coverage < 70) warnings.push("Для оценки нужны данные как минимум по 70% веса критериев.");
  let total = repository.archived || coverage < 70 ? null : Math.round(earned * 100 / coverage);
  if (total !== null) {
    if (staleRepo) total = Math.min(total, 55);
    if (latestCiHardCap) total = Math.min(total, 75);
  }
  return { version: "web-3", total, coverage, preliminary: coverage < 100, breakdown, warnings };
}

export async function analyze(target, signal, withActivity = false, options = {}) {
  return assess(target, signal, withActivity, (path, deadline = signal) => github(path, deadline), false, false, options);
}

export function analyzeSession(target, signal, token, privateMode = true, options = {}) {
  if (!token || !target.repo) throw new Error("Нет доступа к проекту.");
  return assess(target, signal, true, (path, deadline = signal) => github(path, deadline, token), privateMode, true, options);
}

function requirePublic(repository, target) {
  if (repository.private !== false || repository.visibility !== "public" ||
      repository.full_name?.toLowerCase() !== (target.owner+"/"+target.repo).toLowerCase()) {
    throw Object.assign(new Error("Выберите приватный режим."), {status:404});
  }
}

export async function publicCodeSession(target, files, signal, token) {
  if (!token || !target.repo || !files?.length) throw Object.assign(new Error("Нет файлов."), {status:404});
  const {body} = await github("/repos/"+target.owner+"/"+target.repo, signal, token);
  requirePublic(body,target);
  return codeContext({repository:body, sourceFiles:files},signal,token);
}

async function assess(target, signal, withActivity, get, privateMode = false, authenticated = false, options = {}) {
  const lightweight = Boolean(options?.lightweight);
  const { body: repository } = await get("/repos/" + target.owner + "/" + target.repo);
  if (authenticated && !privateMode) requirePublic(repository,target);
  if (!privateMode && (repository.private || repository.visibility === "internal")) {
    throw new Error("Выберите режим «Приватный репозиторий».");
  }
  const canonical = parseTarget(repository.full_name);
  const base = "/repos/" + canonical.owner + "/" + canonical.repo;
  const search = type => "/search/issues?per_page=1&q=" +
    encodeURIComponent("repo:" + repository.full_name + " is:open is:" + type);
  const branch = repository.default_branch;
  const isEmptyRepo = repository.size === 0;
  const openTotal = Number.isSafeInteger(repository.open_issues_count) && repository.open_issues_count >= 0
    ? repository.open_issues_count
    : null;
  const skipBothSearch = openTotal === 0;
  const skipPrSearch = skipBothSearch || (repository.has_issues === false && openTotal !== null);
  let rateLimited = false;
  async function optional(promise, missing = {}) {
    try {
      return await promise;
    } catch (error) {
      if (error.rateLimited) rateLimited = true;
      return error.status in missing ? { body: missing[error.status], link: "" } : null;
    }
  }
  const [commits, languages, contributors, releases, readme, issues, pulls, runs, tree] = await Promise.all([
    isEmptyRepo
      ? { body: [], link: "" }
      : withActivity
        ? optional(get(base + "/commits?per_page=100"), {409: []})
            .then(async page => page || rateLimited || signal.aborted ? page : { ...await optional(get(base + "/commits?per_page=1"), {409: []}), partial: true })
        : optional(get(base + "/commits?per_page=1"), {409: []}),
    isEmptyRepo ? { body: {}, link: "" } : optional(get(base + "/languages")),
    optional(get(base + "/contributors?anon=1&per_page=100")),
    optional(get(base + "/releases?per_page=5")),
    isEmptyRepo ? { body: null, link: "" } : optional(get(base + "/readme"), {404: null}),
    skipBothSearch ? null : (repository.has_issues ? optional(get(search("issue"))) : null),
    skipPrSearch ? null : optional(get(search("pr"))),
    isEmptyRepo
      ? { body: { workflow_runs: [] }, link: "" }
      : branch ? optional(get(base + "/actions/runs?branch=" + encodeURIComponent(branch) + "&event=push&per_page=5")) : null,
    isEmptyRepo ? null : optional(get(base + "/git/trees/HEAD?recursive=1")),
  ]);
  if (signal.aborted) throw signal.reason;
  const head = commits?.body?.[0];
  const readmeText = decodeReadme(readme?.body);
  // Extra contributor pages are optional and must never invalidate a completed assessment.
  const contributorList = Array.isArray(contributors?.body) ? contributors.body.slice() : null;
  let contributorsTruncated = false;
  const lowGuestQuota = !authenticated && gh_guestRemaining !== null && gh_guestRemaining < 15;
  if (contributorList && contributors.link?.includes('rel="next"')) {
    contributorsTruncated = true;
    if (!rateLimited && !signal.aborted && !lowGuestQuota && !lightweight) {
      const scanGuard = githubSignal(signal, 9000);
      try {
        let link = contributors.link;
        for (let page = 2; page <= 3 && link.includes('rel="next"'); page++) {
          if (!authenticated && gh_guestRemaining !== null && gh_guestRemaining < 15) break;
          const extra = await optional(get(base + "/contributors?anon=1&per_page=100&page=" + page, scanGuard.signal));
          if (!Array.isArray(extra?.body)) break;
          contributorList.push(...extra.body);
          link = extra.link ?? "";
        }
        contributorsTruncated = link.includes('rel="next"');
      } finally {
        scanGuard.cleanup();
      }
    }
  }
  const commitSample = withActivity && !commits?.partial && Array.isArray(commits?.body) ? commits.body : [];
  const ai = detectAiAgents(contributorList, commitSample);
  const mentions = ai.agents.slice(0, 10).map(agent => describeAiAgent(agent, ai.sample.scanned));
  const readmeHit = findAIUsageInReadme(readmeText);
  if (readmeHit) mentions.push("README · «" + readmeHit.slice(0, 60) + "»");
  // Keep only public profile fields; anonymous contributors' e-mails are used for detection only.
  const publicContributors = contributorList?.map(user => ({
    login: user.login ?? null, name: user.name ?? null, type: user.type ?? null,
    contributions: user.contributions,
    avatar_url: SAFE_AVATAR.test(user.avatar_url ?? "") ? user.avatar_url : null,
    html_url: SAFE_PROFILE.test(user.html_url ?? "") ? user.html_url : null,
    ai: Boolean(matchAiAgent({ login: user.login, email: user.email, name: user.name })),
  })) ?? contributors?.body;
  const report = {
    rateLimited,
    privateMode,
    repository,
    languages: languages?.body,
    lastCommit: commits?.body?.length === 0 ? null : head?.commit?.committer?.date ?? head?.commit?.author?.date,
    commitSha: head?.sha ?? null,
    commitDates: withActivity && !commits?.partial ? commits?.body?.map(item =>
      item.commit?.committer?.date ?? item.commit?.author?.date).filter(Boolean) : undefined,
    contributorCount: contributorList?.length ?? contributors?.body?.length,
    contributors: publicContributors,
    contributorsTruncated,
    aiAgents: ai.agents,
    aiCommitSample: ai.sample,
    releaseCount: releases?.body?.length,
    releases: releases?.body,
    issueCount: skipBothSearch ? 0 : searchCount(issues),
    pullCount: skipBothSearch ? 0 : (skipPrSearch ? openTotal : searchCount(pulls)),
    hasReadme: readme ? Boolean(readme.body) : undefined,
    readme: readmeText.slice(0, 16000),
    aiMentions: mentions,
    ci: summarizeRuns(runs?.body, repository.full_name),
    repoSignals: extractRepoSignals(tree?.body, publicContributors),
    treePaths: Array.isArray(tree?.body?.tree)
      ? tree.body.tree.filter(f => f?.type === "blob" && typeof f.path === "string").slice(0, 5000).map(f => f.path)
      : null,
    recentCommits: Array.isArray(commits?.body) ? commits.body.slice(0, 6).map(item => ({
      sha: typeof item.sha === "string" && /^[0-9a-f]{7,40}$/i.test(item.sha) ? item.sha : null,
      message: String(item.commit?.message ?? "").split(/\r?\n/)[0].trim().slice(0, 110),
      author: item.author?.login || item.commit?.author?.name || "—",
      date: item.commit?.committer?.date ?? item.commit?.author?.date ?? null,
    })).filter(c => c.sha) : [],
    ...testEvidence(tree?.body),
  };
  if (!privateMode && Array.isArray(tree?.body?.tree)) {
    const isWorkflow = path => /^\.github\/workflows\/[^/.\s][^/]*\.ya?ml$/i.test(path);
    const isManifest = path =>
      /(^|\/)(?:package\.json|pyproject\.toml|Cargo\.toml|go\.mod|Dockerfile)$/i.test(path) || isWorkflow(path);
    const isCode = path =>
      /\.([cm]?js|tsx?|jsx|py|go|rs|java|cpp|cs|rb|php|kt|swift|c|h|hpp|vue|svelte|dart|scala|lua|sh|ex|exs|zig|sql|html|css)$/i.test(path);
    const isExcluded = path =>
      /(^|\/)(vendor|node_modules|dist|build|fixtures|generated|coverage|third_party|migrations)\/|\.min\.|secret|credential|password|private[_-]?key|\.env(?:\.|$)|(?:^|\/)[^/]*(?:lock\.(?:json|yaml|yml)|\.lock|go\.sum)$|\.d\.ts$/i.test(path) ||
      (/(^|\/)\./.test(path) && !isWorkflow(path));
    const priority = path => {
      if (/(^|\/)(tests?|__tests__|spec|examples?|docs?|scripts)\/|(?:^|\/)test_|[._](?:spec|test)\./i.test(path)) return 4;
      if (isManifest(path)) return 2;
      if (/(^|\/)(main|app|server|worker|lib|index)\./i.test(path)) return 0;
      return /(^|\/)(src|lib|app|server|core|services)\//i.test(path) ? 1 : 3;
    };
    const sortedCandidates = tree.body.tree.filter(f => f.type === "blob" && f.size > 0 && f.size < 100000 &&
      /^[0-9a-f]{40}$/.test(f.sha) && f.path.length < 110 &&
      (isCode(f.path) || isManifest(f.path)) && !isExcluded(f.path))
      .sort((a,b)=>priority(a.path)-priority(b.path) || a.path.length-b.path.length);
    // Diversify across directories within each priority tier so strict priority order holds
    // while covering multiple modules instead of one crowded folder.
    const diversified = [];
    for (let tier = 0; tier <= 4 && diversified.length < 40; tier++) {
      const bucket = sortedCandidates.filter(item => priority(item.path) === tier);
      if (tier === 0 || tier === 2 || bucket.length <= 2) {
        diversified.push(...bucket);
        continue;
      }
      const seenDirs = new Map();
      const deferred = [];
      for (const item of bucket) {
        const slash = item.path.lastIndexOf("/");
        const dir = slash === -1 ? "" : item.path.slice(0, slash);
        const count = seenDirs.get(dir) || 0;
        if (!dir || count < 2) {
          seenDirs.set(dir, count + 1);
          diversified.push(item);
        } else {
          deferred.push(item);
        }
      }
      diversified.push(...deferred);
    }
    report.sourceFiles = diversified.slice(0, 40).map(({path,sha})=>({path,sha}));
  }
  report.score = healthScore(report);
  return report;
}

// Guests fetch directly. The server supplies a token only after confirming public visibility.
export async function codeContext(report, signal, token) {
  if (report.privateMode || report.repository.private !== false) return {};
  const files = report.sourceFiles ?? [];
  const selected = files.slice(0, 12);
  const totalBudget = 18500;
  const encoder = new TextEncoder();
  const rawEntries = await Promise.all(selected.map(async ({path,sha}) => {
    const guard = githubSignal(signal, 6000);
    try {
      const {body} = await github("/repos/" + report.repository.full_name + "/git/blobs/" + sha, guard.signal, token);
      const raw = decodeReadme(body);
      if (!raw.trim() || raw.includes("\0")) return null;
      return { path, raw, size: encoder.encode(raw).length };
    } catch { /* Missing or slow blobs do not stall or invalidate the batch. */ return null; }
    finally { guard.cleanup(); }
  }));
  signal.throwIfAborted();
  const valid = rawEntries.filter(Boolean);
  // Redistribute unused bytes from short files to larger core files dynamically.
  const budgets = new Map();
  let remainingBudget = totalBudget;
  const bySize = [...valid].sort((a, b) => a.size - b.size);
  bySize.forEach((entry, idx) => {
    const share = Math.max(400, Math.floor(remainingBudget / (bySize.length - idx)));
    const alloc = Math.min(entry.size + 64, share);
    budgets.set(entry.path, share);
    remainingBudget = Math.max(0, remainingBudget - alloc);
  });
  const samples = [];
  for (const { path, raw } of valid) {
    const budget = budgets.get(path) ?? 1400;
    const lines = raw.split(/\r?\n/);
    // Skip long import and licence prologues when they would crowd out implementation.
    const definition = lines.findIndex(line=>/^\s*(?:(?:export|default|public|private|static|async|pub)\s+)*(?:def|function|class|fn|func|impl|struct|interface|enum|trait|const|let|var)\s+\w/.test(line));
    const start = definition > 8 && encoder.encode(lines.slice(0,definition).join("\n")).length > budget / 3 ? definition : 0;
    const excerpt = [];
    let bytes = 0;
    for (const line of lines.slice(start, start + 180)) {
      bytes += encoder.encode(JSON.stringify(line)).length;
      if (bytes > budget) break;
      excerpt.push(line);
    }
    const text = excerpt.join("\n");
    if (text.trim()) samples.push({path,startLine:start+1,endLine:start+excerpt.length,partial:excerpt.length<lines.length,text});
  }
  return {files:files.map(f=>f.path),snippets:samples};
}
