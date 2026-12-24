import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { createSessionStore } from "../server/session-store.mjs";
import { createLogin } from "../server/login.mjs";

const origin = "https://example.test";
const baseEnv = {
  SITE_URL: origin,
  GITHUB_CLIENT_ID: "test",
  GITHUB_CLIENT_SECRET: "testSecret",
  GITHUB_APP_SLUG: "app",
  SESSION_SECRET: "valkey-test-secret",
};

function createMockValkeyBackend() {
  const entries = new Map();
  const ops = [];

  function liveEntry(key) {
    const entry = entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      entries.delete(key);
      return null;
    }
    return entry;
  }

  function createClient({ failMode = null, delayMs = 0, ready = true } = {}) {
    const client = {
      isReady: ready,
      isOpen: true,
      destroyed: false,
      withCommandOptions(opts) {
        ops.push({ cmd: "withCommandOptions", opts });
        return client;
      },
      async set(key, value, opts = {}) {
        ops.push({ cmd: "set", key, value, opts });
        if (delayMs > 0) await new Promise(r => setTimeout(r, delayMs));
        if (failMode === "throw") throw new Error("Valkey write failed");
        const ex = Number(opts.EX || 60);
        entries.set(key, { value: String(value), expiresAt: Date.now() + ex * 1000 });
        return "OK";
      },
      async exists(key) {
        ops.push({ cmd: "exists", key });
        if (delayMs > 0) await new Promise(r => setTimeout(r, delayMs));
        if (failMode === "throw") throw new Error("Valkey exists failed");
        return liveEntry(key) ? 1 : 0;
      },
      async getDel(key) {
        ops.push({ cmd: "getDel", key });
        if (delayMs > 0) await new Promise(r => setTimeout(r, delayMs));
        if (failMode === "throw") throw new Error("Valkey getDel failed");
        const entry = liveEntry(key);
        entries.delete(key);
        return entry ? entry.value : null;
      },
      destroy() {
        client.isOpen = false;
        client.isReady = false;
        client.destroyed = true;
      },
    };
    return client;
  }

  return { entries, ops, createClient };
}

function makeHarness(config) {
  const handler = createLogin(config);
  const send = async (path, cookie = "", method = "GET", body = "", source = origin, extraHeaders = {}) => {
    const reqHeaders = { cookie, origin: source, "x-reposcope": "1", ...extraHeaders };
    if (source === null) delete reqHeaders.origin;
    const req = Object.assign(Readable.from(body === "" ? [] : [body]), { method, headers: reqHeaders });
    const res = new Readable({ read() {} });
    res.writeHead = (status, headers) => Object.assign(res, { status, headers });
    res.end = text => { res.data = text ? JSON.parse(text) : null; };
    await handler(req, res, new URL("/auth/" + path, origin));
    return res;
  };
  return { handler, send };
}

test("in-memory fallback handles revocation, expiry, single-use temp codes, and sweep", async t => {
  let now = 1_700_000_000_000;
  t.mock.method(Date, "now", () => now);

  const store = createSessionStore({});
  try {
    assert.equal(await store.isRevoked("sid-1"), false);
    assert.equal(await store.revoke("sid-1", 60), true);
    assert.equal(await store.isRevoked("sid-1"), true);
    assert.equal(await store.isRevoked("sid-2"), false);

    assert.equal(await store.putTemp("handoff", "code-1", { sealed: "abc" }, 30), true);
    assert.equal(await store.putTemp("pairing", "code-1", "sealed-pair", 30), true);
    // Namespaces are isolated and each takeTemp is strictly single-use
    assert.deepEqual(await store.takeTemp("handoff", "code-1"), { sealed: "abc" });
    assert.equal(await store.takeTemp("handoff", "code-1"), null);
    assert.equal(await store.takeTemp("pairing", "code-1"), "sealed-pair");
    assert.equal(await store.takeTemp("pairing", "code-1"), null);

    // Expiry behavior + sweep
    await store.putTemp("handoff", "expiring", "payload", 10);
    now += 11_000;
    store.sweep();
    assert.equal(await store.takeTemp("handoff", "expiring"), null);
    assert.equal(await store.isRevoked("sid-1"), true);

    now += 60_000;
    store.sweep();
    assert.equal(await store.isRevoked("sid-1"), false);
  } finally {
    store.close();
  }
});

test("Valkey persistence shares revocations and atomic GETDEL codes across store instances", async () => {
  const backend = createMockValkeyBackend();
  const client1 = backend.createClient();
  const client2 = backend.createClient();
  const store1 = createSessionStore({}, { client: client1 });
  const store2 = createSessionStore({}, { client: client2 });

  try {
    const rawSid = "raw-session-id-secret";
    const rawCode = "one-time-handoff-code";
    const sidHash = createHash("sha256").update(rawSid).digest("hex");
    const codeHash = createHash("sha256").update(rawCode).digest("hex");

    await store1.revoke(rawSid, 3600);
    assert.ok(backend.entries.has("rs:auth:revoked:" + sidHash));
    assert.equal(backend.entries.get("rs:auth:revoked:" + sidHash).value, "1");
    for (const k of backend.entries.keys()) {
      assert.ok(!k.includes(rawSid), "raw sid must never be used as a Valkey key");
    }

    // Separate instance sees the revocation via Valkey EXISTS
    assert.equal(await store2.isRevoked(rawSid), true);
    assert.equal(await store2.isRevoked("other-sid"), false);

    // Separate instance consumes one-time code via Valkey GETDEL; original instance cannot replay it
    await store1.putTemp("handoff", rawCode, "sealed-blob-1", 120);
    assert.ok(backend.entries.has("rs:auth:handoff:" + codeHash));
    for (const k of backend.entries.keys()) {
      assert.ok(!k.includes(rawCode), "raw temp code must never be used as a Valkey key");
    }

    assert.equal(await store2.takeTemp("handoff", rawCode), "sealed-blob-1");
    assert.equal(await store2.takeTemp("handoff", rawCode), null);
    // Replay on store1 (which also had an in-memory copy) must still return null because Valkey persisted it
    assert.equal(await store1.takeTemp("handoff", rawCode), null);

    // Command timeout option is passed through to @redis/client
    assert.ok(backend.ops.some(op => op.cmd === "withCommandOptions" && op.opts.timeout === 1500));
  } finally {
    store1.close();
    store2.close();
  }

  assert.equal(client1.destroyed, true);
  assert.equal(client2.destroyed, true);
});

test("createLogin persists revocations, handoffs, and pairing codes across restarts without plaintext tokens in Valkey", async t => {
  const backend = createMockValkeyBackend();
  const s1 = makeHarness({ ...baseEnv, __sessionRedisClient: backend.createClient() });
  const s2 = makeHarness({ ...baseEnv, __sessionRedisClient: backend.createClient() });

  const accessToken = "ghu_super_secret_token_999";
  const refreshToken = "ghr_super_secret_refresh_999";

  t.mock.method(globalThis, "fetch", async url => {
    if (url === "https://github.com/login/oauth/access_token") {
      return Response.json({
        access_token: accessToken,
        token_type: "bearer",
        expires_in: 28800,
        refresh_token: refreshToken,
        refresh_token_expires_in: 15552000,
      });
    }
    const p = new URL(url).pathname;
    if (p === "/user") return Response.json({ login: "valkeyuser", avatar_url: "https://avatars.githubusercontent.com/u/5" });
    return Response.json([]);
  });

  try {
    // Sign in on server 1 via desktop connect flow
    const desktopState = "desktop_restart_state_012345";
    const connect = await s1.send(`desktop/connect?port=44111&state=${desktopState}`);
    const ghState = new URL(connect.headers.Location).searchParams.get("state");
    const loginCookie = connect.headers["Set-Cookie"].split(";")[0];
    const cb = await s1.send(`github/callback?code=ok1&state=${ghState}`, loginCookie);
    const handoffCode = new URL(cb.headers.Location).searchParams.get("code");
    const webCookie = cb.headers["Set-Cookie"][1].split(";")[0];

    // Create pairing code on server 1 as well
    const pair = await s1.send("sync/code", webCookie, "POST");
    assert.equal(pair.status, 200);
    const pairingCode = pair.data.pairingCode;

    // Verify zero plaintext GitHub tokens exist in Valkey storage
    const rawDump = JSON.stringify([...backend.entries.entries()]);
    assert.ok(!rawDump.includes(accessToken), "raw GitHub access token must never be stored unencrypted in Valkey");
    assert.ok(!rawDump.includes(refreshToken), "raw GitHub refresh token must never be stored unencrypted in Valkey");

    // Exchange handoff code on server 2 (simulated restart!) -> works once, fails on replay
    const ex1 = await s2.send("desktop/exchange", "", "POST", JSON.stringify({ code: handoffCode, state: desktopState }), null);
    assert.equal(ex1.status, 200);
    assert.equal(ex1.data.login, "valkeyuser");
    assert.equal(ex1.data.githubToken, accessToken);
    const syncToken = ex1.data.syncToken;
    assert.equal(
      (await s1.send("desktop/exchange", "", "POST", JSON.stringify({ code: handoffCode, state: desktopState }), null)).status,
      401,
    );

    // Exchange pairing code on server 2 -> works once, fails on replay
    const ex2 = await s2.send("desktop/exchange", "", "POST", JSON.stringify({ pairingCode }), null);
    assert.equal(ex2.status, 200);
    assert.equal(ex2.data.login, "valkeyuser");
    assert.equal(
      (await s2.send("desktop/exchange", "", "POST", JSON.stringify({ pairingCode }), null)).status,
      401,
    );

    // verifyRequestSession & resolveClientToken authenticate BOTH web cookie and Bearer syncToken
    const webAuth = await s2.handler.verifyRequestSession({ headers: { cookie: webCookie } });
    assert.equal(webAuth?.login, "valkeyuser");
    assert.equal(webAuth?.kind, "web");
    assert.ok(webAuth?.sid);

    const clientAuth = await s2.handler.verifyRequestSession({ headers: { authorization: "Bearer " + syncToken } });
    assert.equal(clientAuth?.login, "valkeyuser");
    assert.equal(clientAuth?.kind, "client");
    assert.equal(clientAuth?.sid, webAuth.sid);

    const resolved = await s2.handler.resolveClientToken("Bearer " + syncToken);
    assert.equal(resolved?.login, "valkeyuser");
    assert.equal(await s2.handler.resolveClientToken("Basic not-a-bearer"), null);
    assert.equal(await s2.handler.verifyRequestSession({ headers: {} }), null);

    // Revoke session on server 1 -> server 2 immediately rejects BOTH web cookie and client syncToken
    const out = await s1.send("logout", webCookie, "POST");
    assert.equal(out.status, 200);

    assert.equal((await s2.send("session", webCookie)).data.login, undefined);
    assert.equal((await s2.send("client/refresh", "", "POST", "", null, { authorization: "Bearer " + syncToken })).status, 401);
    assert.equal(await s2.handler.verifyRequestSession({ headers: { cookie: webCookie } }), null);
    assert.equal(await s2.handler.verifyRequestSession({ headers: { authorization: "Bearer " + syncToken } }), null);
  } finally {
    s1.handler.close();
    s2.handler.close();
  }
});

test("graceful degradation when Valkey throws errors, times out, or is offline", async t => {
  const failingBackend = createMockValkeyBackend();
  const errorStore = createSessionStore({}, { client: failingBackend.createClient({ failMode: "throw" }) });
  const slowStore = createSessionStore(
    {},
    { client: failingBackend.createClient({ delayMs: 200 }), commandTimeoutMs: 25 },
  );
  const offlineStore = createSessionStore({}, { client: failingBackend.createClient({ ready: false }) });

  try {
    // Erroring Valkey never throws and falls back cleanly to in-memory store
    assert.equal(await errorStore.revoke("sid-err", 60), true);
    assert.equal(await errorStore.isRevoked("sid-err"), true);
    assert.equal(await errorStore.isRevoked("sid-unknown"), false);
    assert.equal(await errorStore.putTemp("handoff", "c-err", "sealed-err", 60), true);
    assert.equal(await errorStore.takeTemp("handoff", "c-err"), "sealed-err");
    assert.equal(await errorStore.takeTemp("handoff", "c-err"), null);

    // Slow/hanging Valkey respects command timeout and falls back cleanly
    assert.equal(await slowStore.revoke("sid-slow", 60), true);
    assert.equal(await slowStore.isRevoked("sid-slow"), true);
    assert.equal(await slowStore.isRevoked("sid-slow-miss"), false);
    assert.equal(await slowStore.putTemp("pairing", "c-slow", "sealed-slow", 60), true);
    assert.equal(await slowStore.takeTemp("pairing", "c-slow"), "sealed-slow");

    // Offline Valkey (isReady=false) falls back cleanly
    assert.equal(await offlineStore.revoke("sid-off", 60), true);
    assert.equal(await offlineStore.isRevoked("sid-off"), true);
    assert.equal(await offlineStore.putTemp("handoff", "c-off", "sealed-off", 60), true);
    assert.equal(await offlineStore.takeTemp("handoff", "c-off"), "sealed-off");

    // createLogin continues functioning cleanly even when Valkey throws on every command
    t.mock.method(globalThis, "fetch", async url => {
      if (url === "https://github.com/login/oauth/access_token") {
        return Response.json({ access_token: "ghu_outage_ok", token_type: "bearer" });
      }
      if (new URL(url).pathname === "/user") return Response.json({ login: "resilient" });
      return Response.json([]);
    });

    const resilient = makeHarness({ ...baseEnv, __sessionRedisClient: failingBackend.createClient({ failMode: "throw" }) });
    try {
      const start = await resilient.send("github");
      const state = new URL(start.headers.Location).searchParams.get("state");
      const done = await resilient.send(`github/callback?code=r1&state=${state}`, start.headers["Set-Cookie"].split(";")[0]);
      const webCookie = done.headers["Set-Cookie"][1].split(";")[0];

      assert.equal((await resilient.send("session", webCookie)).data.login, "resilient");
      const pair = await resilient.send("sync/code", webCookie, "POST");
      assert.equal(pair.status, 200);
      const ex = await resilient.send("desktop/exchange", "", "POST", JSON.stringify({ pairingCode: pair.data.pairingCode }), null);
      assert.equal(ex.status, 200);
      assert.equal(ex.data.login, "resilient");

      assert.equal((await resilient.send("logout", webCookie, "POST")).status, 200);
      assert.equal((await resilient.send("session", webCookie)).data.login, undefined);
    } finally {
      resilient.handler.close();
    }
  } finally {
    errorStore.close();
    slowStore.close();
    offlineStore.close();
  }
});
