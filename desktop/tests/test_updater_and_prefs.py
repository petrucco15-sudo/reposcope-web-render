from __future__ import annotations

import json
from unittest.mock import MagicMock, patch

import pytest
import requests
from PySide6.QtCore import Qt, QUrl
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication, QDialogButtonBox

from models.repository import RepositoryAnalysis
from services.preferences import (
    MAX_RECENT_REPOSITORIES,
    PreferencesStore,
    UserPreferences,
    default_preferences_path,
    export_profile_json,
    import_profile_json,
    profile_from_dict,
    profile_to_dict,
)
from services.updater import (
    APP_VERSION,
    RELEASES_API_URL,
    UpdateInfo,
    check_for_updates,
    is_newer_version,
    parse_semver,
)
from ui.components import EvaluationSettingsDialog, UpdateBanner
from ui.main_window import MainWindow
from ui.theme import apply_application_theme, get_theme_mode
from utils.evaluation import PRESET_PROFILES, profile_with_updates


def _app() -> QApplication:
    return QApplication.instance() or QApplication([])


def _fake_response(status_code: int = 200, payload: object = None, *, json_error: bool = False) -> MagicMock:
    response = MagicMock()
    response.status_code = status_code
    if json_error:
        response.json.side_effect = ValueError("invalid json")
    else:
        response.json.return_value = payload
    return response


def _sample_analysis(full_name: str = "octocat/Hello-World") -> RepositoryAnalysis:
    owner, name = full_name.split("/", 1)
    return RepositoryAnalysis(
        owner=owner,
        name=name,
        full_name=full_name,
        description="Sample repository",
        stars=42,
        forks=7,
        updated_at="2026-10-14T10:00:00Z",
        last_commit_date="2026-10-10T10:00:00Z",
        languages={"Python": 1000},
        readme="# Sample",
        quality_files={"LICENSE": True},
        has_tests=True,
        has_actions=True,
        commit_counts={30: 5, 90: 20, 365: 50},
    )


# ---------------------------------------------------------------------------
# Updater tests
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "tag,expected",
    [
        ("v2.2.0", (2, 2, 0)),
        ("2.2.0", (2, 2, 0)),
        ("V2.3.1", (2, 3, 1)),
        ("v2.4.0-beta.1", (2, 4, 0)),
        ("2.4.5+build.42", (2, 4, 5)),
        ("v3.1", (3, 1, 0)),
        ("3", (3, 0, 0)),
    ],
)
def test_parse_semver_valid_tags(tag: str, expected: tuple[int, int, int]) -> None:
    assert parse_semver(tag) == expected


@pytest.mark.parametrize("bad_tag", ["", "   ", "latest", "v", "2.x.0", "release-2.2.0"])
def test_parse_semver_rejects_invalid_tags(bad_tag: str) -> None:
    with pytest.raises(ValueError):
        parse_semver(bad_tag)


def test_is_newer_version_comparisons() -> None:
    assert is_newer_version("v2.2.1", "2.2.0") is True
    assert is_newer_version("2.3.0", "v2.2.9") is True
    assert is_newer_version("v3.0.0-rc.1", "2.9.9") is True
    assert is_newer_version("v2.2.0", "2.2.0") is False
    assert is_newer_version("2.2.0-beta.1", "2.2.0") is False
    assert is_newer_version("v2.1.9", "2.2.0") is False
    assert is_newer_version("invalid", "2.2.0") is False
    assert is_newer_version("v2.3.0", "invalid") is False


def test_check_for_updates_returns_info_when_newer() -> None:
    session = MagicMock()
    session.get.return_value = _fake_response(
        200,
        {
            "tag_name": "v2.3.0",
            "html_url": "https://github.com/petrucco15-sudo/reposcope-web-render/releases/tag/v2.3.0",
            "body": "Faster analysis and preferences sync.",
        },
    )

    info = check_for_updates(current_version=APP_VERSION, session=session, timeout=3.5)

    assert info == UpdateInfo(
        version="2.3.0",
        html_url="https://github.com/petrucco15-sudo/reposcope-web-render/releases/tag/v2.3.0",
        notes="Faster analysis and preferences sync.",
    )
    session.get.assert_called_once()
    call_args, call_kwargs = session.get.call_args
    assert call_args[0] == RELEASES_API_URL
    assert call_kwargs["allow_redirects"] is False
    assert call_kwargs["timeout"] == 3.5
    assert call_kwargs["headers"]["User-Agent"] == "RepoScope-Desktop"


@pytest.mark.parametrize("tag_name", ["v2.2.0", "2.2.0", "v2.1.5", "v1.0.0"])
def test_check_for_updates_returns_none_for_same_or_older_version(tag_name: str) -> None:
    session = MagicMock()
    session.get.return_value = _fake_response(
        200,
        {
            "tag_name": tag_name,
            "html_url": "https://github.com/petrucco15-sudo/reposcope-web-render/releases/tag/v2.2.0",
        },
    )
    assert check_for_updates(current_version="2.2.0", session=session) is None


@pytest.mark.parametrize(
    "bad_url",
    [
        "",
        "http://github.com/petrucco15-sudo/reposcope-web-render/releases/tag/v2.3.0",
        "https://evil.example/petrucco15-sudo/reposcope-web-render/releases/tag/v2.3.0",
        "https://github.com.evil.example/releases/tag/v2.3.0",
        "https://github.com@evil.example/releases/tag/v2.3.0",
        "javascript:alert(1)",
    ],
)
def test_check_for_updates_rejects_invalid_html_url(bad_url: str) -> None:
    session = MagicMock()
    session.get.return_value = _fake_response(
        200,
        {"tag_name": "v2.3.0", "html_url": bad_url},
    )
    assert check_for_updates(current_version="2.2.0", session=session) is None


@pytest.mark.parametrize("status_code", [301, 302, 403, 404, 500])
def test_check_for_updates_handles_non_200_without_raising(status_code: int) -> None:
    session = MagicMock()
    session.get.return_value = _fake_response(status_code, {"message": "error"})
    assert check_for_updates(current_version="2.2.0", session=session) is None


def test_check_for_updates_handles_network_and_json_errors() -> None:
    session = MagicMock()
    session.get.side_effect = requests.ConnectionError("offline")
    assert check_for_updates(current_version="2.2.0", session=session) is None

    session.get.side_effect = requests.Timeout("timed out")
    assert check_for_updates(current_version="2.2.0", session=session) is None

    session.get.side_effect = None
    session.get.return_value = _fake_response(200, json_error=True)
    assert check_for_updates(current_version="2.2.0", session=session) is None


# ---------------------------------------------------------------------------
# Preferences & Profile JSON tests
# ---------------------------------------------------------------------------


def test_profile_dict_and_json_file_round_trip(tmp_path) -> None:
    custom = profile_with_updates(
        PRESET_PROFILES["work"],
        {
            "tests": (True, 40, 1),
            "pr_response": (True, 25, 48),
            "readme": (False, 5, 1),
        },
        name="Командный стандарт",
    )

    as_dict = profile_to_dict(custom)
    restored = profile_from_dict(as_dict)
    assert restored == custom

    json_file = tmp_path / "criteria.json"
    saved_path = export_profile_json(custom, json_file)
    assert saved_path == json_file
    assert import_profile_json(json_file) == custom


def test_profile_from_dict_rejects_malformed_input(tmp_path) -> None:
    with pytest.raises(ValueError):
        profile_from_dict("not a dict")  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        profile_from_dict({"key": "custom", "criteria": []})
    with pytest.raises(ValueError):
        profile_from_dict({"key": "custom", "criteria": [{"key": "unknown_metric"}]})

    bad_file = tmp_path / "bad.json"
    bad_file.write_text("{not valid json", encoding="utf-8")
    with pytest.raises(ValueError):
        import_profile_json(bad_file)


def test_preferences_store_round_trip_and_env_override(tmp_path, monkeypatch) -> None:
    prefs_file = tmp_path / "RepoScope" / "preferences.json"
    monkeypatch.setenv("REPOSCOPE_PREFS_FILE", str(prefs_file))
    assert default_preferences_path() == prefs_file

    store = PreferencesStore()
    assert not store.exists()
    assert store.load() == UserPreferences()

    custom_profile = profile_with_updates(
        PRESET_PROFILES["study"],
        {"readme": (True, 60, 1)},
        name="Учебный + README",
    )
    saved = UserPreferences(
        theme="light",
        evaluation_profile=custom_profile,
        dismissed_update_version="v2.3.0",
        recent_repositories=["octocat/Hello-World", "python/cpython"],
    )
    store.save(saved)
    assert store.exists()

    reloaded = PreferencesStore(prefs_file).load()
    assert reloaded.theme == "light"
    assert reloaded.evaluation_profile == custom_profile
    assert reloaded.dismissed_update_version == "2.3.0"
    assert reloaded.recent_repositories == ["octocat/Hello-World", "python/cpython"]

    # Corrupt file falls back gracefully.
    prefs_file.write_text("corrupt {{{", encoding="utf-8")
    assert store.load() == UserPreferences()


def test_preferences_store_dismissed_version_and_recent_repo_cap(tmp_path) -> None:
    store = PreferencesStore(tmp_path / "prefs.json")

    store.set_dismissed_update_version("v2.4.0")
    assert store.load().dismissed_update_version == "2.4.0"

    for idx in range(20):
        store.add_recent_repository(f"org/repo-{idx}")

    # Re-adding an existing repo (different casing) moves it to front without duplicate.
    recent = store.add_recent_repository("ORG/REPO-5")
    assert len(recent) == MAX_RECENT_REPOSITORIES == 15
    assert recent[0] == "ORG/REPO-5"
    assert sum(1 for item in recent if item.lower() == "org/repo-5") == 1
    assert "org/repo-0" not in recent

    # Invalid HTML-like names are ignored safely.
    assert store.add_recent_repository("owner/<b>repo</b>") == recent


# ---------------------------------------------------------------------------
# UI widget & MainWindow integration tests
# ---------------------------------------------------------------------------


def test_update_banner_show_download_and_dismiss() -> None:
    _app()
    banner = UpdateBanner()
    assert banner.isHidden()

    # Verify Unslop constraints on banner QSS.
    qss_lower = banner.styleSheet().lower()
    assert "gradient" not in qss_lower
    assert "box-shadow" not in qss_lower
    assert "font-weight: 700" not in qss_lower

    dismissed_versions: list[str] = []
    banner.dismissed.connect(dismissed_versions.append)

    url = "https://github.com/petrucco15-sudo/reposcope-web-render/releases/tag/v2.3.0"
    banner.show_update("v2.3.0", url, "Release notes line 1")
    assert not banner.isHidden()
    assert banner.message_label.text() == "Доступна новая версия RepoScope v2.3.0"

    with patch("ui.components.QDesktopServices.openUrl", return_value=True) as mock_open:
        QTest.mouseClick(banner.download_button, Qt.MouseButton.LeftButton)
        mock_open.assert_called_once_with(QUrl(url))

    QTest.mouseClick(banner.dismiss_button, Qt.MouseButton.LeftButton)
    assert banner.isHidden()
    assert dismissed_versions == ["2.3.0"]
    banner.close()


def test_evaluation_dialog_exports_and_imports_json(tmp_path) -> None:
    _app()
    export_path = tmp_path / "exported_profile.json"
    dialog = EvaluationSettingsDialog()
    dialog.profile_combo.setCurrentIndex(dialog.profile_combo.findData("study"))
    for key, (enabled, _target, weight, _item) in dialog._controls.items():
        if key == "readme":
            enabled.setChecked(True)
            weight.setValue(55)

    with patch(
        "ui.components.QFileDialog.getSaveFileName",
        return_value=(str(export_path), "JSON (*.json)"),
    ):
        QTest.mouseClick(dialog.export_button, Qt.MouseButton.LeftButton)

    assert export_path.is_file()
    raw = json.loads(export_path.read_text(encoding="utf-8"))
    assert any(item["key"] == "readme" and item["weight"] == 55 for item in raw["criteria"])

    # Reset to another preset, then import back from JSON.
    dialog.profile_combo.setCurrentIndex(dialog.profile_combo.findData("work"))
    assert dialog._controls["readme"][2].value() != 55

    with patch(
        "ui.components.QFileDialog.getOpenFileName",
        return_value=(str(export_path), "JSON (*.json)"),
    ):
        QTest.mouseClick(dialog.import_button, Qt.MouseButton.LeftButton)

    assert dialog._controls["readme"][2].value() == 55
    dialog.close()


def test_main_window_persists_and_restores_preferences_and_update_banner(tmp_path, monkeypatch) -> None:
    app = _app()
    apply_application_theme(app, "dark")
    prefs_file = tmp_path / "preferences.json"
    monkeypatch.setenv("REPOSCOPE_PREFS_FILE", str(prefs_file))

    try:
        # 1. Start fresh, change theme, apply profile, analyze repo, dismiss update banner.
        window1 = MainWindow()
        # Update check must never start under QT_QPA_PLATFORM=offscreen.
        assert window1._update_worker is None
        assert window1.update_banner.isHidden()

        window1.toggle_theme("light")
        assert get_theme_mode() == "light"

        window1._show_evaluation_settings()
        dialog = window1._evaluation_dialog
        assert dialog is not None
        dialog.profile_combo.setCurrentIndex(dialog.profile_combo.findData("work"))
        apply_btn = dialog.buttons.button(QDialogButtonBox.StandardButton.Apply)
        QTest.mouseClick(apply_btn, Qt.MouseButton.LeftButton)
        app.processEvents()
        assert window1.evaluation_profile.key == "work"

        window1.show_result(_sample_analysis("octocat/Hello-World"))
        app.processEvents()

        # Simulate update notification and dismiss it.
        update = UpdateInfo(
            version="2.3.0",
            html_url="https://github.com/petrucco15-sudo/reposcope-web-render/releases/tag/v2.3.0",
            notes="New release",
        )
        window1._on_update_available(update)
        assert not window1.update_banner.isHidden()
        QTest.mouseClick(window1.update_banner.dismiss_button, Qt.MouseButton.LeftButton)
        assert window1.update_banner.isHidden()
        window1.close()

        # 2. Reset theme to dark and reopen MainWindow — persisted settings must restore cleanly.
        apply_application_theme(app, "dark")
        assert get_theme_mode() == "dark"

        window2 = MainWindow()
        assert get_theme_mode() == "light"
        assert window2.evaluation_profile.key == "work"
        assert window2.health_card.profile_label.text() == "Рабочий проект"
        assert window2._recent_repositories == ["octocat/Hello-World"]
        assert window2._recent_model.stringList() == ["octocat/Hello-World"]

        # Same dismissed version must remain hidden; a newer version must appear.
        window2._on_update_available(update)
        assert window2.update_banner.isHidden()

        newer_update = UpdateInfo(
            version="2.4.0",
            html_url="https://github.com/petrucco15-sudo/reposcope-web-render/releases/tag/v2.4.0",
        )
        window2._on_update_available(newer_update)
        assert not window2.update_banner.isHidden()
        assert window2.update_banner.message_label.text() == "Доступна новая версия RepoScope v2.4.0"
        window2.close()
    finally:
        apply_application_theme(app, "dark")


def test_should_check_for_updates_respects_env_guards(monkeypatch) -> None:
    monkeypatch.setenv("QT_QPA_PLATFORM", "offscreen")
    monkeypatch.delenv("REPOSCOPE_DISABLE_UPDATE_CHECK", raising=False)
    assert MainWindow._should_check_for_updates() is False

    monkeypatch.setenv("QT_QPA_PLATFORM", "xcb")
    monkeypatch.setenv("REPOSCOPE_DISABLE_UPDATE_CHECK", "1")
    assert MainWindow._should_check_for_updates() is False

    monkeypatch.delenv("REPOSCOPE_DISABLE_UPDATE_CHECK", raising=False)
    assert MainWindow._should_check_for_updates() is True
