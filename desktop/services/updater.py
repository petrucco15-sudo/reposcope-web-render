"""Non-blocking GitHub Releases update checker for RepoScope Desktop."""

from __future__ import annotations

from dataclasses import dataclass
import re
from urllib.parse import urlsplit

import requests


APP_VERSION = "2.2.0"
RELEASES_API_URL = (
    "https://api.github.com/repos/petrucco15-sudo/reposcope-web-render/releases/latest"
)

_SEMVER_RE = re.compile(
    r"^\s*[vV]?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+][^\s]*)?\s*$"
)


@dataclass(frozen=True)
class UpdateInfo:
    """Metadata for an available RepoScope release."""

    version: str
    html_url: str
    notes: str = ""


def parse_semver(tag: str) -> tuple[int, int, int]:
    """Parse a semantic version tag like 'v2.2.0' or '2.2.0-rc.1' into (major, minor, patch)."""
    if not isinstance(tag, str):
        raise ValueError(f"Expected version string, got {type(tag).__name__}")
    match = _SEMVER_RE.match(tag)
    if not match:
        raise ValueError(f"Invalid semantic version tag: {tag!r}")
    major = int(match.group(1))
    minor = int(match.group(2) or 0)
    patch = int(match.group(3) or 0)
    return (major, minor, patch)


def is_newer_version(latest: str, current: str = APP_VERSION) -> bool:
    """Return True if *latest* represents a strictly newer semver than *current*."""
    try:
        return parse_semver(latest) > parse_semver(current)
    except (ValueError, TypeError):
        return False


def is_safe_release_url(url: str) -> bool:
    """Validate that a release URL points strictly to HTTPS on github.com."""
    if not isinstance(url, str):
        return False
    cleaned = url.strip()
    if not cleaned.startswith("https://github.com/"):
        return False
    parsed = urlsplit(cleaned)
    return (
        parsed.scheme == "https"
        and (parsed.hostname or "").lower() == "github.com"
        and not parsed.username
        and not parsed.password
        and parsed.port in (None, 443)
        and len(parsed.path) > 1
    )


def check_for_updates(
    current_version: str = APP_VERSION,
    session: requests.Session | None = None,
    timeout: float = 5.0,
) -> UpdateInfo | None:
    """Query GitHub Releases for a newer version; returns None on any error or when up to date."""
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "RepoScope-Desktop",
    }
    owns_session = session is None
    active_session = session if session is not None else requests.Session()
    try:
        response = active_session.get(
            RELEASES_API_URL,
            headers=headers,
            timeout=timeout,
            allow_redirects=False,
        )
    except Exception:
        return None
    finally:
        if owns_session:
            try:
                active_session.close()
            except Exception:
                pass

    if getattr(response, "status_code", None) != 200:
        return None

    try:
        payload = response.json()
    except Exception:
        return None

    if not isinstance(payload, dict) or payload.get("draft"):
        return None

    tag_name = payload.get("tag_name")
    html_url = payload.get("html_url")
    if not isinstance(tag_name, str) or not tag_name.strip():
        return None
    if not isinstance(html_url, str) or not is_safe_release_url(html_url):
        return None

    try:
        parse_semver(tag_name)
    except ValueError:
        return None

    if not is_newer_version(tag_name, current_version):
        return None

    cleaned_version = tag_name.strip().lstrip("vV")
    notes = str(payload.get("body") or "").strip()
    return UpdateInfo(
        version=cleaned_version,
        html_url=html_url.strip(),
        notes=notes,
    )
