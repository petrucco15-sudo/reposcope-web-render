from unittest.mock import Mock

import pytest

from services.github_service import AnalysisCancelledError, GitHubError, GitHubService


def test_get_all_loads_pages_until_the_last_partial_page():
    service = GitHubService(session=Mock())
    service._get = Mock(side_effect=[
        [{"number": number} for number in range(100)],
        [{"number": 100}],
    ])

    result = service._get_all("/repos/owner/repo/issues?state=open")

    assert len(result) == 101
    assert service._get.call_args_list[0].args[0].endswith(
        "state=open&per_page=100&page=1"
    )
    assert service._get.call_args_list[1].args[0].endswith(
        "state=open&per_page=100&page=2"
    )


def test_get_all_returns_empty_list_for_missing_optional_endpoint():
    service = GitHubService(session=Mock())
    service._get = Mock(return_value=None)

    assert service._get_all("/repos/owner/repo/contributors", optional=True) == []


def test_get_all_rejects_unexpected_response_shape():
    service = GitHubService(session=Mock())
    service._get = Mock(return_value={"message": "unexpected"})

    with pytest.raises(GitHubError, match="неожиданный формат"):
        service._get_all("/repos/owner/repo/issues")


def test_load_page_limits_results_and_reports_more_data():
    service = GitHubService(session=Mock())
    service._get = Mock(return_value=[
        {"login": f"user-{number}", "contributions": number, "html_url": "https://github.com/user"}
        for number in range(service.PAGE_SIZES["contributors"])
    ])

    result = service.load_page("owner/repo", "contributors", 2)

    assert result.page == 2
    assert len(result.items) == service.PAGE_SIZES["contributors"]
    assert result.has_more is True
    assert "per_page=20&page=2" in service._get.call_args.args[0]


def test_issue_page_excludes_pull_requests():
    service = GitHubService(session=Mock())
    service._get = Mock(return_value=[
        {"number": 1, "title": "Issue", "html_url": "issue", "created_at": "now"},
        {"number": 2, "title": "PR", "html_url": "pr", "created_at": "now", "pull_request": {}},
    ])

    result = service.load_page("owner/repo", "issues", 1)

    assert [item["number"] for item in result.items] == [1]


def test_load_page_can_be_cancelled_before_network_request():
    service = GitHubService(session=Mock())
    service._get = Mock()

    with pytest.raises(AnalysisCancelledError):
        service.load_page("owner/repo", "releases", 1, is_cancelled=lambda: True)

    service._get.assert_not_called()
