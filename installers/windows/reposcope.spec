# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller specification for the Windows RepoScope desktop application."""
from pathlib import Path

ROOT_DIR = Path(SPECPATH).resolve().parents[1]
DESKTOP_DIR = ROOT_DIR / "desktop"
ASSETS_DIR = DESKTOP_DIR / "assets"

datas = [
    (str(ASSETS_DIR / "github-repository-analyzer-logo.ico"), "assets"),
    (str(ASSETS_DIR / "github-repository-analyzer-logo.png"), "assets"),
    (str(ASSETS_DIR / "github-repository-analyzer-logo.svg"), "assets"),
]

a = Analysis(
    [str(DESKTOP_DIR / "main.py")],
    pathex=[str(DESKTOP_DIR)],
    binaries=[],
    datas=datas,
    hiddenimports=[],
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
