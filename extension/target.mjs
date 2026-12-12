const reserved = new Set("settings orgs organizations users marketplace features login signup topics collections sponsors notifications search explore dashboard issues pulls discussions events enterprise apps codespaces new site security account about pricing contact resources solutions".split(" "));

export function activeRepository(raw, parseTarget) {
  try {
    const url = new URL(raw);
    if (url.origin !== "https://github.com" || url.username || url.password) return null;
    const [, owner, repo] = url.pathname.split("/");
    if (!repo || reserved.has(owner.toLowerCase())) return null;
    const target = parseTarget(owner + "/" + repo);
    return target.repo ? target : null;
  } catch {
    return null;
  }
}
