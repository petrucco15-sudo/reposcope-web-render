import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import {
  createProfileSync,
  validateProfilePayload,
  profileStorageKey,
  PROFILE_TTL_SECONDS,
} from "../server/profile-sync.mjs";

function makeHarness(sync) {
  return async ({
    method = "GET",
    body,
    headers = {},
    authUser = null,
    path = "/api/profile",
  } = {}) => {
    const reqHeaders = { ...headers };
    let chunks = [];
    if (body !== undefined) {
      const raw = typeof body === "string" ? body : JSON.stringify(body);
      chunks = [raw];
      if (!Object.keys(reqHeaders).some(k => k.toLowerCase() === "content-type")) {
        reqHeaders["content-type"] = "application/json";
      }
    }
    const req = Object.assign(Readable.from(chunks), { method, headers: reqHeaders });
    const res = {
      status: 0,
      headers: {},
      raw: "",
      data: null,
      writeHead(status, outHeaders) {
        this.status = status;
        this.headers = outHeaders || {};
      },
      end(text = "") {
        this.raw = typeof text === "string" ? text : Buffer.from(text).toString("utf8");
        this.data = this.raw ? JSON.parse(this.raw) : null;
      },
    };
    await sync.handle(req, res, new URL(path, "https://reposcope.test"), authUser);
    return res;
  };
}

function createFakeValkey(store = new Map(), meta = new Map()) {
  return {
    isReady: true,
    withCommandOptions() {
      return this;
    },
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async set(key, value, opts = {}) {
      store.set(key, value);
      meta.set(key, opts);
      return "OK";
    },
  };
}

test("validateProfilePayload accepts valid theme, lang, criteria, and deduplicated bookmarks", () => {
  const res = validateProfilePayload({
    theme: "dark",
    lang: "ru",
    criteria: {
      preset: "production",
      weights: { activity: 20, ci: 28, tests: 20 },
      extras: { security: 8, docker: true },
      rules: [
        { id: "r1", label: "Есть Dockerfile", type: "file", value: "Dockerfile", weight: 10 },
        { type: "no_ai", weight: 5, enabled: true },
      ],
    },
    bookmarks: [
      "facebook/react",
      "Facebook/React",
      "vercel/next.js",
      "org_1/repo-2.0",
    ],
    updatedAt: "1999-01-01T00:00:00.000Z",
  });

  assert.equal(res.ok, true);
  assert.equal(res.profile.theme, "dark");
  assert.equal(res.profile.lang, "ru");
  assert.equal(res.profile.criteria.preset, "production");
  assert.equal(res.profile.criteria.rules.length, 2);
  assert.deepEqual(res.profile.bookmarks, [
    "facebook/react",
    "vercel/next.js",
    "org_1/repo-2.0",
  ]);
  assert.equal("updatedAt" in res.profile, false);
});

test("validateProfilePayload rejects oversized payloads, secrets, bad fields, invalid repos, and >30 bookmarks", () => {
  // > 8192 bytes total
  const oversized = validateProfilePayload({
    theme: "dark",
    criteria: {
      preset: "custom",
      rules: Array.from({ length: 20 }, (_, i) => ({
        id: "rule-" + i,
        label: "L".repeat(100),
        type: "file",
        value: "v".repeat(200),
        weight: 10,
      })),
    },
    bookmarks: Array.from({ length: 30 }, (_, i) => `owner-${i}/${"r".repeat(90)}`),
  });
  assert.equal(oversized.ok, false);
  assert.equal(oversized.status, 413);

  // criteria > 4096 bytes
  const bigCriteria = validateProfilePayload({
    criteria: {
      preset: "custom",
      rules: Array.from({ length: 20 }, (_, i) => ({
        id: "rule-" + i,
        label: "L".repeat(80),
        type: "file",
        value: "x".repeat(180),
      })),
    },
  });
  assert.equal(bigCriteria.ok, false);
  assert.equal(bigCriteria.status, 400);

  // > 20 rules in criteria
  const tooManyRules = validateProfilePayload({
    criteria: {
      rules: Array.from({ length: 21 }, (_, i) => ({ id: "r" + i, type: "file", value: "README.md" })),
    },
  });
  assert.equal(tooManyRules.ok, false);
  assert.equal(tooManyRules.status, 400);

  // Secret token (ghp_...)
  const secretInCriteria = validateProfilePayload({
    theme: "dark",
    criteria: {
      rules: [{ type: "file", value: "ghp_1234567890abcdefghijklmnop123456" }],
    },
  });
  assert.equal(secretInCriteria.ok, false);
  assert.equal(secretInCriteria.status, 400);

  // Secret smuggled in updatedAt
  const secretInTimestamp = validateProfilePayload({
    updatedAt: "Bearer supersecretvalue1234567890",
  });
  assert.equal(secretInTimestamp.ok, false);
  assert.equal(secretInTimestamp.status, 400);

  // Unknown top-level key
  const unknownField = validateProfilePayload({ theme: "light", admin: true });
  assert.equal(unknownField.ok, false);
  assert.equal(unknownField.status, 400);

  // Invalid theme / lang
  assert.equal(validateProfilePayload({ theme: "neon" }).ok, false);
  assert.equal(validateProfilePayload({ lang: "de" }).ok, false);

  // Invalid repo formats
  for (const badRepo of [
    "https://github.com/facebook/react",
    "facebook",
    "facebook/react/issues",
    "../react",
    "facebook/..",
    "facebook/re act",
    "",
  ]) {
    const res = validateProfilePayload({ bookmarks: [badRepo] });
    assert.equal(res.ok, false, `Expected invalid repo to fail: ${badRepo}`);
    assert.equal(res.status, 400);
  }

  // > 30 bookmarks
  const tooManyBookmarks = validateProfilePayload({
    bookmarks: Array.from({ length: 31 }, (_, i) => `owner/repo-${i}`),
  });
  assert.equal(tooManyBookmarks.ok, false);
  assert.equal(tooManyBookmarks.status, 400);
});

test("HTTP handler enforces auth (401), methods (405), CORS (OPTIONS), and GET/POST merge semantics", async () => {
  const sync = createProfileSync();
  const send = makeHarness(sync);

  // OPTIONS preflight for chrome-extension://
  const chromeOrigin = "chrome-extension://abcdefghijklmnop";
  const optChrome = await send({ method: "OPTIONS", headers: { origin: chromeOrigin } });
  assert.equal(optChrome.status, 204);
  assert.equal(optChrome.headers["Access-Control-Allow-Origin"], chromeOrigin);
  assert.equal(optChrome.headers["Access-Control-Allow-Credentials"], "true");
  assert.equal(optChrome.headers["Access-Control-Allow-Headers"], "Content-Type, X-RepoScope, Authorization");
  assert.equal(optChrome.headers["Access-Control-Allow-Methods"], "GET, POST, OPTIONS");
  assert.equal(optChrome.headers["Vary"], "Origin");

  // OPTIONS preflight for moz-extension://
  const mozOrigin = "moz-extension://12345678-abcd-ef00-1234-567890abcdef";
  const optMoz = await send({ method: "OPTIONS", headers: { origin: mozOrigin } });
  assert.equal(optMoz.status, 204);
  assert.equal(optMoz.headers["Access-Control-Allow-Origin"], mozOrigin);

  // Non-extension origin does not get CORS allow header
  const optEvil = await send({ method: "OPTIONS", headers: { origin: "https://evil.example" } });
  assert.equal(optEvil.status, 204);
  assert.equal(optEvil.headers["Access-Control-Allow-Origin"], undefined);

  // 405 on DELETE
  const delRes = await send({ method: "DELETE", authUser: { login: "alice" } });
  assert.equal(delRes.status, 405);
  assert.equal(delRes.headers["Allow"], "GET, POST, OPTIONS");

  // 401 when unauthenticated
  const unauthGet = await send({ method: "GET" });
  assert.equal(unauthGet.status, 401);
  assert.deepEqual(unauthGet.data, { error: "Требуется вход через GitHub." });

  const unauthPost = await send({ method: "POST", body: { theme: "dark" } });
  assert.equal(unauthPost.status, 401);
  assert.deepEqual(unauthPost.data, { error: "Требуется вход через GitHub." });

  const alice = { login: "alice" };

  // Initial GET returns empty profile with private, no-store
  const initial = await send({ method: "GET", authUser: alice, headers: { origin: chromeOrigin } });
  assert.equal(initial.status, 200);
  assert.equal(initial.headers["Cache-Control"], "private, no-store");
  assert.equal(initial.headers["Access-Control-Allow-Origin"], chromeOrigin);
  assert.deepEqual(initial.data, { synced: true, login: "alice", profile: {} });

  // First POST saves theme + bookmarks
  const post1 = await send({
    method: "POST",
    authUser: alice,
    body: { theme: "dark", bookmarks: ["vercel/next.js", "vercel/NEXT.JS"] },
  });
  assert.equal(post1.status, 200);
  assert.equal(post1.data.synced, true);
  assert.equal(post1.data.login, "alice");
  assert.equal(post1.data.profile.theme, "dark");
  assert.deepEqual(post1.data.profile.bookmarks, ["vercel/next.js"]);
  assert.match(post1.data.profile.updatedAt, /^\d{4}-\d{2}-\d{2}T/);

  // Second partial POST updates lang + criteria while preserving theme + bookmarks
  const post2 = await send({
    method: "POST",
    authUser: alice,
    body: {
      lang: "en",
      criteria: { preset: "opensource", weights: { activity: 18, ci: 20 } },
    },
  });
  assert.equal(post2.status, 200);
  assert.equal(post2.data.profile.theme, "dark");
  assert.equal(post2.data.profile.lang, "en");
  assert.deepEqual(post2.data.profile.bookmarks, ["vercel/next.js"]);
  assert.deepEqual(post2.data.profile.criteria, {
    preset: "opensource",
    weights: { activity: 18, ci: 20 },
  });
  assert.match(post2.data.profile.updatedAt, /^\d{4}-\d{2}-\d{2}T/);

  // Subsequent GET returns full merged profile
  const afterGet = await send({ method: "GET", authUser: alice });
  assert.equal(afterGet.status, 200);
  assert.deepEqual(afterGet.data.profile, post2.data.profile);

  // POST with secret is rejected with 400 and does not overwrite stored profile
  const secretPost = await send({
    method: "POST",
    authUser: alice,
    body: { criteria: { rules: [{ type: "file", value: "ghp_secretToken1234567890abcdef" }] } },
  });
  assert.equal(secretPost.status, 400);

  // POST with > 8192 bytes raw body is rejected with 413
  const hugePost = await send({
    method: "POST",
    authUser: alice,
    body: JSON.stringify({ theme: "dark", pad: "a".repeat(9000) }),
  });
  assert.equal(hugePost.status, 413);

  // POST with non-JSON content-type is rejected with 415
  const nonJson = await send({
    method: "POST",
    authUser: alice,
    body: "{\"theme\":\"light\"}",
    headers: { "content-type": "text/plain" },
  });
  assert.equal(nonJson.status, 415);

  sync.close();
});

test("Valkey persistence shares hashed keys across two instances and falls back gracefully on errors", async () => {
  const sharedStore = new Map();
  const sharedMeta = new Map();

  const syncA = createProfileSync({}, { client: createFakeValkey(sharedStore, sharedMeta) });
  const syncB = createProfileSync({}, { client: createFakeValkey(sharedStore, sharedMeta) });

  const saved = await syncA.saveProfile("OctoCat", {
    theme: "system",
    lang: "ru",
    bookmarks: ["nodejs/node"],
  });
  assert.equal(saved.theme, "system");

  // Verify raw login is NEVER used as Redis key, and TTL is 180 days (15552000s)
  const expectedKey = createHash("sha256")
    .update("rs:profile-sync:v1:octocat")
    .digest("hex");
  assert.equal(profileStorageKey("OctoCat"), expectedKey);
  assert.equal(sharedStore.has(expectedKey), true);
  for (const key of sharedStore.keys()) {
    assert.equal(key.toLowerCase().includes("octocat"), false);
  }
  assert.deepEqual(sharedMeta.get(expectedKey), { EX: PROFILE_TTL_SECONDS });
  assert.equal(PROFILE_TTL_SECONDS, 15_552_000);

  // Second instance reads the same user (case-insensitive login) and merges partial update
  const loadedByB = await syncB.getProfile("octocat");
  assert.deepEqual(loadedByB, saved);

  const mergedByB = await syncB.saveProfile("OCTOCAT", { lang: "en" });
  assert.equal(mergedByB.theme, "system");
  assert.equal(mergedByB.lang, "en");
  assert.deepEqual(mergedByB.bookmarks, ["nodejs/node"]);

  const loadedByA = await syncA.getProfile("octocat");
  assert.deepEqual(loadedByA, mergedByB);

  // Graceful fallback when Valkey throws errors
  const brokenClient = {
    isReady: true,
    withCommandOptions() {
      return this;
    },
    async get() {
      throw new Error("ECONNRESET");
    },
    async set() {
      throw new Error("ECONNRESET");
    },
  };
  const resilient = createProfileSync({}, { client: brokenClient, maxUsers: 2 });
  const send = makeHarness(resilient);

  const fallbackPost = await send({
    method: "POST",
    authUser: { login: "bob" },
    body: { theme: "light", bookmarks: ["denoland/deno"] },
  });
  assert.equal(fallbackPost.status, 200);
  assert.equal(fallbackPost.data.profile.theme, "light");

  const fallbackGet = await send({ method: "GET", authUser: { login: "bob" } });
  assert.equal(fallbackGet.status, 200);
  assert.deepEqual(fallbackGet.data.profile.bookmarks, ["denoland/deno"]);

  // Verify LRU eviction honors maxUsers cap
  await resilient.saveProfile("carol", { theme: "dark" });
  // Touch bob so carol becomes least recently used
  await resilient.getProfile("bob");
  await resilient.saveProfile("dave", { theme: "system" });

  assert.notEqual(await resilient.getProfile("bob"), null);
  assert.notEqual(await resilient.getProfile("dave"), null);
  assert.equal(await resilient.getProfile("carol"), null);

  syncA.close();
  syncB.close();
  resilient.close();
});
