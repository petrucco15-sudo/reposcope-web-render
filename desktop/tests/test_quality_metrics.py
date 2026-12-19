from datetime import datetime, timezone
from unittest.mock import Mock

from models.repository import RepositoryPage
from services.github_service import AccessDeniedError, GitHubService


def test_commit_counts_split_30_90_and_365_day_windows():
    now = datetime(2026, 9, 22, tzinfo=timezone.utc)
    recent_week = int(datetime(2026, 9, 20, tzinfo=timezone.utc).timestamp())
    older_week = int(datetime(2026, 8, 9, tzinfo=timezone.utc).timestamp())

    counts = GitHubService._commit_counts([
        {"week": recent_week, "days": [1, 2, 0, 0, 0, 0, 0]},
        {"week": older_week, "days": [4, 0, 0, 0, 0, 0, 0]},
    ], now=now)

    assert counts == {30: 3, 90: 7, 365: 7}


def test_average_duration_ignores_missing_and_invalid_dates():
    average = GitHubService._average_duration_hours([
        {"created_at": "2026-09-20T00:00:00Z", "closed_at": "2026-09-21T00:00:00Z"},
        {"created_at": "2026-09-20T00:00:00Z", "closed_at": "2026-09-22T00:00:00Z"},
        {"created_at": "invalid", "closed_at": "2026-09-22T00:00:00Z"},
    ], "closed_at")

    assert average == 36


def test_permission_limited_feature_does_not_abort_analysis():
    service = GitHubService(session=Mock())
    service._get = Mock(side_effect=AccessDeniedError("forbidden"))

    status, data = service._permission_optional_get(
        "/repos/owner/repo/dependabot/alerts",
        expected_type=list,
        progress=None,
        is_cancelled=None,
        deadline=float("inf"),
    )

    assert status == "permission_required"
    assert data is None


def test_analysis_collects_quality_activity_dependencies_and_security():
    service = GitHubService(session=Mock())
    service.load_page = Mock(side_effect=[
        RepositoryPage("contributors", 1),
        RepositoryPage("issues", 1),
        RepositoryPage("pull_requests", 1),
        RepositoryPage("releases", 1),
    ])
    service._get = Mock(side_effect=[
        {"full_name": "owner/repo", "description": "Demo", "default_branch": "main",
         "archived": False, "stargazers_count": 1, "forks_count": 2, "updated_at": "2026-09-22T00:00:00Z"},
        [{"commit": {"author": {"date": "2026-09-21T00:00:00Z"}}}],
        {"Python": 100},
        None,
        {"tree": [
            {"type": "blob", "path": "LICENSE"},
            {"type": "blob", "path": "SECURITY.md"},
            {"type": "blob", "path": ".github/workflows/tests.yml"},
            {"type": "blob", "path": ".github/dependabot.yml"},
            {"type": "blob", "path": "tests/test_app.py"},
            {"type": "tree", "path": "docs"},
        ]},
        {"protected": True},
        [],
        [{"created_at": "2026-09-20T00:00:00Z", "closed_at": "2026-09-21T00:00:00Z"}],
        [{"created_at": "2026-09-20T00:00:00Z", "merged_at": "2026-09-20T12:00:00Z"}],
    ])
    service._optional_search_count = Mock(side_effect=[7, 3, 2])
    service._permission_optional_get = Mock(side_effect=[
        ("available", {"workflow_runs": [{"name": "CI", "display_title": "Tests",
                                            "html_url": "https://github.com/owner/repo/actions/1",
                                            "updated_at": "2026-09-22T00:00:00Z", "conclusion": "success"}]}),
        ("available", {"sbom": {"packages": [
            {"SPDXID": "SPDXRef-Package", "name": "requests", "versionInfo": "2.32.5",
             "externalRefs": [{"referenceType": "purl", "referenceLocator": "pkg:pypi/requests@2.32.5"}]},
        ]}}),
        ("available", [{
            "dependency": {"package": {"name": "requests", "ecosystem": "pip"}},
            "security_advisory": {"severity": "high", "summary": "Advisory"},
            "security_vulnerability": {"first_patched_version": {"identifier": "2.33.0"}},
            "html_url": "https://github.com/owner/repo/security/dependabot/1",
        }]),
    ])

    result = service.analyze("owner/repo")

    assert result.open_issue_count == 7
    assert result.open_pull_request_count == 3
    assert result.average_issue_close_hours == 24
    assert result.average_pull_merge_hours == 12
    assert result.quality_files["LICENSE"] is True
    assert result.has_actions and result.has_tests and result.has_documentation
    assert result.default_branch_protected is True
    assert result.dependency_count == 1
    assert result.dependabot_update_count == 2
    assert result.dependabot_alerts[0]["patched_version"] == "2.33.0"
