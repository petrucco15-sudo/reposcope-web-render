from datetime import datetime
from html import escape
import inspect
import os
import re
from threading import Event
from typing import Any

from PySide6.QtCore import QEasingCurve, QObject, QPropertyAnimation, QStringListModel, QThread, QUrl, Qt, Signal, Slot
from PySide6.QtGui import QDesktopServices, QKeySequence, QResizeEvent, QShortcut, QTextDocument
from PySide6.QtWidgets import (
    QApplication,
    QCompleter,
    QGraphicsOpacityEffect,
    QGridLayout,
    QHBoxLayout,
    QInputDialog,
    QLabel,
    QMainWindow,
    QMessageBox,
    QProgressBar,
    QScrollArea,
    QTextBrowser,
    QVBoxLayout,
    QWidget,
)

from models.repository import RepositoryAnalysis, RepositoryPage
from services.auth_store import AuthStore, StoredAuthSession
from services.github_service import AnalysisCancelledError, GitHubError, GitHubService, parse_profile_url
from services.preferences import (
    MAX_RECENT_REPOSITORIES,
    PreferencesStore,
    UserPreferences,
    normalize_repository_name,
)
from services.updater import APP_VERSION, UpdateInfo, check_for_updates
from ui.components import (
    AnimatedStackedWidget,
    BottomNavigation,
    DualSectionPage,
    EvaluationSettingsDialog,
    GitHubAccountDialog,
    HealthDetailsDialog,
    HealthScoreCard,
    ListSectionCard,
    MetricCard,
    NavigationRail,
    OverviewPage,
    QualityPage,
    RepositoryHeader,
    TopBar,
    UpdateBanner,
    current_document_css,
    current_stylesheet,
    is_light_theme,
    theme_color,
)
import ui.theme as theme_module
from ui.theme import (
    ANIMATIONS_ENABLED,
    APP_STYLESHEET,
    COLORS,
    DOCUMENT_CSS,
    NAVIGATION_ANIMATION_MS,
    apply_application_theme,
    style_markdown,
)
from utils.evaluation import EvaluationProfile, PRESET_PROFILES, evaluate_repository


class GitHubWorker(QObject):
    progress = Signal(str)
    result_ready = Signal(object)
    failed = Signal(str)
    cancelled = Signal()
    finished = Signal()

    def __init__(
        self,
        task: str,
        payload: Any,
        cancel_event: Event,
        auth_store: AuthStore | None = None,
    ) -> None:
        super().__init__()
        self.task = task
        self.payload = payload
        self.cancel_event = cancel_event
        self.auth_store = auth_store

    @Slot()
    def run(self) -> None:
        if self.auth_store is not None:
            try:
                service = GitHubService(auth_store=self.auth_store)
            except TypeError:
                service = GitHubService()
        else:
            service = GitHubService()
        try:
            if self.task == "analyze":
                value = str(self.payload)
                username = parse_profile_url(value)
                if username:
                    repositories = service.list_public_repositories(
                        username,
                        progress=self.progress.emit,
                        is_cancelled=self.cancel_event.is_set,
                    )
                    if not repositories:
                        raise GitHubError("У этого пользователя нет публичных репозиториев.")
                    self.result_ready.emit(("repositories", repositories))
                else:
                    result = service.analyze(
                        value,
                        progress=self.progress.emit,
                        is_cancelled=self.cancel_event.is_set,
                    )
                    self.result_ready.emit(("analysis", result))
            elif self.task == "load_more":
                repository, category, page = self.payload
                labels = {
                    "issues": "issues",
                    "pull_requests": "pull requests",
                    "contributors": "contributors",
                    "releases": "releases",
                }
                self.progress.emit(f"Загрузка {labels[category]}: страница {page}…")
                result = service.load_page(
                    repository,
                    category,
                    page,
                    progress=self.progress.emit,
                    is_cancelled=self.cancel_event.is_set,
                )
                self.result_ready.emit(("page", result))
            else:
                raise GitHubError("Неизвестная фоновая операция.")
        except AnalysisCancelledError:
            self.cancelled.emit()
        except GitHubError as exc:
            self.failed.emit(str(exc))
        except Exception as exc:
            self.failed.emit(f"Непредвиденная ошибка: {exc}")
        finally:
            self.finished.emit()


class UpdateCheckWorker(QThread):
    """Non-blocking background check against GitHub Releases."""

    update_available = Signal(object)

    def __init__(
        self,
        current_version: str = APP_VERSION,
        parent: QObject | None = None,
    ) -> None:
        super().__init__(parent)
        self.current_version = current_version

    def run(self) -> None:
        info = check_for_updates(current_version=self.current_version)
        if info is not None:
            self.update_available.emit(info)


class MainWindow(QMainWindow):
    def __init__(self, preferences_store: PreferencesStore | None = None) -> None:
        super().__init__()
        self.setWindowTitle("RepoScope — анализатор GitHub-репозиториев")
        self.resize(1380, 880)
        self.setMinimumSize(560, 620)
        self.setStyleSheet(current_stylesheet() or APP_STYLESHEET)

        self.current_result: RepositoryAnalysis | None = None
        self.auth_store = AuthStore()
        self.preferences_store = preferences_store or PreferencesStore()
        self._prefs_persistence_enabled = (
            preferences_store is not None
            or bool(os.getenv("REPOSCOPE_PREFS_FILE", "").strip())
            or os.getenv("QT_QPA_PLATFORM", "").strip().lower() != "offscreen"
        )
        self._pages = {"contributors": 1, "issues": 1, "pull_requests": 1, "releases": 1}
        self._thread: QThread | None = None
        self._worker: GitHubWorker | None = None
        self._update_worker: UpdateCheckWorker | None = None
        self._cancel_event: Event | None = None
        self._pending_outcome: tuple[str, Any] | None = None
        self._busy = False
        self._metric_columns = 0
        self._layout_mode = ""
        self._uses_bottom_navigation: bool | None = None
        self._animations_enabled = ANIMATIONS_ENABLED
        self._status_state = "idle"
        self.evaluation_profile = PRESET_PROFILES["open_source"]
        self._dismissed_update_version: str = ""
        self._recent_repositories: list[str] = []

        loaded_prefs: UserPreferences | None = None
        if self._prefs_persistence_enabled and self.preferences_store.exists():
            loaded_prefs = self.preferences_store.load()
            if loaded_prefs.evaluation_profile is not None:
                self.evaluation_profile = loaded_prefs.evaluation_profile
            self._dismissed_update_version = loaded_prefs.dismissed_update_version
            self._recent_repositories = list(loaded_prefs.recent_repositories)

        root = QWidget()
        root.setObjectName("appRoot")
        root_layout = QVBoxLayout(root)
        root_layout.setContentsMargins(0, 0, 0, 0)
        root_layout.setSpacing(0)

        desktop_row = QHBoxLayout()
        desktop_row.setContentsMargins(0, 0, 0, 0)
        desktop_row.setSpacing(0)
        self.navigation = NavigationRail()
        self.navigation.page_requested.connect(self._show_page)
        desktop_row.addWidget(self.navigation)

        workspace = QWidget()
        workspace.setObjectName("workspace")
        self.workspace_layout = QVBoxLayout(workspace)
        self.workspace_layout.setContentsMargins(20, 16, 20, 16)
        self.workspace_layout.setSpacing(12)

        self.top_bar = TopBar()
        self.repository_input = self.top_bar.repository_input
        self.analyze_button = self.top_bar.analyze_button
        self.cancel_button = self.top_bar.cancel_button
        self.criteria_button = self.top_bar.criteria_button
        self.theme_button = self.top_bar.theme_button
        self.github_auth_button = self.top_bar.github_auth_button
        self.analyze_button.clicked.connect(self.analyze)
        self.cancel_button.clicked.connect(self.cancel_analysis)
        self.criteria_button.clicked.connect(self._show_evaluation_settings)
        self.theme_button.clicked.connect(self.toggle_theme)
        self.github_auth_button.clicked.connect(self._show_github_account)
        self.repository_input.returnPressed.connect(self.analyze)
        self._recent_model = QStringListModel(self._recent_repositories, self)
        self._repository_completer = QCompleter(self._recent_model, self)
        self._repository_completer.setCaseSensitivity(Qt.CaseSensitivity.CaseInsensitive)
        self._repository_completer.setFilterMode(Qt.MatchFlag.MatchContains)
        self.repository_input.setCompleter(self._repository_completer)
        self.workspace_layout.addWidget(self.top_bar)

        self.update_banner = UpdateBanner()
        self.update_banner.dismissed.connect(self._on_update_banner_dismissed)
        self.workspace_layout.addWidget(self.update_banner)

        status_row = QHBoxLayout()
        status_row.setContentsMargins(4, 0, 4, 0)
        status_row.setSpacing(8)
        self.status_dot = QLabel("●")
        self.status_dot.setFixedWidth(12)
        self.status_label = QLabel("Готово к анализу")
        self.status_label.setObjectName("mutedLabel")
        self.status_label.setTextFormat(Qt.TextFormat.PlainText)
        self.status_label.setWordWrap(True)
        self.progress_bar = QProgressBar()
        self.progress_bar.setRange(0, 0)
        self.progress_bar.setTextVisible(False)
        self.progress_bar.setFixedWidth(128)
        self.progress_bar.hide()
        status_row.addWidget(self.status_dot)
        status_row.addWidget(self.status_label, 1)
        status_row.addWidget(self.progress_bar)
        self.workspace_layout.addLayout(status_row)

        self.dashboard_scroll = QScrollArea()
        self.dashboard_scroll.setObjectName("dashboardScroll")
        self.dashboard_scroll.setWidgetResizable(True)
        self.dashboard_scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.dashboard_content = QWidget()
        self.dashboard_content.setObjectName("dashboardContent")
        self.dashboard_layout = QVBoxLayout(self.dashboard_content)
        self.dashboard_layout.setContentsMargins(0, 0, 4, 4)
        self.dashboard_layout.setSpacing(12)

        self.repository_header = RepositoryHeader()
        self.repository_header.open_requested.connect(self._open_repository)
        self.repository_header.refresh_requested.connect(self._reanalyze)
        self.repository_header.hide()
        self.dashboard_layout.addWidget(self.repository_header)

        self.metrics_panel = QWidget()
        self.metrics_layout = QGridLayout(self.metrics_panel)
        self.metrics_layout.setContentsMargins(0, 0, 0, 0)
        self.metrics_layout.setHorizontalSpacing(12)
        self.metrics_layout.setVerticalSpacing(12)

        self.health_card = HealthScoreCard()
        self.health_card.details_requested.connect(self._show_health_details)
        self.health_card.settings_requested.connect(self._show_evaluation_settings)
        self._health_dialog: HealthDetailsDialog | None = None
        self._evaluation_dialog: EvaluationSettingsDialog | None = None
        self._account_dialog: GitHubAccountDialog | None = None

        self.stars_card = MetricCard("Звёзды", accent="stars")
        self.forks_card = MetricCard("Форки")
        self.updated_card = MetricCard("Последнее обновление", technical=True)
        self.metric_cards = [self.health_card, self.stars_card, self.forks_card, self.updated_card]
        self._layout_metric_cards(4)
        self.metrics_panel.hide()
        self.dashboard_layout.addWidget(self.metrics_panel)

        self.page_stack = AnimatedStackedWidget(animations_enabled=ANIMATIONS_ENABLED)
        self.page_stack.setObjectName("pageStack")
        self.page_stack.setMinimumHeight(180)
        self.tabs = self.page_stack  # Compatibility for existing callers/tests.

        self.overview_page = OverviewPage()
        self.overview = self.overview_page.summary
        self.issues_card = ListSectionCard("Открытые issues", "Нет открытых issues", "Показать ещё issues")
        self.pulls_card = ListSectionCard("Pull requests", "Нет открытых pull requests", "Показать ещё pull requests")
        self.activity_page = DualSectionPage(self.issues_card, self.pulls_card)
        self.contributors_card = ListSectionCard("Участники", "Нет данных об участниках", "Показать ещё участников")
        self.releases_card = ListSectionCard("Релизы", "Релизы не найдены", "Показать ещё релизы")
        self.community_page = DualSectionPage(self.contributors_card, self.releases_card)
        self.quality_page = QualityPage()
        self.readme = self._make_readme_browser()

        # Compatibility names retain the original public interface.
        self.activity = self.issues_card.browser
        self.community = self.contributors_card.browser
        self.more_issues_button = self.issues_card.more_button
        self.more_pulls_button = self.pulls_card.more_button
        self.more_contributors_button = self.contributors_card.more_button
        self.more_releases_button = self.releases_card.more_button

        self.more_issues_button.clicked.connect(lambda: self.load_more("issues"))
        self.more_pulls_button.clicked.connect(lambda: self.load_more("pull_requests"))
        self.more_contributors_button.clicked.connect(lambda: self.load_more("contributors"))
        self.more_releases_button.clicked.connect(lambda: self.load_more("releases"))
        for browser in (
            self.issues_card.browser,
            self.pulls_card.browser,
            self.contributors_card.browser,
            self.releases_card.browser,
            *(card.browser for card in self.quality_page.cards),
        ):
            browser.setOpenLinks(False)
            browser.setOpenExternalLinks(False)
            browser.anchorClicked.connect(self._open_github_link)

        self.page_stack.addWidget(self.overview_page)
        self.page_stack.addWidget(self.activity_page)
        self.page_stack.addWidget(self.community_page)
        self.page_stack.addWidget(self.quality_page)
        self.page_stack.addWidget(self.readme)
        self.dashboard_layout.addWidget(self.page_stack, 1)
        self.dashboard_scroll.setWidget(self.dashboard_content)
        self.workspace_layout.addWidget(self.dashboard_scroll, 1)
        desktop_row.addWidget(workspace, 1)
        root_layout.addLayout(desktop_row, 1)

        self.bottom_navigation = BottomNavigation()
        self.bottom_navigation.page_requested.connect(self._show_page)
        self.bottom_navigation.hide()
        root_layout.addWidget(self.bottom_navigation)
        self._setup_navigation_fades()
        self.setCentralWidget(root)

        self.search_shortcut = QShortcut(QKeySequence("Ctrl+K"), self)
        self.search_shortcut.activated.connect(self._focus_search)
        stored_session = self.auth_store.load()
        self.top_bar.set_github_account(stored_session.login if stored_session else None)
        self.health_card.set_profile(self.evaluation_profile.name)
        if loaded_prefs is not None and loaded_prefs.theme in {"dark", "light"}:
            current_mode = "light" if is_light_theme() else "dark"
            if loaded_prefs.theme != current_mode:
                self.toggle_theme(loaded_prefs.theme, persist=False)
        self._set_welcome()
        self._set_status("Готово к анализу", "idle")
        self._update_more_buttons()
        self._apply_responsive_layout(self.width())
        if self._should_check_for_updates():
            self._start_update_check()

    def _make_readme_browser(self) -> QTextBrowser:
        browser = QTextBrowser()
        browser.setObjectName("readmeBrowser")
        browser.document().setDefaultStyleSheet(current_document_css())
        browser.setOpenLinks(False)
        browser.setOpenExternalLinks(False)
        browser.anchorClicked.connect(self._open_safe_link)
        return browser

    def toggle_theme(self, mode: str | None = None, *, persist: bool = True) -> None:
        """Switch between dark and light GitHub Primer themes in sync with ui.theme."""
        target = mode if isinstance(mode, str) and mode in {"dark", "light"} else (
            "dark" if is_light_theme() else "light"
        )
        app = QApplication.instance()
        apply_fn = getattr(theme_module, "apply_application_theme", apply_application_theme)
        if app is not None and callable(apply_fn):
            sig = inspect.signature(apply_fn)
            if len(sig.parameters) >= 2:
                apply_fn(app, target)
            else:
                apply_fn(app)
        if persist and self._prefs_persistence_enabled:
            try:
                self.preferences_store.set_theme(target)
            except OSError:
                pass
        self._refresh_theme_widgets()

    def _refresh_theme_widgets(self) -> None:
        stylesheet = current_stylesheet()
        if stylesheet:
            self.setStyleSheet(stylesheet)
        doc_css = current_document_css()

        self.top_bar.refresh_theme()
        self.update_banner.refresh_theme()
        self.repository_header.refresh_theme()
        self.navigation.refresh_theme()
        self.bottom_navigation.refresh_theme()
        self.health_card.refresh_theme()
        self.overview_page.refresh_theme()
        self.activity_page.refresh_theme()
        self.community_page.refresh_theme()
        self.quality_page.refresh_theme()
        self.readme.document().setDefaultStyleSheet(doc_css)
        if self._health_dialog is not None:
            self._health_dialog.refresh_theme()
        if self._account_dialog is not None:
            self._account_dialog.refresh_theme()

        self._set_status(self.status_label.text(), self._status_state)
        if self.current_result is not None:
            self._render_overview()
            self._render_activity()
            self._render_community()
            self._render_quality()
            self._render_readme(self.current_result.readme)
        else:
            self._set_welcome()

    def _set_welcome(self) -> None:
        muted = theme_color("muted")
        self.overview.setHtml(
            '<h1 style="margin-top:0;">Анализ GitHub-репозитория</h1>'
            f'<p style="color:{muted};">Введите адрес репозитория или профиля в строке выше. '
            'Загрузка выполняется в фоне и может быть отменена в любой момент.</p>'
            '<h3>Поддерживаемые форматы</h3>'
            '<table style="border:none; border-collapse:collapse; margin-top:4px;">'
            '<tr>'
            '<td style="border:none; padding:4px 16px 4px 0;"><code>owner/repository</code></td>'
            f'<td style="border:none; padding:4px 0; color:{muted};">Короткое имя репозитория</td>'
            '</tr>'
            '<tr>'
            '<td style="border:none; padding:4px 16px 4px 0;"><code>https://github.com/owner/repository</code></td>'
            f'<td style="border:none; padding:4px 0; color:{muted};">Прямая ссылка на репозиторий</td>'
            '</tr>'
            '<tr>'
            '<td style="border:none; padding:4px 16px 4px 0;"><code>https://github.com/owner?tab=repositories</code></td>'
            f'<td style="border:none; padding:4px 0; color:{muted};">Профиль с выбором репозитория</td>'
            '</tr>'
            '</table>'
            f'<p style="color:{muted}; margin-top:12px;">Быстрый переход к поиску — <code>Ctrl+K</code></p>'
        )
        self.overview_page.set_languages_visible(False)
        for card in (self.issues_card, self.pulls_card, self.contributors_card, self.releases_card):
            card.browser.setHtml(f'<p style="color:{muted};">Данные появятся после анализа</p>')
        for card in self.quality_page.cards:
            card.browser.setHtml(f'<p style="color:{muted};">Данные появятся после анализа</p>')
        self.readme.setHtml(
            f'<h2 style="margin-top:0;">README</h2>'
            f'<p style="color:{muted};">Документ появится после анализа репозитория</p>'
        )

    def _focus_search(self) -> None:
        self.repository_input.setFocus(Qt.FocusReason.ShortcutFocusReason)
        self.repository_input.selectAll()

    @Slot(int)
    def _show_page(self, index: int) -> None:
        if not (0 <= index < self.page_stack.count()):
            return
        changed = index != self.page_stack.currentIndex()
        self.navigation.set_current(index, animate=changed)
        self.bottom_navigation.set_current(index, animate=changed)
        if index == 4:
            self.repository_header.hide()
            self.metrics_panel.hide()
            self.dashboard_scroll.verticalScrollBar().setValue(0)
        elif self.current_result is not None:
            self.repository_header.show()
            self.metrics_panel.show()
        self.dashboard_layout.activate()
        if changed:
            self.page_stack.setCurrentIndexAnimated(index)

    def _setup_navigation_fades(self) -> None:
        self._navigation_effects: dict[QWidget, QGraphicsOpacityEffect] = {}
        self._navigation_fades: dict[QWidget, QPropertyAnimation] = {}
        for navigation in (self.navigation, self.bottom_navigation):
            effect = QGraphicsOpacityEffect(navigation)
            effect.setOpacity(1.0)
            navigation.setGraphicsEffect(effect)
            animation = QPropertyAnimation(effect, b"opacity", self)
            animation.setDuration(NAVIGATION_ANIMATION_MS)
            animation.setEasingCurve(QEasingCurve.Type.OutCubic)
            self._navigation_effects[navigation] = effect
            self._navigation_fades[navigation] = animation

    def set_animations_enabled(self, enabled: bool) -> None:
        """Enable or disable every navigation animation with one setting."""
        self._animations_enabled = bool(enabled)
        self.page_stack.set_animations_enabled(enabled)
        self.navigation.set_animations_enabled(enabled)
        self.bottom_navigation.set_animations_enabled(enabled)
        if not self._animations_enabled:
            for animation in self._navigation_fades.values():
                animation.stop()
            for effect in self._navigation_effects.values():
                effect.setOpacity(1.0)

    def _switch_navigation(self, use_bottom: bool, *, animate: bool) -> None:
        active = self.bottom_navigation if use_bottom else self.navigation
        inactive = self.navigation if use_bottom else self.bottom_navigation
        if self._uses_bottom_navigation == use_bottom:
            inactive.hide()
            active.show()
            active.sync_indicator()
            return
        for animation in self._navigation_fades.values():
            animation.stop()
        for effect in self._navigation_effects.values():
            effect.setOpacity(1.0)
        inactive.hide()
        active.show()
        active.sync_indicator()
        self._uses_bottom_navigation = use_bottom
        if animate and self._animations_enabled and self.isVisible():
            effect = self._navigation_effects[active]
            animation = self._navigation_fades[active]
            effect.setOpacity(0.45)
            animation.setStartValue(0.45)
            animation.setEndValue(1.0)
            animation.start()

    def _layout_metric_cards(self, columns: int) -> None:
        if columns == self._metric_columns:
            return
        for card in self.metric_cards:
            self.metrics_layout.removeWidget(card)
        for column in range(5):
            self.metrics_layout.setColumnStretch(column, 0)
        if columns == 4:
            self.metrics_layout.addWidget(self.health_card, 0, 0, 1, 2)
            self.metrics_layout.addWidget(self.stars_card, 0, 2)
            self.metrics_layout.addWidget(self.forks_card, 0, 3)
            self.metrics_layout.addWidget(self.updated_card, 0, 4)
            for column in range(5):
                self.metrics_layout.setColumnStretch(column, 1)
            self.metrics_panel.setMinimumHeight(132)
        elif columns == 2:
            self.metrics_layout.addWidget(self.health_card, 0, 0, 1, 2)
            self.metrics_layout.addWidget(self.stars_card, 1, 0)
            self.metrics_layout.addWidget(self.forks_card, 1, 1)
            self.metrics_layout.addWidget(self.updated_card, 2, 0, 1, 2)
            self.metrics_layout.setColumnStretch(0, 1)
            self.metrics_layout.setColumnStretch(1, 1)
            self.metrics_panel.setMinimumHeight(376)
        else:
            for row, card in enumerate(self.metric_cards):
                self.metrics_layout.addWidget(card, row, 0)
            self.metrics_layout.setColumnStretch(0, 1)
            self.metrics_panel.setMinimumHeight(496)
        self._metric_columns = columns

    def _apply_responsive_layout(self, width: int) -> None:
        if width >= 1180:
            mode = "wide"
            self.navigation.set_collapsed(False)
            self._layout_metric_cards(4)
            compact_lists = False
            self.page_stack.setMinimumHeight(180)
            self.repository_header.set_compact(False)
            use_bottom = False
        elif width >= 800:
            mode = "medium"
            self.navigation.set_collapsed(True)
            self._layout_metric_cards(4 if width >= 1040 else 2)
            compact_lists = width < 980
            self.page_stack.setMinimumHeight(150)
            self.repository_header.set_compact(False)
            use_bottom = False
        else:
            mode = "narrow"
            self._layout_metric_cards(2 if width >= 650 else 1)
            compact_lists = True
            self.page_stack.setMinimumHeight(100)
            self.repository_header.set_compact(width < 680)
            use_bottom = True
        self.overview_page.set_compact(compact_lists)
        self.activity_page.set_compact(compact_lists)
        self.community_page.set_compact(compact_lists)
        self.quality_page.set_compact(compact_lists)
        self.workspace_layout.setContentsMargins(
            20 if width >= 800 else 12,
            16 if width >= 800 else 12,
            20 if width >= 800 else 12,
            12,
        )
        self._switch_navigation(use_bottom, animate=bool(self._layout_mode) and mode != self._layout_mode)
        self._layout_mode = mode

    def resizeEvent(self, event: QResizeEvent) -> None:
        super().resizeEvent(event)
        if hasattr(self, "navigation"):
            self._apply_responsive_layout(event.size().width())

    @staticmethod
    def _format_date(value: str | None) -> str:
        if not value:
            return "Нет данных"
        try:
            return datetime.fromisoformat(value.replace("Z", "+00:00")).strftime("%d.%m.%Y")
        except ValueError:
            return "Нет данных"

    @Slot(QUrl)
    def _open_github_link(self, url: QUrl) -> None:
        if (
            not url.isValid()
            or not url.host()
            or url.userInfo()
            or url.port(443) != 443
            or url.scheme().lower() != "https"
            or url.host().lower() not in {"github.com", "www.github.com"}
        ):
            QMessageBox.warning(self, "Небезопасная ссылка", "Приложение открывает только HTTPS-ссылки GitHub.")
            return
        if not QDesktopServices.openUrl(url):
            QMessageBox.warning(self, "Не удалось открыть ссылку", "Системный браузер не смог открыть ссылку GitHub.")

    @Slot(QUrl)
    def _open_safe_link(self, url: QUrl) -> None:
        if (
            not url.isValid()
            or not url.host()
            or url.userInfo()
            or url.port(443) != 443
            or url.scheme().lower() != "https"
        ):
            QMessageBox.warning(self, "Небезопасная ссылка", "В README разрешены только HTTPS-ссылки.")
            return
        if url.host().lower() not in {"github.com", "www.github.com"}:
            choice = QMessageBox.question(
                self,
                "Внешняя ссылка",
                f"Открыть сайт {url.host()} в браузере?",
                QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No,
                QMessageBox.StandardButton.No,
            )
            if choice != QMessageBox.StandardButton.Yes:
                return
        if not QDesktopServices.openUrl(url):
            QMessageBox.warning(self, "Не удалось открыть ссылку", "Системный браузер не смог открыть ссылку.")

    def _open_repository(self) -> None:
        if self.current_result:
            self._open_github_link(QUrl(f"https://github.com/{self.current_result.owner}/{self.current_result.name}"))

    def _reanalyze(self) -> None:
        if self.current_result and not self._busy:
            self.repository_input.setText(self.current_result.full_name)
            self.analyze()

    @staticmethod
    def _list(items: list[dict], formatter, empty_text: str = "Нет данных") -> str:
        muted = theme_color("muted")
        border = theme_color("border")
        if not items:
            return f'<p style="color:{muted};">{escape(empty_text)}</p>'
        rows: list[str] = []
        last_index = len(items) - 1
        for index, item in enumerate(items):
            divider = f"border-bottom: 1px solid {border}; padding-bottom: 8px; margin-bottom: 8px;" if index < last_index else ""
            rows.append(f'<div style="{divider}">{formatter(item)}</div>')
        return "".join(rows)

    @staticmethod
    def _html(value: object) -> str:
        return escape(str(value), quote=True)

    def analyze(self) -> None:
        if self._busy:
            return
        value = self.repository_input.text().strip()
        if not value:
            QMessageBox.information(self, "Репозиторий не указан", "Введите owner/repository или ссылку GitHub.")
            return
        self._start_task("analyze", value)

    def cancel_analysis(self) -> None:
        if not self._cancel_event or not self._busy:
            return
        self._cancel_event.set()
        self.cancel_button.setEnabled(False)
        self._set_status("Отмена после завершения текущего сетевого запроса…", "warning")

    def load_more(self, category: str) -> None:
        if self._busy or not self.current_result:
            return
        self._start_task("load_more", (self.current_result.full_name, category, self._pages[category] + 1))

    def _start_task(self, task: str, payload: Any) -> None:
        if self._thread is not None:
            return
        self._pending_outcome = None
        self._cancel_event = Event()
        self._thread = QThread(self)
        self._worker = GitHubWorker(task, payload, self._cancel_event, auth_store=self.auth_store)
        self._worker.moveToThread(self._thread)
        self._thread.started.connect(self._worker.run)
        self._worker.progress.connect(self._set_loading_status)
        self._worker.result_ready.connect(self._store_result)
        self._worker.failed.connect(self._store_error)
        self._worker.cancelled.connect(self._store_cancelled)
        self._worker.finished.connect(self._thread.quit)
        self._worker.finished.connect(self._worker.deleteLater)
        self._thread.finished.connect(self._background_finished)
        self._thread.finished.connect(self._thread.deleteLater)
        self._set_busy(True)
        self._set_status("Подготовка анализа…", "loading")
        self._thread.start()

    @Slot(str)
    def _set_loading_status(self, message: str) -> None:
        self._set_status(message, "loading")

    def _set_status(self, message: str, state: str) -> None:
        self._status_state = state
        colors = {
            "idle": theme_color("muted"),
            "loading": theme_color("blue"),
            "success": theme_color("success"),
            "warning": theme_color("warning"),
            "error": theme_color("danger"),
        }
        self.status_label.setText(message)
        self.status_dot.setStyleSheet(f"color: {colors.get(state, theme_color('muted'))};")

    @Slot(object)
    def _store_result(self, outcome: tuple[str, Any]) -> None:
        self._pending_outcome = outcome

    @Slot(str)
    def _store_error(self, message: str) -> None:
        self._pending_outcome = ("error", message)

    @Slot()
    def _store_cancelled(self) -> None:
        self._pending_outcome = ("cancelled", None)

    @Slot()
    def _background_finished(self) -> None:
        outcome = self._pending_outcome
        self._worker = None
        self._thread = None
        self._cancel_event = None
        self._pending_outcome = None
        self._set_busy(False)
        if outcome is None:
            self._set_status("Фоновая операция завершилась без результата", "warning")
            return
        kind, payload = outcome
        if kind == "analysis":
            self.show_result(payload)
            self._set_status("Анализ завершён", "success")
        elif kind == "repositories":
            self._choose_repository(payload)
        elif kind == "page":
            self._apply_page(payload)
        elif kind == "cancelled":
            self._set_status("Анализ отменён.", "warning")
        elif kind == "error":
            self._set_status("Не удалось выполнить операцию", "error")
            QMessageBox.warning(self, "Не удалось выполнить анализ", payload)

    def _choose_repository(self, repositories: list[dict[str, str]]) -> None:
        choices = [f'{item["full_name"]} — {item["description"]}' for item in repositories]
        choice, accepted = QInputDialog.getItem(
            self, "Выберите репозиторий", "Публичные репозитории:", choices, 0, False,
        )
        if not accepted:
            self._set_status("Выбор репозитория отменён", "warning")
            return
        value = repositories[choices.index(choice)]["full_name"]
        self.repository_input.setText(value)
        self._start_task("analyze", value)

    def _apply_page(self, page: RepositoryPage) -> None:
        if not self.current_result:
            return
        attributes = {
            "contributors": ("contributors", "contributors_has_more"),
            "issues": ("open_issues", "issues_has_more"),
            "pull_requests": ("pull_requests", "pull_requests_has_more"),
            "releases": ("releases", "releases_has_more"),
        }
        items_attribute, more_attribute = attributes[page.category]
        getattr(self.current_result, items_attribute).extend(page.items)
        setattr(self.current_result, more_attribute, page.has_more)
        self._pages[page.category] = page.page
        if page.category in {"issues", "pull_requests"}:
            self._render_activity()
        else:
            self._render_community()
        self._update_more_buttons()
        self._update_navigation_counts()
        self._set_status(f"Страница {page.page} загружена: добавлено {len(page.items)}", "success")

    def _set_busy(self, busy: bool) -> None:
        self._busy = busy
        self.top_bar.set_busy(busy)
        self.progress_bar.setVisible(busy)
        self.repository_header.refresh_button.setEnabled(not busy)
        self.health_card.set_interactive(self.current_result is not None and not busy)
        self._update_more_buttons()

    def _update_more_buttons(self) -> None:
        states = {
            self.more_issues_button: bool(self.current_result and self.current_result.issues_has_more),
            self.more_pulls_button: bool(self.current_result and self.current_result.pull_requests_has_more),
            self.more_contributors_button: bool(self.current_result and self.current_result.contributors_has_more),
            self.more_releases_button: bool(self.current_result and self.current_result.releases_has_more),
        }
        for button, visible in states.items():
            button.setVisible(visible)
            button.setEnabled(visible and not self._busy)

    def _update_navigation_counts(self) -> None:
        if not self.current_result:
            self.navigation.set_counts(0, 0)
            return
        self.navigation.set_counts(
            max(self.current_result.open_issue_count, len(self.current_result.open_issues))
            + max(self.current_result.open_pull_request_count, len(self.current_result.pull_requests)),
            len(self.current_result.contributors) + len(self.current_result.releases),
        )

    def show_result(self, result: RepositoryAnalysis) -> None:
        self.current_result = result
        self._record_recent_repository(result.full_name)
        self._apply_evaluation_profile(self.evaluation_profile, refresh_views=False)
        self._pages = {"contributors": 1, "issues": 1, "pull_requests": 1, "releases": 1}
        self.repository_header.set_repository(result.full_name, result.description)
        self.repository_header.show()
        self.health_card.set_score(result.health_score)
        self.health_card.set_profile(result.evaluation_profile_name)
        self.health_card.set_interactive(True)
        self.stars_card.set_value(f"{result.stars:,}".replace(",", " "))
        self.forks_card.set_value(f"{result.forks:,}".replace(",", " "))
        self.updated_card.set_value(self._format_date(result.updated_at))
        self.updated_card.setToolTip(result.updated_at)
        self.metrics_panel.show()
        self.overview_page.set_languages_visible(True)
        self._render_overview()
        self._render_activity()
        self._render_community()
        self._render_quality()
        self._render_readme(result.readme)
        self._update_more_buttons()
        self._update_navigation_counts()
        self._show_page(0)

    def _show_health_details(self) -> None:
        if not self.current_result or not self.health_card.is_interactive():
            return
        breakdown = self.current_result.health_breakdown
        if not breakdown:
            report = evaluate_repository(self.current_result, self.evaluation_profile)
            breakdown = [{
                "key": category.key,
                "title": category.title,
                "points": category.points,
                "maximum": category.maximum,
                "explanation": category.explanation,
                "recommendation": category.recommendation,
                "available": category.available,
            } for category in report.categories]
        if self._health_dialog is None:
            self._health_dialog = HealthDetailsDialog(self)
        self._health_dialog.set_report(
            self.current_result.health_score, breakdown, self.current_result.evaluation_profile_name,
        )
        self._health_dialog.show()
        self._health_dialog.raise_()
        self._health_dialog.activateWindow()

    def _show_github_account(self) -> None:
        if self._account_dialog is None:
            self._account_dialog = GitHubAccountDialog(self.auth_store, self)
            self._account_dialog.session_changed.connect(self._on_github_session_changed)
        self._account_dialog.sync_session(self.auth_store.load())
        self._account_dialog.show()
        self._account_dialog.raise_()
        self._account_dialog.activateWindow()

    @Slot(object)
    def _on_github_session_changed(self, session: StoredAuthSession | None) -> None:
        self.top_bar.set_github_account(session.login if session else None)
        if not self._busy:
            if session is not None:
                self._set_status(
                    f"Аккаунт GitHub @{session.login} подключён и сохранён", "success"
                )
            else:
                self._set_status("Выход из аккаунта GitHub выполнен", "idle")

    @staticmethod
    def _should_check_for_updates() -> bool:
        return (
            os.getenv("REPOSCOPE_DISABLE_UPDATE_CHECK", "").strip() != "1"
            and os.getenv("QT_QPA_PLATFORM", "").strip().lower() != "offscreen"
        )

    def _start_update_check(self) -> None:
        if self._update_worker is not None:
            return
        worker = UpdateCheckWorker(current_version=APP_VERSION, parent=self)
        worker.update_available.connect(self._on_update_available)
        worker.finished.connect(self._on_update_check_finished)
        worker.finished.connect(worker.deleteLater)
        self._update_worker = worker
        worker.start()

    @Slot(object)
    def _on_update_available(self, info: UpdateInfo | None) -> None:
        if info is None:
            return
        normalized = info.version.strip().lstrip("vV")
        if normalized and normalized == self._dismissed_update_version.strip().lstrip("vV"):
            return
        self.update_banner.show_update(info)

    @Slot(str)
    def _on_update_banner_dismissed(self, version: str) -> None:
        self._dismissed_update_version = version.strip().lstrip("vV")
        if self._prefs_persistence_enabled:
            try:
                self.preferences_store.set_dismissed_update_version(self._dismissed_update_version)
            except OSError:
                pass

    @Slot()
    def _on_update_check_finished(self) -> None:
        self._update_worker = None

    def _record_recent_repository(self, full_name: str) -> None:
        normalized = normalize_repository_name(full_name)
        if not normalized:
            return
        updated = [
            item
            for item in self._recent_repositories
            if item.lower() != normalized.lower()
        ]
        updated.insert(0, normalized)
        self._recent_repositories = updated[:MAX_RECENT_REPOSITORIES]
        self._recent_model.setStringList(self._recent_repositories)
        if self._prefs_persistence_enabled:
            try:
                self.preferences_store.add_recent_repository(normalized)
            except OSError:
                pass

    def closeEvent(self, event) -> None:
        if self._update_worker is not None:
            try:
                self._update_worker.update_available.disconnect(self._on_update_available)
            except (RuntimeError, TypeError):
                pass
            if self._update_worker.isRunning():
                self._update_worker.quit()
                self._update_worker.wait(250)
        if self._account_dialog is not None:
            self._account_dialog.close()
        super().closeEvent(event)

    def _show_evaluation_settings(self) -> None:
        if self._evaluation_dialog is None:
            self._evaluation_dialog = EvaluationSettingsDialog(self)
            self._evaluation_dialog.profile_applied.connect(self._on_evaluation_profile_applied)
        self._evaluation_dialog.set_profile(self.evaluation_profile)
        self._evaluation_dialog.show()
        self._evaluation_dialog.raise_()
        self._evaluation_dialog.activateWindow()

    @Slot(object)
    def _on_evaluation_profile_applied(self, profile: EvaluationProfile) -> None:
        self._apply_evaluation_profile(profile, refresh_views=True)
        if self._prefs_persistence_enabled:
            try:
                self.preferences_store.set_evaluation_profile(profile)
            except OSError:
                pass

    @Slot(object)
    def _apply_evaluation_profile(
        self, profile: EvaluationProfile, *, refresh_views: bool = True,
    ) -> None:
        self.evaluation_profile = profile
        self.health_card.set_profile(profile.name)
        if self.current_result is None:
            return
        report = evaluate_repository(self.current_result, profile)
        self.current_result.health_score = report.total
        self.current_result.evaluation_profile_name = report.profile_name
        self.current_result.health_breakdown = [{
            "key": category.key,
            "title": category.title,
            "points": category.points,
            "maximum": category.maximum,
            "explanation": category.explanation,
            "recommendation": category.recommendation,
            "available": category.available,
        } for category in report.categories]
        self.health_card.set_score(report.total)
        self.health_card.set_profile(report.profile_name)
        if refresh_views:
            self._render_overview()
            if self._health_dialog is not None and self._health_dialog.isVisible():
                self._health_dialog.set_report(
                    report.total, self.current_result.health_breakdown, report.profile_name,
                )

    def _render_readme(self, markdown: str | None) -> None:
        safe_markdown = self._prepare_markdown(markdown or "README отсутствует")
        self.readme.document().setMarkdown(safe_markdown, QTextDocument.MarkdownFeature.MarkdownDialectGitHub)
        style_markdown(self.readme.document())

    @staticmethod
    def _prepare_markdown(markdown: str) -> str:
        converted = re.sub(
            r"<summary\s*>(.*?)</summary\s*>",
            lambda match: f"\n\n### {re.sub(r'\s+', ' ', match.group(1)).strip()}\n\n",
            markdown,
            flags=re.IGNORECASE | re.DOTALL,
        )
        converted = re.sub(r"</?details(?:\s+open)?\s*>", "\n\n", converted, flags=re.IGNORECASE)
        return converted.replace("&", "&amp;").replace("<", "&lt;")

    def _render_overview(self) -> None:
        if not self.current_result:
            return
        result = self.current_result
        h = self._html
        muted = theme_color("muted")
        border = theme_color("border")
        last_commit = self._format_date(result.last_commit_date) if result.last_commit_date else "Нет данных"
        updated = self._format_date(result.updated_at)
        self.overview.setHtml(
            '<h2 style="margin-top:0;">Основные сведения</h2>'
            '<table style="border:none; border-collapse:collapse; width:100%;">'
            '<tr>'
            f'<td style="border:none; padding:4px 16px 4px 0; color:{muted};">Репозиторий</td>'
            f'<td style="border:none; padding:4px 0;"><code>{h(result.full_name)}</code></td>'
            '</tr>'
            '<tr>'
            f'<td style="border:none; padding:4px 16px 4px 0; color:{muted};">Основная ветка</td>'
            f'<td style="border:none; padding:4px 0;"><code>{h(result.default_branch)}</code></td>'
            '</tr>'
            '<tr>'
            f'<td style="border:none; padding:4px 16px 4px 0; color:{muted};">Последний коммит</td>'
            f'<td style="border:none; padding:4px 0;"><code>{h(last_commit)}</code></td>'
            '</tr>'
            '<tr>'
            f'<td style="border:none; padding:4px 16px 4px 0; color:{muted};">Обновлён</td>'
            f'<td style="border:none; padding:4px 0;"><code>{h(updated)}</code></td>'
            '</tr>'
            '</table>'
            + (f'<p style="margin-top:12px;">{h(result.description)}</p>' if result.description else "")
            + f'<div style="border-top:1px solid {border}; margin-top:12px; padding-top:12px;">'
            '<h3 style="margin-top:0;">Расчёт оценки</h3>'
            f'<p style="color:{muted};">Профиль <span style="color:{theme_color("text")}; font-weight:600;">'
            f'{h(result.evaluation_profile_name)}</span>: {result.health_score} из 100. '
            'Оценка рассчитана по активным требованиям, порогам и весам; недоступные через GitHub данные '
            'не снижают итог. Изменить правила можно по кнопке «Настроить» в карточке оценки.</p>'
            '</div>'
        )
        self.overview_page.languages.set_languages(result.languages)

    def _render_activity(self) -> None:
        if not self.current_result:
            return
        result = self.current_result
        h = self._html
        muted = theme_color("muted")
        self.issues_card.set_count(max(result.open_issue_count, len(result.open_issues)))
        self.issues_card.browser.setHtml(self._list(
            result.open_issues,
            lambda item: (
                f'<a href="{h(item.get("html_url", ""))}">'
                f'<span style="font-weight:600;">#{h(item.get("number", ""))}</span> '
                f'{h(item.get("title", "Без названия"))}</a><br>'
                f'<span style="color:{muted}; font-size:12px;">Создан: '
                f'{h(self._format_date(item.get("created_at")))}</span>'
            ),
            empty_text=self.issues_card.empty_text,
        ))
        self.pulls_card.set_count(max(result.open_pull_request_count, len(result.pull_requests)))
        self.pulls_card.browser.setHtml(self._list(
            result.pull_requests,
            lambda item: (
                f'<a href="{h(item.get("html_url", ""))}">'
                f'<span style="font-weight:600;">#{h(item.get("number", ""))}</span> '
                f'{h(item.get("title", "Без названия"))}</a><br>'
                f'<span style="color:{muted}; font-size:12px;">Автор: '
                f'{h((item.get("user") or {}).get("login", "неизвестен") if isinstance(item.get("user"), dict) else "неизвестен")}'
                f' · {h(self._format_date(item.get("created_at")))}</span>'
            ),
            empty_text=self.pulls_card.empty_text,
        ))

    def _render_community(self) -> None:
        if not self.current_result:
            return
        result = self.current_result
        h = self._html
        muted = theme_color("muted")
        self.contributors_card.set_count(len(result.contributors))
        self.contributors_card.browser.setHtml(self._list(
            result.contributors,
            lambda item: (
                f'<a href="{h(item.get("html_url", ""))}">'
                f'<span style="font-weight:600;">{h(item.get("login", "Неизвестный пользователь"))}</span></a><br>'
                f'<span style="color:{muted}; font-size:12px;">'
                f'Коммитов: {h(item.get("contributions", 0))}</span>'
            ),
            empty_text=self.contributors_card.empty_text,
        ))
        self.releases_card.set_count(len(result.releases))
        self.releases_card.browser.setHtml(self._list(
            result.releases,
            lambda item: (
                f'<a href="{h(item.get("html_url", ""))}">'
                f'<span style="font-weight:600;">'
                f'{h(item.get("name") or item.get("tag_name") or "Без названия")}</span></a><br>'
                f'<span style="color:{muted}; font-size:12px;">'
                f'{h(item.get("tag_name") or "Без тега")} · {h(self._format_date(item.get("published_at")))}</span>'
            ),
            empty_text=self.releases_card.empty_text,
        ))

    @staticmethod
    def _format_duration(hours: float | None) -> str:
        if hours is None:
            return "Недостаточно данных"
        if hours < 24:
            return f"{hours:.1f} ч"
        return f"{hours / 24:.1f} дн."

    def _render_quality(self) -> None:
        if not self.current_result:
            return
        result = self.current_result
        h = self._html
        muted = theme_color("muted")
        success = theme_color("success")
        warning = theme_color("warning")
        danger = theme_color("danger")

        def state(value: bool | None, yes: str = "Есть", no: str = "Нет") -> str:
            if value is None:
                return f'<span style="color:{muted};">Не удалось определить</span>'
            color = success if value else danger
            return f'<span style="color:{color}; font-weight:600;">{h(yes if value else no)}</span>'

        files = "".join(
            f"<p><code>{h(filename)}</code> — {state(present)}</p>"
            for filename, present in result.quality_files.items()
        ) or f'<p style="color:{muted};">Дерево файлов недоступно</p>'
        workflow = result.last_successful_workflow
        workflow_html = f'<span style="color:{muted};">Нет успешных запусков</span>'
        if workflow:
            title = workflow.get("display_title") or workflow.get("name") or "Workflow"
            url = workflow.get("html_url") or ""
            linked_title = f'<a href="{h(url)}">{h(title)}</a>' if url else h(title)
            workflow_html = (
                f'{linked_title}<br>'
                f'<span style="color:{muted}; font-size:12px;">{h(self._format_date(workflow.get("updated_at")))}</span>'
            )
        self.quality_page.standards.browser.setHtml(
            files
            + f'<p><span style="font-weight:600;">GitHub Actions:</span> {state(result.has_actions, "Настроены", "Не найдены")}</p>'
            + f'<p><span style="font-weight:600;">Тесты:</span> {state(result.has_tests, "Найдены", "Не найдены")}</p>'
            + f'<p><span style="font-weight:600;">Документация:</span> {state(result.has_documentation, "Найдена", "Не найдена")}</p>'
            + f'<p><span style="font-weight:600;">Архивирован:</span> {state(not result.is_archived, "Нет", "Да")}</p>'
            + f'<p><span style="font-weight:600;">Основная ветка:</span> <code>{h(result.default_branch)}</code></p>'
            + f'<p><span style="font-weight:600;">Защита ветки:</span> {state(result.default_branch_protected, "Включена", "Выключена")}</p>'
            + f'<p><span style="font-weight:600;">Последний успешный workflow:</span><br>{workflow_html}</p>'
        )

        counts = result.commit_counts
        commits_html = (
            f'<p><span style="font-weight:600;">Коммиты за 30 дней:</span> {h(counts.get(30, 0))}</p>'
            f'<p><span style="font-weight:600;">Коммиты за 90 дней:</span> {h(counts.get(90, 0))}</p>'
            f'<p><span style="font-weight:600;">Коммиты за 365 дней:</span> {h(counts.get(365, 0))}</p>'
            if counts
            else f'<p style="color:{muted};">Статистика коммитов недоступна</p>'
        )
        self.quality_page.activity.browser.setHtml(
            commits_html
            + f'<p><span style="font-weight:600;">Открытые issues:</span> {h(result.open_issue_count)}</p>'
            + f'<p><span style="font-weight:600;">Открытые pull requests:</span> {h(result.open_pull_request_count)}</p>'
            + f'<p><span style="font-weight:600;">Среднее закрытие issue:</span> {h(self._format_duration(result.average_issue_close_hours))}</p>'
            + f'<p><span style="font-weight:600;">Среднее слияние PR:</span> {h(self._format_duration(result.average_pull_merge_hours))}</p>'
            + f'<p style="color:{muted}; font-size:12px;">Средние значения рассчитаны по последним 100 закрытым элементам</p>'
        )

        if result.dependency_status == "available":
            dependency_rows = "".join(
                f'<p><code>{h(item.get("name", "Пакет"))}</code> '
                f'<span style="color:{muted};">{h(item.get("version", "—"))}</span></p>'
                for item in result.dependencies[:25]
            ) or f'<p style="color:{muted};">Зависимости не обнаружены</p>'
            dependency_intro = f'<p><span style="font-weight:600;">Всего зависимостей:</span> {h(result.dependency_count)}</p>'
        elif result.dependency_status == "permission_required":
            dependency_intro = f'<p style="color:{warning};">Для dependency graph токену требуется разрешение Contents: read</p>'
            dependency_rows = ""
        else:
            dependency_intro = f'<p style="color:{muted};">Dependency graph недоступен или не включён</p>'
            dependency_rows = ""
        updates = "Не удалось определить" if result.dependabot_update_count is None else str(result.dependabot_update_count)
        self.quality_page.dependencies.browser.setHtml(
            dependency_intro
            + f'<p><span style="font-weight:600;">Открытые обновления Dependabot:</span> {h(updates)}</p>'
            + dependency_rows
        )

        if result.dependabot_status == "available":
            alerts_html = self._list(
                result.dependabot_alerts,
                lambda item: (
                    f'<a href="{h(item.get("html_url", ""))}">'
                    f'<span style="font-weight:600;">{h(item.get("package", "Пакет"))}</span></a> '
                    f'<span style="color:{danger}; font-weight:600;">{h(item.get("severity", "unknown"))}</span><br>'
                    f'{h(item.get("summary", ""))}<br>'
                    f'<span style="color:{muted}; font-size:12px;">Исправление: '
                    f'{h(item.get("patched_version", "—"))}</span>'
                ),
                empty_text="Известных уязвимостей не обнаружено",
            )
            security_intro = f'<p><span style="font-weight:600;">Открытые известные уязвимости:</span> {h(len(result.dependabot_alerts))}</p>'
        elif result.dependabot_status == "permission_required":
            security_intro = f'<p style="color:{warning};">Токену требуется разрешение Dependabot alerts: read</p>'
            alerts_html = ""
        else:
            security_intro = f'<p style="color:{muted};">Dependabot alerts недоступны или отключены</p>'
            alerts_html = ""
        self.quality_page.security.browser.setHtml(
            f'<p><span style="font-weight:600;">Файл конфигурации:</span> {state(result.dependabot_configured, "Найден", "Не найден")}</p>'
            + security_intro
            + alerts_html
        )
