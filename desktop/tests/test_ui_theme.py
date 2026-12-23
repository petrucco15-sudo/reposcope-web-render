from pathlib import Path
import xml.etree.ElementTree as ET

import pytest
from PySide6.QtCore import QEvent, QPointF, Qt
from PySide6.QtGui import QEnterEvent, QPalette
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication, QDialogButtonBox, QGraphicsOpacityEffect

from models.repository import RepositoryAnalysis
from ui.components import AnimatedSelectionIndicator
from ui.main_window import MainWindow
from ui.theme import (
    COLORS,
    DARK_COLORS,
    LIGHT_COLORS,
    apply_application_theme,
    apply_theme,
    build_palette,
    get_document_css,
    get_palette_colors,
    get_stylesheet,
    get_theme_mode,
    health_accent,
)


@pytest.fixture
def window():
    app = QApplication.instance() or QApplication([])
    apply_application_theme(app)
    widget = MainWindow()
    widget.show()
    app.processEvents()
    yield widget
    widget.close()


@pytest.mark.parametrize("score,key", [(0, "danger"), (39, "danger"), (40, "warning"),
                                      (74, "warning"), (75, "success"), (100, "success")])
def test_health_color_thresholds(score, key):
    assert health_accent(score)[1] == COLORS[key]
    assert health_accent(score, mode="dark")[1] == DARK_COLORS[key]
    assert health_accent(score, mode="light")[1] == LIGHT_COLORS[key]


def test_dark_and_light_palette_tokens_match_github_primer():
    dark = get_palette_colors("dark")
    light = get_palette_colors("light")

    assert dark["header"] == "#010409"
    assert dark["background"] == "#0D1117"
    assert dark["surface"] == "#151B23"
    assert dark["control"] == "#212830"
    assert dark["surface_hover"] == "#2A313C"
    assert dark["border"] == "#30363D"
    assert dark["border_strong"] == "#484F58"
    assert dark["text"] == "#F0F6FC"
    assert dark["text_secondary"] == "#9198A1"
    assert dark["muted"] == "#7D8590"
    assert dark["primary"] == "#238636"
    assert dark["primary_hover"] == "#2EA043"
    assert dark["primary_text"] == "#FFFFFF"
    assert dark["blue"] == "#4493F8"
    assert dark["tab_indicator"] == "#F78166"
    assert (dark["success"], dark["warning"], dark["danger"]) == ("#3FB950", "#D29922", "#F85149")

    assert light["header"] == "#F6F8FA"
    assert light["background"] == "#FFFFFF"
    assert light["surface"] == "#FFFFFF"
    assert light["control"] == "#F6F8FA"
    assert light["surface_hover"] == "#EAEEF2"
    assert light["border"] == "#D1D9E0"
    assert light["border_strong"] == "#8C959F"
    assert light["text"] == "#1F2328"
    assert light["text_secondary"] == "#59636E"
    assert light["muted"] == "#656D76"
    assert light["primary"] == "#1F883D"
    assert light["primary_hover"] == "#1A7F37"
    assert light["primary_text"] == "#FFFFFF"
    assert light["blue"] == "#0969DA"
    assert light["tab_indicator"] == "#FD8C73"
    assert (light["success"], light["warning"], light["danger"]) == ("#1A7F37", "#9A6700", "#CF222E")


@pytest.mark.parametrize("mode,colors", [("dark", DARK_COLORS), ("light", LIGHT_COLORS)])
def test_stylesheets_enforce_github_primer_and_unslop_craft(mode, colors):
    qss = get_stylesheet(mode)
    lowered = qss.lower()

    assert "gradient" not in lowered
    assert "box-shadow" not in lowered
    assert "font-weight: 700" not in lowered
    assert "font-weight: 800" not in lowered
    assert "font-weight: 900" not in lowered

    assert f"background: {colors['background']};" in qss
    assert f"background: {colors['surface']};" in qss
    assert f"background: {colors['primary']};" in qss
    assert f"background: {colors['primary_hover']};" in qss
    assert f"border-bottom: 2px solid {colors['tab_indicator']};" in qss
    for selector in (
        "QTabBar::tab:selected",
        "QScrollBar:vertical",
        "QScrollBar:horizontal",
        "QLineEdit",
        "QComboBox",
        "QSpinBox",
        "QTableWidget",
        "QProgressBar",
    ):
        assert selector in qss

    doc_css = get_document_css(mode)
    assert colors["text"] in doc_css
    assert colors["blue"] in doc_css
    assert colors["border"] in doc_css


def test_apply_application_theme_switches_between_light_and_dark():
    app = QApplication.instance() or QApplication([])
    try:
        assert apply_theme(app, "light") == "light"
        assert get_theme_mode() == "light"
        assert COLORS["background"] == "#FFFFFF"
        assert app.property("themeMode") == "light"
        assert app.palette().color(QPalette.ColorRole.Window).name().upper() == "#FFFFFF"
        assert "#1F883D" in app.styleSheet()
        assert "#FD8C73" in app.styleSheet()

        palette_dark = build_palette("dark")
        assert palette_dark.color(QPalette.ColorRole.Window).name().upper() == "#0D1117"
        assert palette_dark.color(QPalette.ColorRole.Link).name().upper() == "#4493F8"
    finally:
        apply_application_theme(app, "dark")

    assert get_theme_mode() == "dark"
    assert COLORS["background"] == "#0D1117"
    assert app.property("themeMode") == "dark"
    assert "#238636" in app.styleSheet()
    assert "#F78166" in app.styleSheet()


def test_invalid_theme_mode_raises_value_error():
    with pytest.raises(ValueError):
        get_stylesheet("neon")
    with pytest.raises(ValueError):
        get_palette_colors("midnight")


def test_logo_svg_is_flat_primer_blue_scope_mark():
    svg_path = Path(__file__).resolve().parents[1] / "assets" / "github-repository-analyzer-logo.svg"
    content = svg_path.read_text(encoding="utf-8")
    lowered = content.lower()

    assert "#4493f8" in lowered
    assert "#2f81f7" in lowered
    for forbidden in ("lineargradient", "radialgradient", "filter", "fedropshadow"):
        assert forbidden not in lowered

    root = ET.fromstring(content)
    assert root.tag.endswith("svg")


def result(score=80):
    return RepositoryAnalysis(
        owner="owner", name="repo", full_name="owner/<b>repo</b>",
        description="<img src='file:///private'> & description", stars=12345, forks=321,
        updated_at="2026-09-21T10:20:30Z", last_commit_date=None,
        health_score=score, languages={"Python": 900, "<script>language</script>": 100},
        open_issue_count=17, open_pull_request_count=4,
        commit_counts={30: 12, 90: 37, 365: 140},
        average_issue_close_hours=36, average_pull_merge_hours=12,
        quality_files={"LICENSE": True, "SECURITY.md": False},
        has_actions=True, has_tests=True, has_documentation=True,
        default_branch="main", default_branch_protected=True,
        dependency_status="available", dependency_count=1,
        dependencies=[{"name": "safe<script>", "version": "1.2.3"}],
        dependabot_configured=True, dependabot_update_count=2,
        dependabot_status="available",
        dependabot_alerts=[{"package": "unsafe<img>", "severity": "high", "summary": "escaped <b>",
                            "patched_version": "2.0", "html_url": "https://github.com/owner/repo/security/dependabot/1"}],
    )


def test_cards_follow_results_and_preserve_escaped_text(window):
    assert window.metrics_panel.isHidden()
    window.show_result(result())
    assert not window.metrics_panel.isHidden()
    assert window.health_card.value_label.text() == f"{window.current_result.health_score} / 100"
    assert window.health_card.profile_label.text() == "Open Source"
    assert window.stars_card.value_label.text() == "12 345"
    assert window.updated_card.value_label.text() == "21.09.2026"
    assert "owner/<b>repo</b>" in window.overview.toPlainText()
    assert "&lt;img" in window.overview.toHtml()


def test_health_card_is_inactive_until_analysis_result(window):
    assert not window.health_card.is_interactive()
    assert window.health_card.interaction_hint.isHidden()

    QTest.mouseClick(window.health_card, Qt.MouseButton.LeftButton)
    QApplication.processEvents()

    assert window._health_dialog is None


def test_health_card_opens_one_reusable_details_dialog(window):
    window.show_result(result())
    QApplication.processEvents()
    assert window.health_card.is_interactive()
    assert not window.health_card.interaction_hint.isHidden()
    assert window.health_card.cursor().shape() == Qt.CursorShape.PointingHandCursor

    QTest.mouseClick(window.health_card, Qt.MouseButton.LeftButton)
    QApplication.processEvents()
    dialog = window._health_dialog
    assert dialog is not None and dialog.isVisible()
    text = dialog.browser.toPlainText()
    for category in ("Свежесть проекта", "Автоматические тесты", "Лицензия", "Известные уязвимости"):
        assert category in text
    assert "Рекомендация:" in text
    assert "Требование:" in text

    QTest.mouseClick(window.health_card, Qt.MouseButton.LeftButton)
    QApplication.processEvents()
    assert window._health_dialog is dialog

    QTest.keyClick(dialog, Qt.Key.Key_Escape)
    QApplication.processEvents()
    assert not dialog.isVisible()


def test_criteria_can_be_selected_before_analysis(window):
    QTest.mouseClick(window.criteria_button, Qt.MouseButton.LeftButton)
    QApplication.processEvents()
    dialog = window._evaluation_dialog
    assert dialog is not None and dialog.isVisible()
    assert len(dialog._controls) == 12

    dialog.profile_combo.setCurrentIndex(dialog.profile_combo.findData("study"))
    apply_button = dialog.buttons.button(QDialogButtonBox.StandardButton.Apply)
    QTest.mouseClick(apply_button, Qt.MouseButton.LeftButton)
    assert window.evaluation_profile.name == "Учебный проект"


def test_custom_criteria_recalculate_open_result_without_new_request(window):
    window.show_result(result())
    window._show_evaluation_settings()
    dialog = window._evaluation_dialog
    for key, (enabled, _target, weight, _item) in dialog._controls.items():
        enabled.setChecked(key == "tests")
        weight.setValue(100 if key == "tests" else 0)

    apply_button = dialog.buttons.button(QDialogButtonBox.StandardButton.Apply)
    QTest.mouseClick(apply_button, Qt.MouseButton.LeftButton)
    QApplication.processEvents()

    assert window.current_result.health_score == 100
    assert window.current_result.evaluation_profile_name.endswith("· свой")
    assert window.health_card.value_label.text() == "100 / 100"


def test_metrics_reflow_without_losing_cards_or_controls(window):
    window.show_result(result())
    app = QApplication.instance()
    for width, columns in ((1120, 4), (720, 2), (1120, 4)):
        window.resize(width, 820)
        app.processEvents()
        assert window._metric_columns == columns
        assert window.metrics_layout.count() == 4
        assert window.tabs.height() > 150
        for card in window.metric_cards:
            assert card.geometry().right() <= window.metrics_panel.width()


def test_loading_controls_restore_after_operation(window):
    window._set_busy(True)
    assert window.progress_bar.isVisible()
    assert window.cancel_button.isVisible()
    assert not window.analyze_button.isEnabled()
    window._set_busy(False)
    assert window.progress_bar.isHidden()
    assert window.cancel_button.isHidden()
    assert window.analyze_button.isEnabled()


@pytest.mark.parametrize("value", [None, "now", "<b>bad date</b>"])
def test_invalid_date_has_readable_fallback(value):
    assert MainWindow._format_date(value) == "Нет данных"


def test_readme_keeps_quotes_code_and_safe_html(window):
    from PySide6.QtGui import QTextFormat

    window._render_readme("> A quoted paragraph\n\n```python\nprint('hello')\n```\n\n<img src='file:///private'>")
    document = window.readme.document()
    assert document.begin().blockFormat().intProperty(QTextFormat.Property.BlockQuoteLevel) == 1
    block = document.begin()
    while block.isValid() and "print(" not in block.text():
        block = block.next()
    assert block.isValid()
    assert block.blockFormat().background().color().name().upper() == COLORS["surface_nested"]
    assert "&lt;img" in document.toHtml()


def test_readme_table_remains_readable(window):
    from PySide6.QtGui import QTextTable

    window._render_readme("| Feature | Status |\n| --- | --- |\n| Analysis | Ready |")
    table = next(frame for frame in window.readme.document().rootFrame().childFrames()
                 if isinstance(frame, QTextTable))
    assert table.rows() == 2
    assert table.columns() == 2
    assert table.cellAt(0, 0).firstCursorPosition().block().text() == "Feature"
    assert table.format().borderBrush().color().name().upper() == COLORS["border"]


def test_dashboard_switches_between_three_responsive_modes(window):
    from PySide6.QtCore import Qt

    app = QApplication.instance()
    for width, mode in ((1380, "wide"), (980, "medium"), (700, "narrow")):
        window.resize(width, 900)
        app.processEvents()
        assert window._layout_mode == mode
    assert window.navigation.isHidden()
    assert not window.bottom_navigation.isHidden()
    assert window.activity_page.splitter.orientation() == Qt.Orientation.Vertical


def test_navigation_controls_the_shared_page_stack(window):
    window.show_result(result())
    window._show_page(2)
    assert window.page_stack.currentIndex() == 2
    assert window.navigation.buttons[2].isChecked()
    assert window.bottom_navigation.buttons[2].isChecked()


def test_readme_mode_hides_repository_dashboard(window):
    window.show_result(result())
    assert window.repository_header.isVisible()
    assert window.metrics_panel.isVisible()
    window._show_page(4)
    assert window.page_stack.currentWidget() is window.readme
    assert window.repository_header.isHidden()
    assert window.metrics_panel.isHidden()
    window._show_page(0)
    assert window.repository_header.isVisible()
    assert window.metrics_panel.isVisible()


def test_quality_page_shows_new_metrics_and_escapes_github_data(window):
    window.show_result(result())
    window._show_page(3)
    assert window.page_stack.currentWidget() is window.quality_page
    assert "Коммиты за 30 дней: 12" in window.quality_page.activity.browser.toPlainText()
    assert "Открытые issues: 17" in window.quality_page.activity.browser.toPlainText()
    assert "Открытые pull requests: 4" in window.quality_page.activity.browser.toPlainText()
    assert "safe<script>" in window.quality_page.dependencies.browser.toPlainText()
    assert "&lt;script&gt;" in window.quality_page.dependencies.browser.toHtml()
    assert "&lt;img&gt;" in window.quality_page.security.browser.toHtml()


def test_analyze_and_cancel_share_one_fixed_action_slot(window):
    assert window.top_bar.action_stack.currentWidget() is window.analyze_button
    width = window.top_bar.action_stack.width()
    window._set_busy(True)
    assert window.top_bar.action_stack.currentWidget() is window.cancel_button
    assert window.top_bar.action_stack.width() == width
    window._set_busy(False)
    assert window.top_bar.action_stack.currentWidget() is window.analyze_button


def test_each_paginated_list_owns_its_load_more_button(window):
    assert window.more_issues_button.parentWidget() is window.issues_card
    assert window.more_pulls_button.parentWidget() is window.pulls_card
    assert window.more_contributors_button.parentWidget() is window.contributors_card
    assert window.more_releases_button.parentWidget() is window.releases_card


def test_page_transition_skips_initial_and_current_page_then_tracks_direction(window):
    stack = window.page_stack
    stack._duration = 40
    assert stack.currentIndex() == 0
    assert stack.transition_count == 0

    window._show_page(0)
    assert stack.transition_count == 0
    assert not stack.is_animating()

    window._show_page(1)
    assert stack.currentIndex() == 1
    assert stack.last_direction == 1
    assert stack.is_animating()
    assert stack._incoming.geometry().x() > stack.contentsRect().x()
    QTest.qWait(70)

    window._show_page(0)
    assert stack.currentIndex() == 0
    assert stack.last_direction == -1
    assert stack._incoming.geometry().x() < stack.contentsRect().x()
    QTest.qWait(70)
    assert not stack.is_animating()


def test_rapid_navigation_finishes_current_transition_and_uses_latest_target(window):
    stack = window.page_stack
    stack._duration = 45
    window._show_page(1)
    window._show_page(2)
    window._show_page(4)

    assert stack.currentIndex() == 4
    assert stack.last_direction == 1
    QTest.qWait(80)
    QApplication.processEvents()
    assert not stack.is_animating()
    assert stack.currentWidget() is window.readme
    assert sum(stack.widget(index).isVisible() for index in range(stack.count())) == 1


def test_navigation_menus_stay_synchronised_and_indicator_tracks_selection(window):
    window.page_stack._duration = 30
    window._show_page(3)
    QTest.qWait(50)

    assert window.navigation.buttons[3].isChecked()
    assert window.bottom_navigation.buttons[3].isChecked()
    window.navigation.sync_indicator()
    window.bottom_navigation.sync_indicator()
    rail_button = window.navigation.buttons[3].geometry()
    bottom_button = window.bottom_navigation.buttons[3].geometry()
    assert window.navigation.indicator.geometry() == rail_button
    assert window.bottom_navigation.indicator.geometry() == bottom_button


def test_responsive_navigation_preserves_page_without_starting_page_transition(window):
    stack = window.page_stack
    stack._duration = 30
    window._show_page(2)
    QTest.qWait(50)
    transitions = stack.transition_count

    window.resize(700, 860)
    QApplication.processEvents()
    assert stack.currentIndex() == 2
    assert stack.transition_count == transitions
    assert window.navigation.isHidden()
    assert window.bottom_navigation.isVisible()
    assert window.bottom_navigation.buttons[2].isChecked()

    window.resize(1200, 860)
    QApplication.processEvents()
    assert stack.currentIndex() == 2
    assert stack.transition_count == transitions
    assert window.navigation.isVisible()
    assert window.bottom_navigation.isHidden()
    assert window.navigation.buttons[2].isChecked()


def test_disabled_animations_switch_immediately(window):
    stack = window.page_stack
    window.set_animations_enabled(False)
    transitions = stack.transition_count
    window._show_page(3)

    assert stack.currentIndex() == 3
    assert stack.currentWidget() is window.quality_page
    assert stack.transition_count == transitions
    assert not stack.is_animating()
    assert window.navigation.indicator.geometry() == window.navigation.buttons[3].geometry()


def test_transitions_reuse_pages_and_one_opacity_effect_per_page(window):
    stack = window.page_stack
    stack._duration = 30
    pages = tuple(stack.widget(index) for index in range(stack.count()))
    effects = tuple(page.graphicsEffect() for page in pages)
    assert len(stack._effects) == stack.count()
    assert len({id(effect) for effect in effects}) == stack.count()
    assert all(isinstance(effect, QGraphicsOpacityEffect) for effect in effects)

    window._show_page(1)
    window._show_page(4)
    window._show_page(2)
    QTest.qWait(50)

    assert tuple(stack.widget(index) for index in range(stack.count())) == pages
    assert tuple(page.graphicsEffect() for page in pages) == effects
    assert len(stack._effects) == stack.count()


def test_each_navigation_owns_exactly_one_shared_indicator(window):
    for menu in (window.navigation, window.bottom_navigation):
        indicators = menu.findChildren(AnimatedSelectionIndicator)
        assert indicators == [menu.indicator]
        assert menu.indicator.testAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)


def test_shared_indicator_moves_vertically_in_rail_and_horizontally_at_bottom(window):
    rail = window.navigation
    rail.set_current(0, animate=False)
    rail_start = rail.indicator.geometry()
    rail.set_current(2, animate=False)
    rail_end = rail.indicator.geometry()
    assert rail_end == rail.buttons[2].geometry()
    assert rail_end.y() != rail_start.y()
    assert rail_end.x() == rail_start.x()
    assert rail_end.width() == rail_start.width()

    window.resize(700, 860)
    QApplication.processEvents()
    bottom = window.bottom_navigation
    bottom.set_current(0, animate=False)
    bottom_start = bottom.indicator.geometry()
    bottom.set_current(2, animate=False)
    bottom_end = bottom.indicator.geometry()
    assert bottom_end == bottom.buttons[2].geometry()
    assert bottom_end.x() != bottom_start.x()
    assert bottom_end.y() == bottom_start.y()
    assert bottom_end.height() == bottom_start.height()


def test_fast_selection_retargets_one_indicator_from_its_current_geometry(window):
    menu = window.navigation
    menu.set_current(0, animate=False)
    menu.set_current(1, animate=True)
    QTest.qWait(80)
    QApplication.processEvents()
    current_geometry = menu.indicator.geometry()

    menu.set_current(4, animate=True)
    assert menu.indicator.last_start_geometry == current_geometry
    assert len(menu.findChildren(AnimatedSelectionIndicator)) == 1
    QTest.qWait(360)
    assert menu.indicator.geometry() == menu.buttons[4].geometry()


def test_hover_animates_only_unselected_text_and_keeps_page_and_indicator(window):
    menu = window.navigation
    menu.set_current(0, animate=False)
    button = menu.buttons[1]
    initial_color = button._current_text_color.name()
    indicator_geometry = menu.indicator.geometry()
    page_index = window.page_stack.currentIndex()

    QApplication.sendEvent(button, QEnterEvent(QPointF(), QPointF(), QPointF()))
    QTest.qWait(180)
    assert button._hover_progress > 0.95
    assert button._current_text_color.name() != initial_color
    assert menu.indicator.geometry() == indicator_geometry
    assert window.page_stack.currentIndex() == page_index

    QApplication.sendEvent(button, QEvent(QEvent.Type.Leave))
    QTest.qWait(180)
    assert button._hover_progress < 0.05
    assert button._current_text_color.name() == initial_color
    assert menu.indicator.geometry() == indicator_geometry


def test_resize_places_active_indicator_exactly_under_selected_button(window):
    window._show_page(2)
    QTest.qWait(300)

    window.resize(700, 860)
    QApplication.processEvents()
    assert window.bottom_navigation.indicator.geometry() == window.bottom_navigation.buttons[2].geometry()
    assert window.navigation.isHidden()

    window.resize(1200, 860)
    QApplication.processEvents()
    assert window.navigation.indicator.geometry() == window.navigation.buttons[2].geometry()
    assert window.bottom_navigation.isHidden()
