## Summary

Describe the changes in this pull request and why they are needed.

- Resolves #(issue)

## Affected Surfaces

- [ ] Web frontend (`public/`)
- [ ] Node.js server / auth / AI (`server/`)
- [ ] Browser extension (`extension/`)
- [ ] Desktop app / installers (`desktop/`, `installers/`)
- [ ] CLI / GitHub Action
- [ ] Documentation / Governance

## Verification

List the checks you ran locally:

- [ ] `npm run build`
- [ ] `npm test`
- [ ] `SMOKE_IN_PROCESS=1 npm run smoke`
- [ ] `python3 scripts/extension.py && node scripts/checksums.mjs` (if extension or `public/github.mjs` changed)
- [ ] Desktop tests (if `desktop/` changed)

## Security, Privacy & CSP Checklist

- [ ] Zero inline `<script>`, zero inline `style="..."`, and zero `on*=` attributes in HTML/DOM output.
- [ ] No duplicate HTML `id` attributes; every `#anchor` points to an existing `id`.
- [ ] No static `href="/auth/..."` links in HTML templates.
- [ ] Private repositories remain excluded from browser history, caches, and AI requests.
- [ ] No secrets, tokens, or `.env` files are committed.
- [ ] User-facing docs (`README.md`, `CHANGELOG.md`, `public/privacy.html`) updated if applicable.
