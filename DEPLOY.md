# Деплой RepoScope на Render

Руководство по развёртыванию, настройке переменных окружения, выравниванию Git-веток и проверке продакшн-инстанса RepoScope на **Render** (Node.js 22).

---

## 1. Архитектура на Render

Конфигурация сервиса описана в [`render.yaml`](./render.yaml):

- **Тип сервиса:** Web Service (`runtime: node`, `plan: free`)
- **Сборка:** `npm ci --ignore-scripts && npm run build`
  - Устанавливает единственную runtime-зависимость (`@redis/client` для Valkey) без запуска произвольных postinstall-скриптов.
  - Собирает бандл сервера (`dist/server/index.js`) и подставляет `SITE_URL` в `canonical`, `robots.txt` и `sitemap.xml`.
- **Запуск:** `npm start` → `node scripts/serve.mjs --public`
  - Слушает `0.0.0.0:$PORT` (переменную `PORT` и `RENDER=true` платформа Render задаёт автоматически).
  - На Render использует заголовок `cf-connecting-ip` для клиентских лимитов (`server/guard.mjs`) и учёта общей ИИ-квоты (`server/quota.mjs`), обрабатывает `SIGTERM`/`SIGINT` для корректного завершения.
- **Health check:** `GET /api/health` → `200 OK` (`{"status":"ok"}`), исключён из rate-limit.

---

## 2. Переменные окружения

Настраиваются в **Render Dashboard → Service → Environment** (локально — в `.env` по шаблону `.env.example`; никогда не коммитьте секреты в Git).

### Основные

| Переменная | Обязательна | Описание |
| --- | --- | --- |
| `NODE_VERSION` | Да (в `render.yaml`) | `"22"` — версия Node.js (требуется Node 22+). |
| `SITE_URL` | Рекомендуется | Точный HTTPS-адрес сайта без завершающего `/` (например, `https://reposcope-5z6p.onrender.com` или ваш домен). Используется при сборке (`canonical`, `robots.txt`, `sitemap.xml`) и в рантайме (проверка `Origin`, OAuth Callback URL). По умолчанию при `--public` используется `https://reposcope-5z6p.onrender.com`. |

> Переменные `PORT` и `RENDER=true` задаёт сам Render — добавлять их вручную не нужно.

### Вход через GitHub App (опционально)

Включает анализ приватных репозиториев и запросы к публичным репозиториям от имени пользователя:

| Переменная | Описание |
| --- | --- |
| `GITHUB_CLIENT_ID` | Client ID вашего GitHub App. |
| `GITHUB_CLIENT_SECRET` | Client Secret вашего GitHub App. |
| `GITHUB_APP_SLUG` | Slug приложения в URL `https://github.com/apps/<slug>` (только `a-z`, `0-9`, `-`). |

Если переменные не заданы, сайт работает в гостевом режиме (публичные репозитории напрямую из браузера), а маршруты `/auth/*` возвращают `503`.

### Общая бесплатная квота ИИ и Valkey (опционально)

Включает общий пул моделей Cloudflare Workers AI (Gemma / GLM) без ввода личного ключа:

| Переменная | Описание |
| --- | --- |
| `FREE_CF_ACCOUNT_ID` | Cloudflare Account ID (32 hex-символа) для тарифа Workers Free. |
| `FREE_CF_TOKEN` | API-токен Cloudflare Workers AI (права чтения/запуска Workers AI). |
| `QUOTA_URL` | **Внутренний URL Render Key Value (Valkey)**, например `redis://red-xxxxxxxxxxxx:6379`. Обратите внимание: в коде (`server/quota.mjs`) используется именно `QUOTA_URL` (не `VALKEY_URL`). |
| `QUOTA_INITIAL_DAY` | *(Опционально, одноразовый перенос)* Номер суток Unix (`Math.floor(Date.now() / 86400000)`). |
| `QUOTA_INITIAL_SPENT` | *(Опционально, одноразовый перенос)* Начальный расход в нейронах (`0..10000`). |

> **Важно:** при `RENDER=true` модуль `server/quota.mjs` принципиально не переходит на локальный счётчик в RAM. Если заданы `FREE_CF_ACCOUNT_ID` и `FREE_CF_TOKEN`, но не указан (или недоступен) `QUOTA_URL`, общий ИИ-пул безопасно приостанавливается (личные ключи пользователей при этом продолжают работать). Перед переходом на платный тариф Cloudflare удалите `FREE_CF_*`.

---

## 3. Настройка Custom Domain, Valkey и GitHub App

### Свой домен (Custom Domain)

1. В **Render Dashboard → Settings → Custom Domains** добавьте домен и настройте DNS-записи (`CNAME` / `ALIAS`) по инструкции Render, дождитесь выпуска TLS-сертификата.
2. В **Environment** обновите `SITE_URL=https://your-domain.example`.
3. Запустите **Manual Deploy → Clear build cache & deploy** (пересборка обязательна, так как `SITE_URL` вшивается в `canonical`, `robots.txt` и `sitemap.xml` во время `npm run build`).
4. Если подключён GitHub App, обновите Callback URL в настройках GitHub App.

### Render Key Value (Valkey) для общей квоты

1. В Render Dashboard создайте сервис **Key Value** (Valkey) **в том же регионе**, что и Web Service.
2. Скопируйте **Internal Key Value URL** (вида `redis://red-...:6379`).
3. Добавьте его в Web Service как переменную `QUOTA_URL` вместе с `FREE_CF_ACCOUNT_ID` и `FREE_CF_TOKEN`.
4. В Valkey хранятся только счётчики с TTL и суточные HMAC-метки IPv4 / подсети IPv6 `/64` — сырые IP, токены и промпты туда не попадают.

### GitHub App OAuth

В настройках вашего GitHub App (`GitHub → Settings → Developer settings → GitHub Apps`):

1. **Callback URL:** `<SITE_URL>/auth/github/callback` (например, `https://reposcope-5z6p.onrender.com/auth/github/callback`).
2. **Webhook:** отключите (**Active** снят).
3. **User authorization / Token expiration:** оставьте включённым ограниченный срок действия пользовательских токенов (PKCE + `S256` поддерживается сервером).
4. **Repository permissions (только чтение):**
   - `Contents`: Read-only
   - `Actions`: Read-only
   - `Issues`: Read-only
   - `Pull requests`: Read-only
   - `Metadata`: Read-only (обязательно по умолчанию)
5. Скопируйте `Client ID`, сгенерируйте `Client Secret` и запишите их вместе с `GITHUB_APP_SLUG` в Render Environment.

*(Для личного подключения OpenRouter через OAuth PKCE используется `<SITE_URL>/api/personal/callback` — адрес вычисляется автоматически из `SITE_URL`.)*

---

## 4. Ограничения Render Free (честно)

- **Засыпание (spin-down):** бесплатный инстанс засыпает после ~15 минут без входящего трафика; первый запрос после простоя может занять 30–60 секунд (cold start).
- **Сессии и ключи только в RAM одного процесса:**
  - Сессии GitHub OAuth (`server/login.mjs`, до 8 часов) хранятся исключительно в оперативной памяти процесса Node.js.
  - Временные личные API-ключи ИИ-провайдеров (`server/personal.mjs`, до 1 часа) также хранятся только в памяти.
  - Любое засыпание, перезапуск или новый деплой **сбрасывает** активные GitHub-сессии и подключённые личные ключи (пользователю потребуется войти/подключить ключ заново).
  - Запуск нескольких инстансов потребует вынесения сессий и rate-limit во внешнее хранилище — сейчас архитектура рассчитана на один процесс.
- **Бесплатный Valkey:** Render Key Value на тарифе Free не гарантирует сохранение данных после перезапуска инстанса Valkey, поэтому оценка суточной квоты может обнулиться при его рестарте.

---

## 5. Выравнивание веток Git и безопасный push

### Текущее расхождение веток

В локальном репозитории исторически сложилось расхождение:
- Ветка `extension-release` отслеживает `origin/main` и находится строго впереди неё (fast-forward).
- Локальная ветка `main` (`8e9f542`) осталась на старой 3-коммитной истории без общего предка с `origin/main` — **не пушьте старую локальную `main` в `origin`**.

### Настройка безопасной авторизации для push

Используйте доступ с минимальными правами **только к одному репозиторию** `petrucco15-sudo/reposcope-web-render`:

**Вариант A — SSH Deploy Key (рекомендуется для одного репозитория):**
```bash
ssh-keygen -t ed25519 -C "reposcope-deploy" -f ~/.ssh/reposcope_deploy
cat ~/.ssh/reposcope_deploy.pub
```
1. На GitHub откройте `reposcope-web-render → Settings → Deploy keys → Add deploy key`, вставьте публичный ключ и отметьте **Allow write access**.
2. Настройте SSH-алиас в `~/.ssh/config` для ключа `~/.ssh/reposcope_deploy` и переключите remote на SSH:
   ```bash
   git remote set-url origin git@github.com:petrucco15-sudo/reposcope-web-render.git
   ```

**Вариант B — GitHub Fine-grained PAT:**
1. В `GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens` создайте токен с коротким сроком действия.
2. **Repository access:** Only select repositories → `petrucco15-sudo/reposcope-web-render`.
3. **Permissions:** `Contents: Read and write` (и `Workflows: Read and write`, если меняете `.github/workflows/*`).
4. Используйте токен через системный Git credential helper (не вставляйте токен в URL `origin` и не сохраняйте в файлах репозитория).

### Команды выравнивания веток и отправки в `origin/main`

После завершения локальных проверок и коммита всех изменений на текущей ветке (`extension-release`):

```bash
# 1. (Опционально) сохранить ссылку на старую локальную main перед переключением
git branch backup/old-local-main main

# 2. Перевести локальную main на актуальный HEAD (ветку extension-release) и переключиться на неё
git branch -f main HEAD
git checkout main
git branch -u origin/main main

# 3. Убедиться, что push будет чистым fast-forward (без --force)
git fetch origin
git status -sb
git log --oneline origin/main..main

# 4. Отправить изменения в origin/main
git push origin main

# 5. (Опционально) удалить лишнюю ветку extension-release после успешного push
git branch -d extension-release
```

---

## 6. Проверка живого деплоя и причина `502 x-render-routing: no-deploy`

### Почему `reposcope-5z6p.onrender.com` возвращал `502` (`x-render-routing: no-deploy`)

Заголовок `x-render-routing: no-deploy` со статусом `502 Bad Gateway` означает, что на стороне Render у сервиса **нет ни одного активного успешно завершённого деплоя** (например, сервис был создан/приостановлен без успешного билда, автодеплой не запускался после обновления ветки, либо последняя сборка завершилась ошибкой). Сама проблема не в `scripts/serve.mjs` — трафик в этот момент вообще не доходит до Node.js-процесса.

### Запуск деплоя в Render Dashboard

1. Откройте сервис `reposcope` в **Render Dashboard → Settings**:
   - **Branch:** `main`
   - **Build Command:** `npm ci --ignore-scripts && npm run build`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/api/health`
   - Проверьте, что сервис не находится в состоянии **Suspended** (при необходимости нажмите **Resume**).
2. В разделе **Environment** убедитесь, что заданы `NODE_VERSION=22` и `SITE_URL=https://reposcope-5z6p.onrender.com` (плюс нужные опциональные переменные).
3. Нажмите **Manual Deploy → Deploy latest commit** (или **Clear build cache & deploy** после смены `SITE_URL` / зависимостей).
4. Дождитесь статуса **Live** в логах деплоя (в логе должно появиться `http://0.0.0.0:<PORT>` и успешная проверка `/api/health`).

### Проверка после выхода в Live

```bash
# Быстрая проверка health-эндпоинта
curl -i https://reposcope-5z6p.onrender.com/api/health
# Ожидается: HTTP/2 200 и тело {"status":"ok"}

# Полная дымовая проверка продакшн-инстанса (без скачивания тяжёлых архивов)
BASE_URL=https://reposcope-5z6p.onrender.com node scripts/smoke.mjs

# С проверкой SHA-256 всех скачиваемых архивов
BASE_URL=https://reposcope-5z6p.onrender.com CHECK_BINARIES=1 node scripts/smoke.mjs
```
