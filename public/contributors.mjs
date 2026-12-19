// GitHub-style contributors panel: avatar wall, ranked list with share bars and
// a separate block for AI agents found among contributors and in recent commits.
const CONTRIB_FACE_LIMIT = 14;
const CONTRIB_LIST_LIMIT = 5;
const CONTRIB_SAFE_AVATAR = /^https:\/\/avatars\.githubusercontent\.com\/[\w/?=.&-]+$/;
const contribState = { report: null, expanded: false, bound: false, deps: null };

function contribAvatar(deps, { avatarUrl, label, ai, size = 28, agentId = "" }) {
  if (avatarUrl && CONTRIB_SAFE_AVATAR.test(avatarUrl)) {
    const img = document.createElement("img");
    img.className = "contributor-avatar";
    img.src = avatarUrl.includes("?") ? avatarUrl + "&s=" + size * 2 : avatarUrl + "?s=" + size * 2;
    img.alt = "";
    img.setAttribute?.("width", String(size));
    img.setAttribute?.("height", String(size));
    img.setAttribute?.("loading", "lazy");
    img.setAttribute?.("decoding", "async");
    img.setAttribute?.("referrerpolicy", "no-referrer");
    return img;
  }
  const fallback = deps.textNode("span", (label || "?").replace(/^@/, "").slice(0, 1).toUpperCase());
  fallback.className = "contributor-avatar contributor-fallback" + (ai ? " agent-" + (agentId.replace(/[^a-z0-9-]/gi, "") || "ai") : "");
  fallback.setAttribute?.("aria-hidden", "true");
  return fallback;
}

function contribAiBadge(deps) {
  const badge = deps.textNode("span", "ИИ");
  badge.className = "contributor-ai-badge";
  badge.title = "ИИ-агент или бот";
  return badge;
}

function contribProfile(user) {
  if (user.html_url) return user.html_url;
  return user.login ? "https://github.com/" + encodeURIComponent(user.login) : null;
}

function contribFace(deps, { label, href, avatarUrl, ai, agentId, title }) {
  const face = href ? deps.githubLink("", href) : document.createElement("span");
  face.className = "contributor-face" + (ai ? " is-ai" : "");
  face.title = title;
  face.setAttribute?.("aria-label", title);
  face.append(contribAvatar(deps, { avatarUrl, label, ai, agentId, size: 34 }));
  if (ai) face.append(contribAiBadge(deps));
  return face;
}

function contribDraw() {
  const { report, expanded, deps } = contribState;
  if (!report || !deps) return;
  const { element, textNode, githubLink, formatNumber } = deps;
  const repoName = report.repository?.full_name ?? "";
  const people = Array.isArray(report.contributors) ? report.contributors : [];
  const agents = Array.isArray(report.aiAgents) ? report.aiAgents : [];
  const sample = report.aiCommitSample ?? { scanned: 0, withAi: 0 };
  const more = report.contributorsTruncated ? "+" : "";
  const totalLabel = people.length ? people.length + more : "";

  element("contributors-heading").textContent = totalLabel ? "Участники · " + totalLabel : "Участники";
  const allLink = element("contributors-all");
  if (allLink) {
    allLink.hidden = !repoName;
    if (repoName) allLink.href = "https://github.com/" + repoName + "/graphs/contributors";
  }

  // Avatar wall, like the GitHub sidebar. AI co-authors who are not in the contributors
  // API (Co-authored-by trailers) are appended so the wall matches what GitHub shows.
  const faces = element("contributor-faces");
  if (faces) {
    const known = new Set(people.map(user => String(user.login ?? "").toLowerCase()).filter(Boolean));
    const coauthors = agents.filter(agent => !agent.contributor && !known.has(String(agent.login ?? "").toLowerCase()));
    const wall = [
      ...people.map(user => ({
        label: user.login || user.name || "Без имени",
        href: contribProfile(user),
        avatarUrl: user.avatar_url,
        ai: Boolean(user.ai),
        agentId: "",
        title: (user.login || user.name || "Без имени") + " · " + formatNumber(user.contributions) + " комм." + (user.ai ? " · ИИ" : ""),
      })),
      ...coauthors.map(agent => ({
        label: agent.label,
        href: agent.profileUrl,
        avatarUrl: agent.avatarUrl,
        ai: true,
        agentId: agent.id,
        title: agent.label + " · ИИ-соавтор в " + agent.commits + " из " + sample.scanned + " последних коммитов",
      })),
    ];
    const visible = expanded ? wall : wall.slice(0, CONTRIB_FACE_LIMIT);
    const nodes = visible.map(item => contribFace(deps, item));
    const hiddenCount = wall.length - visible.length;
    if (hiddenCount > 0) {
      const moreChip = textNode("button", "+" + hiddenCount + more);
      moreChip.type = "button";
      moreChip.className = "contributor-more";
      moreChip.title = "Показать всех участников";
      moreChip.addEventListener("click", () => {
        contribState.expanded = true;
        contribDraw();
      });
      nodes.push(moreChip);
    }
    faces.replaceChildren(...nodes);
    faces.hidden = !wall.length;
  }

  // AI agents block.
  const aiBox = element("ai-agents");
  const aiList = element("ai-agent-list");
  const aiNote = element("ai-agents-note");
  if (aiBox && aiList) {
    aiList.replaceChildren(...agents.map(agent => {
      const row = document.createElement("li");
      row.className = "ai-agent";
      row.append(contribAvatar(deps, { avatarUrl: agent.avatarUrl, label: agent.label, ai: true, agentId: agent.id, size: 34 }));
      const body = document.createElement("div");
      body.className = "ai-agent-body";
      const title = document.createElement("div");
      title.className = "ai-agent-title";
      title.append(agent.profileUrl ? githubLink(agent.label, agent.profileUrl) : textNode("strong", agent.label));
      if (agent.vendor && !agent.label.includes(agent.vendor)) {
        const vendor = textNode("span", agent.vendor);
        vendor.className = "ai-agent-vendor";
        title.append(vendor);
      }
      body.append(title);
      const facts = [];
      if (agent.commits && sample.scanned) {
        const roles = [
          ["автор", agent.roles?.author], ["соавтор", agent.roles?.coauthor],
          ["коммитер", agent.roles?.committer], ["подпись в сообщении", agent.roles?.signature],
        ].filter(([, count]) => count).map(([label, count]) => label + " ×" + count).join(", ");
        facts.push("В " + agent.commits + " из " + sample.scanned + " последних коммитов" + (roles ? " — " + roles : ""));
      }
      if (agent.contributor) facts.push("В списке участников GitHub" + (agent.contributions ? " · " + formatNumber(agent.contributions) + " комм." : ""));
      if (agent.models?.length) facts.push("Подписи: " + agent.models.join(", "));
      for (const fact of facts) body.append(textNode("small", fact));
      if (agent.exampleSha && repoName && /^[0-9a-f]{7,40}$/i.test(agent.exampleSha)) {
        const example = githubLink("Пример коммита " + agent.exampleSha.slice(0, 7) + " ↗",
          "https://github.com/" + repoName + "/commit/" + agent.exampleSha);
        example.className = "ai-agent-commit";
        body.append(example);
      }
      row.append(body);
      return row;
    }));
    const scope = sample.scanned
      ? "Проверены участники и " + sample.scanned + " последних коммитов: авторы, коммитеры и строки Co-authored-by."
      : "Проверен список участников; история коммитов не загружена.";
    if (aiNote) {
      aiNote.textContent = agents.length
        ? scope + " Метка справочная и не влияет на Health Score."
        : "ИИ-агенты не найдены. " + scope;
    }
    aiBox.hidden = report.privateMode && !agents.length;
    aiBox.dataset.found = String(agents.length > 0);
  }

  // Ranked list with contribution share.
  const total = people.reduce((sum, user) => sum + (Number.isFinite(user.contributions) ? user.contributions : 0), 0);
  const listed = expanded ? people : people.slice(0, CONTRIB_LIST_LIMIT);
  const list = element("contributors");
  list.className = "data-list contributor-list" + (expanded ? " is-expanded" : "");
  list.replaceChildren(...(listed.length ? listed.map((user, index) => {
    const row = document.createElement("li");
    row.className = "contributor-row" + (user.ai ? " is-ai" : "");
    const rank = textNode("span", String(index + 1));
    rank.className = "contributor-rank";
    const person = document.createElement("span");
    person.className = "contributor-person";
    const label = user.login || user.name || "Без имени";
    person.append(contribAvatar(deps, { avatarUrl: user.avatar_url, label, ai: user.ai }));
    const href = contribProfile(user);
    person.append(href ? githubLink(label, href) : textNode("span", label));
    if (user.type === "Anonymous") {
      const anon = textNode("small", "без аккаунта");
      anon.className = "contributor-anon";
      person.append(anon);
    }
    if (user.ai) person.append(contribAiBadge(deps));
    const share = total > 0 && Number.isFinite(user.contributions) ? user.contributions / total : 0;
    const count = textNode("span", formatNumber(user.contributions) + " комм." + (share >= 0.005 ? " · " + Math.round(share * 100) + "%" : ""));
    count.className = "contributor-count";
    const bar = document.createElement("span");
    bar.className = "contributor-share";
    bar.setAttribute?.("aria-hidden", "true");
    const fill = document.createElement("span");
    fill.style?.setProperty?.("--share", Math.max(2, Math.round(share * 100)) + "%");
    bar.append(fill);
    row.append(rank, person, count, bar);
    return row;
  }) : [Object.assign(document.createElement("li"), {
    textContent: report.contributors ? "Нет данных об участниках." : "GitHub не предоставил список участников.",
  })]));

  const toggle = element("contributors-toggle");
  if (toggle) {
    toggle.hidden = people.length <= CONTRIB_LIST_LIMIT && people.length + agents.length <= CONTRIB_FACE_LIMIT;
    toggle.textContent = expanded ? "Свернуть список" : "Показать всех участников (" + (people.length + more) + ")";
    toggle.setAttribute?.("aria-expanded", String(expanded));
  }
}

export function renderContributors(report, deps) {
  contribState.report = report;
  contribState.deps = deps;
  contribState.expanded = false;
  if (!contribState.bound) {
    deps.element("contributors-toggle")?.addEventListener?.("click", () => {
      contribState.expanded = !contribState.expanded;
      contribDraw();
      if (!contribState.expanded) deps.element("contributors-heading")?.scrollIntoView?.({ block: "nearest" });
    });
    contribState.bound = true;
  }
  contribDraw();
}

// One short line for the Health Score card.
export function summarizeAiEvidence(report) {
  const agents = Array.isArray(report.aiAgents) ? report.aiAgents : [];
  const parts = [];
  if (agents.length) parts.push(agents.slice(0, 4).map(agent => agent.label).join(", ") + (agents.length > 4 ? " и др." : ""));
  const readmeClaim = (Array.isArray(report.aiMentions) ? report.aiMentions : []).find(item => item.startsWith("README"));
  if (readmeClaim) parts.push(readmeClaim);
  if (!agents.length && !readmeClaim) {
    // Older payloads (history, server) may only carry text mentions.
    return (Array.isArray(report.aiMentions) ? report.aiMentions : []).join(" · ");
  }
  return parts.join(" · ");
}
