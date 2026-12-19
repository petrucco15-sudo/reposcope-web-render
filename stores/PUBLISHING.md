# Публикация расширения RepoScope в каталогах браузеров

Руководство по сборке, проверке и публикации пакета расширения **RepoScope** (текущая версия в `extension/manifest.json`: **0.2.3**) для **Firefox Add-ons (AMO)**, **Chrome Web Store** и **Opera Add-ons**.

---

## 1. Подготовка и сборка пакетов

Все архивы собираются одной командой без внешних зависимостей (нужен только Python 3 из стандартной библиотеки):

```bash
python3 scripts/extension.py
```

Скрипт читает версию из `extension/manifest.json`, создаёт детерминированные ZIP-архивы (фиксированная дата метаданных и порядок файлов) и автоматически проверяет целостность, манифесты, CSP и состав ресурсов:

| Каталог | Архив для загрузки | Особенности манифеста |
| --- | --- | --- |
| **Chrome Web Store / Edge** | `downloads/RepoScope-extension.zip` | MV3, `minimum_chrome_version: "116"`, иконки 16–128 px, без `browser_specific_settings` |
| **Firefox Add-ons (AMO)** | `downloads/RepoScope-Firefox.zip` | MV3, без `minimum_chrome_version`, добавлен `browser_specific_settings.gecko` (`id`, `strict_min_version: "140.0"`, `data_collection_permissions`) |
| **Firefox AMO (исходники)** | `stores/RepoScope-Firefox-source-0.2.3.zip` | Полные исходники, `scripts/extension.py` и `README-BUILD.txt` для воспроизводимой сборки |
| **Opera Add-ons** | `stores/RepoScope-Opera.zip` | MV3, без `minimum_chrome_version` и `browser_specific_settings`, полный набор иконок 16/32/48/64/128 px |

Перед отправкой обязательно прогоните автотесты расширения и проверки архивов:

```bash
node --test tests/extension.test.mjs
```

### Общий чек-лист перед отправкой
- [ ] Версия в `extension/manifest.json` увеличена и совпадает со всеми собранными архивами.
- [ ] Команда `python3 scripts/extension.py` завершилась без ошибок (выведено 4 строки `OK — ...`).
- [ ] Тесты `node --test tests/extension.test.mjs` полностью зелёные.
- [ ] В `stores/` нет устаревших архивов `RepoScope-Firefox-source-*.zip` от прошлых версий.
- [ ] Описания, политика конфиденциальности и заметки для ревьюера в `stores/Listing.txt` соответствуют текущей версии.

---

## 2. Firefox Add-ons (AMO)

Портал разработчика: <https://addons.mozilla.org/developers/>

### Пошаговая публикация
1. Откройте **Developer Hub** → выберите существующее дополнение **RepoScope** (`reposcope@reposcope-5z6p.onrender.com`) → **Upload New Version** (или **Submit a New Add-on** при первой публикации).
2. Выберите канал распространения: **On this site** (публикация в каталоге AMO).
3. Загрузите основной пакет: **`downloads/RepoScope-Firefox.zip`**.
4. Дождитесь завершения автоматической валидации (`addons-linter`):
   - Убедитесь, что нет ошибок CSP, отсутствующих иконок или предупреждений по `manifest.json`.
   - При вопросе **«Do You Need to Submit Source Code?»** выберите **Yes** и загрузите **`stores/RepoScope-Firefox-source-0.2.3.zip`** (архив содержит `README-BUILD.txt`, `scripts/extension.py` и все исходные файлы без минификации; ревьюер может воспроизвести `downloads/RepoScope-Firefox.zip` байт-в-байт командой `python3 scripts/extension.py`).
5. В разделе **Data Collection / Permissions** подтвердите, что декларация совпадает с манифестом:
   - `browser_specific_settings.gecko.data_collection_permissions.required`: `["browsingActivity"]` (передаётся только `owner/repo` активной вкладки GitHub в `https://api.github.com` по клику пользователя).
6. Заполните **Release Notes** (что нового в 0.2.3: строка быстрых метрик, скелет-загрузчик, кнопка обновления, шкалы прогресса критериев, поддержка `www.github.com`) и вставьте блок **Reviewer notes** из `stores/Listing.txt` в поле **Notes to Reviewer**.
7. Проверьте совместимость: **Firefox Desktop 140.0+**.
8. Нажмите **Submit Version**.

### Чек-лист AMO
- [ ] Загружен `downloads/RepoScope-Firefox.zip` (версия `0.2.3`, без `minimum_chrome_version`).
- [ ] Приложен архив исходников `stores/RepoScope-Firefox-source-0.2.3.zip`.
- [ ] Проверена локальная воспроизводимость из исходников (`README-BUILD.txt` → `python3 scripts/extension.py` → идентичный SHA-256).
- [ ] В `browser_specific_settings.gecko` указан ID `reposcope@reposcope-5z6p.onrender.com`, `strict_min_version: "140.0"` и `data_collection_permissions`.
- [ ] В Notes to Reviewer добавлены тестовые URL (`https://github.com/vitejs/vite`, `https://www.github.com/vitejs/vite/tree/main`, не-GitHub страница).

---

## 3. Chrome Web Store

Панель разработчика: <https://chrome.google.com/webstore/devconsole>

### Пошаговая публикация
1. Откройте **Chrome Web Store Developer Dashboard** → выберите элемент **RepoScope** → вкладка **Package** → **Upload new package**.
2. Загрузите **`downloads/RepoScope-extension.zip`**.
3. На вкладке **Store Listing**:
   - Скопируйте краткое и полное описание из `stores/Listing.txt` (для русской и английской локалей).
   - Проверьте иконку магазина (128×128, `extension/icon.png`), скриншоты всплывающего окна (1280×800 или 640×400) и ссылку на домашнюю страницу `https://reposcope-5z6p.onrender.com/#extension`.
4. На вкладке **Privacy Practices** заполните обоснования:
   - **Single purpose**: оценка публичного репозитория GitHub (Health Score, быстрые метрики, тесты и статус GitHub Actions) во всплывающем окне по нажатию на значок.
   - **`activeTab`**: используется исключительно при нажатии на значок для чтения URL активной вкладки и извлечения пары `owner/repo` на домене `github.com` / `www.github.com`.
   - **Host permission (`https://api.github.com/*`)**: прямые запросы к публичному GitHub REST API без учётных данных (`credentials: "omit"`).
   - **Remote code**: **No, I am not using remote code** (все JS-модули, CSS, SVG и шрифты Manrope упакованы локально; строгий CSP `script-src 'self'`).
   - **Data usage**: укажите минимальное использование URL активной вкладки GitHub в момент клика для запроса к GitHub API; подтвердите отсутствие продажи данных, рекламы и фонового отслеживания.
   - Укажите URL политики конфиденциальности (или скопируйте блок «Конфиденциальность» из `stores/Listing.txt`).
5. В разделе **Test instructions** вставьте блок **Reviewer notes** из `stores/Listing.txt`.
6. Нажмите **Submit for review**.

### Чек-лист Chrome Web Store
- [ ] Загружен `downloads/RepoScope-extension.zip` (MV3, `minimum_chrome_version: "116"`, иконки 16–128 px).
- [ ] Отсутствует ключ `browser_specific_settings` (чтобы не было предупреждений Chrome).
- [ ] Заполнены обоснования для `activeTab`, `host_permissions` и подтверждено отсутствие удалённого кода.
- [ ] Вручную проверено в Chrome (`chrome://extensions` → Режим разработчика → Загрузить распакованное расширение): нет ошибок в Service Worker / консоли всплывающего окна.

---

## 4. Opera Add-ons

Портал разработчика: <https://addons.opera.com/developer/>

### Пошаговая публикация
1. Откройте **Opera Add-ons Developer Dashboard** → выберите **RepoScope** → **Upload new version** (или **Upload** для новой публикации).
2. Загрузите **`stores/RepoScope-Opera.zip`**.
   - Архив собран специально для Opera Add-ons: из `manifest.json` удалены `minimum_chrome_version` и `browser_specific_settings`, присутствуют иконки всех размеров (`16`, `32`, `48`, `64`, `128`).
3. Заполните карточку расширения текстами из `stores/Listing.txt` (русская и английская версии, политика конфиденциальности).
4. Приложите заметки для модератора (**Reviewer notes** из `stores/Listing.txt`) с тестовыми ссылками на публичный репозиторий GitHub и не-GitHub страницу.
5. Отправьте версию на модерацию (**Submit for moderation**).

### Ручная проверка пакета в Opera перед загрузкой
Перед отправкой в каталог обязательно проверьте распакованный `stores/RepoScope-Opera.zip` в настольной Opera:
1. Распакуйте `stores/RepoScope-Opera.zip` во временную папку:
   ```bash
   mkdir -p /tmp/reposcope-opera && unzip -o stores/RepoScope-Opera.zip -d /tmp/reposcope-opera
   ```
2. Откройте в Opera страницу **`opera://extensions`** и включите **Режим разработчика** (Developer mode).
3. Нажмите **Загрузить распакованное расширение** (Load unpacked) и выберите `/tmp/reposcope-opera`.
4. Убедитесь, что в карточке расширения на `opera://extensions` нет кнопки **Ошибки** (Errors) и корректно отображается иконка RepoScope.
5. Закрепите значок RepoScope на панели инструментов и проверьте 4 сценария:
   - Откройте `https://github.com/vitejs/vite` → нажмите на значок → проверьте скелет-загрузчик, итоговый балл, бейдж уровня, быстрые метрики (звёзды / форки / CI), 7 критериев со шкалами прогресса и кнопку обновления в шапке.
   - Откройте `https://www.github.com/vitejs/vite/tree/main` → убедитесь, что репозиторий определяется корректно.
   - Откройте страницу вне GitHub (например, `https://example.com`) → нажмите на значок → должна показаться подсказка без сетевых запросов.
   - Нажмите правой кнопкой мыши по всплывающему окну → **Проверить элемент (Inspect)** → вкладка **Console**: убедитесь, что нет ошибок CSP, ошибок `tabs.query` или сбоев загрузки локальных шрифтов Manrope.
6. Удалите тестовую папку `/tmp/reposcope-opera` после проверки.

### Чек-лист Opera Add-ons
- [ ] Загружен `stores/RepoScope-Opera.zip` (версия `0.2.3`).
- [ ] В `manifest.json` отсутствуют `minimum_chrome_version` и `browser_specific_settings`.
- [ ] В архиве есть иконки `icon-16.png`, `icon-32.png`, `icon-48.png`, `icon-64.png`, `icon.png` (128×128).
- [ ] Пройдены все 4 сценария ручной проверки в `opera://extensions`, консоль DevTools чиста.
