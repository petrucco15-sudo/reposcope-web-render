#!/usr/bin/env bash
set -euo pipefail

# Universal native installer for RepoScope Desktop (v2.2.0)
# Supports: macOS, Arch Linux (CachyOS/Manjaro/EndeavourOS), Debian/Ubuntu (Mint/Pop!_OS), Fedora/RHEL (Nobara)

INSTALLER_VERSION="2.2.0"
DEFAULT_BASE_URL="https://github.com/petrucco15-sudo/reposcope-web-render/releases/latest/download"
BASE_URL="${REPOSCOPE_RELEASES_URL:-$DEFAULT_BASE_URL}"
DRY_RUN=0
OVERRIDE_OS=""

usage() {
  cat <<EOF
RepoScope Universal Desktop Installer (v${INSTALLER_VERSION})

Usage:
  install.sh [options]

Options:
  --dry-run        Print detected platform, download URLs, and install command without executing
  --os <platform>  Force platform: arch | debian | fedora | macos
  --url <base-url> Override GitHub Releases download base URL
  -h, --help       Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --os)
      if [[ $# -lt 2 ]]; then
        echo "Error: --os requires a value (arch|debian|fedora|macos)" >&2
        exit 2
      fi
      OVERRIDE_OS="$2"
      shift 2
      ;;
    --url)
      if [[ $# -lt 2 ]]; then
        echo "Error: --url requires a base URL" >&2
        exit 2
      fi
      BASE_URL="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: unknown option '$1'" >&2
      usage >&2
      exit 2
      ;;
  esac
done

BASE_URL="${BASE_URL%/}"

detect_platform() {
  if [[ -n "$OVERRIDE_OS" ]]; then
    case "$OVERRIDE_OS" in
      arch|debian|fedora|macos)
        echo "$OVERRIDE_OS"
        return 0
        ;;
      *)
        echo "Error: unsupported --os value '$OVERRIDE_OS' (expected: arch, debian, fedora, macos)" >&2
        exit 2
        ;;
    esac
  fi

  local kernel
  kernel="$(uname -s)"
  if [[ "$kernel" == "Darwin" ]]; then
    echo "macos"
    return 0
  fi

  if [[ "$kernel" != "Linux" ]]; then
    echo "Error: unsupported OS '$kernel'. On Windows, use installers/windows/install.ps1." >&2
    exit 1
  fi

  local id="" id_like=""
  if [[ -r /etc/os-release ]]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    id="${ID:-}"
    id_like="${ID_LIKE:-}"
  fi

  local combined
  combined=" $(printf '%s %s' "$id" "$id_like" | tr '[:upper:]' '[:lower:]') "
  case "$combined" in
    *" arch "*|*" cachyos "*|*" manjaro "*|*" endeavouros "*|*" garuda "*|*" arcolinux "*)
      echo "arch"
      return 0
      ;;
    *" debian "*|*" ubuntu "*|*" linuxmint "*|*" pop "*|*" elementary "*|*" zorin "*|*" kali "*|*" neon "*)
      echo "debian"
      return 0
      ;;
    *" fedora "*|*" rhel "*|*" rocky "*|*" almalinux "*|*" centos "*|*" nobara "*|*" bazzite "*)
      echo "fedora"
      return 0
      ;;
  esac

  # Fallback by installed package manager
  if command -v pacman >/dev/null 2>&1; then
    echo "arch"
    return 0
  elif command -v apt-get >/dev/null 2>&1; then
    echo "debian"
    return 0
  elif command -v dnf >/dev/null 2>&1; then
    echo "fedora"
    return 0
  fi

  echo "Error: could not detect supported Linux distribution (Arch, Debian/Ubuntu, Fedora)." >&2
  exit 1
}

download_file() {
  local url="$1"
  local dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 --output "$dest" "$url"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$dest" "$url"
  else
    echo "Error: neither curl nor wget is installed." >&2
    exit 1
  fi
}

compute_sha256() {
  local file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print tolower($1)}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print tolower($1)}'
  else
    echo "Error: neither sha256sum nor shasum is installed." >&2
    exit 1
  fi
}

verify_checksum() {
  local sums_file="$1"
  local target_file="$2"
  local artifact_name="$3"

  local expected actual
  expected="$(awk -v name="$artifact_name" '
    {
      sub(/\r$/, "")
      if ($1 !~ /^[0-9a-fA-F]{64}$/) next
      line = $0
      sub(/^[^[:space:]]+[[:space:]]+\*?/, "", line)
      sub(/^.*\//, "", line)
      if (line == name) {
        print tolower($1)
        exit
      }
    }
  ' "$sums_file")"

  if [[ ! "$expected" =~ ^[0-9a-f]{64}$ ]]; then
    echo "Error: checksum for '$artifact_name' not found in SHA256SUMS." >&2
    exit 1
  fi

  actual="$(compute_sha256 "$target_file")"
  if [[ "$actual" != "$expected" ]]; then
    echo "Error: SHA-256 verification failed for $artifact_name!" >&2
    echo "  Expected: $expected" >&2
    echo "  Actual  : $actual" >&2
    exit 1
  fi

  echo "SHA-256 verified: $actual"
}

run_privileged() {
  if [[ "$(id -u)" -eq 0 ]]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  elif command -v doas >/dev/null 2>&1; then
    doas "$@"
  else
    echo "Error: root privileges (sudo/doas) are required to install system packages." >&2
    exit 1
  fi
}

PLATFORM="$(detect_platform)"
case "$PLATFORM" in
  arch)
    ARTIFACT="RepoScope-Arch-any.pkg.tar.zst"
    INSTALL_DESC="sudo pacman -U --needed --noconfirm <file>"
    ;;
  debian)
    ARTIFACT="RepoScope-Debian-Ubuntu-amd64.deb"
    INSTALL_DESC="sudo apt-get update && sudo apt-get install -y ./<file>"
    ;;
  fedora)
    ARTIFACT="RepoScope-Fedora-noarch.rpm"
    INSTALL_DESC="sudo dnf install -y ./<file>"
    ;;
  macos)
    ARTIFACT="RepoScope-macOS.dmg"
    INSTALL_DESC="hdiutil attach <file> && cp -R /Volumes/RepoScope*/RepoScope.app /Applications/"
    ;;
esac

ARTIFACT_URL="$BASE_URL/$ARTIFACT"
SUMS_URL="$BASE_URL/SHA256SUMS"

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "[dry-run] Detected platform : $PLATFORM"
  echo "[dry-run] Package artifact  : $ARTIFACT"
  echo "[dry-run] Download URL      : $ARTIFACT_URL"
  echo "[dry-run] Checksums URL     : $SUMS_URL"
  echo "[dry-run] Install action    : $INSTALL_DESC"
  exit 0
fi

tmp_dir="$(mktemp -d)"
mount_point=""
cleanup() {
  if [[ -n "$mount_point" && -d "$mount_point" ]]; then
    hdiutil detach "$mount_point" -quiet 2>/dev/null || true
  fi
  rm -rf "$tmp_dir"
}
trap cleanup EXIT

pkg_path="$tmp_dir/$ARTIFACT"
sums_path="$tmp_dir/SHA256SUMS"

echo "Detected platform: $PLATFORM"
echo "Downloading $ARTIFACT..."
download_file "$ARTIFACT_URL" "$pkg_path"

echo "Downloading SHA256SUMS..."
download_file "$SUMS_URL" "$sums_path"

verify_checksum "$sums_path" "$pkg_path" "$ARTIFACT"

case "$PLATFORM" in
  arch)
    run_privileged pacman -U --needed --noconfirm "$pkg_path"
    echo "RepoScope installed. Launch from your application menu or run: reposcope"
    ;;
  debian)
    run_privileged apt-get update
    run_privileged apt-get install -y "$pkg_path"
    echo "RepoScope installed. Launch from your application menu or run: reposcope"
    ;;
  fedora)
    run_privileged dnf install -y "$pkg_path"
    echo "RepoScope installed. Launch from your application menu or run: reposcope"
    ;;
  macos)
    mount_point="$tmp_dir/mnt"
    mkdir -p "$mount_point"
    hdiutil attach "$pkg_path" -mountpoint "$mount_point" -nobrowse -quiet
    if [[ ! -d "$mount_point/RepoScope.app" ]]; then
      echo "Error: RepoScope.app not found inside mounted DMG." >&2
      exit 1
    fi
    if [[ -w /Applications ]]; then
      rm -rf /Applications/RepoScope.app
      cp -R "$mount_point/RepoScope.app" /Applications/RepoScope.app
    else
      run_privileged rm -rf /Applications/RepoScope.app
      run_privileged cp -R "$mount_point/RepoScope.app" /Applications/RepoScope.app
    fi
    echo "RepoScope installed to /Applications/RepoScope.app."
    ;;
esac
