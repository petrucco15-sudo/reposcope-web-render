from io import BytesIO
from unittest.mock import Mock
import requests
import pytest
from services.github_service import GitHubService, InvalidResponseError, GitHubError

@pytest.mark.parametrize("status,payload", [(302,b""),(200,b"x"*(8*1024*1024+1)),(400,b"private-details")])
def test_transport_restrictions(status,payload):
    session=Mock()
    response=requests.Response()
    response.status_code=status
    response.raw=BytesIO(payload)
    session.get.return_value=response
    with pytest.raises(GitHubError) as error:
        GitHubService(session=session)._get("/repos/example/demo")
    assert "private-details" not in str(error.value)
    assert session.get.call_args.kwargs["allow_redirects"] is False
    assert session.get.call_args.kwargs["stream"] is True

def test_bounded_json():
    session=Mock()
    response=requests.Response()
    response.status_code=200
    response.raw=BytesIO(b'{"ok":true}')
    session.get.return_value=response
    assert GitHubService(session=session)._get("/repos/example/demo")=={"ok":True}
