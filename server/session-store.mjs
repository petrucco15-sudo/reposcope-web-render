import { createHash } from "node:crypto";
import { createClient } from "@redis/client";

const DEFAULT_TIMEOUT_MS = 1500;
const MAX_REVOKED = 50000;
const MAX_TEMP = 2000;
const VALID_NS_RE = /^[a-z0-9_-]{1,32}$/i;

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function normalizeTtl(ttlSec) {
  const n = Math.ceil(Number(ttlSec));
  return Number.isFinite(n) && n > 0 ? n : 1;
}

async function runWithTimeout(fn, timeoutMs) {
  let timer;
  const work = Promise.resolve().then(fn);
  work.catch(() => {});
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Session store timeout")), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function buildRedisClient(quotaUrl) {
  if (typeof quotaUrl !== "string" || !quotaUrl.trim()) return null;
  try {
    const isUnix = quotaUrl.startsWith("unix:");
    const client = createClient({
      ...(isUnix ? {} : { url: quotaUrl }),
      disableOfflineQueue: true,
      commandsQueueMaxLength: 100,
      socket: {
        ...(isUnix ? { path: quotaUrl.slice(5) } : {}),
        connectTimeout: 2000,
        reconnectStrategy: n => Math.min(1000 + n * 500, 15000),
      },
    });
    client.on("error", () => {});
    client.connect().catch(() => {});
    return client;
  } catch {
    return null;
  }
}

export function createSessionStore(env = {}, options = {}) {
  const commandTimeoutMs = Number.isFinite(options.commandTimeoutMs) && options.commandTimeoutMs > 0
    ? options.commandTimeoutMs
    : DEFAULT_TIMEOUT_MS;

  const client = options.client || env?.__sessionRedisClient || buildRedisClient(env?.QUOTA_URL);
  const revoked = new Map();
  const temp = new Map();

  function sweep() {
    const now = Date.now();
    for (const [k, until] of revoked) {
      if (until <= now) revoked.delete(k);
    }
    for (const [k, entry] of temp) {
      if (entry.until <= now) temp.delete(k);
    }
  }

  const sweepTimer = setInterval(sweep, 60000);
  sweepTimer.unref();

  function cmdClient() {
    if (!client || !client.isReady) return null;
    return typeof client.withCommandOptions === "function"
      ? client.withCommandOptions({ timeout: commandTimeoutMs })
      : client;
  }

  async function revoke(sid, ttlSec) {
    if (typeof sid !== "string" || !sid) return false;
    const ttl = normalizeTtl(ttlSec);
    const hash = sha256(sid);
    if (revoked.size >= MAX_REVOKED) {
      sweep();
      if (revoked.size >= MAX_REVOKED) revoked.delete(revoked.keys().next().value);
    }
    revoked.set(hash, Date.now() + ttl * 1000);

    const cmd = cmdClient();
    if (cmd) {
      try {
        await runWithTimeout(
          () => cmd.set("rs:auth:revoked:" + hash, "1", { EX: ttl }),
          commandTimeoutMs,
        );
      } catch {
        // Fall back gracefully to in-memory revocation map
      }
    }
    return true;
  }

  async function isRevoked(sid) {
    if (typeof sid !== "string" || !sid) return false;
    const hash = sha256(sid);
    const until = revoked.get(hash);
    if (until !== undefined) {
      if (until > Date.now()) return true;
      revoked.delete(hash);
    }

    const cmd = cmdClient();
    if (!cmd) return false;
    try {
      const exists = await runWithTimeout(
        () => cmd.exists("rs:auth:revoked:" + hash),
        commandTimeoutMs,
      );
      return Number(exists) > 0;
    } catch {
      return false;
    }
  }

  async function putTemp(namespace, key, payload, ttlSec) {
    if (typeof namespace !== "string" || !VALID_NS_RE.test(namespace)) return false;
    if (typeof key !== "string" || !key || payload === undefined) return false;
    const ttl = normalizeTtl(ttlSec);
    const hash = sha256(key);
    const memKey = namespace + ":" + hash;
    const redisKey = "rs:auth:" + namespace + ":" + hash;
    const serialized = JSON.stringify(payload);

    if (temp.size >= MAX_TEMP) {
      sweep();
      if (temp.size >= MAX_TEMP) temp.delete(temp.keys().next().value);
    }
    const entry = {
      data: serialized,
      until: Date.now() + ttl * 1000,
      persisted: false,
    };
    temp.set(memKey, entry);

    const cmd = cmdClient();
    if (cmd) {
      try {
        await runWithTimeout(
          () => cmd.set(redisKey, serialized, { EX: ttl }),
          commandTimeoutMs,
        );
        entry.persisted = true;
      } catch {
        // Fall back gracefully to in-memory entry
      }
    }
    return true;
  }

  async function takeTemp(namespace, key) {
    if (typeof namespace !== "string" || !VALID_NS_RE.test(namespace)) return null;
    if (typeof key !== "string" || !key) return null;
    const hash = sha256(key);
    const memKey = namespace + ":" + hash;
    const redisKey = "rs:auth:" + namespace + ":" + hash;

    const memEntry = temp.get(memKey);
    temp.delete(memKey);

    const parse = raw => {
      if (typeof raw !== "string") return null;
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    };
    const fromMemory = () => (memEntry && memEntry.until > Date.now() ? parse(memEntry.data) : null);

    const cmd = cmdClient();
    if (cmd) {
      try {
        const raw = await runWithTimeout(
          () => (typeof cmd.getDel === "function" ? cmd.getDel(redisKey) : cmd.GETDEL(redisKey)),
          commandTimeoutMs,
        );
        if (typeof raw === "string") return parse(raw);
        if (memEntry && !memEntry.persisted && memEntry.until > Date.now()) {
          return parse(memEntry.data);
        }
        return null;
      } catch {
        return fromMemory();
      }
    }
    return fromMemory();
  }

  function close() {
    clearInterval(sweepTimer);
    try {
      if (client?.isOpen && typeof client.destroy === "function") client.destroy();
    } catch {}
  }

  return {
    revoke,
    isRevoked,
    putTemp,
    takeTemp,
    sweep,
    close,
  };
}
