"""Cross-platform persistent user preferences and evaluation profile JSON exchange."""

from __future__ import annotations

from dataclasses import dataclass, field
import json
import os
from pathlib import Path
import re
import secrets
import sys
import threading
from typing import Any

from utils.evaluation import (
    CRITERION_LIBRARY,
    EvaluationCriterion,
    EvaluationProfile,
    PRESET_PROFILES,
)


VALID_THEMES: tuple[str, ...] = ("dark", "light")
VALID_COMPARISONS: frozenset[str] = frozenset({"min", "max", "max_zero", "bool"})
MAX_RECENT_REPOSITORIES = 15
PROFILE_SCHEMA_VERSION = 1

_REPO_NAME_RE = re.compile(r"^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$")


@dataclass
class UserPreferences:
    """Persisted desktop preferences for RepoScope."""

    theme: str = "dark"
    evaluation_profile: EvaluationProfile | None = None
    dismissed_update_version: str = ""
    recent_repositories: list[str] = field(default_factory=list)


def default_preferences_path() -> Path:
    """Return the cross-platform per-user path for persisted preferences."""
    override = os.getenv("REPOSCOPE_PREFS_FILE", "").strip()
    if override:
        return Path(override).expanduser()
    if sys.platform == "win32":
        appdata = os.getenv("APPDATA", "").strip()
        if appdata:
            return Path(appdata) / "RepoScope" / "preferences.json"
        return Path.home() / ".reposcope" / "preferences.json"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "RepoScope" / "preferences.json"
    xdg_config = os.getenv("XDG_CONFIG_HOME", "").strip()
    base = Path(xdg_config).expanduser() if xdg_config else (Path.home() / ".config")
    return base / "RepoScope" / "preferences.json"


def _atomic_write_text(path: Path, content: str) -> None:
    parent = path.parent
    parent.mkdir(parents=True, exist_ok=True)
    tmp_name = f".{path.name}.{os.getpid()}.{secrets.token_hex(6)}.tmp"
    tmp_path = parent / tmp_name
    try:
        with tmp_path.open("w", encoding="utf-8") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, path)
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def normalize_repository_name(value: Any) -> str | None:
    """Validate and normalize a public GitHub 'owner/repo' identifier."""
    if not isinstance(value, str):
        return None
    cleaned = value.strip().strip("/")
    if not _REPO_NAME_RE.match(cleaned):
        return None
    owner, repo = cleaned.split("/", 1)
    if owner in {".", ".."} or repo in {".", ".."}:
        return None
    return f"{owner}/{repo}"


def _normalize_recent_repositories(items: Any) -> list[str]:
    if not isinstance(items, list):
        return []
    result: list[str] = []
    seen: set[str] = set()
    for raw in items:
        normalized = normalize_repository_name(raw)
        if not normalized:
            continue
        lowered = normalized.lower()
        if lowered in seen:
            continue
        seen.add(lowered)
        result.append(normalized)
        if len(result) >= MAX_RECENT_REPOSITORIES:
            break
    return result


def _normalize_version(value: Any) -> str:
    if not isinstance(value, str):
        return ""
    return value.strip().lstrip("vV")


def _coerce_weight(value: Any) -> int:
    try:
        number = int(round(float(value)))
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid criterion weight: {value!r}") from exc
    return max(0, min(100, number))


def _coerce_target(value: Any) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid criterion target: {value!r}") from exc
    if number != number or number in (float("inf"), float("-inf")):
        raise ValueError(f"Invalid criterion target: {value!r}")
    return max(0.0, min(10000.0, number))


def profile_to_dict(profile: EvaluationProfile) -> dict[str, Any]:
    """Serialize an EvaluationProfile into a JSON-compatible dictionary."""
    return {
        "schema_version": PROFILE_SCHEMA_VERSION,
        "key": str(profile.key),
        "name": str(profile.name),
        "description": str(profile.description),
        "criteria": [
            {
                "key": item.key,
                "title": item.title,
                "metric": item.metric,
                "comparison": item.comparison,
                "target": item.target,
                "weight": int(item.weight),
                "unit": item.unit,
                "enabled": bool(item.enabled),
            }
            for item in profile.criteria
        ],
    }


def profile_from_dict(data: dict[str, Any]) -> EvaluationProfile:
    """Deserialize and validate an EvaluationProfile from a dictionary."""
    if not isinstance(data, dict):
        raise ValueError("Профиль оценки должен быть JSON-объектом.")

    key = str(data.get("key") or "custom").strip() or "custom"
    raw_criteria = data.get("criteria")

    if raw_criteria is None and key in PRESET_PROFILES:
        return PRESET_PROFILES[key]

    if not isinstance(raw_criteria, list) or not raw_criteria:
        raise ValueError("В профиле оценки отсутствует список критериев (criteria).")

    criteria: list[EvaluationCriterion] = []
    seen_keys: set[str] = set()
    for entry in raw_criteria:
        if not isinstance(entry, dict):
            raise ValueError("Каждый критерий оценки должен быть объектом.")
        criterion_key = str(entry.get("key") or "").strip()
        if not criterion_key:
            raise ValueError("У критерия оценки отсутствует поле key.")
        if criterion_key in seen_keys:
            continue
        seen_keys.add(criterion_key)

        library_entry = CRITERION_LIBRARY.get(criterion_key)
        if library_entry is not None:
            lib_title, lib_metric, lib_comparison, lib_target, lib_unit = library_entry
            title = str(entry.get("title") or lib_title).strip() or lib_title
            metric = str(entry.get("metric") or lib_metric).strip() or lib_metric
            comparison = str(entry.get("comparison") or lib_comparison).strip() or lib_comparison
            target = _coerce_target(entry.get("target", lib_target))
            unit = str(entry.get("unit") if entry.get("unit") is not None else lib_unit)
        else:
            title = str(entry.get("title") or "").strip()
            metric = str(entry.get("metric") or "").strip()
            comparison = str(entry.get("comparison") or "").strip()
            if not title or not metric or comparison not in VALID_COMPARISONS:
                raise ValueError(f"Неизвестный или неполный критерий оценки: {criterion_key!r}.")
            target = _coerce_target(entry.get("target", 0))
            unit = str(entry.get("unit") or "")

        if comparison not in VALID_COMPARISONS:
            raise ValueError(f"Неподдерживаемый тип сравнения: {comparison!r}.")

        weight = _coerce_weight(entry.get("weight", 0))
        enabled = bool(entry.get("enabled", True))
        criteria.append(
            EvaluationCriterion(
                key=criterion_key,
                title=title,
                metric=metric,
                comparison=comparison,
                target=target,
                weight=weight,
                unit=unit,
                enabled=enabled,
            )
        )

    if not criteria:
        raise ValueError("Список критериев оценки пуст.")

    name = str(data.get("name") or "").strip() or (
        PRESET_PROFILES[key].name if key in PRESET_PROFILES else "Пользовательский профиль"
    )
    description = str(data.get("description") or "").strip() or (
        PRESET_PROFILES[key].description if key in PRESET_PROFILES else "Пользовательские критерии и веса."
    )
    return EvaluationProfile(
        key=key,
        name=name,
        description=description,
        criteria=tuple(criteria),
    )


def export_profile_json(profile: EvaluationProfile, path: Path | str) -> Path:
    """Write an EvaluationProfile to a UTF-8 JSON file atomically."""
    target_path = Path(path).expanduser()
    payload = json.dumps(profile_to_dict(profile), ensure_ascii=False, indent=2) + "\n"
    _atomic_write_text(target_path, payload)
    return target_path


def import_profile_json(path: Path | str) -> EvaluationProfile:
    """Read and validate an EvaluationProfile from a UTF-8 JSON file."""
    source_path = Path(path).expanduser()
    raw = source_path.read_text(encoding="utf-8")
    try:
        data = json.loads(raw)
    except ValueError as exc:
        raise ValueError("Файл не является корректным JSON.") from exc
    return profile_from_dict(data)


class PreferencesStore:
    """Thread-safe cross-platform JSON store for RepoScope user preferences."""

    def __init__(self, path: Path | str | None = None) -> None:
        self.path = Path(path).expanduser() if path is not None else default_preferences_path()
        self._lock = threading.Lock()

    def exists(self) -> bool:
        return self.path.is_file()

    def load(self) -> UserPreferences:
        """Load preferences from disk, returning defaults if absent or corrupt."""
        with self._lock:
            return self._load_unlocked()

    def _load_unlocked(self) -> UserPreferences:
        try:
            raw = self.path.read_text(encoding="utf-8")
            data = json.loads(raw)
        except (OSError, ValueError):
            return UserPreferences()
        if not isinstance(data, dict):
            return UserPreferences()

        theme_raw = str(data.get("theme") or "dark").strip().lower()
        theme = theme_raw if theme_raw in VALID_THEMES else "dark"

        profile: EvaluationProfile | None = None
        raw_profile = data.get("evaluation_profile")
        if isinstance(raw_profile, dict):
            try:
                profile = profile_from_dict(raw_profile)
            except ValueError:
                profile = None

        dismissed_version = _normalize_version(data.get("dismissed_update_version"))
        recent = _normalize_recent_repositories(data.get("recent_repositories"))
        return UserPreferences(
            theme=theme,
            evaluation_profile=profile,
            dismissed_update_version=dismissed_version,
            recent_repositories=recent,
        )

    def save(self, preferences: UserPreferences) -> UserPreferences:
        """Atomically persist user preferences to disk."""
        with self._lock:
            self._save_unlocked(preferences)
            return preferences

    def _save_unlocked(self, preferences: UserPreferences) -> None:
        theme = preferences.theme if preferences.theme in VALID_THEMES else "dark"
        recent = _normalize_recent_repositories(preferences.recent_repositories)
        payload: dict[str, Any] = {
            "theme": theme,
            "evaluation_profile": (
                profile_to_dict(preferences.evaluation_profile)
                if preferences.evaluation_profile is not None
                else None
            ),
            "dismissed_update_version": _normalize_version(preferences.dismissed_update_version),
            "recent_repositories": recent,
        }
        serialized = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
        _atomic_write_text(self.path, serialized)

    def set_theme(self, theme: str) -> UserPreferences:
        normalized = str(theme).strip().lower()
        if normalized not in VALID_THEMES:
            raise ValueError(f"Unsupported theme: {theme!r}")
        with self._lock:
            prefs = self._load_unlocked()
            prefs.theme = normalized
            self._save_unlocked(prefs)
            return prefs

    def set_evaluation_profile(self, profile: EvaluationProfile) -> UserPreferences:
        with self._lock:
            prefs = self._load_unlocked()
            prefs.evaluation_profile = profile
            self._save_unlocked(prefs)
            return prefs

    def set_dismissed_update_version(self, version: str) -> UserPreferences:
        with self._lock:
            prefs = self._load_unlocked()
            prefs.dismissed_update_version = _normalize_version(version)
            self._save_unlocked(prefs)
            return prefs

    def add_recent_repository(self, full_name: str) -> list[str]:
        normalized = normalize_repository_name(full_name)
        with self._lock:
            prefs = self._load_unlocked()
            if not normalized:
                return list(prefs.recent_repositories)
            updated = [
                item
                for item in prefs.recent_repositories
                if item.lower() != normalized.lower()
            ]
            updated.insert(0, normalized)
            prefs.recent_repositories = updated[:MAX_RECENT_REPOSITORIES]
            self._save_unlocked(prefs)
            return list(prefs.recent_repositories)
