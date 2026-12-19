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

test('popup requests GitHub only on a repository, handles missing data, retries and cross-browser tabs API', async t => {
  const dir = process.env.UNPACKED_EXTENSION || await mkdtemp(join(tmpdir(), 'rs-extension-'));
  if (!process.env.UNPACKED_EXTENSION) {
    t.after(() => rm(dir, { recursive: true, force: true }));
    for (const path of ['public/github.mjs', 'extension/popup.mjs', 'extension/target.mjs', 'extension/manifest.json']) {
      await copyFile(join(repoRoot, path), join(dir, path.split('/')[1]));
    }
  }
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.permissions, ['activeTab']);
  assert.deepEqual(manifest.host_permissions, ['https://api.github.com/*']);
  const els = {};
  class Element {
    style = { setProperty: () => {} }
    replaceChildren(...items) { this.items = items; }
    append(...items) { this.items = items; }
    addEventListener(_, fn) { this.retry = fn; }
  }
  const keys = ['fetch', 'document', 'chrome', 'browser'];
  const saved = keys.map(k => globalThis[k]);
  t.after(() => keys.forEach((k, i) => {
    if (saved[i] === undefined) delete globalThis[k];
    else globalThis[k] = saved[i];
  }));
  globalThis.document = { getElementById: id => els[id] ??= new Element(), createElement: () => new Element() };
  let url = 'https://example.com/', calls = 0, offline = true;
  delete globalThis.browser;
  globalThis.chrome = { tabs: { query: async () => [{ url }] } };
  globalThis.fetch = async input => {
    calls++;
    const path = new URL(input);
    assert.equal(path.origin, 'https://api.github.com');
    if (offline) return Response.json({}, { status: 404 });
    const data = {
      '/repos/org/demo': { full_name: 'org/demo', has_issues: false, license: null },
      '/repos/org/demo/commits': [], '/repos/org/demo/contributors': [],
      '/repos/org/demo/releases': [], '/repos/org/demo/git/trees/HEAD': { tree: [] },
    }[path.pathname];
    return data ? Response.json(data) : Response.json({}, { status: 404 });
  };
  await import(pathToFileURL(join(dir, 'popup.mjs')));
  assert.equal(calls, 0);
  url = 'https://github.com/org/demo/blob/main/index.md';
  await els.retry.retry();
  assert.equal(els.retry.hidden, false);
  assert.equal(calls, 1);
  offline = false;
  await els.retry.retry();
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
  await els.refresh.retry();
  assert.equal(els.report.hidden, false);
  assert.equal(els.name.textContent, 'org/demo');

  // Verify Firefox browser.tabs.query Promise API
  globalThis.browser = { tabs: { query: async () => [{ url: 'https://github.com/org/demo' }] } };
  delete globalThis.chrome;
  await els.refresh.retry();
  assert.equal(els.report.hidden, false);
  assert.equal(els.name.textContent, 'org/demo');
});

test('extension sources comply with strict CSP and store security rules', async () => {
  const popupHtml = await readFile(join(repoRoot, 'extension/popup.html'), 'utf8');
  const popupJs = await readFile(join(repoRoot, 'extension/popup.mjs'), 'utf8');
  assert.doesNotMatch(popupHtml, /\son[a-z]+\s*=|<style\b|\sstyle\s*=/i);
  assert.doesNotMatch(popupHtml, /<script(?![^>]*\bsrc="popup\.mjs")[^>]*>/i);
  assert.doesNotMatch(popupJs, /\b(?:innerHTML|outerHTML|insertAdjacentHTML|eval|Function)\b/);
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
    assert.deepEqual(manifest.permissions, ['activeTab'], `${pkg.name}: permissions`);
    assert.deepEqual(manifest.host_permissions, ['https://api.github.com/*'], `${pkg.name}: host_permissions`);
    const csp = manifest.content_security_policy?.extension_pages ?? '';
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /connect-src https:\/\/api\.github\.com/);
    assert.match(csp, /object-src 'none'/);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);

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
