"""RepoScope GitHub Primer Dark & Light theme and Markdown styling."""

from __future__ import annotations

from PySide6.QtGui import (
    QColor,
    QFont,
    QPalette,
    QTextCharFormat,
    QTextCursor,
    QTextDocument,
    QTextFormat,
    QTextFrameFormat,
    QTextTable,
)
from PySide6.QtWidgets import QApplication


DEFAULT_THEME = "dark"

FONT_FAMILIES: tuple[str, ...] = (
    "Segoe UI Variable",
    "Segoe UI",
    "Inter",
    "Noto Sans",
    "Liberation Sans",
    "Arial",
)
MONO_FONT_FAMILIES: tuple[str, ...] = (
    "JetBrains Mono",
    "Cascadia Code",
    "Consolas",
    "Liberation Mono",
    "monospace",
)

_FONT_STACK_QSS = ", ".join(f'"{family}"' for family in FONT_FAMILIES)
_MONO_STACK_QSS = ", ".join(
    f'"{family}"' if family != "monospace" else family for family in MONO_FONT_FAMILIES
)
_FONT_STACK_CSS = ", ".join(f"'{family}'" for family in FONT_FAMILIES) + ", sans-serif"
_MONO_STACK_CSS = ", ".join(
    f"'{family}'" if family != "monospace" else family for family in MONO_FONT_FAMILIES
)

# GitHub Primer Dark Default tokens (Unslop craft: crisp hairlines, zero glow).
DARK_COLORS: dict[str, str] = {
    "header": "#010409",
    "background": "#0D1117",
    "panel": "#010409",
    "surface": "#151B23",
    "surface_nested": "#212830",
    "surface_hover": "#2A313C",
    "control": "#212830",
    "control_hover": "#2A313C",
    "control_pressed": "#151B23",
    "border": "#30363D",
    "border_hover": "#484F58",
    "border_strong": "#484F58",
    "text": "#F0F6FC",
    "text_secondary": "#9198A1",
    "muted": "#7D8590",
    "primary": "#238636",
    "primary_hover": "#2EA043",
    "primary_pressed": "#196C2E",
    "primary_text": "#FFFFFF",
    "blue": "#4493F8",
    "blue_hover": "#1F6FEB",
    "accent": "#4493F8",
    "tab_indicator": "#F78166",
    "nav_hover": "#F0F6FC",
    "nav_indicator": "#212830",
    "nav_indicator_border": "#30363D",
    "badge_bg": "#172334",
    "badge_border": "#264C7E",
    "success": "#3FB950",
    "warning": "#D29922",
    "danger": "#F85149",
    "danger_hover": "#DA3633",
    "purple": "#A371F7",
    "disabled_text": "#6E7681",
    "disabled_bg": "#151B23",
    "disabled_border": "#212830",
    "scrollbar": "#30363D",
    "scrollbar_hover": "#484F58",
    "selection_bg": "#1F6FEB",
    "selection_text": "#FFFFFF",
}

# GitHub Primer Light Default tokens.
LIGHT_COLORS: dict[str, str] = {
    "header": "#F6F8FA",
    "background": "#FFFFFF",
    "panel": "#F6F8FA",
    "surface": "#FFFFFF",
    "surface_nested": "#F6F8FA",
    "surface_hover": "#EAEEF2",
    "control": "#F6F8FA",
    "control_hover": "#EAEEF2",
    "control_pressed": "#DCE3EA",
    "border": "#D1D9E0",
    "border_hover": "#8C959F",
    "border_strong": "#8C959F",
    "text": "#1F2328",
    "text_secondary": "#59636E",
    "muted": "#656D76",
    "primary": "#1F883D",
    "primary_hover": "#1A7F37",
    "primary_pressed": "#116329",
    "primary_text": "#FFFFFF",
    "blue": "#0969DA",
    "blue_hover": "#0550AE",
    "accent": "#0969DA",
    "tab_indicator": "#FD8C73",
    "nav_hover": "#1F2328",
    "nav_indicator": "#EAEEF2",
    "nav_indicator_border": "#D1D9E0",
    "badge_bg": "#DDF4FF",
    "badge_border": "#80CCFF",
    "success": "#1A7F37",
    "warning": "#9A6700",
    "danger": "#CF222E",
    "danger_hover": "#A40E26",
    "purple": "#8250DF",
    "disabled_text": "#8C959F",
    "disabled_bg": "#F6F8FA",
    "disabled_border": "#D1D9E0",
    "scrollbar": "#C5CED6",
    "scrollbar_hover": "#8C959F",
    "selection_bg": "#DDF4FF",
    "selection_text": "#1F2328",
}

THEMES: dict[str, dict[str, str]] = {
    "dark": DARK_COLORS,
    "light": LIGHT_COLORS,
}

# Live active token dictionary (updated in place by apply_application_theme).
COLORS: dict[str, str] = dict(DARK_COLORS)
_CURRENT_THEME: str = DEFAULT_THEME

# A single switch disables every decorative navigation animation. Page changes
# and responsive navigation remain fully functional when it is False.
ANIMATIONS_ENABLED = True
NAVIGATION_ANIMATION_MS = 220
NAVIGATION_INDICATOR_MS = 320
NAVIGATION_HOVER_MS = 150
PAGE_TRANSITION_MS = 280


def _normalize_mode(mode: str | None) -> str:
    if mode is None:
        return _CURRENT_THEME
    normalized = str(mode).strip().lower()
    if normalized not in THEMES:
        raise ValueError(f"Unsupported theme mode {mode!r}; expected one of {tuple(THEMES)}")
    return normalized


def get_theme_mode() -> str:
    """Return the currently active theme mode ('dark' or 'light')."""
    return _CURRENT_THEME


def get_palette_colors(mode: str = DEFAULT_THEME) -> dict[str, str]:
    """Return a copy of the GitHub Primer token map for the requested mode."""
    return dict(THEMES[_normalize_mode(mode)])


def get_stylesheet(mode: str = DEFAULT_THEME) -> str:
    """Build the GitHub Primer Qt stylesheet for dark or light mode."""
    normalized = _normalize_mode(mode)
    c = THEMES[normalized]
    is_light = normalized == "light"
    gh_bg = "#1F2328" if is_light else "#F0F6FC"
    gh_bg_hover = "#32383F" if is_light else "#FFFFFF"
    gh_bg_pressed = "#0D1117" if is_light else "#D8E1EA"
    gh_fg = "#FFFFFF" if is_light else "#0D1117"
    gh_connected_bg = "#FFFFFF" if is_light else "#161B22"
    gh_connected_hover = "#F6F8FA" if is_light else "#212830"
    gh_connected_border = "#1A7F37" if is_light else "#3FB950"
    return f"""
QMainWindow, QDialog {{
    background: {c['background']};
    color: {c['text']};
}}
QWidget {{
    color: {c['text']};
    font-family: {_FONT_STACK_QSS};
    font-size: 14px;
    font-weight: 400;
}}
QWidget#appRoot, QWidget#workspace, QStackedWidget#pageStack {{
    background: {c['background']};
}}
QFrame#navigationRail {{
    background: {c['panel']};
    border-right: 1px solid {c['border']};
}}
QLabel#brandMark {{
    min-width: 32px;
    max-width: 32px;
    min-height: 32px;
    max-height: 32px;
    color: {c['primary_text']};
    background: {c['blue']};
    border-radius: 6px;
    font-family: {_MONO_STACK_QSS};
    font-size: 16px;
    font-weight: 600;
}}
QLabel#brandTitle {{
    color: {c['text']};
    font-size: 15px;
    font-weight: 600;
}}
QLabel#brandCaption, QLabel#railFooter, QLabel#mutedLabel {{
    color: {c['muted']};
    font-size: 12px;
    font-weight: 400;
}}
QLabel#railSection, QLabel#repositoryEyebrow {{
    color: {c['text_secondary']};
    font-size: 11px;
    font-weight: 600;
}}
QPushButton#navButton {{
    min-height: 40px;
    padding: 0 12px;
    text-align: left;
    color: {c['muted']};
    background: transparent;
    border: 1px solid transparent;
    border-radius: 6px;
    font-weight: 500;
}}
QFrame#bottomNavigation {{
    background: {c['panel']};
    border-top: 1px solid {c['border']};
}}
QFrame#navSelectionIndicator {{
    background: {c['nav_indicator']};
    border: 1px solid {c['nav_indicator_border']};
    border-radius: 6px;
}}
QFrame#bottomNavigation QFrame#navSelectionIndicator {{
    background: {c['nav_indicator']};
    border: 1px solid {c['nav_indicator_border']};
    border-top: 2px solid {c['tab_indicator']};
    border-radius: 6px;
}}
QPushButton#bottomNavButton {{
    min-height: 52px;
    padding: 4px;
    color: {c['muted']};
    background: transparent;
    border: none;
    border-top: 2px solid transparent;
    border-radius: 0;
    font-size: 12px;
    font-weight: 500;
}}
QFrame#topBar, QFrame#repositoryHeader, QFrame#healthCard, QFrame#metricCard,
QFrame#contentCard, QFrame#listCard {{
    background: {c['surface']};
    border: 1px solid {c['border']};
    border-radius: 8px;
}}
QFrame#healthCard[interactive="true"]:hover {{
    background: {c['surface_hover']};
    border-color: {c['border_strong']};
}}
QFrame#healthCard[interactive="true"]:focus {{
    border-color: {c['blue']};
}}
QTabWidget::pane {{
    border: 1px solid {c['border']};
    border-radius: 8px;
    background: {c['surface']};
    margin-top: -1px;
}}
QTabBar {{
    background: transparent;
    qproperty-drawBase: 0;
}}
QTabBar::tab {{
    min-height: 36px;
    padding: 8px 16px;
    margin-right: 4px;
    color: {c['text_secondary']};
    background: transparent;
    border: none;
    border-bottom: 2px solid transparent;
    font-weight: 500;
}}
QTabBar::tab:hover:!selected {{
    color: {c['text']};
    background: {c['surface_hover']};
    border-top-left-radius: 6px;
    border-top-right-radius: 6px;
}}
QTabBar::tab:selected {{
    color: {c['text']};
    background: transparent;
    border-bottom: 2px solid {c['tab_indicator']};
    font-weight: 600;
}}
QTabBar::tab:disabled {{
    color: {c['disabled_text']};
}}
QLineEdit {{
    min-height: 36px;
    padding: 0 12px;
    color: {c['text']};
    background: {c['control']};
    border: 1px solid {c['border']};
    border-radius: 6px;
    selection-background-color: {c['selection_bg']};
    selection-color: {c['selection_text']};
}}
QLineEdit:hover {{
    border-color: {c['border_strong']};
}}
QLineEdit:focus {{
    background: {c['surface']};
    border-color: {c['blue']};
}}
QLineEdit:disabled {{
    color: {c['disabled_text']};
    background: {c['disabled_bg']};
    border-color: {c['disabled_border']};
}}
QPushButton {{
    min-height: 36px;
    padding: 0 16px;
    color: {c['text']};
    background: {c['control']};
    border: 1px solid {c['border']};
    border-radius: 6px;
    font-weight: 500;
}}
QPushButton:hover {{
    background: {c['control_hover']};
    border-color: {c['border_strong']};
}}
QPushButton:pressed {{
    background: {c['control_pressed']};
}}
QPushButton:focus {{
    border-color: {c['blue']};
}}
QPushButton:disabled {{
    color: {c['disabled_text']};
    background: {c['disabled_bg']};
    border-color: {c['disabled_border']};
}}
QPushButton#primaryButton {{
    color: {c['primary_text']};
    background: {c['primary']};
    border: 1px solid {c['primary']};
    font-weight: 500;
}}
QPushButton#primaryButton:hover {{
    background: {c['primary_hover']};
    border-color: {c['primary_hover']};
}}
QPushButton#primaryButton:pressed {{
    background: {c['primary_pressed']};
    border-color: {c['primary_pressed']};
}}
QPushButton#primaryButton:focus {{
    border-color: {c['blue']};
}}
QPushButton#primaryButton:disabled {{
    color: {c['disabled_text']};
    background: {c['disabled_bg']};
    border-color: {c['disabled_border']};
}}
QPushButton#cancelButton {{
    color: {c['primary_text']};
    background: {c['danger']};
    border: 1px solid {c['danger']};
    font-weight: 500;
}}
QPushButton#cancelButton:hover {{
    background: {c['danger_hover']};
    border-color: {c['danger_hover']};
}}
QPushButton#secondaryButton, QPushButton#loadMoreButton {{
    color: {c['blue']};
    background: {c['control']};
    border: 1px solid {c['border']};
}}
QPushButton#secondaryButton:hover, QPushButton#loadMoreButton:hover {{
    background: {c['control_hover']};
    border-color: {c['border_strong']};
}}
QPushButton#linkButton {{
    min-height: 28px;
    padding: 0 8px;
    color: {c['blue']};
    background: transparent;
    border: none;
    border-radius: 6px;
    font-weight: 500;
}}
QPushButton#linkButton:hover {{
    color: {c['blue']};
    background: {c['surface_hover']};
}}
QPushButton#iconButton, QPushButton#themeToggleButton {{
    min-width: 36px;
    max-width: 36px;
    min-height: 36px;
    padding: 0;
    font-size: 16px;
}}
QStackedWidget#actionStack {{
    background: transparent;
    border: none;
}}
QLabel#repositoryTitle {{
    font-family: {_MONO_STACK_QSS};
    font-size: 20px;
    font-weight: 600;
    color: {c['text']};
}}
QLabel#repositoryDescription {{
    color: {c['text_secondary']};
}}
QLabel#metricTitle {{
    color: {c['text_secondary']};
    font-size: 12px;
    font-weight: 500;
}}
QLabel#metricValue {{
    color: {c['text']};
    font-size: 24px;
    font-weight: 600;
}}
QLabel#metricValue[technical="true"] {{
    font-family: {_MONO_STACK_QSS};
    font-size: 16px;
    font-weight: 600;
}}
QLabel#metricValue[accent="stars"] {{
    color: {c['warning']};
}}
QLabel#healthRating {{
    font-size: 18px;
    font-weight: 600;
}}
QLabel#healthHint {{
    color: {c['blue']};
    font-size: 12px;
    font-weight: 500;
}}
QLabel#profileBadge {{
    color: {c['blue']};
    background: {c['badge_bg']};
    border: 1px solid {c['badge_border']};
    border-radius: 6px;
    padding: 2px 8px;
    font-size: 11px;
    font-weight: 500;
}}
QLabel#dialogTitle {{
    color: {c['text']};
    font-size: 20px;
    font-weight: 600;
}}
QLabel#dialogScore {{
    font-size: 18px;
    font-weight: 600;
}}
QLabel#sectionTitle {{
    color: {c['text']};
    font-size: 15px;
    font-weight: 600;
}}
QTextBrowser {{
    color: {c['text']};
    background: {c['surface']};
    border: none;
    selection-background-color: {c['selection_bg']};
    selection-color: {c['selection_text']};
}}
QTextBrowser#overviewSummary {{
    padding: 12px;
    border: 1px solid {c['border']};
    border-radius: 8px;
}}
QTextBrowser#listBrowser {{
    background: {c['surface']};
    padding: 0;
}}
QTextBrowser#qualityBrowser {{
    background: {c['surface']};
    padding: 0;
    min-height: 220px;
}}
QTextBrowser#healthDetailsBrowser, QTextBrowser#readmeBrowser {{
    background: {c['surface']};
    border: 1px solid {c['border']};
    border-radius: 8px;
    padding: 12px;
}}
QTableWidget, QTableView {{
    color: {c['text']};
    background: {c['surface']};
    alternate-background-color: {c['control']};
    border: 1px solid {c['border']};
    border-radius: 8px;
    gridline-color: {c['border']};
    selection-background-color: {c['selection_bg']};
    selection-color: {c['selection_text']};
}}
QTableWidget::item, QTableView::item {{
    padding: 6px 12px;
    border: none;
}}
QTableWidget::item:hover, QTableView::item:hover {{
    background: {c['surface_hover']};
}}
QHeaderView::section {{
    color: {c['text_secondary']};
    background: {c['header']};
    border: none;
    border-right: 1px solid {c['border']};
    border-bottom: 1px solid {c['border']};
    padding: 8px 12px;
    font-size: 12px;
    font-weight: 600;
    text-align: left;
}}
QTableCornerButton::section {{
    background: {c['header']};
    border: none;
    border-right: 1px solid {c['border']};
    border-bottom: 1px solid {c['border']};
}}
QProgressBar {{
    min-height: 4px;
    max-height: 4px;
    background: {c['control']};
    border: none;
    border-radius: 2px;
}}
QProgressBar::chunk {{
    background: {c['blue']};
    border-radius: 2px;
}}
QSplitter::handle {{
    background: {c['background']};
    width: 12px;
    height: 12px;
}}
QScrollArea {{
    background: transparent;
    border: none;
}}
QScrollArea > QWidget > QWidget {{
    background: {c['background']};
}}
QScrollBar:vertical {{
    width: 10px;
    background: transparent;
    margin: 2px;
}}
QScrollBar::handle:vertical {{
    background: {c['scrollbar']};
    min-height: 28px;
    border-radius: 4px;
}}
QScrollBar::handle:vertical:hover {{
    background: {c['scrollbar_hover']};
}}
QScrollBar::add-line:vertical, QScrollBar::sub-line:vertical,
QScrollBar::add-page:vertical, QScrollBar::sub-page:vertical {{
    height: 0;
    background: transparent;
}}
QScrollBar:horizontal {{
    height: 10px;
    background: transparent;
    margin: 2px;
}}
QScrollBar::handle:horizontal {{
    background: {c['scrollbar']};
    min-width: 28px;
    border-radius: 4px;
}}
QScrollBar::handle:horizontal:hover {{
    background: {c['scrollbar_hover']};
}}
QScrollBar::add-line:horizontal, QScrollBar::sub-line:horizontal,
QScrollBar::add-page:horizontal, QScrollBar::sub-page:horizontal {{
    width: 0;
    background: transparent;
}}
QToolTip {{
    color: {c['text']};
    background: {c['control']};
    border: 1px solid {c['border']};
    border-radius: 6px;
    padding: 4px 8px;
    font-size: 12px;
}}
QMenu {{
    color: {c['text']};
    background: {c['surface']};
    border: 1px solid {c['border']};
    border-radius: 8px;
    padding: 4px;
}}
QMenu::item {{
    padding: 6px 12px;
    border-radius: 4px;
}}
QMenu::item:selected {{
    background: {c['surface_hover']};
}}
QMessageBox, QInputDialog {{
    background: {c['background']};
}}
QMessageBox QLabel, QInputDialog QLabel {{
    color: {c['text']};
}}
QComboBox {{
    min-height: 36px;
    padding: 0 12px;
    color: {c['text']};
    background: {c['control']};
    border: 1px solid {c['border']};
    border-radius: 6px;
}}
QComboBox:hover {{
    border-color: {c['border_strong']};
}}
QComboBox:focus {{
    border-color: {c['blue']};
}}
QComboBox:disabled {{
    color: {c['disabled_text']};
    background: {c['disabled_bg']};
    border-color: {c['disabled_border']};
}}
QComboBox::drop-down {{
    border: none;
    width: 24px;
}}
QComboBox QAbstractItemView {{
    color: {c['text']};
    background: {c['surface']};
    border: 1px solid {c['border']};
    border-radius: 6px;
    selection-background-color: {c['selection_bg']};
    selection-color: {c['selection_text']};
    padding: 4px;
}}
QSpinBox {{
    min-height: 36px;
    padding: 0 8px;
    color: {c['text']};
    background: {c['control']};
    border: 1px solid {c['border']};
    border-radius: 6px;
    selection-background-color: {c['selection_bg']};
    selection-color: {c['selection_text']};
}}
QSpinBox:hover {{
    border-color: {c['border_strong']};
}}
QSpinBox:focus {{
    background: {c['surface']};
    border-color: {c['blue']};
}}
QSpinBox:disabled {{
    color: {c['disabled_text']};
    background: {c['disabled_bg']};
    border-color: {c['disabled_border']};
}}
QCheckBox {{
    spacing: 8px;
    color: {c['text']};
}}
QCheckBox::indicator {{
    width: 16px;
    height: 16px;
    border-radius: 4px;
    border: 1px solid {c['border_strong']};
    background: {c['surface']};
}}
QCheckBox::indicator:hover {{
    border-color: {c['blue']};
}}
QCheckBox::indicator:checked {{
    background: {c['blue']};
    border-color: {c['blue']};
}}
QCheckBox::indicator:disabled {{
    background: {c['disabled_bg']};
    border-color: {c['disabled_border']};
}}
QLabel#tableHeader {{
    color: {c['text_secondary']};
    font-size: 11px;
    font-weight: 600;
}}
QLabel#weightTotal {{
    color: {c['warning']};
    font-weight: 500;
}}
QLabel#weightTotal[balanced="true"] {{
    color: {c['success']};
}}
QScrollArea#criteriaScroll {{
    background: {c['surface']};
    border: 1px solid {c['border']};
    border-radius: 8px;
}}
QScrollArea#criteriaScroll > QWidget > QWidget {{
    background: {c['surface']};
}}
QPushButton#githubAuthButton {{
    min-height: 36px;
    padding: 0 14px;
    color: {gh_fg};
    background: {gh_bg};
    border: 1px solid {gh_bg};
    border-radius: 6px;
    font-weight: 600;
}}
QPushButton#githubAuthButton:hover {{
    background: {gh_bg_hover};
    border-color: {gh_bg_hover};
}}
QPushButton#githubAuthButton:pressed {{
    background: {gh_bg_pressed};
    border-color: {gh_bg_pressed};
}}
QPushButton#githubAuthButton:focus {{
    border-color: {c['blue']};
}}
QPushButton#githubAuthButton[connected="true"] {{
    color: {c['text']};
    background: {gh_connected_bg};
    border: 1px solid {gh_connected_border};
    font-weight: 600;
}}
QPushButton#githubAuthButton[connected="true"]:hover {{
    background: {gh_connected_hover};
    border-color: {gh_connected_border};
}}
QDialog#githubAccountDialog QFrame#authStatusCard,
QDialog#githubAccountDialog QFrame#authSectionCard {{
    background: {c['surface']};
    border: 1px solid {c['border']};
    border-radius: 8px;
}}
QDialog#githubAccountDialog QFrame#authStatusCard[connected="true"] {{
    border-color: {gh_connected_border};
}}
QDialog#githubAccountDialog QLabel#authStatusTitle {{
    color: {c['text']};
    font-size: 15px;
    font-weight: 600;
}}
QDialog#githubAccountDialog QLabel#authFeedbackLabel {{
    color: {c['text_secondary']};
    font-size: 12px;
    font-weight: 500;
}}
QDialog#githubAccountDialog QLabel#authFeedbackLabel[state="error"] {{
    color: {c['danger']};
}}
QDialog#githubAccountDialog QLabel#authFeedbackLabel[state="success"] {{
    color: {c['success']};
}}
QDialog#githubAccountDialog QLabel#authFeedbackLabel[state="loading"] {{
    color: {c['blue']};
}}
"""


def get_document_css(mode: str = DEFAULT_THEME) -> str:
    """Build QTextDocument CSS matching GitHub Primer dark or light tokens."""
    c = THEMES[_normalize_mode(mode)]
    return f"""
body {{ color: {c['text']}; font-family: {_FONT_STACK_CSS}; font-size: 14px; font-weight: 400; }}
h1, h2, h3 {{ color: {c['text']}; font-weight: 600; margin-top: 16px; margin-bottom: 8px; }}
h1 {{ font-size: 22px; }} h2 {{ font-size: 18px; }} h3 {{ font-size: 15px; }}
p {{ margin-top: 4px; margin-bottom: 8px; }}
a {{ color: {c['blue']}; text-decoration: none; }}
pre {{ background-color: {c['surface_nested']}; border: 1px solid {c['border']}; padding: 12px; }}
code {{ font-family: {_MONO_STACK_CSS}; color: {c['text']}; }}
blockquote {{ color: {c['text_secondary']}; border-left: 3px solid {c['border_strong']}; margin-left: 0; padding-left: 12px; }}
table {{ border-collapse: collapse; }}
th, td {{ border: 1px solid {c['border']}; padding: 8px 12px; }}
th {{ background-color: {c['surface_nested']}; font-weight: 600; }}
"""


APP_STYLESHEET = get_stylesheet("dark")
APP_STYLESHEET_LIGHT = get_stylesheet("light")
DOCUMENT_CSS = get_document_css("dark")
DOCUMENT_CSS_LIGHT = get_document_css("light")


def build_palette(mode: str = DEFAULT_THEME) -> QPalette:
    """Create a Qt QPalette populated with GitHub Primer colors."""
    c = THEMES[_normalize_mode(mode)]
    palette = QPalette()
    for role, color in {
        QPalette.ColorRole.Window: c["background"],
        QPalette.ColorRole.WindowText: c["text"],
        QPalette.ColorRole.Base: c["surface"],
        QPalette.ColorRole.AlternateBase: c["surface_nested"],
        QPalette.ColorRole.Text: c["text"],
        QPalette.ColorRole.Button: c["control"],
        QPalette.ColorRole.ButtonText: c["text"],
        QPalette.ColorRole.Highlight: c["selection_bg"],
        QPalette.ColorRole.HighlightedText: c["selection_text"],
        QPalette.ColorRole.Link: c["blue"],
        QPalette.ColorRole.LinkVisited: c["purple"],
        QPalette.ColorRole.ToolTipBase: c["control"],
        QPalette.ColorRole.ToolTipText: c["text"],
        QPalette.ColorRole.PlaceholderText: c["muted"],
    }.items():
        palette.setColor(role, QColor(color))
    palette.setColor(QPalette.ColorGroup.Disabled, QPalette.ColorRole.Text, QColor(c["disabled_text"]))
    palette.setColor(QPalette.ColorGroup.Disabled, QPalette.ColorRole.ButtonText, QColor(c["disabled_text"]))
    palette.setColor(QPalette.ColorGroup.Disabled, QPalette.ColorRole.WindowText, QColor(c["disabled_text"]))
    return palette


def apply_application_theme(app: QApplication, mode: str = DEFAULT_THEME) -> None:
    """Apply the GitHub Primer theme ('dark' or 'light') to the Qt application."""
    global _CURRENT_THEME, APP_STYLESHEET, DOCUMENT_CSS
    normalized = _normalize_mode(mode)
    _CURRENT_THEME = normalized
    COLORS.clear()
    COLORS.update(THEMES[normalized])
    APP_STYLESHEET = get_stylesheet(normalized)
    DOCUMENT_CSS = get_document_css(normalized)

    font = QFont()
    font.setFamilies(list(FONT_FAMILIES))
    font.setPixelSize(14)
    font.setWeight(QFont.Weight.Normal)
    app.setStyle("Fusion")
    app.setFont(font)
    app.setPalette(build_palette(normalized))
    app.setProperty("themeMode", normalized)
    app.setStyleSheet(APP_STYLESHEET)


def apply_theme(app: QApplication, mode: str = DEFAULT_THEME) -> str:
    """Alias for apply_application_theme that returns the normalized mode."""
    normalized = _normalize_mode(mode)
    apply_application_theme(app, mode=normalized)
    return normalized


def health_accent(score: int, mode: str | None = None) -> tuple[str, str]:
    c = THEMES[_normalize_mode(mode)] if mode is not None else COLORS
    if score >= 75:
        return "health-good", c["success"]
    if score >= 40:
        return "health-warning", c["warning"]
    return "health-danger", c["danger"]


def style_markdown(document: QTextDocument, mode: str | None = None) -> None:
    """Style Qt's parsed Markdown without interpreting untrusted HTML."""
    c = THEMES[_normalize_mode(mode)] if mode is not None else COLORS
    block = document.begin()
    while block.isValid():
        cursor = QTextCursor(block)
        block_format = block.blockFormat()
        code = (
            block_format.hasProperty(QTextFormat.Property.BlockCodeFence)
            or block_format.hasProperty(QTextFormat.Property.BlockCodeLanguage)
            or block_format.nonBreakableLines()
        )
        heading = block_format.headingLevel()
        quote = block_format.intProperty(QTextFormat.Property.BlockQuoteLevel) > 0
        block_format.setTopMargin(16 if heading else 4)
        block_format.setBottomMargin(8)
        if code:
            block_format.setBackground(QColor(c["surface_nested"]))
            block_format.setLeftMargin(12)
            block_format.setRightMargin(12)
            block_format.setTopMargin(0)
            block_format.setBottomMargin(0)
            block_format.setLineHeight(145, 1)
        elif quote:
            block_format.setLeftMargin(16)
        cursor.setBlockFormat(block_format)
        iterator = block.begin()
        while not iterator.atEnd():
            fragment = iterator.fragment()
            if fragment.isValid():
                original = fragment.charFormat()
                fmt = QTextCharFormat()
                if code or original.fontFixedPitch():
                    fmt.setFontFamilies(list(MONO_FONT_FAMILIES))
                    fmt.setFontFixedPitch(True)
                    fmt.setBackground(QColor(c["surface_nested"]))
                    if code:
                        fmt.setFontWeight(QFont.Weight.Normal)
                if original.isAnchor():
                    fmt.setForeground(QColor(c["blue"]))
                elif quote:
                    fmt.setForeground(QColor(c["text_secondary"]))
                if heading:
                    fmt.setFontWeight(QFont.Weight.DemiBold)
                cursor.setPosition(fragment.position())
                cursor.setPosition(fragment.position() + fragment.length(), QTextCursor.MoveMode.KeepAnchor)
                cursor.mergeCharFormat(fmt)
            iterator += 1
        block = block.next()

    def style_tables(frame) -> None:
        for child in frame.childFrames():
            if isinstance(child, QTextTable):
                table_format = child.format()
                table_format.setBorder(1)
                table_format.setBorderBrush(QColor(c["border"]))
                table_format.setBorderStyle(QTextFrameFormat.BorderStyle.BorderStyle_Solid)
                table_format.setCellPadding(8)
                table_format.setCellSpacing(0)
                child.setFormat(table_format)
                for row in range(child.rows()):
                    for column in range(child.columns()):
                        cell = child.cellAt(row, column)
                        first = cell.firstCursorPosition()
                        last = cell.lastCursorPosition()
                        if not first.block().text() and first.block() != last.block():
                            first.deleteChar()
                        cell_cursor = cell.firstCursorPosition()
                        cell_cursor.setPosition(cell.lastCursorPosition().position(), QTextCursor.MoveMode.KeepAnchor)
                        cell_block_format = cell_cursor.blockFormat()
                        cell_block_format.setTopMargin(0)
                        cell_block_format.setBottomMargin(0)
                        cell_cursor.setBlockFormat(cell_block_format)
                        if row == 0:
                            cell_format = cell.format()
                            cell_format.setBackground(QColor(c["surface_nested"]))
                            cell.setFormat(cell_format)
                            header_format = QTextCharFormat()
                            header_format.setFontWeight(QFont.Weight.DemiBold)
                            cell_cursor.mergeCharFormat(header_format)
            style_tables(child)

    style_tables(document.rootFrame())
