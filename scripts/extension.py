"""Build the shared Chrome/Edge archive and the Firefox temporary add-on."""
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
for browser in ("extension", "Firefox"):
    manifest = json.loads((root / "extension/manifest.json").read_text())
    if browser == "Firefox":
        del manifest["minimum_chrome_version"]
        manifest["browser_specific_settings"] = {"gecko": {
            "id": "reposcope@reposcope-5z6p.onrender.com",
            "strict_min_version": "140.0",
            "data_collection_permissions": {"required": ["browsingActivity"]},
        }}
    with ZipFile(root / "downloads" / f"RepoScope-{browser}.zip", "w", compression=ZIP_DEFLATED) as archive:
        def add(name, data):
            archive.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
        add("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
        for folder, files in [
            ("extension", ["icon.png", "popup.html", "popup.css", "popup.mjs", "target.mjs"]),
            ("public", ["github.mjs", "brand.svg", "Manrope-LICENSE.txt",
                        "manrope-cyrillic-wght-normal.woff2", "manrope-latin-wght-normal.woff2"]),
        ]:
            for filename in files:
                add(filename, (root / folder / filename).read_bytes())
