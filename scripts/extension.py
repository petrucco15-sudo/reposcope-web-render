"""Reproducible, dependency-free unpacked MV3 package."""
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
root = Path(__file__).resolve().parents[1]
with ZipFile(root / 'downloads' / 'RepoScope-extension.zip','w') as archive:
    for folder,files in [('extension',['manifest.json','popup.html','popup.css','popup.mjs','target.mjs']),
                         ('public',['github.mjs','icon.png','mark.svg'])]:
        for filename in files:
            archive.writestr(ZipInfo(filename), (root/folder/filename).read_bytes(), compress_type=ZIP_DEFLATED)
