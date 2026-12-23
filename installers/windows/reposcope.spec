# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller specification for the Windows RepoScope desktop application."""
from pathlib import Path

ROOT_DIR = Path(SPECPATH).resolve().parents[1]
DESKTOP_DIR = ROOT_DIR / "desktop"
ASSETS_DIR = DESKTOP_DIR / "assets"

datas = [
    (str(asset), "assets")
    for asset in sorted(ASSETS_DIR.iterdir())
    if asset.is_file()
]
datas.extend([
    (str(ROOT_DIR / "installers" / "LICENSE"), "."),
    (str(DESKTOP_DIR / "requirements.txt"), "."),
])

hiddenimports = []
for pkg_name in ("models", "services", "ui", "utils"):
    pkg_dir = DESKTOP_DIR / pkg_name
    if pkg_dir.is_dir():
        hiddenimports.append(pkg_name)
        for py_file in sorted(pkg_dir.rglob("*.py")):
            rel = py_file.relative_to(DESKTOP_DIR).with_suffix("")
            parts = list(rel.parts)
            if parts[-1] == "__init__":
                parts = parts[:-1]
            if parts:
                mod = ".".join(parts)
                if mod not in hiddenimports:
                    hiddenimports.append(mod)

a = Analysis(
    [str(DESKTOP_DIR / "main.py")],
    pathex=[str(DESKTOP_DIR)],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["pytest", "tkinter", "unittest"],
    noarchive=False,
    optimize=0,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="RepoScope",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=str(ASSETS_DIR / "github-repository-analyzer-logo.ico"),
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="RepoScope",
)
