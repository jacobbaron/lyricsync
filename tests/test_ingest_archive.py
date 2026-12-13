"""modal/ingest_archive.py — picking videos (and Takeout capture times) out of a zip."""
import io
import json
import sys
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "modal"))

import ingest_archive as ia  # noqa: E402


def _zip(entries: dict[str, bytes]) -> zipfile.ZipFile:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for name, data in entries.items():
            zf.writestr(name, data)
    buf.seek(0)
    return zipfile.ZipFile(buf)


def test_only_videos_are_picked():
    zf = _zip({
        "Takeout/Google Photos/Trip/IMG_1.MOV": b"v1",
        "Takeout/Google Photos/Trip/IMG_1.MOV.json": b"{}",
        "Takeout/Google Photos/Trip/IMG_2.JPG": b"p",
        "Takeout/Google Photos/Trip/PXL_3.mp4": b"v3",
        "Takeout/archive_browser.html": b"x",
        "__MACOSX/Takeout/._IMG_1.MOV": b"x",
        "Clips/Proxy/A001.mov": b"proxy",
        "Clips/.hidden.mov": b"x",
        "Clips/empty.mov": b"",
    })
    names = [i.filename for i in ia.video_members(zf)]
    assert names == ["Takeout/Google Photos/Trip/IMG_1.MOV", "Takeout/Google Photos/Trip/PXL_3.mp4"]


def test_takeout_sidecar_dates():
    ts = 1700000000
    meta = json.dumps({"photoTakenTime": {"timestamp": str(ts)}}).encode()
    zf = _zip({
        "A/IMG_1.MOV": b"v",
        "A/IMG_1.MOV.json": meta,
        "A/IMG_2.MOV": b"v",
        "A/IMG_2.MOV.supplemental-metadata.json": meta,
        "A/PXL_20231114_221320123.TS.mp4": b"v",
        "A/PXL_20231114_221320123.TS.mp4.supplemental-me.json": meta,
        "A/IMG_3.MOV": b"v",
    })
    want = "2023-11-14T22:13:20+00:00"
    assert ia.takeout_taken_time(zf, "A/IMG_1.MOV") == want
    assert ia.takeout_taken_time(zf, "A/IMG_2.MOV") == want
    assert ia.takeout_taken_time(zf, "A/PXL_20231114_221320123.TS.mp4") == want
    assert ia.takeout_taken_time(zf, "A/IMG_3.MOV") is None


def test_extract_streams_and_hashes(tmp_path):
    import hashlib
    data = b"x" * (20 * 1024 * 1024 + 7)
    zf = _zip({"v.mp4": data})
    out = tmp_path / "v.mp4"
    digest = ia.extract_member(zf, zf.getinfo("v.mp4"), str(out))
    assert out.read_bytes() == data
    assert digest == hashlib.sha256(data).hexdigest()
