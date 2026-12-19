const HISTORY_KEY = "reposcope.history.web2";
const HISTORY_DATE_TIME = new Intl.DateTimeFormat("ru", { dateStyle: "short", timeStyle: "medium" });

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
  const link = document.createElement("a");
  link.download = data.name.replace("/", "-") + "-reposcope.json";
  link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export function initHistory({ resultEl, inputEl, analysisEl, onRecheck, getCurrentReport, formatDate, formatNumber, textNode, button }) {
  const historyPanel = document.createElement("details");
  historyPanel.id = "history";
  historyPanel.className = "panel";
  resultEl.before(historyPanel);

  let persistent = true;
  let records = [];

  // Stored reports can outlive a schema change. Skip broken records individually.
  function validSnapshot(row) {
    if (typeof row?.name !== "string" || typeof row.checkedAt !== "string" ||
        !Number.isFinite(Date.parse(row.checkedAt))) return false;
    const { score, ci } = row;
    if (typeof score?.version !== "string" || !Number.isFinite(score.coverage) ||
        !(score.total === null || Number.isFinite(score.total)) ||
        !Array.isArray(score.warnings) || !score.warnings.every(w => typeof w === "string")) return false;
    const texts = [row.branch, row.commitSha, row.lastCommit, row.lastRelease, row.license, ci?.latest];
    return texts.every(value => value == null || typeof value === "string") &&
      [ci?.checked, ci?.passed].every(value => value == null || Number.isFinite(value));
  }

  try {
    const saved = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    if (Array.isArray(saved)) records = saved.filter(validSnapshot).slice(0, 20);
  } catch { persistent = false; }

  const compareButton = button("История и сравнение", () => {
    historyPanel.open = true;
    historyPanel.scrollIntoView({ block: "start" });
    historyPanel.querySelector("summary").focus({ preventScroll: true });
  });
  compareButton.setAttribute("aria-controls", "history");

  function syncCompareButton() {
    const current = getCurrentReport();
    compareButton.textContent = records.length ? "История и сравнение (" + records.length + ")" : "История и сравнение";
    compareButton.hidden = !records.length || Boolean(current?.privateMode);
  }

  function saveHistory(items) {
    records = items.slice(0, 20);
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(records));
      persistent = true;
    } catch { persistent = false; }
    renderHistory();
  }

  function renderHistory() {
    historyPanel.hidden = !records.length;
    if (!records.length) {
      historyPanel.replaceChildren();
      historyPanel.open = false;
      return;
    }
    const summary = textNode("summary", "История и сравнение · " + records.length);
    const note = textNode("p", persistent ? "До 20 последних проверок в этом браузере." : "История доступна только до закрытия страницы.");
    note.className = "muted";
    const selectors = document.createElement("div");
    selectors.className = "report-actions";
    const table = document.createElement("table");
    const hint = textNode("p", "");
    hint.className = "muted";
    const selects = Array.from({ length: Math.min(2, records.length) }, (_, index) => {
      const select = document.createElement("select");
      select.setAttribute("aria-label", "Проверка " + (index + 1));
      records.forEach((item, i) => select.add(new Option(item.name + " · " + HISTORY_DATE_TIME.format(Date.parse(item.checkedAt)), i)));
      select.selectedIndex = index;
      select.addEventListener("change", compare);
      selectors.append(select);
      return select;
    });
    if (records.length >= 2) {
      const swap = button("⇄ Поменять", () => {
        const first = selects[0].selectedIndex;
        selects[0].selectedIndex = selects[1].selectedIndex;
        selects[1].selectedIndex = first;
        compare();
      });
      swap.title = "Поменять столбцы местами";
      selectors.append(swap);
    }
    const recheck = button("Повторить проверку", () => {
      const item = records[selects[0].selectedIndex];
      if (!item) return;
      inputEl.value = item.name;
      analysisEl.scrollIntoView({ block: "start" });
      onRecheck(item.name);
    });
    recheck.title = "Заново проанализировать выбранный слева репозиторий";
    selectors.append(recheck);

    function compare() {
      const items = [...new Set(selects.map(select => records[select.selectedIndex]))];
      const rows = [
        ["Репозиторий", r => r.name],
        ["Проверка", r => HISTORY_DATE_TIME.format(Date.parse(r.checkedAt))],
        ["Ветка", r => r.branch],
        ["Коммит", r => String(r.commitSha ?? "—").slice(0, 8)],
        ["Health Score", r => r.score.total == null ? "—" : r.score.total + (r.score.preliminary ? " (предв.)" : "")],
        ["Нейросети", r => Array.isArray(r.aiMentions) ? r.aiMentions.join(" · ") || "Не обнаружены" : "—"],
        ["Полнота", r => r.score.coverage + "%"],
        ["Звёзды", r => formatNumber(r.stars)],
        ["Последний коммит", r => formatDate(r.lastCommit)],
        ["Последний релиз", r => formatDate(r.lastRelease)],
        ["Успешные проверки", r => r.ci?.checked ? r.ci.passed + " из " + r.ci.checked : "—"],
        ["Открытые issues", r => r.issuesEnabled === false ? "Отключены" : formatNumber(r.issueCount)],
        ["Открытые PR", r => formatNumber(r.pullCount)],
        ["Последний запуск CI", r => ciLabel(r.ci)],
        ["Признаки тестов", r => testLabel(r.hasTests)],
        ["Лицензия", r => r.license === "NOASSERTION" ? "Не определена" : r.license],
        ["Предупреждения", r => r.score.warnings.join(" ") || "—"],
      ];
      table.replaceChildren();
      let diffCount = 0;
      for (const [label, read] of rows) {
        const row = table.insertRow();
        const title = textNode("th", label);
        title.scope = "row";
        row.append(title);
        const values = items.map(item => read(item) ?? "—");
        for (const value of values) row.insertCell().textContent = value;
        if (items.length === 2 && values[0] !== values[1]) {
          row.className = "changed";
          diffCount += 1;
        }
      }
      hint.textContent = items.length === 1 ? "Для сравнения выберите две разные проверки."
        : items[0].score.version !== items[1].score.version || items.some(r => r.score.coverage < 100 || r.score.total == null)
          ? "Методика различается или данных недостаточно для прямого сравнения баллов."
          : diffCount ? "Отличий в таблице: " + diffCount + " (подсвечены цветом)." : "Показатели выбранных проверок совпадают.";
    }

    const clear = button("Очистить историю", () => {
      if (confirm("Удалить все сохранённые проверки из этого браузера?")) {
        saveHistory([]);
        syncCompareButton();
      }
    });
    historyPanel.replaceChildren(summary, note, selectors, hint, table, clear);
    compare();
    syncCompareButton();
  }

  renderHistory();

  return {
    panel: historyPanel,
    compareButton,
    record(report) { saveHistory([snapshotReport(report), ...records]); },
    syncCompareButton,
    close() { historyPanel.open = false; },
  };
}
