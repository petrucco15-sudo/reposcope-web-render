"""Tests for persistent cross-surface GitHub sync authentication."""

from __future__ import annotations

import os
from pathlib import Path
import stat
import tempfile
import threading
import time
from unittest.mock import Mock
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit
from urllib.request import urlopen

import requests
from PySide6.QtWidgets import QApplication

from services.auth_store import (
    AuthStore,
    AuthSyncError,
    DesktopLoopbackAuth,
    StoredAuthSession,
    default_auth_path,
)
from services.github_service import GitHubService, InvalidTokenError
from ui.components import GitHubAccountDialog, TopBar, octocat_icon
from ui.main_window import MainWindow
from ui.theme import apply_application_theme


def _app() -> QApplication:
    return QApplication.instance() or QApplication([])


def _mock_response(status: int, data=None, *, text: str = "", headers=None) -> Mock:
    response = Mock()
    response.status_code = status
    response.ok = 200 <= status < 300
    response.text = text
    response.headers = headers or {}
    response.json.return_value = data
    return response


def test_auth_store_save_load_clear_and_posix_permissions():
    with tempfile.TemporaryDirectory() as tmp:
        auth_file = Path(tmp) / "nested" / "auth.json"
        store = AuthStore(path=auth_file, site_url="https://example.test")

        assert store.load() is None

        saved = StoredAuthSession(
            login="octocat",
            github_token="gho_secret_token_123",
            sync_token="rs_sync_abc",
            avatar_url="https://avatars.githubusercontent.com/u/1",
            expires_at=int(time.time() * 1000) + 3_600_000,
            site_url="https://example.test",
            source="sync",
        )
        store.save(saved)
        assert auth_file.is_file()

        if os.name == "posix":
            file_mode = stat.S_IMODE(auth_file.stat().st_mode)
            assert file_mode == 0o600
            dir_mode = stat.S_IMODE(auth_file.parent.stat().st_mode)
            assert dir_mode == 0o700

        loaded = store.load()
        assert loaded == saved

        # Corrupt JSON must never crash load().
        auth_file.write_text("{corrupt json", encoding="utf-8")
        assert store.load() is None

        store.clear()
        assert not auth_file.exists()


def test_default_auth_path_respects_env_override():
    prev = os.environ.get("REPOSCOPE_AUTH_FILE")
    try:
        os.environ["REPOSCOPE_AUTH_FILE"] = "/tmp/reposcope-custom-auth.json"
        assert default_auth_path() == Path("/tmp/reposcope-custom-auth.json")
    finally:
        if prev is None:
            os.environ.pop("REPOSCOPE_AUTH_FILE", None)
        else:
            os.environ["REPOSCOPE_AUTH_FILE"] = prev


def test_get_valid_token_refreshes_silently_near_expiry_and_handles_offline_or_revoked():
    with tempfile.TemporaryDirectory() as tmp:
        auth_file = Path(tmp) / "auth.json"
        http = Mock()
        store = AuthStore(path=auth_file, site_url="https://sync.example.test", session=http)

        # Token expires in 2 minutes (inside 10-minute refresh margin).
        near_expiry = int(time.time() * 1000) + 120_000
        future_expiry = int(time.time() * 1000) + 28_800_000
        store.save(
            StoredAuthSession(
                login="octocat",
                github_token="gho_old_token",
                sync_token="sync_old_token",
                expires_at=near_expiry,
                site_url="https://sync.example.test",
            )
        )

        http.post.return_value = _mock_response(
            200,
            {
                "login": "octocat",
                "avatarUrl": "https://avatars.githubusercontent.com/u/1",
                "syncToken": "sync_rotated_token",
                "githubToken": "gho_fresh_token",
                "expiresAt": future_expiry,
            },
        )

        token = store.get_valid_token()
        assert token == "gho_fresh_token"
        http.post.assert_called_once()
        call_args = http.post.call_args
        assert call_args.args[0] == "https://sync.example.test/auth/client/refresh"
        assert call_args.kwargs["headers"]["Authorization"] == "Bearer sync_old_token"
        assert call_args.kwargs["allow_redirects"] is False

        persisted = store.load()
        assert persisted is not None
        assert persisted.github_token == "gho_fresh_token"
        assert persisted.sync_token == "sync_rotated_token"
        assert persisted.expires_at == future_expiry

        # Offline error during forced refresh must keep local session intact.
        http.post.reset_mock()
        http.post.side_effect = requests.ConnectionError("offline")
        assert store.get_valid_token(force_refresh=True) == "gho_fresh_token"
        assert store.load() is not None

        # 401 from refresh clears revoked local session.
        http.post.side_effect = None
        http.post.return_value = _mock_response(401, {"error": "revoked"})
        assert store.get_valid_token(force_refresh=True) is None
        assert store.load() is None


def test_exchange_code_and_pairing_code_and_logout():
    with tempfile.TemporaryDirectory() as tmp:
        auth_file = Path(tmp) / "auth.json"
        http = Mock()
        store = AuthStore(path=auth_file, site_url="https://sync.example.test/", session=http)

        expires_at = int(time.time() * 1000) + 3_600_000
        http.post.return_value = _mock_response(
            200,
            {
                "login": "hubot",
                "avatarUrl": "https://avatars.githubusercontent.com/u/2",
                "syncToken": "sync_code_tok",
                "githubToken": "gho_code_tok",
                "expiresAt": expires_at,
            },
        )

        session = store.exchange_code("handoff-123", "state-xyz")
        assert session.login == "hubot"
        assert session.github_token == "gho_code_tok"
        assert session.sync_token == "sync_code_tok"
        call = http.post.call_args
        assert call.args[0] == "https://sync.example.test/auth/desktop/exchange"
        assert call.kwargs["json"] == {"code": "handoff-123", "state": "state-xyz"}
        assert call.kwargs["allow_redirects"] is False

        # Pairing code normalization & exchange.
        http.post.reset_mock()
        http.post.return_value = _mock_response(
            200,
            {
                "login": "monalisa",
                "avatarUrl": "",
                "syncToken": "sync_pair_tok",
                "githubToken": "gho_pair_tok",
                "expiresAt": expires_at,
            },
        )
        paired = store.exchange_pairing_code("  rs-ab12-cd34  ")
        assert paired.login == "monalisa"
        assert http.post.call_args.kwargs["json"] == {"pairingCode": "RS-AB12-CD34"}

        # Logout revokes remote sync token and deletes auth file.
        http.post.reset_mock()
        http.post.return_value = _mock_response(200, {"ok": True})
        store.logout(revoke_remote=True)
        assert http.post.call_args.args[0] == "https://sync.example.test/auth/client/logout"
        assert http.post.call_args.kwargs["headers"]["Authorization"] == "Bearer sync_pair_tok"
        assert store.load() is None

        # Invalid pairing code raises AuthSyncError.
        http.post.return_value = _mock_response(400, {"error": "Код истёк"})
        try:
            store.exchange_pairing_code("RS-0000-0000")
            raise AssertionError("Expected AuthSyncError")
        except AuthSyncError as exc:
            assert "Код истёк" in str(exc)


def test_save_personal_token_validates_and_persists():
    with tempfile.TemporaryDirectory() as tmp:
        auth_file = Path(tmp) / "auth.json"
        http = Mock()
        store = AuthStore(path=auth_file, session=http)
        http.get.return_value = _mock_response(
            200,
            {"login": "pat_user", "avatar_url": "https://avatars.githubusercontent.com/u/9"},
        )

        session = store.save_personal_token("ghp_local_pat_token")
        assert session.login == "pat_user"
        assert session.source == "pat"
        assert session.sync_token == ""
        assert store.get_valid_token() == "ghp_local_pat_token"


def test_desktop_loopback_auth_validates_state_and_returns_code():
    with DesktopLoopbackAuth(site_url="https://sync.example.test") as loopback:
        assert loopback.port > 0
        parsed = urlsplit(loopback.connect_url)
        query = parse_qs(parsed.query)
        assert parsed.scheme == "https"
        assert parsed.path == "/auth/desktop/connect"
        assert query["port"] == [str(loopback.port)]
        assert query["state"] == [loopback.state]

        # Wrong state must be rejected with HTTP 400 and must NOT complete auth.
        try:
            urlopen(f"http://127.0.0.1:{loopback.port}/callback?code=evil&state=wrong-state", timeout=3)
            raise AssertionError("Expected HTTP 400 for wrong state")
        except HTTPError as err:
            assert err.code == 400
            err.close()

        # Valid state returns dark GitHub-Primer confirmation HTML and delivers code.
        with urlopen(
            f"http://127.0.0.1:{loopback.port}/callback?code=ok_code_777&state={loopback.state}",
            timeout=3,
        ) as resp:
            assert resp.status == 200
            html = resp.read().decode("utf-8")
            assert "Вход в RepoScope синхронизирован" in html
            assert "#0d1117" in html

        assert loopback.wait_for_code(timeout=2.0) == "ok_code_777"


def test_desktop_loopback_auth_respects_cancellation():
    cancel = threading.Event()
    with DesktopLoopbackAuth(site_url="https://sync.example.test") as loopback:
        timer = threading.Timer(0.08, cancel.set)
        timer.start()
        try:
            try:
                loopback.wait_for_code(timeout=5.0, cancel_event=cancel)
                raise AssertionError("Expected AuthSyncError on cancellation")
            except AuthSyncError as exc:
                assert "отменён" in str(exc).lower()
        finally:
            timer.cancel()


def test_github_service_uses_auth_store_and_retries_once_on_401():
    with tempfile.TemporaryDirectory() as tmp:
        auth_file = Path(tmp) / "auth.json"
        sync_http = Mock()
        store = AuthStore(path=auth_file, site_url="https://sync.example.test", session=sync_http)
        far_future = int(time.time() * 1000) + 28_800_000
        store.save(
            StoredAuthSession(
                login="octocat",
                github_token="gho_stale_token",
                sync_token="sync_valid",
                expires_at=far_future,
                site_url="https://sync.example.test",
            )
        )

        sync_http.post.return_value = _mock_response(
            200,
            {
                "login": "octocat",
                "syncToken": "sync_valid_2",
                "githubToken": "gho_refreshed_token",
                "expiresAt": far_future + 3_600_000,
            },
        )

        gh_http = Mock()
        gh_http.get.side_effect = [
            _mock_response(401, {"message": "Bad credentials"}),
            _mock_response(200, {"full_name": "octocat/Hello-World"}),
        ]

        service = GitHubService(session=gh_http, auth_store=store)
        assert service.headers["Authorization"] == "Bearer gho_stale_token"

        data = service._get("/repos/octocat/Hello-World", expected_type=dict)
        assert data == {"full_name": "octocat/Hello-World"}
        assert gh_http.get.call_count == 2
        assert service.headers["Authorization"] == "Bearer gho_refreshed_token"
        assert sync_http.post.call_count == 1

        # Second 401 on the same service instance does not loop infinitely.
        gh_http.get.side_effect = [_mock_response(401, {"message": "Still bad"})]
        try:
            service._get("/repos/octocat/Hello-World", expected_type=dict)
            raise AssertionError("Expected InvalidTokenError")
        except InvalidTokenError:
            pass


def test_top_bar_github_auth_button_states_and_themes():
    app = _app()
    apply_application_theme(app, "dark")
    bar = TopBar()
    try:
        assert bar.github_auth_button.objectName() == "githubAuthButton"
        assert bar.github_auth_button.text() == "Войти в GitHub"
        assert bar.github_auth_button.property("connected") is False
        assert not bar.github_auth_button.icon().isNull()
        assert not octocat_icon("#0D1117", 16).isNull()

        bar.set_github_account("octocat")
        assert bar.github_auth_button.text() == "@octocat"
        assert bar.github_auth_button.property("connected") is True
        assert "5 000" in bar.github_auth_button.toolTip()
        assert not bar.github_auth_button.icon().isNull()

        apply_application_theme(app, "light")
        bar.refresh_theme()
        assert bar.github_auth_button.text() == "@octocat"
        assert not bar.github_auth_button.icon().isNull()

        bar.set_github_account(None)
        assert bar.github_auth_button.text() == "Войти в GitHub"
        assert bar.github_auth_button.property("connected") is False
        assert not bar.github_auth_button.icon().isNull()
    finally:
        bar.close()
        apply_application_theme(app, "dark")


def test_main_window_auto_loads_persisted_session_and_opens_account_dialog():
    app = _app()
    apply_application_theme(app, "dark")
    prev = os.environ.get("REPOSCOPE_AUTH_FILE")
    with tempfile.TemporaryDirectory() as tmp:
        auth_file = Path(tmp) / "auth.json"
        os.environ["REPOSCOPE_AUTH_FILE"] = str(auth_file)
        try:
            store = AuthStore(path=auth_file)
            store.save(
                StoredAuthSession(
                    login="persisted-dev",
                    github_token="gho_saved_token",
                    sync_token="sync_saved",
                    expires_at=int(time.time() * 1000) + 3_600_000,
                )
            )
            window = MainWindow()
            try:
                assert window.github_auth_button.text() == "@persisted-dev"
                assert window.github_auth_button.property("connected") is True

                window._show_github_account()
                app.processEvents()
                assert isinstance(window._account_dialog, GitHubAccountDialog)
                assert window._account_dialog.isVisible()
                assert "@persisted-dev" in window._account_dialog.status_title.text()
                assert not window._account_dialog.logout_button.isHidden()

                window.toggle_theme("light")
                app.processEvents()
                assert window.github_auth_button.text() == "@persisted-dev"

                window._on_github_session_changed(None)
                assert window.github_auth_button.text() == "Войти в GitHub"
                assert window.github_auth_button.property("connected") is False
            finally:
                window.close()
        finally:
            apply_application_theme(app, "dark")
            if prev is None:
                os.environ.pop("REPOSCOPE_AUTH_FILE", None)
            else:
                os.environ["REPOSCOPE_AUTH_FILE"] = prev
