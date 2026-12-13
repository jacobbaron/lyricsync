"""Library context in the visual-analysis prompt (clip descriptions that know
who's who, the song catalog and the tags)."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "modal"))

from visual import (  # noqa: E402
    build_prompt,
    format_library_context,
    transcript_is_unreliable,
)

CTX = {
    "library": "The Goobers",
    "project": "Mugs Oct 7",
    "entities": [
        {"name": "Jacob", "kind": "person", "definition": None, "aliases": []},
        {"name": "George", "kind": "pet", "definition": "tabby cat", "aliases": ["Georgie"]},
        {"name": "SLL Creative", "kind": "brand", "definition": "Sydney's craft brand", "aliases": []},
    ],
    "clip_tags": [{"path": "People / Jacob", "name": "Jacob", "kind": "person"}],
    "clip_songs": ["Mugs"],
    "songs": [{"title": "Mugs", "aliases": [], "lyrics": "where did all the mugs go"}],
    "vocabulary": ["Music / Mixing session"],
}


def test_empty_context_leaves_prompt_unchanged():
    assert format_library_context(None) == ""
    assert format_library_context({}) == ""
    base = build_prompt(30, "unified", "[0.0-1.0s] hi")
    assert build_prompt(30, "unified", "[0.0-1.0s] hi", library_context={}) == base


def test_context_block_names_people_songs_and_tags():
    block = format_library_context(CTX)
    for s in ("The Goobers", "Mugs Oct 7", "Jacob (person)", "also called Georgie",
              "tabby cat", "People / Jacob", '"Mugs"', "where did all the mugs go",
              "Music / Mixing session", "never assign it"):
        assert s in block, s


def test_context_goes_into_unified_and_context_prompts():
    for strategy in ("unified", "context", "default"):
        assert "LIBRARY CONTEXT" in build_prompt(30, strategy, None, library_context=CTX)


def test_no_real_speech_flag_withholds_transcript():
    ctx = dict(CTX, clip_tags=[{"path": "Flags / No real speech", "name": "No real speech", "kind": "flag"}])
    assert transcript_is_unreliable(ctx)
    assert not transcript_is_unreliable(CTX)
    p = build_prompt(30, "unified", "[0.0-2.0s] thanks for watching", library_context=ctx)
    assert "thanks for watching" not in p
    assert "thanks for watching" in build_prompt(
        30, "unified", "[0.0-2.0s] thanks for watching", library_context=CTX
    )


def test_long_lyrics_are_clipped():
    ctx = {"songs": [{"title": "Long", "lyrics": "la " * 500}]}
    block = format_library_context(ctx)
    assert len(block) < 2500 and "…" in block


# ── long clips fit Gemini's input limit; list-wrapped JSON parses ──────────
from visual import (  # noqa: E402
    GEMINI_INPUT_TOKEN_LIMIT,
    fit_video_sampling,
    parse_visual_response,
)


def _tokens(dur, fps, res):
    per_frame = {"MEDIA_RESOLUTION_LOW": 66, "MEDIA_RESOLUTION_HIGH": 280}[res]
    return dur * (fps * per_frame + 32)


def test_short_clip_keeps_variant_sampling():
    assert fit_video_sampling(60, 3, "MEDIA_RESOLUTION_HIGH") == (3, "MEDIA_RESOLUTION_HIGH")


def test_34_minute_clip_lowers_fps_under_the_limit():
    fps, res = fit_video_sampling(2051, 3, "MEDIA_RESOLUTION_HIGH", text_tokens=8000)
    assert res == "MEDIA_RESOLUTION_HIGH" and 0.2 <= fps < 3
    assert _tokens(2051, fps, res) + 8000 < GEMINI_INPUT_TOKEN_LIMIT


def test_very_long_clip_drops_to_low_resolution():
    fps, res = fit_video_sampling(4 * 3600, 3, "MEDIA_RESOLUTION_HIGH")
    assert res == "MEDIA_RESOLUTION_LOW"
    assert _tokens(4 * 3600, fps, res) < GEMINI_INPUT_TOKEN_LIMIT


def test_list_wrapped_response_is_unwrapped():
    out = parse_visual_response('[{"summary": "x", "segments": [], "highlights": []}]', 10)
    assert out["summary"] == "x"


def test_roster_names_are_not_guessed_onto_strangers():
    block = format_library_context(CTX)
    assert "a roster, not a list of who is in this clip" in block
    assert "Jacob (person): no description of what they look like" in block
    assert "can NOT be recognized by" in block and "a recording studio" in block


def test_confirmed_tag_definitions_reach_the_prompt():
    ctx = dict(CTX, clip_tags=[{"path": "Music / Q Division session", "name": "Q Division session",
                                "kind": "activity", "definition": "Jake on drums"}])
    assert "- Music / Q Division session: Jake on drums" in format_library_context(ctx)
