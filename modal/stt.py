"""Speech-to-text engines for clip and song transcription (stdlib only).

Primary engine: Deepgram Nova-3 (pre-recorded API, pay as you go).
Fallback:       self-hosted Whisper large-v3 (faster-whisper on a Modal GPU),
                used when no DEEPGRAM_API_KEY is set or a Deepgram call fails.

Why not OpenAI whisper-1 any more: on clips with no speech (background noise,
craft videos, music) it invents text — looped "180°C 356°F" lines, Japanese
"thanks for watching", fake outros — and those phantoms polluted search and
story generation. A side-by-side on 7 problem clips (Dec 2026) had Deepgram
with zero invented text and no dropped lines; large-v3 + voice detection was
close but leaked one stock phrase, which `drop_phantoms` removes.

Both engines are normalized to the shape the rest of the pipeline already
reads (OpenAI verbose_json):

    {"text", "language", "duration",
     "segments": [{"start", "end", "text"}],
     "words":    [{"word", "start", "end", "confidence"?}],
     "engine":   "deepgram-nova-3" | "whisper-large-v3"}

so `_words_from`, the WhisperX align step and lyric anchoring need no changes.
"""
from __future__ import annotations

import json
import re
import urllib.error
import urllib.request
from pathlib import Path

DEEPGRAM_URL = "https://api.deepgram.com/v1/listen"
# mip_opt_out=true keeps every request out of Deepgram's Model Improvement
# Program, so our audio is never used to train their models and is kept only
# as long as needed to process the request. Required for privacy: do not
# remove (tests/test_stt.py guards it). No price change on pay-as-you-go
# (Deepgram changelog, 2026-03-05).
DEEPGRAM_PARAMS = (
    "model=nova-3&smart_format=true&utterances=true&punctuate=true&language=en"
    "&mip_opt_out=true"
)
DEEPGRAM_ENGINE = "deepgram-nova-3"
WHISPER_ENGINE = "whisper-large-v3"

# faster-whisper settings validated in the Dec 2026 comparison: voice
# detection on, English forced, no conditioning on previous text (stops the
# repeat-the-last-line loops), and a silence threshold for hallucinations.
WHISPER_OPTS = dict(
    vad_filter=True,
    vad_parameters={"threshold": 0.3, "min_silence_duration_ms": 400,
                    "speech_pad_ms": 300},
    word_timestamps=True,
    condition_on_previous_text=False,
    beam_size=5,
    language="en",
    no_speech_threshold=0.6,
    hallucination_silence_threshold=2.0,
)

# Stock phrases Whisper-family models emit over silence/music (learned from
# YouTube outros). A segment that is *only* one of these is dropped.
_PHANTOM_PATTERNS = [
    r"thanks? (you )?(so much )?for watching( and see you next time)?",
    r"please subscribe( to my channel)?",
    r"(don'?t forget to )?like and subscribe",
    r"see you (in the )?next (time|video)",
    r"subtitles? by .*",
    r"transcri(bed|ption) by .*",
    r"amara\.org.*",
    r"ご視聴ありがとうございました",
    r"[♪♫\s]+",
]
_PHANTOM_RE = re.compile(
    r"^\W*(?:" + "|".join(_PHANTOM_PATTERNS) + r")\W*$", re.IGNORECASE
)


def is_phantom(text: str) -> bool:
    """True if `text` is nothing but a known hallucinated stock phrase."""
    t = (text or "").strip()
    return not t or bool(_PHANTOM_RE.match(t))


def drop_phantoms(transcript: dict) -> dict:
    """Remove phantom-only segments (and their words) from a transcript."""
    keep, spans = [], []
    for seg in transcript.get("segments", []):
        if is_phantom(seg.get("text", "")):
            spans.append((seg["start"], seg["end"]))
        else:
            keep.append(seg)
    words = [
        w for w in transcript.get("words", [])
        if not any(s - 0.01 <= w["start"] <= e + 0.01 for s, e in spans)
    ]
    out = dict(transcript)
    out["segments"] = keep
    out["words"] = words
    out["text"] = " ".join(s["text"] for s in keep).strip()
    return out


# ---------------------------------------------------------------------------
# Deepgram
# ---------------------------------------------------------------------------

class DeepgramError(RuntimeError):
    pass


def deepgram_request(audio: bytes, api_key: str, *, content_type: str = "audio/mpeg",
                     timeout: float = 900.0) -> dict:
    """POST raw audio to Deepgram pre-recorded and return the parsed JSON."""
    req = urllib.request.Request(
        f"{DEEPGRAM_URL}?{DEEPGRAM_PARAMS}",
        data=audio,
        method="POST",
        headers={
            "Authorization": f"Token {api_key}",
            "Content-Type": content_type,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read())
    except urllib.error.HTTPError as exc:
        body = exc.read()[:300].decode("utf-8", "replace")
        raise DeepgramError(f"Deepgram HTTP {exc.code}: {body}") from exc
    except (urllib.error.URLError, TimeoutError) as exc:
        raise DeepgramError(f"Deepgram unreachable: {exc}") from exc


def from_deepgram(resp: dict) -> dict:
    """Normalize a Deepgram pre-recorded response to the verbose_json shape."""
    results = resp.get("results") or {}
    channels = results.get("channels") or []
    if not channels:
        raise DeepgramError("Deepgram response has no channels")
    alt = (channels[0].get("alternatives") or [{}])[0]
    words = [
        {
            "word": w.get("punctuated_word") or w.get("word", ""),
            "start": float(w["start"]),
            "end": float(w["end"]),
            "confidence": w.get("confidence"),
        }
        for w in alt.get("words", [])
        if "start" in w and "end" in w
    ]
    segments = [
        {"start": float(u["start"]), "end": float(u["end"]),
         "text": (u.get("transcript") or "").strip()}
        for u in results.get("utterances") or []
        if (u.get("transcript") or "").strip()
    ]
    if not segments and words:  # utterances missing: one segment per transcript
        segments = [{"start": words[0]["start"], "end": words[-1]["end"],
                     "text": (alt.get("transcript") or "").strip()}]
    meta = resp.get("metadata") or {}
    return {
        "text": (alt.get("transcript") or "").strip(),
        "language": "en",
        "duration": meta.get("duration"),
        "segments": segments,
        "words": words,
        "engine": DEEPGRAM_ENGINE,
        "request_id": meta.get("request_id"),
    }


def deepgram_transcribe(audio_path: Path, api_key: str) -> dict:
    return from_deepgram(deepgram_request(Path(audio_path).read_bytes(), api_key))


# ---------------------------------------------------------------------------
# Whisper large-v3 (faster-whisper) normalization
# ---------------------------------------------------------------------------

def from_faster_whisper(segments, duration: float | None) -> dict:
    """Normalize faster-whisper Segment objects (or dicts) + drop phantoms."""
    segs, words = [], []
    for s in segments:
        g = s if isinstance(s, dict) else s._asdict()
        text = (g.get("text") or "").strip()
        if not text:
            continue
        segs.append({"start": float(g["start"]), "end": float(g["end"]),
                     "text": text})
        for w in g.get("words") or []:
            wd = w if isinstance(w, dict) else w._asdict()
            words.append({"word": (wd.get("word") or "").strip(),
                          "start": float(wd["start"]), "end": float(wd["end"]),
                          "confidence": wd.get("probability")})
    out = {
        "text": " ".join(s["text"] for s in segs).strip(),
        "language": "en",
        "duration": duration,
        "segments": segs,
        "words": words,
        "engine": WHISPER_ENGINE,
    }
    return drop_phantoms(out)
