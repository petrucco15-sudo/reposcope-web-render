const reserved = new Set(
  "settings orgs organizations users marketplace features login logout join sessions signup topics collections sponsors notifications search codesearch explore dashboard issues pulls discussions events enterprise apps codespaces new site site-policy security account about pricing contact resources solutions copilot trending stars watching advisories customer-stories readme team edu nonprofit open-source partners why-github premium-support mobile git-guides".split(" ")
);

export function activeRepository(raw, parseTarget) {
  try {
    const url = new URL(raw);
    if (!["https://github.com", "https://www.github.com"].includes(url.origin) || url.username || url.password) {
      return null;
    }
    const [owner, repo] = url.pathname.replace(/^\/+/, "").split("/");
    if (!owner || !repo || reserved.has(owner.toLowerCase())) return null;
    const target = parseTarget(owner + "/" + repo);
    return target.repo ? target : null;
  } catch {
    return null;
  }
}
