# RepoScope `v2.2.0`

[![RepoScope Health Score](https://reposcope-5z6p.onrender.com/badge/petrucco15-sudo/reposcope-web-render.svg)](https://reposcope-5z6p.onrender.com/analyzer?repo=petrucco15-sudo/reposcope-web-render)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

RepoScope оценивает публичные и приватные репозитории GitHub по активности, составу участников, документации, тестам и результатам GitHub Actions. Доступен в пяти форматах: веб-приложение, настольное приложение (Windows, Debian/Ubuntu, Arch, Fedora, macOS), расширение для браузеров (Chrome, Edge, Firefox, Opera), CLI и GitHub Action.

RepoScope `v2.2.0` evaluates public and private GitHub repositories across web, desktop (5 native OS installers with `SHA256SUMS`-verified auto-updates), browser extensions (`v0.3.0`), CLI, and GitHub Actions. It computes the `web-3` Health Score with a local Custom Criteria Builder, engineering signals (bus factor, Linguist breakdown, 12-week commit heatmap), non-penalizing AI-agent contributor detection, AI code review with secret redaction, persistent cross-surface GitHub login sync, live SVG badges, and bilingual RU/EN UI.

[Анализатор](https://reposcope-5z6p.onrender.com/analyzer) · [Настольное приложение `v2.2.0`](https://reposcope-5z6p.onrender.com/#downloads) · [Расширение `v0.3.0`](https://reposcope-5z6p.onrender.com/#extension) · [Политика конфиденциальности](https://reposcope-5z6p.onrender.com/privacy) · [Деплой на Render](DEPLOY.md) · [Changelog](CHANGELOG.md)

---

## Возможности `v2.2.0`

- **Health Score `web-3` и Custom Criteria Builder** — нормированная оценка `0–100` по 7 критериям (свежесть коммитов, участники, релизы, README, лицензия, имена тестовых файлов, последние 5 push-запусков GitHub Actions в основную ветку). При полноте данных ниже 60% и для архивных репозиториев итоговый балл не выводится. Конструктор критериев позволяет перенастраивать веса и хранить профиль локально в `localStorage`.
- **Инженерные сигналы, Bus Factor, Linguist Bar и 12-недельный Heatmap** — доля коммитов ведущего автора (Bus Factor), распределение языков по данным GitHub Linguist, тепловая карта коммитов за 12 недель, проверка наличия CI, тестов, `SECURITY.md`, `CONTRIBUTING.md`, шаблонов PR/Issues, lock-файлов и статуса архивации. Отчёт экспортируется в Markdown.
- **Честное определение ИИ-агентов среди участников** — отдельная метка «ИИ в разработке» фиксирует ИИ-агентов среди контрибьюторов (Claude, Copilot, Cursor, Codex, Devin, Sweep и др.) и прямые указания в README на русском и английском с учётом контекста. Метка информационная и не влияет на Health Score.
- **AI Code Review, Secret Scanner и чат по коду** — выборка ключевых файлов публичного репозитория с приоритетом точек входа. Перед отправкой модели работает встроенный Secret Scanner, обнаруживающий и маскирующий распространённые токены и ключи. Поддерживаются OpenRouter (OAuth PKCE), Cloudflare Workers AI, CLODEX и общий пул Workers Free; доступен диалог по коду и экспорт разбора в `.md`.
- **Постоянная синхронизация входа GitHub (Web ↔ Desktop ↔ Extension)** — сессия GitHub App хранится в зашифрованном AES-256-GCM `HttpOnly` cookie сроком до 1 года с автоматической ротацией `refresh_token`, одноразовыми кодами синхронизации и хранением токена на диске с правами `0600` в настольном приложении. Выход записывает отзыв сессии в Valkey (`QUOTA_URL`).
- **Двуязычный интерфейс RU / EN** — переключение русского и английского языков на сайте, в настольном приложении и в расширении браузера.
- **Живые SVG-бейджи (`/badge/:owner/:repo.svg`)** — встраиваемый SVG-бейдж актуального Health Score для `README.md`.
- **CLI и GitHub Action (`@v2`)** — запуск проверок и порогов качества (`min-score`) в терминале и в workflow GitHub Actions.
- **Настольное приложение и автообновление** — 5 нативных пакетов (`Windows`, `Debian/Ubuntu`, `Arch`, `Fedora`, `macOS`) со встроенной проверкой новых версий на GitHub Releases и сверкой `SHA256SUMS`.
- **Политика конфиденциальности и документация безопасности** — страница [`/privacy`](https://reposcope-5z6p.onrender.com/privacy), а также [SECURITY.md](SECURITY.md), [CONTRIBUTING.md](CONTRIBUTING.md) и [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

---

## Живой SVG-бейдж

Вставка бейджа Health Score в `README.md`:

```markdown
[![RepoScope Health Score](https://reposcope-5z6p.onrender.com/badge/OWNER/REPO.svg)](https://reposcope-5z6p.onrender.com/analyzer?repo=OWNER/REPO)
```

---

## GitHub Action (`@v2`) и CLI

Пример проверки репозитория в GitHub Actions:

```yaml
name: RepoScope Health Check
on: [push, pull_request]

jobs:
  reposcope:
    runs-on: ubuntu-latest
    steps:
      - uses: petrucco15-sudo/reposcope-web-render@v2
        with:
          repo: ${{ github.repository }}
          min-score: 70
          token: ${{ secrets.GITHUB_TOKEN }}
```

CLI-модуль использует ту же формулу `web-3` для автоматической оценки репозитория в терминале и CI-пайплайнах.

---

## Версии и компоненты

| Компонент | Версия | Расположение | Формула |
| --- | --- | --- | --- |
| Веб-приложение (Render) | `2.2.0` (`main`) | [reposcope-5z6p.onrender.com](https://reposcope-5z6p.onrender.com/) | `web-3` + Custom Criteria Builder |
| Настольное приложение (`.exe`, `.deb`, `.pkg.tar.zst`, `.rpm`, `.dmg`) | `2.2.0` | [GitHub Releases](https://github.com/petrucco15-sudo/reposcope-web-render/releases/latest) · [installers/](installers/README.md) | `web-3` + Desktop Auto-Updater |
| Расширение (Chrome, Edge, Firefox) | `0.3.0` | `downloads/RepoScope-extension.zip`, `downloads/RepoScope-Firefox.zip` | `web-3` (`public/github.mjs`) |
| Расширение (Opera и пакеты магазинов) | `0.3.0` | `stores/` ([PUBLISHING.md](stores/PUBLISHING.md)) | `web-3` (`public/github.mjs`) |

---

## Установка настольного приложения (`v2.2.0`)

Нативные пакеты для 5 ОС и общий файл контрольных сумм `SHA256SUMS` публикуются на [GitHub Releases](https://github.com/petrucco15-sudo/reposcope-web-render/releases/latest). Инструкции по ручной установке и локальной сборке собраны в [installers/README.md](installers/README.md).

Linux и macOS (автоопределение Arch, Debian/Ubuntu, Fedora, macOS и проверка SHA-256):

```bash
curl -fsSL https://raw.githubusercontent.com/petrucco15-sudo/reposcope-web-render/main/installers/install.sh | bash
```

Windows x64 (PowerShell, проверка SHA-256 и установщик Inno Setup 6):

```powershell
irm https://raw.githubusercontent.com/petrucco15-sudo/reposcope-web-render/main/installers/windows/install.ps1 | iex
```

---

## Расширение для браузера (`v0.3.0`)

На странице любого репозитория `github.com` или `www.github.com` значок RepoScope открывает всплывающее окно с индексом `web-3`, быстрыми метриками, 7 критериями, меткой ИИ-агентов, статусом CI и датой последнего коммита. Поддерживаются языки RU/EN и опциональная синхронизация сессии GitHub с сайтом RepoScope.

| Браузер | Архив (`v0.3.0`) | Установка |
| --- | --- | --- |
| Chrome и Edge | [RepoScope-extension.zip](downloads/RepoScope-extension.zip) | Распакуйте в постоянную папку, на `chrome://extensions` или `edge://extensions` включите режим разработчика и загрузите папку с `manifest.json`. |
| Firefox Desktop 140+ | [RepoScope-Firefox.zip](downloads/RepoScope-Firefox.zip) | На `about:debugging#/runtime/this-firefox` выберите «Загрузить временное дополнение» и укажите ZIP (или установите подписанную сборку из AMO). |
| Opera | [RepoScope-Opera.zip](stores/RepoScope-Opera.zip) | Пакет без `minimum_chrome_version` и `browser_specific_settings` с иконками 16, 32, 48, 64 и 128 px. |

### Разрешения расширения (`v0.3.0`)

- `activeTab` — читает `owner/repo` активной вкладки GitHub строго по клику на значок и отправляет запрос напрямую в `https://api.github.com`.
- `storage` — хранит в `storage.local` синхронизированную сессию входа GitHub и выбранный язык интерфейса.
- `host_permissions` — `https://api.github.com/*` для запросов метрик репозитория и `https://reposcope-5z6p.onrender.com/*` для синхронизации активной сессии входа с сайтом без передачи URL открытых вкладок.
- Без фонового service worker, истории просмотров, телеметрии и удалённого кода. Подробности: [reposcope-5z6p.onrender.com/privacy](https://reposcope-5z6p.onrender.com/privacy).

### Сборка расширений и материалов магазинов

```bash
python3 scripts/extension.py
node scripts/checksums.mjs
```

Файлы версии `0.3.0` в каталоге [stores/](stores/):
- [stores/RepoScope-Firefox-source-0.3.0.zip](stores/RepoScope-Firefox-source-0.3.0.zip) — исходники для воспроизводимой сборки в Mozilla AMO.
- [stores/RepoScope-Opera.zip](stores/RepoScope-Opera.zip) — пакет для Opera Add-ons.
- [stores/PUBLISHING.md](stores/PUBLISHING.md) — инструкция публикации в Firefox AMO, Chrome Web Store и Opera Add-ons.
- [stores/Listing.txt](stores/Listing.txt) — описания RU/EN, заявление о конфиденциальности, release notes и заметки для ревьюеров.

---

## Доступ к данным, приватный режим и ИИ

- **Гостевой режим:** браузер обращается к `api.github.com` напрямую; лимит GitHub считается по внешнему IP.
- **Приватные репозитории и вход через GitHub App:** сервер запрашивает данные от имени авторизованного пользователя. Приватные отчёты исключены из общего кэша, локальной истории и ИИ-разбора. Сессия хранится в зашифрованном AES-256-GCM `HttpOnly` cookie до 1 года с автоматической ротацией `refresh_token`; отзыв при выходе фиксируется в Valkey (`QUOTA_URL`).
- **История и сравнение:** до 20 публичных сводок сохраняются в `localStorage` с поиском, избранным и сравнением до 3 репозиториев. Текст README и токены в историю не записываются.
- **ИИ-разбор и квоты:** работает только для публичных репозиториев. Личные API-ключи ИИ-провайдеров хранятся в RAM процесса до 1 часа и сбрасываются при выходе или рестарте. Общий пул Cloudflare Workers Free учитывается в Valkey (`QUOTA_URL`) по суточным HMAC-меткам IPv4 / IPv6 `/64` (4 генерации в минуту, 8 за 10 минут, 18 за сутки на сеть; 2 000 нейронов в час и 10 000 в сутки UTC на сайт).

---

## Локальный запуск, тесты и публикация релизов

Требуется Node.js 22+. Единственная внешняя runtime-зависимость сервера — `@redis/client`.

```bash
npm ci --ignore-scripts
node scripts/build.mjs
node scripts/serve.mjs
```

Локальный адрес — `http://127.0.0.1:8787`. Для работы с переменными окружения скопируйте `.env.example` в `.env` и запустите `node --env-file=.env scripts/serve.mjs`.

Проверки перед релизом:

```bash
npm ci --ignore-scripts
node scripts/build.mjs
node --test
SMOKE_IN_PROCESS=1 node scripts/smoke.mjs
```

Проверка продакшн-инстанса:

```bash
BASE_URL=https://reposcope-5z6p.onrender.com node scripts/smoke.mjs
BASE_URL=https://reposcope-5z6p.onrender.com CHECK_BINARIES=1 node scripts/smoke.mjs
```

Публикация настольных сборок на [GitHub Releases](https://github.com/petrucco15-sudo/reposcope-web-render/releases/latest) (старые пути `/downloads/<desktop-archive>` перенаправляют через `302`; базовый URL задаётся через `RELEASES_URL`):

```bash
node scripts/release.mjs
node scripts/release.mjs --publish --tag v2.2.0 --title "RepoScope v2.2.0"
```

Настройка переменных окружения (`SITE_URL`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_APP_SLUG`, `SESSION_SECRET`, `QUOTA_URL`, `FREE_CF_*`) и деплой на Render описаны в [DEPLOY.md](DEPLOY.md).

---

## Лицензия

[MIT](LICENSE).
