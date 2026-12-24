# Публикация расширения RepoScope в каталогах браузеров

Руководство по сборке, проверке и публикации расширения RepoScope (версия в `extension/manifest.json`: `0.3.0`) для Firefox Add-ons (AMO), Chrome Web Store и Opera Add-ons.

- Домашняя страница: <https://reposcope-5z6p.onrender.com/#extension>
- Privacy Policy URL: <https://reposcope-5z6p.onrender.com/privacy>

---

## 1. Подготовка и сборка пакетов

Все архивы собираются одной командой на стандартной библиотеке Python 3:

```bash
python3 scripts/extension.py
```

Скрипт читает версию из `extension/manifest.json` (`0.3.0`), собирает детерминированные ZIP-архивы (фиксированные timestamp и порядок файлов) и проверяет целостность, манифесты, CSP и набор ресурсов:

| Каталог | Архив для загрузки | Особенности манифеста |
| --- | --- | --- |
| Chrome Web Store / Edge | `downloads/RepoScope-extension.zip` | MV3, `minimum_chrome_version: "116"`, `permissions: ["activeTab", "storage"]`, иконки 16–128 px, без `browser_specific_settings` |
| Firefox Add-ons (AMO) | `downloads/RepoScope-Firefox.zip` | MV3, без `minimum_chrome_version`, добавлен `browser_specific_settings.gecko` (`id`, `strict_min_version: "140.0"`, `data_collection_permissions`) |
| Firefox AMO (исходники) | `stores/RepoScope-Firefox-source-0.3.0.zip` | Полные исходники, `scripts/extension.py` и `README-BUILD.txt` для воспроизводимой сборки |
| Opera Add-ons | `stores/RepoScope-Opera.zip` | MV3, без `minimum_chrome_version` и `browser_specific_settings`, иконки 16/32/48/64/128 px |

Проверка автотестами перед отправкой:

```bash
node --test tests/extension.test.mjs
```

### Обоснование разрешений `manifest.json` (v0.3.0)

| Разрешение | Назначение |
| --- | --- |
| `activeTab` | Читает URL активной вкладки строго по клику на значок и извлекает `owner/repo` на `https://github.com/*` и `https://www.github.com/*`. |
| `storage` | Локально хранит синхронизированную сессию входа GitHub и языковые настройки в `storage.local`. |
| `host_permissions`: `https://api.github.com/*` | Прямые запросы к GitHub REST API за метриками репозитория, признаками тестов и запусками GitHub Actions. |
| `host_permissions`: `https://reposcope-5z6p.onrender.com/*` | Синхронизация активной сессии входа GitHub с сайтом RepoScope. URL активных вкладок и имена просматриваемых репозиториев на этот хост не отправляются. |

### Общий чек-лист перед отправкой
- [ ] Версия в `extension/manifest.json` равна `0.3.0` и совпадает со всеми архивами.
- [ ] `python3 scripts/extension.py` завершилась без ошибок (4 строки `OK — ...`).
- [ ] `node --test tests/extension.test.mjs` прошла без ошибок.
- [ ] В `stores/` нет устаревших `RepoScope-Firefox-source-*.zip` (только `stores/RepoScope-Firefox-source-0.3.0.zip`).
- [ ] Тексты, ссылка на политику конфиденциальности (`https://reposcope-5z6p.onrender.com/privacy`) и заметки для ревьюера в `stores/Listing.txt` соответствуют версии `0.3.0`.

---

## 2. Firefox Add-ons (AMO)

Портал разработчика: <https://addons.mozilla.org/developers/>

### Пошаговая публикация
1. Откройте Developer Hub → выберите дополнение RepoScope (`reposcope@reposcope-5z6p.onrender.com`) → Upload New Version (или Submit a New Add-on при первой публикации).
2. Выберите канал распространения: On this site.
3. Загрузите основной пакет: `downloads/RepoScope-Firefox.zip`.
4. Дождитесь завершения валидации (`addons-linter`):
   - Убедитесь, что нет ошибок CSP, отсутствующих иконок или предупреждений по `manifest.json`.
   - На вопрос «Do You Need to Submit Source Code?» выберите Yes и загрузите `stores/RepoScope-Firefox-source-0.3.0.zip` (содержит `README-BUILD.txt`, `scripts/extension.py` и неминифицированные исходники; команда `python3 scripts/extension.py` воспроизводит `downloads/RepoScope-Firefox.zip` байт-в-байт).
5. В разделе Data Collection / Permissions сверьте декларацию с манифестом и политикой конфиденциальности (<https://reposcope-5z6p.onrender.com/privacy>):
   - `activeTab` — чтение `owner/repo` активной вкладки GitHub по клику и запрос в `https://api.github.com`.
   - `storage` — локальное хранение синхронизированной сессии входа GitHub в `storage.local`.
   - `host_permissions` (`https://api.github.com/*`, `https://reposcope-5z6p.onrender.com/*`) — запросы к GitHub API и синхронизация активной сессии входа с сайтом без отправки URL вкладок.
   - `browser_specific_settings.gecko.data_collection_permissions.required`: `["browsingActivity"]` (пара `owner/repo` из активной вкладки GitHub передаётся в `https://api.github.com` по клику).
6. Укажите Privacy Policy URL: `https://reposcope-5z6p.onrender.com/privacy`.
7. Заполните Release Notes версии `0.3.0` и вставьте блок Reviewer notes из `stores/Listing.txt` в поле Notes to Reviewer.
8. Проверьте совместимость: Firefox Desktop 140.0+.
9. Нажмите Submit Version.

### Чек-лист AMO
- [ ] Загружен `downloads/RepoScope-Firefox.zip` (`0.3.0`, без `minimum_chrome_version`).
- [ ] Приложен архив исходников `stores/RepoScope-Firefox-source-0.3.0.zip`.
- [ ] Проверена локальная воспроизводимость сборки (`README-BUILD.txt` → `python3 scripts/extension.py` → идентичный SHA-256).
- [ ] В `browser_specific_settings.gecko` заданы ID `reposcope@reposcope-5z6p.onrender.com`, `strict_min_version: "140.0"` и `data_collection_permissions`.
- [ ] Указан Privacy Policy URL `https://reposcope-5z6p.onrender.com/privacy`.
- [ ] В Notes to Reviewer добавлены тестовые URL (`https://github.com/vitejs/vite`, `https://www.github.com/vitejs/vite/tree/main`, не-GitHub страница) и обоснование разрешений `0.3.0`.

---

## 3. Chrome Web Store

Панель разработчика: <https://chrome.google.com/webstore/devconsole>

### Пошаговая публикация
1. Откройте Chrome Web Store Developer Dashboard → выберите RepoScope → вкладка Package → Upload new package.
2. Загрузите `downloads/RepoScope-extension.zip`.
3. На вкладке Store Listing:
   - Скопируйте краткое и полное описание из `stores/Listing.txt` (русская и английская локали).
   - Проверьте иконку 128×128 (`extension/icon.png`), скриншоты всплывающего окна (1280×800 или 640×400) и ссылку `https://reposcope-5z6p.onrender.com/#extension`.
4. На вкладке Privacy Practices заполните поля:
   - Single purpose: оценка репозитория GitHub (Health Score `web-3`, метрики, признаки тестов, статус GitHub Actions) во всплывающем окне по клику с опциональной синхронизацией входа GitHub с сайтом RepoScope.
   - `activeTab`: чтение URL активной вкладки только по клику для извлечения `owner/repo` на `github.com` / `www.github.com`.
   - `storage`: локальное сохранение синхронизированной сессии входа GitHub и языковой настройки в `chrome.storage.local`.
   - Host permissions:
     - `https://api.github.com/*` — прямые запросы к GitHub REST API.
     - `https://reposcope-5z6p.onrender.com/*` — синхронизация активной сессии входа GitHub с сайтом RepoScope; URL вкладок и имена просматриваемых репозиториев на этот хост не отправляются.
   - Remote code: No, I am not using remote code (все JS-модули, CSS, SVG и шрифты Manrope упакованы локально; строгий CSP `script-src 'self'`).
   - Data usage: отправка `owner/repo` активной вкладки GitHub в `api.github.com` по клику; без продажи данных, рекламы и фонового отслеживания.
   - Privacy policy URL: `https://reposcope-5z6p.onrender.com/privacy`.
5. В разделе Test instructions вставьте блок Reviewer notes из `stores/Listing.txt`.
6. Нажмите Submit for review.

### Чек-лист Chrome Web Store
- [ ] Загружен `downloads/RepoScope-extension.zip` (`0.3.0`, MV3, `minimum_chrome_version: "116"`, иконки 16–128 px).
- [ ] Отсутствует `browser_specific_settings`.
- [ ] Заполнены обоснования для `activeTab`, `storage`, обоих `host_permissions` и подтверждено отсутствие удалённого кода.
- [ ] Указан Privacy Policy URL `https://reposcope-5z6p.onrender.com/privacy`.
- [ ] Проверено вручную на `chrome://extensions` (Load unpacked): консоль всплывающего окна без ошибок.

---

## 4. Opera Add-ons

Портал разработчика: <https://addons.opera.com/developer/>

### Пошаговая публикация
1. Откройте Opera Add-ons Developer Dashboard → выберите RepoScope → Upload new version (или Upload для новой публикации).
2. Загрузите `stores/RepoScope-Opera.zip` (из `manifest.json` исключены `minimum_chrome_version` и `browser_specific_settings`, включены иконки 16, 32, 48, 64 и 128 px).
3. Заполните карточку текстами из `stores/Listing.txt` (RU и EN) и укажите Privacy Policy URL `https://reposcope-5z6p.onrender.com/privacy`.
4. Приложите Reviewer notes из `stores/Listing.txt` с обоснованием `activeTab`, `storage`, `host_permissions` и тестовыми ссылками.
5. Отправьте версию на модерацию (Submit for moderation).

### Ручная проверка пакета в Opera перед загрузкой
1. Распакуйте `stores/RepoScope-Opera.zip` во временную папку:
   ```bash
   mkdir -p /tmp/reposcope-opera && unzip -o stores/RepoScope-Opera.zip -d /tmp/reposcope-opera
   ```
2. Откройте `opera://extensions`, включите Developer mode и загрузите `/tmp/reposcope-opera` через Load unpacked.
3. Убедитесь, что в карточке нет кнопки Errors и отображается иконка RepoScope.
4. Проверьте 5 сценариев:
   - `https://github.com/vitejs/vite` → клик по значку → индикатор загрузки, итоговый балл `web-3`, бейдж уровня, метрики (звёзды, форки, CI), 7 критериев со шкалами прогресса и кнопка обновления.
   - `https://www.github.com/vitejs/vite/tree/main` → корректное определение `vitejs/vite`.
   - Переключение RU/EN и проверка вкладки Network в DevTools: при синхронизации сессии на `reposcope-5z6p.onrender.com` URL активной вкладки не передаётся.
   - `https://example.com` → клик по значку → подсказка без запросов к `api.github.com`.
   - Inspect popup → Console: нет ошибок CSP, `tabs.query`, `storage.local` и загрузки локальных шрифтов Manrope.
5. Удалите `/tmp/reposcope-opera` после проверки.

### Чек-лист Opera Add-ons
- [ ] Загружен `stores/RepoScope-Opera.zip` (версия `0.3.0`).
- [ ] В `manifest.json` отсутствуют `minimum_chrome_version` и `browser_specific_settings`.
- [ ] В архиве присутствуют `icon-16.png`, `icon-32.png`, `icon-48.png`, `icon-64.png`, `icon.png` (128×128).
- [ ] Указан Privacy Policy URL `https://reposcope-5z6p.onrender.com/privacy`.
- [ ] Пройдены все 5 сценариев проверки в `opera://extensions`, консоль DevTools без ошибок.
