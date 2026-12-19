from time import monotonic
from unittest.mock import Mock

import pytest
import requests

from services.github_service import (AccessDeniedError, AnalysisTimeoutError,
                                     GitHubService, InvalidResponseError,
                                     InvalidTokenError, NetworkError,
                                     RateLimitError, RepositoryNotFoundError,
                                     RepositoryRemovedError)


def _response(status: int, data=None, *, text: str = "", headers=None) -> Mock:
    response = Mock()
    response.status_code = status
    response.ok = 200 <= status < 300
    response.text = text
    response.headers = headers or {}
    response.json.return_value = data
    return response


@pytest.mark.parametrize(
    ("response", "error_type"),
    [
        (_response(401), InvalidTokenError),
        (_response(403, text="Forbidden"), AccessDeniedError),
        (_response(403, text="API rate limit exceeded"), RateLimitError),
        (_response(404), RepositoryNotFoundError),
        (_response(410), RepositoryRemovedError),
    ],
)
def test_api_errors_are_distinguished(response, error_type):
    service = GitHubService(session=Mock())
    service.session.get.return_value = response

    with pytest.raises(error_type):
        service._get("/repos/owner/repo")


def test_invalid_json_is_reported_safely():
    service = GitHubService(session=Mock())
    response = _response(200)
    response.json.side_effect = ValueError("broken json")
    service.session.get.return_value = response

    with pytest.raises(InvalidResponseError, match="повреждённый JSON"):
        service._get("/repos/owner/repo", expected_type=dict)


def test_unexpected_response_type_is_rejected():
    service = GitHubService(session=Mock())
    service.session.get.return_value = _response(200, ["not", "an", "object"])

    with pytest.raises(InvalidResponseError, match="неожиданный формат"):
        service._get("/repos/owner/repo", expected_type=dict)


def test_temporary_server_error_is_retried():
    service = GitHubService(session=Mock())
    service.session.get.side_effect = [
        _response(503),
        _response(200, {"full_name": "owner/repo"}),
    ]
    service._retry_delay = Mock()

    result = service._get("/repos/owner/repo", expected_type=dict)

    assert result["full_name"] == "owner/repo"
    assert service.session.get.call_count == 2
    service._retry_delay.assert_called_once()


def test_network_failure_is_retried_then_reported():
    service = GitHubService(session=Mock())
    service.session.get.side_effect = requests.ConnectionError("offline")
    service._retry_delay = Mock()

    with pytest.raises(NetworkError, match="нескольких попыток"):
        service._get("/repos/owner/repo")

    assert service.session.get.call_count == service.MAX_ATTEMPTS


def test_expired_overall_deadline_stops_before_request():
    service = GitHubService(session=Mock())

    with pytest.raises(AnalysisTimeoutError, match="общий тайм-аут"):
        service._get("/repos/owner/repo", deadline=monotonic() - 1)

    service.session.get.assert_not_called()
