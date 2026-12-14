"""Frames prompt for the self-hosted describer (engine "qwen")."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "modal"))

from visual import (  # noqa: E402
    MAX_FRAMES,
    MIN_FRAMES,
    STRICT_NAMING_RULES,
    build_prompt,
    frame_sample_times,
)


def test_frame_times_clamped_and_inside_clip():
    assert len(frame_sample_times(2.0)) == MIN_FRAMES
    assert len(frame_sample_times(3600.0)) == MAX_FRAMES
    assert len(frame_sample_times(60.0)) == 15
    for d in (1.5, 44.0, 549.0):
        ts = frame_sample_times(d)
        assert ts == sorted(ts)
        assert 0 < ts[0] and ts[-1] < d


def test_frame_times_unknown_duration():
    assert frame_sample_times(None) == [0.0]
    assert frame_sample_times(0) == [0.0]


def test_frames_prompt_wording_and_strict_rules():
    ts = frame_sample_times(40.0)
    p = build_prompt(40.0, "unified", "[0.0-1.0s] hi", frame_times=ts)
    assert f"{len(ts)} still frames" in p
    assert STRICT_NAMING_RULES.strip() in p
    assert "[0.0-1.0s] hi" in p
    assert "suggested_clips" in p
    # No audio: the audio-only highlight fields are not requested.
    assert '"tone"' not in p
    assert "BOTH its audio" not in p


def test_video_prompt_unchanged_without_frames():
    a = build_prompt(30.0, "unified", "[0.0-1.0s] hi")
    assert "STRICT NAMING RULES" not in a
    assert "BOTH its audio" in a
    assert a == build_prompt(30.0, "unified", "[0.0-1.0s] hi", frame_times=None)


def test_frames_prompt_withholds_flagged_transcript():
    ctx = {"clip_tags": [{"path": "Flags / No real speech", "name": "No real speech", "kind": "flag"}]}
    p = build_prompt(30.0, "unified", "[0.0-2.0s] thanks for watching",
                     library_context=ctx, frame_times=frame_sample_times(30.0))
    assert "thanks for watching" not in p
