import { createHash } from "node:crypto";
import { createClient } from "@redis/client";
import { analyze, parseTarget } from "../public/github.mjs";

const DEFAULT_ORIGIN = "https://reposcope-5z6p.onrender.com";
const LEFT_BG = "#24292f";
const COLORS = Object.freeze({
  high: "#238636",
  good: "#1f6feb",
  mid: "#9e6a03",
  low: "#da3633",
  muted: "#6e7681",
});

const DEFAULT_LABELS = Object.freeze({
  score: "RepoScope",
  ci: "CI",
  tests: "Tests",
  ai: "AI",
});

const VALID_METRICS = new Set(["score", "ci", "tests", "ai"]);
const MAX_CACHE_ENTRIES = 500;
const SUCCESS_TTL_MS = 15 * 60 * 1000;
const ERROR_TTL_MS = 2 * 60 * 1000;
const ANALYZE_TIMEOUT_MS = 12_000;
const REDIS_TIMEOUT_MS = 1500;
const MAX_LABEL_LEN = 32;
const MAX_VALUE_LEN = 48;

// Approximate Verdana 11px glyph widths (in CSS pixels) for ASCII 32..126.
const VERDANA_11_WIDTHS = {
  " ": 3.8, "!": 4.3, '"': 5.0, "#": 8.9, "$": 7.0, "%": 11.4, "&": 8.0, "'": 3.0,
  "(": 5.0, ")": 5.0, "*": 7.0, "+": 8.9, ",": 4.0, "-": 5.0, ".": 4.0, "/": 5.0,
  "0": 7.0, "1": 7.0, "2": 7.0, "3": 7.0, "4": 7.0, "5": 7.0, "6": 7.0, "7": 7.0,
  "8": 7.0, "9": 7.0, ":": 5.0, ";": 5.0, "<": 8.9, "=": 8.9, ">": 8.9, "?": 6.0,
  "@": 11.0, "A": 7.5, "B": 7.5, "C": 7.7, "D": 8.5, "E": 7.0, "F": 6.3, "G": 8.5,
  "H": 8.3, "I": 4.6, "J": 5.0, "K": 7.6, "L": 6.1, "M": 9.3, "N": 8.2, "O": 8.7,
  "P": 6.6, "Q": 8.7, "R": 7.7, "S": 7.5, "T": 6.8, "U": 8.1, "V": 7.5, "W": 10.9,
  "X": 7.5, "Y": 6.8, "Z": 7.5, "[": 5.0, "\\": 5.0, "]": 5.0, "^": 8.9, "_": 7.0,
  "`": 6.0, "a": 6.6, "b": 6.9, "c": 5.8, "d": 6.9, "e": 6.6, "f": 3.9, "g": 6.9,
  "h": 7.0, "i": 3.0, "j": 3.8, "k": 6.5, "l": 3.0, "m": 10.7, "n": 7.0, "o": 6.7,
  "p": 6.9, "q": 6.9, "r": 4.7, "s": 5.7, "t": 4.3, "u": 7.0, "v": 6.5, "w": 9.0,
  "x": 6.5, "y": 6.5, "z": 5.8, "{": 7.0, "|": 5.0, "}": 7.0, "~": 8.9,
};

function escapeXml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function clampText(value, maxLen) {
  const clean = String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!clean) return "";
  const chars = Array.from(clean);
  return chars.length > maxLen ? chars.slice(0, maxLen).join("") : clean;
}

function estimateTextWidth(text) {
  let width = 0;
  for (const ch of text) {
    if (Object.hasOwn(VERDANA_11_WIDTHS, ch)) {
      width += VERDANA_11_WIDTHS[ch];
    } else {
      const code = ch.codePointAt(0) ?? 0;
      width += code >= 0x1100 ? 11.5 : 7.6;
    }
  }
  return width;
}

function segmentWidth(text) {
  if (!text) return 0;
  return Math.max(24, Math.ceil(estimateTextWidth(text) + 12));
}

function normalizeOrigin(siteOrigin) {
  try {
    const parsed = new URL(String(siteOrigin || DEFAULT_ORIGIN));
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.origin;
    }
  } catch { /* Fall back to default origin. */ }
  return DEFAULT_ORIGIN;
}

function normalizeRepoFullName(fullName) {
  const target = parseTarget(fullName);
  if (!target.repo) {
    throw new Error("Expected repository in owner/repo format.");
  }
  return `${target.owner}/${target.repo}`;
}

export function renderBadgeSvg({ label, value, color = "muted", style = "flat" } = {}) {
  const cleanLabel = clampText(label, MAX_LABEL_LEN);
  const cleanValue = clampText(value, MAX_VALUE_LEN);
  const bg = Object.hasOwn(COLORS, color) ? COLORS[color] : COLORS.muted;
  const square = style === "flat-square";
  const leftW = segmentWidth(cleanLabel);
  const rightW = segmentWidth(cleanValue || " ");
  const totalW = leftW + rightW;
  const escapedLabel = escapeXml(cleanLabel);
  const escapedValue = escapeXml(cleanValue);
  const aria = cleanLabel ? `${escapedLabel}: ${escapedValue}` : escapedValue;
  const leftX = Math.round(leftW * 5);
  const rightX = Math.round((leftW + rightW / 2) * 10);

  const radius = square ? 0 : 3;
  const rects = leftW > 0
    ? `<rect width="${leftW}" height="20" fill="${LEFT_BG}"/><rect x="${leftW}" width="${rightW}" height="20" fill="${bg}"/>`
    : `<rect width="${rightW}" height="20" fill="${bg}"/>`;
  const shape = square
    ? `<g shape-rendering="crispEdges">${leftW > 0
        ? `<rect width="${leftW}" height="20" rx="0" fill="${LEFT_BG}"/><rect x="${leftW}" width="${rightW}" height="20" rx="0" fill="${bg}"/>`
        : `<rect width="${rightW}" height="20" rx="0" fill="${bg}"/>`}</g>`
    : `<clipPath id="r"><rect width="${totalW}" height="20" rx="${radius}" fill="#fff"/></clipPath>` +
      `<g clip-path="url(#r)">${rects}</g>`;
  const labelText = leftW > 0
    ? `<text x="${leftX}" y="140" transform="scale(.1)" fill="#fff">${escapedLabel}</text>`
    : "";
  const valueText = `<text x="${rightX}" y="140" transform="scale(.1)" fill="#fff">${escapedValue}</text>`;

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="20" role="img" aria-label="${aria}">` +
    `<title>${aria}</title>` +
    `${shape}` +
    `<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="110">` +
    `${labelText}${valueText}</g></svg>`
  );
}

function buildBadgeUrls(fullName, siteOrigin = DEFAULT_ORIGIN, options = {}) {
  const canonical = normalizeRepoFullName(fullName);
  const origin = normalizeOrigin(siteOrigin);
  const params = new URLSearchParams();
  if (options?.metric && VALID_METRICS.has(options.metric) && options.metric !== "score") {
    params.set("metric", options.metric);
  }
  if (options?.label) {
    const clean = clampText(options.label, MAX_LABEL_LEN);
    if (clean) params.set("label", clean);
  }
  if (options?.style === "flat-square") {
    params.set("style", "flat-square");
  }
  const qs = params.toString();
  return {
    badgeUrl: `${origin}/badge/${canonical}.svg${qs ? "?" + qs : ""}`,
    pageUrl: `${origin}/?repo=${canonical}`,
    alt: clampText(options?.label, MAX_LABEL_LEN) || DEFAULT_LABELS[options?.metric] || "RepoScope",
  };
}

export function buildBadgeMarkdown(fullName, siteOrigin = DEFAULT_ORIGIN, options) {
  const { badgeUrl, pageUrl, alt } = buildBadgeUrls(fullName, siteOrigin, options);
  const safeAlt = alt.replaceAll("[", "\\[").replaceAll("]", "\\]");
  return `[![${safeAlt}](${badgeUrl})](${pageUrl})`;
}

export function buildBadgeHtml(fullName, siteOrigin = DEFAULT_ORIGIN, options) {
  const { badgeUrl, pageUrl, alt } = buildBadgeUrls(fullName, siteOrigin, options);
  return `<a href="${escapeXml(pageUrl)}"><img src="${escapeXml(badgeUrl)}" alt="${escapeXml(alt)}" /></a>`;
}

function parseBadgePath(pathname) {
  if (typeof pathname !== "string" || !pathname.startsWith("/badge/") || !pathname.endsWith(".svg")) {
    return null;
  }
  const inner = pathname.slice("/badge/".length, -".svg".length);
  const parts = inner.split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  let owner;
  let repo;
  try {
    owner = decodeURIComponent(parts[0]);
    repo = decodeURIComponent(parts[1]);
  } catch {
    return null;
  }
  if (owner.includes("/") || owner.includes("\\") || repo.includes("/") || repo.includes("\\")) {
    return null;
  }
  try {
    const target = parseTarget(`${owner}/${repo}`);
    if (!target.repo || target.owner !== owner || target.repo !== repo) return null;
    return target;
  } catch {
    return null;
  }
}

function summarizeCiRuns(data) {
  const runs = data?.workflow_runs;
  if (!Array.isArray(runs)) return null;
  const completed = runs.filter(
    run => run?.status === "completed" &&
      ["success", "failure", "timed_out", "action_required", "startup_failure"].includes(run.conclusion),
  );
  const latest = runs[0];
  return {
    checked: completed.length,
    passed: completed.filter(run => run.conclusion === "success").length,
    latest: latest?.conclusion ?? latest?.status ?? null,
  };
}

function detectHasTests(tree) {
  if (!Array.isArray(tree?.tree)) return null;
  const found = tree.tree.some(
    file => file?.type === "blob" &&
      typeof file.path === "string" &&
      !/(^|\/)(vendor|node_modules|dist|build|\.venv)\//i.test(file.path) &&
      /\.(?:[cm]?[jt]sx?|py|go|rs|rb|php|java|kt|cs|cpp|swift|scala)$/i.test(file.path) &&
      (/(^|\/)(tests?|__tests__|spec)\//i.test(file.path) ||
        /(?:^|\/)test_|[._](?:test|spec)\.|Tests?\.(?:java|kt|cs|php|swift|scala)$/.test(file.path)),
  );
  return found ? true : tree.truncated ? null : false;
}

async function fetchGitHubJson(path, signal) {
  const response = await fetch("https://api.github.com" + path, {
    method: "GET",
    headers: { Accept: "application/vnd.github+json", "User-Agent": "RepoScope" },
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "follow",
    cache: "no-store",
    signal,
  });
  if (response.url && !response.url.startsWith("https://api.github.com/")) {
    throw new Error("Unexpected redirect");
  }
  if (!response.ok) {
    const status = response.status;
    const rateLimited = status === 429 ||
      (status === 403 && (response.headers?.get("x-ratelimit-remaining") === "0" || response.headers?.has("retry-after")));
    throw Object.assign(new Error("GitHub"), { status, rateLimited });
  }
  if (response.status === 204) return null;
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > 5 * 1024 * 1024) {
    throw new Error("Response too large");
  }
  return JSON.parse(text);
}

function canonicalTarget(repo, fallback) {
  if (typeof repo?.full_name === "string") {
    try {
      const parsed = parseTarget(repo.full_name);
      if (parsed.repo) return parsed;
    } catch { /* Fall back to requested target. */ }
  }
  return fallback;
}

async function fetchLightCi(target, signal) {
  const repo = await fetchGitHubJson(`/repos/${target.owner}/${target.repo}`, signal);
  if (!repo || repo.private !== false || repo.visibility === "internal") {
    return { ok: false, reason: "not_found" };
  }
  const branch = repo.default_branch;
  if (!branch) return { ok: true, ci: null };
  const canonical = canonicalTarget(repo, target);
  try {
    const data = await fetchGitHubJson(
      `/repos/${canonical.owner}/${canonical.repo}/actions/runs?branch=${encodeURIComponent(branch)}&event=push&per_page=5`,
      signal,
    );
    return { ok: true, ci: summarizeCiRuns(data) };
  } catch (error) {
    if (error?.rateLimited || error?.status === 429) {
      return { ok: false, reason: "rate_limited" };
    }
    return { ok: true, ci: null };
  }
}

async function fetchLightTests(target, signal) {
  const repo = await fetchGitHubJson(`/repos/${target.owner}/${target.repo}`, signal);
  if (!repo || repo.private !== false || repo.visibility === "internal") {
    return { ok: false, reason: "not_found" };
  }
  const canonical = canonicalTarget(repo, target);
  try {
    const data = await fetchGitHubJson(
      `/repos/${canonical.owner}/${canonical.repo}/git/trees/HEAD?recursive=1`,
      signal,
    );
    return { ok: true, hasTests: detectHasTests(data) };
  } catch (error) {
    if (error?.rateLimited || error?.status === 429) {
      return { ok: false, reason: "rate_limited" };
    }
    return { ok: true, hasTests: null };
  }
}

function summarizeReport(report) {
  if (!report?.repository || report.repository.private || report.repository.visibility === "internal") {
    return { ok: false, reason: "not_found" };
  }
  return {
    ok: true,
    archived: Boolean(report.repository.archived),
    scoreTotal: report.score?.total ?? null,
    ci: report.ci
      ? {
          checked: Number.isFinite(report.ci.checked) ? report.ci.checked : 0,
          passed: Number.isFinite(report.ci.passed) ? report.ci.passed : 0,
          latest: report.ci.latest ?? null,
        }
      : null,
    hasTests: report.hasTests ?? null,
    aiDetected: Boolean(
      (Array.isArray(report.aiAgents) && report.aiAgents.length > 0) ||
      (Array.isArray(report.aiMentions) && report.aiMentions.length > 0),
    ),
  };
}

function classifyError(error) {
  if (error?.status === 404) return "not_found";
  if (error?.rateLimited || error?.status === 429) return "rate_limited";
  if (typeof error?.message === "string" && error.message.includes("Приватный репозиторий")) {
    return "not_found";
  }
  return "unavailable";
}

function formatMetric(summary, metric) {
  if (!summary || !summary.ok) {
    const reason = summary?.reason;
    const value = reason === "not_found"
      ? "not found"
      : reason === "rate_limited"
        ? "rate limited"
        : "unavailable";
    return { value, color: "muted" };
  }

  if (metric === "ci") {
    const ci = summary.ci;
    if (!ci) return { value: "unknown", color: "muted" };
    if (ci.checked === 0) return { value: "none", color: "muted" };
    const latestFailed = ["failure", "timed_out", "startup_failure", "action_required"].includes(ci.latest);
    if (ci.passed === ci.checked && !latestFailed) return { value: "passing", color: "high" };
    if (ci.passed === 0) return { value: "failing", color: "low" };
    return { value: `Actions: ${ci.passed}/${ci.checked}`, color: latestFailed ? "low" : "mid" };
  }

  if (metric === "tests") {
    if (summary.hasTests === true) return { value: "found", color: "high" };
    if (summary.hasTests === false) return { value: "missing", color: "low" };
    return { value: "unknown", color: "muted" };
  }

  if (metric === "ai") {
    return summary.aiDetected
      ? { value: "AI detected", color: "good" }
      : { value: "human", color: "high" };
  }

  // Default: "score"
  if (summary.archived) return { value: "archived", color: "muted" };
  if (summary.scoreTotal == null) return { value: "n/a", color: "muted" };
  const total = summary.scoreTotal;
  const color = total >= 85 ? "high" : total >= 65 ? "good" : total >= 45 ? "mid" : "low";
  return { value: `${total}/100`, color };
}

function computeEtag(svg) {
  const digest = createHash("sha256").update(svg, "utf8").digest("hex").slice(0, 16);
  return `W/"${digest}"`;
}

function matchesIfNoneMatch(headerValue, etag) {
  if (typeof headerValue !== "string" || !headerValue.trim()) return false;
  const trimmed = headerValue.trim();
  if (trimmed === "*") return true;
  const normalize = tag => tag.trim().replace(/^W\//, "");
  const target = normalize(etag);
  return trimmed.split(",").some(part => normalize(part) === target);
}

function securityHeaders() {
  return {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cross-Origin-Resource-Policy": "cross-origin",
  };
}

export function createBadgeHandler(env = {}) {
  const memory = new Map();
  const inFlight = new Map();

  const client = env?.QUOTA_URL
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
    : null;

  if (client) {
    client.on("error", () => {});
    client.connect().catch(() => {});
  }

  function lruGet(key) {
    const entry = memory.get(key);
    if (!entry) return null;
    if (Date.now() >= entry.expiresAt) {
      memory.delete(key);
      return null;
    }
    memory.delete(key);
    memory.set(key, entry);
    return entry.data;
  }

  function lruSet(key, data, ttlMs) {
    if (memory.has(key)) memory.delete(key);
    memory.set(key, { data, expiresAt: Date.now() + ttlMs });
    while (memory.size > MAX_CACHE_ENTRIES) {
      const oldest = memory.keys().next().value;
      memory.delete(oldest);
    }
  }

  async function readCache(key) {
    const mem = lruGet(key);
    if (mem) return mem;
    if (!client?.isReady) return null;
    try {
      const raw = await client.withCommandOptions({ timeout: REDIS_TIMEOUT_MS }).get("rs:badge:" + key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.ok === "boolean") {
        lruSet(key, parsed, parsed.ok ? SUCCESS_TTL_MS : ERROR_TTL_MS);
        return parsed;
      }
    } catch { /* Best-effort cache; fall back silently. */ }
    return null;
  }

  function writeCache(key, summary) {
    const ttlMs = summary.ok ? SUCCESS_TTL_MS : ERROR_TTL_MS;
    lruSet(key, summary, ttlMs);
    if (client?.isReady) {
      client
        .withCommandOptions({ timeout: REDIS_TIMEOUT_MS })
        .set("rs:badge:" + key, JSON.stringify(summary), { PX: ttlMs })
        .catch(() => {});
    }
  }

  async function resolveRepo(target, metric = "score") {
    const fullKey = `${target.owner}/${target.repo}`.toLowerCase();
    const fullCached = await readCache(fullKey);
    if (fullCached) return fullCached;

    if (inFlight.has(fullKey)) return inFlight.get(fullKey);

    if (metric === "ci" || metric === "tests") {
      const lightKey = `${metric}:${fullKey}`;
      const lightCached = await readCache(lightKey);
      if (lightCached) return lightCached;

      if (inFlight.has(lightKey)) return inFlight.get(lightKey);

      const pending = (async () => {
        try {
          const signal = AbortSignal.timeout(ANALYZE_TIMEOUT_MS);
          const summary = metric === "ci"
            ? await fetchLightCi(target, signal)
            : await fetchLightTests(target, signal);
          writeCache(lightKey, summary);
          return summary;
        } catch (error) {
          const summary = { ok: false, reason: classifyError(error) };
          writeCache(lightKey, summary);
          return summary;
        } finally {
          inFlight.delete(lightKey);
        }
      })();

      inFlight.set(lightKey, pending);
      return pending;
    }

    const pending = (async () => {
      try {
        const report = await analyze(target, AbortSignal.timeout(ANALYZE_TIMEOUT_MS), false);
        const summary = summarizeReport(report);
        writeCache(fullKey, summary);
        return summary;
      } catch (error) {
        const summary = { ok: false, reason: classifyError(error) };
        writeCache(fullKey, summary);
        return summary;
      } finally {
        inFlight.delete(fullKey);
      }
    })();

    inFlight.set(fullKey, pending);
    return pending;
  }

  function sendSvg(req, res, status, svg, cacheControl) {
    const etag = computeEtag(svg);
    const headers = {
      ...securityHeaders(),
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": cacheControl,
      ETag: etag,
    };
    const ifNoneMatch = req.headers?.["if-none-match"] ?? req.headers?.["If-None-Match"];
    if (status === 200 && matchesIfNoneMatch(ifNoneMatch, etag)) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    const body = Buffer.from(svg, "utf8");
    headers["Content-Length"] = String(body.byteLength);
    res.writeHead(status, headers);
    res.end(req.method === "HEAD" ? undefined : body);
  }

  async function handle(req, res, url) {
    const method = req?.method;
    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, {
        ...securityHeaders(),
        Allow: "GET, HEAD",
        "Cache-Control": "no-store",
      });
      res.end();
      return;
    }

    const parsedUrl = url instanceof URL
      ? url
      : new URL(typeof url === "string" ? url : (req?.url || "/"), "http://127.0.0.1");
    const rawStyle = parsedUrl.searchParams.get("style");
    const style = rawStyle === "flat-square" ? "flat-square" : "flat";

    const target = parseBadgePath(parsedUrl.pathname);
    if (!target) {
      const svg = renderBadgeSvg({ label: "RepoScope", value: "invalid", color: "muted", style });
      sendSvg(req, res, 400, svg, "no-store");
      return;
    }

    const rawMetric = parsedUrl.searchParams.get("metric") || "score";
    const metric = VALID_METRICS.has(rawMetric) ? rawMetric : "score";
    const customLabel = clampText(parsedUrl.searchParams.get("label"), MAX_LABEL_LEN);
    const label = customLabel || DEFAULT_LABELS[metric];

    const summary = await resolveRepo(target, metric);
    const { value, color } = formatMetric(summary, metric);
    const svg = renderBadgeSvg({ label, value, color, style });
    const cacheControl = summary.ok
      ? "public, max-age=900, stale-while-revalidate=1800"
      : "public, max-age=120, stale-while-revalidate=300";
    sendSvg(req, res, 200, svg, cacheControl);
  }

  function close() {
    memory.clear();
    inFlight.clear();
    if (client?.isOpen) client.destroy();
  }

  return { handle, close };
}
