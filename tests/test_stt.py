"""Tests for modal/stt.py (Deepgram normalization + Whisper phantom filter).

Stdlib only. Loads the module by path (modal/ is not a package).
"""

import importlib.util
from collections import namedtuple
from pathlib import Path

_MODULE_PATH = Path(__file__).resolve().parent.parent / "modal" / "stt.py"
_spec = importlib.util.spec_from_file_location("lyricsync_stt", _MODULE_PATH)
stt = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(stt)


def _dg(words, utterances, transcript, duration=10.0):
    return {
        "metadata": {"duration": duration, "request_id": "r1"},
        "results": {
            "channels": [{"alternatives": [
                {"transcript": transcript, "confidence": 0.9, "words": words}]}],
            "utterances": utterances,
        },
    }


def test_from_deepgram_shape_matches_verbose_json():
    words = [
        {"word": "okay", "punctuated_word": "Okay.", "start": 0.64, "end": 1.44,
         "confidence": 0.8},
        {"word": "so", "punctuated_word": "So", "start": 1.76, "end": 2.08,
         "confidence": 1.0},
    ]
    utts = [{"start": 0.64, "end": 1.44, "transcript": "Okay."},
            {"start": 1.76, "end": 2.08, "transcript": "So"}]
    out = stt.from_deepgram(_dg(words, utts, "Okay. So", 57.4))
    assert out["engine"] == "deepgram-nova-3"
    assert out["duration"] == 57.4
    assert out["text"] == "Okay. So"
    assert out["words"][0] == {"word": "Okay.", "start": 0.64, "end": 1.44,
                               "confidence": 0.8}
    assert [s["text"] for s in out["segments"]] == ["Okay.", "So"]


def test_from_deepgram_silence_is_empty():
    out = stt.from_deepgram(_dg([], [], "", 22.4))
    assert out["words"] == [] and out["segments"] == [] and out["text"] == ""


def test_from_deepgram_without_utterances_makes_one_segment():
    words = [{"word": "hi", "start": 1.0, "end": 1.2},
             {"word": "there", "start": 1.3, "end": 1.6}]
    out = stt.from_deepgram(_dg(words, None, "hi there"))
    assert out["segments"] == [{"start": 1.0, "end": 1.6, "text": "hi there"}]


def test_words_from_compat():
    """The app's _words_from reads top-level words with word/start/end."""
    words = [{"word": "a", "punctuated_word": "A", "start": 0.0, "end": 0.1}]
    out = stt.from_deepgram(_dg(words, [{"start": 0, "end": .1, "transcript": "A"}], "A"))
    w = out["words"][0]
    assert {"word", "start", "end"} <= set(w)


def test_phantoms():
    for t in ["Thanks for watching!", "thank you for watching.",
              "ご視聴ありがとうございました", "♪ ♪", "Please subscribe to my channel",
              "Subtitles by the Amara.org community", ""]:
        assert stt.is_phantom(t), t
    for t in ["Thank you.", "Thanks for watching the dog", "Okay so I removed two panels"]:
        assert not stt.is_phantom(t), t


Seg = namedtuple("Seg", "start end text words")
Word = namedtuple("Word", "start end word probability")


def test_from_faster_whisper_drops_phantom_segments_and_words():
    segs = [
        Seg(0.0, 1.5, " Thanks for watching!",
            [Word(0.0, 0.5, " Thanks", 0.9), Word(0.5, 1.5, " for watching!", 0.9)]),
        Seg(5.0, 6.0, " Hello there",
            [Word(5.0, 5.4, " Hello", 0.95), Word(5.5, 6.0, " there", 0.9)]),
    ]
    out = stt.from_faster_whisper(segs, 12.0)
    assert out["engine"] == "whisper-large-v3"
    assert out["text"] == "Hello there"
    assert [w["word"] for w in out["words"]] == ["Hello", "there"]
    assert out["duration"] == 12.0


# ---------------------------------------------------------------------------
# Privacy: every Deepgram request opts out of model training
# ---------------------------------------------------------------------------

def test_deepgram_request_opts_out_of_model_training(monkeypatch):
    import io
    import json
    from urllib.parse import parse_qs, urlsplit

    seen = {}

    def fake_urlopen(req, timeout=None):
        seen["url"] = req.full_url
        return io.BytesIO(json.dumps(_dg([], [], "")).encode())

    monkeypatch.setattr(stt.urllib.request, "urlopen", fake_urlopen)
    stt.deepgram_request(b"audio", "key")

    query = parse_qs(urlsplit(seen["url"]).query)
    assert query.get("mip_opt_out") == ["true"]


def test_deepgram_is_only_called_from_stt():
    """Any new Deepgram call site must go through stt.deepgram_request so it
    inherits mip_opt_out=true. Fails if api.deepgram.com shows up elsewhere."""
    root = Path(__file__).resolve().parent.parent
    allowed = {root / "modal" / "stt.py"}
    skip_dirs = {"node_modules", ".git", ".next", "tests", "docs"}
    offenders = []
    for path in root.rglob("*"):
        if path.suffix not in {".py", ".ts", ".tsx", ".js", ".mjs"}:
            continue
        if skip_dirs & set(path.relative_to(root).parts) or path in allowed:
            continue
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        if "api.deepgram.com" in text:
            offenders.append(str(path.relative_to(root)))
    assert offenders == []
