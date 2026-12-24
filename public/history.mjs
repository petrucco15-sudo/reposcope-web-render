const HISTORY_KEY = "reposcope.history.web2";
const MAX_HISTORY = 50;
const HISTORY_DATE_TIME = new Intl.DateTimeFormat("ru", { dateStyle: "short", timeStyle: "medium" });
const HISTORY_DATE_SHORT = new Intl.DateTimeFormat("ru", { day: "numeric", month: "short" });

function historyTopLanguage(languages) {
  if (!languages || typeof languages !== "object") return null;
  let best = null;
  let max = -1;
  for (const [lang, bytes] of Object.entries(languages)) {
    if (typeof lang === "string" && lang && Number.isFinite(bytes) && bytes > max) {
      max = bytes;
      best = lang;
    }
  }
  return best;
}

function historyRelativeDate(value) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return "—";
  const diffMs = Date.now() - time;
  if (diffMs < 0) return HISTORY_DATE_SHORT.format(time);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "только что";
  if (mins < 60) return mins + " мин. назад";
  const hours = Math.floor(mins / 60);
  if (hours < 24) return hours + " ч. назад";
  const days = Math.floor(hours / 24);
  if (days === 1) return "вчера";
  if (days < 7) return days + " дн. назад";
  return HISTORY_DATE_SHORT.format(time);
}

function historyScoreTier(total) {
  if (!Number.isFinite(total)) return "none";
  return total >= 75 ? "high" : total >= 45 ? "mid" : "low";
}

function historyDownloadBlob(filename, content, mimeType) {
  const link = document.createElement("a");
  link.download = filename;
  link.href = URL.createObjectURL(new Blob([content], { type: mimeType }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export function ciLabel(ci) {
  if (!ci) return "Нет данных";
  const states = {
    success: "Успех", failure: "Ошибка", timed_out: "Тайм-аут", cancelled: "Отменён",
    in_progress: "В работе", queued: "В очереди", skipped: "Пропущен", action_required: "Нужно действие",
  };
  return ci.latest ? states[ci.latest] ?? ci.latest : "Нет запусков";
}

export function testLabel(value) {
  return value == null ? "Нет данных" : value ? "Найдены" : "Не найдены";
}

export function snapshotReport(report) {
  const { repository, score, ci, hasTests, testPath, lastCommit, commitSha, issueCount, pullCount } = report;
  return {
    aiMentions: report.aiMentions,
    name: repository.full_name, branch: repository.default_branch, checkedAt: report.checkedAt,
    commitSha, lastCommit, score, ci, hasTests, testPath, issueCount, pullCount,
    lastRelease: report.releases?.[0]?.published_at,
    archived: repository.archived, issuesEnabled: repository.has_issues,
    license: repository.license?.spdx_id, stars: repository.stargazers_count, forks: repository.forks_count,
    primaryLanguage: historyTopLanguage(report.languages),
    contributorCount: report.contributorCount ?? null,
    releaseCount: report.releaseCount ?? null,
    testCount: report.testCount ?? null,
    pinned: false,
  };
}

export function exportReportJson(report) {
  if (!report) return;
  const data = {
    ...snapshotReport(report),
    languages: report.languages,
    releases: report.releases?.map(r => r.tag_name),
    contributors: report.contributors?.map(r => ({ login: r.login, contributions: r.contributions })),
    hasReadme: report.hasReadme,
  };
  historyDownloadBlob(data.name.replace("/", "-") + "-reposcope.json", JSON.stringify(data, null, 2), "application/json");
}

export function initHistory({ resultEl, inputEl, analysisEl, onRecheck, getCurrentReport, formatDate, formatNumber, textNode, button }) {
  const historyPanel = document.createElement("details");
  historyPanel.id = "history";
  historyPanel.className = "panel";
  resultEl.before(historyPanel);

  let persistent = true;
  let records = [];
  let searchQuery = "";
  let sortMode = "newest";
  let diffOnly = false;
  let slotCount = 2;
  let selectedKeys = [];
  let nextCompareSlot = 1;
  let latestCompared = [];

  const recordKey = item => item.name + "@" + item.checkedAt;

  // Stored reports can outlive a schema change. Skip broken records individually.
  function validSnapshot(row) {
    if (typeof row?.name !== "string" || typeof row.checkedAt !== "string" ||
        !Number.isFinite(Date.parse(row.checkedAt))) return false;
    const { score, ci } = row;
    if (typeof score?.version !== "string" || !Number.isFinite(score.coverage) ||
        !(score.total === null || Number.isFinite(score.total)) ||
        !Array.isArray(score.warnings) || !score.warnings.every(w => typeof w === "string")) return false;
    const texts = [row.branch, row.commitSha, row.lastCommit, row.lastRelease, row.license, row.primaryLanguage, ci?.latest];
    const nums = [ci?.checked, ci?.passed, row.contributorCount, row.releaseCount, row.testCount];
    return texts.every(value => value == null || typeof value === "string") &&
      nums.every(value => value == null || Number.isFinite(value)) &&
      (row.pinned == null || typeof row.pinned === "boolean");
  }

  function trimHistory(items) {
    if (items.length <= MAX_HISTORY) return items.slice();
    const pinned = items.filter(item => item.pinned);
    const unpinned = items.filter(item => !item.pinned);
    const keepUnpinned = Math.max(0, MAX_HISTORY - pinned.length);
    const allowed = new Set([...pinned.slice(0, MAX_HISTORY), ...unpinned.slice(0, keepUnpinned)]);
    return items.filter(item => allowed.has(item)).slice(0, MAX_HISTORY);
  }

  try {
    const saved = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    if (Array.isArray(saved)) records = trimHistory(saved.filter(validSnapshot));
  } catch { persistent = false; }

  // Hydrate comparison targets from ?compare=owner/a,owner/b when matching snapshots exist.
  let openFromUrl = false;
  try {
    const param = typeof location !== "undefined" ? new URLSearchParams(location.search).get("compare") : "";
    if (param) {
      const requested = param.split(",").map(s => s.trim().toLowerCase()).filter(Boolean).slice(0, 3);
      const matchedKeys = [];
      for (const target of requested) {
        const match = records.find(item => item.name.toLowerCase() === target && !matchedKeys.includes(recordKey(item)));
        if (match) matchedKeys.push(recordKey(match));
      }
      if (matchedKeys.length >= 2) {
        selectedKeys = matchedKeys;
        slotCount = matchedKeys.length >= 3 && records.length >= 3 ? 3 : 2;
        openFromUrl = true;
      }
    }
  } catch { /* Ignore invalid or restricted location.search. */ }

  const compareButton = button("История и сравнение", () => {
    historyPanel.open = true;
    historyPanel.scrollIntoView({ block: "start" });
    historyPanel.querySelector("summary")?.focus({ preventScroll: true });
  });
  compareButton.setAttribute("aria-controls", "history");

  function syncCompareButton() {
    const current = getCurrentReport();
    compareButton.textContent = records.length ? "История и сравнение (" + records.length + ")" : "История и сравнение";
    compareButton.hidden = !records.length || Boolean(current?.privateMode);
  }

  function saveHistory(items, resetSelection = false) {
    records = trimHistory(items);
    if (resetSelection) selectedKeys = [];
    if (records.length < 3) slotCount = 2;
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(records));
      persistent = true;
    } catch { persistent = false; }
    renderHistory();
  }

  function resolveActiveIndices() {
    const count = Math.min(slotCount, records.length);
    const indices = [];
    for (let i = 0; i < count; i++) {
      const key = selectedKeys[i];
      const found = key ? records.findIndex(item => recordKey(item) === key) : -1;
      if (found >= 0 && !indices.includes(found)) {
        indices.push(found);
      } else {
        const fallback = records.findIndex((_, idx) => !indices.includes(idx));
        indices.push(fallback >= 0 ? fallback : 0);
      }
    }
    selectedKeys = indices.map(idx => recordKey(records[idx]));
    return indices;
  }

  function sortedFilteredRecords() {
    const query = searchQuery.trim().toLowerCase();
    const list = query
      ? records.filter(item =>
          item.name.toLowerCase().includes(query) ||
          (item.primaryLanguage && item.primaryLanguage.toLowerCase().includes(query)))
      : records.slice();

    list.sort((a, b) => {
      const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
      if (pinDiff !== 0) return pinDiff;
      if (sortMode === "score") {
        const diff = (b.score?.total ?? -1) - (a.score?.total ?? -1);
        if (diff !== 0) return diff;
      } else if (sortMode === "stars") {
        const diff = (b.stars ?? -1) - (a.stars ?? -1);
        if (diff !== 0) return diff;
      } else if (sortMode === "name") {
        const cmp = a.name.localeCompare(b.name, "en", { sensitivity: "base" });
        if (cmp !== 0) return cmp;
      }
      return Date.parse(b.checkedAt) - Date.parse(a.checkedAt);
    });
    return list;
  }

  function ciPassRate(item) {
    return item.ci?.checked ? item.ci.passed / item.ci.checked : null;
  }

  function commitTimestamp(item) {
    const ts = Date.parse(item.lastCommit);
    return Number.isFinite(ts) ? ts : null;
  }

  function computeVerdict(items) {
    const versions = new Set(items.map(r => r.score.version));
    const versionMismatch = versions.size > 1;
    const incomplete = items.some(r => r.score.coverage < 100 || r.score.total == null);
    const allScored = items.every(r => Number.isFinite(r.score.total));

    let winner = null;
    let badge = "";
    let text = "";
    let warning = "";

    if (versionMismatch) {
      warning = "Методики оценки различаются (" + [...versions].join(" vs ") + ") — прямое сравнение Health Score неточно.";
    } else if (!allScored) {
      warning = "У части проверок оценка Health Score недоступна или репозиторий в архиве — сравнение ограничено.";
    } else if (incomplete) {
      warning = "У части проверок полнота данных ниже 100% — итог сравнения предварительный.";
    }

    function secondaryReasons(best, other) {
      const reasons = [];
      const bestCommit = commitTimestamp(best);
      const otherCommit = commitTimestamp(other);
      if (bestCommit != null && otherCommit != null && bestCommit - otherCommit > 86_400_000) {
        reasons.push("более свежие коммиты");
      }
      const bestCi = ciPassRate(best);
      const otherCi = ciPassRate(other);
      if (bestCi != null && (otherCi == null || bestCi > otherCi)) {
        reasons.push("более стабильный CI");
      }
      if (best.hasTests === true && other.hasTests !== true) {
        reasons.push("есть признаки тестов");
      }
      if (Number.isFinite(best.stars) && Number.isFinite(other.stars) && best.stars > other.stars) {
        reasons.push("больше звёзд (" + formatNumber(best.stars) + ")");
      }
      if (Number.isFinite(best.contributorCount) && Number.isFinite(other.contributorCount) &&
          best.contributorCount > other.contributorCount) {
        reasons.push("больше участников");
      }
      return reasons;
    }

    if (!versionMismatch && allScored) {
      const ranked = items.slice().sort((a, b) =>
        (b.score.total - a.score.total) ||
        ((ciPassRate(b) ?? -1) - (ciPassRate(a) ?? -1)) ||
        ((commitTimestamp(b) ?? -1) - (commitTimestamp(a) ?? -1)) ||
        ((b.stars ?? -1) - (a.stars ?? -1))
      );
      const best = ranked[0];
      const second = ranked[1];
      const delta = best.score.total - second.score.total;
      if (delta > 0) {
        winner = best;
        badge = "Лидер: " + best.name;
        const reasons = ["Health Score выше на +" + delta, ...secondaryReasons(best, second)].slice(0, 4);
        text = reasons.join(", ") + ".";
      } else {
        const extra = secondaryReasons(best, second).slice(0, 3);
        badge = "Ничья по баллам · " + best.score.total;
        text = extra.length
          ? "Health Score совпадает (" + best.score.total + "); у " + best.name + " — " + extra.join(", ") + "."
          : "Health Score выбранных проверок совпадает (" + best.score.total + ").";
      }
    } else {
      badge = "Ограниченное сравнение";
      const starRanked = items.filter(r => Number.isFinite(r.stars)).sort((a, b) => b.stars - a.stars);
      const commitRanked = items.filter(r => commitTimestamp(r) != null).sort((a, b) => commitTimestamp(b) - commitTimestamp(a));
      const notes = [];
      if (starRanked.length >= 2 && starRanked[0].stars > starRanked[1].stars) {
        notes.push("больше звёзд у " + starRanked[0].name + " (" + formatNumber(starRanked[0].stars) + ")");
      }
      if (commitRanked.length >= 2 && commitTimestamp(commitRanked[0]) - commitTimestamp(commitRanked[1]) > 86_400_000) {
        notes.push("свежее коммиты у " + commitRanked[0].name);
      }
      text = notes.length ? "По доступным метрикам: " + notes.join("; ") + "." : "Сравните отдельные критерии в таблице ниже.";
    }

    return { winner, badge, text, warning, versionMismatch, incomplete };
  }

  function buildComparisonRows(items, versionMismatch) {
    return [
      { label: "Репозиторий", read: r => r.name, alwaysShow: true },
      { label: "Проверка", read: r => HISTORY_DATE_TIME.format(Date.parse(r.checkedAt)) },
      { label: "Ветка", read: r => r.branch },
      { label: "Коммит", read: r => String(r.commitSha ?? "—").slice(0, 8) },
      { label: "Основной язык", read: r => r.primaryLanguage || "—" },
      {
        label: "Health Score",
        read: r => r.score.total == null ? "—" : r.score.total + (r.score.preliminary ? " (предв.)" : ""),
        metric: r => versionMismatch ? null : (Number.isFinite(r.score.total) ? r.score.total : null),
        delta: !versionMismatch ? (r => Number.isFinite(r.score.total) ? r.score.total : null) : null,
      },
      { label: "ИИ в разработке", read: r => Array.isArray(r.aiMentions) ? r.aiMentions.join(" · ") || "Не обнаружен" : "—" },
      { label: "Полнота", read: r => r.score.coverage + "%", metric: r => Number.isFinite(r.score.coverage) ? r.score.coverage : null },
      {
        label: "Звёзды",
        read: r => formatNumber(r.stars),
        metric: r => Number.isFinite(r.stars) ? r.stars : null,
        delta: r => Number.isFinite(r.stars) ? r.stars : null,
      },
      { label: "Форки", read: r => formatNumber(r.forks), metric: r => Number.isFinite(r.forks) ? r.forks : null },
      { label: "Участники", read: r => formatNumber(r.contributorCount), metric: r => Number.isFinite(r.contributorCount) ? r.contributorCount : null },
      { label: "Релизы", read: r => formatNumber(r.releaseCount), metric: r => Number.isFinite(r.releaseCount) ? r.releaseCount : null },
      { label: "Последний коммит", read: r => formatDate(r.lastCommit), metric: r => commitTimestamp(r) },
      { label: "Последний релиз", read: r => formatDate(r.lastRelease), metric: r => { const ts = Date.parse(r.lastRelease); return Number.isFinite(ts) ? ts : null; } },
      {
        label: "Успешные проверки",
        read: r => r.ci?.checked ? r.ci.passed + " из " + r.ci.checked : "—",
        metric: r => r.ci?.checked ? (r.ci.passed / r.ci.checked) * 1000 + r.ci.passed : null,
      },
      { label: "Открытые issues", read: r => r.issuesEnabled === false ? "Отключены" : formatNumber(r.issueCount) },
      { label: "Открытые PR", read: r => formatNumber(r.pullCount) },
      { label: "Последний запуск CI", read: r => ciLabel(r.ci), metric: r => r.ci?.latest ? (r.ci.latest === "success" ? 1 : 0) : null },
      {
        label: "Признаки тестов",
        read: r => Number.isFinite(r.testCount) ? testLabel(r.hasTests) + " (" + formatNumber(r.testCount) + ")" : testLabel(r.hasTests),
        metric: r => r.hasTests == null ? null : (r.hasTests ? 1 + (Number.isFinite(r.testCount) ? r.testCount / 1_000_000 : 0) : 0),
      },
      { label: "Лицензия", read: r => r.license === "NOASSERTION" ? "Не определена" : r.license },
      { label: "Предупреждения", read: r => r.score.warnings.join(" ") || "—" },
    ];
  }

  function escapeMdCell(value) {
    return String(value ?? "—").replace(/\|/g, "\\|").replace(/\r?\n+/g, " ");
  }

  function buildMarkdown(items) {
    const verdict = items.length >= 2 ? computeVerdict(items) : null;
    const rows = buildComparisonRows(items, Boolean(verdict?.versionMismatch));
    const lines = ["## Сравнение репозиториев (RepoScope)", ""];
    if (verdict) {
      lines.push("**" + verdict.badge + "** — " + verdict.text);
      if (verdict.warning) lines.push("> " + verdict.warning);
      lines.push("");
    }
    lines.push("| Критерий | " + items.map(r => escapeMdCell(r.name)).join(" | ") + " |");
    lines.push("| --- | " + items.map(() => "---").join(" | ") + " |");
    for (const def of rows.slice(1)) {
      const values = items.map(item => escapeMdCell(def.read(item) ?? "—"));
      if (diffOnly && items.length >= 2 && new Set(values).size <= 1) continue;
      lines.push("| " + escapeMdCell(def.label) + " | " + values.join(" | ") + " |");
    }
    lines.push("", "_Сформировано в RepoScope · " + HISTORY_DATE_TIME.format(Date.now()) + "_");
    return lines.join("\n");
  }

  function formatDelta(delta) {
    const abs = formatNumber(Math.abs(delta));
    return (delta > 0 ? "+" : "−") + abs;
  }

  function flashButton(btn, label, original) {
    btn.textContent = label;
    setTimeout(() => { btn.textContent = original; }, 1800);
  }

  function triggerRecheck(name) {
    inputEl.value = name;
    analysisEl.scrollIntoView({ block: "start" });
    onRecheck(name);
  }

  function renderHistory() {
    historyPanel.hidden = !records.length;
    if (!records.length) {
      latestCompared = [];
      historyPanel.replaceChildren();
      historyPanel.open = false;
      syncCompareButton();
      return;
    }

    const activeIndices = resolveActiveIndices();
    const summary = textNode("summary", "История и сравнение · " + records.length);

    // nodes[1]: Management section (note + search/sort toolbar + interactive chips list)
    const manageSection = document.createElement("div");
    manageSection.className = "history-manage";

    const note = textNode("p", persistent
      ? "До " + MAX_HISTORY + " последних проверок в этом браузере."
      : "История доступна только до закрытия страницы.");
    note.className = "muted";

    const toolbar = document.createElement("div");
    toolbar.className = "history-toolbar";

    const searchInput = document.createElement("input");
    searchInput.type = "search";
    searchInput.className = "history-search";
    searchInput.placeholder = "Поиск по истории…";
    searchInput.setAttribute("aria-label", "Поиск по истории");
    searchInput.value = searchQuery;

    const sortSelect = document.createElement("select");
    sortSelect.className = "history-sort";
    sortSelect.setAttribute("aria-label", "Сортировка истории");
    for (const [val, label] of [
      ["newest", "Сначала новые"],
      ["score", "По Health Score ↓"],
      ["stars", "По звёздам ↓"],
      ["name", "По имени A–Z"],
    ]) {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = label;
      sortSelect.append(opt);
    }
    sortSelect.value = sortMode;
    toolbar.append(searchInput, sortSelect);

    const historyList = document.createElement("div");
    historyList.className = "history-list";
    historyList.setAttribute("role", "list");

    manageSection.append(note, toolbar, historyList);

    // nodes[2]: Comparison selectors & controls
    const selectors = document.createElement("div");
    selectors.className = "report-actions history-controls";

    const selects = activeIndices.map((recIndex, slotIdx) => {
      const select = document.createElement("select");
      select.setAttribute("aria-label", "Проверка " + (slotIdx + 1));
      records.forEach((item, i) => {
        const prefix = item.pinned ? "★ " : "";
        select.add(new Option(prefix + item.name + " · " + HISTORY_DATE_TIME.format(Date.parse(item.checkedAt)), i));
      });
      select.selectedIndex = recIndex;
      select.addEventListener("change", () => {
        selectedKeys = selects.map(sel => recordKey(records[sel.selectedIndex] ?? records[0]));
        compare();
        renderHistoryList();
      });
      selectors.append(select);
      return select;
    });

    if (records.length >= 3) {
      const thirdBtn = button(slotCount === 3 ? "Убрать 3-й" : "+ 3-й репозиторий", () => {
        if (slotCount === 3) {
          slotCount = 2;
          selectedKeys = selectedKeys.slice(0, 2);
        } else {
          slotCount = 3;
          const used = new Set(selects.map(sel => sel.selectedIndex));
          const extraIdx = records.findIndex((_, idx) => !used.has(idx));
          if (extraIdx >= 0) selectedKeys = [...selectedKeys.slice(0, 2), recordKey(records[extraIdx])];
        }
        renderHistory();
      });
      thirdBtn.className = "history-third-btn";
      selectors.append(thirdBtn);
    }

    if (records.length >= 2) {
      const swap = button("⇄ Поменять", () => {
        const first = selects[0].selectedIndex;
        selects[0].selectedIndex = selects[1].selectedIndex;
        selects[1].selectedIndex = first;
        selectedKeys = selects.map(sel => recordKey(records[sel.selectedIndex] ?? records[0]));
        compare();
        renderHistoryList();
      });
      swap.title = "Поменять столбцы местами";
      selectors.append(swap);
    }

    const recheck = button("Повторить проверку", () => {
      const item = records[selects[0].selectedIndex];
      if (!item) return;
      triggerRecheck(item.name);
    });
    recheck.title = "Заново проанализировать выбранный слева репозиторий";
    selectors.append(recheck);

    const diffLabel = document.createElement("label");
    diffLabel.className = "diff-toggle";
    const diffCheckbox = document.createElement("input");
    diffCheckbox.type = "checkbox";
    diffCheckbox.checked = diffOnly;
    diffCheckbox.addEventListener("change", () => {
      diffOnly = Boolean(diffCheckbox.checked);
      compare();
    });
    diffLabel.append(diffCheckbox, textNode("span", "Только отличия"));
    if (records.length < 2) diffLabel.hidden = true;
    selectors.append(diffLabel);

    // nodes[3]: Verdict card + status hint
    const statusWrap = document.createElement("div");
    statusWrap.className = "history-status-wrap";
    const verdictCard = document.createElement("section");
    verdictCard.className = "compare-verdict";
    verdictCard.hidden = true;
    const hint = textNode("p", "");
    hint.className = "muted history-hint";
    statusWrap.append(verdictCard, hint);

    // nodes[4]: Comparison table (kept directly at index 4 for tests/report.test.mjs compatibility!)
    const table = document.createElement("table");
    table.className = "compare-table compare-table-wrap";

    // nodes[5]: Export, share & clear footer actions
    const footerActions = document.createElement("div");
    footerActions.className = "compare-actions";

    const copyMdBtn = button("Копировать Markdown", async () => {
      if (!latestCompared.length) return;
      try {
        await navigator.clipboard.writeText(buildMarkdown(latestCompared));
        flashButton(copyMdBtn, "Скопировано ✓", "Копировать Markdown");
      } catch {
        hint.textContent = "Браузер запретил доступ к буферу обмена — используйте «Скачать .md».";
      }
    });

    const downloadMdBtn = button("Скачать .md", () => {
      if (!latestCompared.length) return;
      historyDownloadBlob("reposcope-compare.md", buildMarkdown(latestCompared), "text/markdown;charset=utf-8");
    });

    const exportJsonBtn = button("Экспорт JSON", () => {
      if (!latestCompared.length) return;
      const verdict = latestCompared.length >= 2 ? computeVerdict(latestCompared) : null;
      const rows = buildComparisonRows(latestCompared, Boolean(verdict?.versionMismatch)).map(def => ({
        label: def.label,
        values: latestCompared.map(item => def.read(item) ?? "—"),
      }));
      const payload = {
        exportedAt: new Date().toISOString(),
        comparedCount: latestCompared.length,
        methodologiesMatch: verdict ? !verdict.versionMismatch : true,
        verdict: verdict ? { badge: verdict.badge, summary: verdict.text, warning: verdict.warning || null } : null,
        repositories: latestCompared,
        rows,
      };
      historyDownloadBlob("reposcope-compare.json", JSON.stringify(payload, null, 2), "application/json");
    });

    const shareLinkBtn = button("Ссылка", async () => {
      if (!latestCompared.length) return;
      if (typeof location === "undefined" || location.protocol === "file:") {
        hint.textContent = "Ссылкой для сравнения можно поделиться в веб-версии RepoScope.";
        return;
      }
      try {
        const share = new URL(location.href);
        share.searchParams.delete("repo");
        share.searchParams.set("compare", latestCompared.map(r => r.name).join(","));
        share.hash = "";
        await navigator.clipboard.writeText(share.href);
        flashButton(shareLinkBtn, "Скопировано ✓", "Ссылка");
      } catch {
        hint.textContent = "Браузер запретил доступ к буферу обмена.";
      }
    });

    const clear = button("Очистить историю", () => {
      if (confirm("Удалить все сохранённые проверки из этого браузера?")) {
        saveHistory([], true);
        syncCompareButton();
      }
    });
    clear.className = "history-clear-btn";

    footerActions.append(copyMdBtn, downloadMdBtn, exportJsonBtn, shareLinkBtn, clear);

    function renderHistoryList() {
      const visible = sortedFilteredRecords();
      const selectedIdxList = selects.map(sel => sel.selectedIndex);

      if (!visible.length) {
        const empty = textNode("p", "Ничего не найдено по запросу «" + searchQuery.trim() + "».");
        empty.className = "muted history-empty";
        historyList.replaceChildren(empty);
        return;
      }

      const chips = visible.map(item => {
        const recIdx = records.indexOf(item);
        const slotPos = selectedIdxList.indexOf(recIdx);
        const isCompared = slotPos >= 0;

        const chip = document.createElement("article");
        chip.setAttribute("role", "listitem");
        chip.className = "history-chip" + (item.pinned ? " is-pinned" : "") + (isCompared ? " is-compared" : "");

        const head = document.createElement("div");
        head.className = "history-chip-head";
        const nameEl = textNode("span", item.name);
        nameEl.className = "history-chip-name";
        nameEl.title = item.name;
        const scoreVal = item.score?.total;
        const badge = textNode("span", Number.isFinite(scoreVal) ? String(scoreVal) : "—");
        badge.className = "history-score-badge";
        badge.dataset.tier = historyScoreTier(scoreVal);
        badge.title = Number.isFinite(scoreVal) ? "Health Score: " + scoreVal + " / 100" : "Оценка недоступна";
        head.append(nameEl, badge);

        const meta = document.createElement("div");
        meta.className = "history-chip-meta";
        const dateEl = textNode("span", historyRelativeDate(item.checkedAt));
        dateEl.className = "history-chip-date";
        dateEl.title = HISTORY_DATE_TIME.format(Date.parse(item.checkedAt));
        meta.append(dateEl);
        if (item.primaryLanguage) {
          const langEl = textNode("span", item.primaryLanguage);
          langEl.className = "history-lang-tag";
          meta.append(langEl);
        }
        if (isCompared) {
          const slotTag = textNode("span", "№" + (slotPos + 1));
          slotTag.className = "history-slot-tag";
          meta.append(slotTag);
        }

        const chipActions = document.createElement("div");
        chipActions.className = "history-chip-actions";

        const pinBtn = button(item.pinned ? "★" : "☆", () => {
          item.pinned = !item.pinned;
          saveHistory(records, false);
        });
        pinBtn.className = "history-pin-btn";
        pinBtn.setAttribute("aria-pressed", String(Boolean(item.pinned)));
        pinBtn.setAttribute("aria-label", (item.pinned ? "Открепить " : "Закрепить ") + item.name);
        pinBtn.title = item.pinned ? "Открепить" : "Закрепить сверху";

        const cmpBtn = button(isCompared ? "В сравнении" : "В сравнение", () => {
          if (recIdx < 0) return;
          if (!isCompared && selects.length) {
            const slot = selects.length === 1 ? 0 : (nextCompareSlot % selects.length);
            nextCompareSlot = (slot + 1) % selects.length;
            selects[slot].selectedIndex = recIdx;
            selectedKeys = selects.map(sel => recordKey(records[sel.selectedIndex] ?? records[0]));
            compare();
            renderHistoryList();
          }
          table.scrollIntoView({ block: "nearest" });
        });
        cmpBtn.className = "history-compare-btn";

        const recheckBtn = button("↻", () => triggerRecheck(item.name));
        recheckBtn.className = "history-recheck-btn";
        recheckBtn.setAttribute("aria-label", "Повторить проверку " + item.name);
        recheckBtn.title = "Повторить проверку";

        const delBtn = button("✕", () => {
          const key = recordKey(item);
          selectedKeys = selectedKeys.filter(k => k !== key);
          saveHistory(records.filter(r => r !== item), false);
          syncCompareButton();
        });
        delBtn.className = "history-delete-btn";
        delBtn.setAttribute("aria-label", "Удалить запись " + item.name);
        delBtn.title = "Удалить запись";

        chipActions.append(pinBtn, cmpBtn, recheckBtn, delBtn);
        chip.append(head, meta, chipActions);
        return chip;
      });

      historyList.replaceChildren(...chips);
    }

    searchInput.addEventListener("input", () => {
      searchQuery = searchInput.value;
      renderHistoryList();
    });
    sortSelect.addEventListener("change", () => {
      sortMode = sortSelect.value || "newest";
      renderHistoryList();
    });

    function renderVerdict(items, verdict) {
      if (items.length < 2) {
        verdictCard.hidden = true;
        verdictCard.replaceChildren();
        return;
      }
      verdictCard.hidden = false;

      const head = document.createElement("div");
      head.className = "compare-verdict-head";
      const winnerBadge = textNode("span", verdict.badge);
      winnerBadge.className = "compare-winner-badge";
      winnerBadge.dataset.state = verdict.winner ? "leader" : verdict.versionMismatch || verdict.incomplete ? "limited" : "tie";
      head.append(winnerBadge);

      const bars = document.createElement("div");
      bars.className = "compare-bars";
      for (const item of items) {
        const row = document.createElement("div");
        row.className = "compare-bar-row" + (verdict.winner === item ? " is-winner" : "");
        const nameNode = textNode("span", (verdict.winner === item ? "★ " : "") + item.name);
        nameNode.className = "compare-bar-name";
        nameNode.title = item.name;
        const scoreNum = item.score?.total;
        const valNode = textNode("span", Number.isFinite(scoreNum) ? scoreNum + " / 100" : "—");
        valNode.className = "compare-bar-val";
        const track = document.createElement("div");
        track.className = "compare-bar-track";
        track.setAttribute("aria-hidden", "true");
        const fill = document.createElement("span");
        fill.className = "compare-bar-fill";
        const pct = Number.isFinite(scoreNum) ? Math.max(0, Math.min(100, scoreNum)) : 0;
        fill.style.setProperty("--fill", pct + "%");
        fill.dataset.tier = historyScoreTier(scoreNum);
        track.append(fill);
        row.append(nameNode, valNode, track);
        bars.append(row);
      }

      const nodes = [head];
      if (verdict.warning) {
        const warnEl = textNode("p", verdict.warning);
        warnEl.className = "compare-verdict-warn";
        nodes.push(warnEl);
      }
      nodes.push(bars);
      const textEl = textNode("p", verdict.text);
      textEl.className = "compare-verdict-text";
      nodes.push(textEl);
      verdictCard.replaceChildren(...nodes);
    }

    function compare() {
      const items = [...new Set(selects.map(select => records[select.selectedIndex]).filter(Boolean))];
      latestCompared = items;
      table.dataset.cols = String(items.length);
      const verdict = items.length >= 2 ? computeVerdict(items) : null;
      const rows = buildComparisonRows(items, Boolean(verdict?.versionMismatch));

      renderVerdict(items, verdict);
      table.replaceChildren();

      let diffCount = 0;
      let hiddenCount = 0;
      for (const def of rows) {
        const values = items.map(item => def.read(item) ?? "—");
        const hasDiff = items.length >= 2 && new Set(values).size > 1;
        if (hasDiff) diffCount += 1;
        if (diffOnly && items.length >= 2 && !def.alwaysShow && !hasDiff) {
          hiddenCount += 1;
          continue;
        }

        const row = table.insertRow();
        const title = textNode("th", def.label);
        title.scope = "row";
        row.append(title);

        let bestMetric = -Infinity;
        let worstMetric = Infinity;
        let metricVals = null;
        if (items.length >= 2 && typeof def.metric === "function") {
          metricVals = items.map(item => def.metric(item));
          const finite = metricVals.filter(v => Number.isFinite(v));
          if (finite.length >= 2) {
            bestMetric = Math.max(...finite);
            worstMetric = Math.min(...finite);
          }
        }
        const canHighlightBest = metricVals && bestMetric > worstMetric;

        const deltaVals = items.length === 2 && typeof def.delta === "function"
          ? items.map(item => def.delta(item))
          : null;
        const canShowDelta = deltaVals && Number.isFinite(deltaVals[0]) && Number.isFinite(deltaVals[1]) && deltaVals[0] !== deltaVals[1];

        for (let i = 0; i < values.length; i++) {
          const cell = row.insertCell();
          cell.textContent = values[i];
          if (canHighlightBest && Number.isFinite(metricVals[i]) && metricVals[i] === bestMetric) {
            cell.className = "cell-best";
          }
          if (canShowDelta) {
            const delta = i === 0 ? deltaVals[0] - deltaVals[1] : deltaVals[1] - deltaVals[0];
            const pill = textNode("span", formatDelta(delta));
            pill.className = "delta-badge " + (delta > 0 ? "delta-pos" : "delta-neg");
            cell.append(" ", pill);
          }
        }
        if (hasDiff) row.className = "changed";
      }

      if (items.length < 2) {
        hint.textContent = "Для сравнения выберите две разные проверки.";
      } else if (verdict.versionMismatch || verdict.incomplete) {
        hint.textContent = "Методика различается или данных недостаточно для прямого сравнения баллов." +
          (hiddenCount ? " Скрыто одинаковых строк: " + hiddenCount + "." : "");
      } else if (diffCount) {
        hint.textContent = "Отличий в таблице: " + diffCount + " (подсвечены цветом)." +
          (hiddenCount ? " Скрыто одинаковых строк: " + hiddenCount + "." : "");
      } else {
        hint.textContent = "Показатели выбранных проверок совпадают." +
          (hiddenCount ? " Скрыто одинаковых строк: " + hiddenCount + "." : "");
      }
    }

    historyPanel.replaceChildren(summary, manageSection, selectors, statusWrap, table, footerActions);
    renderHistoryList();
    compare();
    syncCompareButton();
  }

  renderHistory();
  if (openFromUrl && records.length >= 2) historyPanel.open = true;

  return {
    panel: historyPanel,
    compareButton,
    record(report) { saveHistory([snapshotReport(report), ...records], true); },
    syncCompareButton,
    close() { historyPanel.open = false; },
    getCompareTargets() { return latestCompared.map(item => item.name); },
    getRecords() { return records.slice(); },
  };
}
