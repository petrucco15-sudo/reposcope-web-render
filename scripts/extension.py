"""Build deterministic store archives for Chrome/Edge, Firefox AMO, and Opera Add-ons."""
from __future__ import annotations

import copy
import json
import re
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
ZIP_DATE_TIME = (2026, 1, 1, 0, 0, 0)

EXTENSION_FILES = [
    "icon-16.png",
    "icon-32.png",
    "icon-48.png",
    "icon-64.png",
    "icon.png",
    "popup.css",
    "popup.html",
    "popup.mjs",
    "target.mjs",
]

PUBLIC_FILES = [
    "Manrope-LICENSE.txt",
    "brand.svg",
    "github.mjs",
    "manrope-cyrillic-wght-normal.woff2",
    "manrope-latin-wght-normal.woff2",
]

FIREFOX_GECKO_SETTINGS = {
    "id": "reposcope@reposcope-5z6p.onrender.com",
    "strict_min_version": "140.0",
    "data_collection_permissions": {
        "required": ["browsingActivity"],
    },
}

REQUIRED_ICON_SIZES = ("16", "32", "48", "64", "128")


def load_base_manifest(root: Path) -> tuple[dict, str]:
    manifest_path = root / "extension" / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    version = manifest.get("version")
    if not isinstance(version, str) or not re.fullmatch(r"\d+(?:\.\d+){1,3}", version):
        raise ValueError(f"Invalid manifest version: {version!r}")
    return manifest, version


def make_manifest(base_manifest: dict, target: str) -> dict:
    manifest = copy.deepcopy(base_manifest)
    if target == "chrome":
        manifest.pop("browser_specific_settings", None)
    elif target == "firefox":
        manifest.pop("minimum_chrome_version", None)
        manifest["browser_specific_settings"] = {"gecko": copy.deepcopy(FIREFOX_GECKO_SETTINGS)}
    elif target == "opera":
        manifest.pop("minimum_chrome_version", None)
        manifest.pop("browser_specific_settings", None)
    else:
        raise ValueError(f"Unknown build target: {target}")
    return manifest


def write_deterministic_zip(output_path: Path, entries: list[tuple[str, bytes]]) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(output_path, "w", compression=ZIP_DEFLATED, compresslevel=9) as archive:
        for arcname, payload in entries:
            info = ZipInfo(filename=arcname, date_time=ZIP_DATE_TIME)
            info.compress_type = ZIP_DEFLATED
            info.create_system = 3  # Unix
            info.external_attr = 0o644 << 16
            archive.writestr(info, payload, compress_type=ZIP_DEFLATED, compresslevel=9)


def build_readme_build(version: str) -> str:
    return (
        f"RepoScope {version} — Reproducible Firefox Add-on Build Instructions\n"
        "====================================================================\n\n"
        "Requirements:\n"
        "- Python 3.10+ (standard library only; no external packages, npm, bundlers, or network access).\n\n"
        "How to reproduce the submitted package:\n"
        "1. Extract this source archive into an empty directory.\n"
        "2. From the extracted directory containing this README-BUILD.txt, run:\n\n"
        "   python3 scripts/extension.py\n\n"
        "3. The reproducible Firefox package is written to:\n\n"
        "   downloads/RepoScope-Firefox.zip\n\n"
        "   (The script also produces the Chromium package downloads/RepoScope-extension.zip,\n"
        "    the Opera package stores/RepoScope-Opera.zip, and this source archive.\n"
        "    For AMO review, compare downloads/RepoScope-Firefox.zip against the submitted XPI/ZIP.)\n\n"
        "What the build script does:\n"
        "- Reads extension/manifest.json, removes Chromium-only minimum_chrome_version, and adds\n"
        "  browser_specific_settings.gecko (id, strict_min_version 140.0, data_collection_permissions).\n"
        "- Copies all JavaScript modules (extension/popup.mjs, extension/target.mjs, public/github.mjs),\n"
        "  HTML, CSS, SVG, PNG icons, and bundled Manrope fonts + license unchanged.\n"
        "- No transpilation, minification, code generation, or remote code loading is performed.\n"
        "- Uses fixed ZIP metadata timestamps and permissions so outputs are byte-for-byte deterministic.\n\n"
        "Optional icon regeneration (not required for the build):\n"
        "All PNG icons in extension/ were rendered from public/brand.svg using librsvg:\n"
        "  for s in 16 32 48 64; do rsvg-convert -w $s -h $s public/brand.svg > extension/icon-$s.png; done\n"
        "  rsvg-convert -w 128 -h 128 public/brand.svg > extension/icon.png\n"
    )


def validate_zip_hygiene(archive: ZipFile, archive_path: Path, expected_names: set[str]) -> None:
    bad_member = archive.testzip()
    if bad_member is not None:
        raise RuntimeError(f"{archive_path.name}: corrupted ZIP entry {bad_member}")

    names = archive.namelist()
    if len(names) != len(set(names)):
        raise RuntimeError(f"{archive_path.name}: duplicate entries found")

    for name in names:
        if name.startswith("/") or "\\" in name:
            raise RuntimeError(f"{archive_path.name}: invalid path {name!r}")
        parts = Path(name).parts
        if any(part in ("", ".", "..", "__MACOSX") or part.startswith(".") for part in parts):
            raise RuntimeError(f"{archive_path.name}: unexpected hidden/unsafe entry {name!r}")
        if archive.getinfo(name).file_size == 0:
            raise RuntimeError(f"{archive_path.name}: empty file entry {name!r}")

    actual_names = set(names)
    missing = expected_names - actual_names
    extra = actual_names - expected_names
    if missing or extra:
        raise RuntimeError(
            f"{archive_path.name}: archive file mismatch (missing={sorted(missing)}, extra={sorted(extra)})"
        )


def validate_extension_archive(
    archive_path: Path, target: str, expected_version: str, expected_names: set[str]
) -> None:
    with ZipFile(archive_path, "r") as archive:
        validate_zip_hygiene(archive, archive_path, expected_names)
        manifest = json.loads(archive.read("manifest.json").decode("utf-8"))

        if manifest.get("manifest_version") != 3:
            raise RuntimeError(f"{archive_path.name}: expected manifest_version 3")
        if manifest.get("version") != expected_version:
            raise RuntimeError(
                f"{archive_path.name}: version mismatch ({manifest.get('version')!r} != {expected_version!r})"
            )
        if manifest.get("permissions") != ["activeTab", "storage"]:
            raise RuntimeError(f"{archive_path.name}: unexpected permissions {manifest.get('permissions')!r}")
        if manifest.get("host_permissions") != [
            "https://api.github.com/*",
            "https://reposcope-5z6p.onrender.com/*",
        ]:
            raise RuntimeError(
                f"{archive_path.name}: unexpected host_permissions {manifest.get('host_permissions')!r}"
            )

        csp = manifest.get("content_security_policy", {}).get("extension_pages", "")
        for required_directive in (
            "default-src 'self'",
            "script-src 'self'",
            "connect-src https://api.github.com https://reposcope-5z6p.onrender.com",
            "object-src 'none'",
        ):
            if required_directive not in csp:
                raise RuntimeError(f"{archive_path.name}: CSP missing {required_directive!r}")
        for forbidden in ("unsafe-inline", "unsafe-eval", "http://"):
            if forbidden in csp:
                raise RuntimeError(f"{archive_path.name}: CSP contains forbidden token {forbidden!r}")

        icons = manifest.get("icons", {})
        for size in REQUIRED_ICON_SIZES:
            icon_file = icons.get(size)
            if not icon_file or icon_file not in expected_names:
                raise RuntimeError(f"{archive_path.name}: missing icon for size {size}")

        action = manifest.get("action", {})
        popup_file = action.get("default_popup")
        if not popup_file or popup_file not in expected_names:
            raise RuntimeError(f"{archive_path.name}: missing default_popup {popup_file!r}")
        for size, icon_file in action.get("default_icon", {}).items():
            if icon_file not in expected_names:
                raise RuntimeError(f"{archive_path.name}: missing action.default_icon[{size}]={icon_file!r}")

        if target == "chrome":
            if "minimum_chrome_version" not in manifest:
                raise RuntimeError(f"{archive_path.name}: Chrome manifest missing minimum_chrome_version")
            if "browser_specific_settings" in manifest:
                raise RuntimeError(f"{archive_path.name}: Chrome manifest must not include browser_specific_settings")
        elif target == "firefox":
            if "minimum_chrome_version" in manifest:
                raise RuntimeError(f"{archive_path.name}: Firefox manifest must not include minimum_chrome_version")
            gecko = manifest.get("browser_specific_settings", {}).get("gecko", {})
            if not gecko.get("id") or not gecko.get("strict_min_version"):
                raise RuntimeError(f"{archive_path.name}: Firefox manifest missing gecko id/strict_min_version")
            if gecko.get("data_collection_permissions") != {"required": ["browsingActivity"]}:
                raise RuntimeError(f"{archive_path.name}: Firefox manifest missing data_collection_permissions")
        elif target == "opera":
            if "minimum_chrome_version" in manifest:
                raise RuntimeError(f"{archive_path.name}: Opera manifest must not include minimum_chrome_version")
            if "browser_specific_settings" in manifest:
                raise RuntimeError(f"{archive_path.name}: Opera manifest must not include browser_specific_settings")


def validate_source_archive(archive_path: Path, expected_version: str, expected_names: set[str]) -> None:
    with ZipFile(archive_path, "r") as archive:
        validate_zip_hygiene(archive, archive_path, expected_names)
        manifest = json.loads(archive.read("extension/manifest.json").decode("utf-8"))
        if manifest.get("version") != expected_version:
            raise RuntimeError(
                f"{archive_path.name}: source manifest version mismatch "
                f"({manifest.get('version')!r} != {expected_version!r})"
            )
        readme = archive.read("README-BUILD.txt").decode("utf-8")
        if "python3 scripts/extension.py" not in readme or expected_version not in readme:
            raise RuntimeError(f"{archive_path.name}: README-BUILD.txt missing build instructions or version")


def build_all(root: Path = ROOT) -> list[Path]:
    base_manifest, version = load_base_manifest(root)
    shared_entries: list[tuple[str, bytes]] = []
    for filename in EXTENSION_FILES:
        shared_entries.append((filename, (root / "extension" / filename).read_bytes()))
    for filename in PUBLIC_FILES:
        shared_entries.append((filename, (root / "public" / filename).read_bytes()))

    targets = [
        ("chrome", root / "downloads" / "RepoScope-extension.zip"),
        ("firefox", root / "downloads" / "RepoScope-Firefox.zip"),
        ("opera", root / "stores" / "RepoScope-Opera.zip"),
    ]

    built: list[Path] = []
    expected_ext_names = {"manifest.json", *(name for name, _ in shared_entries)}
    for target, output_path in targets:
        manifest_bytes = (json.dumps(make_manifest(base_manifest, target), ensure_ascii=False, indent=2) + "\n").encode(
            "utf-8"
        )
        entries = [("manifest.json", manifest_bytes), *shared_entries]
        write_deterministic_zip(output_path, entries)
        validate_extension_archive(output_path, target, version, expected_ext_names)
        built.append(output_path)

    source_archive_path = root / "stores" / f"RepoScope-Firefox-source-{version}.zip"
    source_entries: list[tuple[str, bytes]] = [
        ("README-BUILD.txt", build_readme_build(version).encode("utf-8")),
        ("extension/manifest.json", (root / "extension" / "manifest.json").read_bytes()),
        *((f"extension/{filename}", (root / "extension" / filename).read_bytes()) for filename in EXTENSION_FILES),
        *((f"public/{filename}", (root / "public" / filename).read_bytes()) for filename in PUBLIC_FILES),
        ("scripts/extension.py", (root / "scripts" / "extension.py").read_bytes()),
    ]
    write_deterministic_zip(source_archive_path, source_entries)
    validate_source_archive(source_archive_path, version, {name for name, _ in source_entries})
    built.append(source_archive_path)

    for path in built:
        rel = path.relative_to(root)
        print(f"OK — {rel} ({path.stat().st_size} bytes, v{version})")
    return built


if __name__ == "__main__":
    build_all()
