const i18n_STORAGE_KEY = "reposcope_lang";
const i18n_boundToggles = new WeakSet();

const i18n_DICT = {
  ru: {
    // Navigation & Masthead
    "nav.skip": "Перейти к содержимому",
    "nav.brandAria": "RepoScope, главная",
    "nav.sectionsAria": "Разделы сайта",
    "nav.home": "Главная",
    "nav.about": "О проекте",
    "nav.analyzer": "Анализатор",
    "nav.extension": "Расширение",
    "nav.privacy": "Конфиденциальность",
    "nav.download": "Скачать",
    "nav.downloadApp": "Скачать приложение",
    "nav.downloadAppSuffix": " приложение",
    "header.githubSignIn": "Войти в GitHub",
    "header.themeToggle": "Переключить тему",
    "header.langToEn": "Switch to English",
    "header.langToRu": "Переключить на русский",

    // Page titles
    "title.home": "RepoScope — диагностика репозиториев GitHub",
    "title.analyzer": "Анализатор репозиториев GitHub — RepoScope",

    // Home hero & sample report
    "home.metaAria": "Сводка возможностей",
    "home.metaCapabilities": "CI · Тесты · Bus factor · ИИ-агенты",
    "home.heading": "Проверка репозиториев GitHub до добавления в проект",
    "home.lead": "Активность коммитов, запуски GitHub Actions, инженерные сигналы, bus factor, участие ИИ и разбор кода по ссылке или owner/repo",
    "home.leadPrefix": "Активность коммитов, запуски GitHub Actions, инженерные сигналы, bus factor, участие ИИ и разбор кода по ссылке или ",
    "home.openAnalyzer": "Открыть анализатор",
    "home.viewReport": "Смотреть отчёт",
    "sample.checkNow": "Проверить сейчас",
    "sample.scoreOutOf": "95 из 100 баллов",
    "sample.explainFormula": "Разбор формулы",
    "sample.days7": "7 дн",
    "sample.days21": "21 дн",
    "sample.otherLangs": "Другие",
    "sample.periodAria": "Период графика",
    "sample.commitsByDayAria": "Коммиты по дням",
    "sample.commitsSelectedDayAria": "Коммиты за выбранный день",

    // Home sections
    "projects.heading": "Проверить на примере",
    "projects.reactSub": "facebook/react · Библиотека интерфейсов",
    "projects.viteSub": "vitejs/vite · Сборщик веб-проектов",
    "projects.rustSub": "rust-lang/rust · Язык программирования",
    "about.heading": "Зачем нужен RepoScope",
    "about.tableMetric": "Показатель",
    "about.tableStars": "Звёзды",
    "about.tableLastRelease": "Последний релиз",
    "about.tableLicense": "Лицензия",
    "reading.heading": "Жёсткая оценка по методике web-3",
    "faq.heading": "Частые вопросы",
    "downloads.heading": "Приложение для компьютера",
    "downloads.guideSummary": "Как установить приложение",
    "extension.heading": "Расширение для браузера",
    "extension.chromeInstall": "Установка в Chrome и Edge",
    "extension.firefoxInstall": "Временная установка в Firefox",
    "footer.credit": "RepoScope · Данные из GitHub REST API",
    "footer.backToTop": "Наверх ↑",

    // Analyzer workspace & auth
    "analyzer.heading": "Анализатор репозиториев GitHub",
    "analyzer.lead": "Вставьте ссылку на проект, owner/repo или логин автора — покажем Health Score, активность, CI, стек и разбор кода",
    "analyzer.inputLabel": "Ссылка на GitHub, owner/repo или имя профиля",
    "analyzer.inputPlaceholder": "Ссылка, owner/repo или логин",
    "analyzer.searchKbdTitle": "Нажмите / для быстрого поиска",
    "analyzer.run": "Анализировать",
    "analyzer.privateMode": "Приватный репозиторий",
    "analyzer.pickLabel": "Репозитории профиля",
    "analyzer.pickOpen": "Открыть",
    "analyzer.moreRepos": "Загрузить ещё",

    "auth.quotaGuest": "Без входа действует лимит вашего IP",
    "auth.syncBadge": "Синхронизировано · Web · Desktop · Расширение",
    "auth.signIn": "Войти через GitHub",
    "auth.signOut": "Выйти",
    "auth.syncCodeBtn": "Код для приложения",
    "auth.syncCodeTitle": "Получить одноразовый код для приложения или расширения",
    "auth.syncCodeCopy": "Копировать код",
    "auth.syncCodeHint": "Действует 5 минут — вставьте в приложении или расширении, если вход не подхватился автоматически",
    "auth.myPrivateRepos": "Мои приватные репозитории",
    "auth.selectProjects": "Выбрать проекты на GitHub ↗",
    "auth.reloadProjects": "Обновить список",
    "auth.privateNotice": "Приватный режим: сервер RepoScope читает только выбранные вами проекты от вашего имени. Отчёт остаётся на этой вкладке, не попадает в историю и не отправляется в ИИ.",
    "auth.unavailable": "Вход через GitHub недоступен. Откройте онлайн-версию RepoScope или обновите страницу.",

    // Personal AI keys & limits
    "connections.summary": "Личные ключи и лимиты",
    "connections.openRouterSignIn": "Войти через OpenRouter",
    "connections.checkLimits": "Проверить лимит",
    "connections.connect": "Подключить",
    "connections.refreshModels": "Обновить модели",
    "connections.cfAccountPlaceholder": "Account ID (32 символа hex)",
    "connections.cfTokenPlaceholder": "Токен Workers AI",
    "connections.clodexPlaceholder": "Ключ группы FREE",

    // Report sections
    "report.commits": "Коммиты",
    "report.signals": "Инженерные сигналы",
    "report.contributors": "Участники",
    "report.contributorsAll": "Все на GitHub ↗",
    "report.contributorsToggle": "Показать всех участников",
    "report.aiAgentsTitle": "ИИ в истории разработки",
    "report.aiBadge": "Разработка с участием ИИ",
    "report.health": "Оценка проекта",
    "report.healthTitle": "Health Score",
    "report.languages": "Языки",
    "report.releases": "Релизы",
    "report.latestReleases": "Последние релизы",
    "report.readme": "README",
    "report.scoreSummary": "{score} из {max} баллов",
    "report.repoChecked": "Проверен репозиторий {repo}",

    // Criteria builder
    "criteria.heading": "Конструктор критериев",
    "criteria.summary": "Настроить критерии и веса",
    "criteria.presetLabel": "Пресет оценки",
    "criteria.reset": "Сбросить",
    "criteria.baseWeights": "Веса базовых критериев",
    "criteria.extras": "Дополнительные критерии",
    "criteria.custom": "Свои критерии",
    "criteria.ruleTypeAria": "Тип проверки",
    "criteria.ruleValueAria": "Значение или шаблон",
    "criteria.ruleNamePlaceholder": "Название (необязательно)",
    "criteria.ruleNameAria": "Название критерия",
    "criteria.ruleWeightAria": "Вес критерия",
    "criteria.addButton": "Добавить критерий",

    // AI Code Review dialog
    "ai.open": "Разбор кода с ИИ",
    "ai.title": "Разбор кода с ИИ",
    "ai.shortTitle": "Разбор с ИИ",
    "ai.close": "Закрыть",
    "ai.closeAria": "Закрыть окно разбора",
    "ai.checking": "Проверяем подключение…",
    "ai.modelLabel": "Модель и задача",
    "ai.dataNotice": "Модели передаются вопрос, метрики и начало публичного README",
    "ai.questionLabel": "Вопрос о проекте",
    "ai.questionPlaceholder": "Спросите об архитектуре, ошибках или оставьте пустым для обзора",
    "ai.accessCodeLabel": "Код доступа к ИИ",
    "ai.run": "Разобрать код",
    "ai.stop": "Остановить",
    "ai.result": "Результат",
    "ai.copyMd": "Копировать Markdown",
    "ai.saveMd": "Скачать .md",
    "ai.quickPromptsAria": "Быстрые вопросы",
    "ai.chipArch": "Архитектура",
    "ai.chipRisks": "Ошибки и риски",
    "ai.chipSecurity": "Безопасность",
    "ai.chipStart": "С чего начать",

    // AI Chat dock & sidebar
    "chat.open": "Чат с ИИ",
    "chat.title": "Чат с ИИ",
    "chat.closeAria": "Свернуть чат",
    "chat.modelAria": "Модель чата",
    "chat.clear": "Очистить",
    "chat.hint": "Задайте вопрос о коде. Модель получает фрагменты до 12 публичных файлов и до двух последних пар сообщений.",
    "chat.start": "Выбрать репозиторий",
    "chat.promptsAria": "Примеры вопросов",
    "chat.logAria": "Переписка",
    "chat.questionPlaceholder": "Спросите о коде",
    "chat.questionAria": "Вопрос о коде",
    "chat.sendAria": "Отправить",
    "chat.stopAria": "Остановить ответ",
    "chat.chipStart": "С чего начать",
    "chat.chipMain": "Главный модуль",
    "chat.chipRisks": "Слабые места",

    // History, Compare & Privacy
    "history.heading": "История",
    "history.historyAndCompare": "История и сравнение",
    "history.compare": "Сравнение",
    "history.searchPlaceholder": "Поиск по истории…",
    "history.clear": "Очистить историю",
    "privacy.heading": "Конфиденциальность",

    // Common & parameterized
    "common.loading": "Загрузка…",
    "common.error": "Ошибка: {message}",
    "common.noData": "Нет данных",
    "common.itemsCount": "Найдено: {count}",
  },

  en: {
    // Navigation & Masthead
    "nav.skip": "Skip to content",
    "nav.brandAria": "RepoScope, home",
    "nav.sectionsAria": "Site sections",
    "nav.home": "Home",
    "nav.about": "About",
    "nav.analyzer": "Analyzer",
    "nav.extension": "Extension",
    "nav.privacy": "Privacy",
    "nav.download": "Download",
    "nav.downloadApp": "Download App",
    "nav.downloadAppSuffix": " App",
    "header.githubSignIn": "Sign in with GitHub",
    "header.themeToggle": "Toggle theme",
    "header.langToEn": "Switch to English",
    "header.langToRu": "Переключить на русский",

    // Page titles
    "title.home": "RepoScope — GitHub Repository Diagnostics",
    "title.analyzer": "GitHub Repository Analyzer — RepoScope",

    // Home hero & sample report
    "home.metaAria": "Feature summary",
    "home.metaCapabilities": "CI · Tests · Bus factor · AI agents",
    "home.heading": "Check GitHub repositories before adding them to your project",
    "home.lead": "Commit activity, GitHub Actions runs, engineering signals, bus factor, AI involvement, and code review by URL or owner/repo",
    "home.leadPrefix": "Commit activity, GitHub Actions runs, engineering signals, bus factor, AI involvement, and code review by URL or ",
    "home.openAnalyzer": "Open Analyzer",
    "home.viewReport": "View Report",
    "sample.checkNow": "Check now",
    "sample.scoreOutOf": "95 out of 100 points",
    "sample.explainFormula": "Score breakdown",
    "sample.days7": "7d",
    "sample.days21": "21d",
    "sample.otherLangs": "Other",
    "sample.periodAria": "Chart period",
    "sample.commitsByDayAria": "Commits per day",
    "sample.commitsSelectedDayAria": "Commits for selected day",

    // Home sections
    "projects.heading": "Try an Example",
    "projects.reactSub": "facebook/react · UI library",
    "projects.viteSub": "vitejs/vite · Web build tool",
    "projects.rustSub": "rust-lang/rust · Programming language",
    "about.heading": "Why RepoScope",
    "about.tableMetric": "Metric",
    "about.tableStars": "Stars",
    "about.tableLastRelease": "Latest Release",
    "about.tableLicense": "License",
    "reading.heading": "Strict web-3 scoring",
    "faq.heading": "Common questions",
    "downloads.heading": "Desktop App",
    "downloads.guideSummary": "How to install the app",
    "extension.heading": "Browser Extension",
    "extension.chromeInstall": "Install in Chrome and Edge",
    "extension.firefoxInstall": "Temporary install in Firefox",
    "footer.credit": "RepoScope · GitHub REST API data",
    "footer.backToTop": "Back to top ↑",

    // Analyzer workspace & auth
    "analyzer.heading": "GitHub Repository Analyzer",
    "analyzer.lead": "Paste a repository URL, owner/repo, or username for Health Score, activity, CI, stack, and code review",
    "analyzer.inputLabel": "GitHub URL, owner/repo, or username",
    "analyzer.inputPlaceholder": "URL, owner/repo, or username",
    "analyzer.searchKbdTitle": "Press / for quick search",
    "analyzer.run": "Analyze",
    "analyzer.privateMode": "Private repository",
    "analyzer.pickLabel": "Profile repositories",
    "analyzer.pickOpen": "Open",
    "analyzer.moreRepos": "Load more",

    "auth.quotaGuest": "Signed-out requests use your IP rate limit",
    "auth.syncBadge": "Synced · Web · Desktop · Extension",
    "auth.signIn": "Sign in with GitHub",
    "auth.signOut": "Sign out",
    "auth.syncCodeBtn": "App sync code",
    "auth.syncCodeTitle": "Get a one-time code for the desktop app or browser extension",
    "auth.syncCodeCopy": "Copy code",
    "auth.syncCodeHint": "Valid for 5 minutes — paste into the app or extension if sign-in didn't sync automatically",
    "auth.myPrivateRepos": "My private repositories",
    "auth.selectProjects": "Select projects on GitHub ↗",
    "auth.reloadProjects": "Refresh list",
    "auth.privateNotice": "Private mode: RepoScope reads only repositories you authorize. Reports stay in this tab, are excluded from history, and are not sent to AI.",
    "auth.unavailable": "GitHub sign-in is unavailable. Open the online version of RepoScope or reload the page.",

    // Personal AI keys & limits
    "connections.summary": "Personal API Keys & Limits",
    "connections.openRouterSignIn": "Sign in with OpenRouter",
    "connections.checkLimits": "Check limit",
    "connections.connect": "Connect",
    "connections.refreshModels": "Refresh models",
    "connections.cfAccountPlaceholder": "Account ID (32 hex chars)",
    "connections.cfTokenPlaceholder": "Workers AI Token",
    "connections.clodexPlaceholder": "FREE group API key",

    // Report sections
    "report.commits": "Commits",
    "report.signals": "Engineering Signals",
    "report.contributors": "Contributors",
    "report.contributorsAll": "All on GitHub ↗",
    "report.contributorsToggle": "Show all contributors",
    "report.aiAgentsTitle": "AI in Development History",
    "report.aiBadge": "AI-assisted development",
    "report.health": "Health Score",
    "report.healthTitle": "Health Score",
    "report.languages": "Languages",
    "report.releases": "Releases",
    "report.latestReleases": "Latest Releases",
    "report.readme": "README",
    "report.scoreSummary": "{score} of {max} points",
    "report.repoChecked": "Checked repository {repo}",

    // Criteria builder
    "criteria.heading": "Scoring Criteria",
    "criteria.summary": "Configure criteria and weights",
    "criteria.presetLabel": "Scoring Preset",
    "criteria.reset": "Reset",
    "criteria.baseWeights": "Base Criteria Weights",
    "criteria.extras": "Extra Criteria",
    "criteria.custom": "Custom Criteria",
    "criteria.ruleTypeAria": "Rule type",
    "criteria.ruleValueAria": "Value or pattern",
    "criteria.ruleNamePlaceholder": "Name (optional)",
    "criteria.ruleNameAria": "Criterion name",
    "criteria.ruleWeightAria": "Criterion weight",
    "criteria.addButton": "Add Criterion",

    // AI Code Review dialog
    "ai.open": "AI Code Review",
    "ai.title": "AI Code Review",
    "ai.shortTitle": "AI Code Review",
    "ai.close": "Close",
    "ai.closeAria": "Close review dialog",
    "ai.checking": "Checking connection…",
    "ai.modelLabel": "Model and task",
    "ai.dataNotice": "Sends your question, repository metrics, and the start of the public README to the model",
    "ai.questionLabel": "Question about the project",
    "ai.questionPlaceholder": "Ask about architecture or bugs, or leave blank for an overview",
    "ai.accessCodeLabel": "AI access code",
    "ai.run": "Review Code",
    "ai.stop": "Stop",
    "ai.result": "Result",
    "ai.copyMd": "Copy Markdown",
    "ai.saveMd": "Download .md",
    "ai.quickPromptsAria": "Quick prompts",
    "ai.chipArch": "Architecture",
    "ai.chipRisks": "Errors & Risks",
    "ai.chipSecurity": "Security",
    "ai.chipStart": "Where to start",

    // AI Chat dock & sidebar
    "chat.open": "AI Chat",
    "chat.title": "AI Chat",
    "chat.closeAria": "Minimize chat",
    "chat.modelAria": "Chat model",
    "chat.clear": "Clear",
    "chat.hint": "Ask about the code. Sends snippets from up to 12 public files and the last 2 message pairs.",
    "chat.start": "Select repository",
    "chat.promptsAria": "Sample questions",
    "chat.logAria": "Conversation",
    "chat.questionPlaceholder": "Ask about the code",
    "chat.questionAria": "Question about the code",
    "chat.sendAria": "Send",
    "chat.stopAria": "Stop response",
    "chat.chipStart": "Where to start",
    "chat.chipMain": "Main module",
    "chat.chipRisks": "Weak spots",

    // History, Compare & Privacy
    "history.heading": "History",
    "history.historyAndCompare": "History & Compare",
    "history.compare": "Compare",
    "history.searchPlaceholder": "Search history…",
    "history.clear": "Clear history",
    "privacy.heading": "Privacy",

    // Common & parameterized
    "common.loading": "Loading…",
    "common.error": "Error: {message}",
    "common.noData": "No data",
    "common.itemsCount": "Found: {count}",
  },
};

const i18n_TITLE_MAP = {
  "RepoScope — диагностика репозиториев GitHub": "title.home",
  "Анализатор репозиториев GitHub — RepoScope": "title.analyzer",
};

const i18n_ID_MAP = {
  // Masthead
  "header-github-label": { key: "header.githubSignIn", onlyIfRuMatches: ["Войти в GitHub"] },

  // Shared hero / page headings
  "heading": {
    ruMap: {
      "Проверка репозиториев GitHub до добавления в проект": "home.heading",
      "Анализатор репозиториев GitHub": "analyzer.heading",
    },
    fallback: "analyzer.heading",
  },

  // Home sections
  "explain": { key: "sample.explainFormula" },
  "projects-title": { key: "projects.heading" },
  "about-title": { key: "about.heading" },
  "reading-title": { key: "reading.heading" },
  "more-title": { key: "faq.heading" },
  "download-title": { key: "downloads.heading" },
  "ext-title": { key: "extension.heading" },

  // Analyzer form & auth
  "account-sync-badge": { key: "auth.syncBadge" },
  "github-quota": { key: "auth.quotaGuest", onlyIfRuMatches: ["Без входа действует лимит вашего IP"] },
  "public-login": { key: "auth.signIn" },
  "sync-code-btn": { key: "auth.syncCodeBtn", titleKey: "auth.syncCodeTitle" },
  "public-logout": { key: "auth.signOut" },
  "sync-code-copy": { key: "auth.syncCodeCopy" },
  "sync-code-hint": { key: "auth.syncCodeHint" },
  "repository": { placeholderKey: "analyzer.inputPlaceholder" },
  "sign-in": { key: "auth.signIn" },
  "sign-out": { key: "auth.signOut" },
  "install": { key: "auth.selectProjects" },
  "reload-projects": { key: "auth.reloadProjects" },
  "auth-unavailable": { key: "auth.unavailable" },
  "run": { key: "analyzer.run" },
  "pick-label": { key: "analyzer.pickLabel" },
  "pick-repo": { key: "analyzer.pickOpen" },
  "more-repos": { key: "analyzer.moreRepos" },
  "connections-summary": { key: "connections.summary" },
  "refresh-models": { key: "connections.refreshModels" },

  // Report headings & controls
  "commits-heading": { key: "report.commits" },
  "signals-heading": { key: "report.signals" },
  "contributors-heading": { key: "report.contributors" },
  "contributors-all": { key: "report.contributorsAll" },
  "contributors-toggle": { key: "report.contributorsToggle" },
  "health-heading": {
    ruMap: {
      "Оценка проекта": "report.health",
      "Health Score": "report.healthTitle",
    },
    fallback: "report.health",
  },
  "languages-heading": { key: "report.languages" },
  "releases-heading": {
    ruMap: {
      "Релизы": "report.releases",
      "Последние релизы": "report.latestReleases",
    },
    fallback: "report.latestReleases",
  },
  "criteria-heading": { key: "criteria.heading" },
  "criteria-reset": { key: "criteria.reset" },
  "crit-rule-type": { ariaKey: "criteria.ruleTypeAria" },
  "crit-rule-value": { ariaKey: "criteria.ruleValueAria" },
  "crit-rule-name": { placeholderKey: "criteria.ruleNamePlaceholder", ariaKey: "criteria.ruleNameAria" },
  "crit-rule-weight": { ariaKey: "criteria.ruleWeightAria" },

  // History, compare, privacy headings
  "history-heading": {
    ruMap: {
      "История": "history.heading",
      "История и сравнение": "history.historyAndCompare",
    },
    fallback: "history.heading",
  },
  "compare-heading": { key: "history.compare" },
  "privacy-heading": { key: "privacy.heading" },

  // AI review dialog
  "ai-open": { key: "ai.open" },
  "ai-title": { key: "ai.title" },
  "ai-close": { key: "ai.close", ariaKey: "ai.closeAria" },
  "ai-status": { key: "ai.checking", onlyIfRuMatches: ["Проверяем подключение…"] },
  "ai-data": { key: "ai.dataNotice" },
  "ai-prompts": { ariaKey: "ai.quickPromptsAria" },
  "question": { placeholderKey: "ai.questionPlaceholder" },
  "access-label": { key: "ai.accessCodeLabel" },
  "ai-run": { key: "ai.run" },
  "ai-stop": { key: "ai.stop" },
  "copy-md": { key: "ai.copyMd" },
  "save-md": { key: "ai.saveMd" },

  // AI Chat
  "chat-open": { key: "chat.open" },
  "chat-title": { key: "chat.title" },
  "chat-close": { ariaKey: "chat.closeAria", titleKey: "chat.closeAria" },
  "chat-model": { ariaKey: "chat.modelAria" },
  "chat-clear": { key: "chat.clear" },
  "chat-hint": { key: "chat.hint" },
  "chat-start": { key: "chat.start" },
  "chat-prompts": { ariaKey: "chat.promptsAria" },
  "chat-log": { ariaKey: "chat.logAria" },
  "chat-question": { placeholderKey: "chat.questionPlaceholder", ariaKey: "chat.questionAria" },
  "chat-send": { ariaKey: "chat.sendAria", titleKey: "chat.sendAria" },
  "chat-stop": { ariaKey: "chat.stopAria", titleKey: "chat.stopAria" },
};

const i18n_SELECTOR_MAP = [
  // Masthead
  [".masthead > a.sr", { key: "nav.skip" }],
  [".masthead a.brand", { ariaKey: "nav.brandAria" }],
  [".masthead nav", { ariaKey: "nav.sectionsAria" }],
  ['.masthead nav a[href="/"]', { key: "nav.home" }],
  ['.masthead nav a[href="/#about"]', { key: "nav.about" }],
  ['.masthead nav a[href="/analyzer"]', { key: "nav.analyzer" }],
  ['.masthead nav a[href="/#extension"]', { key: "nav.extension" }],
  ['.masthead nav a[href="/privacy"], .masthead nav a[href="#privacy"]', { key: "nav.privacy" }],
  [".masthead-actions a.get", { key: "nav.download" }],
  [".masthead-actions a.get > span", { key: "nav.downloadAppSuffix" }],

  // Home hero & preview
  [".intro-meta", { ariaKey: "home.metaAria" }],
  [".intro-meta span", { ruMap: { "CI · Тесты · Bus factor · ИИ-агенты": "home.metaCapabilities" } }],
  [".intro-copy .lead", { key: "home.leadPrefix" }],
  [".hero-actions a.open-tool", { key: "home.openAnalyzer" }],
  [".hero-actions a.hero-secondary", { key: "home.viewReport" }],
  [".sample-head a.refresh", { key: "sample.checkNow" }],
  [".rating-copy p", { ruMap: { "95 из 100 баллов": "sample.scoreOutOf" } }],
  [".activity .chart-top h3", { key: "report.commits" }],
  [".activity .period", { ariaKey: "sample.periodAria" }],
  ['.activity .period button[data-days="7"]', { key: "sample.days7" }],
  ['.activity .period button[data-days="21"]', { key: "sample.days21" }],
  [".activity .plot svg", { ariaKey: "sample.commitsByDayAria" }],
  ['.activity .plot input[type="range"]', { ariaKey: "sample.commitsSelectedDayAria" }],
  [".stack h3", { key: "report.languages" }],
  [".stack li", { ruMap: { "Другие": "sample.otherLangs" } }],

  // Projects, about, downloads, extension, footer
  ['.project-links a[data-repo="facebook/react"] small', { key: "projects.reactSub" }],
  ['.project-links a[data-repo="vitejs/vite"] small', { key: "projects.viteSub" }],
  ['.project-links a[data-repo="rust-lang/rust"] small', { key: "projects.rustSub" }],
  [".comparison th", {
    ruMap: {
      "Показатель": "about.tableMetric",
      "Звёзды": "about.tableStars",
      "Последний релиз": "about.tableLastRelease",
      "Лицензия": "about.tableLicense",
    },
  }],
  ["#downloads .guide summary", { key: "downloads.guideSummary" }],
  ["#extension details.instructions summary", {
    ruMap: {
      "Установка в Chrome и Edge": "extension.chromeInstall",
      "Временная установка в Firefox": "extension.firefoxInstall",
    },
  }],
  ["footer.footer > span", { key: "footer.credit" }],
  ['footer.footer > a[href="#top"]', { key: "footer.backToTop" }],

  // Analyzer controls & report sub-labels
  [".private-toggle", { key: "analyzer.privateMode" }],
  ['label[for="repository"]', { key: "analyzer.inputLabel" }],
  [".search-kbd", { titleKey: "analyzer.searchKbdTitle" }],
  ['label[for="my-projects"]', { key: "auth.myPrivateRepos" }],
  ["#account > p", {
    ruMap: {
      "Приватный режим: сервер RepoScope читает только выбранные вами проекты от вашего имени. Отчёт остаётся на этой вкладке, не попадает в историю и не отправляется в ИИ.": "auth.privateNotice",
    },
  }],
  ['#connections form[data-provider="OpenRouter"] button:not([data-limits])', { key: "connections.openRouterSignIn" }],
  ["#connections button[data-limits]", { key: "connections.checkLimits" }],
  ['#connections form[data-provider="Cloudflare"] button, #connections form[data-provider="CLODEX"] button', { key: "connections.connect" }],
  ["#connections input[data-account]", { placeholderKey: "connections.cfAccountPlaceholder" }],
  ['#connections form[data-provider="Cloudflare"] input[data-token]', { placeholderKey: "connections.cfTokenPlaceholder" }],
  ['#connections form[data-provider="CLODEX"] input[data-token]', { placeholderKey: "connections.clodexPlaceholder" }],
  ["#ai-agents .ai-agents-title", { key: "report.aiAgentsTitle" }],
  ["#ai-mention .ai-badge", { key: "report.aiBadge" }],
  ["#criteria-panel > summary", { key: "criteria.summary" }],
  ["#criteria-panel .criteria-label", {
    ruMap: {
      "Пресет оценки": "criteria.presetLabel",
      "Веса базовых критериев": "criteria.baseWeights",
      "Дополнительные критерии": "criteria.extras",
      "Свои критерии": "criteria.custom",
    },
  }],
  ['#criteria-custom-form button[type="submit"]', { key: "criteria.addButton" }],
  ['#ai-form label[for="ai-model"]', { key: "ai.modelLabel" }],
  ['#ai-form label[for="question"]', { key: "ai.questionLabel" }],
  ["#ai-prompts .chat-chip", {
    ruMap: {
      "Архитектура": "ai.chipArch",
      "Ошибки и риски": "ai.chipRisks",
      "Безопасность": "ai.chipSecurity",
      "С чего начать": "ai.chipStart",
    },
  }],
  ["#review-output .review-tools strong", { key: "ai.result" }],
  ["#chat-prompts .chat-chip", {
    ruMap: {
      "С чего начать": "chat.chipStart",
      "Главный модуль": "chat.chipMain",
      "Слабые места": "chat.chipRisks",
    },
  }],
];

function i18n_normalizeLang(lang) {
  return typeof lang === "string" && lang.trim().toLowerCase() === "en" ? "en" : "ru";
}

function i18n_hasKey(key, lang) {
  return Boolean(key && Object.prototype.hasOwnProperty.call(i18n_DICT[lang], key));
}

function i18n_getData(el, prop) {
  if (el?.dataset && Object.prototype.hasOwnProperty.call(el.dataset, prop)) {
    return el.dataset[prop];
  }
  return undefined;
}

function i18n_setData(el, prop, value) {
  if (!el) return;
  if (!el.dataset) el.dataset = {};
  el.dataset[prop] = value;
}

function i18n_getAttr(el, name) {
  if (!el) return null;
  if (typeof el.getAttribute === "function") return el.getAttribute(name);
  return el[name] ?? null;
}

function i18n_setAttr(el, name, value) {
  if (!el) return;
  if (typeof el.setAttribute === "function") {
    el.setAttribute(name, value);
  } else {
    el[name] = value;
  }
}

function i18n_findById(root, id) {
  if (!root) return null;
  if (typeof root.getElementById === "function") {
    const el = root.getElementById(id);
    if (el) return el;
  }
  if (typeof root.querySelector === "function") {
    try {
      return root.querySelector("#" + id);
    } catch {
      return null;
    }
  }
  return null;
}

function i18n_queryAll(root, selector) {
  if (!root || typeof root.querySelectorAll !== "function") return [];
  try {
    return Array.from(root.querySelectorAll(selector));
  } catch {
    return [];
  }
}

function i18n_resolveTextTarget(el) {
  if (!el) return null;
  const nodes = el.childNodes ? Array.from(el.childNodes) : [];
  const hasElementChild = nodes.some(n => n && n.nodeType === 1);
  if (!hasElementChild) {
    return { kind: "element", el, owner: el };
  }
  const textNode = nodes.find(n => n && n.nodeType === 3 && typeof n.nodeValue === "string" && n.nodeValue.trim().length > 0);
  if (textNode) {
    return { kind: "textNode", node: textNode, owner: el };
  }
  const span = nodes.find(n => (
    n &&
    n.nodeType === 1 &&
    String(n.tagName || "").toUpperCase() === "SPAN" &&
    !(n.childNodes && Array.from(n.childNodes).some(c => c && c.nodeType === 1))
  ));
  if (span) {
    return { kind: "element", el: span, owner: span };
  }
  return null;
}

function i18n_readTargetText(target) {
  return target.kind === "textNode"
    ? String(target.node.nodeValue ?? "")
    : String(target.el.textContent ?? "");
}

function i18n_writeTargetText(target, value) {
  if (target.kind === "textNode") {
    target.node.nodeValue = value;
  } else {
    target.el.textContent = value;
  }
}

function i18n_resolveSpecKey(spec, originalTrimmed) {
  if (spec.ruMap) {
    if (Object.prototype.hasOwnProperty.call(spec.ruMap, originalTrimmed)) {
      return spec.ruMap[originalTrimmed];
    }
    return spec.fallback ?? null;
  }
  return spec.key ?? null;
}

function i18n_applySpec(el, spec, lang) {
  if (!el || !spec) return;

  // Text translation
  if ((spec.key || spec.ruMap) && !i18n_getAttr(el, "data-i18n")) {
    const target = i18n_resolveTextTarget(el);
    if (target) {
      const owner = target.owner;
      if (lang === "en") {
        const cached = i18n_getData(owner, "i18nOrig");
        const rawOrig = cached !== undefined ? cached : i18n_readTargetText(target);
        const trimmedOrig = rawOrig.trim();
        if (cached === undefined && spec.onlyIfRuMatches && !spec.onlyIfRuMatches.includes(trimmedOrig)) {
          // Preserve dynamic text (e.g. signed-in @username or live API status)
        } else {
          const key = i18n_resolveSpecKey(spec, trimmedOrig);
          if (key && i18n_hasKey(key, "en")) {
            if (cached === undefined) i18n_setData(owner, "i18nOrig", rawOrig);
            const translated = t(key, {}, "en");
            if (target.kind === "textNode") {
              const lead = (rawOrig.match(/^\s*/) || [""])[0];
              const trail = (rawOrig.match(/\s*$/) || [""])[0];
              i18n_writeTargetText(target, lead + translated + trail);
            } else {
              i18n_writeTargetText(target, translated);
            }
          }
        }
      } else {
        const cached = i18n_getData(owner, "i18nOrig");
        if (cached !== undefined) {
          i18n_writeTargetText(target, cached);
        }
      }
    }
  }

  // Placeholder translation
  if (spec.placeholderKey && !i18n_getAttr(el, "data-i18n-placeholder")) {
    if (lang === "en") {
      if (i18n_getData(el, "i18nPlaceholderOrig") === undefined) {
        i18n_setData(el, "i18nPlaceholderOrig", String(el.placeholder ?? i18n_getAttr(el, "placeholder") ?? ""));
      }
      el.placeholder = t(spec.placeholderKey, {}, "en");
    } else {
      const orig = i18n_getData(el, "i18nPlaceholderOrig");
      if (orig !== undefined) el.placeholder = orig;
    }
  }

  // Title translation
  if (spec.titleKey && !i18n_getAttr(el, "data-i18n-title")) {
    if (lang === "en") {
      if (i18n_getData(el, "i18nTitleOrig") === undefined) {
        i18n_setData(el, "i18nTitleOrig", String(el.title ?? i18n_getAttr(el, "title") ?? ""));
      }
      el.title = t(spec.titleKey, {}, "en");
    } else {
      const orig = i18n_getData(el, "i18nTitleOrig");
      if (orig !== undefined) el.title = orig;
    }
  }

  // Aria-label translation
  if (spec.ariaKey && !i18n_getAttr(el, "data-i18n-aria")) {
    if (lang === "en") {
      if (i18n_getData(el, "i18nAriaOrig") === undefined) {
        i18n_setData(el, "i18nAriaOrig", String(i18n_getAttr(el, "aria-label") ?? ""));
      }
      i18n_setAttr(el, "aria-label", t(spec.ariaKey, {}, "en"));
    } else {
      const orig = i18n_getData(el, "i18nAriaOrig");
      if (orig !== undefined) i18n_setAttr(el, "aria-label", orig);
    }
  }
}

function i18n_applyDataAttributes(root, lang) {
  for (const el of i18n_queryAll(root, "[data-i18n]")) {
    const key = i18n_getAttr(el, "data-i18n");
    if (!key) continue;
    if (lang === "en") {
      if (i18n_hasKey(key, "en")) {
        if (i18n_getData(el, "i18nOrig") === undefined) {
          i18n_setData(el, "i18nOrig", String(el.textContent ?? ""));
        }
        el.textContent = t(key, {}, "en");
      }
    } else {
      const orig = i18n_getData(el, "i18nOrig");
      if (orig !== undefined) {
        el.textContent = orig;
      } else if (i18n_hasKey(key, "ru")) {
        const cur = String(el.textContent ?? "").trim();
        if (!cur || cur === i18n_DICT.en[key]) {
          el.textContent = i18n_DICT.ru[key];
        }
      }
    }
  }

  for (const el of i18n_queryAll(root, "[data-i18n-placeholder]")) {
    const key = i18n_getAttr(el, "data-i18n-placeholder");
    if (!key) continue;
    if (lang === "en") {
      if (i18n_hasKey(key, "en")) {
        if (i18n_getData(el, "i18nPlaceholderOrig") === undefined) {
          i18n_setData(el, "i18nPlaceholderOrig", String(el.placeholder ?? i18n_getAttr(el, "placeholder") ?? ""));
        }
        el.placeholder = t(key, {}, "en");
      }
    } else {
      const orig = i18n_getData(el, "i18nPlaceholderOrig");
      if (orig !== undefined) {
        el.placeholder = orig;
      } else if (i18n_hasKey(key, "ru")) {
        const cur = String(el.placeholder ?? "").trim();
        if (!cur || cur === i18n_DICT.en[key]) {
          el.placeholder = i18n_DICT.ru[key];
        }
      }
    }
  }

  for (const el of i18n_queryAll(root, "[data-i18n-title]")) {
    const key = i18n_getAttr(el, "data-i18n-title");
    if (!key) continue;
    if (lang === "en") {
      if (i18n_hasKey(key, "en")) {
        if (i18n_getData(el, "i18nTitleOrig") === undefined) {
          i18n_setData(el, "i18nTitleOrig", String(el.title ?? i18n_getAttr(el, "title") ?? ""));
        }
        el.title = t(key, {}, "en");
      }
    } else {
      const orig = i18n_getData(el, "i18nTitleOrig");
      if (orig !== undefined) {
        el.title = orig;
      } else if (i18n_hasKey(key, "ru")) {
        const cur = String(el.title ?? "").trim();
        if (!cur || cur === i18n_DICT.en[key]) {
          el.title = i18n_DICT.ru[key];
        }
      }
    }
  }

  for (const el of i18n_queryAll(root, "[data-i18n-aria]")) {
    const key = i18n_getAttr(el, "data-i18n-aria");
    if (!key) continue;
    if (lang === "en") {
      if (i18n_hasKey(key, "en")) {
        if (i18n_getData(el, "i18nAriaOrig") === undefined) {
          i18n_setData(el, "i18nAriaOrig", String(i18n_getAttr(el, "aria-label") ?? ""));
        }
        i18n_setAttr(el, "aria-label", t(key, {}, "en"));
      }
    } else {
      const orig = i18n_getData(el, "i18nAriaOrig");
      if (orig !== undefined) {
        i18n_setAttr(el, "aria-label", orig);
      } else if (i18n_hasKey(key, "ru")) {
        const cur = String(i18n_getAttr(el, "aria-label") ?? "").trim();
        if (!cur || cur === i18n_DICT.en[key]) {
          i18n_setAttr(el, "aria-label", i18n_DICT.ru[key]);
        }
      }
    }
  }
}

function i18n_updateToggleButton(root, lang) {
  const btn = i18n_findById(root, "lang-toggle");
  if (!btn) return;
  i18n_setData(btn, "lang", lang);
  i18n_setAttr(btn, "data-lang", lang);
  i18n_setAttr(btn, "aria-pressed", String(lang === "en"));
  const label = lang === "ru" ? t("header.langToEn", {}, "en") : t("header.langToRu", {}, "ru");
  i18n_setAttr(btn, "aria-label", label);
  btn.title = label;

  const pills = i18n_queryAll(btn, "[data-lang-pill]");
  if (pills.length > 0) {
    for (const pill of pills) {
      const pillLang = i18n_getAttr(pill, "data-lang-pill");
      const active = pillLang === lang;
      pill.classList?.toggle?.("active", active);
      i18n_setAttr(pill, "aria-current", active ? "true" : "false");
    }
  } else {
    btn.textContent = lang === "ru" ? "EN" : "RU";
  }
}

function i18n_updateDocumentMeta(root, lang) {
  const doc = root?.ownerDocument || (root?.documentElement ? root : (typeof document !== "undefined" ? document : null));
  if (!doc) return;
  if (doc.documentElement) {
    doc.documentElement.lang = lang;
  }
  if (typeof doc.title === "string" && doc.documentElement) {
    if (lang === "en") {
      const cached = i18n_getData(doc.documentElement, "i18nTitleOrig");
      const raw = cached !== undefined ? cached : doc.title;
      const titleKey = i18n_TITLE_MAP[raw];
      if (titleKey) {
        if (cached === undefined) i18n_setData(doc.documentElement, "i18nTitleOrig", raw);
        doc.title = t(titleKey, {}, "en");
      }
    } else {
      const cached = i18n_getData(doc.documentElement, "i18nTitleOrig");
      if (cached !== undefined) {
        doc.title = cached;
      }
    }
  }
}

export function getLang() {
  try {
    const saved = globalThis.localStorage?.getItem?.(i18n_STORAGE_KEY);
    return saved === "en" ? "en" : "ru";
  } catch {
    return "ru";
  }
}

export function t(key, vars = {}, lang = getLang()) {
  const resolved = i18n_normalizeLang(lang);
  const template = i18n_DICT[resolved]?.[key] ?? i18n_DICT.ru[key] ?? key;
  if (typeof template !== "string") return String(key ?? "");
  if (!vars || typeof vars !== "object") return template;
  return template.replace(/\{([a-zA-Z0-9_.-]+)\}/g, (match, name) => (
    Object.prototype.hasOwnProperty.call(vars, name) && vars[name] !== undefined && vars[name] !== null
      ? String(vars[name])
      : match
  ));
}

export function applyI18n(root = (typeof document !== "undefined" ? document : null), lang = getLang()) {
  const resolved = i18n_normalizeLang(lang);
  i18n_updateDocumentMeta(root, resolved);
  if (!root) return resolved;

  i18n_applyDataAttributes(root, resolved);

  for (const [id, spec] of Object.entries(i18n_ID_MAP)) {
    const el = i18n_findById(root, id);
    if (el) i18n_applySpec(el, spec, resolved);
  }

  for (const [selector, spec] of i18n_SELECTOR_MAP) {
    for (const el of i18n_queryAll(root, selector)) {
      i18n_applySpec(el, spec, resolved);
    }
  }

  i18n_updateToggleButton(root, resolved);
  return resolved;
}

export function setLang(lang, root = (typeof document !== "undefined" ? document : null)) {
  const next = i18n_normalizeLang(lang);
  try {
    globalThis.localStorage?.setItem?.(i18n_STORAGE_KEY, next);
  } catch {
    /* Private browsing or restricted storage */
  }

  applyI18n(root, next);

  try {
    const win = typeof window !== "undefined" ? window : globalThis.window;
    if (win && typeof win.dispatchEvent === "function" && typeof CustomEvent === "function") {
      win.dispatchEvent(new CustomEvent("reposcope:lang", { detail: { lang: next } }));
    }
  } catch {
    /* Ignore when CustomEvent/window is unavailable */
  }

  return next;
}

export function initI18n(root = (typeof document !== "undefined" ? document : null)) {
  const toggle = i18n_findById(root, "lang-toggle");
  if (toggle && typeof toggle.addEventListener === "function" && !i18n_boundToggles.has(toggle)) {
    i18n_boundToggles.add(toggle);
    toggle.addEventListener("click", () => {
      const next = getLang() === "en" ? "ru" : "en";
      setLang(next, root);
    });
  }

  applyI18n(root, getLang());

  return { getLang, setLang, t, applyI18n };
}
