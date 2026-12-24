"""Tests for GitHubService ETag/TTL caching and redundant API call elimination."""

from __future__ import annotations

import base64
from io import BytesIO
from time import monotonic
from unittest.mock import Mock

import requests

from services.github_service import GitHubService


def _mock_response(status: int, data=None, *, text: str = "", headers=None) -> Mock:
    response = Mock()
    response.status_code = status
    response.ok = 200 <= status < 300
    response.text = text
    response.headers = dict(headers or {})
    response.json.return_value = data
    return response


def _build_url_router(routes: dict[str, tuple[int, object, dict[str, str]]]):
    """Build a side_effect callable that matches GitHub API paths and logs every request."""
    calls: list[tuple[str, dict[str, str]]] = []

    def fake_get(url: str, *, headers=None, **kwargs):
        path = url.removeprefix(GitHubService.BASE_URL)
        calls.append((path, dict(headers or {})))
        for prefix, (status, payload, resp_headers) in routes.items():
            if path == prefix or path.startswith(prefix):
                return _mock_response(status, payload, headers=resp_headers)
        raise AssertionError(f"Unexpected GitHub API request: {path}")

    return calls, fake_get


def test_cache_defaults_live_vs_mock_session():
    live_service = GitHubService(token="gho_live")
    mock_service = GitHubService(session=Mock())
    opt_in_service = GitHubService(session=Mock(), use_cache=True)

    assert live_service._use_cache is True
    assert mock_service._use_cache is False
    assert opt_in_service._use_cache is True


def test_ttl_cache_hit_avoids_http_and_isolates_mutations():
    GitHubService.clear_cache()
    try:
        session = Mock()
        session.get.return_value = _mock_response(
            200,
            {"full_name": "octocat/demo", "stars": 42},
            headers={"ETag": '"v1"', "X-RateLimit-Remaining": "59"},
        )
        service = GitHubService(session=session, use_cache=True)

        first = service._get("/repos/octocat/demo", expected_type=dict)
        assert first == {"full_name": "octocat/demo", "stars": 42}
        assert session.get.call_count == 1
        assert service.rate_limit_remaining == 59

        # Mutating the returned dict must not corrupt the cached copy.
        first["stars"] = 9999

        second = service._get("/repos/octocat/demo", expected_type=dict)
        assert second == {"full_name": "octocat/demo", "stars": 42}
        assert session.get.call_count == 1
    finally:
        GitHubService.clear_cache()


def test_etag_revalidation_304_refreshes_ttl_without_quota_burn():
    GitHubService.clear_cache()
    try:
        real_304 = requests.Response()
        real_304.status_code = 304
        real_304.headers["ETag"] = '"etag-123"'
        real_304.headers["X-RateLimit-Remaining"] = "4999"
        real_304.raw = BytesIO(b"")

        session = Mock()
        session.get.side_effect = [
            _mock_response(
                200,
                {"full_name": "octocat/hello"},
                headers={"ETag": '"etag-123"', "X-RateLimit-Remaining": "4999"},
            ),
            real_304,
        ]
        service = GitHubService(token="gho_test_token", session=session, use_cache=True)

        first = service._get("/repos/octocat/hello", expected_type=dict)
        assert first == {"full_name": "octocat/hello"}
        assert session.get.call_count == 1
        assert "If-None-Match" not in session.get.call_args.kwargs["headers"]

        # Force cache entry expiration to trigger conditional ETag revalidation.
        cache_key = (service._auth_fingerprint, "/repos/octocat/hello")
        with GitHubService._CACHE_LOCK:
            GitHubService._RESPONSE_CACHE[cache_key].expires_at = monotonic() - 5.0

        second = service._get("/repos/octocat/hello", expected_type=dict)
        assert second == {"full_name": "octocat/hello"}
        assert session.get.call_count == 2
        assert session.get.call_args.kwargs["headers"]["If-None-Match"] == '"etag-123"'
        assert service.rate_limit_remaining == 4999

        # Fresh TTL restored by 304 -> third call makes 0 HTTP requests.
        third = service._get("/repos/octocat/hello", expected_type=dict)
        assert third == {"full_name": "octocat/hello"}
        assert session.get.call_count == 2
    finally:
        GitHubService.clear_cache()


def test_etag_expired_200_updates_cached_payload():
    GitHubService.clear_cache()
    try:
        session = Mock()
        session.get.side_effect = [
            _mock_response(200, {"stargazers_count": 10}, headers={"ETag": '"old"'}),
            _mock_response(200, {"stargazers_count": 25}, headers={"ETag": '"new"'}),
        ]
        service = GitHubService(session=session, use_cache=True)

        assert service._get("/repos/a/b", expected_type=dict) == {"stargazers_count": 10}
        cache_key = (service._auth_fingerprint, "/repos/a/b")
        with GitHubService._CACHE_LOCK:
            GitHubService._RESPONSE_CACHE[cache_key].expires_at = monotonic() - 1.0

        assert service._get("/repos/a/b", expected_type=dict) == {"stargazers_count": 25}
        assert session.get.call_args.kwargs["headers"]["If-None-Match"] == '"old"'
        # Subsequent fresh hit returns updated payload.
        assert service._get("/repos/a/b", expected_type=dict) == {"stargazers_count": 25}
        assert session.get.call_count == 2
    finally:
        GitHubService.clear_cache()


def test_cache_isolates_guest_and_distinct_authenticated_tokens():
    GitHubService.clear_cache()
    try:
        guest_session = Mock()
        guest_session.get.return_value = _mock_response(200, {"visibility": "guest"})
        auth_a_session = Mock()
        auth_a_session.get.return_value = _mock_response(200, {"visibility": "user_a"})
        auth_b_session = Mock()
        auth_b_session.get.return_value = _mock_response(200, {"visibility": "user_b"})

        guest = GitHubService(token="", session=guest_session, use_cache=True)
        user_a = GitHubService(token="gho_token_alpha", session=auth_a_session, use_cache=True)
        user_b = GitHubService(token="gho_token_beta", session=auth_b_session, use_cache=True)

        assert guest._auth_fingerprint == "guest"
        assert user_a._auth_fingerprint != "guest"
        assert user_a._auth_fingerprint != user_b._auth_fingerprint

        assert guest._get("/repos/org/proj", expected_type=dict) == {"visibility": "guest"}
        assert user_a._get("/repos/org/proj", expected_type=dict) == {"visibility": "user_a"}
        assert user_b._get("/repos/org/proj", expected_type=dict) == {"visibility": "user_b"}

        # Each identity made exactly 1 request and now hits its own isolated cache entry.
        assert guest_session.get.call_count == 1
        assert auth_a_session.get.call_count == 1
        assert auth_b_session.get.call_count == 1

        assert guest._get("/repos/org/proj", expected_type=dict) == {"visibility": "guest"}
        assert user_a._get("/repos/org/proj", expected_type=dict) == {"visibility": "user_a"}
        assert guest_session.get.call_count == 1
        assert auth_a_session.get.call_count == 1
    finally:
        GitHubService.clear_cache()


def test_cache_enforces_max_entries_bound():
    GitHubService.clear_cache()
    try:
        session = Mock()
        session.get.side_effect = lambda url, **kw: _mock_response(200, {"url": url})
        service = GitHubService(session=session, use_cache=True)

        total = GitHubService.CACHE_MAX_ENTRIES + 20
        for idx in range(total):
            service._get(f"/repos/org/repo-{idx}", expected_type=dict)

        with GitHubService._CACHE_LOCK:
            assert len(GitHubService._RESPONSE_CACHE) == GitHubService.CACHE_MAX_ENTRIES
            # Oldest entry was evicted; newest entry remains.
            assert (service._auth_fingerprint, "/repos/org/repo-0") not in GitHubService._RESPONSE_CACHE
            assert (service._auth_fingerprint, f"/repos/org/repo-{total - 1}") in GitHubService._RESPONSE_CACHE
    finally:
        GitHubService.clear_cache()


def test_analyze_eliminates_redundant_calls_for_zero_open_issues_guest():
    GitHubService.clear_cache()
    try:
        readme_b64 = base64.b64encode(b"# Demo Repo\n").decode("ascii")
        routes = {
            "/repos/octo/clean/commits?per_page=1": (
                200,
                [{"commit": {"author": {"date": "2026-09-21T00:00:00Z"}}}],
                {"ETag": '"c1"'},
            ),
            "/repos/octo/clean/languages": (200, {"Python": 500}, {"ETag": '"l1"'}),
            "/repos/octo/clean/contributors?": (
                200,
                [{"login": "octo", "contributions": 10, "html_url": "https://github.com/octo"}],
                {"ETag": '"ct1"'},
            ),
            "/repos/octo/clean/releases?": (200, [], {"ETag": '"r1"'}),
            "/repos/octo/clean/readme": (200, {"content": readme_b64}, {"ETag": '"rm1"'}),
            "/repos/octo/clean/git/trees/main?recursive=1": (
                200,
                {"tree": [{"type": "blob", "path": "LICENSE"}, {"type": "blob", "path": "tests/test_x.py"}]},
                {"ETag": '"t1"'},
            ),
            "/repos/octo/clean/branches/main": (200, {"protected": True}, {"ETag": '"b1"'}),
            "/repos/octo/clean/stats/commit_activity": (200, [], {"ETag": '"ca1"'}),
            "/repos/octo/clean/issues?state=closed": (200, [], {"ETag": '"ci1"'}),
            "/repos/octo/clean/pulls?state=closed": (200, [], {"ETag": '"cp1"'}),
            "/repos/octo/clean/dependency-graph/sbom": (404, None, {}),
            "/repos/octo/clean": (
                200,
                {
                    "full_name": "octo/clean",
                    "description": "Zero open items repo",
                    "default_branch": "main",
                    "archived": False,
                    "stargazers_count": 12,
                    "forks_count": 3,
                    "open_issues_count": 0,
                    "updated_at": "2026-09-22T00:00:00Z",
                },
                {"ETag": '"repo1"', "X-RateLimit-Remaining": "48"},
            ),
        }
        calls, fake_get = _build_url_router(routes)
        session = Mock()
        session.get.side_effect = fake_get

        service = GitHubService(token="", session=session, use_cache=True)
        analysis = service.analyze("octo/clean")

        requested_paths = [path for path, _ in calls]
        # 7 redundant calls skipped (issues?state=open, pulls?state=open, 3x /search/issues,
        # /actions/runs, /dependabot/alerts) -> 12 calls instead of 19!
        assert len(requested_paths) == 12
        assert not any("/search/issues" in p for p in requested_paths)
        assert not any("issues?state=open" in p for p in requested_paths)
        assert not any("pulls?state=open" in p for p in requested_paths)
        assert not any("/actions/runs" in p for p in requested_paths)
        assert not any("/dependabot/alerts" in p for p in requested_paths)

        assert analysis.open_issue_count == 0
        assert analysis.open_pull_request_count == 0
        assert analysis.dependabot_update_count == 0
        assert analysis.dependabot_status == "permission_required"
        assert analysis.last_successful_workflow is None
        assert analysis.has_actions is False
        assert analysis.has_tests is True
        assert service.rate_limit_remaining == 48

        # Second analyze() within TTL uses cached responses (0 extra HTTP calls for cached endpoints,
        # only the uncached 404 SBOM optional check would run; verify massive savings!).
        before_second = len(calls)
        analysis_again = service.analyze("octo/clean")
        assert analysis_again.full_name == "octo/clean"
        assert analysis_again.open_issue_count == 0
        # All 11 successful 200 endpoints were served from TTL cache!
        assert len(calls) - before_second == 1
    finally:
        GitHubService.clear_cache()


def test_analyze_skips_search_counts_when_first_pages_not_truncated():
    GitHubService.clear_cache()
    try:
        routes = {
            "/repos/octo/small/commits?per_page=1": (200, [], {}),
            "/repos/octo/small/languages": (200, {"Python": 100}, {}),
            "/repos/octo/small/contributors?": (200, [], {}),
            "/repos/octo/small/issues?state=open": (
                200,
                [
                    {"number": 1, "title": "Bug A", "html_url": "https://github.com/octo/small/issues/1", "created_at": "2026-09-20T00:00:00Z"},
                    {"number": 2, "title": "Bug B", "html_url": "https://github.com/octo/small/issues/2", "created_at": "2026-09-21T00:00:00Z"},
                    {"number": 3, "title": "PR in issues feed", "html_url": "https://github.com/octo/small/pull/3", "created_at": "2026-09-21T00:00:00Z", "pull_request": {}},
                ],
                {},
            ),
            "/repos/octo/small/pulls?state=open": (200, [], {}),
            "/repos/octo/small/releases?": (200, [], {}),
            "/repos/octo/small/readme": (404, None, {}),
            "/repos/octo/small/git/trees/main?recursive=1": (200, {"tree": []}, {}),
            "/repos/octo/small/branches/main": (200, {"protected": False}, {}),
            "/repos/octo/small/stats/commit_activity": (200, [], {}),
            "/repos/octo/small/issues?state=closed": (200, [], {}),
            "/repos/octo/small/pulls?state=closed": (200, [], {}),
            "/repos/octo/small/dependency-graph/sbom": (404, None, {}),
            "/repos/octo/small": (
                200,
                {
                    "full_name": "octo/small",
                    "description": "Small repo",
                    "default_branch": "main",
                    "archived": False,
                    "stargazers_count": 5,
                    "forks_count": 1,
                    "open_issues_count": 3,
                    "updated_at": "2026-09-22T00:00:00Z",
                },
                {},
            ),
        }
        calls, fake_get = _build_url_router(routes)
        session = Mock()
        session.get.side_effect = fake_get

        service = GitHubService(token="", session=session, use_cache=False)
        analysis = service.analyze("octo/small")

        requested_paths = [path for path, _ in calls]
        # Page 1 of issues (3 < 30) and PRs (0 < 20) were not truncated,
        # and open_pull_request_count == 0 -> ZERO /search/issues calls!
        assert not any("/search/issues" in p for p in requested_paths)
        assert not any("/actions/runs" in p for p in requested_paths)
        assert not any("/dependabot/alerts" in p for p in requested_paths)
        assert analysis.open_issue_count == 2
        assert analysis.open_pull_request_count == 0
        assert analysis.dependabot_update_count == 0
    finally:
        GitHubService.clear_cache()


def test_analyze_authenticated_with_workflows_and_truncated_pages_fetches_all_required():
    GitHubService.clear_cache()
    try:
        full_issues_page = [
            {"number": i, "title": f"Issue {i}", "html_url": f"https://github.com/octo/big/issues/{i}", "created_at": "2026-09-20T00:00:00Z"}
            for i in range(GitHubService.PAGE_SIZES["issues"])
        ]
        full_prs_page = [
            {"number": i, "title": f"PR {i}", "html_url": f"https://github.com/octo/big/pull/{i}", "created_at": "2026-09-20T00:00:00Z", "user": {"login": "dev"}}
            for i in range(GitHubService.PAGE_SIZES["pull_requests"])
        ]
        routes = {
            "/repos/octo/big/commits?per_page=1": (200, [], {}),
            "/repos/octo/big/languages": (200, {"Python": 100}, {}),
            "/repos/octo/big/contributors?": (200, [], {}),
            "/repos/octo/big/issues?state=open": (200, full_issues_page, {}),
            "/repos/octo/big/pulls?state=open": (200, full_prs_page, {}),
            "/repos/octo/big/releases?": (200, [], {}),
            "/repos/octo/big/readme": (404, None, {}),
            "/repos/octo/big/git/trees/main?recursive=1": (
                200,
                {"tree": [{"type": "blob", "path": ".github/workflows/ci.yml"}]},
                {},
            ),
            "/repos/octo/big/branches/main": (200, {"protected": True}, {}),
            "/repos/octo/big/stats/commit_activity": (200, [], {}),
            "/repos/octo/big/issues?state=closed": (200, [], {}),
            "/repos/octo/big/pulls?state=closed": (200, [], {}),
            "/search/issues?q=repo%3Aocto%2Fbig+type%3Aissue+state%3Aopen": (200, {"total_count": 142}, {}),
            "/search/issues?q=repo%3Aocto%2Fbig+type%3Apr+state%3Aopen": (200, {"total_count": 37}, {}),
            "/search/issues?q=repo%3Aocto%2Fbig+is%3Apr+is%3Aopen+author%3Aapp%2Fdependabot": (200, {"total_count": 4}, {}),
            "/repos/octo/big/actions/runs?status=success&per_page=1": (
                200,
                {"workflow_runs": [{"name": "CI", "display_title": "CI", "html_url": "https://github.com/octo/big/actions/runs/1", "updated_at": "2026-09-22T00:00:00Z", "conclusion": "success"}]},
                {},
            ),
            "/repos/octo/big/dependency-graph/sbom": (200, {"sbom": {"packages": []}}, {}),
            "/repos/octo/big/dependabot/alerts?state=open&per_page=100": (
                200,
                [{
                    "dependency": {"package": {"name": "urllib3", "ecosystem": "pip"}},
                    "security_advisory": {"severity": "medium", "summary": "Test advisory"},
                    "security_vulnerability": {"first_patched_version": {"identifier": "2.2.2"}},
                    "html_url": "https://github.com/octo/big/security/dependabot/1",
                }],
                {},
            ),
            "/repos/octo/big": (
                200,
                {
                    "full_name": "octo/big",
                    "description": "Large repo",
                    "default_branch": "main",
                    "archived": False,
                    "stargazers_count": 500,
                    "forks_count": 50,
                    "open_issues_count": 179,
                    "updated_at": "2026-09-22T00:00:00Z",
                },
                {},
            ),
        }
        calls, fake_get = _build_url_router(routes)
        session = Mock()
        session.get.side_effect = fake_get

        service = GitHubService(token="gho_authenticated_user", session=session, use_cache=False)
        analysis = service.analyze("octo/big")

        requested_paths = [path for path, _ in calls]
        assert any("/actions/runs" in p for p in requested_paths)
        assert any("/dependabot/alerts" in p for p in requested_paths)
        assert sum("/search/issues" in p for p in requested_paths) == 3

        assert analysis.open_issue_count == 142
        assert analysis.open_pull_request_count == 37
        assert analysis.dependabot_update_count == 4
        assert analysis.dependabot_status == "available"
        assert len(analysis.dependabot_alerts) == 1
        assert analysis.dependabot_alerts[0]["package"] == "urllib3"
        assert analysis.last_successful_workflow is not None
        assert analysis.last_successful_workflow["name"] == "CI"
    finally:
        GitHubService.clear_cache()


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print(f"PASS {name}")
