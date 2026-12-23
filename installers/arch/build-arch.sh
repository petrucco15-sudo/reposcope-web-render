#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
DESKTOP_DIR="$REPO_ROOT/desktop"
LINUX_DIR="$REPO_ROOT/installers/linux"

VERSION="${VERSION:-2.1.0}"
OUT_DIR="${1:-${OUT_DIR:-$REPO_ROOT/release-assets}}"
OUTPUT_PKG="$OUT_DIR/RepoScope-Arch-any.pkg.tar.zst"

if ! command -v makepkg >/dev/null 2>&1; then
  echo "Error: makepkg is required to build the Arch Linux package." >&2
  exit 1
fi

if [[ ! -f "$DESKTOP_DIR/main.py" ]]; then
  echo "Error: desktop/main.py not found in $REPO_ROOT" >&2
  exit 1
fi

tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT

src_root="$tmp_dir/reposcope-${VERSION}"
mkdir -p "$src_root/desktop" "$src_root/bin" "$src_root/share" "$tmp_dir/out"

# Copy clean desktop app source (excluding tests and caches)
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

tarball="$tmp_dir/reposcope-${VERSION}.tar.gz"
tar -C "$tmp_dir" -czf "$tarball" "reposcope-${VERSION}"
tar_sha256="$(sha256sum "$tarball" | awk '{print $1}')"

# Prepare isolated PKGBUILD copy with exact version and tarball checksum
sed -e "s/^pkgver=.*/pkgver=${VERSION}/" \
    -e "s/^sha256sums=.*/sha256sums=('${tar_sha256}')/" \
    "$SCRIPT_DIR/PKGBUILD" > "$tmp_dir/PKGBUILD"

(
  cd "$tmp_dir"
  PKGDEST="$tmp_dir/out" \
  SRCDEST="$tmp_dir" \
  BUILDDIR="$tmp_dir/build" \
  PKGEXT='.pkg.tar.zst' \
  makepkg -f --noconfirm --nodeps --clean
)

built_pkg="$(find "$tmp_dir/out" -maxdepth 1 -name "reposcope-${VERSION}-*-any.pkg.tar.zst" | head -n 1)"
if [[ -z "$built_pkg" || ! -f "$built_pkg" ]]; then
  echo "Error: makepkg did not produce expected .pkg.tar.zst package." >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
cp -f "$built_pkg" "$OUTPUT_PKG"
echo "Built Arch package: $OUTPUT_PKG"
