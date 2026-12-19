import time
from unittest.mock import patch

from PySide6.QtWidgets import QApplication

from models.repository import RepositoryAnalysis
from services.github_service import AnalysisCancelledError
from ui.main_window import MainWindow


def _app() -> QApplication:
    return QApplication.instance() or QApplication([])


def _process_events_until(app: QApplication, condition, timeout: float = 2.0) -> None:
    deadline = time.monotonic() + timeout
    while not condition() and time.monotonic() < deadline:
        app.processEvents()
        time.sleep(0.005)
    app.processEvents()
    assert condition()


def test_background_analysis_can_be_cancelled():
    class SlowService:
        def analyze(self, repository, *, progress, is_cancelled):
            progress("Тестовый этап загрузки…")
            for _ in range(200):
                if is_cancelled():
                    raise AnalysisCancelledError()
                time.sleep(0.005)
            raise AssertionError("The test should cancel before completion")

    app = _app()
    window = MainWindow()
    with patch("ui.main_window.GitHubService", SlowService):
        window._start_task("analyze", "owner/repo")
        _process_events_until(app, lambda: window.status_label.text() == "Тестовый этап загрузки…")
        assert window.cancel_button.isEnabled()

        window.cancel_analysis()
        _process_events_until(app, lambda: not window._busy)

    assert window.status_label.text() == "Анализ отменён."
    window.close()


def test_show_more_buttons_follow_page_state():
    app = _app()
    window = MainWindow()
    result = RepositoryAnalysis(
        owner="owner",
        name="repo",
        full_name="owner/repo",
        description="Description",
        stars=1,
        forks=2,
        updated_at="now",
        last_commit_date=None,
        contributors_has_more=True,
        issues_has_more=True,
    )

    window.show_result(result)
    app.processEvents()

    assert not window.more_contributors_button.isHidden()
    assert not window.more_issues_button.isHidden()
    assert window.more_pulls_button.isHidden()
    assert window.more_releases_button.isHidden()
    window.close()
