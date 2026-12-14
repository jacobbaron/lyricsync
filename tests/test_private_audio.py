"""Privacy guard: private song audio (songs.third_party_ok = false) must never
reach a third-party model.

Static checks on modal/app.py (it imports Modal, so it is parsed, not run):
* _transcribe_audio takes allow_third_party and, when it is false, clears the
  Deepgram key before any Deepgram call.
* every song-audio transcription passes allow_third_party from the song row.
"""
import ast
from pathlib import Path

APP = Path(__file__).resolve().parent.parent / "modal" / "app.py"
SRC = APP.read_text()
TREE = ast.parse(SRC)


def _func(name):
    for node in ast.walk(TREE):
        if isinstance(node, ast.FunctionDef) and node.name == name:
            return node
    raise AssertionError(f"{name} not found in modal/app.py")


def test_transcribe_audio_has_private_switch_before_deepgram():
    fn = _func("_transcribe_audio")
    assert "allow_third_party" in [a.arg for a in fn.args.kwonlyargs]
    body = ast.get_source_segment(SRC, fn)
    guard = body.index("if not allow_third_party")
    call = body.index("deepgram_transcribe")
    assert guard < call, "private-audio guard must come before the Deepgram call"
    assert 'key, reason = ""' in body[guard:call]


def test_song_transcription_passes_privacy_flag():
    fn = _func("_song_anchor_words")
    calls = [n for n in ast.walk(fn) if isinstance(n, ast.Call)
             and getattr(n.func, "id", None) == "_transcribe_audio"]
    assert calls, "song anchors should transcribe via _transcribe_audio"
    for c in calls:
        kw = {k.arg: ast.get_source_segment(SRC, k.value) for k in c.keywords}
        assert "third_party_ok" in kw.get("allow_third_party", ""), \
            "song audio must pass allow_third_party from songs.third_party_ok"


def test_song_row_selects_privacy_column():
    fn = _func("_align_lyrics_worker")
    assert "third_party_ok" in ast.get_source_segment(SRC, fn)


def test_only_clip_worker_transcribes_without_flag():
    """Any new _transcribe_audio caller must decide on third-party use
    explicitly, except the clip transcription worker (clips are phone audio,
    already covered by Deepgram's mip_opt_out)."""
    for node in ast.walk(TREE):
        if isinstance(node, ast.FunctionDef):
            for c in ast.walk(node):
                if (isinstance(c, ast.Call) and getattr(c.func, "id", None) == "_transcribe_audio"
                        and not any(k.arg == "allow_third_party" for k in c.keywords)):
                    assert node.name == "_transcribe_worker", \
                        f"{node.name} calls _transcribe_audio without allow_third_party"
