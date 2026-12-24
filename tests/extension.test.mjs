import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, mkdtemp, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { activeRepository } from '../extension/target.mjs';
import { parseTarget } from '../public/github.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const SITE_ORIGIN = 'https://reposcope-5z6p.onrender.com';
const EXPECTED_PERMISSIONS = ['activeTab', 'storage'];
const EXPECTED_HOST_PERMISSIONS = [
  'https://api.github.com/*',
  'https://reposcope-5z6p.onrender.com/*',
];

function readZip(buffer) {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.notEqual(eocd, -1, 'Missing ZIP End of Central Directory record');
  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  let offset = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    assert.equal(buffer.readUInt32LE(offset), 0x02014b50, 'Invalid Central Directory signature');
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
    assert.equal(buffer.readUInt32LE(localHeaderOffset), 0x04034b50, `Invalid local header for ${name}`);
    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);
    const data = method === 0 ? Buffer.from(raw) : method === 8 ? inflateRawSync(raw) : null;
    assert.ok(data, `Unsupported ZIP compression method ${method} for ${name}`);
    assert.equal(entries.has(name), false, `Duplicate ZIP entry: ${name}`);
    entries.set(name, data);
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

class MockElement {
  style = { setProperty: () => {} };
  attrs = new Map();
  listeners = new Map();
  hidden = false;
  value = '';
  replaceChildren(...items) { this.items = items; }
  append(...items) { this.items = items; }
  setAttribute(k, v) { this.attrs.set(k, v); }
  focus() { this.focused = true; }
  addEventListener(type, fn) {
    this.listeners.set(type, fn);
    if (type === 'click') this.retry = fn;
  }
  async trigger(type, event = { preventDefault() {} }) {
    const fn = this.listeners.get(type);
    if (fn) return fn(event);
  }
}

let importCounter = 0;

async function setupPopupEnv(t) {
  const dir = process.env.UNPACKED_EXTENSION || await mkdtemp(join(tmpdir(), 'rs-extension-'));
  if (!process.env.UNPACKED_EXTENSION) {
    t.after(() => rm(dir, { recursive: true, force: true }));
    for (const path of ['public/github.mjs', 'extension/popup.mjs', 'extension/target.mjs', 'extension/manifest.json']) {
      await copyFile(join(repoRoot, path), join(dir, path.split('/')[1]));
    }
  }
  const keys = ['fetch', 'document', 'chrome', 'browser'];
  const saved = keys.map(k => globalThis[k]);
  t.after(() => keys.forEach((k, i) => {
    if (saved[i] === undefined) delete globalThis[k];
    else globalThis[k] = saved[i];
  }));
  const els = {};
  globalThis.document = {
    getElementById: id => els[id] ??= new MockElement(),
    createElement: () => new MockElement(),
  };
  els['code-form'] = new MockElement();
  els['code-form'].hidden = true;
  els['auth-logged-in'] = new MockElement();
  els['auth-logged-in'].hidden = true;
  els['auth-error'] = new MockElement();
  els['auth-error'].hidden = true;

  delete globalThis.browser;
  delete globalThis.chrome;

  return {
    dir,
    els,
    loadPopup: () => import(pathToFileURL(join(dir, 'popup.mjs')).href + '?case=' + (++importCounter)),
  };
}

function makeMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    local: {
      async get(key) {
        return store.has(key) ? { [key]: store.get(key) } : {};
      },
      async set(obj) {
        for (const [k, v] of Object.entries(obj)) store.set(k, v);
      },
      async remove(key) {
        store.delete(key);
      },
    },
  };
}

function mockRepoResponse(path, { isPrivate = false, fullName = 'org/demo' } = {}) {
  const base = '/repos/' + fullName;
  const data = {
    [base]: {
      full_name: fullName,
      private: isPrivate,
      visibility: isPrivate ? 'private' : 'public',
      has_issues: false,
      license: null,
    },
    [base + '/commits']: [],
    [base + '/contributors']: [],
    [base + '/releases']: [],
    [base + '/git/trees/HEAD']: { tree: [] },
  }[path.pathname];
  return data ? Response.json(data) : Response.json({}, { status: 404 });
}

test('GitHub subpages resolve to roots without query, fragment or private path', () => {
  for (const origin of ['https://github.com', 'https://www.github.com']) {
    for (const suffix of ['', '/tree/main', '/issues/100', '/blob/main/code.js?foo=1#L8']) {
      assert.deepEqual(activeRepository(origin + '/x/a-b' + suffix, parseTarget), { owner: 'x', repo: 'a-b' });
    }
  }
  for (const raw of [
    undefined,
    'https://github.com/',
    'https://github.com/x',
    'https://github.com/settings/profile',
    'https://github.com.evil.example/a/b',
    'chrome://extensions',
    'opera://extensions',
    'about:debugging',
  ]) {
    assert.equal(activeRepository(raw, parseTarget), null);
  }
});

test('popup requests GitHub only on a repository, handles missing data, retries, anonymous fallback, and cross-browser tabs API', async t => {
  const { dir, els, loadPopup } = await setupPopupEnv(t);
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.permissions, EXPECTED_PERMISSIONS);
  assert.deepEqual(manifest.host_permissions, EXPECTED_HOST_PERMISSIONS);

  let url = 'https://example.com/', githubCalls = 0, syncCalls = 0, offline = true;
  globalThis.chrome = { tabs: { query: async () => [{ url }] } };
  globalThis.fetch = async (input, init = {}) => {
    const path = new URL(input);
    if (path.origin === SITE_ORIGIN) {
      assert.equal(path.pathname, '/auth/sync/extension');
      assert.equal(init.method, 'POST');
      assert.equal(init.credentials, 'include');
      assert.equal(init.headers?.['X-RepoScope'], '1');
      assert.equal(init.body, undefined, 'sync request must not send tab URLs or repo names');
      syncCalls++;
      return Response.json({ error: 'unauthorized' }, { status: 401 });
    }
    githubCalls++;
    assert.equal(path.origin, 'https://api.github.com');
    assert.equal(init.headers?.Authorization, undefined);
    if (offline) return Response.json({}, { status: 404 });
    return mockRepoResponse(path);
  };

  await loadPopup();
  assert.equal(githubCalls, 0);
  assert.equal(syncCalls, 1);
  assert.equal(els['auth-logged-out'].hidden, false);
  assert.equal(els['auth-logged-in'].hidden, true);

  url = 'https://github.com/org/demo/blob/main/index.md';
  await els.retry.trigger('click');
  assert.equal(els.retry.hidden, false);
  assert.equal(githubCalls, 1);
  assert.equal(syncCalls, 1, 'sync is attempted once per popup load');

  offline = false;
  await els.retry.trigger('click');
  assert.equal(els.report.hidden, false);
  assert.equal(els.details.items.length, 7);
  assert.equal(els.score.textContent, '0/100');
  assert.equal(new URL(els.open.href).pathname, '/analyzer');
  assert.equal(new URL(els.open.href).searchParams.get('repo'), 'org/demo');

  // Verify callback-only chrome.tabs.query fallback (e.g. older Chromium/Opera wrappers)
  url = 'https://www.github.com/org/demo/issues/1';
  globalThis.chrome = {
    runtime: {},
    tabs: {
      query(query, callback) {
        if (typeof callback !== 'function') throw new TypeError('No matching signature');
        callback([{ url }]);
      },
    },
  };
  await els.refresh.trigger('click');
  assert.equal(els.report.hidden, false);
  assert.equal(els.name.textContent, 'org/demo');

  // Verify Firefox browser.tabs.query Promise API
  globalThis.browser = { tabs: { query: async () => [{ url: 'https://github.com/org/demo' }] } };
  delete globalThis.chrome;
  await els.refresh.trigger('click');
  assert.equal(els.report.hidden, false);
  assert.equal(els.name.textContent, 'org/demo');
});

test('popup auto-syncs session from website, persists to storage.local, and authenticates GitHub API requests', async t => {
  const { els, loadPopup } = await setupPopupEnv(t);
  const mem = makeMemoryStorage();
  const futureExp = Date.now() + 3_600_000;
  let syncCalls = 0;
  const authHeaders = [];

  globalThis.chrome = {
    tabs: { query: async () => [{ url: 'https://github.com/org/secret-repo/tree/main' }] },
    storage: { local: mem.local },
  };
  globalThis.fetch = async (input, init = {}) => {
    const path = new URL(input);
    if (path.origin === SITE_ORIGIN && path.pathname === '/auth/sync/extension') {
      syncCalls++;
      return Response.json({
        login: 'alice',
        avatarUrl: 'https://avatars.githubusercontent.com/u/1',
        syncToken: 'sync-abc',
        githubToken: 'gho_synced_token',
        expiresAt: futureExp,
      });
    }
    assert.equal(path.origin, 'https://api.github.com');
    authHeaders.push(init.headers?.Authorization);
    return mockRepoResponse(path, { isPrivate: true, fullName: 'org/secret-repo' });
  };

  await loadPopup();
  assert.equal(syncCalls, 1);
  assert.equal(els['auth-logged-out'].hidden, true);
  assert.equal(els['auth-logged-in'].hidden, false);
  assert.equal(els['auth-user'].textContent, '@alice');
  assert.equal(mem.store.get('reposcope_auth')?.githubToken, 'gho_synced_token');
  assert.ok(authHeaders.length > 0 && authHeaders.every(h => h === 'Bearer gho_synced_token'));
  assert.equal(els.report.hidden, false);
  assert.equal(els.name.textContent, 'org/secret-repo');
  // Private repository names must never be put in external ?repo= URLs
  assert.equal(new URL(els.open.href).searchParams.get('repo'), null);

  // Subsequent refresh uses cached storage.local without re-calling /auth/sync/extension
  await els.refresh.trigger('click');
  assert.equal(syncCalls, 1);
});

test('popup refreshes expiring or 401 tokens silently via /auth/client/refresh and stays resilient offline', async t => {
  const { els, loadPopup } = await setupPopupEnv(t);
  const expiringSession = {
    login: 'alice',
    avatarUrl: '',
    syncToken: 'sync-old',
    githubToken: 'gho_old',
    expiresAt: Date.now() + 60_000, // Within 10-minute refresh window
  };
  const mem = makeMemoryStorage({ reposcope_auth: expiringSession });
  const refreshBodies = [];
  let failFirstGithub401 = true;

  globalThis.browser = {
    tabs: { query: async () => [{ url: 'https://github.com/org/demo' }] },
    storage: { local: mem.local },
  };
  globalThis.fetch = async (input, init = {}) => {
    const path = new URL(input);
    if (path.origin === SITE_ORIGIN && path.pathname === '/auth/client/refresh') {
      const body = init.body ? JSON.parse(init.body) : null;
      refreshBodies.push({ auth: init.headers?.Authorization, body });
      if (body?.force) {
        return Response.json({
          login: 'alice',
          avatarUrl: '',
          syncToken: 'sync-forced',
          githubToken: 'gho_forced',
          expiresAt: Date.now() + 7_200_000,
        });
      }
      return Response.json({
        login: 'alice',
        avatarUrl: '',
        syncToken: 'sync-fresh',
        githubToken: 'gho_fresh',
        expiresAt: Date.now() + 3_600_000,
      });
    }
    assert.equal(path.origin, 'https://api.github.com');
    if (failFirstGithub401 && init.headers?.Authorization === 'Bearer gho_fresh') {
      failFirstGithub401 = false;
      return Response.json({ message: 'Bad credentials' }, { status: 401 });
    }
    assert.equal(init.headers?.Authorization, 'Bearer gho_forced');
    return mockRepoResponse(path);
  };

  await loadPopup();
  assert.equal(refreshBodies.length, 2);
  assert.equal(refreshBodies[0].auth, 'Bearer sync-old');
  assert.equal(refreshBodies[0].body, null);
  assert.equal(refreshBodies[1].auth, 'Bearer sync-fresh');
  assert.deepEqual(refreshBodies[1].body, { force: true });
  assert.equal(mem.store.get('reposcope_auth')?.githubToken, 'gho_forced');
  assert.equal(els.report.hidden, false);
  assert.equal(els['auth-user'].textContent, '@alice');
});

test('popup supports manual pairing code exchange and logout via backend endpoints', async t => {
  const { els, loadPopup } = await setupPopupEnv(t);
  const mem = makeMemoryStorage();
  const siteCalls = [];
  const githubAuthSeen = [];

  globalThis.chrome = {
    tabs: { query: async () => [{ url: 'https://github.com/org/demo' }] },
    storage: { local: mem.local },
  };
  globalThis.fetch = async (input, init = {}) => {
    const path = new URL(input);
    if (path.origin === SITE_ORIGIN) {
      siteCalls.push({ pathname: path.pathname, headers: init.headers, body: init.body });
      if (path.pathname === '/auth/sync/extension') {
        throw new Error('site sleeping');
      }
      if (path.pathname === '/auth/desktop/exchange') {
        assert.deepEqual(JSON.parse(init.body), { pairingCode: 'RS-1234-ABCD' });
        return Response.json({
          login: 'bob',
          avatarUrl: '',
          syncToken: 'sync-bob',
          githubToken: 'gho_bob',
          expiresAt: Date.now() + 3_600_000,
        });
      }
      if (path.pathname === '/auth/client/logout') {
        assert.equal(init.headers?.Authorization, 'Bearer sync-bob');
        return Response.json({ ok: true });
      }
    }
    assert.equal(path.origin, 'https://api.github.com');
    githubAuthSeen.push(init.headers?.Authorization ?? null);
    return mockRepoResponse(path);
  };

  // Initial load: site offline -> anonymous fallback succeeds
  await loadPopup();
  assert.equal(els['auth-logged-out'].hidden, false);
  assert.equal(els.report.hidden, false);
  assert.ok(githubAuthSeen.every(h => h === null));

  // Toggle pairing code input and submit
  await els['toggle-code'].trigger('click');
  assert.equal(els['code-form'].hidden, false);
  els['code-input'].value = '  rs-1234-abcd ';
  githubAuthSeen.length = 0;
  await els['code-form'].trigger('submit');

  assert.equal(els['auth-logged-out'].hidden, true);
  assert.equal(els['auth-logged-in'].hidden, false);
  assert.equal(els['auth-user'].textContent, '@bob');
  assert.equal(mem.store.get('reposcope_auth')?.login, 'bob');
  assert.ok(githubAuthSeen.length > 0 && githubAuthSeen.every(h => h === 'Bearer gho_bob'));

  // Logout clears storage, notifies backend, and returns to anonymous mode
  githubAuthSeen.length = 0;
  await els['ext-logout'].trigger('click');
  assert.equal(mem.store.has('reposcope_auth'), false);
  assert.equal(els['auth-logged-out'].hidden, false);
  assert.equal(els['auth-logged-in'].hidden, true);
  assert.ok(siteCalls.some(c => c.pathname === '/auth/client/logout'));
  assert.ok(githubAuthSeen.length > 0 && githubAuthSeen.every(h => h === null));
});

test('popup serves fresh public repo report from 10-minute storage.local cache with 0 GitHub calls, respects LRU max 25, and bypasses on #refresh', async t => {
  const { els, loadPopup } = await setupPopupEnv(t);
  const mem = makeMemoryStorage();
  let githubCalls = 0;
  let stars = 120;

  globalThis.chrome = {
    tabs: { query: async () => [{ url: 'https://github.com/Org/Demo/tree/main' }] },
    storage: { local: mem.local },
  };
  globalThis.fetch = async (input) => {
    const path = new URL(input);
    if (path.origin === SITE_ORIGIN && path.pathname === '/auth/sync/extension') {
      return Response.json({ error: 'unauthorized' }, { status: 401 });
    }
    assert.equal(path.origin, 'https://api.github.com');
    githubCalls++;
    if (path.pathname === '/repos/Org/Demo' || path.pathname === '/repos/org/demo') {
      return Response.json({
        full_name: 'Org/Demo',
        private: false,
        visibility: 'public',
        default_branch: 'main',
        stargazers_count: stars,
        forks_count: 15,
        has_issues: false,
        license: { spdx_id: 'MIT', name: 'MIT License' },
      });
    }
    if (path.pathname === '/repos/Org/Demo/actions/runs') {
      return Response.json({ workflow_runs: [] });
    }
    if (path.pathname === '/repos/Org/Demo/readme') {
      return Response.json({ content: Buffer.from('# Demo\n').toString('base64'), encoding: 'base64' });
    }
    return mockRepoResponse(path, { fullName: 'Org/Demo' });
  };

  // 1st popup open: fetches from GitHub and populates bounded cache
  await loadPopup();
  assert.ok(githubCalls > 0);
  assert.equal(els.report.hidden, false);
  assert.equal(els.name.textContent, 'Org/Demo');
  const cacheMap = mem.store.get('reposcope_report_cache_v1');
  assert.ok(cacheMap && cacheMap['guest:org/demo'], 'public report should be cached under lowercase guest scope');

  // 2nd popup open within 10 minutes: 0 GitHub API calls and shows Russian cache freshness label
  const callsAfterFirst = githubCalls;
  await loadPopup();
  assert.equal(githubCalls, callsAfterFirst, 'second popup open must make 0 GitHub API calls');
  assert.equal(els.report.hidden, false);
  assert.equal(els.name.textContent, 'Org/Demo');
  assert.equal(els.status.textContent, 'Из кэша · только что');

  // Backdate cachedAt by 2 minutes to verify minute-precision freshness label
  cacheMap['guest:org/demo'].cachedAt = Date.now() - 125_000;
  await loadPopup();
  assert.equal(githubCalls, callsAfterFirst);
  assert.equal(els.status.textContent, 'Из кэша · 2 мин назад');

  // Verify preliminary cached label when cached report is preliminary
  cacheMap['guest:org/demo'].report.score.preliminary = true;
  await loadPopup();
  assert.equal(githubCalls, callsAfterFirst);
  assert.equal(els.status.textContent, 'Предварительная оценка · из кэша');
  cacheMap['guest:org/demo'].report.score.preliminary = false;

  // Clicking #refresh bypasses cache and fetches fresh data from GitHub
  stars = 500;
  await els.refresh.trigger('click');
  assert.ok(githubCalls > callsAfterFirst, '#refresh must force a fresh GitHub fetch');
  assert.equal(els.report.hidden, false);
  assert.doesNotMatch(els.status.textContent, /Из кэша/i);

  // Verify LRU cap (max 25 entries) and expiry (>10 min)
  const seeded = {};
  const now = Date.now();
  for (let i = 1; i <= 25; i++) {
    seeded[`guest:org/repo-${i}`] = {
      cachedAt: now - 30_000,
      report: {
        repository: { full_name: `org/repo-${i}`, private: false, visibility: 'public' },
        score: { total: 80, coverage: 100, preliminary: false, warnings: [], breakdown: [] },
        lastCommit: null,
        ci: null,
        aiMentions: [],
      },
    };
  }
  mem.store.set('reposcope_report_cache_v1', seeded);
  await loadPopup(); // guest:org/demo not in seeded -> fetches and evicts oldest (repo-1)
  const afterEvict = mem.store.get('reposcope_report_cache_v1');
  assert.equal(Object.keys(afterEvict).length, 25);
  assert.equal('guest:org/repo-1' in afterEvict, false, 'oldest LRU entry should be evicted');
  assert.equal('guest:org/demo' in afterEvict, true);

  // Expired entry (>10 minutes) triggers fresh fetch
  afterEvict['guest:org/demo'].cachedAt = Date.now() - 601_000;
  const callsBeforeExpiry = githubCalls;
  await loadPopup();
  assert.ok(githubCalls > callsBeforeExpiry, 'expired cache entry must trigger fresh GitHub fetch');
});

test('private repository reports are NEVER persisted to storage.local cache', async t => {
  const { els, loadPopup } = await setupPopupEnv(t);
  const authSession = {
    login: 'alice',
    avatarUrl: '',
    syncToken: 'sync-priv',
    githubToken: 'gho_priv',
    expiresAt: Date.now() + 3_600_000,
  };
  const mem = makeMemoryStorage({ reposcope_auth: authSession });
  let githubCalls = 0;

  globalThis.chrome = {
    tabs: { query: async () => [{ url: 'https://github.com/org/secret-repo' }] },
    storage: { local: mem.local },
  };
  globalThis.fetch = async (input) => {
    const path = new URL(input);
    assert.equal(path.origin, 'https://api.github.com');
    githubCalls++;
    return mockRepoResponse(path, { isPrivate: true, fullName: 'org/secret-repo' });
  };

  await loadPopup();
  assert.equal(els.report.hidden, false);
  assert.equal(els.name.textContent, 'org/secret-repo');
  assert.equal(mem.store.has('reposcope_report_cache_v1'), false, 'private repo must never be stored in storage.local');

  const callsAfterFirst = githubCalls;
  await loadPopup();
  assert.ok(githubCalls > callsAfterFirst, 'private repo must not be served from disk cache');
  assert.equal(mem.store.has('reposcope_report_cache_v1'), false);
});

test('60-second negative sync cooldown stops repeated 401 sync requests and clears on #refresh and #ext-login', async t => {
  const { els, loadPopup } = await setupPopupEnv(t);
  const mem = makeMemoryStorage();
  let syncCalls = 0;
  let signedInOnWebsite = false;

  globalThis.chrome = {
    tabs: { query: async () => [{ url: 'https://github.com/org/demo' }] },
    storage: { local: mem.local },
  };
  globalThis.fetch = async (input) => {
    const path = new URL(input);
    if (path.origin === SITE_ORIGIN && path.pathname === '/auth/sync/extension') {
      syncCalls++;
      if (!signedInOnWebsite) {
        return Response.json({ error: 'unauthorized' }, { status: 401 });
      }
      return Response.json({
        login: 'carol',
        avatarUrl: '',
        syncToken: 'sync-carol',
        githubToken: 'gho_carol',
        expiresAt: Date.now() + 3_600_000,
      });
    }
    assert.equal(path.origin, 'https://api.github.com');
    return mockRepoResponse(path);
  };

  // 1st popup open while signed out: calls /auth/sync/extension once, stores cooldown timestamp
  await loadPopup();
  assert.equal(syncCalls, 1);
  assert.ok(Number.isFinite(mem.store.get('reposcope_sync_miss_at')));

  // 2nd popup open within 60s: cooldown prevents hammering /auth/sync/extension
  await loadPopup();
  assert.equal(syncCalls, 1, 'cooldown should skip /auth/sync/extension for 60s');

  // Clicking #ext-login immediately clears cooldown so next open syncs
  await els['ext-login'].trigger('click');
  assert.equal(mem.store.has('reposcope_sync_miss_at'), false);
  await loadPopup();
  assert.equal(syncCalls, 2);
  assert.ok(Number.isFinite(mem.store.get('reposcope_sync_miss_at')));

  // Still in cooldown on next open
  await loadPopup();
  assert.equal(syncCalls, 2);

  // Manual #refresh clears cooldown immediately and re-syncs from website
  signedInOnWebsite = true;
  await els.refresh.trigger('click');
  assert.equal(syncCalls, 3, 'manual #refresh must clear cooldown and attempt sync');
  assert.equal(mem.store.has('reposcope_sync_miss_at'), false);
  assert.equal(els['auth-logged-in'].hidden, false);
  assert.equal(els['auth-user'].textContent, '@carol');
});

test('popup deduplicates concurrent expiring-token refresh requests and skips refresh when token is fresh', async t => {
  const { els, loadPopup } = await setupPopupEnv(t);
  const expiringSession = {
    login: 'alice',
    avatarUrl: '',
    syncToken: 'sync-expiring',
    githubToken: 'gho_old',
    expiresAt: Date.now() + 120_000,
  };
  const mem = makeMemoryStorage({ reposcope_auth: expiringSession });
  let refreshCalls = 0;
  let resolveRefresh;

  globalThis.browser = {
    tabs: { query: async () => [{ url: 'https://github.com/org/demo' }] },
    storage: { local: mem.local },
  };
  globalThis.fetch = async (input) => {
    const path = new URL(input);
    if (path.origin === SITE_ORIGIN && path.pathname === '/auth/client/refresh') {
      refreshCalls++;
      return new Promise(resolve => {
        resolveRefresh = () => resolve(Response.json({
          login: 'alice',
          avatarUrl: '',
          syncToken: 'sync-next',
          githubToken: 'gho_next',
          expiresAt: Date.now() + 3_600_000,
        }));
      });
    }
    assert.equal(path.origin, 'https://api.github.com');
    return mockRepoResponse(path);
  };

  // Start initial load (triggers expiring refresh) and immediately click #refresh while in-flight
  const initialLoad = loadPopup();
  while (!resolveRefresh) await new Promise(r => setTimeout(r, 5));
  const concurrentRefresh = els.refresh.trigger('click');
  await new Promise(r => setTimeout(r, 10));
  assert.equal(refreshCalls, 1, 'concurrent refresh attempts for the same syncToken must be deduplicated');
  resolveRefresh();
  await Promise.all([initialLoad, concurrentRefresh]);
  assert.equal(refreshCalls, 1);

  // Subsequent refresh with fresh token (>10 min remaining) makes 0 /auth/client/refresh calls
  await els.refresh.trigger('click');
  assert.equal(refreshCalls, 1, 'fresh token must not trigger /auth/client/refresh');
});

test('extension sources comply with strict CSP, store security rules, and include prominent GitHub login', async () => {
  const popupHtml = await readFile(join(repoRoot, 'extension/popup.html'), 'utf8');
  const popupJs = await readFile(join(repoRoot, 'extension/popup.mjs'), 'utf8');
  assert.doesNotMatch(popupHtml, /\son[a-z]+\s*=|<style\b|\sstyle\s*=/i);
  assert.doesNotMatch(popupHtml, /<script(?![^>]*\bsrc="popup\.mjs")[^>]*>/i);
  assert.doesNotMatch(popupJs, /\b(?:innerHTML|outerHTML|insertAdjacentHTML|eval|Function)\b/);
  assert.match(popupHtml, /id="ext-login"/);
  assert.match(popupHtml, /https:\/\/reposcope-5z6p\.onrender\.com\/auth\/github\?mode=public&amp;client=extension/);
  assert.match(popupHtml, /Войти через GitHub/);
});

test('generated store archives exist, match manifest version, and have valid store-specific manifests', async () => {
  const sourceManifest = JSON.parse(await readFile(join(repoRoot, 'extension/manifest.json'), 'utf8'));
  const version = sourceManifest.version;
  assert.match(version, /^\d+\.\d+\.\d+$/);

  const requiredAssets = [
    'manifest.json',
    'icon.png',
    'icon-16.png',
    'icon-32.png',
    'icon-48.png',
    'icon-64.png',
    'popup.html',
    'popup.css',
    'popup.mjs',
    'target.mjs',
    'github.mjs',
    'brand.svg',
    'Manrope-LICENSE.txt',
    'manrope-cyrillic-wght-normal.woff2',
    'manrope-latin-wght-normal.woff2',
  ];

  const storePackages = [
    { name: 'Chrome Web Store', path: 'downloads/RepoScope-extension.zip', store: 'chrome' },
    { name: 'Firefox AMO', path: 'downloads/RepoScope-Firefox.zip', store: 'firefox' },
    { name: 'Opera Add-ons', path: 'stores/RepoScope-Opera.zip', store: 'opera' },
  ];

  for (const pkg of storePackages) {
    const entries = readZip(await readFile(join(repoRoot, pkg.path)));
    assert.deepEqual([...entries.keys()].sort(), [...requiredAssets].sort(), `${pkg.name}: unexpected file set`);
    for (const [entryName, content] of entries) {
      assert.ok(content.length > 0, `${pkg.name}: empty entry ${entryName}`);
      assert.equal(entryName.startsWith('.'), false, `${pkg.name}: hidden entry ${entryName}`);
    }
    const manifest = JSON.parse(entries.get('manifest.json').toString('utf8'));
    assert.equal(manifest.manifest_version, 3, `${pkg.name}: manifest_version`);
    assert.equal(manifest.version, version, `${pkg.name}: version mismatch`);
    assert.deepEqual(manifest.permissions, EXPECTED_PERMISSIONS, `${pkg.name}: permissions`);
    assert.deepEqual(manifest.host_permissions, EXPECTED_HOST_PERMISSIONS, `${pkg.name}: host_permissions`);
    const csp = manifest.content_security_policy?.extension_pages ?? '';
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /connect-src https:\/\/api\.github\.com https:\/\/reposcope-5z6p\.onrender\.com/);
    assert.match(csp, /object-src 'none'/);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|http:\/\//);

    for (const size of ['16', '32', '48', '64', '128']) {
      assert.ok(entries.has(manifest.icons?.[size]), `${pkg.name}: missing icon ${size}`);
      assert.ok(entries.has(manifest.action?.default_icon?.[size]), `${pkg.name}: missing action icon ${size}`);
    }
    assert.ok(entries.has(manifest.action?.default_popup), `${pkg.name}: missing default_popup`);

    if (pkg.store === 'chrome') {
      assert.equal(manifest.minimum_chrome_version, '116');
      assert.equal('browser_specific_settings' in manifest, false);
    } else if (pkg.store === 'firefox') {
      assert.equal('minimum_chrome_version' in manifest, false);
      assert.equal(manifest.browser_specific_settings?.gecko?.id, 'reposcope@reposcope-5z6p.onrender.com');
      assert.equal(manifest.browser_specific_settings?.gecko?.strict_min_version, '140.0');
      assert.deepEqual(
        manifest.browser_specific_settings?.gecko?.data_collection_permissions,
        { required: ['browsingActivity'] }
      );
    } else if (pkg.store === 'opera') {
      assert.equal('minimum_chrome_version' in manifest, false);
      assert.equal('browser_specific_settings' in manifest, false);
    }
  }

  // Verify Firefox AMO reproducible source archive and absence of stale version source archives
  const storesDir = await readdir(join(repoRoot, 'stores'));
  const sourceZips = storesDir.filter(f => /^RepoScope-Firefox-source-.*\.zip$/.test(f));
  assert.deepEqual(sourceZips, [`RepoScope-Firefox-source-${version}.zip`]);

  const sourceEntries = readZip(await readFile(join(repoRoot, 'stores', `RepoScope-Firefox-source-${version}.zip`)));
  for (const required of [
    'README-BUILD.txt',
    'scripts/extension.py',
    'extension/manifest.json',
    'extension/icon.png',
    'extension/icon-16.png',
    'extension/icon-32.png',
    'extension/icon-48.png',
    'extension/icon-64.png',
    'extension/popup.html',
    'extension/popup.css',
    'extension/popup.mjs',
    'extension/target.mjs',
    'public/github.mjs',
    'public/brand.svg',
    'public/Manrope-LICENSE.txt',
    'public/manrope-cyrillic-wght-normal.woff2',
    'public/manrope-latin-wght-normal.woff2',
  ]) {
    assert.ok(sourceEntries.has(required) && sourceEntries.get(required).length > 0, `Source zip missing ${required}`);
  }
  const bundledManifest = JSON.parse(sourceEntries.get('extension/manifest.json').toString('utf8'));
  assert.equal(bundledManifest.version, version);
  const readmeBuild = sourceEntries.get('README-BUILD.txt').toString('utf8');
  assert.match(readmeBuild, /python3 scripts\/extension\.py/);
  assert.ok(readmeBuild.includes(version));
});
