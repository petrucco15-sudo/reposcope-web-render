const API = "https://api.github.com";
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9_.-]{1,100}$/;

export function parseTarget(value) {
  const input = String(value ?? "").trim();
  let path = input;
  if (/^@[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(input)) {
    path = input.slice(1);
  } else if (/^git@github\.com:/i.test(input)) {
    path = input.slice("git@github.com:".length);
  } else if (/^(?:https?:\/\/|(?:www\.)?github\.com\/)/i.test(input)) {
    let url;
    try {
      url = new URL(input.includes("://") ? input : "https://" + input);
    } catch {
      throw new Error("Укажите ссылку на github.com.");
    }
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
        url.port || !["github.com", "www.github.com"].includes(url.hostname)) {
      throw new Error("Укажите ссылку на github.com.");
    }
    path = url.pathname;
  }
  const [owner, name, ...rest] = path.replace(/^\/+|\/+$/g, "").split("/");
  if (!OWNER.test(owner) || rest.length || (name !== undefined &&
      (!REPO.test(name) || name === "." || name === ".." || ["",".",".."].includes(name.replace(/\.git$/i, ""))))) {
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
    this.rateLimited = status === 429 || (status === 403 && response.headers.get("x-ratelimit-remaining") === "0");
  }
}

async function github(path, signal, token) {
  const headers = { Accept: "application/vnd.github+json" };
  if (token) headers.Authorization = "Bearer " + token;
  let response;
  try {
    response = await fetch(API + path, {
      headers,
      credentials: "omit", referrerPolicy: "no-referrer",
      redirect:"error", cache:"no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]),
    });
  } catch (error) {
    if (signal.aborted) throw error;
  }

  if (!response) throw new Error("Не удалось связаться с GitHub.");
  if (!response.ok) throw new GitHubError(response);
  if (response.status === 204) return { body: [], link: "" };
  // Limit decompressed bytes, even if the upstream does not send Content-Length.
  let bytes = 0;
  const stream = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > 5 * 1024 * 1024) throw new Error("Слишком большой ответ GitHub.");
      controller.enqueue(chunk);
    },
  }));
  return { body: await new Response(stream).json(), link: response.headers.get("link") ?? "" };
}

export async function listRepos(owner, page, signal, token) {
  const { body, link } = await github("/users/" + owner + "/repos?sort=pushed&per_page=30&page=" + page, signal, token);
  return { repositories: body.filter(repo => !token || (repo.private === false && repo.visibility === "public")).map(repo => repo.full_name), hasNext: link.includes('rel="next"') };
}

function decodeReadme(contents) {
  if (typeof contents?.content !== "string" || contents.encoding !== "base64") return "";
  try {
    const base64 = contents.content.replace(/\s/g, "");
    const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return "";
  }
}

// A mention is evidence of a reference only. Keep it independent of Health Score.
// Match complete words, including Russian case endings, without stemming unrelated words.
const hardNoun = "(?:а|у|ом|е|ы|и|ов|ам|ами|ах)?";
const kaNoun = "(?:ка|ки|ке|ку|кой|кою|ок|кам|ками|ках)";
const adjective = "(?:ый|ий|ая|ое|ые|ого|ой|ому|ую|ым|ою|ом|ых|ыми)";
const aiPatterns = [
  /ии|ai|llms?|ллм|artificial intelligence|neural networks?|large language models?/,
  /искусственн[а-яё]+[\s-]+интеллект(?:а|у|ом|е|ы|ов|ам|ами|ах)?/,
  /(?:нейро|нейронн[а-яё]+[\s-]+)сет(?:ь|и|ью|ей|ям|ями|ях)/,
  "нейросетев" + adjective,
  "(?:нейрон|нейросет|нейрош|(?:ии|айи|гпт|джипити|чатгпт|жпт|gpt|chatgpt)[- ]?ш)" + kaNoun,
  /нейр[оу]х(?:а|и|е|у|ой|ою|ам|ами|ах)?|нейро(?:сет|н)оч(?:ка|ки|ке|ку|кой|кою|ек|кам|ками|ках)/,
  "(?:нейрослоп|нейропомощник|нейроассистент|нейробот|нейрогенератор|нейрокодер|нейропромпт|нейрокодинг|ии[- ]?слоп|вайб[- ]?кодинг|вайб[- ]?к[оа]дер|вайб[- ]?код)" + hardNoun,
  /(?:за|на|по|с|про)?вайб[- ]?код(?:ить|ил[аио]?|им|ишь|ит|ят|ю|ил[аио]?сь|ишься|ь|ьте|ено|ен[аы]?|енн[а-яё]+)|vibe[- ]?cod(?:e|ing|er|ed)|ai[- ]?slop/,
  /(?:(?:чат|chat|яндекс|yandex)[ .-]?)?(?:гпт|джи[ .-]?пи[ .-]?ти|жпт|жипити|гепете|gpt)(?:[- ]?[0-9][a-zа-я0-9]*(?:\.[0-9]+)*)?/,
  "(?:чат[- ]?(?:гпт|джипити|жпт|gpt)|яндекс[- ]?(?:гпт|gpt)|жпт|жипити|чатик[- ]?гпт|антропик|шедеврум|кодекс[- ]?бот)" + hardNoun,
  /джипитиха|джипитихой|джипитишн(?:ый|ая|ое|ые)|чатгптшн(?:ый|ая|ое|ые)|гпт[- ]?чат(?:а|у|ом|е)?/,
  /опен[ -]?(?:аи|ай|эй[ -]?ай)|open[- ]?ai|anthropic|антропик|джемини|гемини|джеминай|джимини|джемени|джиминай|антигравити|gemini(?:[ -]?cli)?/,
  "(?:клод[ -]?код|клауд[ -]?код|клод|клауд|ко[- ]?(?:пайлот|пилот)|копайлэт|гига[- ]?чат|грок|дип[- ]?с[ие]к|дип[- ]?сикер|квен|куэн|кувен|кьюэн|кьювен|квэн|в(?:и|ай)ндс[её]рф|код[- ]?рэббит|код[- ]?реббит|табнайн)" + hardNoun,
  /перплексит[иы]|перплекси|мидд?ж[оё]рни|мидж[оеё]рней|миджорн[ие]й|стейбл[ -]?дифф?ьюж[еэ]н(?:а|у|ом|е)?|далл[ -]?и|далл[ -]?е|суно|ол+ам(?:а|ы|е|у|ой|ою)|шедеврум(?:а|у|ом|е)?/,
  /(?:больш|генеративн)[а-яё]+[ -]+языков[а-яё]+[ -]+модел(?:ь|и|ью|ей|ям|ями|ях)|(?:нейро|ллм[- ]?)модел(?:ь|и|ью|ей|ям|ями|ях)/,
  /алис(?:а|у|ой|е|ы)[ -]от яндекса|яндекс[ -]алис(?:а|у|ой|е|ы)|(?:сбер|модель)[ -]кандинск(?:ий|ого|ому|им|ом)/,
  /(?:яндекс[ -]?)?алис(?:а|у|ой|е|ы)[ -]?(?:про|ai|ии)|(?:сбер[ -]?)?кандинск(?:ий|ого|ому|им|ом)[ -]?(?:ai|ии|[23]\.\d+)/,
  /codex|copilot|claude(?:[ -]?code)?|deepseek|grok[0-9]*|giga[- ]?chat|qwen[0-9]*|ollama|llama[0-9]*|mistral[ -]?ai|perplexity|midjourney|stable diffusion|coderabbit(?:ai)?|tabnine|aider|hugging[ -]?face|windsurf|suno|dall[- ]?e|google antigravity|githubcopilot/,
  /(?:cursor|курсор|кодекс|devin|девин)[ .-](?:ai|ии|agent|агент|bot|бот|cli|ide)|(?:cursor|devin|jules)(?=\[bot\])/,
  // Ambiguous names need context, e.g. «курсор мыши» and «Гражданский кодекс».
  "(?:openai|опенай|редактор|ассистент|агент|модель|ide|бот|чат|через|с помощью|написано в|создано в)[ -]+(?:курсор|керсор|кодекс|девин|мистраль|cursor|antigravity)" + hardNoun,
  /(?:с помощью|через|модель|бот|чат|генерация в|ответ от) (?:мистрал(?:ем|е|я|ью|ь)|алис(?:а|у|ой|е|ы)|кандинск(?:ий|им|ом|ого)|лам(?:а|ой|е|ы|у)|соннет(?:а|ом|е)?|опус(?:а|ом|е)?|хайку)/,
  /(?:написан[аоы]?|сделан[аоы]?|создан[аоы]?|сгенерирован[аоы]?|разработан[аоы]?|кодил[аи]?|(?:на)?писал[аи]?)[ -]+(?:(?:в|с|при помощи|с помощью) )?(?:курсор(?:ом|е|а)?|кодекс(?:ом|е|а)?|алис(?:ой|е|ы)|мистрал(?:ем|е|я|ью)|кандинск(?:им|ом|ого)|лам(?:ой|е|ы)|cursor)/,
  /(?:нейросеточн|нейроночн|иишн|гптшн|вайбкодерск)(?:ый|ий|ая|ое|ие|ые|ого|ой|ому|ую|ым|им|ою|ом|ых|их|ыми|ими)/,
  /(?:гпт|джипити|chatgpt|gpt|клод|claude|дипсик|deepseek|копилот|copilot|codex)[- ]?(?:шк(?:а|и|е|у|ой)|шн(?:ый|ая|ое|ые)|бот|агент|ом|а|у|е)/,
];
const aiTerms = new RegExp(
  "(?<![\\p{L}\\p{N}])(?:" + aiPatterns.map(p => typeof p === "string" ? p : p.source).join("|") +
  ")(?![\\p{L}\\p{N}])", "iu"
);
const aiAccount = /^(?:cursor|devin|sweep|jules|claude|chatgpt|codex|gemini|copilot)(?:[-_](?:agent|bot|ai|cli|code|coder|assistant|reviewer|swe))*\[bot\]$/i;

// Normalize typography without changing the displayed spelling or character offsets.
function findAI(text) {
  return aiTerms.exec(text.replace(/[‐‑‒–—−]/g, "-").replace(/[\u00a0\u202f]/g, " "));
}

export function aiMentions(readme, contributors) {
  const sources = [];
  const match = findAI(readme);
  if (match) sources.push("README · " + readme.slice(match.index, match.index + Math.min(match[0].length, 60)));
  for (const user of contributors ?? []) {
    const name = [user.login, user.name].find(value =>
      typeof value === "string" && (aiAccount.test(value) || findAI(value)));
    if (name) {
      sources.push("Участники · " + name.slice(0, 80));
      break;
    }
  }
  return sources;
}

function searchCount(result) {
  return result?.body?.incomplete_results === false && Number.isSafeInteger(result.body.total_count) ? result.body.total_count : null;
}

function testEvidence(tree) {
  // A filename is evidence of test files, not proof the tests pass.
  if (!Array.isArray(tree?.tree)) return { hasTests: null, testPath: null };
  const path = tree.tree.find(file => file.type === "blob" &&
    !/(^|\/)(vendor|node_modules|dist|build|\.venv)\//i.test(file.path) &&
    /\.(?:[cm]?[jt]sx?|py|go|rs|rb|php|java|kt|cs|cpp|swift|scala)$/i.test(file.path) &&
    (/(^|\/)(tests?|__tests__|spec)\//i.test(file.path) ||
     /(?:^|\/)test_|[._](?:test|spec)\.|Tests?\.(?:java|kt|cs|php|swift|scala)$/.test(file.path)))?.path;
  return { hasTests: path ? true : tree.truncated ? null : false, testPath: path ?? null };
}

function summarizeRuns(data, fullName) {
  const runs = data?.workflow_runs;
  if (!Array.isArray(runs)) return null;
  const completed = runs.filter(run => run.status === "completed" &&
    ["success", "failure", "timed_out", "action_required", "startup_failure"].includes(run.conclusion));
  const latest = runs[0];
  return {
    checked: completed.length,
    passed: completed.filter(run => run.conclusion === "success").length,
    latest: latest?.conclusion ?? latest?.status ?? null,
    url: Number.isSafeInteger(latest?.id) ? "https://github.com/" + fullName + "/actions/runs/" + latest.id : null,
  };
}

export function healthScore(report, now = Date.now()) {
  const { repository, lastCommit, contributorCount, releaseCount, hasReadme, hasTests, ci } = report;
  const breakdown = [];
  const warnings = [];
  function add(label, points, max, explanation) {
    breakdown.push([label, points, max, explanation ?? "Нет данных для проверки."]);
  }
  // An empty repository (409) and an unavailable date have different meanings.
  const days = Math.max(0, Math.floor((now - Date.parse(lastCommit)) / 86_400_000));
  if (lastCommit === null) add("Активность", 0, 25, "В репозитории нет коммитов.");
  else if (!Number.isFinite(days)) add("Активность", null, 25);
  else add("Активность", days <= 30 ? 25 : days <= 90 ? 20 : days <= 365 ? 12 : 4, 25,
    `Дней с последнего коммита: ${days}. До 30 дней — максимум.`);

  add("Участники", contributorCount == null ? null : contributorCount >= 3 ? 10 : contributorCount * 4, 10,
    contributorCount == null ? undefined : "Максимум за вклад трёх и более участников.");
  add("Релизы", releaseCount == null ? null : releaseCount > 0 ? 10 : 0, 10,
    releaseCount == null ? undefined : releaseCount ? "Есть опубликованные релизы." : "Релизы на GitHub не найдены.");
  add("README", hasReadme == null ? null : hasReadme ? 10 : 0, 10,
    hasReadme == null ? undefined : hasReadme ? "README найден." : "README не найден.");
  const unknownLicense = repository.license?.spdx_id === "NOASSERTION";
  add("Лицензия", unknownLicense || repository.license === undefined ? null : repository.license ? 10 : 0, 10,
    unknownLicense ? "GitHub не распознал тип лицензии." : repository.license === undefined ? undefined : repository.license?.name || "GitHub не определил лицензию.");
  add("Файлы тестов", hasTests == null ? null : hasTests ? 15 : 0, 15,
    hasTests == null ? undefined : hasTests ? "Найдены признаки тестов по именам файлов." : "Привычные пути и имена файлов тестов не найдены.");
  add("GitHub Actions", ci?.checked ? Math.round(20 * ci.passed / ci.checked) : null, 20,
    ci?.checked ? `Успешных запусков при push в основную ветку: ${ci.passed} из ${ci.checked}. Выборка до 5 запусков.` :
      ci ? "Нет запусков с известным результатом для основной ветки." : undefined);

  if (repository.archived) warnings.push("Репозиторий в архиве. Оценка сопровождения не рассчитывается.");
  if (ci && ci.passed < ci.checked) warnings.push("Среди последних запусков GitHub Actions есть ошибки.");
  // Issue volume alone says nothing about maintenance; incomplete metrics do not earn points.
  const coverage = breakdown.reduce((sum, [, points, weight]) => sum + (points == null ? 0 : weight), 0);
  const earned = breakdown.reduce((sum, [, points]) => sum + (points ?? 0), 0);
  if (coverage < 60) warnings.push("Для оценки нужны данные как минимум по 60% веса критериев.");
  const total = repository.archived || coverage < 60 ? null : Math.round(earned * 100 / coverage);
  return { version: "web-2", total, coverage, preliminary: coverage < 100, breakdown, warnings };
}

export async function analyze(target, signal, withActivity = false) {
  return assess(target, signal, withActivity, (path, deadline = signal) => github(path, deadline));
}

export function analyzeSession(target, signal, token, privateMode = true) {
  if (!token || !target.repo) throw new Error("Нет доступа к проекту.");
  return assess(target, signal, true, (path, deadline = signal) => github(path, deadline, token), privateMode, true);
}

function requirePublic(repository, target) {
  if (repository.private !== false || repository.visibility !== "public" ||
      repository.full_name?.toLowerCase() !== (target.owner+"/"+target.repo).toLowerCase()) {
    throw Object.assign(new Error("Выберите приватный режим."), {status:404});
  }
}

export async function publicCodeSession(target, files, signal, token) {
  if (!token || !target.repo || !files?.length) throw Object.assign(new Error("Нет файлов."), {status:404});
  const {body} = await github("/repos/"+target.owner+"/"+target.repo, signal, token);
  requirePublic(body,target);
  return codeContext({repository:body, sourceFiles:files},signal,token);
}

async function assess(target, signal, withActivity, get, privateMode = false, authenticated = false) {
  const { body: repository } = await get("/repos/" + target.owner + "/" + target.repo);
  if (authenticated && !privateMode) requirePublic(repository,target);
  if (!privateMode && (repository.private || repository.visibility === "internal")) {
    throw new Error("Выберите режим «Приватный репозиторий».");
  }
  const canonical = parseTarget(repository.full_name);
  const base = "/repos/" + canonical.owner + "/" + canonical.repo;
  const search = type => "/search/issues?per_page=1&q=" +
    encodeURIComponent("repo:" + repository.full_name + " is:open is:" + type);
  const branch = repository.default_branch;
  let rateLimited = false;
  async function optional(promise, missing = {}) {
    try {
      return await promise;
    } catch (error) {
      if (error.rateLimited) rateLimited = true;
      return error.status in missing ? { body: missing[error.status], link: "" } : null;
    }
  }
  const [commits, languages, contributors, releases, readme, issues, pulls, runs, tree] = await Promise.all([
    withActivity
      ? optional(get(base + "/commits?per_page=100"), {409: []})
          .then(async page => page || rateLimited || signal.aborted ? page : { ...await optional(get(base + "/commits?per_page=1"), {409: []}), partial: true })
      : optional(get(base + "/commits?per_page=1"), {409: []}),
    optional(get(base + "/languages")),
    optional(get(base + "/contributors?anon=1&per_page=100")),
    optional(get(base + "/releases?per_page=5")),
    optional(get(base + "/readme"), {404: null}),
    repository.has_issues ? optional(get(search("issue"))) : null,
    optional(get(search("pr"))),
    branch ? optional(get(base + "/actions/runs?branch=" + encodeURIComponent(branch) + "&event=push&per_page=5")) : null,
    optional(get(base + "/git/trees/HEAD?recursive=1")),
  ]);
  if (signal.aborted) throw signal.reason;
  const head = commits?.body?.[0];
  const readmeText = decodeReadme(readme?.body);
  const mentions = aiMentions(readmeText, contributors?.body);
  // Extra pages are optional and must never invalidate a completed assessment.
  if (!rateLimited && !mentions.length && contributors?.link?.includes('rel="next"') && !signal.aborted) {
    const scanSignal = AbortSignal.any([signal, AbortSignal.timeout(2000)]);
    for (let page = 2; page <= 3; page++) {
      const extra = await optional(get(base + "/contributors?anon=1&per_page=100&page=" + page, scanSignal));
      if (!extra) break;
      mentions.push(...aiMentions("", extra.body));
      if (mentions.length || !extra.link.includes('rel="next"')) break;
    }
  }
  const report = {
    rateLimited,
    privateMode,
    repository,
    languages: languages?.body,
    lastCommit: commits?.body?.length === 0 ? null : head?.commit?.committer?.date ?? head?.commit?.author?.date,
    commitSha: head?.sha ?? null,
    commitDates: withActivity && !commits?.partial ? commits?.body?.map(item =>
      item.commit?.committer?.date ?? item.commit?.author?.date).filter(Boolean) : undefined,
    contributorCount: contributors?.body?.length,
    contributors: contributors?.body,
    releaseCount: releases?.body?.length,
    releases: releases?.body,
    issueCount: searchCount(issues),
    pullCount: searchCount(pulls),
    hasReadme: readme ? Boolean(readme.body) : undefined,
    readme: readmeText.slice(0, 16000),
    aiMentions: mentions,
    ci: summarizeRuns(runs?.body, repository.full_name),
    ...testEvidence(tree?.body),
  };
  if (!privateMode && Array.isArray(tree?.body?.tree)) {
    const priority = path => {
      if (/(^|\/)(tests?|spec|examples?|docs?|scripts)\/|\.(spec|test)\./i.test(path)) return 3;
      if (/(^|\/)(main|app|server|worker|lib|index)\./i.test(path)) return 0;
      return /(^|\/)(src|lib|app|server|core|services)\//i.test(path) ? 1 : 2;
    };
    report.sourceFiles = tree.body.tree.filter(f => f.type === "blob" && f.size > 0 && f.size < 100000 &&
      /^[0-9a-f]{40}$/.test(f.sha) && f.path.length < 110 &&
      /\.([cm]?js|tsx?|jsx|py|go|rs|java|cpp|cs|rb|php|kt|swift|c|h|hpp|vue|svelte|dart|scala|lua|sh|ex|exs|zig|sql|html|css)$/i.test(f.path) &&
      !/(^|\/)(vendor|node_modules|dist|build|fixtures|generated|coverage|third_party|migrations)\/|\.min\.|secret|credential|password|private[_-]?key|\.d\.ts$|(^|\/)\./i.test(f.path))
      .sort((a,b)=>priority(a.path)-priority(b.path) || a.path.length-b.path.length)
      .slice(0,24).map(({path,sha})=>({path,sha}));
  }
  report.score = healthScore(report);
  return report;
}

// Guests fetch directly. The server supplies a token only after confirming public visibility.
export async function codeContext(report, signal, token) {
  if (report.privateMode || report.repository.private !== false) return {};
  const files = report.sourceFiles ?? [];
  const selected=files.slice(0,5);
  const budget=Math.floor(11000/Math.max(1,selected.length));
  const encoder=new TextEncoder();
  const samples = await Promise.all(selected.map(async ({path,sha}) => {
    try {
      const {body} = await github("/repos/" + report.repository.full_name + "/git/blobs/" + sha, signal, token);
      const raw=decodeReadme(body);
      if (!raw.trim() || raw.includes("\0")) return;
      const lines=raw.split(/\r?\n/);
      // Skip long import and licence prologues when they would crowd out implementation.
      const definition=lines.findIndex(line=>/^\s*(?:(?:export|default|public|private|static|async|pub)\s+)*(?:def|function|class|fn|func|impl|struct|interface|enum|trait|const|let|var)\s+\w/.test(line));
      const start=definition>8 && encoder.encode(lines.slice(0,definition).join("\n")).length>budget/3 ? definition : 0;
      const excerpt=[];
      let bytes=0;
      for (const line of lines.slice(start,start+200)) {
        bytes+=encoder.encode(JSON.stringify(line)).length;
        if (bytes>budget) break;
        excerpt.push(line);
      }
      const text=excerpt.join("\n");
      if (text.trim()) return {path,startLine:start+1,endLine:start+excerpt.length,partial:excerpt.length<lines.length,text};
    } catch { /* Missing blobs do not invalidate the metrics. */ }
  }));
  signal.throwIfAborted();
  return {files:files.map(f=>f.path),snippets:samples.filter(Boolean)};
}
