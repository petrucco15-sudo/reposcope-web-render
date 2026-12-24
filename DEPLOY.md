# Деплой RepoScope на Render

Руководство по развёртыванию, настройке переменных окружения, выравниванию Git-веток и проверке продакшн-инстанса RepoScope (`v2.2.0`) на Render (Node.js 22).

---

## 1. Архитектура на Render

Конфигурация сервиса описана в [`render.yaml`](./render.yaml):

- Тип сервиса: Web Service (`runtime: node`, `plan: free` или `starter`).
- Сборка: `npm ci --ignore-scripts && npm run build`
  - Устанавливает единственную runtime-зависимость (`@redis/client` для Valkey) без запуска произвольных postinstall-скриптов.
  - Собирает бандл сервера (`dist/server/index.js`) и подставляет `SITE_URL` в `canonical`, `robots.txt` и `sitemap.xml`.
- Запуск: `npm start` → `node scripts/serve.mjs --public`
  - Слушает `0.0.0.0:$PORT` (`PORT` и `RENDER=true` задаёт Render).
  - Использует заголовок `cf-connecting-ip` для клиентских лимитов (`server/guard.mjs`) и учёта общей ИИ-квоты (`server/quota.mjs`), обрабатывает `SIGTERM` и `SIGINT`.
- Health check: `GET /api/health` → `200 OK` (`{"status":"ok"}`), исключён из rate-limit.

---

## 2. Переменные окружения

Настраиваются в Render Dashboard → Service → Environment (локально — в `.env` по шаблону `.env.example`; секреты в Git не добавляются).

### Основные

| Переменная | Обязательна | Описание |
| --- | --- | --- |
| `NODE_VERSION` | Да (в `render.yaml`) | `"22"` — версия Node.js (требуется Node 22+). |
| `SITE_URL` | Рекомендуется | Точный HTTPS-адрес сайта без завершающего `/` (например, `https://reposcope-5z6p.onrender.com` или свой домен). Используется при сборке (`canonical`, `robots.txt`, `sitemap.xml`) и в рантайме (проверка `Origin`, OAuth Callback URL, CSP). По умолчанию при `--public` — `https://reposcope-5z6p.onrender.com`. |

> `PORT` и `RENDER=true` задаёт платформа Render; вручную их добавлять не нужно.

### Вход через GitHub App и шифрование сессий (опционально)

Включает постоянный вход через GitHub (Web ↔ Desktop ↔ Extension), анализ приватных репозиториев и запросы от имени пользователя:

| Переменная | Обязательна | Описание |
| --- | --- | --- |
| `GITHUB_CLIENT_ID` | Для входа | Client ID вашего GitHub App. |
| `GITHUB_CLIENT_SECRET` | Для входа | Client Secret вашего GitHub App. |
| `GITHUB_APP_SLUG` | Для входа | Slug приложения в URL `https://github.com/apps/<slug>` (только `a-z`, `0-9`, `-`). |
| `SESSION_SECRET` | Опционально (рекомендуется) | Случайный секрет длиной от 32 байт (`openssl rand -hex 32`) для шифрования 1-годичных `HttpOnly` cookie сессий по алгоритму AES-256-GCM. Позволяет менять `GITHUB_CLIENT_SECRET` без сброса активных сессий и сохраняет стабильный ключ между рестартами и деплоями. Если не задана, ключ выводится детерминированно из `GITHUB_CLIENT_SECRET`. |

Если переменные GitHub App не заданы, сайт работает в гостевом режиме (публичные репозитории напрямую из браузера), а маршруты `/auth/*` возвращают `503`.

### Общая бесплатная квота ИИ и Valkey (опционально)

Включает общий пул моделей Cloudflare Workers AI (Gemma / GLM) без личного ключа и внешнее хранилище Valkey для персистентного состояния:

| Переменная | Описание |
| --- | --- |
| `FREE_CF_ACCOUNT_ID` | Cloudflare Account ID (32 hex-символа) для тарифа Workers Free. |
| `FREE_CF_TOKEN` | API-токен Cloudflare Workers AI (права чтения и запуска Workers AI). |
| `QUOTA_URL` | Внутренний URL Render Key Value (Valkey), например `redis://red-xxxxxxxxxxxx:6379`. В коде используется именно имя `QUOTA_URL` (не `VALKEY_URL`). Помимо счётчиков суточной ИИ-квоты и суточных HMAC-меток IP, Valkey хранит отзывы сессий после выхода (logout revocations), данные синхронизации профиля (Web ↔ Desktop ↔ Extension) и кэш SVG-бейджей (`/badge/:owner/:repo.svg`). |
| `QUOTA_INITIAL_DAY` | Опционально, для одноразового переноса: номер суток Unix (`Math.floor(Date.now() / 86400000)`). |
| `QUOTA_INITIAL_SPENT` | Опционально, для одноразового переноса: начальный расход в нейронах (`0..10000`). |

> При `RENDER=true` модуль `server/quota.mjs` не переключается на локальный счётчик в RAM. Если заданы `FREE_CF_ACCOUNT_ID` и `FREE_CF_TOKEN`, но `QUOTA_URL` не указан или недоступен, общий ИИ-пул приостанавливается (личные ключи пользователей продолжают работать). Перед переходом на платный тариф Cloudflare удалите `FREE_CF_*`.

---

## 3. Настройка Custom Domain, Valkey и GitHub App

### Свой домен (Custom Domain)

1. В Render Dashboard → Settings → Custom Domains добавьте домен, настройте DNS (`CNAME` / `ALIAS`) и дождитесь выпуска TLS-сертификата.
2. В Environment обновите `SITE_URL=https://your-domain.example`.
3. Выполните Manual Deploy → Clear build cache & deploy (пересборка нужна, так как `SITE_URL` подставляется в `canonical`, `robots.txt` и `sitemap.xml` во время `npm run build`).
4. При подключённом GitHub App обновите Callback URL в его настройках.

### Render Key Value (Valkey)

1. В Render Dashboard создайте сервис Key Value (Valkey) в том же регионе, что и Web Service.
2. Скопируйте Internal Key Value URL (`redis://red-...:6379`).
3. Добавьте его в Web Service как `QUOTA_URL` (можно подключать без `FREE_CF_*` ради хранения logout-отзывов, синхронизации профиля и кэша SVG-бейджей).
4. В Valkey записываются только счётчики с TTL, суточные HMAC-метки IPv4 / IPv6 `/64`, хэши отозванных сессий, минимальные метаданные профиля и кэш публичных SVG-бейджей. Сырые IP, токены и тексты запросов туда не попадают.

### GitHub App OAuth

В настройках GitHub App (GitHub → Settings → Developer settings → GitHub Apps):

1. Callback URL: `<SITE_URL>/auth/github/callback` (например, `https://reposcope-5z6p.onrender.com/auth/github/callback`).
2. Webhook: отключите (снимите Active).
3. User authorization / Token expiration: оставьте ограниченный срок действия пользовательских токенов. Сервер поддерживает PKCE (`S256`) и автоматическое обновление через `refresh_token`.
4. Repository permissions (только чтение):
   - `Contents`: Read-only
   - `Actions`: Read-only
   - `Issues`: Read-only
   - `Pull requests`: Read-only
   - `Metadata`: Read-only
5. Скопируйте `Client ID`, сгенерируйте `Client Secret` и добавьте их вместе с `GITHUB_APP_SLUG` и `SESSION_SECRET` в Render Environment.

Для личного подключения OpenRouter через OAuth PKCE используется `<SITE_URL>/api/personal/callback` (вычисляется автоматически из `SITE_URL`).

---

## 4. Ограничения Render Free (честно)

- **Сессии GitHub OAuth переживают перезапуски Render:** начиная с `v2.2.0` сессии GitHub хранятся в зашифрованных AES-256-GCM `HttpOnly` cookie сроком до 1 года с автоматической ротацией `refresh_token`. Засыпание, рестарт процесса или деплой не сбрасывают вход пользователя (при неизменном `SESSION_SECRET` / `GITHUB_CLIENT_SECRET`).
- **Засыпание (cold start spin-down) на тарифе Free:** Web Service переходит в спящий режим после ~15 минут простоя; первый запрос занимает 30–60 секунд. На время прогрева задерживаются синхронизация сессии с расширением и десктопом, а также отдача SVG-бейджей.
- **Состояние в RAM одного процесса:**
  - Временные личные API-ключи ИИ-провайдеров (`server/personal.mjs`, до 1 часа) хранятся только в оперативной памяти и сбрасываются при рестарте.
  - Внутрипроцессный rate-limit (`server/guard.mjs`) рассчитан на один процесс.
- **Бесплатный Valkey:** Render Key Value на тарифе Free не гарантирует сохранение данных после рестарта инстанса Valkey, поэтому при его перезапуске могут сброситься суточный счётчик квоты ИИ, список отозванных после выхода cookie и кэш бейджей.
- **Рекомендация для продакшна:** Render Starter (без cold start) + персистентный Valkey обеспечивают синхронизацию входа (Web ↔ Desktop ↔ Extension) и отдачу SVG-бейджей без прогрева контейнера, а также сохранение logout-отзывов между рестартами.

---

## 5. Выравнивание веток Git и безопасный push

### Текущее расхождение веток

В локальном репозитории сложилось расхождение:
- Ветка `extension-release` отслеживает `origin/main` и находится строго впереди неё (fast-forward).
- Локальная ветка `main` (`8e9f542`) осталась на старой 3-коммитной истории без общего предка с `origin/main` — не отправляйте старую локальную `main` в `origin`.

### Авторизация для push с минимальными правами

Ограничьте доступ одним репозиторием `petrucco15-sudo/reposcope-web-render`:

Вариант A — SSH Deploy Key:
```bash
ssh-keygen -t ed25519 -C "reposcope-deploy" -f ~/.ssh/reposcope_deploy
cat ~/.ssh/reposcope_deploy.pub
```
1. В GitHub откройте `reposcope-web-render → Settings → Deploy keys → Add deploy key`, добавьте публичный ключ и включите Allow write access.
2. Настройте SSH-алиас в `~/.ssh/config` на `~/.ssh/reposcope_deploy` и переключите remote:
   ```bash
   git remote set-url origin git@github.com:petrucco15-sudo/reposcope-web-render.git
   ```

Вариант B — GitHub Fine-grained PAT:
1. Создайте токен в GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens с коротким сроком действия.
2. Repository access: Only select repositories → `petrucco15-sudo/reposcope-web-render`.
3. Permissions: `Contents: Read and write` (и `Workflows: Read and write` при изменении `.github/workflows/*`).
4. Храните токен через системный Git credential helper; не добавляйте его в URL `origin` или файлы репозитория.

### Выравнивание веток и push в `origin/main`

После коммита всех проверенных изменений на ветке `extension-release`:

```bash
# 1. (Опционально) сохранить ссылку на старую локальную main
git branch backup/old-local-main main

# 2. Перевести локальную main на актуальный HEAD и переключиться на неё
git branch -f main HEAD
git checkout main
git branch -u origin/main main

# 3. Проверить fast-forward (без --force)
git fetch origin
git status -sb
git log --oneline origin/main..main

# 4. Отправить в origin/main
git push origin main

# 5. (Опционально) удалить ветку extension-release после push
git branch -d extension-release
```

---

## 6. Проверка живого деплоя и причина `502 x-render-routing: no-deploy`

### Причина `502` (`x-render-routing: no-deploy`)

Заголовок `x-render-routing: no-deploy` со статусом `502 Bad Gateway` означает, что у сервиса Render нет активного успешного деплоя (сервис приостановлен, деплой не запускался или последняя сборка завершилась ошибкой). Трафик в этом состоянии не доходит до `scripts/serve.mjs`.

### Запуск деплоя в Render Dashboard

1. Откройте `reposcope` в Render Dashboard → Settings:
   - Branch: `main`
   - Build Command: `npm ci --ignore-scripts && npm run build`
   - Start Command: `npm start`
   - Health Check Path: `/api/health`
   - Убедитесь, что сервис не в состоянии Suspended (при необходимости нажмите Resume).
2. В Environment проверьте `NODE_VERSION=22`, `SITE_URL=https://reposcope-5z6p.onrender.com`, а также `SESSION_SECRET` и `QUOTA_URL` при использовании входа и Valkey.
3. Нажмите Manual Deploy → Deploy latest commit (или Clear build cache & deploy после смены `SITE_URL` или зависимостей).
4. Дождитесь статуса Live (в логе появятся `http://0.0.0.0:<PORT>` и успешный ответ `/api/health`).

### Чек-лист проверки после выхода в Live

```bash
# 1. Health-эндпоинт
curl -i https://reposcope-5z6p.onrender.com/api/health
# Ожидается: HTTP/2 200 и {"status":"ok"}

# 2. Живой SVG-бейдж (/badge/:owner/:repo.svg)
curl -i https://reposcope-5z6p.onrender.com/badge/petrucco15-sudo/reposcope-web-render.svg
# Ожидается: HTTP/2 200, Content-Type: image/svg+xml и валидный <svg ...>

# 3. Страница политики конфиденциальности (/privacy)
curl -i https://reposcope-5z6p.onrender.com/privacy
# Ожидается: HTTP/2 200, Content-Type: text/html

# 4. Дымовая проверка инстанса
BASE_URL=https://reposcope-5z6p.onrender.com node scripts/smoke.mjs

# 5. Полная проверка с SHA-256 всех скачиваемых архивов
BASE_URL=https://reposcope-5z6p.onrender.com CHECK_BINARIES=1 node scripts/smoke.mjs
```
