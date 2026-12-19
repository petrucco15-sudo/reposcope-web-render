from services.github_service import parse_profile_url


def test_profile_repository_list_url_is_accepted():
    assert parse_profile_url("https://github.com/octocat?tab=repositories") == "octocat"


def test_regular_repository_url_is_not_a_profile_url():
    assert parse_profile_url("https://github.com/psf/requests") is None
