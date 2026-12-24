"""Cross-platform entry point for the RepoScope desktop application."""
from __future__ import annotations

import os
from pathlib import Path
import sys

from dotenv import load_dotenv
from PySide6.QtCore import QTimer
from PySide6.QtGui import QIcon
from PySide6.QtWidgets import QApplication

from models.repository import RepositoryAnalysis
from services.updater import APP_VERSION
from ui.main_window import MainWindow
from ui.theme import apply_application_theme


def _config_dirs() -> list[Path]:
    if sys.platform == "win32":
        base = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
        return [Path(base) / "RepoScope"]
    if sys.platform == "darwin":
        return [Path.home() / "Library" / "Application Support" / "RepoScope"]
    base = os.environ.get("XDG_CONFIG_HOME") or str(Path.home() / ".config")
    return [Path(base) / "RepoScope", Path(base) / "reposcope"]


def _config_dir() -> Path:
    return _config_dirs()[0]


def _resolve_icon(assets_root: Path) -> Path | None:
    assets_dir = assets_root / "assets"
    candidates = (
        ("github-repository-analyzer-logo.ico", "github-repository-analyzer-logo.png")
        if sys.platform == "win32"
        else ("github-repository-analyzer-logo.png", "github-repository-analyzer-logo.svg")
    )
    for name in candidates:
        path = assets_dir / name
        if path.is_file():
            return path
    return None


def _parse_initial_target(argv: list[str]) -> str | None:
    for arg in argv[1:]:
        if not arg.startswith("-") and arg.strip():
            return arg.strip()
    return None


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv if argv is None else argv)
    if "--version" in args[1:] or "-v" in args[1:]:
        print(f"RepoScope {APP_VERSION}", flush=True)
        return 0
    if "--help" in args[1:] or "-h" in args[1:]:
        print(
            f"RepoScope {APP_VERSION} — анализатор GitHub-репозиториев\n\n"
            "Использование:\n"
            "  reposcope [owner/repo | https://github.com/owner/repo]\n\n"
            "Параметры:\n"
            "  -h, --help        Показать эту справку\n"
            "  -v, --version     Показать версию приложения\n"
            "      --smoke-test  Выполнить быструю самопроверку интерфейса и выйти",
            flush=True,
        )
        return 0

    executable_dir = (
        Path(sys.executable).resolve().parent
        if getattr(sys, "frozen", False)
        else Path(__file__).resolve().parent
    )

    # Load .env next to the executable/source first, then per-user config dirs.
    load_dotenv(executable_dir / ".env", override=False)
    for cfg_dir in _config_dirs():
        load_dotenv(cfg_dir / ".env", override=False)

    if sys.platform == "win32":
        try:
            import ctypes  # noqa: PLC0415

            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("RepoScope.Desktop.2")
        except Exception:
            pass

    assets_root = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
    smoke_test = "--smoke-test" in args
    initial_target = None if smoke_test else _parse_initial_target(args)

    app = QApplication([args[0]])
    app.setApplicationName("RepoScope")
    app.setApplicationVersion(APP_VERSION)
    app.setOrganizationName("RepoScope")
    if sys.platform.startswith("linux"):
        app.setDesktopFileName("reposcope")

    icon_path = _resolve_icon(assets_root)
    if icon_path is not None:
        app.setWindowIcon(QIcon(str(icon_path)))

    apply_application_theme(app)
    window = MainWindow()
    if initial_target:
        window.repository_input.setText(initial_target)
    window.show()

    if smoke_test:
        window.set_animations_enabled(False)
        window.show_result(RepositoryAnalysis(
            owner="octocat",
            name="Hello-World",
            full_name="octocat/Hello-World",
            description="Проверка настольной сборки RepoScope",
            stars=100,
            forks=10,
            updated_at="2026-10-14T10:00:00Z",
            last_commit_date="2026-10-14T10:00:00Z",
            languages={"Python": 1000},
            readme="# RepoScope\n\nDesktop build smoke check.",
            quality_files={"LICENSE": True},
            has_tests=True,
            has_actions=True,
            commit_counts={30: 5, 90: 20, 365: 50},
        ))

        def verify() -> None:
            for index in range(5):
                window._show_page(index)
                app.processEvents()
            window._show_evaluation_settings()
            app.processEvents()
            window._evaluation_dialog.close()
            window._show_health_details()
            app.processEvents()
            window._health_dialog.close()
            print("RepoScope desktop smoke test: OK", flush=True)
            window.close()
            app.quit()

        QTimer.singleShot(500, verify)

    return app.exec()


if __name__ == "__main__":
    raise SystemExit(main())
