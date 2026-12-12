const API = "https://api.github.com";
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9_.-]{1,100}$/;

export function parseTarget(value) {
  const input = value.trim();
  let path = input;
  if (/^(?:https?:\/\/|(?:www\.)?github\.com\/)/i.test(input)) {
    const url = new URL(input.includes("://") ? input : "https://" + input);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
        url.port || !["github.com", "www.github.com"].includes(url.hostname)) {
      throw new Error("Укажите ссылку на github.com.");
    }
    path = url.pathname;
  }
  const [owner, name, ...rest] = path.replace(/^\/|\/$/g, "").split("/");
  if (!OWNER.test(owner) || rest.length || (name !== undefined &&
      (!REPO.test(name) || name === "." || name === ".." || !name.replace(/\.git$/i, "")))) {
    throw new Error("Укажите имя в формате владелец/репозиторий или ссылку на репозиторий GitHub.");
  }
  return { owner, repo: name?.replace(/\.git$/i, "") };
}

class GitHubError extends Error {
  constructor(response) {
    const status = response.status;
    super(status === 404 ? "GitHub не нашёл публичный репозиторий или профиль."
      : status === 429 || (status === 403 && response.headers.get("x-ratelimit-remaining") === "0")
        ? "Лимит GitHub API исчерпан. Попробуйте позже."
        : "GitHub не смог обработать запрос. Попробуйте позже.");
    this.status = status;
  }
}

async function github(path, signal) {
  const headers = { Accept: "application/vnd.github+json" };
  let response;
  try {
    response = await fetch(API + path, {
      headers,
      signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]),
    });
  } catch (error) {
    if (signal.aborted) throw error;
  }

  if (!response || response.status === 451 || response.status >= 500 ||
      !response.headers.get("content-type")?.includes("json")) {
    try {
      response = await fetch("/api/github" + path, { headers, signal });
      if (!response.headers.get("content-type")?.includes("json")) throw new Error();
    } catch (error) {
      if (signal.aborted) throw error;
      throw new Error("Не удалось связаться с GitHub. Повторите запрос позже.");
    }
  }

  if (!response.ok) throw new GitHubError(response);
  return { body: await response.json(), link: response.headers.get("link") ?? "" };
}

export async function listRepos(owner, page, signal) {
  const { body, link } = await github("/users/" + owner + "/repos?sort=pushed&per_page=30&page=" + page, signal);
  return { repositories: body.map(repo => repo.full_name), hasNext: link.includes('rel="next"') };
}

async function optional(promise, missing = {}) {
  try {
    return await promise;
  } catch (error) {
    return error.status in missing ? { body: missing[error.status], link: "" } : null;
  }
}

function decodeReadme(contents) {
  if (!contents?.content || contents.encoding !== "base64") return "";
  const base64 = contents.content.replace(/\s/g, "");
  const bytes = Uint8Array.from(atob(base64.slice(0, 64000)), char => char.charCodeAt(0));
  return new TextDecoder().decode(bytes).slice(0, 16000);
}

function searchCount(result) {
  return result?.body?.incomplete_results === false ? result.body.total_count : null;
}

function healthScore(report, now = Date.now()) {
  const { lastCommit, contributorCount, issueCount, releaseCount, hasReadme } = report;
  if ([lastCommit, contributorCount, issueCount, releaseCount, hasReadme].includes(undefined) || issueCount === null) {
    return null;
  }
  // Weights and thresholds match src/source/utils/health_score.py.
  const day = 86_400_000;
  const age = lastCommit ? Math.max(0, Math.floor((now - Date.parse(lastCommit)) / day)) : Infinity;
  const activity = lastCommit ? (age <= 30 ? 35 : age <= 90 ? 25 : age <= 365 ? 15 : 5) : 0;
  const community = contributorCount >= 10 ? 20 : contributorCount >= 3 ? 15 : contributorCount >= 1 ? 8 : 0;
  const issues = issueCount === 0 ? 8 : issueCount <= 100 ? 15 : issueCount <= 500 ? 10 : 5;
  const releases = releaseCount >= 5 ? 15 : releaseCount >= 1 ? 10 : 0;
  const breakdown = [
    ["Активность", activity, 35],
    ["Сообщество", community, 20],
    ["Работа с issues", issues, 15],
    ["Релизы", releases, 15],
    ["Документация", hasReadme ? 15 : 0, 15],
  ];
  return { total: breakdown.reduce((total, [, points]) => total + points, 0), breakdown };
}

export async function analyze(target, signal) {
  const { body: repository } = await github("/repos/" + target.owner + "/" + target.repo, signal);
  const canonical = parseTarget(repository.full_name);
  const base = "/repos/" + canonical.owner + "/" + canonical.repo;
  const search = type => "/search/issues?per_page=1&q=" +
    encodeURIComponent("repo:" + repository.full_name + " is:open is:" + type);
  const [commits, languages, contributors, releases, readme, issues, pulls] = await Promise.all([
    optional(github(base + "/commits?per_page=1", signal), {409: []}),
    optional(github(base + "/languages", signal)),
    optional(github(base + "/contributors?anon=1&per_page=10", signal)),
    optional(github(base + "/releases?per_page=5", signal)),
    optional(github(base + "/readme", signal), {404: null}),
    repository.has_issues ? optional(github(search("issue"), signal)) : Promise.resolve(null),
    optional(github(search("pr"), signal)),
  ]);
  if (signal.aborted) throw signal.reason;
  const report = {
    repository,
    languages: languages?.body,
    lastCommit: commits ? commits.body?.[0]?.commit?.author?.date ?? null : undefined,
    contributorCount: contributors ? contributors.body?.length ?? 0 : undefined,
    contributors: contributors ? contributors.body ?? [] : undefined,
    releaseCount: releases?.body.length,
    releases: releases?.body,
    issueCount: repository.has_issues ? searchCount(issues) : 0,
    pullCount: searchCount(pulls),
    hasReadme: readme ? Boolean(readme.body) : undefined,
    readme: decodeReadme(readme?.body),
  };
  report.score = healthScore(report);
  return report;
}
