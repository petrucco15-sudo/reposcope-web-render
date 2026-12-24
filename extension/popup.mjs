import { parseTarget, analyze, analyzeSession } from "./github.mjs";
import { activeRepository } from "./target.mjs";

const byId = id => document.getElementById(id);
const SITE_ORIGIN = "https://reposcope-5z6p.onrender.com";
const site = new URL(SITE_ORIGIN + "/analyzer");
const AUTH_STORAGE_KEY = "reposcope_auth";
const REPORT_CACHE_KEY = "reposcope_report_cache_v1";
const SYNC_MISS_STORAGE_KEY = "reposcope_sync_miss_at";
const REFRESH_WINDOW_MS = 600_000;
const REPORT_CACHE_TTL_MS = 600_000;
const REPORT_CACHE_MAX = 25;
const SYNC_MISS_COOLDOWN_MS = 60_000;

const status = byId("status");
const retry = byId("retry");
const open = byId("open");
const refresh = byId("refresh");
const skeleton = byId("skeleton");
const meta = byId("meta");
const stats = byId("stats");
const grade = byId("grade");

const authLoggedOut = byId("auth-logged-out");
const authLoggedIn = byId("auth-logged-in");
const authUser = byId("auth-user");
const extLogin = byId("ext-login");
const extLogout = byId("ext-logout");
const toggleCode = byId("toggle-code");
const codeForm = byId("code-form");
const codeInput = byId("code-input");
const codeSubmit = byId("code-submit");
const authError = byId("auth-error");

const number = new Intl.NumberFormat("ru", { notation: "compact", maximumFractionDigits: 1 });
let activeRun = 0;
let currentAuth = null;
let syncAttempted = false;
let inFlightSync = null;
let inFlightRefresh = null;

function scoreTier(value) {
  if (value == null) return { tone: "none", color: "#536580", label: "Без оценки" };
  if (value >= 80) return { tone: "high", color: "#3fb950", label: "Отлично" };
  if (value >= 60) return { tone: "blue", color: "#58a6ff", label: "Хорошо" };
  if (value >= 40) return { tone: "mid", color: "#d29922", label: "Средне" };
  return { tone: "low", color: "#f85149", label: "Низкий" };
}

function ciSummary(ci) {
  if (!ci) return "Нет данных";
  if (ci.checked) return ci.passed + " / " + ci.checked;
  const states = {
    success: "Успех", failure: "Ошибка", timed_out: "Тайм-аут", cancelled: "Отменён",
    in_progress: "В работе", queued: "В очереди", skipped: "Пропущен", action_required: "Действие",
  };
  return ci.latest ? states[ci.latest] ?? ci.latest : "Нет запусков";
}

function statCell(label, value) {
  const cell = document.createElement("div");
  cell.className = "stat-cell";
  const k = document.createElement("span");
  k.className = "stat-label";
  k.textContent = label;
  const v = document.createElement("span");
  v.className = "stat-value";
  v.textContent = value;
  cell.append(k, v);
  return cell;
}

function callStorage(method, arg) {
  const browserLocal = globalThis.browser?.storage?.local;
  if (browserLocal && typeof browserLocal[method] === "function") {
    return Promise.resolve(browserLocal[method](arg));
  }
  const chromeApi = globalThis.chrome;
  const chromeLocal = chromeApi?.storage?.local;
  if (!chromeLocal || typeof chromeLocal[method] !== "function") {
    return Promise.resolve(undefined);
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      const err = chromeApi.runtime?.lastError;
      if (err) reject(new Error(err.message || String(err)));
      else resolve(value);
    };
    try {
      const result = chromeLocal[method](arg);
      if (result && typeof result.then === "function") {
        result.then(finish, err => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
        return;
      }
    } catch {
      // Fallback to callback API on callback-only Chromium/Opera wrappers.
    }
    chromeLocal[method](arg, finish);
  });
}

async function storageGet(key) {
  try {
    const data = await callStorage("get", key);
    return data && typeof data === "object" ? data[key] ?? null : null;
  } catch {
    return null;
  }
}

async function storageSet(key, value) {
  try {
    await callStorage("set", { [key]: value });
  } catch {
    // Ignore storage write failures in restricted environments.
  }
}

async function storageRemove(key) {
  try {
    await callStorage("remove", key);
  } catch {
    // Ignore storage removal failures in restricted environments.
  }
}

function normalizeSession(data) {
  if (!data || typeof data !== "object") return null;
  const githubToken = typeof data.githubToken === "string" ? data.githubToken.trim() : "";
  if (!githubToken) return null;
  const login = typeof data.login === "string" ? data.login.trim().replace(/^@+/, "") : "";
  const syncToken = typeof data.syncToken === "string" ? data.syncToken.trim() : "";
  const avatarUrl = typeof data.avatarUrl === "string" ? data.avatarUrl : "";
  const rawExp = data.expiresAt;
  const numExp = rawExp === "" || rawExp == null ? NaN : Number(rawExp);
  const expiresAt = Number.isFinite(numExp)
    ? numExp
    : typeof rawExp === "string" && Number.isFinite(Date.parse(rawExp))
      ? Date.parse(rawExp)
      : 0;
  return { login, avatarUrl, syncToken, githubToken, expiresAt };
}

function setAuthError(message = "") {
  if (!authError) return;
  authError.textContent = message;
  authError.hidden = !message;
}

function renderAuth(session) {
  if (authLoggedOut) authLoggedOut.hidden = Boolean(session);
  if (authLoggedIn) authLoggedIn.hidden = !session;
  if (authUser) authUser.textContent = session?.login ? "@" + session.login : "GitHub";
  if (session) {
    setAuthError("");
    if (codeForm) codeForm.hidden = true;
    toggleCode?.setAttribute?.("aria-expanded", "false");
  }
}

function isPublicReport(report) {
  const repo = report?.repository;
  if (!repo || typeof repo.full_name !== "string") return false;
  return (
    repo.private === false &&
    repo.visibility !== "private" &&
    repo.visibility !== "internal" &&
    !report.privateMode
  );
}

function reportCacheKey(target, auth) {
  const scope = (auth?.login || "guest").toLowerCase();
  return `${scope}:${target.owner.toLowerCase()}/${target.repo.toLowerCase()}`;
}

function compactReport(report) {
  const repo = report.repository;
  const score = report.score;
  return {
    repository: {
      full_name: repo.full_name,
      private: false,
      visibility: repo.visibility ?? "public",
      default_branch: repo.default_branch ?? null,
      license: repo.license
        ? { spdx_id: repo.license.spdx_id ?? null, name: repo.license.name ?? null }
        : null,
      archived: Boolean(repo.archived),
      stargazers_count: Number.isFinite(repo.stargazers_count) ? repo.stargazers_count : null,
      forks_count: Number.isFinite(repo.forks_count) ? repo.forks_count : null,
    },
    score: {
      total: score.total ?? null,
      coverage: score.coverage ?? 0,
      preliminary: Boolean(score.preliminary),
      warnings: Array.isArray(score.warnings) ? score.warnings : [],
      breakdown: Array.isArray(score.breakdown) ? score.breakdown : [],
    },
    lastCommit: report.lastCommit ?? null,
    ci: report.ci
      ? { checked: report.ci.checked ?? 0, passed: report.ci.passed ?? 0, latest: report.ci.latest ?? null }
      : null,
    aiMentions: Array.isArray(report.aiMentions) ? report.aiMentions : [],
  };
}

function isValidCacheEntry(entry) {
  return Boolean(
    entry &&
    typeof entry === "object" &&
    Number.isFinite(entry.cachedAt) &&
    entry.report &&
    typeof entry.report === "object" &&
    entry.report.repository &&
    typeof entry.report.repository.full_name === "string" &&
    entry.report.score &&
    typeof entry.report.score === "object"
  );
}

async function readCachedReport(target, auth) {
  const raw = await storageGet(REPORT_CACHE_KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const key = reportCacheKey(target, auth);
  const entry = raw[key];
  if (!isValidCacheEntry(entry)) return null;
  const now = Date.now();
  if (now - entry.cachedAt >= REPORT_CACHE_TTL_MS || entry.cachedAt > now + 60_000) return null;
  if (!isPublicReport(entry.report)) return null;
  const keys = Object.keys(raw);
  if (keys.length > 1 && keys[keys.length - 1] !== key) {
    const reordered = {};
    for (const k of keys) {
      if (k !== key) reordered[k] = raw[k];
    }
    reordered[key] = entry;
    void storageSet(REPORT_CACHE_KEY, reordered);
  }
  return entry;
}

async function writeCachedReport(target, auth, report) {
  if (!isPublicReport(report)) return;
  const raw = await storageGet(REPORT_CACHE_KEY);
  const now = Date.now();
  const entries = [];
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      if (!isValidCacheEntry(v)) continue;
      if (now - v.cachedAt >= REPORT_CACHE_TTL_MS || v.cachedAt > now + 60_000) continue;
      if (!isPublicReport(v.report)) continue;
      entries.push([k, v]);
    }
  }
  const key = reportCacheKey(target, auth);
  const filtered = entries.filter(([k]) => k !== key);
  filtered.push([key, { cachedAt: now, report: compactReport(report) }]);
  const trimmed = filtered.length > REPORT_CACHE_MAX
    ? filtered.slice(filtered.length - REPORT_CACHE_MAX)
    : filtered;
  await storageSet(REPORT_CACHE_KEY, Object.fromEntries(trimmed));
}

async function removeCachedReport(target, auth) {
  const raw = await storageGet(REPORT_CACHE_KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const key = reportCacheKey(target, auth);
  if (!(key in raw)) return;
  const next = { ...raw };
  delete next[key];
  await storageSet(REPORT_CACHE_KEY, next);
}

function formatCacheStatus(cachedAt, isPrelim) {
  if (isPrelim) return "Предварительная оценка · из кэша";
  const ageMs = Math.max(0, Date.now() - cachedAt);
  const mins = Math.floor(ageMs / 60_000);
  if (mins < 1) return "Из кэша · только что";
  return `Из кэша · ${mins} мин назад`;
}

function needsRefresh(session) {
  return Boolean(
    session?.syncToken &&
    Number.isFinite(session.expiresAt) &&
    session.expiresAt > 0 &&
    session.expiresAt <= Date.now() + REFRESH_WINDOW_MS
  );
}

async function isSyncCooldownActive() {
  const missAt = Number(await storageGet(SYNC_MISS_STORAGE_KEY));
  if (!Number.isFinite(missAt) || missAt <= 0) return false;
  const age = Date.now() - missAt;
  return age >= 0 && age < SYNC_MISS_COOLDOWN_MS;
}

async function syncFromWebsite() {
  if (inFlightSync) return inFlightSync;
  const promise = (async () => {
    try {
      const response = await fetch(SITE_ORIGIN + "/auth/sync/extension", {
        method: "POST",
        credentials: "include",
        headers: { "X-RepoScope": "1" },
        cache: "no-store",
        signal: AbortSignal.timeout(4000),
      });
      if (response.status === 401) {
        await storageSet(SYNC_MISS_STORAGE_KEY, Date.now());
        return null;
      }
      if (!response.ok) return null;
      const session = normalizeSession(await response.json());
      if (!session) return null;
      await storageRemove(SYNC_MISS_STORAGE_KEY);
      await storageSet(AUTH_STORAGE_KEY, session);
      return session;
    } catch {
      return null;
    } finally {
      if (inFlightSync === promise) inFlightSync = null;
    }
  })();
  inFlightSync = promise;
  return promise;
}

async function refreshSyncedSession(session, force = false) {
  if (!session?.syncToken) return { status: "skip", session };
  if (!force && !needsRefresh(session)) return { status: "skip", session };
  if (
    inFlightRefresh &&
    inFlightRefresh.syncToken === session.syncToken &&
    (inFlightRefresh.force || !force)
  ) {
    return inFlightRefresh.promise;
  }
  const promise = (async () => {
    try {
      const headers = { Authorization: "Bearer " + session.syncToken };
      const init = {
        method: "POST",
        credentials: "omit",
        headers,
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      };
      if (force) {
        headers["Content-Type"] = "application/json";
        init.body = JSON.stringify({ force: true });
      }
      const response = await fetch(SITE_ORIGIN + "/auth/client/refresh", init);
      if (response.status === 401) {
        await storageRemove(AUTH_STORAGE_KEY);
        return { status: "revoked", session: null };
      }
      if (!response.ok) return { status: "keep", session };
      const updated = normalizeSession(await response.json());
      if (!updated) return { status: "keep", session };
      await storageSet(AUTH_STORAGE_KEY, updated);
      return { status: "refreshed", session: updated };
    } catch {
      return { status: "keep", session };
    } finally {
      if (inFlightRefresh?.promise === promise) inFlightRefresh = null;
    }
  })();
  inFlightRefresh = { syncToken: session.syncToken, force, promise };
  return promise;
}

async function loadSyncedSession() {
  const cached = normalizeSession(await storageGet(AUTH_STORAGE_KEY));
  if (cached) {
    currentAuth = cached;
    renderAuth(cached);
    if (needsRefresh(cached)) {
      const refreshed = await refreshSyncedSession(cached, false);
      if (refreshed.status === "revoked") {
        currentAuth = null;
        renderAuth(null);
        if (!syncAttempted) {
          syncAttempted = true;
          if (!(await isSyncCooldownActive())) {
            const synced = await syncFromWebsite();
            if (synced) {
              currentAuth = synced;
              renderAuth(synced);
              return synced;
            }
          }
        }
        return null;
      }
      currentAuth = refreshed.session;
      renderAuth(currentAuth);
      return currentAuth;
    }
    return cached;
  }

  if (!syncAttempted) {
    syncAttempted = true;
    if (!(await isSyncCooldownActive())) {
      const synced = await syncFromWebsite();
      if (synced) {
        currentAuth = synced;
        renderAuth(synced);
        return synced;
      }
    }
  }

  currentAuth = null;
  renderAuth(null);
  return null;
}

async function exchangePairingCode(rawCode) {
  const pairingCode = String(rawCode ?? "").trim().toUpperCase();
  if (!pairingCode) throw new Error("Введите код сопряжения (RS-XXXX-XXXX).");
  const response = await fetch(SITE_ORIGIN + "/auth/desktop/exchange", {
    method: "POST",
    credentials: "omit",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pairingCode }),
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    let message = response.status === 400 || response.status === 401 || response.status === 404
      ? "Неверный или истёкший код."
      : "Сервер RepoScope недоступен. Попробуйте позже.";
    try {
      const payload = await response.json();
      if (typeof payload?.error === "string" && payload.error.trim()) message = payload.error.trim();
    } catch {
      // Keep default error message.
    }
    throw new Error(message);
  }
  const session = normalizeSession(await response.json());
  if (!session) throw new Error("Не удалось сохранить сессию.");
  await storageRemove(SYNC_MISS_STORAGE_KEY);
  await storageSet(AUTH_STORAGE_KEY, session);
  return session;
}

async function logoutSession(session) {
  const syncToken = session?.syncToken;
  currentAuth = null;
  syncAttempted = true;
  await storageRemove(AUTH_STORAGE_KEY);
  renderAuth(null);
  if (syncToken) {
    try {
      await fetch(SITE_ORIGIN + "/auth/client/logout", {
        method: "POST",
        credentials: "omit",
        headers: { Authorization: "Bearer " + syncToken },
        cache: "no-store",
        signal: AbortSignal.timeout(4000),
      });
    } catch {
      // Local logout succeeds even when the website server is offline.
    }
  }
}

function queryActiveTab() {
  const query = { active: true, currentWindow: true };
  if (globalThis.browser?.tabs?.query) {
    return globalThis.browser.tabs.query(query);
  }
  const chromeApi = globalThis.chrome;
  if (!chromeApi?.tabs?.query) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = tabs => {
      if (settled) return;
      settled = true;
      const err = chromeApi.runtime?.lastError;
      if (err) reject(new Error(err.message || String(err)));
      else resolve(Array.isArray(tabs) ? tabs : []);
    };
    try {
      const result = chromeApi.tabs.query(query);
      if (result && typeof result.then === "function") {
        result.then(finish, err => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
        return;
      }
    } catch {
      // Fallback to callback API on callback-only Chromium/Opera wrappers.
    }
    chromeApi.tabs.query(query, finish);
  });
}

function setStatus(text, tone = "") {
  status.textContent = text;
  status.className = tone ? "tone-" + tone : "";
}

async function analyzeTarget(target, auth) {
  // Do not forward tab URLs, private repository names or credentials to a proxy.
  if (!auth?.githubToken) {
    return analyze(target, AbortSignal.timeout(18000));
  }
  try {
    return await analyzeSession(target, AbortSignal.timeout(18000), auth.githubToken, true);
  } catch (error) {
    if (error?.status === 401 && auth.syncToken) {
      const refreshed = await refreshSyncedSession(auth, true);
      if (refreshed.status === "refreshed" && refreshed.session?.githubToken) {
        currentAuth = refreshed.session;
        renderAuth(currentAuth);
        return analyzeSession(target, AbortSignal.timeout(18000), currentAuth.githubToken, true);
      }
      if (refreshed.status === "revoked") {
        currentAuth = null;
        renderAuth(null);
        return analyze(target, AbortSignal.timeout(18000));
      }
    }
    throw error;
  }
}

function renderReport(report, { cachedAt = null } = {}) {
  const { score, repository, lastCommit, ci } = report;
  if (repository.private || repository.visibility === "internal") {
    open.href = site.href;
    open.textContent = "Открыть RepoScope ↗";
  } else {
    const link = new URL(site);
    link.searchParams.set("repo", repository.full_name);
    open.href = link.href;
    open.textContent = "Полный отчёт на сайте ↗";
  }
  byId("name").textContent = repository.full_name;

  const metaParts = [
    repository.private ? "Приватный" : "",
    repository.default_branch,
    repository.license?.spdx_id === "NOASSERTION" ? repository.license.name : repository.license?.spdx_id,
    repository.archived ? "В архиве" : "",
  ].filter(Boolean);
  meta.textContent = metaParts.join(" · ");
  meta.hidden = !metaParts.length;

  const tier = scoreTier(score.total);
  const aiMentions = Array.isArray(report.aiMentions) ? report.aiMentions : [];
  byId("ai-mention").hidden = !aiMentions.length;
  byId("ai-source").textContent = aiMentions.join(" · ");
  const scoreNode = byId("score");
  scoreNode.textContent = score.total == null ? "—" : score.total + "/100";
  scoreNode.style.setProperty("--score", (score.total ?? 0) + "%");
  scoreNode.style.setProperty("--ring-color", tier.color);
  grade.textContent = tier.label;
  grade.className = "grade-pill tone-" + tier.tone;
  grade.hidden = false;
  byId("coverage").textContent = "Доступно данных · " + score.coverage + "%";

  const statItems = [];
  if (Number.isFinite(repository.stargazers_count)) statItems.push(["Звёзды", number.format(repository.stargazers_count)]);
  if (Number.isFinite(repository.forks_count)) statItems.push(["Форки", number.format(repository.forks_count)]);
  statItems.push(["CI", ciSummary(ci)]);
  stats.replaceChildren(...statItems.map(([k, v]) => statCell(k, v)));
  stats.hidden = statItems.length < 2;

  byId("warning").textContent = (score.warnings ?? []).join(" ");
  byId("details").replaceChildren(...(score.breakdown ?? []).map(([label, points, max, info]) => {
    const row = document.createElement("div");
    row.className = "detail-row";
    row.title = info;
    const top = document.createElement("div");
    top.className = "detail-top";
    const title = document.createElement("dt");
    const value = document.createElement("dd");
    title.textContent = label;
    value.textContent = points == null ? "Нет данных" : points + " / " + max;
    top.append(title, value);
    const bar = document.createElement("div");
    bar.className = "detail-bar";
    const fill = document.createElement("span");
    const ratio = points == null || !max ? 0 : Math.max(0, Math.min(100, Math.round((points / max) * 100)));
    const fillTone = points == null ? "none" : ratio >= 80 ? "high" : ratio >= 45 ? "mid" : "low";
    fill.className = "detail-fill tone-" + fillTone;
    fill.style.setProperty("--fill", ratio + "%");
    bar.append(fill);
    row.append(top, bar);
    return row;
  }));
  byId("commit").textContent = Number.isFinite(Date.parse(lastCommit))
    ? "Последний коммит · " + new Date(lastCommit).toLocaleDateString("ru") : "";
  const isPrelim = score.total != null && score.preliminary;
  if (cachedAt != null) {
    setStatus(formatCacheStatus(cachedAt, isPrelim), isPrelim ? "prelim" : "");
  } else {
    setStatus(isPrelim ? "Предварительная оценка" : "", isPrelim ? "prelim" : "");
  }
  skeleton.hidden = true;
  byId("report").hidden = false;
}

async function check({ force = false } = {}) {
  const runId = ++activeRun;
  open.href = site.href;
  open.textContent = "Открыть RepoScope";
  retry.hidden = byId("report").hidden = true;
  meta.hidden = stats.hidden = grade.hidden = true;
  refresh.disabled = true;
  setStatus("Получаем данные GitHub…");
  const authPromise = loadSyncedSession();
  try {
    const [tab] = await queryActiveTab();
    if (runId !== activeRun) return;
    const target = activeRepository(tab?.url, parseTarget);
    if (!target) {
      skeleton.hidden = true;
      refresh.hidden = true;
      byId("name").textContent = "Проверка репозитория";
      setStatus("Откройте репозиторий на github.com и нажмите на значок RepoScope.", "hint");
      await authPromise;
      return;
    }
    byId("name").textContent = target.owner + "/" + target.repo;
    refresh.hidden = false;
    const auth = await authPromise;
    if (runId !== activeRun) return;
    if (!force) {
      const cached = await readCachedReport(target, auth);
      if (runId !== activeRun) return;
      if (cached) {
        renderReport(cached.report, { cachedAt: cached.cachedAt });
        return;
      }
    }
    skeleton.hidden = false;
    const report = await analyzeTarget(target, auth);
    if (runId !== activeRun) return;
    const effectiveAuth = currentAuth;
    renderReport(report);
    if (isPublicReport(report)) {
      await writeCachedReport(target, effectiveAuth, report);
    } else {
      await removeCachedReport(target, effectiveAuth);
    }
  } catch (error) {
    if (runId !== activeRun) return;
    skeleton.hidden = true;
    setStatus(
      error?.name === "TimeoutError" ? "GitHub не ответил вовремя." :
        error?.status ? error.message : "Не удалось прочитать вкладку или подключиться к GitHub.",
      "error"
    );
    retry.hidden = false;
  } finally {
    if (runId === activeRun) refresh.disabled = false;
  }
}

extLogin?.addEventListener("click", () => {
  syncAttempted = false;
  void storageRemove(SYNC_MISS_STORAGE_KEY);
});

toggleCode?.addEventListener("click", () => {
  if (!codeForm) return;
  const nextHidden = !codeForm.hidden;
  codeForm.hidden = nextHidden;
  toggleCode.setAttribute?.("aria-expanded", String(!nextHidden));
  setAuthError("");
  if (!nextHidden) codeInput?.focus?.();
});

codeForm?.addEventListener("submit", async event => {
  event?.preventDefault?.();
  setAuthError("");
  await storageRemove(SYNC_MISS_STORAGE_KEY);
  if (codeSubmit) codeSubmit.disabled = true;
  if (codeInput) codeInput.disabled = true;
  try {
    const session = await exchangePairingCode(codeInput?.value);
    currentAuth = session;
    syncAttempted = true;
    if (codeInput) codeInput.value = "";
    renderAuth(session);
    await check({ force: true });
  } catch (error) {
    setAuthError(error?.message || "Не удалось войти по коду.");
  } finally {
    if (codeSubmit) codeSubmit.disabled = false;
    if (codeInput) codeInput.disabled = false;
  }
});

extLogout?.addEventListener("click", async () => {
  extLogout.disabled = true;
  try {
    await logoutSession(currentAuth);
    await check({ force: true });
  } finally {
    extLogout.disabled = false;
  }
});

retry.addEventListener("click", () => check({ force: true }));
refresh.addEventListener("click", async () => {
  syncAttempted = false;
  await storageRemove(SYNC_MISS_STORAGE_KEY);
  await check({ force: true });
});
await check();
