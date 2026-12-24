# Security Policy

## Supported Versions

Security fixes and dependency updates are actively maintained for the following releases:

| Component / Version | Supported |
| --- | --- |
| RepoScope Web & Desktop `2.2.x` | Yes |
| RepoScope Web & Desktop `2.1.x` | Yes (security patches) |
| RepoScope Browser Extension `0.3.x` | Yes |
| Versions `< 2.1.0` / Extension `< 0.3.0` | No |

## Security Architecture

RepoScope is engineered with defense-in-depth across its web service, desktop client, browser extension, and CLI/Action:

- **Strict Content Security Policy (CSP):** All HTML pages enforce a strict CSP (`frame-ancestors 'none'`, zero inline `<script>`, zero inline `style="..."`, zero `on*=` event handlers) alongside `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`, and restrictive `Permissions-Policy`.
- **Encrypted Cross-Surface Sessions:** GitHub App authentication stores session payloads in `AES-256-GCM` encrypted `HttpOnly`, `Secure`, `SameSite=Lax` cookies with automatic `refresh_token` rotation. Server-side session revocation is enforced via Valkey on sign-out.
- **Least-Privilege Local Storage:**
  - Desktop clients store synced credentials locally with `0600` file permissions.
  - Browser extensions (`v0.3.0`) store session state in isolated `storage.local` and use `activeTab` strictly on explicit user click—never running background URL tracking.
- **Private Repository Isolation:** Private repositories are accessed only with explicit user consent and read-only GitHub App scopes (`Metadata`, `Contents`, `Actions`, `Issues`, `Pull requests`). Private reports are strictly excluded from shared caches (`Cache-Control: no-store`), browser `localStorage` history, search indexing, and all AI features.
- **Pre-Dispatch AI Secret Scanner:** Before any public README excerpt or source snippet is forwarded to an AI provider, RepoScope scans and redacts common secret patterns (GitHub tokens, cloud credentials, private keys, API keys, and passwords). Personal user API keys are held only in process memory for the active session and are never persisted to disk or a database.
- **Abuse & Rate Protection:** Server-side rate limiting (`server/guard.mjs`) and Valkey-backed daily quotas use ephemeral daily-salted HMAC identifiers rather than storing raw client IP addresses.
- **Verifiable Release Artifacts:** Desktop installers and browser extension packages are published with verifiable `SHA256SUMS` manifests.

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, pull requests, or discussions.**

Instead, report vulnerabilities confidentially through **GitHub Private Vulnerability Reporting**:

- [Report a vulnerability via GitHub Security Advisories](https://github.com/petrucco15-sudo/reposcope-web-render/security/advisories/new)
- Security overview: [https://github.com/petrucco15-sudo/reposcope-web-render/security](https://github.com/petrucco15-sudo/reposcope-web-render/security)

### What to Include

To help us reproduce and resolve the issue quickly, please provide:

1. Affected surface (Web service, Desktop OS build, Browser Extension, CLI, or GitHub Action) and version.
2. Clear step-by-step reproduction instructions or a minimal proof of concept.
3. Observed security impact and potential attack scenario.
4. Any suggested fix or mitigation (optional).

### Response Timeline

- **Acknowledgement:** Within 48 hours of receipt.
- **Triage & Severity Assessment:** Within 5 business days.
- **Fix & Coordinated Disclosure:** We aim to release patches for critical and high-severity issues within 7–14 days and will coordinate public disclosure with the reporter once a fix is available.
