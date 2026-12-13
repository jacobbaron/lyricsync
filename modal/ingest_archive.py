"""Pick the videos out of a zip (e.g. a Google Takeout export). Stdlib only.

Google Takeout splits a big export into several independent zips
(takeout-…-1-001.zip, -002.zip, …), each a complete archive, so every part is
handled on its own. Next to each media file Takeout writes a JSON sidecar
("IMG_1234.MOV.json", "IMG_1234.MOV.supplemental-metadata.json", or a name cut
short to fit a 51-character limit) whose photoTakenTime is the capture time;
that is used when the video's own metadata has none.
"""
from __future__ import annotations

import hashlib
import json
import posixpath
import zipfile
from datetime import datetime, timezone

VIDEO_EXTENSIONS = {"mov", "mp4", "m4v", "hevc", "mkv", "webm", "3gp", "avi", "mts", "m2ts"}


def _ext(name: str) -> str:
    base = posixpath.basename(name)
    return base.rsplit(".", 1)[-1].lower() if "." in base else ""


def is_video_member(info: zipfile.ZipInfo) -> bool:
    """A real video file: not a folder, macOS resource fork, hidden file or a
    camera proxy (Blackmagic writes those into a Proxy/ folder)."""
    name = info.filename
    if info.is_dir() or info.file_size <= 0:
        return False
    parts = [p for p in name.split("/") if p]
    if not parts:
        return False
    if any(p == "__MACOSX" or p.lower() == "proxy" for p in parts[:-1]):
        return False
    if parts[-1].startswith("."):
        return False
    return _ext(name) in VIDEO_EXTENSIONS


def video_members(zf: zipfile.ZipFile) -> list[zipfile.ZipInfo]:
    return [i for i in zf.infolist() if is_video_member(i)]


def sidecar_candidates(member: str, names: set[str]) -> list[str]:
    """JSON sidecars Takeout may have written for `member`, best first."""
    folder, base = posixpath.split(member)
    exact = [f"{base}.json", f"{base}.supplemental-metadata.json"]
    out = [posixpath.join(folder, n) for n in exact if posixpath.join(folder, n) in names]
    if out:
        return out
    # Takeout truncates long sidecar names: "<prefix of base>….json". Accept a
    # sidecar in the same folder whose stem is a prefix of the video's name.
    for n in sorted(names):
        d, b = posixpath.split(n)
        if d != folder or not b.endswith(".json"):
            continue
        stem = b[: -len(".json")]
        if len(stem) >= 10 and (base.startswith(stem) or stem.startswith(base)):
            out.append(n)
    return out


def taken_time_from_sidecar(data: dict) -> str | None:
    """ISO-8601 UTC capture time from a Takeout sidecar, or None."""
    for key in ("photoTakenTime", "creationTime"):
        ts = (data.get(key) or {}).get("timestamp")
        try:
            t = int(ts)
        except (TypeError, ValueError):
            continue
        if t > 0:
            return datetime.fromtimestamp(t, tz=timezone.utc).isoformat()
    return None


def takeout_taken_time(zf: zipfile.ZipFile, member: str, names: set[str] | None = None) -> str | None:
    names = names if names is not None else set(zf.namelist())
    for cand in sidecar_candidates(member, names):
        try:
            with zf.open(cand) as fh:
                data = json.loads(fh.read(1_000_000))
        except Exception:  # noqa: BLE001
            continue
        if isinstance(data, dict):
            t = taken_time_from_sidecar(data)
            if t:
                return t
    return None


def extract_member(zf: zipfile.ZipFile, info: zipfile.ZipInfo, dest_path: str) -> str:
    """Stream one member to disk; return its sha256 (hex). Never loads the
    whole file into memory."""
    h = hashlib.sha256()
    with zf.open(info) as src, open(dest_path, "wb") as out:
        while True:
            chunk = src.read(8 * 1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
            out.write(chunk)
    return h.hexdigest()
