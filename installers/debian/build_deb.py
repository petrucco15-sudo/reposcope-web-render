#!/usr/bin/env python3
"""Pure-Python standards-compliant Debian (.deb) package builder and verifier.

Used automatically by build-deb.sh when `dpkg-deb` is not installed (e.g. on Arch Linux).
Also provides `--verify` to validate the `ar`, `control.tar.gz`, and `data.tar.gz` structure
of any `.deb` archive.
"""
from __future__ import annotations

import argparse
import gzip
import io
import os
from pathlib import Path
import stat
import sys
import tarfile

AR_MAGIC = b"!<arch>\n"
DEFAULT_MTIME = 1767225600  # 2026-01-01T00:00:00Z


def _build_tar_gz(root: Path, *, exclude_top: set[str] | None = None, mtime: int = DEFAULT_MTIME) -> bytes:
    exclude_top = exclude_top or set()
    raw = io.BytesIO()
    with gzip.GzipFile(fileobj=raw, mode="wb", compresslevel=9, mtime=mtime) as gz:
        with tarfile.open(fileobj=gz, mode="w", format=tarfile.GNU_FORMAT) as tf:
            root_info = tarfile.TarInfo("./")
            root_info.type = tarfile.DIRTYPE
            root_info.mode = 0o755
            root_info.uid = 0
            root_info.gid = 0
            root_info.uname = "root"
            root_info.gname = "root"
            root_info.mtime = mtime
            tf.addfile(root_info)

            entries: list[Path] = []
            for current_root, dirs, files in os.walk(root):
                cur_path = Path(current_root)
                rel_cur = cur_path.relative_to(root)
                if rel_cur == Path("."):
                    dirs[:] = sorted(d for d in dirs if d not in exclude_top)
                else:
                    dirs.sort()
                files.sort()
                for d in dirs:
                    entries.append(cur_path / d)
                for f in files:
                    entries.append(cur_path / f)

            for path in sorted(entries, key=lambda p: p.relative_to(root).as_posix()):
                rel = path.relative_to(root).as_posix()
                st = path.lstat()
                arcname = f"./{rel}"
                if stat.S_ISDIR(st.st_mode):
                    info = tarfile.TarInfo(f"{arcname}/")
                    info.type = tarfile.DIRTYPE
                    info.mode = 0o755
                    info.uid = 0
                    info.gid = 0
                    info.uname = "root"
                    info.gname = "root"
                    info.mtime = mtime
                    tf.addfile(info)
                elif stat.S_ISLNK(st.st_mode):
                    info = tarfile.TarInfo(arcname)
                    info.type = tarfile.SYMTYPE
                    info.linkname = os.readlink(path)
                    info.mode = 0o777
                    info.uid = 0
                    info.gid = 0
                    info.uname = "root"
                    info.gname = "root"
                    info.mtime = mtime
                    tf.addfile(info)
                elif stat.S_ISREG(st.st_mode):
                    data = path.read_bytes()
                    info = tarfile.TarInfo(arcname)
                    info.type = tarfile.REGTYPE
                    info.size = len(data)
                    info.mode = 0o755 if (st.st_mode & 0o111) else 0o644
                    info.uid = 0
                    info.gid = 0
                    info.uname = "root"
                    info.gname = "root"
                    info.mtime = mtime
                    tf.addfile(info, io.BytesIO(data))
                else:
                    raise ValueError(f"Unsupported file type in staging tree: {path}")
    return raw.getvalue()


def _ar_entry(name: str, payload: bytes, mtime: int = DEFAULT_MTIME) -> bytes:
    if len(name) > 16:
        raise ValueError(f"ar member name too long: {name!r}")
    header = (
        f"{name:<16}"
        f"{mtime:<12}"
        f"{0:<6}"
        f"{0:<6}"
        f"{'100644':<8}"
        f"{len(payload):<10}"
        "`\n"
    ).encode("ascii")
    if len(header) != 60:
        raise AssertionError(f"Invalid ar header length: {len(header)}")
    pad = b"\n" if len(payload) % 2 == 1 else b""
    return header + payload + pad


def build_deb(stage_dir: Path, output_deb: Path) -> None:
    debian_dir = stage_dir / "DEBIAN"
    if not (debian_dir / "control").is_file():
        raise FileNotFoundError(f"Missing DEBIAN/control in {stage_dir}")

    debian_binary = b"2.0\n"
    control_tar_gz = _build_tar_gz(debian_dir)
    data_tar_gz = _build_tar_gz(stage_dir, exclude_top={"DEBIAN"})

    output_deb.parent.mkdir(parents=True, exist_ok=True)
    with output_deb.open("wb") as out:
        out.write(AR_MAGIC)
        out.write(_ar_entry("debian-binary", debian_binary))
        out.write(_ar_entry("control.tar.gz", control_tar_gz))
        out.write(_ar_entry("data.tar.gz", data_tar_gz))


def _parse_ar(data: bytes) -> list[tuple[str, bytes]]:
    if not data.startswith(AR_MAGIC):
        raise ValueError("Invalid ar magic header")
    pos = len(AR_MAGIC)
    members: list[tuple[str, bytes]] = []
    while pos < len(data):
        if pos + 60 > len(data):
            raise ValueError("Truncated ar member header")
        header = data[pos : pos + 60]
        if header[58:60] != b"`\n":
            raise ValueError(f"Invalid ar header terminator at offset {pos}")
        name = header[0:16].decode("ascii").rstrip(" /")
        size = int(header[48:58].decode("ascii").strip())
        pos += 60
        payload = data[pos : pos + size]
        if len(payload) != size:
            raise ValueError(f"Truncated ar payload for {name!r}")
        pos += size
        if size % 2 == 1:
            pos += 1
        members.append((name, payload))
    return members


def verify_deb(deb_path: Path) -> None:
    raw = deb_path.read_bytes()
    members = _parse_ar(raw)
    names = [name for name, _ in members]
    if names != ["debian-binary", "control.tar.gz", "data.tar.gz"]:
        raise ValueError(f"Unexpected .deb ar members: {names}")

    member_map = dict(members)
    if member_map["debian-binary"] != b"2.0\n":
        raise ValueError(f"Unexpected debian-binary content: {member_map['debian-binary']!r}")

    with tarfile.open(fileobj=io.BytesIO(member_map["control.tar.gz"]), mode="r:gz") as ctf:
        control_names = {m.name.removeprefix("./") for m in ctf.getmembers()}
        for required in ("control", "postinst", "prerm", "postrm"):
            if required not in control_names:
                raise ValueError(f"Missing {required} in control.tar.gz (found: {sorted(control_names)})")

    with tarfile.open(fileobj=io.BytesIO(member_map["data.tar.gz"]), mode="r:gz") as dtf:
        data_names = {m.name.removeprefix("./") for m in dtf.getmembers()}
        required_files = (
            "usr/bin/reposcope",
            "usr/share/reposcope/main.py",
            "usr/share/reposcope/requirements.txt",
            "usr/share/reposcope/models/__init__.py",
            "usr/share/reposcope/services/__init__.py",
            "usr/share/reposcope/ui/__init__.py",
            "usr/share/reposcope/utils/__init__.py",
            "usr/share/reposcope/assets/github-repository-analyzer-logo.png",
            "usr/share/reposcope/assets/github-repository-analyzer-logo.svg",
            "usr/share/doc/reposcope/copyright",
            "usr/share/applications/reposcope.desktop",
            "usr/share/icons/hicolor/scalable/apps/reposcope.svg",
            "usr/share/icons/hicolor/128x128/apps/reposcope.png",
        )
        for required in required_files:
            if required not in data_names:
                raise ValueError(f"Missing {required} in data.tar.gz")

    print(
        f"Verified {deb_path.name}: ar members={names}, "
        f"control entries={len(control_names)}, data entries={len(data_names)}, "
        f"size={len(raw)} bytes"
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build or verify a Debian .deb package.")
    parser.add_argument("--verify", metavar="DEB_PATH", help="Verify an existing .deb package")
    parser.add_argument("stage_dir", nargs="?", help="Staged package root containing DEBIAN/")
    parser.add_argument("output_deb", nargs="?", help="Output .deb file path")
    args = parser.parse_args(argv)

    if args.verify:
        verify_deb(Path(args.verify))
        return 0

    if not args.stage_dir or not args.output_deb:
        parser.error("Provide both stage_dir and output_deb (or --verify DEB_PATH).")

    build_deb(Path(args.stage_dir), Path(args.output_deb))
    verify_deb(Path(args.output_deb))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
