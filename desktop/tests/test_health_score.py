from datetime import datetime, timezone

from utils.health_score import HealthMetrics, calculate_health_report, calculate_health_score


NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)


def test_healthy_repository_gets_maximum_score():
    metrics = HealthMetrics("2025-12-20T00:00:00Z", 12, 10, 5, True)
    assert calculate_health_score(metrics, NOW) == 100


def test_inactive_repository_without_readme_is_low_score():
    metrics = HealthMetrics("2020-01-01T00:00:00Z", 0, 0, 0, False)
    assert calculate_health_score(metrics, NOW) == 13


def test_invalid_date_does_not_count_as_activity():
    metrics = HealthMetrics("not-a-date", 1, 0, 1, True)
    assert calculate_health_score(metrics, NOW) == 41


def test_score_is_bounded():
    metrics = HealthMetrics("2025-12-31T00:00:00Z", 1000, 1, 999, True)
    assert 0 <= calculate_health_score(metrics, NOW) <= 100


def test_health_report_contains_five_categories_and_matches_total():
    metrics = HealthMetrics("2025-12-20T00:00:00Z", 4, 12, 2, True)

    report = calculate_health_report(metrics, NOW)

    assert [category.title for category in report.categories] == [
        "Активность", "Сообщество", "Работа с issues", "Релизы", "Документация",
    ]
    assert [category.maximum for category in report.categories] == [35, 20, 15, 15, 15]
    assert report.total == sum(category.points for category in report.categories)
    assert all(category.explanation for category in report.categories)
    assert all(category.recommendation for category in report.categories)
