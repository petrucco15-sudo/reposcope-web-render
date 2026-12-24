# Changelog

All notable changes to **RepoScope** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.2.0] - 2026-12-24

### Added
- **SVG Health Score Badges:** Embeddable, live Health Score SVG badges for repository READMEs.
- **Full RU / EN Localization:** Bilingual interface support across web, documentation, and store compliance surfaces.
- **CLI & GitHub Action:** Automated repository diagnostics in local terminals and CI/CD pipelines.
- **Valkey Session Revocation:** Server-side revocation blocklist ensuring signed-out sessions are immediately invalidated across surfaces.
- **Desktop Auto-Updater:** Built-in update checks against GitHub Releases with `SHA256SUMS` verification.
- **Privacy Policy & Governance Suite:** Dedicated `/privacy` page (`public/privacy.html`) with strict CSP compliance and bilingual reviewer summary, plus `SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, `CODE_OF_CONDUCT.md`, and GitHub Issue/PR templates.
- **Browser Extension `v0.3.0`:** Cross-surface GitHub auth synchronization using `storage.local` while preserving zero-background-tracking `activeTab` privacy.

### Security
- Hardened session logout revocation via Valkey and tightened pre-dispatch secret redaction before AI code review requests.

## [2.1.0] - 2026-12-15

### Added
- **GitHub Primer + Unslop Redesign:** Refined dark and light themes with smooth View Transitions, crisp hairlines, monospace numeric alignment, and zero visual clutter.
- **Custom Criteria Builder:** Interactive client-side scoring weight customization stored locally in `localStorage`.
- **Persistent Cross-Surface Auth Sync:** `AES-256-GCM` encrypted `HttpOnly` cookie sessions (1-year lifetime with automatic `refresh_token` rotation), one-time sync codes, `0600` desktop token storage, and unified sign-in across Web, Desktop, and Extension.
- **5-OS Native Installers:** Automated builds and GitHub Releases distribution with `SHA256SUMS` for Windows (`.exe` Inno Setup), Debian/Ubuntu (`.deb`), Arch Linux (`.pkg.tar.zst`), Fedora (`.rpm`), and macOS (`.dmg`).

## [2.0.0] - 2026-11-20

### Added
- **Web Analyzer (`web-3` Health Score):** Full browser-based diagnostics evaluating commit freshness, live GitHub Actions push runs, test file signals, contributors, releases, README, and license.
- **Engineering Insights:** 12-week commit heatmap, GitHub Linguist language breakdown, bus factor calculation, Engineering Signals checklist, and one-click Markdown report export.
- **AI Code Review & Chat:** Public repository code analysis and interactive code chat supporting shared free Cloudflare Workers AI quotas as well as temporary personal OpenRouter, Cloudflare, and CLODEX keys.
- **Private Repository Mode:** GitHub App OAuth workflow with strict isolation (excluded from cache, history, and AI).
- **Browser Extension (`v0.2.x`):** Popup summary for Chrome, Edge, Firefox, and Opera using the shared `web-3` scoring module.
- **History & Comparison:** Local browser history with favorites, search, and side-by-side comparison of up to 3 repositories.

## [1.0.0] - 2026-09-01

### Added
- Initial release of the RepoScope PySide6 desktop application with configurable repository scoring criteria and local dependency inspection.
