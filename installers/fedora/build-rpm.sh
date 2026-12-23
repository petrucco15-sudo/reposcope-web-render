#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
DESKTOP_DIR="$REPO_ROOT/desktop"
LINUX_DIR="$REPO_ROOT/installers/linux"

VERSION="${VERSION:-2.1.0}"
OUT_DIR="${1:-${OUT_DIR:-$REPO_ROOT/release-assets}}"
OUTPUT_RPM="$OUT_DIR/RepoScope-Fedora-noarch.rpm"

if ! command -v rpmbuild >/dev/null 2>&1; then
  echo "Error: rpmbuild is required to build the Fedora RPM package (install rpm-build)." >&2
  exit 1
fi

if [[ ! -f "$DESKTOP_DIR/main.py" ]]; then
  echo "Error: desktop/main.py not found in $REPO_ROOT" >&2
  exit 1
fi

tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT

mkdir -p "$tmp_dir"/{BUILD,BUILDROOT,RPMS,SOURCES,SPECS,SRPMS}

src_root="$tmp_dir/stage/reposcope-${VERSION}"
mkdir -p "$src_root/desktop" "$src_root/bin" "$src_root/share"

python3 - "$DESKTOP_DIR" "$src_root/desktop" <<'PY'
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

install -m 0755 "$LINUX_DIR/reposcope" "$src_root/bin/reposcope"
install -m 0644 "$LINUX_DIR/reposcope.desktop" "$src_root/share/reposcope.desktop"
install -m 0644 "$REPO_ROOT/installers/LICENSE" "$src_root/LICENSE"

icon_128="$src_root/share/reposcope-128.png"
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

tar -C "$tmp_dir/stage" -czf "$tmp_dir/SOURCES/reposcope-${VERSION}.tar.gz" "reposcope-${VERSION}"
sed "s/^Version:.*/Version:        ${VERSION}/" "$SCRIPT_DIR/reposcope.spec" > "$tmp_dir/SPECS/reposcope.spec"

rpmbuild --define "_topdir $tmp_dir" -bb "$tmp_dir/SPECS/reposcope.spec"

built_rpm="$(find "$tmp_dir/RPMS/noarch" -maxdepth 1 -name "reposcope-${VERSION}-*.noarch.rpm" | head -n 1)"
if [[ -z "$built_rpm" || ! -f "$built_rpm" ]]; then
  echo "Error: rpmbuild did not produce expected .noarch.rpm package." >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
cp -f "$built_rpm" "$OUTPUT_RPM"
echo "Built Fedora RPM: $OUTPUT_RPM"
