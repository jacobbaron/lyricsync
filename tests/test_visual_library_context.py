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
              "Music / Mixing session", "never guess a name"):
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
    assert len(block) < 1500 and "…" in block
