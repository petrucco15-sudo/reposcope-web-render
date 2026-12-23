"""Persistent cross-surface GitHub authentication store and loopback OAuth bridge."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from html import escape
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import sys
import threading
import time
from typing import Any
from urllib.parse import parse_qs, quote, urlsplit

import requests


DEFAULT_SITE_URL = os.getenv(
    "REPOSCOPE_SITE_URL",
    "https://reposcope-5z6p.onrender.com",
).rstrip("/")

REFRESH_MARGIN_MS = 600_000  # Refresh proactively 10 minutes before expiry.
DEFAULT_LOOPBACK_TIMEOUT_SECONDS = 180.0


class AuthSyncError(Exception):
    """User-facing error raised during GitHub sync authentication."""


@dataclass
class StoredAuthSession:
    login: str
    github_token: str
    sync_token: str = ""
    avatar_url: str = ""
    expires_at: int = 0
    site_url: str = DEFAULT_SITE_URL
    source: str = "sync"


def default_auth_path() -> Path:
    """Return the cross-platform per-user path for persisted auth state."""
    override = os.getenv("REPOSCOPE_AUTH_FILE", "").strip()
    if override:
        return Path(override).expanduser()
    if sys.platform == "win32":
        appdata = os.getenv("APPDATA", "").strip()
        if appdata:
            return Path(appdata) / "RepoScope" / "auth.json"
        return Path.home() / ".reposcope" / "auth.json"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "RepoScope" / "auth.json"
    xdg_config = os.getenv("XDG_CONFIG_HOME", "").strip()
    base = Path(xdg_config).expanduser() if xdg_config else (Path.home() / ".config")
    return base / "RepoScope" / "auth.json"


def _extract_error_message(response: requests.Response, fallback: str) -> str:
    try:
        payload = response.json()
    except (requests.JSONDecodeError, ValueError):
        payload = None
    if isinstance(payload, dict):
        for key in ("error", "message", "detail"):
            value = payload.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
    return fallback


def _coerce_int(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


class AuthStore:
    """Stores, refreshes, and exchanges persistent GitHub auth sessions."""

    def __init__(
        self,
        path: Path | str | None = None,
        site_url: str | None = None,
        session: requests.Session | None = None,
    ) -> None:
        self.path = Path(path).expanduser() if path is not None else default_auth_path()
        resolved_site = (
            site_url
            if site_url is not None
            else (os.getenv("REPOSCOPE_SITE_URL") or DEFAULT_SITE_URL)
        )
        self.site_url = resolved_site.rstrip("/")
        self._session = session or requests.Session()
        self._lock = threading.Lock()

    def load(self) -> StoredAuthSession | None:
        """Load persisted auth session from disk, returning None if absent or corrupt."""
        with self._lock:
            return self._load_unlocked()

    def _load_unlocked(self) -> StoredAuthSession | None:
        try:
            raw = self.path.read_text(encoding="utf-8")
            data = json.loads(raw)
        except (OSError, ValueError):
            return None
        if not isinstance(data, dict):
            return None
        login = str(data.get("login") or "").strip()
        github_token = str(data.get("github_token") or "").strip()
        if not login or not github_token:
            return None
        return StoredAuthSession(
            login=login,
            github_token=github_token,
            sync_token=str(data.get("sync_token") or "").strip(),
            avatar_url=str(data.get("avatar_url") or "").strip(),
            expires_at=max(0, _coerce_int(data.get("expires_at"), 0)),
            site_url=str(data.get("site_url") or self.site_url).rstrip("/"),
            source=str(data.get("source") or "sync").strip() or "sync",
        )

    def save(self, auth: StoredAuthSession) -> StoredAuthSession:
        """Atomically persist auth session with owner-only 0600 permissions on POSIX."""
        with self._lock:
            self._save_unlocked(auth)
            return auth

    def _save_unlocked(self, auth: StoredAuthSession) -> None:
        parent = self.path.parent
        parent.mkdir(parents=True, exist_ok=True)
        if os.name == "posix":
            try:
                os.chmod(parent, 0o700)
            except OSError:
                pass

        payload = json.dumps(asdict(auth), ensure_ascii=False, indent=2) + "\n"
        tmp_name = f".{self.path.name}.{os.getpid()}.{secrets.token_hex(6)}.tmp"
        tmp_path = parent / tmp_name
        try:
            if os.name == "posix":
                flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC
                fd = os.open(tmp_path, flags, 0o600)
                with os.fdopen(fd, "w", encoding="utf-8") as handle:
                    handle.write(payload)
                    handle.flush()
                    os.fsync(handle.fileno())
                os.chmod(tmp_path, 0o600)
            else:
                with tmp_path.open("w", encoding="utf-8") as handle:
                    handle.write(payload)
                    handle.flush()
                    os.fsync(handle.fileno())
            os.replace(tmp_path, self.path)
            if os.name == "posix":
                os.chmod(self.path, 0o600)
        except Exception:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass
            raise

    def clear(self) -> None:
        """Remove persisted auth session from disk."""
        with self._lock:
            try:
                self.path.unlink(missing_ok=True)
            except OSError:
                pass

    def get_valid_token(self, force_refresh: bool = False) -> str | None:
        """Return a valid GitHub access token, silently refreshing near expiry."""
        auth = self.load()
        if auth is None:
            return None
        now_ms = int(time.time() * 1000)
        needs_refresh = bool(auth.sync_token) and (
            force_refresh
            or (auth.expires_at > 0 and auth.expires_at <= now_ms + REFRESH_MARGIN_MS)
        )
        if needs_refresh:
            refreshed = self.refresh_session(force=force_refresh)
            return refreshed.github_token if refreshed is not None else None
        return auth.github_token or None

    def refresh_session(self, force: bool = False) -> StoredAuthSession | None:
        """Silently refresh the GitHub token via the RepoScope sync endpoint."""
        auth = self.load()
        if auth is None:
            return None
        if not auth.sync_token:
            return auth

        target_site = (auth.site_url or self.site_url).rstrip("/")
        url = f"{target_site}/auth/client/refresh"
        headers = {
            "Authorization": f"Bearer {auth.sync_token}",
            "Accept": "application/json",
            "User-Agent": "RepoScope-Desktop",
        }
        try:
            response = self._session.post(
                url,
                headers=headers,
                json={"force": bool(force)},
                timeout=12.0,
                allow_redirects=False,
            )
        except requests.RequestException:
            # Offline or transient network error: preserve local session.
            return auth

        if response.status_code == 401:
            self.clear()
            return None
        if not response.ok:
            return auth

        try:
            data = response.json()
        except (requests.JSONDecodeError, ValueError):
            return auth
        if not isinstance(data, dict):
            return auth

        github_token = str(data.get("githubToken") or "").strip()
        if not github_token:
            return auth

        updated = StoredAuthSession(
            login=str(data.get("login") or auth.login).strip() or auth.login,
            github_token=github_token,
            sync_token=str(data.get("syncToken") or auth.sync_token).strip(),
            avatar_url=str(data.get("avatarUrl") or auth.avatar_url).strip(),
            expires_at=max(0, _coerce_int(data.get("expiresAt"), auth.expires_at)),
            site_url=target_site,
            source="sync",
        )
        return self.save(updated)

    def _exchange_payload(self, body: dict[str, Any]) -> StoredAuthSession:
        url = f"{self.site_url}/auth/desktop/exchange"
        headers = {
            "Accept": "application/json",
            "User-Agent": "RepoScope-Desktop",
        }
        try:
            response = self._session.post(
                url,
                headers=headers,
                json=body,
                timeout=15.0,
                allow_redirects=False,
            )
        except requests.RequestException as exc:
            raise AuthSyncError(
                "Не удалось связаться с сервером синхронизации RepoScope. Проверьте интернет и повторите попытку."
            ) from exc

        if 300 <= response.status_code < 400:
            raise AuthSyncError("Сервер синхронизации вернул неожиданное перенаправление.")
        if not response.ok:
            fallback = (
                "Код подключения недействителен или истёк. Запросите новый код на сайте."
                if response.status_code in {400, 401, 404, 410}
                else f"Ошибка сервера синхронизации (HTTP {response.status_code})."
            )
            raise AuthSyncError(_extract_error_message(response, fallback))

        try:
            data = response.json()
        except (requests.JSONDecodeError, ValueError) as exc:
            raise AuthSyncError("Сервер синхронизации вернул некорректный ответ.") from exc
        if not isinstance(data, dict):
            raise AuthSyncError("Сервер синхронизации вернул неожиданный формат данных.")

        login = str(data.get("login") or "").strip()
        github_token = str(data.get("githubToken") or "").strip()
        sync_token = str(data.get("syncToken") or "").strip()
        if not login or not github_token:
            raise AuthSyncError("Сервер синхронизации не вернул данные аккаунта GitHub.")

        stored = StoredAuthSession(
            login=login,
            github_token=github_token,
            sync_token=sync_token,
            avatar_url=str(data.get("avatarUrl") or "").strip(),
            expires_at=max(0, _coerce_int(data.get("expiresAt"), 0)),
            site_url=self.site_url,
            source="sync",
        )
        return self.save(stored)

    def exchange_code(self, code: str, state: str) -> StoredAuthSession:
        """Exchange a one-time browser loopback handoff code for a persistent session."""
        cleaned_code = (code or "").strip()
        cleaned_state = (state or "").strip()
        if not cleaned_code or not cleaned_state:
            raise AuthSyncError("Отсутствует код подтверждения или параметр безопасности state.")
        return self._exchange_payload({"code": cleaned_code, "state": cleaned_state})

    def exchange_pairing_code(self, pairing_code: str) -> StoredAuthSession:
        """Exchange a short pairing code from the RepoScope website (RS-XXXX-XXXX)."""
        cleaned = (pairing_code or "").strip().upper()
        if not cleaned:
            raise AuthSyncError("Введите код подключения с сайта RepoScope (например, RS-XXXX-XXXX).")
        return self._exchange_payload({"pairingCode": cleaned})

    def save_personal_token(self, token: str) -> StoredAuthSession:
        """Validate a GitHub personal access token (PAT) and store it permanently."""
        cleaned = (token or "").strip()
        if not cleaned:
            raise AuthSyncError("Введите личный токен GitHub (PAT).")
        headers = {
            "Authorization": f"Bearer {cleaned}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "GitHub-Repository-Analyzer",
        }
        try:
            response = self._session.get(
                "https://api.github.com/user",
                headers=headers,
                timeout=12.0,
                allow_redirects=False,
            )
        except requests.RequestException as exc:
            raise AuthSyncError(
                "Не удалось проверить токен через GitHub API. Проверьте подключение к интернету."
            ) from exc

        if response.status_code == 401:
            raise AuthSyncError("GitHub отклонил токен. Проверьте, что токен скопирован без ошибок и не истёк.")
        if not response.ok:
            raise AuthSyncError(f"GitHub API вернул ошибку {response.status_code} при проверке токена.")

        try:
            data = response.json()
        except (requests.JSONDecodeError, ValueError) as exc:
            raise AuthSyncError("GitHub вернул повреждённый ответ при проверке токена.") from exc
        if not isinstance(data, dict) or not str(data.get("login") or "").strip():
            raise AuthSyncError("Не удалось определить имя аккаунта GitHub по этому токену.")

        stored = StoredAuthSession(
            login=str(data["login"]).strip(),
            github_token=cleaned,
            sync_token="",
            avatar_url=str(data.get("avatar_url") or "").strip(),
            expires_at=0,
            site_url=self.site_url,
            source="pat",
        )
        return self.save(stored)

    def logout(self, revoke_remote: bool = False) -> None:
        """Clear local persisted auth and optionally revoke the remote sync token."""
        auth = self.load()
        if revoke_remote and auth is not None and auth.sync_token:
            target_site = (auth.site_url or self.site_url).rstrip("/")
            try:
                self._session.post(
                    f"{target_site}/auth/client/logout",
                    headers={
                        "Authorization": f"Bearer {auth.sync_token}",
                        "Accept": "application/json",
                        "User-Agent": "RepoScope-Desktop",
                    },
                    timeout=8.0,
                    allow_redirects=False,
                )
            except requests.RequestException:
                pass
        self.clear()


def _callback_html(title: str, heading: str, message: str, *, ok: bool) -> bytes:
    badge_bg = "#132a1b" if ok else "#2d1619"
    badge_border = "#3fb950" if ok else "#f85149"
    badge_fg = "#3fb950" if ok else "#f85149"
    badge_symbol = "&#10003;" if ok else "!"
    body = (
        "<!doctype html>"
        "<html lang='ru'><head><meta charset='utf-8'>"
        "<meta name='viewport' content='width=device-width,initial-scale=1'>"
        f"<title>{escape(title)}</title>"
        "<style>"
        "*{box-sizing:border-box}"
        "body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;"
        "background:#0d1117;color:#f0f6fc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;"
        "padding:24px}"
        ".card{width:100%;max-width:440px;background:#161b22;border:1px solid #30363d;border-radius:10px;padding:28px;text-align:center}"
        f".badge{{width:48px;height:48px;margin:0 auto 16px;border-radius:50%;display:flex;align-items:center;justify-content:center;"
        f"background:{badge_bg};border:1px solid {badge_border};color:{badge_fg};font-size:22px;font-weight:600}}"
        "h1{margin:0 0 10px;font-size:20px;font-weight:600;line-height:1.3}"
        "p{margin:0;color:#9198a1;font-size:14px;line-height:1.5}"
        "</style></head><body><main class='card'>"
        f"<div class='badge'>{badge_symbol}</div>"
        f"<h1>{escape(heading)}</h1>"
        f"<p>{escape(message)}</p>"
        "</main></body></html>"
    )
    return body.encode("utf-8")


class DesktopLoopbackAuth:
    """Ephemeral 127.0.0.1 HTTP callback receiver for one-click browser auth sync."""

    def __init__(self, site_url: str | None = None) -> None:
        resolved = site_url if site_url is not None else (os.getenv("REPOSCOPE_SITE_URL") or DEFAULT_SITE_URL)
        self.site_url = resolved.rstrip("/")
        self.state = secrets.token_urlsafe(24)
        self.port: int = 0
        self.connect_url: str = ""
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self._done = threading.Event()
        self._lock = threading.Lock()
        self._code: str | None = None
        self._error: str | None = None

    def start(self) -> str:
        """Bind an ephemeral loopback port, start serving, and return the browser connect URL."""
        if self._server is not None:
            return self.connect_url

        owner = self

        class CallbackHandler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                parsed = urlsplit(self.path)
                if parsed.path != "/callback":
                    self._send_html(
                        404,
                        "RepoScope — Страница не найдена",
                        "Маршрут не найден",
                        "Вернитесь в настольное приложение RepoScope.",
                        ok=False,
                    )
                    return

                params = parse_qs(parsed.query)
                received_state = (params.get("state") or [""])[0]
                received_code = (params.get("code") or [""])[0].strip()
                received_error = (params.get("error") or [""])[0].strip()

                if not received_state or not secrets.compare_digest(received_state, owner.state):
                    self._send_html(
                        400,
                        "RepoScope — Ошибка безопасности",
                        "Проверка безопасности не пройдена",
                        "Параметр state не совпал. Закройте вкладку и повторите вход из приложения.",
                        ok=False,
                    )
                    return

                if received_error:
                    with owner._lock:
                        if owner._code is None and owner._error is None:
                            owner._error = f"Вход отклонён или прерван ({received_error})."
                            owner._done.set()
                    self._send_html(
                        400,
                        "RepoScope — Вход не выполнен",
                        "Авторизация не завершена",
                        "Можно закрыть эту вкладку и повторить попытку в приложении RepoScope.",
                        ok=False,
                    )
                    return

                if not received_code:
                    self._send_html(
                        400,
                        "RepoScope — Отсутствует код",
                        "Код синхронизации не передан",
                        "Закройте вкладку и повторите вход из приложения RepoScope.",
                        ok=False,
                    )
                    return

                with owner._lock:
                    if owner._code is None:
                        owner._code = received_code
                        owner._done.set()

                self._send_html(
                    200,
                    "RepoScope — Вход синхронизирован",
                    "Вход в RepoScope синхронизирован ✓",
                    "Можно закрыть эту вкладку и вернуться в приложение.",
                    ok=True,
                )

            def _send_html(
                self, status: int, title: str, heading: str, message: str, *, ok: bool
            ) -> None:
                payload = _callback_html(title, heading, message, ok=ok)
                self.send_response(status)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(payload)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

        class _LoopbackServer(ThreadingHTTPServer):
            allow_reuse_address = True
            daemon_threads = True

        self._server = _LoopbackServer(("127.0.0.1", 0), CallbackHandler)
        self.port = int(self._server.server_address[1])
        self.connect_url = (
            f"{self.site_url}/auth/desktop/connect"
            f"?port={self.port}&state={quote(self.state, safe='')}"
        )
        self._thread = threading.Thread(
            target=self._server.serve_forever,
            kwargs={"poll_interval": 0.1},
            name="RepoScopeLoopbackAuth",
            daemon=True,
        )
        self._thread.start()
        return self.connect_url

    def wait_for_code(
        self,
        timeout: float = DEFAULT_LOOPBACK_TIMEOUT_SECONDS,
        cancel_event: threading.Event | None = None,
    ) -> str:
        """Wait until the browser callback delivers a valid code, or timeout/cancel."""
        deadline = time.monotonic() + max(0.1, float(timeout))
        while True:
            if self._done.is_set():
                break
            if cancel_event is not None and cancel_event.is_set():
                raise AuthSyncError("Вход через браузер отменён.")
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise AuthSyncError(
                    "Время ожидания входа истекло (180 сек). Повторите попытку или используйте код с сайта."
                )
            self._done.wait(min(0.1, remaining))

        with self._lock:
            if self._error is not None:
                raise AuthSyncError(self._error)
            if not self._code:
                raise AuthSyncError("Не удалось получить код подтверждения из браузера.")
            return self._code

    def close(self) -> None:
        """Stop the loopback HTTP server and release its ephemeral socket."""
        server = self._server
        thread = self._thread
        self._server = None
        self._thread = None
        if server is not None:
            try:
                server.shutdown()
            except Exception:
                pass
            try:
                server.server_close()
            except Exception:
                pass
        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=2.0)

    def __enter__(self) -> DesktopLoopbackAuth:
        self.start()
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()
