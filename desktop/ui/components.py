"""Reusable dashboard widgets for RepoScope in GitHub Primer style."""

from __future__ import annotations

from dataclasses import dataclass
from html import escape
import inspect
from threading import Event
import webbrowser

from PySide6.QtCore import (
    Property,
    QAbstractAnimation,
    QEasingCurve,
    QObject,
    QParallelAnimationGroup,
    QPointF,
    QPropertyAnimation,
    QRect,
    QRectF,
    QSize,
    QThread,
    QTimer,
    QUrl,
    Qt,
    Signal,
    Slot,
)
from PySide6.QtGui import QColor, QDesktopServices, QFont, QIcon, QPainter, QPainterPath, QPen, QPixmap
from PySide6.QtWidgets import (
    QCheckBox,
    QComboBox,
    QDialog,
    QDialogButtonBox,
    QFileDialog,
    QFrame,
    QGraphicsOpacityEffect,
    QGridLayout,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QMessageBox,
    QPushButton,
    QScrollArea,
    QSizePolicy,
    QSpinBox,
    QSplitter,
    QStackedWidget,
    QTextBrowser,
    QVBoxLayout,
    QWidget,
)

import ui.theme as theme_module
from services.auth_store import AuthStore, AuthSyncError, DesktopLoopbackAuth, StoredAuthSession
from services.preferences import export_profile_json, import_profile_json
from services.updater import UpdateInfo, is_safe_release_url
from ui.theme import (
    ANIMATIONS_ENABLED,
    COLORS,
    DOCUMENT_CSS,
    NAVIGATION_ANIMATION_MS,
    NAVIGATION_HOVER_MS,
    NAVIGATION_INDICATOR_MS,
    PAGE_TRANSITION_MS,
    health_accent,
)
from utils.evaluation import (
    CRITERION_LIBRARY,
    EvaluationCriterion,
    EvaluationProfile,
    PRESET_PROFILES,
    criterion,
)


# GitHub Primer Dark & Light fallback tokens used only when a semantic key
# is not exposed by the active ui.theme palette.
PRIMER_DARK_TOKENS: dict[str, str] = {
    "background": "#0d1117",
    "panel": "#151b23",
    "surface": "#151b23",
    "surface_nested": "#212830",
    "border": "#30363d",
    "border_hover": "#484f58",
    "text": "#f0f6fc",
    "text_soft": "#9198a1",
    "muted": "#7d8590",
    "blue": "#4493f8",
    "blue_hover": "#1f6feb",
    "nav_hover": "#f0f6fc",
    "nav_indicator": "#212830",
    "nav_indicator_border": "#30363d",
    "primary": "#238636",
    "primary_hover": "#2ea043",
    "success": "#3fb950",
    "warning": "#d29922",
    "danger": "#f85149",
    "purple": "#a371f7",
    "badge_bg": "#172334",
    "badge_border": "#264C7E",
    "control": "#212830",
    "control_hover": "#2A313C",
}

PRIMER_LIGHT_TOKENS: dict[str, str] = {
    "background": "#ffffff",
    "panel": "#f6f8fa",
    "surface": "#ffffff",
    "surface_nested": "#f6f8fa",
    "border": "#d1d9e0",
    "border_hover": "#8c959f",
    "text": "#1f2328",
    "text_soft": "#59636e",
    "muted": "#59636e",
    "blue": "#0969da",
    "blue_hover": "#0550ae",
    "nav_hover": "#1f2328",
    "nav_indicator": "#eaeef2",
    "nav_indicator_border": "#d1d9e0",
    "primary": "#1f883d",
    "primary_hover": "#1a7f37",
    "success": "#1a7f37",
    "warning": "#9a6700",
    "danger": "#cf222e",
    "purple": "#8250df",
    "badge_bg": "#DDF4FF",
    "badge_border": "#80CCFF",
    "control": "#F6F8FA",
    "control_hover": "#EAEEF2",
}

# Official GitHub Linguist language colors for crisp repository language bars.
GITHUB_LANGUAGE_COLORS: dict[str, str] = {
    "Python": "#3572A5",
    "JavaScript": "#f1e05a",
    "TypeScript": "#3178c6",
    "HTML": "#e34c26",
    "CSS": "#663399",
    "SCSS": "#c6538c",
    "Go": "#00ADD8",
    "Rust": "#dea584",
    "Java": "#b07219",
    "Kotlin": "#A97BFF",
    "C": "#555555",
    "C++": "#f34b7d",
    "C#": "#178600",
    "Shell": "#89e051",
    "Bash": "#89e051",
    "PowerShell": "#012456",
    "Ruby": "#701516",
    "PHP": "#4F5D95",
    "Swift": "#F05138",
    "Dart": "#00B4AB",
    "Vue": "#41b883",
    "Svelte": "#ff3e00",
    "Dockerfile": "#384d54",
    "Makefile": "#427819",
    "CMake": "#DA3434",
    "Jupyter Notebook": "#DA5B0B",
    "R": "#198CE7",
    "Scala": "#c22d40",
    "Elixir": "#6e4a7e",
    "Haskell": "#5e5086",
    "Lua": "#000080",
    "Zig": "#ec915c",
    "Nix": "#7e7eff",
    "SQL": "#e38c00",
    "PLpgSQL": "#336790",
    "YAML": "#cb171e",
    "JSON": "#292929",
    "Markdown": "#083fa1",
    "Objective-C": "#438eff",
    "Perl": "#0298c3",
    "Groovy": "#4298b8",
    "TeX": "#3D6117",
    "Batchfile": "#C1F12E",
    "Assembly": "#6E4C13",
}

LANGUAGE_FALLBACK_PALETTE: tuple[str, ...] = (
    "#3178c6",
    "#3572A5",
    "#3fb950",
    "#d29922",
    "#e34c26",
    "#8957e5",
    "#00ADD8",
)

PAGES: tuple[tuple[str, str], ...] = (
    ("overview", "Обзор"),
    ("activity", "Активность"),
    ("community", "Сообщество"),
    ("quality", "Качество проекта"),
    ("readme", "README"),
)

_BOTTOM_LABELS: dict[str, str] = {
    "overview": "Обзор",
    "activity": "Активность",
    "community": "Сообщество",
    "quality": "Качество",
    "readme": "README",
}

_ICON_CACHE: dict[tuple[str, str, int], QIcon] = {}


def _live_colors() -> dict[str, str]:
    getter = getattr(theme_module, "get_colors", None)
    if callable(getter):
        try:
            resolved = getter()
            if isinstance(resolved, dict):
                return resolved
        except TypeError:
            pass
    palette = getattr(theme_module, "COLORS", COLORS)
    return palette if isinstance(palette, dict) else COLORS


def is_light_theme() -> bool:
    for name in ("get_theme_mode", "get_theme"):
        getter = getattr(theme_module, name, None)
        if callable(getter):
            try:
                return str(getter()).lower() == "light"
            except TypeError:
                pass
    for attr in ("CURRENT_THEME", "ACTIVE_THEME", "THEME_MODE"):
        value = getattr(theme_module, attr, None)
        if isinstance(value, str):
            return value.lower() == "light"
    bg = _live_colors().get("background", "#0d1117")
    return QColor(bg).lightness() > 128


def theme_color(key: str) -> str:
    colors = _live_colors()
    if key in colors and colors[key]:
        return str(colors[key])
    defaults = PRIMER_LIGHT_TOKENS if is_light_theme() else PRIMER_DARK_TOKENS
    return defaults.get(key, defaults["text"])


def current_document_css() -> str:
    for name in ("get_document_css", "build_document_css"):
        func = getattr(theme_module, name, None)
        if callable(func):
            try:
                sig = inspect.signature(func)
                if not sig.parameters:
                    return str(func())
                return str(func("light" if is_light_theme() else "dark"))
            except TypeError:
                try:
                    return str(func(_live_colors()))
                except Exception:
                    pass
    return str(getattr(theme_module, "DOCUMENT_CSS", DOCUMENT_CSS))


def current_stylesheet() -> str:
    for name in ("get_stylesheet", "build_stylesheet", "get_app_stylesheet"):
        func = getattr(theme_module, name, None)
        if callable(func):
            try:
                sig = inspect.signature(func)
                if not sig.parameters:
                    return str(func())
                return str(func("light" if is_light_theme() else "dark"))
            except TypeError:
                try:
                    return str(func(_live_colors()))
                except Exception:
                    pass
    return str(getattr(theme_module, "APP_STYLESHEET", ""))


def current_health_accent(score: int) -> tuple[str, str]:
    return theme_module.health_accent(score)


def _tabular_font(pixel_size: int, weight: QFont.Weight = QFont.Weight.DemiBold) -> QFont:
    font = QFont()
    font.setFamilies(["Segoe UI Variable", "Segoe UI", "Inter", "Arial"])
    font.setPixelSize(pixel_size)
    font.setWeight(weight)
    return font


def _draw_icon(kind: str, color: str, size: int = 16) -> QIcon:
    cache_key = (kind, color.lower(), size)
    cached = _ICON_CACHE.get(cache_key)
    if cached is not None:
        return cached

    pixmap = QPixmap(size, size)
    pixmap.fill(Qt.GlobalColor.transparent)
    painter = QPainter(pixmap)
    painter.setRenderHint(QPainter.RenderHint.Antialiasing)
    pen = QPen(QColor(color), 1.5, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin)
    painter.setPen(pen)

    scale = size / 16.0
    painter.scale(scale, scale)

    if kind == "search":
        painter.drawEllipse(QRectF(2.5, 2.5, 8.5, 8.5))
        painter.drawLine(QPointF(10.0, 10.0), QPointF(13.8, 13.8))
    elif kind == "sun":
        painter.drawEllipse(QRectF(5.2, 5.2, 5.6, 5.6))
        for x1, y1, x2, y2 in (
            (8.0, 1.8, 8.0, 3.2),
            (8.0, 12.8, 8.0, 14.2),
            (1.8, 8.0, 3.2, 8.0),
            (12.8, 8.0, 14.2, 8.0),
            (3.6, 3.6, 4.6, 4.6),
            (11.4, 11.4, 12.4, 12.4),
            (12.4, 3.6, 11.4, 4.6),
            (4.6, 11.4, 3.6, 12.4),
        ):
            painter.drawLine(QPointF(x1, y1), QPointF(x2, y2))
    elif kind == "moon":
        path = QPainterPath()
        path.moveTo(12.8, 9.6)
        path.cubicTo(11.8, 12.2, 9.0, 13.7, 6.2, 13.0)
        path.cubicTo(3.4, 12.3, 1.8, 9.5, 2.5, 6.7)
        path.cubicTo(3.0, 4.7, 4.6, 3.2, 6.6, 2.7)
        path.cubicTo(5.8, 4.9, 6.4, 7.5, 8.2, 9.0)
        path.cubicTo(9.5, 10.0, 11.2, 10.2, 12.8, 9.6)
        painter.drawPath(path)
    elif kind == "refresh":
        painter.drawArc(QRectF(2.5, 2.5, 11.0, 11.0), 35 * 16, 290 * 16)
        painter.drawLine(QPointF(11.2, 2.8), QPointF(13.6, 5.2))
        painter.drawLine(QPointF(13.6, 5.2), QPointF(10.5, 5.8))
    elif kind == "external":
        painter.drawLine(QPointF(9.5, 2.5), QPointF(13.5, 2.5))
        painter.drawLine(QPointF(13.5, 2.5), QPointF(13.5, 6.5))
        painter.drawLine(QPointF(7.5, 8.5), QPointF(13.5, 2.5))
        path = QPainterPath()
        path.moveTo(7.0, 3.5)
        path.lineTo(3.5, 3.5)
        path.quadTo(2.5, 3.5, 2.5, 4.5)
        path.lineTo(2.5, 12.5)
        path.quadTo(2.5, 13.5, 3.5, 13.5)
        path.lineTo(11.5, 13.5)
        path.quadTo(12.5, 13.5, 12.5, 12.5)
        path.lineTo(12.5, 9.0)
        painter.drawPath(path)
    elif kind == "overview":
        painter.drawRoundedRect(QRectF(2.5, 2.5, 11.0, 11.0), 2.0, 2.0)
        painter.drawLine(QPointF(2.5, 6.2), QPointF(13.5, 6.2))
        painter.drawLine(QPointF(7.0, 6.2), QPointF(7.0, 13.5))
    elif kind == "activity":
        path = QPainterPath()
        path.moveTo(2.0, 8.5)
        path.lineTo(5.0, 8.5)
        path.lineTo(6.8, 3.8)
        path.lineTo(9.4, 12.2)
        path.lineTo(11.2, 8.5)
        path.lineTo(14.0, 8.5)
        painter.drawPath(path)
    elif kind == "community":
        painter.drawEllipse(QRectF(4.0, 3.0, 4.4, 4.4))
        path = QPainterPath()
        path.moveTo(2.2, 13.0)
        path.cubicTo(2.2, 10.3, 4.0, 9.2, 6.2, 9.2)
        path.cubicTo(8.4, 9.2, 10.2, 10.3, 10.2, 13.0)
        painter.drawPath(path)
        painter.drawArc(QRectF(9.0, 3.8, 3.6, 3.6), -70 * 16, 150 * 16)
        path2 = QPainterPath()
        path2.moveTo(11.2, 9.5)
        path2.cubicTo(12.8, 9.8, 13.8, 10.8, 13.8, 13.0)
        painter.drawPath(path2)
    elif kind == "quality":
        path = QPainterPath()
        path.moveTo(8.0, 2.2)
        path.lineTo(13.0, 4.2)
        path.lineTo(13.0, 8.0)
        path.cubicTo(13.0, 11.0, 10.8, 13.0, 8.0, 14.0)
        path.cubicTo(5.2, 13.0, 3.0, 11.0, 3.0, 8.0)
        path.lineTo(3.0, 4.2)
        path.closeSubpath()
        painter.drawPath(path)
        painter.drawLine(QPointF(5.8, 8.1), QPointF(7.3, 9.6))
        painter.drawLine(QPointF(7.3, 9.6), QPointF(10.4, 6.4))
    else:  # readme / document
        painter.drawRoundedRect(QRectF(3.0, 2.2, 10.0, 11.6), 1.8, 1.8)
        painter.drawLine(QPointF(5.4, 5.6), QPointF(10.6, 5.6))
        painter.drawLine(QPointF(5.4, 8.2), QPointF(10.6, 8.2))
        painter.drawLine(QPointF(5.4, 10.8), QPointF(8.6, 10.8))

    painter.end()
    icon = QIcon(pixmap)
    _ICON_CACHE[cache_key] = icon
    return icon


def search_icon(color: str | None = None) -> QIcon:
    """Create a monochrome outline search icon without external assets."""
    return _draw_icon("search", color or theme_color("muted"), 16)


def theme_icon(*, light: bool, color: str | None = None) -> QIcon:
    """Create a monochrome sun (when dark) or moon (when light) theme icon."""
    return _draw_icon("moon" if light else "sun", color or theme_color("muted"), 16)


def refresh_icon(color: str | None = None) -> QIcon:
    """Create a monochrome refresh icon."""
    return _draw_icon("refresh", color or theme_color("muted"), 16)


def external_link_icon(color: str | None = None) -> QIcon:
    """Create a monochrome external link icon."""
    return _draw_icon("external", color or theme_color("blue"), 16)


def octocat_icon(
    color: str | None = None,
    size: int = 16,
    *,
    status_dot: str | None = None,
) -> QIcon:
    """Render a crisp vector GitHub Octocat icon via QPainter (zero emojis)."""
    resolved = (color or theme_color("text")).lower()
    dot = (status_dot or "").lower()
    cache_key = (f"octocat:{dot}", resolved, size)
    cached = _ICON_CACHE.get(cache_key)
    if cached is not None:
        return cached

    pixmap = QPixmap(size, size)
    pixmap.fill(Qt.GlobalColor.transparent)
    painter = QPainter(pixmap)
    painter.setRenderHint(QPainter.RenderHint.Antialiasing)
    painter.scale(size / 16.0, size / 16.0)

    path = QPainterPath()
    path.moveTo(8.0, 0.2)
    path.cubicTo(12.31, 0.2, 15.8, 3.69, 15.8, 8.0)
    path.cubicTo(15.8, 11.48, 13.56, 14.43, 10.55, 15.59)
    path.cubicTo(10.15, 15.67, 10.0, 15.42, 10.0, 15.21)
    path.lineTo(10.01, 13.01)
    path.cubicTo(10.01, 12.26, 9.76, 11.78, 9.47, 11.53)
    path.cubicTo(11.25, 11.33, 13.12, 10.65, 13.12, 7.58)
    path.cubicTo(13.12, 6.70, 12.81, 5.99, 12.30, 5.43)
    path.cubicTo(12.38, 5.23, 12.66, 4.41, 12.22, 3.31)
    path.cubicTo(12.22, 3.31, 11.55, 3.09, 10.02, 4.13)
    path.cubicTo(9.38, 3.95, 8.70, 3.86, 8.02, 3.86)
    path.cubicTo(7.34, 3.86, 6.66, 3.95, 6.02, 4.13)
    path.cubicTo(4.49, 3.10, 3.82, 3.31, 3.82, 3.31)
    path.cubicTo(3.38, 4.41, 3.66, 5.23, 3.74, 5.43)
    path.cubicTo(3.23, 5.99, 2.92, 6.71, 2.92, 7.58)
    path.cubicTo(2.92, 10.64, 4.78, 11.33, 6.56, 11.53)
    path.cubicTo(6.33, 11.73, 6.12, 12.08, 6.05, 12.60)
    path.cubicTo(5.59, 12.81, 4.44, 13.15, 3.72, 11.94)
    path.cubicTo(3.57, 11.70, 3.12, 11.11, 2.49, 11.12)
    path.cubicTo(1.82, 11.13, 2.22, 11.50, 2.50, 11.65)
    path.cubicTo(2.84, 11.84, 3.23, 12.55, 3.32, 12.78)
    path.cubicTo(3.48, 13.23, 4.00, 14.09, 6.01, 13.72)
    path.lineTo(6.02, 15.21)
    path.cubicTo(6.02, 15.42, 5.87, 15.66, 5.47, 15.59)
    path.cubicTo(2.44, 14.43, 0.2, 11.48, 0.2, 8.0)
    path.cubicTo(0.2, 3.69, 3.69, 0.2, 8.0, 0.2)
    path.closeSubpath()

    painter.setPen(Qt.PenStyle.NoPen)
    painter.setBrush(QColor(resolved))
    painter.drawPath(path)

    if dot:
        ring = QColor("#FFFFFF" if is_light_theme() else "#161B22")
        painter.setBrush(ring)
        painter.drawEllipse(QRectF(10.0, 10.0, 5.8, 5.8))
        painter.setBrush(QColor(dot))
        painter.drawEllipse(QRectF(10.9, 10.9, 4.0, 4.0))

    painter.end()
    icon = QIcon(pixmap)
    _ICON_CACHE[cache_key] = icon
    return icon


def _mix_color(start: QColor, end: QColor, progress: float) -> QColor:
    """Return a stable RGB interpolation for lightweight button animation."""
    progress = max(0.0, min(1.0, progress))
    return QColor(
        round(start.red() + (end.red() - start.red()) * progress),
        round(start.green() + (end.green() - start.green()) * progress),
        round(start.blue() + (end.blue() - start.blue()) * progress),
    )


class NavigationButton(QPushButton):
    """Navigation button with an animated selected-state palette."""

    def __init__(self, icon_text: str, label: str, *, variant: str = "rail") -> None:
        super().__init__()
        self.variant = variant
        self.setObjectName("bottomNavButton" if variant == "bottom" else "navButton")
        self.icon_text = icon_text
        self.icon_key = icon_text if icon_text in _BOTTOM_LABELS else "readme"
        self.label = label
        self.count = 0
        self.collapsed = False
        self._animations_enabled = ANIMATIONS_ENABLED
        self._selection_progress = 0.0
        self._hover_progress = 0.0
        self._current_text_color = QColor(theme_color("muted"))
        self._selection_animation = QPropertyAnimation(self, b"selectionProgress", self)
        self._selection_animation.setDuration(NAVIGATION_ANIMATION_MS)
        self._selection_animation.setEasingCurve(QEasingCurve.Type.OutCubic)
        self._hover_animation = QPropertyAnimation(self, b"hoverProgress", self)
        self._hover_animation.setDuration(NAVIGATION_HOVER_MS)
        self._hover_animation.setEasingCurve(QEasingCurve.Type.OutCubic)
        self.setCheckable(True)
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.setIconSize(QSize(16, 16) if variant == "rail" else QSize(14, 14))
        self.setAccessibleName(label)
        self.setToolTip(label)
        self._refresh_text()
        self._apply_selection_style()

    def _get_selection_progress(self) -> float:
        return self._selection_progress

    def _set_selection_progress(self, value: float) -> None:
        self._selection_progress = max(0.0, min(1.0, float(value)))
        self._apply_selection_style()

    selectionProgress = Property(float, _get_selection_progress, _set_selection_progress)

    def _get_hover_progress(self) -> float:
        return self._hover_progress

    def _set_hover_progress(self, value: float) -> None:
        self._hover_progress = max(0.0, min(1.0, float(value)))
        self._apply_selection_style()

    hoverProgress = Property(float, _get_hover_progress, _set_hover_progress)

    def set_animations_enabled(self, enabled: bool) -> None:
        self._animations_enabled = bool(enabled)
        if not self._animations_enabled:
            self._selection_animation.stop()
            self._hover_animation.stop()
            self._set_selection_progress(1.0 if self.isChecked() else 0.0)
            self._set_hover_progress(0.0)

    def set_selected(self, selected: bool, *, animate: bool = True) -> None:
        self.setChecked(selected)
        target = 1.0 if selected else 0.0
        self._selection_animation.stop()
        if not animate or not self._animations_enabled:
            self._set_selection_progress(target)
            return
        self._selection_animation.setStartValue(self._selection_progress)
        self._selection_animation.setEndValue(target)
        self._selection_animation.start()

    def refresh_theme(self) -> None:
        self._apply_selection_style()

    def _apply_selection_style(self) -> None:
        progress = self._selection_progress
        muted = QColor(theme_color("muted"))
        hover_target = QColor(theme_color("nav_hover"))
        if hover_target.name().lower() == muted.name().lower():
            hover_target = QColor(theme_color("text"))
        selected_text = QColor(theme_color("text"))
        selected_icon = QColor(theme_color("blue"))

        hover_text = _mix_color(muted, hover_target, self._hover_progress)
        text = _mix_color(hover_text, selected_text, progress)
        icon_color = _mix_color(hover_text, selected_icon, progress)
        self._current_text_color = text
        self.setIcon(_draw_icon(self.icon_key, icon_color.name(), 16 if self.variant == "rail" else 14))

        weight = 600 if progress >= 0.5 else 500
        focus_border = theme_color("border_hover")
        if self.variant == "bottom":
            self.setStyleSheet(
                "QPushButton {"
                "min-height:48px; padding:4px 8px; border:1px solid transparent; border-radius:6px;"
                f"font-size:12px; font-weight:{weight}; color:{text.name()}; background:transparent;"
                "}"
                f"QPushButton:focus {{ border-color:{focus_border}; }}"
            )
            return

        align = "center" if self.collapsed else "left"
        h_pad = 0 if self.collapsed else 12
        self.setStyleSheet(
            "QPushButton {"
            f"min-height:40px; padding:0 {h_pad}px; text-align:{align}; color:{text.name()};"
            f"font-weight:{weight}; background:transparent; border:1px solid transparent; border-radius:6px;"
            "}"
            f"QPushButton:focus {{ border-color:{focus_border}; }}"
        )

    def _animate_hover(self, hovered: bool) -> None:
        target = 1.0 if hovered and not self.isChecked() else 0.0
        self._hover_animation.stop()
        if not self._animations_enabled:
            self._set_hover_progress(target)
            return
        self._hover_animation.setStartValue(self._hover_progress)
        self._hover_animation.setEndValue(target)
        self._hover_animation.start()

    def enterEvent(self, event) -> None:
        self._animate_hover(True)
        super().enterEvent(event)

    def leaveEvent(self, event) -> None:
        self._animate_hover(False)
        super().leaveEvent(event)

    def set_count(self, count: int) -> None:
        self.count = max(0, count)
        self._refresh_text()

    def set_collapsed(self, collapsed: bool) -> None:
        self.collapsed = collapsed
        self._refresh_text()
        self._apply_selection_style()

    def _refresh_text(self) -> None:
        if self.variant == "bottom":
            self.setText(_BOTTOM_LABELS.get(self.icon_key, self.label))
            return
        if self.collapsed:
            self.setText("")
        else:
            badge = f"  ({self.count})" if self.count else ""
            self.setText(f" {self.label}{badge}")


class AnimatedSelectionIndicator(QFrame):
    """One reusable rounded selection background that moves between buttons."""

    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.setObjectName("navSelectionIndicator")
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
        self._animations_enabled = ANIMATIONS_ENABLED
        self._target_geometry = QRect()
        self.last_start_geometry = QRect()
        self._animation = QPropertyAnimation(self, b"geometry", self)
        self._animation.setDuration(NAVIGATION_INDICATOR_MS)
        self._animation.setEasingCurve(QEasingCurve.Type.InOutCubic)
        self._animation.finished.connect(self._finish_at_target)
        self.hide()

    def set_animations_enabled(self, enabled: bool) -> None:
        self._animations_enabled = bool(enabled)
        if not self._animations_enabled and self._animation.state() == QAbstractAnimation.State.Running:
            self._animation.stop()
            self.setGeometry(self._target_geometry)

    def move_to(self, target: QRect, *, animate: bool) -> None:
        self._target_geometry = QRect(target)
        self._animation.stop()
        if (
            not self.isVisible()
            or not animate
            or not self._animations_enabled
            or self.geometry() == target
        ):
            self.setGeometry(target)
            self.show()
            self.last_start_geometry = QRect(target)
            return
        self.last_start_geometry = QRect(self.geometry())
        self._animation.setStartValue(self.last_start_geometry)
        self._animation.setEndValue(target)
        self._animation.start()

    def _finish_at_target(self) -> None:
        self.setGeometry(self._target_geometry)


class _AnimatedNavigation:
    """Shared active-indicator behavior for rail and bottom navigation."""

    _indicator_is_bottom: bool
    buttons: list[NavigationButton]

    def _init_indicator(self, *, bottom: bool) -> None:
        self._indicator_is_bottom = bottom
        self._animations_enabled = ANIMATIONS_ENABLED
        self._current_index = -1
        self.indicator = AnimatedSelectionIndicator(self)
        self._stack_indicator_behind_buttons()

    def _indicator_geometry(self, index: int) -> QRect:
        button = self.buttons[index]
        return QRect(button.geometry())

    def _stack_indicator_behind_buttons(self) -> None:
        self.indicator.lower()
        for button in self.buttons:
            button.raise_()

    def _move_indicator(self, index: int, *, animate: bool) -> None:
        if not (0 <= index < len(self.buttons)):
            return
        target = self._indicator_geometry(index)
        self.indicator.move_to(target, animate=animate and self._animations_enabled)
        self._stack_indicator_behind_buttons()

    def set_current(self, index: int, *, animate: bool = True) -> None:
        if not (0 <= index < len(self.buttons)):
            return
        changed = index != self._current_index
        should_animate = animate and changed and self._animations_enabled
        for position, button in enumerate(self.buttons):
            button.set_selected(position == index, animate=should_animate)
        self._current_index = index
        self._move_indicator(index, animate=should_animate)

    def set_animations_enabled(self, enabled: bool) -> None:
        self._animations_enabled = bool(enabled)
        self.indicator.set_animations_enabled(enabled)
        for button in self.buttons:
            button.set_animations_enabled(enabled)
        self.sync_indicator()

    def refresh_theme(self) -> None:
        for button in self.buttons:
            button.refresh_theme()

    def sync_indicator(self) -> None:
        if self._current_index >= 0:
            self._move_indicator(self._current_index, animate=False)


class NavigationRail(_AnimatedNavigation, QFrame):
    page_requested = Signal(int)

    def __init__(self) -> None:
        super().__init__()
        self.setObjectName("navigationRail")
        self.setSizePolicy(QSizePolicy.Policy.Fixed, QSizePolicy.Policy.Expanding)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(12, 16, 12, 16)
        layout.setSpacing(4)

        self.brand = QWidget()
        brand_layout = QHBoxLayout(self.brand)
        brand_layout.setContentsMargins(4, 0, 4, 16)
        brand_layout.setSpacing(12)
        mark = QLabel("R")
        mark.setObjectName("brandMark")
        mark.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.brand_text = QWidget()
        text_layout = QVBoxLayout(self.brand_text)
        text_layout.setContentsMargins(0, 0, 0, 0)
        text_layout.setSpacing(0)
        title = QLabel("RepoScope")
        title.setObjectName("brandTitle")
        caption = QLabel("Анализ GitHub")
        caption.setObjectName("brandCaption")
        text_layout.addWidget(title)
        text_layout.addWidget(caption)
        brand_layout.addWidget(mark)
        brand_layout.addWidget(self.brand_text, 1)
        layout.addWidget(self.brand)

        section = QLabel("Разделы")
        section.setObjectName("railSection")
        section.setContentsMargins(8, 0, 8, 4)
        self.section_label = section
        layout.addWidget(section)

        self.buttons: list[NavigationButton] = []
        for index, (icon, label) in enumerate(PAGES):
            button = NavigationButton(icon, label)
            button.clicked.connect(lambda checked=False, page=index: self.page_requested.emit(page))
            layout.addWidget(button)
            self.buttons.append(button)

        layout.addStretch(1)
        version = QLabel("Локальный анализ")
        version.setObjectName("railFooter")
        version.setContentsMargins(8, 8, 8, 0)
        self.footer = version
        layout.addWidget(version)

        self._init_indicator(bottom=False)
        self.set_collapsed(False)
        self.set_current(0, animate=False)

    def set_counts(self, activity: int, community: int) -> None:
        self.buttons[1].set_count(activity)
        self.buttons[2].set_count(community)

    def set_collapsed(self, collapsed: bool) -> None:
        self.setFixedWidth(64 if collapsed else 224)
        self.brand_text.setVisible(not collapsed)
        self.section_label.setVisible(not collapsed)
        self.footer.setVisible(not collapsed)
        for button in self.buttons:
            button.set_collapsed(collapsed)
        QTimer.singleShot(0, self.sync_indicator)

    def resizeEvent(self, event) -> None:
        super().resizeEvent(event)
        QTimer.singleShot(0, self.sync_indicator)


class BottomNavigation(_AnimatedNavigation, QFrame):
    page_requested = Signal(int)

    def __init__(self) -> None:
        super().__init__()
        self.setObjectName("bottomNavigation")
        layout = QHBoxLayout(self)
        layout.setContentsMargins(8, 8, 8, 8)
        layout.setSpacing(4)
        self.buttons: list[NavigationButton] = []
        for index, (icon, label) in enumerate(PAGES):
            button = NavigationButton(icon, label, variant="bottom")
            button.clicked.connect(lambda checked=False, page=index: self.page_requested.emit(page))
            layout.addWidget(button, 1)
            self.buttons.append(button)
        self._init_indicator(bottom=True)
        self.set_current(0, animate=False)

    def resizeEvent(self, event) -> None:
        super().resizeEvent(event)
        QTimer.singleShot(0, self.sync_indicator)


class AnimatedStackedWidget(QStackedWidget):
    """A QStackedWidget with cancellable directional slide/fade transitions."""

    transition_started = Signal(int, int, int)
    transition_finished = Signal(int)

    def __init__(
        self,
        parent: QWidget | None = None,
        *,
        animations_enabled: bool = ANIMATIONS_ENABLED,
        duration: int = PAGE_TRANSITION_MS,
    ) -> None:
        super().__init__(parent)
        self._animations_enabled = animations_enabled
        self._duration = max(0, duration)
        self._animation_group: QParallelAnimationGroup | None = None
        self._effects: dict[QWidget, QGraphicsOpacityEffect] = {}
        self._outgoing: QWidget | None = None
        self._incoming: QWidget | None = None
        self._focus_was_in_outgoing = False
        self.last_direction = 0
        self.transition_count = 0
        self.setFocusPolicy(Qt.FocusPolicy.StrongFocus)

    def addWidget(self, widget: QWidget) -> int:
        index = super().addWidget(widget)
        self._ensure_effect(widget)
        return index

    def insertWidget(self, index: int, widget: QWidget) -> int:
        inserted = super().insertWidget(index, widget)
        self._ensure_effect(widget)
        return inserted

    def removeWidget(self, widget: QWidget) -> None:
        if widget in {self._outgoing, self._incoming}:
            self._complete_active_transition()
        self._effects.pop(widget, None)
        super().removeWidget(widget)

    def _ensure_effect(self, widget: QWidget) -> QGraphicsOpacityEffect:
        effect = self._effects.get(widget)
        if effect is None:
            effect = QGraphicsOpacityEffect(widget)
            effect.setOpacity(1.0)
            widget.setGraphicsEffect(effect)
            self._effects[widget] = effect
        return effect

    def set_animations_enabled(self, enabled: bool) -> None:
        self._animations_enabled = bool(enabled)
        if not self._animations_enabled:
            self._complete_active_transition()

    def animations_enabled(self) -> bool:
        return self._animations_enabled

    def is_animating(self) -> bool:
        return bool(
            self._animation_group
            and self._animation_group.state() == QAbstractAnimation.State.Running
        )

    def setCurrentIndexAnimated(self, index: int) -> bool:
        """Switch to index and return whether a visual transition was started."""
        if not (0 <= index < self.count()):
            return False
        if index == self.currentIndex():
            return False
        if self.is_animating():
            self._complete_active_transition()
        old_index = self.currentIndex()
        if not self._animations_enabled or self._duration == 0 or not self.isVisible():
            super().setCurrentIndex(index)
            self.last_direction = 1 if index > old_index else -1
            return False
        self._start_transition(old_index, index)
        return True

    def _start_transition(self, old_index: int, new_index: int) -> None:
        outgoing = self.widget(old_index)
        incoming = self.widget(new_index)
        if outgoing is None or incoming is None:
            super().setCurrentIndex(new_index)
            return
        direction = 1 if new_index > old_index else -1
        self.last_direction = direction
        self.transition_count += 1
        self.transition_started.emit(old_index, new_index, direction)
        self._outgoing = outgoing
        self._incoming = incoming
        focused = outgoing.focusWidget()
        self._focus_was_in_outgoing = focused is not None
        if self._focus_was_in_outgoing:
            self.setFocus(Qt.FocusReason.OtherFocusReason)

        base = self.contentsRect()
        distance = max(16, min(40, round(base.width() * 0.032)))
        outgoing_end = base.translated(-direction * distance, 0)
        incoming_start = base.translated(direction * distance, 0)
        outgoing_effect = self._ensure_effect(outgoing)
        incoming_effect = self._ensure_effect(incoming)

        super().setCurrentIndex(new_index)
        outgoing.setGeometry(base)
        incoming.setGeometry(incoming_start)
        outgoing_effect.setOpacity(1.0)
        incoming_effect.setOpacity(0.0)
        outgoing.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        incoming.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        outgoing.show()
        incoming.show()
        incoming.raise_()

        group = QParallelAnimationGroup(self)
        for target, property_name, start, end in (
            (outgoing, b"geometry", base, outgoing_end),
            (incoming, b"geometry", incoming_start, base),
            (outgoing_effect, b"opacity", 1.0, 0.0),
            (incoming_effect, b"opacity", 0.0, 1.0),
        ):
            animation = QPropertyAnimation(target, property_name, group)
            animation.setDuration(self._duration)
            animation.setEasingCurve(QEasingCurve.Type.InOutCubic)
            animation.setStartValue(start)
            animation.setEndValue(end)
            group.addAnimation(animation)
        group.finished.connect(lambda active=group: self._transition_complete(active))
        self._animation_group = group
        group.start()

    def _transition_complete(self, group: QParallelAnimationGroup) -> None:
        if group is not self._animation_group:
            return
        self._finish_transition_state()

    def _complete_active_transition(self) -> None:
        group = self._animation_group
        if group is None:
            return
        group.stop()
        self._finish_transition_state()

    def _finish_transition_state(self) -> None:
        group = self._animation_group
        outgoing = self._outgoing
        incoming = self._incoming
        self._animation_group = None
        self._outgoing = None
        self._incoming = None
        base = self.contentsRect()
        if outgoing is not None:
            self._ensure_effect(outgoing).setOpacity(1.0)
            outgoing.setGeometry(base)
            outgoing.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, False)
            outgoing.hide()
        if incoming is not None:
            self._ensure_effect(incoming).setOpacity(1.0)
            incoming.setGeometry(base)
            incoming.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, False)
            incoming.show()
            incoming.raise_()
            if self._focus_was_in_outgoing:
                self.setFocus(Qt.FocusReason.OtherFocusReason)
            self.transition_finished.emit(self.indexOf(incoming))
        self._focus_was_in_outgoing = False
        if group is not None:
            group.deleteLater()

    def resizeEvent(self, event) -> None:
        if self.is_animating():
            self._complete_active_transition()
        super().resizeEvent(event)


class TopBar(QFrame):
    def __init__(self) -> None:
        super().__init__()
        self.setObjectName("topBar")
        layout = QHBoxLayout(self)
        layout.setContentsMargins(12, 12, 12, 12)
        layout.setSpacing(8)

        self.repository_input = QLineEdit()
        self.repository_input.setPlaceholderText("owner/repository или ссылка GitHub")
        self.repository_input.setClearButtonEnabled(True)
        self._search_action = self.repository_input.addAction(
            search_icon(), QLineEdit.ActionPosition.LeadingPosition,
        )
        self.repository_input.setAccessibleName("Репозиторий или профиль GitHub")
        self.repository_input.setToolTip(
            "Введите owner/repository, ссылку на репозиторий или профиль GitHub (Ctrl+K)"
        )

        self.action_stack = QStackedWidget()
        self.action_stack.setObjectName("actionStack")
        self.action_stack.setFixedWidth(144)
        self.action_stack.setFixedHeight(38)

        self.analyze_button = QPushButton("Анализировать")
        self.analyze_button.setObjectName("primaryButton")
        self.analyze_button.setCursor(Qt.CursorShape.PointingHandCursor)

        self.cancel_button = QPushButton("Отменить")
        self.cancel_button.setObjectName("cancelButton")
        self.cancel_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.cancel_button.setEnabled(False)

        self.criteria_button = QPushButton("Критерии")
        self.criteria_button.setObjectName("secondaryButton")
        self.criteria_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.criteria_button.setToolTip("Выбрать профиль, пороги и веса оценки")

        self.theme_button = QPushButton()
        self.theme_button.setObjectName("themeToggleButton")
        self.theme_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.theme_button.setIconSize(QSize(16, 16))
        self.theme_button.setAccessibleName("Переключить тему")
        self.theme_button.setToolTip("Переключить светлую и тёмную тему")

        self._github_login: str | None = None
        self.github_auth_button = QPushButton("Войти в GitHub")
        self.github_auth_button.setObjectName("githubAuthButton")
        self.github_auth_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.github_auth_button.setIconSize(QSize(16, 16))
        self.github_auth_button.setProperty("connected", False)

        self.action_stack.addWidget(self.analyze_button)
        self.action_stack.addWidget(self.cancel_button)

        layout.addWidget(self.repository_input, 1)
        layout.addWidget(self.criteria_button)
        layout.addWidget(self.theme_button)
        layout.addWidget(self.github_auth_button)
        layout.addWidget(self.action_stack)
        self.set_github_account(None)
        self.refresh_theme()

    def set_github_account(self, login: str | None) -> None:
        cleaned = login.strip().lstrip("@") if isinstance(login, str) and login.strip() else None
        self._github_login = cleaned
        connected = cleaned is not None
        self.github_auth_button.setProperty("connected", connected)
        if connected:
            self.github_auth_button.setText(f"@{cleaned}")
            self.github_auth_button.setToolTip("Вход сохранён и синхронизирован · 5 000 зап/ч")
            self.github_auth_button.setAccessibleName(f"Аккаунт GitHub @{cleaned}")
        else:
            self.github_auth_button.setText("Войти в GitHub")
            self.github_auth_button.setToolTip(
                "Войти через GitHub — вход сохранится и синхронизируется с сайтом и расширением"
            )
            self.github_auth_button.setAccessibleName("Войти в GitHub")
        self.github_auth_button.style().unpolish(self.github_auth_button)
        self.github_auth_button.style().polish(self.github_auth_button)
        self._refresh_github_auth_icon()

    def _refresh_github_auth_icon(self) -> None:
        light = is_light_theme()
        if self._github_login:
            icon_color = "#1F2328" if light else "#F0F6FC"
            dot_color = "#1A7F37" if light else "#3FB950"
            self.github_auth_button.setIcon(octocat_icon(icon_color, 16, status_dot=dot_color))
        else:
            icon_color = "#FFFFFF" if light else "#0D1117"
            self.github_auth_button.setIcon(octocat_icon(icon_color, 16))

    def refresh_theme(self) -> None:
        light = is_light_theme()
        self._search_action.setIcon(search_icon())
        self.theme_button.setIcon(theme_icon(light=light))
        self.theme_button.setToolTip(
            "Переключить на тёмную тему" if light else "Переключить на светлую тему"
        )
        self._refresh_github_auth_icon()

    def set_busy(self, busy: bool) -> None:
        self.repository_input.setEnabled(not busy)
        self.analyze_button.setEnabled(not busy)
        self.criteria_button.setEnabled(not busy)
        self.cancel_button.setEnabled(busy)
        self.action_stack.setCurrentWidget(self.cancel_button if busy else self.analyze_button)


class UpdateBanner(QFrame):
    """Subtle GitHub Primer info strip announcing a newer RepoScope release."""

    dismissed = Signal(str)
    download_requested = Signal(str)

    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.setObjectName("updateBanner")
        self._version: str = ""
        self._html_url: str = ""
        self._notes: str = ""

        layout = QHBoxLayout(self)
        layout.setContentsMargins(12, 8, 12, 8)
        layout.setSpacing(8)

        self.message_label = QLabel()
        self.message_label.setObjectName("updateBannerMessage")
        self.message_label.setTextFormat(Qt.TextFormat.PlainText)
        self.message_label.setWordWrap(True)

        self.download_button = QPushButton("Скачать ↗")
        self.download_button.setObjectName("updateDownloadButton")
        self.download_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.download_button.clicked.connect(self._open_download)

        self.dismiss_button = QPushButton("Скрыть")
        self.dismiss_button.setObjectName("updateDismissButton")
        self.dismiss_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.dismiss_button.clicked.connect(self.dismiss)

        layout.addWidget(self.message_label, 1)
        layout.addWidget(self.download_button)
        layout.addWidget(self.dismiss_button)

        self.refresh_theme()
        self.hide()

    @property
    def version(self) -> str:
        return self._version

    @property
    def html_url(self) -> str:
        return self._html_url

    def show_update(self, version: str | UpdateInfo, html_url: str = "", notes: str = "") -> None:
        if isinstance(version, UpdateInfo):
            info = version
            resolved_version = info.version
            resolved_url = info.html_url
            resolved_notes = info.notes
        else:
            resolved_version = str(version)
            resolved_url = str(html_url)
            resolved_notes = str(notes)

        cleaned_version = resolved_version.strip().lstrip("vV")
        if not cleaned_version or not is_safe_release_url(resolved_url):
            return

        self._version = cleaned_version
        self._html_url = resolved_url.strip()
        self._notes = resolved_notes.strip()
        self.message_label.setText(f"Доступна новая версия RepoScope v{self._version}")
        if self._notes:
            preview = self._notes.splitlines()[0][:240]
            self.setToolTip(preview)
        else:
            self.setToolTip("")
        self.show()

    def _open_download(self) -> None:
        if not is_safe_release_url(self._html_url):
            return
        self.download_requested.emit(self._html_url)
        QDesktopServices.openUrl(QUrl(self._html_url))

    def dismiss(self) -> None:
        dismissed_version = self._version
        self.hide()
        if dismissed_version:
            self.dismissed.emit(dismissed_version)

    def refresh_theme(self) -> None:
        bg = theme_color("badge_bg")
        border = theme_color("badge_border")
        text = theme_color("text")
        muted = theme_color("muted")
        blue = theme_color("blue")
        control = theme_color("control")
        control_hover = theme_color("control_hover")
        btn_border = theme_color("border")
        btn_border_hover = theme_color("border_hover")
        self.setStyleSheet(
            "QFrame#updateBanner {"
            f"background: {bg}; border: 1px solid {border}; border-radius: 6px;"
            "}"
            "QLabel#updateBannerMessage {"
            f"color: {text}; background: transparent; border: none; font-size: 13px; font-weight: 500;"
            "}"
            "QPushButton#updateDownloadButton {"
            f"min-height: 28px; padding: 0 12px; font-size: 12px; font-weight: 500;"
            f"color: {blue}; background: {control}; border: 1px solid {btn_border}; border-radius: 6px;"
            "}"
            "QPushButton#updateDownloadButton:hover {"
            f"background: {control_hover}; border-color: {btn_border_hover};"
            "}"
            "QPushButton#updateDismissButton {"
            f"min-height: 28px; padding: 0 8px; font-size: 12px; font-weight: 500;"
            f"color: {muted}; background: transparent; border: 1px solid transparent; border-radius: 6px;"
            "}"
            "QPushButton#updateDismissButton:hover {"
            f"color: {text}; background: {control_hover}; border-color: {btn_border};"
            "}"
        )


class RepositoryHeader(QFrame):
    open_requested = Signal()
    refresh_requested = Signal()

    def __init__(self) -> None:
        super().__init__()
        self.setObjectName("repositoryHeader")
        self.header_layout = QGridLayout(self)
        self.header_layout.setContentsMargins(20, 16, 20, 16)
        self.header_layout.setHorizontalSpacing(16)
        self.header_layout.setVerticalSpacing(8)

        self.eyebrow = QLabel("Публичный репозиторий")
        self.eyebrow.setObjectName("repositoryEyebrow")

        self.title = QLabel()
        self.title.setObjectName("repositoryTitle")
        self.title.setTextFormat(Qt.TextFormat.PlainText)
        self.title.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)

        self.description = QLabel()
        self.description.setObjectName("repositoryDescription")
        self.description.setTextFormat(Qt.TextFormat.PlainText)
        self.description.setWordWrap(True)

        self.open_button = QPushButton("Открыть на GitHub")
        self.open_button.setObjectName("secondaryButton")
        self.open_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.open_button.setIconSize(QSize(14, 14))

        self.refresh_button = QPushButton()
        self.refresh_button.setObjectName("iconButton")
        self.refresh_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.refresh_button.setIconSize(QSize(16, 16))
        self.refresh_button.setAccessibleName("Повторить анализ")
        self.refresh_button.setToolTip("Повторить анализ")

        self.open_button.clicked.connect(self.open_requested)
        self.refresh_button.clicked.connect(self.refresh_requested)

        self.actions_widget = QWidget()
        actions = QHBoxLayout(self.actions_widget)
        actions.setContentsMargins(0, 0, 0, 0)
        actions.setSpacing(8)
        actions.addWidget(self.open_button)
        actions.addWidget(self.refresh_button)

        self.header_layout.addWidget(self.eyebrow, 0, 0)
        self.header_layout.addWidget(
            self.actions_widget, 0, 1, 2, 1,
            Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignTop,
        )
        self.header_layout.addWidget(self.title, 1, 0)
        self.header_layout.addWidget(self.description, 2, 0, 1, 2)
        self.header_layout.setColumnStretch(0, 1)
        self.refresh_theme()

    def refresh_theme(self) -> None:
        self.open_button.setIcon(external_link_icon())
        self.refresh_button.setIcon(refresh_icon())

    def set_repository(self, full_name: str, description: str) -> None:
        self.title.setText(full_name)
        self.description.setText(description)
        self.description.setVisible(bool(description.strip()))

    def set_compact(self, compact: bool) -> None:
        if compact:
            self.header_layout.addWidget(self.eyebrow, 0, 0, 1, 2)
            self.header_layout.addWidget(self.title, 1, 0, 1, 2)
            self.header_layout.addWidget(self.description, 2, 0, 1, 2)
            self.header_layout.addWidget(self.actions_widget, 3, 0, 1, 2, Qt.AlignmentFlag.AlignLeft)
        else:
            self.header_layout.addWidget(self.eyebrow, 0, 0)
            self.header_layout.addWidget(self.title, 1, 0)
            self.header_layout.addWidget(
                self.actions_widget, 0, 1, 2, 1,
                Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignTop,
            )
            self.header_layout.addWidget(self.description, 2, 0, 1, 2)


class ScoreRing(QWidget):
    def __init__(self) -> None:
        super().__init__()
        self.score = 0
        self.color = theme_color("danger")
        self.setFixedSize(96, 96)

    def set_score(self, score: int) -> None:
        self.score = max(0, min(100, score))
        self.color = current_health_accent(self.score)[1]
        self.update()

    def refresh_theme(self) -> None:
        self.color = current_health_accent(self.score)[1]
        self.update()

    def paintEvent(self, event) -> None:
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        rect = QRectF(8, 8, self.width() - 16, self.height() - 16)
        track = QPen(
            QColor(theme_color("border")), 7,
            Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap,
        )
        painter.setPen(track)
        painter.drawArc(rect, 0, 360 * 16)
        if self.score > 0:
            arc = QPen(
                QColor(self.color), 7,
                Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap,
            )
            painter.setPen(arc)
            painter.drawArc(rect, 90 * 16, -int(360 * 16 * self.score / 100))
        painter.setPen(QColor(theme_color("text")))
        painter.setFont(_tabular_font(24, QFont.Weight.DemiBold))
        painter.drawText(rect, Qt.AlignmentFlag.AlignCenter, str(self.score))
        painter.end()


class HealthScoreCard(QFrame):
    details_requested = Signal()
    settings_requested = Signal()

    def __init__(self) -> None:
        super().__init__()
        self.setObjectName("healthCard")
        self.setMinimumHeight(128)
        self._interactive = False
        self._score = 0
        self._has_score = False
        self.setProperty("interactive", False)
        self.setFocusPolicy(Qt.FocusPolicy.StrongFocus)

        layout = QHBoxLayout(self)
        layout.setContentsMargins(16, 16, 16, 16)
        layout.setSpacing(16)

        self.ring = ScoreRing()
        # Kept as a non-visual accessibility/testing value source.
        self.value_label = QLabel("0 / 100", self)
        self.value_label.hide()

        labels = QVBoxLayout()
        labels.setContentsMargins(0, 0, 0, 0)
        labels.setSpacing(4)

        title_row = QHBoxLayout()
        title_row.setContentsMargins(0, 0, 0, 0)
        title_row.setSpacing(8)

        title = QLabel("Оценка проекта")
        title.setObjectName("metricTitle")
        self.profile_label = QLabel("Open Source")
        self.profile_label.setObjectName("profileBadge")
        self.settings_button = QPushButton("Настроить")
        self.settings_button.setObjectName("linkButton")
        self.settings_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.settings_button.setToolTip("Изменить критерии, пороги и веса")
        self.settings_button.clicked.connect(self.settings_requested)

        title_row.addWidget(title)
        title_row.addWidget(self.profile_label)
        title_row.addStretch(1)
        title_row.addWidget(self.settings_button)

        self.rating = QLabel("Оценка недоступна")
        self.rating.setObjectName("healthRating")
        self.explanation = QLabel("По выбранным требованиям и весам")
        self.explanation.setObjectName("mutedLabel")
        self.explanation.setWordWrap(True)
        self.interaction_hint = QLabel("Подробнее о расчёте")
        self.interaction_hint.setObjectName("healthHint")
        self.interaction_hint.hide()

        labels.addStretch(1)
        labels.addLayout(title_row)
        labels.addWidget(self.rating)
        labels.addWidget(self.explanation)
        labels.addWidget(self.interaction_hint)
        labels.addStretch(1)

        layout.addWidget(self.ring)
        layout.addLayout(labels, 1)

        for child in (self.ring, title, self.rating, self.explanation, self.interaction_hint):
            child.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)

    def set_profile(self, profile_name: str) -> None:
        self.profile_label.setText(profile_name)

    def set_score(self, score: int) -> None:
        self._score = score
        self._has_score = True
        self.ring.set_score(score)
        self.value_label.setText(f"{score} / 100")
        accent_name, accent_color = current_health_accent(score)
        self.value_label.setProperty("accent", accent_name)
        if score >= 75:
            rating = "Отличное состояние"
        elif score >= 40:
            rating = "Требует внимания"
        else:
            rating = "Низкий показатель"
        self.rating.setText(rating)
        self.rating.setStyleSheet(f"color: {accent_color}; font-weight: 600;")

    def refresh_theme(self) -> None:
        self.ring.refresh_theme()
        if self._has_score:
            self.set_score(self._score)

    def set_interactive(self, interactive: bool) -> None:
        self._interactive = interactive
        self.setProperty("interactive", interactive)
        self.setCursor(Qt.CursorShape.PointingHandCursor if interactive else Qt.CursorShape.ArrowCursor)
        self.interaction_hint.setVisible(interactive)
        self.setToolTip("Нажмите, чтобы посмотреть расшифровку оценки" if interactive else "")
        self.style().unpolish(self)
        self.style().polish(self)

    def is_interactive(self) -> bool:
        return self._interactive

    def mouseReleaseEvent(self, event) -> None:
        if (
            self._interactive
            and event.button() == Qt.MouseButton.LeftButton
            and self.rect().contains(event.position().toPoint())
        ):
            self.details_requested.emit()
            event.accept()
            return
        super().mouseReleaseEvent(event)

    def keyPressEvent(self, event) -> None:
        if self._interactive and event.key() in {Qt.Key.Key_Return, Qt.Key.Key_Enter, Qt.Key.Key_Space}:
            self.details_requested.emit()
            event.accept()
            return
        super().keyPressEvent(event)

    def set_value(self, value: str, accent: str = "") -> None:
        """Compatibility with the former metric-card API."""
        try:
            score = int(value.split()[0])
        except (ValueError, IndexError):
            score = 0
        self.set_score(score)


class HealthDetailsDialog(QDialog):
    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.setObjectName("healthDetailsDialog")
        self.setWindowTitle("Расшифровка оценки")
        self.setModal(False)
        self.setMinimumSize(460, 380)
        self.resize(700, 640)
        self._last_report: tuple[int, list[dict], str] | None = None

        layout = QVBoxLayout(self)
        layout.setContentsMargins(20, 20, 20, 20)
        layout.setSpacing(12)

        self.heading = QLabel("Расшифровка оценки")
        self.heading.setObjectName("dialogTitle")
        self.score_label = QLabel()
        self.score_label.setObjectName("dialogScore")

        self.browser = QTextBrowser()
        self.browser.setObjectName("healthDetailsBrowser")
        self.browser.document().setDefaultStyleSheet(current_document_css())
        self.browser.setOpenLinks(False)
        self.browser.setOpenExternalLinks(False)

        self.buttons = QDialogButtonBox(QDialogButtonBox.StandardButton.Close)
        self.buttons.button(QDialogButtonBox.StandardButton.Close).setText("Закрыть")
        self.buttons.rejected.connect(self.reject)

        layout.addWidget(self.heading)
        layout.addWidget(self.score_label)
        layout.addWidget(self.browser, 1)
        layout.addWidget(self.buttons)

    def refresh_theme(self) -> None:
        self.browser.document().setDefaultStyleSheet(current_document_css())
        if self._last_report is not None:
            self.set_report(*self._last_report)

    def set_report(self, score: int, categories: list[dict], profile_name: str = "") -> None:
        self._last_report = (score, categories, profile_name)
        color = current_health_accent(score)[1]
        border = theme_color("border")
        muted = theme_color("muted")
        profile_suffix = f" · {profile_name}" if profile_name else ""
        self.score_label.setText(f"Итоговая оценка: {score} из 100{profile_suffix}")
        self.score_label.setStyleSheet(f"color: {color}; font-weight: 600;")

        sections: list[str] = []
        for index, category in enumerate(categories):
            title = escape(str(category.get("title", "Категория")))
            points = escape(str(category.get("points", 0)))
            maximum = escape(str(category.get("maximum", 0)))
            explanation = escape(str(category.get("explanation", "Нет пояснения")))
            recommendation = escape(str(category.get("recommendation", "Нет рекомендаций")))
            available = bool(category.get("available", True))
            result_text = f"{points} из {maximum}" if available else "не учитывается"
            divider = f"border-bottom: 1px solid {border}; padding-bottom: 12px;" if index < len(categories) - 1 else ""
            sections.append(
                f'<div style="margin-bottom: 12px; {divider}">'
                f'<h3 style="margin-top: 0; margin-bottom: 4px;">{title} — '
                f'<span style="color:{muted}; font-weight: 500;">{result_text}</span></h3>'
                f'<p style="margin-top: 4px; margin-bottom: 6px;">{explanation}</p>'
                f'<p style="margin-top: 0; margin-bottom: 0; color:{muted};">'
                f'<b style="color:{theme_color("text")}; font-weight: 600;">Рекомендация:</b> {recommendation}</p>'
                '</div>'
            )
        self.browser.setHtml("".join(sections))
        self.browser.verticalScrollBar().setValue(0)


class _AuthTaskWorker(QObject):
    """Runs loopback browser OAuth, pairing-code exchange, PAT validation, or logout off the UI thread."""

    browser_ready = Signal(str)
    status_update = Signal(str)
    succeeded = Signal(object)
    failed = Signal(str)
    finished = Signal()

    def __init__(
        self,
        action: str,
        auth_store: AuthStore,
        payload: str = "",
        cancel_event: Event | None = None,
    ) -> None:
        super().__init__()
        self.action = action
        self.auth_store = auth_store
        self.payload = payload
        self.cancel_event = cancel_event or Event()

    @Slot()
    def run(self) -> None:
        try:
            if self.action == "browser":
                with DesktopLoopbackAuth(site_url=self.auth_store.site_url) as loopback:
                    self.browser_ready.emit(loopback.connect_url)
                    self.status_update.emit(
                        "Ожидание подтверждения в браузере… Если вы уже вошли на сайте, синхронизация пройдёт автоматически."
                    )
                    code = loopback.wait_for_code(cancel_event=self.cancel_event)
                    self.status_update.emit("Сохраняем синхронизированную сессию…")
                    session = self.auth_store.exchange_code(code, loopback.state)
                self.succeeded.emit(session)
            elif self.action == "pairing":
                self.status_update.emit("Подключаем аккаунт по коду с сайта…")
                session = self.auth_store.exchange_pairing_code(self.payload)
                self.succeeded.emit(session)
            elif self.action == "pat":
                self.status_update.emit("Проверяем личный токен через GitHub API…")
                session = self.auth_store.save_personal_token(self.payload)
                self.succeeded.emit(session)
            elif self.action == "logout":
                self.status_update.emit("Отключаем аккаунт…")
                self.auth_store.logout(revoke_remote=True)
                self.succeeded.emit(None)
            else:
                raise AuthSyncError("Неизвестное действие авторизации.")
        except AuthSyncError as exc:
            self.failed.emit(str(exc))
        except Exception as exc:
            self.failed.emit(f"Ошибка авторизации: {exc}")
        finally:
            self.finished.emit()


class GitHubAccountDialog(QDialog):
    """GitHub Primer account & cross-surface sync dialog."""

    session_changed = Signal(object)

    def __init__(self, auth_store: AuthStore, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.setObjectName("githubAccountDialog")
        self.setWindowTitle("Вход через GitHub и синхронизация")
        self.setModal(False)
        self.setMinimumSize(480, 420)
        self.resize(540, 500)

        self.auth_store = auth_store
        self._session: StoredAuthSession | None = None
        self._thread: QThread | None = None
        self._worker: _AuthTaskWorker | None = None
        self._cancel_event: Event | None = None
        self._busy = False

        root = QVBoxLayout(self)
        root.setContentsMargins(20, 20, 20, 20)
        root.setSpacing(12)

        header = QHBoxLayout()
        header.setContentsMargins(0, 0, 0, 0)
        header.setSpacing(10)
        self.brand_icon_label = QLabel()
        self.brand_icon_label.setFixedSize(24, 24)
        self.heading = QLabel("Аккаунт GitHub")
        self.heading.setObjectName("dialogTitle")
        header.addWidget(self.brand_icon_label)
        header.addWidget(self.heading, 1)
        root.addLayout(header)

        self.status_card = QFrame()
        self.status_card.setObjectName("authStatusCard")
        self.status_card.setProperty("connected", False)
        status_layout = QVBoxLayout(self.status_card)
        status_layout.setContentsMargins(16, 14, 16, 14)
        status_layout.setSpacing(6)
        self.status_title = QLabel()
        self.status_title.setObjectName("authStatusTitle")
        self.status_title.setTextFormat(Qt.TextFormat.PlainText)
        self.status_description = QLabel()
        self.status_description.setObjectName("mutedLabel")
        self.status_description.setWordWrap(True)
        status_layout.addWidget(self.status_title)
        status_layout.addWidget(self.status_description)
        root.addWidget(self.status_card)

        browser_card = QFrame()
        browser_card.setObjectName("authSectionCard")
        browser_layout = QVBoxLayout(browser_card)
        browser_layout.setContentsMargins(16, 14, 16, 14)
        browser_layout.setSpacing(10)

        browser_hint = QLabel(
            "Если вы уже вошли на сайте RepoScope, браузер синхронизирует настольное приложение в 1 клик. "
            "Если нет — вход выполнится сразу для сайта, приложения и расширения."
        )
        browser_hint.setObjectName("mutedLabel")
        browser_hint.setWordWrap(True)

        browser_actions = QHBoxLayout()
        browser_actions.setContentsMargins(0, 0, 0, 0)
        browser_actions.setSpacing(8)
        self.browser_auth_button = QPushButton("Войти / синхронизировать через браузер")
        self.browser_auth_button.setObjectName("primaryButton")
        self.browser_auth_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.browser_auth_button.setIconSize(QSize(16, 16))
        self.browser_auth_button.setDefault(True)
        self.browser_auth_button.clicked.connect(self._start_browser_auth)

        self.cancel_auth_button = QPushButton("Отмена")
        self.cancel_auth_button.setObjectName("cancelButton")
        self.cancel_auth_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.cancel_auth_button.clicked.connect(self._cancel_active_auth)
        self.cancel_auth_button.hide()

        browser_actions.addWidget(self.browser_auth_button, 1)
        browser_actions.addWidget(self.cancel_auth_button)

        browser_layout.addWidget(browser_hint)
        browser_layout.addLayout(browser_actions)
        root.addWidget(browser_card)

        pairing_card = QFrame()
        pairing_card.setObjectName("authSectionCard")
        pairing_layout = QVBoxLayout(pairing_card)
        pairing_layout.setContentsMargins(16, 14, 16, 14)
        pairing_layout.setSpacing(8)
        pairing_title = QLabel("Ввести код с сайта (RS-XXXX-XXXX)")
        pairing_title.setObjectName("sectionTitle")
        pairing_row = QHBoxLayout()
        pairing_row.setContentsMargins(0, 0, 0, 0)
        pairing_row.setSpacing(8)
        self.pairing_input = QLineEdit()
        self.pairing_input.setPlaceholderText("RS-XXXX-XXXX")
        self.pairing_input.setClearButtonEnabled(True)
        self.pairing_input.returnPressed.connect(self._submit_pairing_code)
        self.pairing_button = QPushButton("Подключить по коду")
        self.pairing_button.setObjectName("secondaryButton")
        self.pairing_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.pairing_button.clicked.connect(self._submit_pairing_code)
        pairing_row.addWidget(self.pairing_input, 1)
        pairing_row.addWidget(self.pairing_button)
        pairing_layout.addWidget(pairing_title)
        pairing_layout.addLayout(pairing_row)
        root.addWidget(pairing_card)

        self.pat_toggle_button = QPushButton("Или личный токен GitHub (PAT)")
        self.pat_toggle_button.setObjectName("linkButton")
        self.pat_toggle_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.pat_toggle_button.setCheckable(True)
        self.pat_toggle_button.toggled.connect(self._toggle_pat_panel)
        root.addWidget(self.pat_toggle_button, 0, Qt.AlignmentFlag.AlignLeft)

        self.pat_panel = QFrame()
        self.pat_panel.setObjectName("authSectionCard")
        pat_layout = QVBoxLayout(self.pat_panel)
        pat_layout.setContentsMargins(16, 12, 16, 12)
        pat_layout.setSpacing(8)
        pat_hint = QLabel("Локальный резервный вход без сервера синхронизации (хранится с правами 0600).")
        pat_hint.setObjectName("mutedLabel")
        pat_hint.setWordWrap(True)
        pat_row = QHBoxLayout()
        pat_row.setContentsMargins(0, 0, 0, 0)
        pat_row.setSpacing(8)
        self.pat_input = QLineEdit()
        self.pat_input.setEchoMode(QLineEdit.EchoMode.Password)
        self.pat_input.setPlaceholderText("ghp_... или github_pat_...")
        self.pat_input.returnPressed.connect(self._submit_pat)
        self.pat_button = QPushButton("Сохранить токен")
        self.pat_button.setObjectName("secondaryButton")
        self.pat_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.pat_button.clicked.connect(self._submit_pat)
        pat_row.addWidget(self.pat_input, 1)
        pat_row.addWidget(self.pat_button)
        pat_layout.addWidget(pat_hint)
        pat_layout.addLayout(pat_row)
        self.pat_panel.hide()
        root.addWidget(self.pat_panel)

        self.feedback_label = QLabel()
        self.feedback_label.setObjectName("authFeedbackLabel")
        self.feedback_label.setWordWrap(True)
        self.feedback_label.hide()
        root.addWidget(self.feedback_label)

        root.addStretch(1)

        footer = QHBoxLayout()
        footer.setContentsMargins(0, 0, 0, 0)
        footer.setSpacing(8)
        self.logout_button = QPushButton("Выйти из аккаунта")
        self.logout_button.setObjectName("cancelButton")
        self.logout_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.logout_button.clicked.connect(self._logout)
        self.logout_button.hide()

        self.close_button = QPushButton("Закрыть")
        self.close_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.close_button.clicked.connect(self.reject)

        footer.addWidget(self.logout_button)
        footer.addStretch(1)
        footer.addWidget(self.close_button)
        root.addLayout(footer)

        self.refresh_theme()
        self.sync_session(self.auth_store.load())

    def refresh_theme(self) -> None:
        self.brand_icon_label.setPixmap(octocat_icon(theme_color("text"), 24).pixmap(24, 24))
        self.browser_auth_button.setIcon(octocat_icon("#FFFFFF", 16))

    def sync_session(self, session: StoredAuthSession | None) -> None:
        self._session = session
        connected = session is not None
        self.status_card.setProperty("connected", connected)
        self.status_card.style().unpolish(self.status_card)
        self.status_card.style().polish(self.status_card)
        if session is not None:
            self.status_title.setText(f"Подключён @{session.login} · Вход сохранён и синхронизирован")
            if session.source == "pat":
                self.status_description.setText(
                    "Используется сохранённый личный токен GitHub (PAT) · лимит 5 000 запросов в час."
                )
            else:
                self.status_description.setText(
                    "Сессия сохранена локально и автоматически обновляется без повторного входа · 5 000 зап/ч."
                )
            self.browser_auth_button.setText("Обновить / пересинхронизировать через браузер")
        else:
            self.status_title.setText("Войдите через GitHub")
            self.status_description.setText(
                "Вход сохраняется навсегда и синхронизируется с сайтом и расширением браузера · 5 000 зап/ч."
            )
            self.browser_auth_button.setText("Войти / синхронизировать через браузер")
        self.logout_button.setVisible(connected)

    def _toggle_pat_panel(self, checked: bool) -> None:
        self.pat_panel.setVisible(checked)

    def _set_feedback(self, message: str, state: str = "") -> None:
        self.feedback_label.setText(message)
        self.feedback_label.setProperty("state", state)
        self.feedback_label.style().unpolish(self.feedback_label)
        self.feedback_label.style().polish(self.feedback_label)
        self.feedback_label.setVisible(bool(message))

    def _set_busy(self, busy: bool, *, cancellable: bool = False) -> None:
        self._busy = busy
        self.browser_auth_button.setEnabled(not busy)
        self.pairing_input.setEnabled(not busy)
        self.pairing_button.setEnabled(not busy)
        self.pat_input.setEnabled(not busy)
        self.pat_button.setEnabled(not busy)
        self.logout_button.setEnabled(not busy)
        self.cancel_auth_button.setVisible(busy and cancellable)
        self.cancel_auth_button.setEnabled(busy and cancellable)

    def _start_worker(self, action: str, payload: str = "", *, cancellable: bool = False) -> None:
        if self._thread is not None:
            return
        self._cancel_event = Event()
        self._thread = QThread(self)
        self._worker = _AuthTaskWorker(action, self.auth_store, payload, self._cancel_event)
        self._worker.moveToThread(self._thread)
        self._thread.started.connect(self._worker.run)
        self._worker.browser_ready.connect(self._open_connect_url)
        self._worker.status_update.connect(lambda msg: self._set_feedback(msg, "loading"))
        self._worker.succeeded.connect(self._on_worker_succeeded)
        self._worker.failed.connect(self._on_worker_failed)
        self._worker.finished.connect(self._thread.quit)
        self._worker.finished.connect(self._worker.deleteLater)
        self._thread.finished.connect(self._on_worker_finished)
        self._thread.finished.connect(self._thread.deleteLater)
        self._set_busy(True, cancellable=cancellable)
        self._thread.start()

    def _start_browser_auth(self) -> None:
        self._set_feedback("Запускаем локальный обработчик входа…", "loading")
        self._start_worker("browser", cancellable=True)

    def _submit_pairing_code(self) -> None:
        code = self.pairing_input.text().strip()
        if not code:
            self._set_feedback("Введите код с сайта RepoScope (например, RS-XXXX-XXXX).", "error")
            return
        self._set_feedback("Проверяем код подключения…", "loading")
        self._start_worker("pairing", code)

    def _submit_pat(self) -> None:
        token = self.pat_input.text().strip()
        if not token:
            self._set_feedback("Введите личный токен GitHub (PAT).", "error")
            return
        self._set_feedback("Проверяем личный токен…", "loading")
        self._start_worker("pat", token)

    def _logout(self) -> None:
        self._set_feedback("Выполняем выход из аккаунта…", "loading")
        self._start_worker("logout")

    def _cancel_active_auth(self) -> None:
        if self._cancel_event is not None:
            self._cancel_event.set()
            self.cancel_auth_button.setEnabled(False)
            self._set_feedback("Отмена авторизации…", "loading")

    @Slot(str)
    def _open_connect_url(self, url: str) -> None:
        if not QDesktopServices.openUrl(QUrl(url)):
            try:
                webbrowser.open(url)
            except Exception:
                self._set_feedback(f"Откройте ссылку вручную в браузере: {url}", "error")

    @Slot(object)
    def _on_worker_succeeded(self, session: StoredAuthSession | None) -> None:
        self.pairing_input.clear()
        self.pat_input.clear()
        self.sync_session(session)
        if session is not None:
            self._set_feedback(
                f"Аккаунт @{session.login} успешно подключён и сохранён.", "success"
            )
        else:
            self._set_feedback("Выход из аккаунта выполнен.", "success")
        self.session_changed.emit(session)

    @Slot(str)
    def _on_worker_failed(self, message: str) -> None:
        self._set_feedback(message, "error")

    @Slot()
    def _on_worker_finished(self) -> None:
        self._worker = None
        self._thread = None
        self._cancel_event = None
        self._set_busy(False)

    def _stop_running_worker(self) -> None:
        if self._cancel_event is not None:
            self._cancel_event.set()
        if self._thread is not None and self._thread.isRunning():
            self._thread.quit()
            self._thread.wait(2000)

    def reject(self) -> None:
        self._stop_running_worker()
        super().reject()

    def closeEvent(self, event) -> None:
        self._stop_running_worker()
        super().closeEvent(event)


class EvaluationSettingsDialog(QDialog):
    """Edit a preset's thresholds and weights without exposing formula syntax."""

    profile_applied = Signal(object)

    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.setObjectName("evaluationSettingsDialog")
        self.setWindowTitle("Критерии оценки")
        self.setModal(False)
        self.setMinimumSize(660, 520)
        self.resize(780, 660)
        self._controls: dict[str, tuple[QCheckBox, QSpinBox, QSpinBox, EvaluationCriterion]] = {}
        self._current_profile = PRESET_PROFILES["open_source"]
        self._custom_profile_meta: tuple[str, str] | None = None

        root = QVBoxLayout(self)
        root.setContentsMargins(20, 20, 20, 20)
        root.setSpacing(12)

        heading = QLabel("Критерии оценки")
        heading.setObjectName("dialogTitle")
        intro = QLabel(
            "Выберите готовый профиль или настройте пороги и веса. Итоговый балл всегда приводится к шкале 0–100."
        )
        intro.setObjectName("mutedLabel")
        intro.setWordWrap(True)
        root.addWidget(heading)
        root.addWidget(intro)

        preset_row = QHBoxLayout()
        preset_row.setContentsMargins(0, 0, 0, 0)
        preset_row.setSpacing(8)
        preset_row.addWidget(QLabel("Профиль"))
        self.profile_combo = QComboBox()
        for key, profile in PRESET_PROFILES.items():
            self.profile_combo.addItem(profile.name, key)
        self.profile_combo.currentIndexChanged.connect(self._load_selected_profile)
        preset_row.addWidget(self.profile_combo, 1)

        self.import_button = QPushButton("Импорт JSON")
        self.import_button.setObjectName("secondaryButton")
        self.import_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.import_button.setToolTip("Загрузить критерии оценки из JSON-файла")
        self.import_button.clicked.connect(self._import_profile_json)
        preset_row.addWidget(self.import_button)

        self.export_button = QPushButton("Экспорт JSON")
        self.export_button.setObjectName("secondaryButton")
        self.export_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.export_button.setToolTip("Сохранить текущие критерии оценки в JSON-файл")
        self.export_button.clicked.connect(self._export_profile_json)
        preset_row.addWidget(self.export_button)

        root.addLayout(preset_row)

        self.description = QLabel()
        self.description.setObjectName("mutedLabel")
        self.description.setWordWrap(True)
        root.addWidget(self.description)

        self.criteria_scroll = QScrollArea()
        self.criteria_scroll.setWidgetResizable(True)
        self.criteria_scroll.setObjectName("criteriaScroll")
        self.criteria_host = QWidget()
        self.criteria_grid = QGridLayout(self.criteria_host)
        self.criteria_grid.setContentsMargins(12, 12, 12, 12)
        self.criteria_grid.setHorizontalSpacing(12)
        self.criteria_grid.setVerticalSpacing(8)
        self.criteria_scroll.setWidget(self.criteria_host)
        root.addWidget(self.criteria_scroll, 1)

        self.total_label = QLabel()
        self.total_label.setObjectName("weightTotal")
        root.addWidget(self.total_label)

        self.buttons = QDialogButtonBox(
            QDialogButtonBox.StandardButton.Apply | QDialogButtonBox.StandardButton.Close
        )
        apply_button = self.buttons.button(QDialogButtonBox.StandardButton.Apply)
        close_button = self.buttons.button(QDialogButtonBox.StandardButton.Close)
        apply_button.setText("Применить")
        apply_button.setObjectName("primaryButton")
        apply_button.setCursor(Qt.CursorShape.PointingHandCursor)
        close_button.setText("Закрыть")
        close_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.buttons.clicked.connect(self._handle_button)
        self.buttons.rejected.connect(self.reject)
        root.addWidget(self.buttons)
        self._render_profile(self._current_profile)

    def set_profile(self, profile: EvaluationProfile) -> None:
        self._current_profile = profile
        preset_key = profile.key if profile.key in PRESET_PROFILES else None
        if preset_key:
            self._custom_profile_meta = None
            index = self.profile_combo.findData(preset_key)
            self.profile_combo.blockSignals(True)
            self.profile_combo.setCurrentIndex(index)
            self.profile_combo.blockSignals(False)
        else:
            self._custom_profile_meta = (profile.name, profile.description)
        self._render_profile(profile)

    def _clear_grid(self) -> None:
        while self.criteria_grid.count():
            item = self.criteria_grid.takeAt(0)
            if item.widget():
                item.widget().deleteLater()
        self._controls.clear()

    def _load_selected_profile(self) -> None:
        key = self.profile_combo.currentData()
        self._custom_profile_meta = None
        self._current_profile = PRESET_PROFILES[str(key)]
        self._render_profile(self._current_profile)

    def _render_profile(self, profile: EvaluationProfile) -> None:
        self._clear_grid()
        self.description.setText(profile.description)
        for column, text in enumerate(("Критерий", "Условие", "Порог", "Вес")):
            label = QLabel(text)
            label.setObjectName("tableHeader")
            self.criteria_grid.addWidget(label, 0, column)
        existing = {item.key: item for item in profile.criteria}
        expanded = tuple(
            existing.get(key, criterion(key, 0, enabled=False))
            for key in CRITERION_LIBRARY
        )
        for row, item in enumerate(expanded, start=1):
            enabled = QCheckBox(item.title)
            enabled.setChecked(item.enabled)
            condition = QLabel({
                "min": "не менее",
                "max": "не более",
                "max_zero": "не более",
                "bool": "обязательно",
            }[item.comparison])
            condition.setObjectName("mutedLabel")
            target = QSpinBox(self.criteria_host)
            target.setRange(0, 10000)
            target.setValue(round(item.target))
            target.setSuffix(f" {item.unit}" if item.unit else "")
            target.setEnabled(item.comparison != "bool")
            weight = QSpinBox()
            weight.setRange(0, 100)
            weight.setValue(item.weight)
            weight.setSuffix(" %")
            enabled.toggled.connect(self._update_total)
            weight.valueChanged.connect(self._update_total)
            self.criteria_grid.addWidget(enabled, row, 0)
            self.criteria_grid.addWidget(condition, row, 1)
            if item.comparison == "bool":
                target.hide()
                placeholder = QLabel("—")
                placeholder.setObjectName("mutedLabel")
                self.criteria_grid.addWidget(placeholder, row, 2)
            else:
                self.criteria_grid.addWidget(target, row, 2)
            self.criteria_grid.addWidget(weight, row, 3)
            self._controls[item.key] = (enabled, target, weight, item)
        self.criteria_grid.setColumnStretch(0, 2)
        self.criteria_grid.setColumnStretch(1, 1)
        self.criteria_grid.setColumnStretch(2, 1)
        self.criteria_grid.setColumnStretch(3, 1)
        self._update_total()

    def _update_total(self) -> None:
        total = sum(
            weight.value()
            for enabled, _target, weight, _item in self._controls.values()
            if enabled.isChecked()
        )
        note = "итоговые веса будут приведены к 100%" if total != 100 else "профиль сбалансирован"
        self.total_label.setText(f"Сумма активных весов: {total}% — {note}")
        self.total_label.setProperty("balanced", total == 100)
        self.total_label.style().unpolish(self.total_label)
        self.total_label.style().polish(self.total_label)

    def _build_profile(self) -> EvaluationProfile:
        base_key = str(self.profile_combo.currentData())
        base = PRESET_PROFILES[base_key]
        criteria = tuple(
            EvaluationCriterion(
                key=item.key,
                title=item.title,
                metric=item.metric,
                comparison=item.comparison,
                target=target.value(),
                weight=weight.value(),
                unit=item.unit,
                enabled=enabled.isChecked(),
            )
            for enabled, target, weight, item in self._controls.values()
        )
        base_by_key = {item.key: item for item in base.criteria}
        expanded_base = tuple(
            base_by_key.get(key, criterion(key, 0, enabled=False))
            for key in CRITERION_LIBRARY
        )
        if criteria == expanded_base:
            return base
        if self._custom_profile_meta is not None:
            custom_name, custom_desc = self._custom_profile_meta
            return EvaluationProfile("custom", custom_name, custom_desc, criteria)
        return EvaluationProfile("custom", f"{base.name} · свой", "Пользовательские критерии и веса", criteria)

    def export_profile_to_file(self, path: str) -> bool:
        profile = self._build_profile()
        try:
            export_profile_json(profile, path)
        except OSError as exc:
            QMessageBox.warning(
                self,
                "Ошибка экспорта",
                f"Не удалось сохранить файл критериев: {exc}",
            )
            return False
        return True

    def import_profile_from_file(self, path: str) -> bool:
        try:
            profile = import_profile_json(path)
        except (OSError, ValueError) as exc:
            QMessageBox.warning(
                self,
                "Ошибка импорта",
                f"Не удалось загрузить критерии из JSON: {exc}",
            )
            return False
        self.set_profile(profile)
        return True

    def _export_profile_json(self) -> None:
        path, _ = QFileDialog.getSaveFileName(
            self,
            "Экспорт критериев оценки",
            "reposcope-criteria.json",
            "JSON (*.json)",
        )
        if path:
            self.export_profile_to_file(path)

    def _import_profile_json(self) -> None:
        path, _ = QFileDialog.getOpenFileName(
            self,
            "Импорт критериев оценки",
            "",
            "JSON (*.json)",
        )
        if path:
            self.import_profile_from_file(path)

    def _handle_button(self, button: QPushButton) -> None:
        if self.buttons.standardButton(button) == QDialogButtonBox.StandardButton.Apply:
            profile = self._build_profile()
            if not any(item.enabled and item.weight > 0 for item in profile.criteria):
                self.total_label.setText("Включите хотя бы один критерий с ненулевым весом")
                self.total_label.setProperty("balanced", False)
                return
            self._current_profile = profile
            self.profile_applied.emit(profile)


class MetricCard(QFrame):
    def __init__(self, title: str, *, technical: bool = False, accent: str = "") -> None:
        super().__init__()
        self.setObjectName("metricCard")
        self.setMinimumHeight(112)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(16, 16, 16, 16)
        layout.setSpacing(8)
        self.title_label = QLabel(title)
        self.title_label.setObjectName("metricTitle")
        self.value_label = QLabel("—")
        self.value_label.setObjectName("metricValue")
        self.value_label.setProperty("technical", technical)
        self.value_label.setTextFormat(Qt.TextFormat.PlainText)
        self.value_label.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        self.value_label.setFont(
            _tabular_font(16 if technical else 24, QFont.Weight.DemiBold)
        )
        self.accent = accent
        layout.addWidget(self.title_label)
        layout.addStretch(1)
        layout.addWidget(self.value_label)

    def set_value(self, value: str, accent: str | None = None) -> None:
        self.value_label.setText(value)
        self.value_label.setProperty("accent", self.accent if accent is None else accent)
        self.value_label.style().unpolish(self.value_label)
        self.value_label.style().polish(self.value_label)


@dataclass(frozen=True)
class LanguagePart:
    name: str
    percent: float
    color: str


def language_color(name: str, index: int) -> str:
    """Return official GitHub Linguist color or a clean fallback token."""
    if name == "Другие":
        return theme_color("muted")
    if name in GITHUB_LANGUAGE_COLORS:
        return GITHUB_LANGUAGE_COLORS[name]
    return LANGUAGE_FALLBACK_PALETTE[index % len(LANGUAGE_FALLBACK_PALETTE)]


class LanguageBar(QWidget):
    def __init__(self) -> None:
        super().__init__()
        self.parts: list[LanguagePart] = []
        self.setFixedHeight(8)

    def set_parts(self, parts: list[LanguagePart]) -> None:
        self.parts = parts
        self.update()

    def paintEvent(self, event) -> None:
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        path = QPainterPath()
        path.addRoundedRect(QRectF(0, 0, self.width(), self.height()), 4, 4)
        painter.setClipPath(path)
        painter.fillRect(self.rect(), QColor(theme_color("surface_nested")))

        x = 0.0
        gap = 2.0 if len(self.parts) > 1 else 0.0
        separator_color = QColor(theme_color("surface"))
        for index, part in enumerate(self.parts):
            width = self.width() * part.percent / 100.0
            if width <= 0:
                continue
            draw_width = max(1.0, width - (gap if index < len(self.parts) - 1 else 0.0))
            painter.fillRect(QRectF(x, 0, draw_width, self.height()), QColor(part.color))
            if gap and index < len(self.parts) - 1:
                painter.fillRect(QRectF(x + draw_width, 0, gap, self.height()), separator_color)
            x += width
        painter.end()


class LanguageDistribution(QFrame):
    PALETTE = LANGUAGE_FALLBACK_PALETTE

    def __init__(self) -> None:
        super().__init__()
        self.setObjectName("contentCard")
        self.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Preferred)
        self._last_languages: dict[str, int] = {}

        layout = QVBoxLayout(self)
        layout.setContentsMargins(16, 16, 16, 16)
        layout.setSpacing(12)

        title = QLabel("Языки")
        title.setObjectName("sectionTitle")
        self.bar = LanguageBar()
        self.legend = QWidget()
        self.legend_layout = QGridLayout(self.legend)
        self.legend_layout.setContentsMargins(0, 0, 0, 0)
        self.legend_layout.setHorizontalSpacing(16)
        self.legend_layout.setVerticalSpacing(8)

        layout.addWidget(title)
        layout.addWidget(self.bar)
        layout.addWidget(self.legend)
        layout.addStretch(1)

    def refresh_theme(self) -> None:
        if self._last_languages:
            self.set_languages(self._last_languages)
        else:
            self.bar.update()

    def set_languages(self, languages: dict[str, int]) -> None:
        self._last_languages = dict(languages)
        while self.legend_layout.count():
            item = self.legend_layout.takeAt(0)
            if item.widget():
                item.widget().deleteLater()

        total = sum(languages.values())
        ordered = sorted(languages.items(), key=lambda item: item[1], reverse=True)
        visible = ordered[:7]
        if len(ordered) > 7:
            visible.append(("Другие", sum(value for _, value in ordered[7:])))

        muted = theme_color("muted")
        parts: list[LanguagePart] = []
        if not visible or total <= 0:
            empty = QLabel("Языки не определены")
            empty.setObjectName("mutedLabel")
            self.legend_layout.addWidget(empty, 0, 0)
            self.bar.set_parts([])
            return

        for index, (name, size) in enumerate(visible):
            percent = size / total * 100.0 if total else 0.0
            color = language_color(name, index)
            parts.append(LanguagePart(name, percent, color))
            item = QLabel(
                f'<span style="color:{color};">&#9679;</span>&nbsp;'
                f'<span style="font-weight:600;">{escape(name)}</span>&nbsp;'
                f'<span style="color:{muted};">{percent:.1f}%</span>'
            )
            item.setTextFormat(Qt.TextFormat.RichText)
            self.legend_layout.addWidget(item, index // 2, index % 2)
        self.legend_layout.setColumnStretch(0, 1)
        self.legend_layout.setColumnStretch(1, 1)
        self.bar.set_parts(parts)


class OverviewPage(QScrollArea):
    def __init__(self) -> None:
        super().__init__()
        self.setWidgetResizable(True)
        self.setFrameShape(QFrame.Shape.NoFrame)
        self._compact = False
        self._languages_visible = False

        content = QWidget()
        self.content_layout = QGridLayout(content)
        self.content_layout.setContentsMargins(0, 0, 4, 4)
        self.content_layout.setHorizontalSpacing(12)
        self.content_layout.setVerticalSpacing(12)

        self.summary = QTextBrowser()
        self.summary.setObjectName("overviewSummary")
        self.summary.setMinimumHeight(220)
        self.summary.document().setDefaultStyleSheet(current_document_css())
        self.summary.setOpenLinks(False)
        self.summary.setOpenExternalLinks(False)

        self.languages = LanguageDistribution()
        self.languages.hide()

        self._apply_layout()
        self.setWidget(content)

    def set_compact(self, compact: bool) -> None:
        if self._compact == compact:
            return
        self._compact = compact
        self._apply_layout()

    def set_languages_visible(self, visible: bool) -> None:
        self._languages_visible = visible
        self.languages.setVisible(visible)
        self._apply_layout()

    def refresh_theme(self) -> None:
        self.summary.document().setDefaultStyleSheet(current_document_css())
        self.languages.refresh_theme()

    def _apply_layout(self) -> None:
        self.content_layout.removeWidget(self.summary)
        self.content_layout.removeWidget(self.languages)
        self.content_layout.setColumnStretch(0, 0)
        self.content_layout.setColumnStretch(1, 0)
        self.content_layout.setRowStretch(0, 0)
        self.content_layout.setRowStretch(1, 0)

        if self._languages_visible and not self._compact:
            self.content_layout.addWidget(self.summary, 0, 0)
            self.content_layout.addWidget(self.languages, 0, 1, Qt.AlignmentFlag.AlignTop)
            self.content_layout.setColumnStretch(0, 3)
            self.content_layout.setColumnStretch(1, 2)
            self.content_layout.setRowStretch(0, 1)
        elif self._languages_visible:
            self.content_layout.addWidget(self.summary, 0, 0)
            self.content_layout.addWidget(self.languages, 1, 0)
            self.content_layout.setColumnStretch(0, 1)
            self.content_layout.setRowStretch(0, 1)
        else:
            self.content_layout.addWidget(self.summary, 0, 0, 1, 2)
            self.content_layout.setColumnStretch(0, 1)
            self.content_layout.setRowStretch(0, 1)


class ReportSectionCard(QFrame):
    def __init__(self, title: str) -> None:
        super().__init__()
        self.setObjectName("contentCard")
        layout = QVBoxLayout(self)
        layout.setContentsMargins(16, 16, 16, 16)
        layout.setSpacing(12)
        heading = QLabel(title)
        heading.setObjectName("sectionTitle")
        self.browser = QTextBrowser()
        self.browser.setObjectName("qualityBrowser")
        self.browser.document().setDefaultStyleSheet(current_document_css())
        self.browser.setOpenLinks(False)
        self.browser.setOpenExternalLinks(False)
        layout.addWidget(heading)
        layout.addWidget(self.browser, 1)

    def refresh_theme(self) -> None:
        self.browser.document().setDefaultStyleSheet(current_document_css())


class QualityPage(QScrollArea):
    def __init__(self) -> None:
        super().__init__()
        self.setWidgetResizable(True)
        self.setFrameShape(QFrame.Shape.NoFrame)
        self.content = QWidget()
        self.grid = QGridLayout(self.content)
        self.grid.setContentsMargins(0, 0, 4, 4)
        self.grid.setHorizontalSpacing(12)
        self.grid.setVerticalSpacing(12)
        self.standards = ReportSectionCard("Файлы и настройки")
        self.activity = ReportSectionCard("Метрики активности")
        self.dependencies = ReportSectionCard("Зависимости и обновления")
        self.security = ReportSectionCard("Dependabot и безопасность")
        self.cards = [self.standards, self.activity, self.dependencies, self.security]
        self._columns = 0
        self.set_compact(False)
        self.setWidget(self.content)

    def refresh_theme(self) -> None:
        for card in self.cards:
            card.refresh_theme()

    def set_compact(self, compact: bool) -> None:
        columns = 1 if compact else 2
        if columns == self._columns:
            return
        for card in self.cards:
            self.grid.removeWidget(card)
        for index, card in enumerate(self.cards):
            self.grid.addWidget(card, index // columns, index % columns)
        for column in range(2):
            self.grid.setColumnStretch(column, 1 if column < columns else 0)
        self._columns = columns


class ListSectionCard(QFrame):
    def __init__(self, title: str, empty_text: str, button_text: str) -> None:
        super().__init__()
        self.setObjectName("listCard")
        self.base_title = title
        self.empty_text = empty_text

        layout = QVBoxLayout(self)
        layout.setContentsMargins(16, 16, 16, 16)
        layout.setSpacing(12)

        header = QHBoxLayout()
        header.setContentsMargins(0, 0, 0, 0)
        header.setSpacing(8)
        self.title_label = QLabel(title)
        self.title_label.setObjectName("sectionTitle")
        self.count_badge = QLabel("0")
        self.count_badge.setObjectName("profileBadge")
        self.count_badge.hide()
        header.addWidget(self.title_label)
        header.addWidget(self.count_badge)
        header.addStretch(1)

        self.browser = QTextBrowser()
        self.browser.setObjectName("listBrowser")
        self.browser.document().setDefaultStyleSheet(current_document_css())

        self.more_button = QPushButton(button_text)
        self.more_button.setObjectName("loadMoreButton")
        self.more_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self.more_button.hide()

        layout.addLayout(header)
        layout.addWidget(self.browser, 1)
        layout.addWidget(self.more_button, 0, Qt.AlignmentFlag.AlignLeft)

    def refresh_theme(self) -> None:
        self.browser.document().setDefaultStyleSheet(current_document_css())

    def set_count(self, count: int) -> None:
        self.count_badge.setText(str(max(0, count)))
        self.count_badge.setVisible(count > 0)
        self.title_label.setText(self.base_title)


class DualSectionPage(QWidget):
    def __init__(self, first: ListSectionCard, second: ListSectionCard) -> None:
        super().__init__()
        self.first = first
        self.second = second
        self.splitter = QSplitter(Qt.Orientation.Horizontal)
        self.splitter.setObjectName("contentSplitter")
        self.splitter.addWidget(first)
        self.splitter.addWidget(second)
        self.splitter.setChildrenCollapsible(False)
        self.splitter.setStretchFactor(0, 1)
        self.splitter.setStretchFactor(1, 1)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.addWidget(self.splitter)

    def refresh_theme(self) -> None:
        self.first.refresh_theme()
        self.second.refresh_theme()

    def set_compact(self, compact: bool) -> None:
        self.splitter.setOrientation(Qt.Orientation.Vertical if compact else Qt.Orientation.Horizontal)
        self.splitter.setSizes([1, 1])
