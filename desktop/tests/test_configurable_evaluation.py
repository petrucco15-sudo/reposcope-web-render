from datetime import datetime, timezone

from models.repository import RepositoryAnalysis
from utils.evaluation import PRESET_PROFILES, evaluate_repository, profile_with_updates


NOW = datetime(2026, 9, 28, tzinfo=timezone.utc)


def repository(**updates):
    values = dict(
        owner="owner", name="repo", full_name="owner/repo", description="test",
        stars=0, forks=0, updated_at="2026-09-28T00:00:00Z",
        last_commit_date="2026-09-20T00:00:00Z", readme="# Project",
        commit_counts={90: 40}, quality_files={"LICENSE": True},
        contributors=[{"login": "a"}, {"login": "b"}, {"login": "c"}],
        releases=[{"tag_name": "v1"}], has_tests=True, has_actions=True,
        has_documentation=True, default_branch_protected=True,
        average_pull_merge_hours=24, dependabot_status="available", dependabot_alerts=[],
    )
    values.update(updates)
    return RepositoryAnalysis(**values)


def test_healthy_repository_meets_open_source_profile():
    report = evaluate_repository(repository(), PRESET_PROFILES["open_source"], NOW)
    assert report.total == 100
    assert report.profile_name == "Open Source"
    assert all(category.points == category.maximum for category in report.categories)


def test_numeric_thresholds_award_partial_points():
    report = evaluate_repository(
        repository(commit_counts={90: 10}), PRESET_PROFILES["open_source"], NOW,
    )
    activity = next(item for item in report.categories if item.key == "commits_90")
    assert activity.points == 5
    assert "Фактически: 10 коммитов" in activity.explanation


def test_unavailable_security_data_is_excluded_from_total():
    report = evaluate_repository(
        repository(dependabot_status="permission_required"), PRESET_PROFILES["open_source"], NOW,
    )
    security = next(item for item in report.categories if item.key == "vulnerabilities")
    assert security.available is False
    assert report.total == 100


def test_custom_profile_updates_weights_targets_and_enabled_state():
    base = PRESET_PROFILES["study"]
    custom = profile_with_updates(base, {
        "readme": (True, 80, 1),
        "tests": (False, 20, 1),
    })
    report = evaluate_repository(repository(readme=None), custom, NOW)
    assert report.profile_name == "Своя оценка"
    assert all(item.key != "tests" for item in report.categories)
    assert next(item for item in report.categories if item.key == "readme").maximum == 80
