import { healthScore } from "./github.mjs";

const CRIT_STORAGE_KEY = "reposcope.criteria.v1";

export const CRIT_BASE_ITEMS = [
  { key: "activity", label: "Активность", defaultWeight: 25 },
  { key: "ci", label: "GitHub Actions", defaultWeight: 25 },
  { key: "tests", label: "Файлы тестов", defaultWeight: 15 },
  { key: "contributors", label: "Участники", defaultWeight: 10 },
  { key: "releases", label: "Релизы", defaultWeight: 10 },
  { key: "readme", label: "README", defaultWeight: 8 },
  { key: "license", label: "Лицензия", defaultWeight: 7 },
];

export const CRIT_EXTRA_ITEMS = [
  { key: "security", label: "SECURITY.md", defaultWeight: 6, hint: "Политика раскрытия уязвимостей" },
  { key: "lockfile", label: "Lockfile", defaultWeight: 6, hint: "Фиксация версий зависимостей" },
  { key: "dependencyBot", label: "Dependabot / Renovate", defaultWeight: 5, hint: "Автообновление зависимостей" },
  { key: "busFactor", label: "Bus factor ≥ 2", defaultWeight: 8, hint: "Нет критичной зависимости от 1 автора" },
  { key: "linter", label: "Линтер / типы", defaultWeight: 5, hint: "tsconfig, eslint, biome, ruff и др." },
  { key: "docker", label: "Docker / Devcontainer", defaultWeight: 4, hint: "Контейнеризация и воспроизводимая среда" },
  { key: "community", label: "CONTRIBUTING / CHANGELOG", defaultWeight: 5, hint: "Документация для контрибьюторов и список изменений" },
];

export const CRIT_RULE_TYPES = [
  { id: "file", label: "Файл в репозитории", placeholder: "например: Dockerfile, docs/, playwright.config.*", needsValue: true },
  { id: "stars", label: "Минимум звёзд ≥ N", placeholder: "например: 500", needsValue: true },
  { id: "contributors", label: "Минимум участников ≥ N", placeholder: "например: 5", needsValue: true },
  { id: "freshness", label: "Коммит не старше N дней", placeholder: "например: 30", needsValue: true },
  { id: "language", label: "Язык в стеке", placeholder: "например: TypeScript, Rust", needsValue: true },
  { id: "license", label: "Разрешённая лицензия (SPDX)", placeholder: "например: MIT, Apache-2.0", needsValue: true },
  { id: "no_ai", label: "Без ИИ-агентов в истории", placeholder: "", needsValue: false },
];

export const CRIT_PRESETS = {
  standard: {
    id: "standard",
    label: "Стандарт (web-3)",
    shortLabel: "web-3",
    weights: { activity: 25, ci: 25, tests: 15, contributors: 10, releases: 10, readme: 8, license: 7 },
    extras: {},
    custom: [],
  },
  opensource: {
    id: "opensource",
    label: "Open Source / Библиотека",
    shortLabel: "Open Source",
    weights: { activity: 18, ci: 20, tests: 15, contributors: 12, releases: 12, readme: 8, license: 7 },
    extras: { security: 4, busFactor: 6, community: 4 },
    custom: [],
  },
  production: {
    id: "production",
    label: "Строгий Production",
    shortLabel: "Production",
    weights: { activity: 20, ci: 28, tests: 20, contributors: 8, releases: 8, readme: 4, license: 6 },
    extras: { security: 8, lockfile: 8, dependencyBot: 6, busFactor: 8, linter: 6 },
    custom: [],
  },
};

function crit_clampWeight(value, fallback = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(40, Math.round(num)));
}

export function defaultCriteriaProfile() {
  const std = CRIT_PRESETS.standard;
  return {
    preset: "standard",
    weights: { ...std.weights },
    extras: {},
    custom: [],
  };
}

export function normalizeCriteriaProfile(raw) {
  const base = defaultCriteriaProfile();
  if (!raw || typeof raw !== "object") return base;
  const preset = typeof raw.preset === "string" && (raw.preset === "custom" || raw.preset in CRIT_PRESETS)
    ? raw.preset : "custom";
  const weights = {};
  for (const item of CRIT_BASE_ITEMS) {
    weights[item.key] = crit_clampWeight(raw.weights?.[item.key], item.defaultWeight);
  }
  const extras = {};
  for (const item of CRIT_EXTRA_ITEMS) {
    const val = crit_clampWeight(raw.extras?.[item.key], 0);
    if (val > 0) extras[item.key] = val;
  }
  const validTypes = new Set(CRIT_RULE_TYPES.map(t => t.id));
  const custom = Array.isArray(raw.custom)
    ? raw.custom
      .filter(rule => rule && typeof rule === "object" && validTypes.has(rule.type))
      .slice(0, 15)
      .map((rule, idx) => ({
        id: typeof rule.id === "string" && rule.id ? rule.id.slice(0, 40) : "rule-" + (idx + 1),
        label: String(rule.label ?? "").trim().slice(0, 60) || "Свой критерий",
        type: rule.type,
        value: String(rule.value ?? "").trim().slice(0, 120),
        weight: Math.max(1, crit_clampWeight(rule.weight, 10)),
      }))
    : [];
  return { preset, weights, extras, custom };
}

export function loadCriteriaProfile() {
  try {
    const raw = globalThis.localStorage?.getItem?.(CRIT_STORAGE_KEY);
    if (!raw) return defaultCriteriaProfile();
    return normalizeCriteriaProfile(JSON.parse(raw));
  } catch {
    return defaultCriteriaProfile();
  }
}

export function saveCriteriaProfile(profile) {
  const clean = normalizeCriteriaProfile(profile);
  try {
    globalThis.localStorage?.setItem?.(CRIT_STORAGE_KEY, JSON.stringify(clean));
  } catch { /* Private browsing or restricted storage. */ }
  return clean;
}

export function isStandardProfile(profile) {
  if (!profile) return true;
  if (profile.custom?.length) return false;
  if (Object.values(profile.extras ?? {}).some(w => Number(w) > 0)) return false;
  const std = CRIT_PRESETS.standard.weights;
  return CRIT_BASE_ITEMS.every(item => (profile.weights?.[item.key] ?? item.defaultWeight) === std[item.key]);
}

function crit_profileShortLabel(profile) {
  if (isStandardProfile(profile)) return "web-3";
  if (profile.preset && CRIT_PRESETS[profile.preset]) return CRIT_PRESETS[profile.preset].shortLabel;
  return "Свой профиль";
}

function crit_matchFilePattern(paths, rawPattern) {
  const patterns = String(rawPattern ?? "")
    .split(",")
    .map(p => p.trim())
    .filter(Boolean);
  if (!patterns.length) return null;
  for (const pat of patterns) {
    const clean = pat.replace(/^\/+/, "");
    const lower = clean.toLowerCase();
    if (clean.includes("*")) {
      const escaped = clean.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*");
      const re = new RegExp("(^|/)" + escaped + "$", "i");
      const hit = paths.find(p => re.test(p));
      if (hit) return hit;
    } else if (lower.endsWith("/")) {
      const hit = paths.find(p => {
        const lp = p.toLowerCase();
        return lp.startsWith(lower) || lp.includes("/" + lower);
      });
      if (hit) return hit;
    } else {
      const hit = paths.find(p => {
        const lp = p.toLowerCase();
        return lp === lower || lp.endsWith("/" + lower);
      });
      if (hit) return hit;
    }
  }
  return null;
}

function crit_evalExtra(key, weight, report) {
  const sig = report.repoSignals;
  if (key === "busFactor") {
    const bf = sig?.busFactor;
    if (!bf) return [null, "Нет данных об участниках для расчёта bus factor."];
    if (bf.coreCount >= 2 && bf.topShare < 70) {
      return [weight, `Bus factor ${bf.coreCount} (топ-1 автор: ${bf.topShare}%).`];
    }
    if (bf.coreCount >= 2 || bf.topShare < 75) {
      return [Math.round(weight * 0.5), `Умеренная концентрация: bus factor ${bf.coreCount}, топ-1 — ${bf.topShare}%.`];
    }
    return [0, `Высокий риск: ${bf.topShare}% коммитов у одного автора (${bf.topAuthor}).`];
  }
  if (!sig?.available) return [null, "Дерево файлов недоступно для проверки."];
  if (key === "community") {
    const found = [sig.contributing, sig.changelog].filter(Boolean);
    if (found.length === 2) return [weight, `Найдены ${found.join(" и ")}.`];
    if (found.length === 1) return [Math.round(weight * 0.6), `Найден ${found[0]}; второй файл отсутствует.`];
    return [0, "Файлы CONTRIBUTING.md и CHANGELOG не найдены."];
  }
  const path = sig[key];
  if (path) return [weight, `Найден файл ${path}.`];
  return [0, "Признак в репозитории не найден."];
}

function crit_evalCustomRule(rule, report, now) {
  const w = rule.weight;
  const repo = report.repository ?? {};
  switch (rule.type) {
    case "file": {
      if (!Array.isArray(report.treePaths)) return [null, "Дерево файлов недоступно для проверки."];
      const hit = crit_matchFilePattern(report.treePaths, rule.value);
      if (hit) return [w, `Найден файл ${hit}.`];
      return [0, `Совпадений по шаблону «${rule.value || "—"}» не найдено.`];
    }
    case "stars": {
      const target = Math.max(1, Number(rule.value) || 0);
      const actual = repo.stargazers_count;
      if (!Number.isFinite(actual)) return [null, "Число звёзд недоступно."];
      return actual >= target
        ? [w, `Звёзд: ${actual.toLocaleString("ru")} (порог ≥ ${target.toLocaleString("ru")}).`]
        : [0, `Звёзд: ${actual.toLocaleString("ru")} — ниже порога ${target.toLocaleString("ru")}.`];
    }
    case "contributors": {
      const target = Math.max(1, Number(rule.value) || 0);
      const actual = report.contributorCount;
      if (!Number.isFinite(actual)) return [null, "Число участников недоступно."];
      return actual >= target
        ? [w, `Участников: ${actual} (порог ≥ ${target}).`]
        : [0, `Участников: ${actual} — ниже порога ${target}.`];
    }
    case "freshness": {
      const maxDays = Math.max(1, Number(rule.value) || 30);
      if (report.lastCommit === null) return [0, "В репозитории нет коммитов."];
      const ts = Date.parse(report.lastCommit);
      if (!Number.isFinite(ts)) return [null, "Дата последнего коммита недоступна."];
      const days = Math.max(0, Math.floor((now - ts) / 86_400_000));
      return days <= maxDays
        ? [w, `Последний коммит ${days} дн. назад (порог ≤ ${maxDays} дн.).`]
        : [0, `Последний коммит ${days} дн. назад — старше порога ${maxDays} дн.`];
    }
    case "language": {
      const langs = report.languages ? Object.keys(report.languages) : null;
      if (!langs) return [null, "Данные о языках недоступны."];
      const wanted = String(rule.value ?? "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
      if (!wanted.length) return [null, "Укажите язык в настройках критерия."];
      const found = langs.find(l => wanted.includes(l.toLowerCase()));
      return found
        ? [w, `Язык ${found} присутствует в стеке репозитория.`]
        : [0, `Язык «${rule.value}» не найден в стеке (${langs.slice(0, 4).join(", ") || "нет данных"}).`];
    }
    case "license": {
      if (repo.license === undefined) return [null, "Данные о лицензии недоступны."];
      const spdx = repo.license?.spdx_id ?? null;
      const allowed = String(rule.value ?? "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
      if (!allowed.length) {
        return spdx && spdx !== "NOASSERTION"
          ? [w, `Распознана лицензия ${spdx}.`]
          : [0, "Лицензия не распознана."];
      }
      return spdx && allowed.includes(spdx.toLowerCase())
        ? [w, `Лицензия ${spdx} соответствует списку разрешённых.`]
        : [0, `Лицензия ${spdx || "не указана"} не входит в список (${rule.value}).`];
    }
    case "no_ai": {
      const agents = Array.isArray(report.aiAgents) ? report.aiAgents : [];
      return agents.length === 0
        ? [w, "ИИ-агенты среди участников и последних коммитов не обнаружены."]
        : [0, `Обнаружены ИИ-агенты: ${agents.map(a => a.label).slice(0, 3).join(", ")}.`];
    }
    default:
      return [null, "Неизвестный тип критерия."];
  }
}

export function evaluateScore(report, profile, now = Date.now()) {
  const base = healthScore(report, now);
  const clean = normalizeCriteriaProfile(profile);
  if (isStandardProfile(clean)) return base;

  const breakdown = [];
  const warnings = [...base.warnings];

  // 1. Rescale base 7 criteria
  CRIT_BASE_ITEMS.forEach((item, index) => {
    const w = clean.weights[item.key] ?? 0;
    if (w <= 0) return;
    const row = base.breakdown[index];
    if (!row) return;
    const [label, pts, origMax, explanation] = row;
    const scaled = pts == null ? null : Math.round((pts / origMax) * w);
    breakdown.push([label, scaled, w, explanation]);
  });

  // 2. Enabled extra engineering criteria
  for (const item of CRIT_EXTRA_ITEMS) {
    const w = clean.extras[item.key] ?? 0;
    if (w <= 0) continue;
    const [pts, explanation] = crit_evalExtra(item.key, w, report);
    breakdown.push([item.label, pts, w, explanation]);
  }

  // 3. User-defined custom rules
  for (const rule of clean.custom) {
    const [pts, explanation] = crit_evalCustomRule(rule, report, now);
    breakdown.push([rule.label, pts, rule.weight, explanation]);
  }

  const totalWeight = breakdown.reduce((sum, [, , max]) => sum + max, 0);
  const coveredWeight = breakdown.reduce((sum, [, pts, max]) => sum + (pts == null ? 0 : max), 0);
  const earned = breakdown.reduce((sum, [, pts]) => sum + (pts ?? 0), 0);
  const coverage = totalWeight > 0 ? Math.round((coveredWeight / totalWeight) * 100) : 0;

  if (totalWeight === 0) {
    return {
      version: "web-3 · " + crit_profileShortLabel(clean),
      profileLabel: crit_profileShortLabel(clean),
      total: null,
      coverage: 0,
      preliminary: true,
      breakdown,
      warnings: ["Включите хотя бы один критерий с весом больше 0."],
    };
  }

  if (coverage < 70 && !warnings.some(w => w.includes("70%"))) {
    warnings.push("Для оценки нужны данные как минимум по 70% веса критериев.");
  }

  const days = Math.max(0, Math.floor((now - Date.parse(report.lastCommit)) / 86_400_000));
  const staleRepo = Number.isFinite(days) && days > 365 && (clean.weights.activity ?? 0) > 0;
  const latestCiHardCap = Boolean(
    (clean.weights.ci ?? 0) > 0 &&
    report.ci?.checked > 0 &&
    ["failure", "timed_out", "startup_failure"].includes(report.ci.latest)
  );

  let total = report.repository?.archived || coverage < 70 ? null : Math.round((earned * 100) / coveredWeight);
  if (total !== null) {
    if (staleRepo) total = Math.min(total, 55);
    if (latestCiHardCap) total = Math.min(total, 75);
    total = Math.max(0, Math.min(100, total));
  }

  return {
    version: "web-3 · " + crit_profileShortLabel(clean),
    profileLabel: crit_profileShortLabel(clean),
    total,
    coverage,
    preliminary: coverage < 100,
    breakdown,
    warnings,
  };
}

export function initCriteriaPanel({ element, textNode, onChange }) {
  let profile = loadCriteriaProfile();
  const root = element("criteria-panel");
  const badgeEl = element("criteria-profile-badge");
  const presetsEl = element("criteria-presets");
  const weightsEl = element("criteria-weights");
  const extrasEl = element("criteria-extras");
  const customListEl = element("criteria-custom-list");
  const customFormEl = element("criteria-custom-form");
  const sumEl = element("criteria-sum");
  const resetBtn = element("criteria-reset");

  function syncBadge() {
    if (!badgeEl) return;
    const label = crit_profileShortLabel(profile);
    badgeEl.textContent = label;
    badgeEl.dataset.custom = String(!isStandardProfile(profile));
  }

  function totalWeightOf(p) {
    const baseSum = CRIT_BASE_ITEMS.reduce((s, item) => s + (p.weights[item.key] ?? 0), 0);
    const extraSum = CRIT_EXTRA_ITEMS.reduce((s, item) => s + (p.extras[item.key] ?? 0), 0);
    const customSum = (p.custom ?? []).reduce((s, rule) => s + rule.weight, 0);
    return baseSum + extraSum + customSum;
  }

  function commit(next) {
    profile = saveCriteriaProfile(next);
    render();
    onChange?.(profile);
  }

  function render() {
    syncBadge();
    if (!root) return;

    if (sumEl) {
      const sum = totalWeightOf(profile);
      sumEl.textContent = "Сумма весов: " + sum + " (итог нормируется к 100)";
    }

    if (presetsEl) {
      presetsEl.replaceChildren(...Object.values(CRIT_PRESETS).map(preset => {
        const btn = textNode("button", preset.shortLabel);
        btn.type = "button";
        btn.className = "criteria-preset-btn";
        const active = profile.preset === preset.id && (preset.id !== "standard" || isStandardProfile(profile));
        btn.setAttribute("aria-pressed", String(active));
        btn.addEventListener("click", () => {
          commit({
            preset: preset.id,
            weights: { ...preset.weights },
            extras: { ...preset.extras },
            custom: [...(preset.custom ?? [])],
          });
        });
        return btn;
      }));
    }

    if (weightsEl) {
      weightsEl.replaceChildren(...CRIT_BASE_ITEMS.map(item => {
        const row = document.createElement("div");
        row.className = "criteria-row";
        const label = textNode("label", item.label);
        const inputId = "crit-w-" + item.key;
        label.setAttribute("for", inputId);
        const range = document.createElement("input");
        range.type = "range";
        range.id = inputId;
        range.min = "0";
        range.max = "40";
        range.step = "1";
        range.value = String(profile.weights[item.key] ?? item.defaultWeight);
        const val = textNode("span", range.value);
        val.className = "criteria-val";
        range.addEventListener("input", () => {
          val.textContent = range.value;
          commit({
            ...profile,
            preset: "custom",
            weights: { ...profile.weights, [item.key]: Number(range.value) },
          });
        });
        row.append(label, range, val);
        return row;
      }));
    }

    if (extrasEl) {
      extrasEl.replaceChildren(...CRIT_EXTRA_ITEMS.map(item => {
        const row = document.createElement("label");
        row.className = "criteria-extra-row";
        row.title = item.hint;
        const cb = document.createElement("input");
        cb.type = "checkbox";
        const currentWeight = profile.extras[item.key] ?? 0;
        cb.checked = currentWeight > 0;
        const title = textNode("span", item.label);
        const wTag = textNode("span", "+" + (currentWeight || item.defaultWeight));
        wTag.className = "criteria-val";
        cb.addEventListener("change", () => {
          const nextExtras = { ...profile.extras };
          if (cb.checked) nextExtras[item.key] = item.defaultWeight;
          else delete nextExtras[item.key];
          commit({ ...profile, preset: "custom", extras: nextExtras });
        });
        row.append(cb, title, wTag);
        return row;
      }));
    }

    if (customListEl) {
      if (!profile.custom.length) {
        const empty = textNode("li", "Пока нет своих критериев — добавьте правило ниже.");
        empty.className = "criteria-empty";
        customListEl.replaceChildren(empty);
      } else {
        customListEl.replaceChildren(...profile.custom.map(rule => {
          const li = document.createElement("li");
          li.className = "criteria-custom-item";
          const typeMeta = CRIT_RULE_TYPES.find(t => t.id === rule.type);
          const info = document.createElement("div");
          info.className = "criteria-custom-info";
          info.append(
            textNode("strong", rule.label),
            textNode("small", (typeMeta?.label || rule.type) + (rule.value ? ": " + rule.value : ""))
          );
          const weight = textNode("span", "+" + rule.weight);
          weight.className = "criteria-val";
          const del = textNode("button", "×");
          del.type = "button";
          del.className = "criteria-del";
          del.setAttribute("aria-label", "Удалить критерий " + rule.label);
          del.addEventListener("click", () => {
            commit({
              ...profile,
              preset: "custom",
              custom: profile.custom.filter(item => item.id !== rule.id),
            });
          });
          li.append(info, weight, del);
          return li;
        }));
      }
    }
  }

  if (customFormEl) {
    const typeSelect = element("crit-rule-type");
    const valueInput = element("crit-rule-value");
    const nameInput = element("crit-rule-name");
    const weightInput = element("crit-rule-weight");

    if (typeSelect) {
      typeSelect.replaceChildren(...CRIT_RULE_TYPES.map(t => {
        const opt = document.createElement("option");
        opt.value = t.id;
        opt.textContent = t.label;
        return opt;
      }));
      const syncValueField = () => {
        const meta = CRIT_RULE_TYPES.find(t => t.id === typeSelect.value) || CRIT_RULE_TYPES[0];
        if (valueInput) {
          valueInput.hidden = !meta.needsValue;
          valueInput.required = meta.needsValue;
          valueInput.placeholder = meta.placeholder;
          if (!meta.needsValue) valueInput.value = "";
        }
      };
      typeSelect.addEventListener("change", syncValueField);
      syncValueField();
    }

    customFormEl.addEventListener("submit", event => {
      event.preventDefault();
      const type = typeSelect?.value || "file";
      const meta = CRIT_RULE_TYPES.find(t => t.id === type) || CRIT_RULE_TYPES[0];
      const value = String(valueInput?.value ?? "").trim();
      if (meta.needsValue && !value) return;
      const label = String(nameInput?.value ?? "").trim() || (value ? meta.label + ": " + value : meta.label);
      const weight = Math.max(1, crit_clampWeight(weightInput?.value, 10));
      const id = "r-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
      commit({
        ...profile,
        preset: "custom",
        custom: [...profile.custom, { id, label, type, value, weight }],
      });
      if (nameInput) nameInput.value = "";
      if (valueInput) valueInput.value = "";
      if (weightInput) weightInput.value = "10";
    });
  }

  if (resetBtn) {
    resetBtn.addEventListener("click", () => {
      commit(defaultCriteriaProfile());
    });
  }

  render();

  return {
    getProfile: () => profile,
    evaluate: (report, now) => evaluateScore(report, profile, now),
    syncBadge,
  };
}
