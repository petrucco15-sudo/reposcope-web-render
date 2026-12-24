# Contributing to RepoScope

Thank you for your interest in contributing to **RepoScope**! Whether you are fixing a bug, improving documentation, refining scoring rules, or contributing to the web app, desktop app, browser extension, or CLI, your help is welcome.

Please review our [Code of Conduct](CODE_OF_CONDUCT.md) and [Security Policy](SECURITY.md) before participating.

## Prerequisites

- **Node.js 22+** (web build, server, unit tests, and smoke checks)
- **Python 3.11+** (extension packaging via `scripts/extension.py` and desktop app)
- **PySide6** (optional, required only when running or testing the desktop application under `desktop/`)
- **Git**

## Repository Overview

| Path | Purpose |
| --- | --- |
| `public/` | Static web frontend (GitHub Primer + Unslop CSS, ES modules, HTML templates) |
| `server/` | Zero-bloat Node.js HTTP/worker handlers, GitHub App OAuth, AI proxy, rate limiting |
| `extension/` | Browser extension (`v0.3.0`) for Chrome, Edge, Firefox, and Opera |
| `desktop/` | Native PySide6 desktop application and auto-updater |
| `installers/` | Packaging scripts for Windows, Debian/Ubuntu, Arch, Fedora, and macOS |
| `scripts/` | Build (`build.mjs`), dev server (`serve.mjs`), smoke suite (`smoke.mjs`), extension & release scripts |
| `tests/` | Automated Node.js test suite (`node:test`) |

## Local Setup & Commands

### Web Service & Frontend

```sh
npm ci --ignore-scripts
npm run build
npm test
SMOKE_IN_PROCESS=1 npm run smoke
```

To run the local development server on `http://127.0.0.1:8787`:

```sh
npm run dev
```

To run smoke checks against a running local server:

```sh
BASE_URL=http://127.0.0.1:8787 npm run smoke
```

### Browser Extension

After changing files in `extension/` or shared scoring logic in `public/github.mjs`, rebuild all browser packages and update checksums:

```sh
python3 scripts/extension.py
node scripts/checksums.mjs
```

### Desktop Application

```sh
python3 -m pip install -r desktop/requirements.txt
python3 -m unittest discover -s desktop/tests
```

*(If `pytest` is installed in your virtual environment, `pytest desktop/` can also be used.)*

## Engineering & Security Guidelines

1. **Strict CSP Compliance:** Never introduce inline `<script>`, inline `style="..."`, or `on*=` attributes in HTML or DOM templates. Every `#anchor` must reference an existing unique `id`.
2. **Privacy Guarantees:**
   - Never log or persist private repository contents, user tokens, or personal AI keys to disk or databases.
   - Keep private repositories strictly excluded from `localStorage` history, caches, and AI code review.
   - Keep extension permissions minimal (`activeTab`, `storage`, `api.github.com`, and official RepoScope auth sync host only).
3. **Minimal Dependencies:** Keep the web server and frontend lightweight; avoid adding heavy runtime packages when standard Web APIs or Node.js built-ins suffice.
4. **Testing:** Add or update unit tests in `tests/` (or `desktop/tests/`) for every bug fix or new behavior.

## Pull Request Checklist

Before opening a Pull Request, verify that:

- [ ] `npm run build` succeeds cleanly with no unexpected diffs.
- [ ] `npm test` passes all unit tests.
- [ ] `SMOKE_IN_PROCESS=1 npm run smoke` passes all security header, HTML ID/anchor, and route checks.
- [ ] Extension archives (`python3 scripts/extension.py`) and checksums (`node scripts/checksums.mjs`) are updated if `extension/` or `public/github.mjs` changed.
- [ ] Desktop tests pass if `desktop/` or `installers/` changed.
- [ ] No secrets, tokens, or `.env` files are included in the commit.
- [ ] `CHANGELOG.md` and relevant documentation (`README.md`, `public/privacy.html`) are updated for user-facing changes.
