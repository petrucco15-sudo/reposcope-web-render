%global debug_package %{nil}

Name:           reposcope
Version:        2.2.0
Release:        1%{?dist}
Summary:        GitHub Repository Analyzer desktop application

License:        MIT
URL:            https://github.com/petrucco15-sudo/reposcope-web-render
Source0:        %{name}-%{version}.tar.gz

BuildArch:      noarch

Requires:       python3 >= 3.10
Requires:       python3-pyside6
Requires:       python3-requests
Requires:       python3-dotenv
Requires:       hicolor-icon-theme

%description
RepoScope is a local desktop application built with Python and PySide6 for
analyzing GitHub repositories: Repository Health Score (0-100), commit
activity, contributors, open issues and pull requests, releases, project
quality checks, and GitHub-flavored Markdown README rendering.

%prep
%autosetup -n %{name}-%{version}

%build
# Pure Python application; no compiled native extensions required.

%install
install -d %{buildroot}%{_datadir}/%{name}
cp -a desktop/. %{buildroot}%{_datadir}/%{name}/

install -Dm755 bin/reposcope %{buildroot}%{_bindir}/reposcope
install -Dm644 share/reposcope.desktop \
    %{buildroot}%{_datadir}/applications/reposcope.desktop
install -Dm644 desktop/assets/github-repository-analyzer-logo.svg \
    %{buildroot}%{_datadir}/icons/hicolor/scalable/apps/reposcope.svg
install -Dm644 share/reposcope-128.png \
    %{buildroot}%{_datadir}/icons/hicolor/128x128/apps/reposcope.png

%post
if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database -q %{_datadir}/applications || :
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -q -t -f %{_datadir}/icons/hicolor || :
fi

%postun
if [ "$1" -eq 0 ]; then
    find %{_datadir}/%{name} -type d -name "__pycache__" -exec rm -rf {} + 2>/dev/null || :
fi
if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database -q %{_datadir}/applications || :
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -q -t -f %{_datadir}/icons/hicolor || :
fi

%files
%license LICENSE
%{_bindir}/reposcope
%{_datadir}/%{name}/
%{_datadir}/applications/reposcope.desktop
%{_datadir}/icons/hicolor/scalable/apps/reposcope.svg
%{_datadir}/icons/hicolor/128x128/apps/reposcope.png

%changelog
* Thu Dec 24 2026 RepoScope <reposcope@users.noreply.github.com> - 2.2.0-1
- Update RepoScope desktop release to 2.2.0 (cross-surface GitHub login sync, auto-updater, bilingual RU/EN, web-3 parity).

* Wed Dec 23 2026 RepoScope <reposcope@users.noreply.github.com> - 2.1.0-1
- Update RepoScope desktop release to 2.1.0 and clean bytecode on uninstall.

* Sat Dec 19 2026 RepoScope <reposcope@users.noreply.github.com> - 2.0.0-1
- Initial native Fedora RPM release of RepoScope 2.0.0.
