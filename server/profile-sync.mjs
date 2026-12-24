import { createHash } from "node:crypto";
import { createClient } from "@redis/client";
import { valueHasSecret, readJson } from "./secrets.mjs";

export const PROFILE_TTL_SECONDS = 15_552_000; // 180 days
export const MAX_PROFILE_BYTES = 8192;
export const MAX_CRITERIA_BYTES = 4096;
export const MAX_BOOKMARKS = 30;
export const MAX_CRITERIA_RULES = 20;
export const MAX_LRU_USERS = 2000;

const ALLOWED_TOP_KEYS = new Set(["theme", "lang", "criteria", "bookmarks", "updatedAt"]);
const ALLOWED_THEMES = new Set(["dark", "light", "system"]);
const ALLOWED_LANGS = new Set(["ru", "en"]);
const ALLOWED_CRITERIA_KEYS = new Set(["preset", "weights", "extras", "rules", "custom"]);
const ALLOWED_RULE_KEYS = new Set(["id", "label", "type", "value", "weight", "enabled"]);

const REPO_RE = /^[A-Za-z0-9_.-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/;
const IDENT_RE = /^[A-Za-z0-9_-]{1,40}$/;
const EXTENSION_ORIGIN_RE = /^(?:chrome|moz)-extension:\/\/[A-Za-z0-9._-]+$/;

const BASE_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
};

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function profileError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

export function profileStorageKey(login) {
  return createHash("sha256")
    .update("rs:profile-sync:v1:" + String(login).trim().toLowerCase())
    .digest("hex");
}

function validateNumericMap(obj, allowBoolean, fieldName) {
  if (!isPlainObject(obj)) return { ok: false, status: 400, error: `Поле criteria.${fieldName} должно быть объектом.` };
  const entries = Object.entries(obj);
  if (entries.length > 20) return { ok: false, status: 400, error: `Слишком много записей в criteria.${fieldName}.` };
  const out = {};
  for (const [k, v] of entries) {
    if (!IDENT_RE.test(k)) return { ok: false, status: 400, error: `Недопустимый ключ в criteria.${fieldName}.` };
    if (allowBoolean && typeof v === "boolean") {
      out[k] = v;
    } else if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100) {
      out[k] = v;
    } else {
      return { ok: false, status: 400, error: `Недопустимое значение в criteria.${fieldName}.` };
    }
  }
  return { ok: true, value: out };
}

function validateRuleList(list, fieldName) {
  if (!Array.isArray(list)) return { ok: false, status: 400, error: `Поле criteria.${fieldName} должно быть массивом.` };
  if (list.length > MAX_CRITERIA_RULES) {
    return { ok: false, status: 400, error: `Максимум ${MAX_CRITERIA_RULES} правил в criteria.${fieldName}.` };
  }
  const out = [];
  for (const item of list) {
    if (!isPlainObject(item)) return { ok: false, status: 400, error: "Правило должно быть объектом." };
    for (const k of Object.keys(item)) {
      if (!ALLOWED_RULE_KEYS.has(k)) return { ok: false, status: 400, error: "Недопустимое поле правила." };
    }
    if (typeof item.type !== "string" || !IDENT_RE.test(item.type)) {
      return { ok: false, status: 400, error: "Недопустимый тип правила." };
    }
    const clean = { type: item.type };
    if (item.id !== undefined) {
      if (typeof item.id !== "string" || !item.id.trim() || item.id.length > 64) {
        return { ok: false, status: 400, error: "Недопустимый id правила." };
      }
      clean.id = item.id.trim();
    }
    if (item.label !== undefined) {
      if (typeof item.label !== "string" || item.label.length > 120) {
        return { ok: false, status: 400, error: "Недопустимое название правила." };
      }
      clean.label = item.label.trim();
    }
    if (item.value !== undefined) {
      const validStr = typeof item.value === "string" && item.value.length <= 200;
      const validNum = typeof item.value === "number" && Number.isFinite(item.value);
      const validBool = typeof item.value === "boolean";
      if (!validStr && !validNum && !validBool) {
        return { ok: false, status: 400, error: "Недопустимое значение правила." };
      }
      clean.value = item.value;
    }
    if (item.weight !== undefined) {
      if (typeof item.weight !== "number" || !Number.isFinite(item.weight) || item.weight < 0 || item.weight > 100) {
        return { ok: false, status: 400, error: "Недопустимый вес правила." };
      }
      clean.weight = item.weight;
    }
    if (item.enabled !== undefined) {
      if (typeof item.enabled !== "boolean") {
        return { ok: false, status: 400, error: "Недопустимый флаг правила." };
      }
      clean.enabled = item.enabled;
    }
    out.push(clean);
  }
  return { ok: true, value: out };
}

function validateCriteria(criteria) {
  if (!isPlainObject(criteria)) return { ok: false, status: 400, error: "Поле criteria должно быть объектом." };
  if (Buffer.byteLength(JSON.stringify(criteria), "utf8") > MAX_CRITERIA_BYTES) {
    return { ok: false, status: 400, error: "Поле criteria превышает лимит 4 КБ." };
  }
  for (const key of Object.keys(criteria)) {
    if (!ALLOWED_CRITERIA_KEYS.has(key)) {
      return { ok: false, status: 400, error: "Недопустимое поле в criteria." };
    }
  }
  const out = {};
  if (criteria.preset !== undefined) {
    if (typeof criteria.preset !== "string" || !IDENT_RE.test(criteria.preset)) {
      return { ok: false, status: 400, error: "Недопустимый пресет criteria." };
    }
    out.preset = criteria.preset;
  }
  if (criteria.weights !== undefined) {
    const res = validateNumericMap(criteria.weights, false, "weights");
    if (!res.ok) return res;
    out.weights = res.value;
  }
  if (criteria.extras !== undefined) {
    const res = validateNumericMap(criteria.extras, true, "extras");
    if (!res.ok) return res;
    out.extras = res.value;
  }
  if (criteria.rules !== undefined) {
    const res = validateRuleList(criteria.rules, "rules");
    if (!res.ok) return res;
    out.rules = res.value;
  }
  if (criteria.custom !== undefined) {
    const res = validateRuleList(criteria.custom, "custom");
    if (!res.ok) return res;
    out.custom = res.value;
  }
  return { ok: true, value: out };
}

function validateBookmarks(bookmarks) {
  if (!Array.isArray(bookmarks)) return { ok: false, status: 400, error: "Поле bookmarks должно быть массивом." };
  if (bookmarks.length > MAX_BOOKMARKS) {
    return { ok: false, status: 400, error: `Максимум ${MAX_BOOKMARKS} закладок.` };
  }
  const seen = new Set();
  const out = [];
  for (const item of bookmarks) {
    if (typeof item !== "string" || !REPO_RE.test(item)) {
      return { ok: false, status: 400, error: "Недопустимый формат репозитория в bookmarks." };
    }
    const [owner, repo] = item.split("/");
    if (owner === "." || owner === ".." || repo === "." || repo === "..") {
      return { ok: false, status: 400, error: "Недопустимый формат репозитория в bookmarks." };
    }
    const norm = item.toLowerCase();
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(item);
    }
  }
  return { ok: true, value: out };
}

export function validateProfilePayload(data) {
  if (!isPlainObject(data)) {
    return { ok: false, status: 400, error: "Ожидается объект профиля." };
  }
  let serialized;
  try {
    serialized = JSON.stringify(data);
  } catch {
    return { ok: false, status: 400, error: "Неверный формат профиля." };
  }
  if (typeof serialized !== "string" || Buffer.byteLength(serialized, "utf8") > MAX_PROFILE_BYTES) {
    return { ok: false, status: 413, error: "Профиль превышает лимит 8 КБ." };
  }
  if (valueHasSecret(data)) {
    return { ok: false, status: 400, error: "Профиль содержит секрет." };
  }
  for (const key of Object.keys(data)) {
    if (!ALLOWED_TOP_KEYS.has(key)) {
      return { ok: false, status: 400, error: "Недопустимое поле профиля." };
    }
  }

  const profile = {};
  if (data.theme !== undefined) {
    if (typeof data.theme !== "string" || !ALLOWED_THEMES.has(data.theme)) {
      return { ok: false, status: 400, error: "Недопустимая тема." };
    }
    profile.theme = data.theme;
  }
  if (data.lang !== undefined) {
    if (typeof data.lang !== "string" || !ALLOWED_LANGS.has(data.lang)) {
      return { ok: false, status: 400, error: "Недопустимый язык." };
    }
    profile.lang = data.lang;
  }
  if (data.criteria !== undefined) {
    const res = validateCriteria(data.criteria);
    if (!res.ok) return res;
    profile.criteria = res.value;
  }
  if (data.bookmarks !== undefined) {
    const res = validateBookmarks(data.bookmarks);
    if (!res.ok) return res;
    profile.bookmarks = res.value;
  }
  return { ok: true, profile };
}

function extensionCors(req) {
  const origin = req?.headers?.origin;
  if (typeof origin !== "string" || !EXTENSION_ORIGIN_RE.test(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Headers": "Content-Type, X-RepoScope, Authorization",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Vary": "Origin",
    "Cross-Origin-Resource-Policy": "cross-origin",
  };
}

function reply(res, status, data, extra = {}) {
  res.writeHead(status, {
    ...BASE_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    ...extra,
  });
  res.end(JSON.stringify(data));
}

function toJsonRequest(req) {
  if (typeof req?.headers?.get === "function" && typeof req?.body?.getReader === "function") {
    return req;
  }
  const headers = new Headers();
  for (const [key, val] of Object.entries(req?.headers ?? {})) {
    if (typeof val === "string") headers.set(key, val);
    else if (Array.isArray(val)) {
      for (const item of val) if (typeof item === "string") headers.append(key, item);
    }
  }
  if (!req || typeof req[Symbol.asyncIterator] !== "function") {
    return { headers, body: null };
  }
  const iter = req[Symbol.asyncIterator]();
  const body = new ReadableStream({
    async pull(controller) {
      const { value, done } = await iter.next();
      if (done) controller.close();
      else controller.enqueue(typeof value === "string" ? Buffer.from(value, "utf8") : value);
    },
    async cancel() {
      await iter.return?.();
    },
  });
  return { headers, body };
}

export function createProfileSync(env = {}, options = {}) {
  const maxUsers = Number.isInteger(options.maxUsers) && options.maxUsers > 0 ? options.maxUsers : MAX_LRU_USERS;
  const ttlSeconds = Number.isInteger(options.ttlSeconds) && options.ttlSeconds > 0 ? options.ttlSeconds : PROFILE_TTL_SECONDS;
  const ttlMs = ttlSeconds * 1000;

  const ownedClient = !options.client && Boolean(env?.QUOTA_URL);
  const client = options.client ?? (ownedClient
    ? createClient({
      ...(env.QUOTA_URL.startsWith("unix:") ? {} : { url: env.QUOTA_URL }),
      disableOfflineQueue: true,
      commandsQueueMaxLength: 100,
      socket: {
        ...(env.QUOTA_URL.startsWith("unix:") ? { path: env.QUOTA_URL.slice(5) } : {}),
        connectTimeout: 2000,
        reconnectStrategy: n => Math.min(1000 + n * 500, 15000),
      },
    })
    : null);

  if (ownedClient && client) {
    client.on("error", () => {});
    client.connect().catch(() => {});
  }

  const memory = new Map();

  function lruGet(key) {
    const entry = memory.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      memory.delete(key);
      return null;
    }
    memory.delete(key);
    memory.set(key, entry);
    return structuredClone(entry.profile);
  }

  function lruSet(key, profile) {
    memory.delete(key);
    memory.set(key, { profile: structuredClone(profile), expiresAt: Date.now() + ttlMs });
    while (memory.size > maxUsers) {
      const oldest = memory.keys().next().value;
      memory.delete(oldest);
    }
  }

  function redisRunner() {
    if (!client || client.isReady === false) return null;
    return typeof client.withCommandOptions === "function"
      ? client.withCommandOptions({ timeout: 2000 })
      : client;
  }

  async function getProfile(login) {
    if (typeof login !== "string" || !login.trim()) return null;
    const key = profileStorageKey(login);
    const runner = redisRunner();
    if (runner) {
      try {
        const raw = await runner.get(key);
        if (typeof raw === "string" && raw) {
          const parsed = JSON.parse(raw);
          if (isPlainObject(parsed) && !valueHasSecret(parsed)) {
            lruSet(key, parsed);
            return structuredClone(parsed);
          }
        }
        return null;
      } catch {
        // Fall back to in-memory LRU when Valkey errors or times out.
      }
    }
    return lruGet(key);
  }

  async function saveProfile(login, payload) {
    if (typeof login !== "string" || !login.trim()) {
      throw profileError("Требуется вход через GitHub.", 401);
    }
    const checked = validateProfilePayload(payload);
    if (!checked.ok) throw profileError(checked.error, checked.status);

    const existing = (await getProfile(login)) || {};
    const merged = {
      ...existing,
      ...checked.profile,
      updatedAt: new Date().toISOString(),
    };
    const serialized = JSON.stringify(merged);
    if (Buffer.byteLength(serialized, "utf8") > MAX_PROFILE_BYTES) {
      throw profileError("Профиль превышает лимит 8 КБ.", 413);
    }
    if (valueHasSecret(merged)) {
      throw profileError("Профиль содержит секрет.", 400);
    }

    const key = profileStorageKey(login);
    lruSet(key, merged);
    const runner = redisRunner();
    if (runner) {
      try {
        await runner.set(key, serialized, { EX: ttlSeconds });
      } catch {
        // Already persisted to in-memory LRU fallback.
      }
    }
    return structuredClone(merged);
  }

  async function handle(req, res, url, authUser) {
    const cors = extensionCors(req);
    const method = req?.method;

    if (method === "OPTIONS") {
      res.writeHead(204, { ...BASE_HEADERS, ...cors });
      res.end();
      return;
    }

    if (method !== "GET" && method !== "POST") {
      return reply(res, 405, { error: "Метод не поддерживается." }, {
        ...cors,
        Allow: "GET, POST, OPTIONS",
      });
    }

    const login = typeof authUser?.login === "string" ? authUser.login.trim() : "";
    if (!login) {
      return reply(res, 401, { error: "Требуется вход через GitHub." }, cors);
    }

    if (method === "GET") {
      const stored = await getProfile(login);
      return reply(res, 200, { synced: true, login, profile: stored || {} }, cors);
    }

    const parsed = await readJson(toJsonRequest(req), MAX_PROFILE_BYTES);
    if (parsed.error) {
      return reply(res, parsed.status, { error: parsed.error }, cors);
    }
    try {
      const merged = await saveProfile(login, parsed.data);
      return reply(res, 200, { synced: true, login, profile: merged }, cors);
    } catch (err) {
      const status = Number.isInteger(err?.status) ? err.status : 500;
      const error = status < 500 ? err.message : "Не удалось сохранить профиль.";
      return reply(res, status, { error }, cors);
    }
  }

  function close() {
    if (ownedClient && client?.isOpen) client.destroy();
  }

  return { handle, getProfile, saveProfile, close };
}
