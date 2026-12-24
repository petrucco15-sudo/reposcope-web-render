// Web Badge Embed, Health Score Trend sparkline, and Offline Runtime Guard.
// Pure DOM construction, zero imports, CSP-safe & portable bundle safe.

const ext_DEFAULT_ORIGIN = "https://reposcope-5z6p.onrender.com";
const ext_REPO_RE = /^[\w.-]{1,39}\/[\w.-]{1,100}$/;
const ext_SVG_NS = "http://www.w3.org/2000/svg";
const ext_MAX_TREND_POINTS = 12;
const ext_OFFLINE_MESSAGE = "Нет подключения к сети — анализ новых репозиториев недоступен, сохранённая история доступна локально.";

function ext_normalizeOrigin(origin) {
  if (typeof origin !== "string" || !origin.trim()) return ext_DEFAULT_ORIGIN;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return ext_DEFAULT_ORIGIN;
    return parsed.origin;
  } catch {
    return ext_DEFAULT_ORIGIN;
  }
}

function ext_clearNode(node) {
  if (!node) return;
  if (typeof node.replaceChildren === "function") node.replaceChildren();
  else node.textContent = "";
}

function ext_ensureClass(el, className) {
  if (!el || !className) return;
  const current = typeof el.className === "string" ? el.className.trim() : "";
  if (!current) {
    el.className = className;
    return;
  }
  const tokens = current.split(/\s+/);
  if (!tokens.includes(className)) el.className = current + " " + className;
}

function ext_textNode(deps, tag, text) {
  if (typeof deps?.textNode === "function") return deps.textNode(tag, text);
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function ext_button(deps, label, listener) {
  if (typeof deps?.button === "function") return deps.button(label, listener);
  const node = ext_textNode(deps, "button", label);
  node.type = "button";
  node.addEventListener?.("click", listener);
  return node;
}

function ext_svgNode(tag, attrs = {}) {
  const node = typeof document.createElementNS === "function"
    ? document.createElementNS(ext_SVG_NS, tag)
    : document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (typeof node.setAttribute === "function") node.setAttribute(key, String(value));
    else node[key] = String(value);
  }
  return node;
}

function ext_pluralChecks(count) {
  const mod100 = Math.abs(count) % 100;
  const mod10 = mod100 % 10;
  if (mod100 >= 11 && mod100 <= 14) return "проверок";
  if (mod10 === 1) return "проверка";
  if (mod10 >= 2 && mod10 <= 4) return "проверки";
  return "проверок";
}

function ext_copyWithFeedback(text, btn, defaultLabel) {
  const applyCopied = () => {
    btn.textContent = "✓ Скопировано";
    if (btn.dataset) btn.dataset.copied = "true";
    if (btn._extCopyTimer) clearTimeout(btn._extCopyTimer);
    btn._extCopyTimer = setTimeout(() => {
      btn.textContent = defaultLabel;
      if (btn.dataset) btn.dataset.copied = "false";
      btn._extCopyTimer = null;
    }, 1800);
    btn._extCopyTimer?.unref?.();
  };

  const clipboard = globalThis.navigator?.clipboard;
  if (typeof clipboard?.writeText === "function") {
    try {
      const result = clipboard.writeText(text);
      if (result && typeof result.then === "function") {
        result.then(applyCopied, () => {});
      } else {
        applyCopied();
      }
      return;
    } catch {
      return;
    }
  }
}

export function buildBadgeSnippets(fullName, origin = ext_DEFAULT_ORIGIN) {
  if (typeof fullName !== "string" || !ext_REPO_RE.test(fullName)) return null;
  const [owner, repo] = fullName.split("/");
  if (owner === "." || owner === ".." || repo === "." || repo === "..") return null;

  const safeOrigin = ext_normalizeOrigin(origin);
  const svgUrl = safeOrigin + "/badge/" + encodeURIComponent(owner) + "/" + encodeURIComponent(repo) + ".svg";
  const reportUrl = safeOrigin + "/analyzer?repo=" + encodeURIComponent(fullName);
  const markdown = "[![RepoScope Health](" + svgUrl + ")](" + reportUrl + ")";
  const html = '<a href="' + reportUrl + '"><img src="' + svgUrl + '" alt="RepoScope Health"></a>';
  return { svgUrl, reportUrl, markdown, html };
}

export function renderBadgeEmbed(container, report, deps = {}) {
  if (!container) return null;

  const loc = globalThis.location;
  const isFileProtocol = loc?.protocol === "file:";
  const fullName = report?.repository?.full_name;
  const isPrivate = Boolean(report?.privateMode || report?.repository?.private);

  if (isPrivate || isFileProtocol || !fullName) {
    ext_clearNode(container);
    container.hidden = true;
    return null;
  }

  const origin = deps?.origin
    || (loc?.origin && (loc.protocol === "https:" || loc.protocol === "http:") ? loc.origin : ext_DEFAULT_ORIGIN);
  const snippets = buildBadgeSnippets(fullName, origin);
  if (!snippets) {
    ext_clearNode(container);
    container.hidden = true;
    return null;
  }

  const [owner, repo] = fullName.split("/");
  ext_ensureClass(container, "badge-embed");

  const head = document.createElement("div");
  head.className = "badge-embed-head";

  const title = ext_textNode(deps, "span", "Бейдж для README");
  title.className = "badge-embed-title";

  const img = document.createElement("img");
  img.className = "badge-embed-img";
  img.src = "/badge/" + encodeURIComponent(owner) + "/" + encodeURIComponent(repo) + ".svg";
  img.alt = "RepoScope Health badge";
  img.setAttribute?.("height", "20");
  img.height = 20;
  img.setAttribute?.("loading", "lazy");
  img.setAttribute?.("decoding", "async");

  head.append(title, img);

  const body = document.createElement("div");
  body.className = "badge-embed-body";

  const code = ext_textNode(deps, "code", snippets.markdown);
  code.className = "badge-embed-code";

  const actions = document.createElement("div");
  actions.className = "badge-embed-actions";

  const mdLabel = "Копировать Markdown";
  const mdBtn = ext_button(deps, mdLabel, () => ext_copyWithFeedback(snippets.markdown, mdBtn, mdLabel));
  mdBtn.className = "outline badge-copy-btn";

  const htmlLabel = "HTML";
  const htmlBtn = ext_button(deps, htmlLabel, () => ext_copyWithFeedback(snippets.html, htmlBtn, htmlLabel));
  htmlBtn.className = "outline badge-copy-btn";

  actions.append(mdBtn, htmlBtn);
  body.append(code, actions);

  container.hidden = false;
  container.replaceChildren(head, body);
  return snippets;
}

export function computeScoreTrend(entries, fullName) {
  const empty = { points: [], latest: null, previous: null, delta: null, direction: "none" };
  if (!Array.isArray(entries) || typeof fullName !== "string" || !fullName.trim()) return empty;

  const target = fullName.trim().toLowerCase();
  const matched = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || typeof entry !== "object") continue;
    const rawName = entry.name ?? entry.fullName ?? entry.repository?.full_name;
    if (typeof rawName !== "string" || rawName.trim().toLowerCase() !== target) continue;

    const rawTotal = typeof entry.score?.total === "number"
      ? entry.score.total
      : (typeof entry.total === "number" ? entry.total : null);
    if (!Number.isFinite(rawTotal) || rawTotal < 0 || rawTotal > 100) continue;

    const checkedAt = typeof entry.checkedAt === "string" ? entry.checkedAt : "";
    const parsedTs = Date.parse(checkedAt);
    matched.push({
      total: rawTotal,
      checkedAt,
      ts: Number.isFinite(parsedTs) ? parsedTs : null,
      order: i,
    });
  }

  if (!matched.length) return empty;

  matched.sort((a, b) => {
    if (a.ts !== null && b.ts !== null && a.ts !== b.ts) return a.ts - b.ts;
    if (a.ts !== null && b.ts === null) return 1;
    if (a.ts === null && b.ts !== null) return -1;
    return a.order - b.order;
  });

  const points = matched.slice(-ext_MAX_TREND_POINTS).map(({ total, checkedAt }) => ({ total, checkedAt }));
  const latest = points[points.length - 1].total;

  if (points.length < 2) {
    return { points, latest, previous: null, delta: null, direction: "none" };
  }

  const previous = points[points.length - 2].total;
  const delta = Number((latest - previous).toFixed(2));
  const direction = delta > 0 ? "up" : delta < 0 ? "down" : "flat";
  return { points, latest, previous, delta, direction };
}

export function renderScoreTrend(container, entries, fullName, deps = {}) {
  if (!container) return null;

  const trend = computeScoreTrend(entries, fullName);
  if (trend.points.length < 2) {
    ext_clearNode(container);
    container.hidden = true;
    return trend;
  }

  ext_ensureClass(container, "score-trend");
  if (container.dataset) container.dataset.dir = trend.direction;

  const width = 220;
  const height = 44;
  const padX = 8;
  const padY = 6;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const values = trend.points.map(p => p.total);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const isFlatLine = minVal === maxVal;
  const span = Math.max(10, maxVal - minVal);
  const lo = Math.max(0, minVal - span * 0.15);
  const hi = Math.min(100, maxVal + span * 0.15);
  const range = Math.max(1, hi - lo);

  const coords = trend.points.map((point, index) => {
    const x = padX + (index / (trend.points.length - 1)) * innerW;
    const y = isFlatLine
      ? height / 2
      : padY + (1 - (point.total - lo) / range) * innerH;
    return [Number(x.toFixed(1)), Number(y.toFixed(1))];
  });

  const polylinePoints = coords.map(([x, y]) => x + "," + y).join(" ");
  const baselineY = Number((height - padY).toFixed(1));
  const areaPoints = coords[0][0] + "," + baselineY + " " + polylinePoints + " " + coords[coords.length - 1][0] + "," + baselineY;

  const deltaText = trend.direction === "up"
    ? trend.previous + " → " + trend.latest + " (+" + trend.delta + ")"
    : trend.direction === "down"
      ? trend.previous + " → " + trend.latest + " (" + trend.delta + ")"
      : trend.latest + " · без изменений";

  const svg = ext_svgNode("svg", {
    viewBox: "0 0 " + width + " " + height,
    class: "score-trend-svg",
    role: "img",
    "aria-label": "Динамика оценки: " + deltaText,
  });

  const area = ext_svgNode("polygon", {
    class: "score-trend-area",
    points: areaPoints,
  });

  const polyline = ext_svgNode("polyline", {
    class: "score-trend-line",
    fill: "none",
    points: polylinePoints,
  });

  const dots = coords.map(([cx, cy], idx) => ext_svgNode("circle", {
    class: idx === coords.length - 1 ? "score-trend-dot is-latest" : "score-trend-dot",
    cx,
    cy,
    r: idx === coords.length - 1 ? 3.2 : 2,
  }));

  svg.append(area, polyline, ...dots);

  const meta = document.createElement("div");
  meta.className = "score-trend-meta";

  const title = ext_textNode(deps, "span", "Динамика Health Score");
  title.className = "score-trend-title";

  const count = ext_textNode(deps, "span", trend.points.length + " " + ext_pluralChecks(trend.points.length));
  count.className = "score-trend-count";

  meta.append(title, count);

  const pill = ext_textNode(deps, "span", deltaText);
  pill.className = "trend-delta";
  if (pill.dataset) pill.dataset.dir = trend.direction;

  const row = document.createElement("div");
  row.className = "score-trend-row";
  row.append(svg, pill);

  container.hidden = false;
  container.replaceChildren(meta, row);
  return trend;
}

export function initRuntimeGuard({ bannerEl } = {}) {
  const banner = bannerEl ?? (typeof document !== "undefined" ? document.getElementById?.("offline-banner") : null);
  const win = typeof globalThis.window !== "undefined" ? globalThis.window : null;

  const update = offline => {
    if (!banner) return;
    banner.hidden = !offline;
    if (offline) {
      banner.textContent = ext_OFFLINE_MESSAGE;
      banner.setAttribute?.("role", "status");
      banner.setAttribute?.("aria-live", "polite");
      if (banner.dataset) banner.dataset.state = "offline";
    } else if (banner.dataset) {
      banner.dataset.state = "online";
    }
  };

  const onOffline = () => update(true);
  const onOnline = () => update(false);

  const initialOffline = typeof globalThis.navigator !== "undefined" && globalThis.navigator?.onLine === false;
  update(initialOffline);

  if (typeof win?.addEventListener === "function") {
    win.addEventListener("offline", onOffline);
    win.addEventListener("online", onOnline);
  }

  return {
    update,
    destroy() {
      if (typeof win?.removeEventListener === "function") {
        win.removeEventListener("offline", onOffline);
        win.removeEventListener("online", onOnline);
      }
    },
  };
}
