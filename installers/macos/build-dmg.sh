#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
DESKTOP_DIR="$REPO_ROOT/desktop"

VERSION="${VERSION:-2.1.0}"
OUT_DIR="${1:-${OUT_DIR:-$REPO_ROOT/release-assets}}"
OUTPUT_DMG="$OUT_DIR/RepoScope-macOS.dmg"
PYTHON_BIN="${PYTHON_BIN:-python3}"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Error: build-dmg.sh must be run on macOS (Darwin)." >&2
  exit 1
fi

if [[ ! -f "$DESKTOP_DIR/main.py" ]]; then
  echo "Error: desktop/main.py not found in $REPO_ROOT" >&2
  exit 1
fi

tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT

# Build .icns icon from PNG via sips + iconutil
iconset_dir="$tmp_dir/RepoScope.iconset"
icns_path="$tmp_dir/RepoScope.icns"
src_png="$DESKTOP_DIR/assets/github-repository-analyzer-logo.png"
mkdir -p "$iconset_dir"

for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$src_png" --out "$iconset_dir/icon_${size}x${size}.png" >/dev/null
  size2x=$((size * 2))
  sips -z "$size2x" "$size2x" "$src_png" --out "$iconset_dir/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$iconset_dir" -o "$icns_path"

# Collect all assets, metadata files, and local desktop package modules
add_data_args=()
for asset in "$DESKTOP_DIR/assets"/*; do
  if [[ -f "$asset" ]]; then
    add_data_args+=(--add-data "${asset}:assets")
  fi
done
add_data_args+=(--add-data "$REPO_ROOT/installers/LICENSE:.")
add_data_args+=(--add-data "$DESKTOP_DIR/requirements.txt:.")

hidden_import_args=()
while IFS= read -r mod; do
  [[ -n "$mod" ]] && hidden_import_args+=(--hidden-import "$mod")
done < <("$PYTHON_BIN" - "$DESKTOP_DIR" <<'PY'
import sys
from pathlib import Path

desktop_dir = Path(sys.argv[1])
seen = set()
for pkg_name in ("models", "services", "ui", "utils"):
    pkg_dir = desktop_dir / pkg_name
    if not pkg_dir.is_dir():
        continue
    if pkg_name not in seen:
        seen.add(pkg_name)
        print(pkg_name)
    for py_file in sorted(pkg_dir.rglob("*.py")):
        rel = py_file.relative_to(desktop_dir).with_suffix("")
        parts = list(rel.parts)
        if parts[-1] == "__init__":
            parts = parts[:-1]
        if parts:
            mod = ".".join(parts)
            if mod not in seen:
                seen.add(mod)
                print(mod)
PY
)

# Build RepoScope.app bundle via PyInstaller
"$PYTHON_BIN" -m PyInstaller \
  --noconfirm \
  --clean \
  --windowed \
  --onedir \
  --name RepoScope \
  --icon "$icns_path" \
  --osx-bundle-identifier "com.reposcope.desktop" \
  --paths "$DESKTOP_DIR" \
  "${add_data_args[@]}" \
  "${hidden_import_args[@]}" \
  --distpath "$tmp_dir/dist" \
  --workpath "$tmp_dir/work" \
  --specpath "$tmp_dir/spec" \
  --exclude-module pytest \
  --exclude-module tkinter \
  "$DESKTOP_DIR/main.py"

app_bundle="$tmp_dir/dist/RepoScope.app"
if [[ ! -d "$app_bundle" ]]; then
  echo "Error: PyInstaller did not produce RepoScope.app" >&2
  exit 1
fi

# Install curated Info.plist (with resolved VERSION) and icon
"$PYTHON_BIN" - "$SCRIPT_DIR/Info.plist" "$app_bundle/Contents/Info.plist" "$VERSION" <<'PY'
import plistlib
import sys
from pathlib import Path

src, dst, version = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
with src.open("rb") as fh:
    data = plistlib.load(fh)
data["CFBundleShortVersionString"] = version
data["CFBundleVersion"] = version
with dst.open("wb") as fh:
    plistlib.dump(data, fh)
PY
cp -f "$icns_path" "$app_bundle/Contents/Resources/RepoScope.icns"

# Ad-hoc code signature for clean local launch on Apple Silicon
if command -v codesign >/dev/null 2>&1; then
  codesign --force --deep --sign - "$app_bundle"
fi

# Run headless smoke test on the packaged macOS binary before creating DMG
QT_QPA_PLATFORM=offscreen "$app_bundle/Contents/MacOS/RepoScope" --smoke-test

# Stage drag-to-Applications DMG folder
dmg_stage="$tmp_dir/dmg-stage"
mkdir -p "$dmg_stage"
cp -R "$app_bundle" "$dmg_stage/RepoScope.app"
cp -f "$REPO_ROOT/installers/LICENSE" "$dmg_stage/LICENSE.txt"
ln -s /Applications "$dmg_stage/Applications"
cat > "$dmg_stage/README.txt" <<EOF
RepoScope ${VERSION}
====================

Перетащите RepoScope.app в папку Applications.
Drag RepoScope.app into the Applications folder to install.

Note: If macOS Gatekeeper warns about an unsigned app, right-click
RepoScope.app in Applications and choose "Open" once.
EOF

mkdir -p "$OUT_DIR"
rm -f "$OUTPUT_DMG"

hdiutil create \
  -volname "RepoScope ${VERSION}" \
  -srcfolder "$dmg_stage" \
  -ov \
  -format UDZO \
  "$OUTPUT_DMG"

echo "Built macOS disk image: $OUTPUT_DMG"
