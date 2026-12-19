from ui.main_window import MainWindow


def test_github_text_is_escaped_for_html():
    value = '<b title="unsafe">Repository & issue</b>'

    assert MainWindow._html(value) == (
        "&lt;b title=&quot;unsafe&quot;&gt;Repository &amp; issue&lt;/b&gt;"
    )


def test_readme_is_rendered_as_safe_github_markdown():
    from PySide6.QtWidgets import QApplication

    app = QApplication.instance() or QApplication([])
    window = MainWindow()
    window._render_readme(
        "# Markdown title\n\n- First item\n\n"
        "[GitHub](https://github.com)\n\n<h1>Raw HTML</h1>"
    )
    rendered = window.readme.document().toHtml()

    assert "<h1" in rendered
    assert "<li" in rendered
    assert 'href="https://github.com"' in rendered
    assert rendered.count("<h1") == 1
    assert "&lt;h1&gt;Raw HTML&lt;/h1&gt;" in rendered
    window.close()


def test_github_details_block_becomes_a_readable_markdown_section():
    from PySide6.QtWidgets import QApplication

    app = QApplication.instance() or QApplication([])
    window = MainWindow()
    window._render_readme(
        "<details>\n<summary>Agent quick links</summary>\n\n"
        "- [First](https://example.com/first)\n"
        "- Second\n\n</details>"
    )
    plain_text = window.readme.document().toPlainText()
    rendered = window.readme.document().toHtml()

    assert "<details>" not in plain_text
    assert "<summary>" not in plain_text
    assert "Agent quick links" in plain_text
    assert "First" in plain_text
    assert "Second" in plain_text
    assert "<h3" in rendered
    assert 'href="https://example.com/first"' in rendered
    window.close()


def test_github_links_are_opened_in_the_system_browser():
    from unittest.mock import patch

    from PySide6.QtCore import QUrl
    from PySide6.QtWidgets import QApplication

    app = QApplication.instance() or QApplication([])
    window = MainWindow()
    url = QUrl("https://github.com/owner/repo/issues/1")

    with patch("ui.main_window.QDesktopServices.openUrl", return_value=True) as open_url:
        window._open_github_link(url)

    open_url.assert_called_once_with(url)
    window.close()
