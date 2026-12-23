#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
DESKTOP_DIR="$REPO_ROOT/desktop"
LINUX_DIR="$REPO_ROOT/installers/linux"

VERSION="${VERSION:-2.1.0}"
OUT_DIR="${1:-${OUT_DIR:-$REPO_ROOT/release-assets}}"
OUTPUT_DEB="$OUT_DIR/RepoScope-Debian-Ubuntu-amd64.deb"

if [[ ! -f "$DESKTOP_DIR/main.py" ]]; then
  echo "Error: desktop/main.py not found in $REPO_ROOT" >&2
  exit 1
fi

tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT

stage="$tmp_dir/pkg"
mkdir -p \
  "$stage/DEBIAN" \
  "$stage/usr/bin" \
  "$stage/usr/share/reposcope" \
  "$stage/usr/share/applications" \
  "$stage/usr/share/icons/hicolor/scalable/apps" \
  "$stage/usr/share/icons/hicolor/128x128/apps" \
  "$stage/usr/share/doc/reposcope"

# Copy clean desktop application source (without tests or caches)
python3 - "$DESKTOP_DIR" "$stage/usr/share/reposcope" <<'PY'
import shutil
import sys
from pathlib import Path

src = Path(sys.argv[1])
dst = Path(sys.argv[2])
ignore_names = {
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".venv",
    "venv",
    ".DS_Store",
    ".env",
    "tests",
    "pytest.ini",
}

def _ignore(_dir, names):
    return [
        n
        for n in names
        if n in ignore_names
        or n.endswith((".pyc", ".pyo"))
        or n.startswith(".env.")
    ]

shutil.copytree(src, dst, dirs_exist_ok=True, ignore=_ignore)
for required in ("main.py", "requirements.txt", "models", "services", "ui", "utils", "assets"):
    if not (dst / required).exists():
        raise SystemExit(f"Error: missing required desktop item: {required}")
for path in dst.rglob("*"):
    if path.is_file():
        path.chmod(0o644)
    elif path.is_dir():
        path.chmod(0o755)
PY

# Install executable launcher, desktop entry, icons, and copyright
install -m 0755 "$LINUX_DIR/reposcope" "$stage/usr/bin/reposcope"
install -m 0644 "$LINUX_DIR/reposcope.desktop" "$stage/usr/share/applications/reposcope.desktop"
install -m 0644 "$DESKTOP_DIR/assets/github-repository-analyzer-logo.svg" \
  "$stage/usr/share/icons/hicolor/scalable/apps/reposcope.svg"
install -m 0644 "$REPO_ROOT/installers/LICENSE" "$stage/usr/share/doc/reposcope/copyright"

# Render crisp 128x128 PNG icon for desktop environments
icon_128="$stage/usr/share/icons/hicolor/128x128/apps/reposcope.png"
if command -v rsvg-convert >/dev/null 2>&1; then
  rsvg-convert -w 128 -h 128 "$DESKTOP_DIR/assets/github-repository-analyzer-logo.svg" -o "$icon_128"
elif python3 -c "import PIL" >/dev/null 2>&1; then
  python3 - "$DESKTOP_DIR/assets/github-repository-analyzer-logo.png" "$icon_128" <<'PY'
import sys
from PIL import Image

with Image.open(sys.argv[1]) as img:
    img.resize((128, 128), Image.Resampling.LANCZOS).save(sys.argv[2], format="PNG", optimize=True)
PY
else
  cp "$DESKTOP_DIR/assets/github-repository-analyzer-logo.png" "$icon_128"
fi
chmod 0644 "$icon_128"

# Calculate Installed-Size in KiB
installed_size="$(du -sk "$stage/usr" | awk '{print $1}')"

cat > "$stage/DEBIAN/control" <<EOF
Package: reposcope
Version: ${VERSION}
Section: devel
Priority: optional
Architecture: amd64
Maintainer: RepoScope <reposcope@users.noreply.github.com>
Homepage: https://github.com/petrucco15-sudo/reposcope-web-render
Installed-Size: ${installed_size}
Depends: python3 (>= 3.10), python3-pyside6.qtwidgets, python3-pyside6.qtgui, python3-pyside6.qtcore, python3-requests, python3-dotenv
Recommends: hicolor-icon-theme, python3-pyside6.qtsvg
Description: GitHub Repository Analyzer (Health Score, activity, quality)
 Local desktop application built with Python and PySide6 for analyzing
 GitHub repositories: Health Score (0-100), commit activity, contributors,
 open issues and pull requests, releases, project quality signals, and
 GitHub-flavored README rendering.
EOF
chmod 0644 "$stage/DEBIAN/control"

cat > "$stage/DEBIAN/postinst" <<'EOF'
#!/bin/sh
set -e

if [ "$1" = "configure" ]; then
    if command -v update-desktop-database >/dev/null 2>&1; then
        update-desktop-database -q /usr/share/applications || true
    fi
    if command -v gtk-update-icon-cache >/dev/null 2>&1; then
        gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
    fi
fi

exit 0
EOF
chmod 0755 "$stage/DEBIAN/postinst"

cat > "$stage/DEBIAN/prerm" <<'EOF'
#!/bin/sh
set -e

if [ "$1" = "remove" ] || [ "$1" = "purge" ]; then
    find /usr/share/reposcope -type d -name "__pycache__" -exec rm -rf {} + 2>/dev/null || true
fi

exit 0
EOF
chmod 0755 "$stage/DEBIAN/prerm"

cat > "$stage/DEBIAN/postrm" <<'EOF'
#!/bin/sh
set -e

if [ "$1" = "remove" ] || [ "$1" = "purge" ]; then
    if command -v update-desktop-database >/dev/null 2>&1; then
        update-desktop-database -q /usr/share/applications || true
    fi
    if command -v gtk-update-icon-cache >/dev/null 2>&1; then
        gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
    fi
fi

exit 0
EOF
chmod 0755 "$stage/DEBIAN/postrm"

# Generate standard DEBIAN/md5sums
(
  cd "$stage"
  find usr -type f -print0 | LC_ALL=C sort -z | xargs -0 md5sum > "$stage/DEBIAN/md5sums"
)
chmod 0644 "$stage/DEBIAN/md5sums"

mkdir -p "$OUT_DIR"

if command -v dpkg-deb >/dev/null 2>&1; then
  dpkg-deb -Zgzip --root-owner-group --build "$stage" "$OUTPUT_DEB"
  python3 "$SCRIPT_DIR/build_deb.py" --verify "$OUTPUT_DEB"
else
  echo "dpkg-deb not found; using pure-Python .deb builder..."
  python3 "$SCRIPT_DIR/build_deb.py" "$stage" "$OUTPUT_DEB"
fi

echo "Built Debian package: $OUTPUT_DEB"
