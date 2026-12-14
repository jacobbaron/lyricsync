"""Pure helpers for Gemini visual-analysis output.

No Modal/SDK/network deps — stdlib only — so it imports cleanly in tests, the
same way transcript.py does. modal/app.py imports these; Modal mounts this local
module on deploy.

The visual-analysis flow sends a clip to Gemini and asks for a timestamped
description of what's on screen (shot/scene segments) plus point-in-time
"highlight" beats (reactions, gestures, actions, pauses). Gemini returns JSON;
the helpers here parse it and normalize every timestamp to float seconds
measured from the start of the clip, matching the clip-local timebase the render
worker trims on.
"""

from __future__ import annotations

import json
import math
import re

# Shot/scene segment and highlight "kind" vocabularies are advisory — Gemini is
# asked to prefer these but free-text is tolerated and passed through as-is.
SHOT_KINDS = ("wide", "medium", "close", "other")
HIGHLIGHT_KINDS = (
    "reaction", "gesture", "action", "pause", "expression", "movement", "other",
)


def _fmt_secs(value: object) -> str:
    """Compact second formatting for prompt text: 4 not 4.0, 12.5 kept."""
    try:
        f = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return str(value)
    return str(int(f)) if f == int(f) else f"{f:.1f}"


def format_signals_prompt(signals: dict | None) -> str:
    """Render the deterministic perception signals (PERCEPTION T1 quality + T2
    camera motion) into a compact grounding block for the Gemini prompt.

    `signals` is `{"quality": <quality result>, "camera_motion": <motion
    result>}` — each value is the compact `clip_signals.result` JSON for that
    kind (or absent/None). Returns "" when there's nothing to ground on, so the
    caller's prompt is byte-for-byte unchanged in the ungrounded case.

    Grounding a small model on cheap structured facts beats letting a big one
    guess spatial/temporal detail: the block tells Gemini exactly when the
    camera moves, where the in-camera cuts are, and which spans are technically
    unusable, so it places timestamps against reality instead of hallucinating.
    """
    if not signals:
        return ""

    lines: list[str] = []

    motion = signals.get("camera_motion")
    if motion:
        spans = motion.get("spans") or []
        if spans:
            seg = ", ".join(
                f"{_fmt_secs(s['start'])}-{_fmt_secs(s['end'])}s {s['label']}"
                for s in spans
            )
            lines.append(f"- Camera motion over time: {seg}.")
        cuts = motion.get("scene_cuts") or []
        if cuts:
            lines.append(
                "- In-camera shot cuts at: "
                + ", ".join(f"{_fmt_secs(c)}s" for c in cuts)
                + "."
            )

    quality = signals.get("quality")
    if quality:
        flagged = quality.get("flagged_spans") or []
        if flagged:
            seg = "; ".join(
                f"{_fmt_secs(s['start'])}-{_fmt_secs(s['end'])}s "
                f"{'/'.join(s.get('reasons') or ['flagged'])}"
                for s in flagged
            )
            lines.append(f"- Technically unusable spans (avoid cutting here): {seg}.")
        else:
            lines.append("- Footage quality: no unusable spans detected.")

    if not lines:
        return ""

    return (
        "\n\nDeterministic signals computed for this clip — treat them as GROUND "
        "TRUTH for camera movement, in-camera cuts, and which spans are "
        "technically unusable. Do not contradict them; use them to anchor your "
        "timestamps and to avoid flagging unusable footage as a highlight:\n"
        + "\n".join(lines)
        + "\n"
    )


# Flag tag that says a clip's transcript is ASR invention (Whisper loops,
# phantom "thanks for watching" outros). When a clip carries it, the
# transcript is withheld from the prompt so it can't leak into the summary.
NO_SPEECH_FLAG = "no real speech"


def transcript_is_unreliable(library_context: dict | None) -> bool:
    """True when the clip's confirmed tags include the "No real speech" flag."""
    for t in (library_context or {}).get("clip_tags") or []:
        if t.get("kind") == "flag" and str(t.get("name", "")).strip().lower() == NO_SPEECH_FLAG:
            return True
    return False


def _clip(text: object, limit: int) -> str:
    s = " ".join(str(text or "").split())
    return s if len(s) <= limit else s[: limit - 1].rstrip() + "…"


def format_library_context(ctx: dict | None) -> str:
    """Render what the library already knows into a prompt block, so Gemini
    can write "Jacob and Sydney perform Mugs" instead of "a pianist performs a
    song about a messy house".

    `ctx` (built by app._load_library_context from the DB; every key optional):
      library    — library name
      project    — the clip's project name
      entities   — [{name, kind (person|pet|place|brand), definition, aliases}]
                   from the tag taxonomy: who and what recurs in this library
      clip_tags  — [{path, name, kind, definition}] tags already confirmed on
                   this clip (by the librarian or a person)
      clip_songs — [title] catalog songs confirmed on this clip
      songs      — [{title, aliases, lyrics}] the song catalog; `lyrics` is an
                   excerpt of the current lyric sheet
      vocabulary — [path] active tag paths (topics/activities), for wording

    Returns "" when there's nothing useful, so the prompt is unchanged.
    """
    if not ctx:
        return ""
    lines: list[str] = []

    lib = ctx.get("library")
    proj = ctx.get("project")
    if lib or proj:
        where = []
        if lib:
            where.append(f'the video library "{lib}"')
        if proj:
            where.append(f'filed under the project "{proj}"')
        lines.append("This clip is from " + ", ".join(where) + ".")

    entities = ctx.get("entities") or []
    if entities:
        lines.append("Who and what recurs in this library:")
        for e in entities:
            desc = f"- {e.get('name')} ({e.get('kind')})"
            if e.get("aliases"):
                desc += f", also called {', '.join(e['aliases'])}"
            if e.get("definition"):
                desc += f": {_clip(e['definition'], 200)}"
            lines.append(desc)

    clip_tags = ctx.get("clip_tags") or []
    if clip_tags:
        lines.append(
            "Already confirmed for THIS clip (treat as ground truth): "
            + "; ".join(str(t.get("path") or t.get("name")) for t in clip_tags)
            + "."
        )

    clip_songs = ctx.get("clip_songs") or []
    if clip_songs:
        lines.append(
            "Songs confirmed in THIS clip: " + ", ".join(f'"{s}"' for s in clip_songs) + "."
        )

    songs = ctx.get("songs") or []
    if songs:
        lines.append(
            "Song catalog (original songs; a sung lyric matching one of these "
            "identifies the song):"
        )
        for s in songs:
            row = f'- "{s.get("title")}"'
            if s.get("aliases"):
                row += f" (aka {', '.join(s['aliases'])})"
            if s.get("lyrics"):
                row += f": {_clip(s['lyrics'], 240)}"
            lines.append(row)

    vocab = ctx.get("vocabulary") or []
    if vocab:
        lines.append("Library topics: " + "; ".join(vocab[:80]) + ".")

    if not lines:
        return ""

    return (
        "\n\nLIBRARY CONTEXT — what is already known about this library and "
        "clip. Use it to name people, pets, places, brands and songs precisely:\n"
        + "\n".join(lines)
        + "\n\nNaming rules:\n"
        "- Use a person's or pet's NAME when this clip's confirmed tags list "
        "them, someone says the name in the clip, or they are unmistakable from "
        "the descriptions above. If you can't tell which one it is, describe "
        "them neutrally (\"a person\", \"a cat\") — never guess a name.\n"
        "- Name a song only when it is confirmed for this clip or the sung "
        "words clearly match catalog lyrics; give its title, not a paraphrase "
        "of its lyrics.\n"
        "- Prefer the library's own words (project, brand, topic names) over "
        "generic ones.\n"
    )


# Stricter naming for the self-hosted frames describer: it sees stills, not
# the moving picture, so it must never infer who someone is from the roster.
STRICT_NAMING_RULES = (
    "\n\nSTRICT NAMING RULES (these override anything above):\n"
    "- Name a PERSON only if this clip's confirmed tags list that person, or "
    "the transcript shows someone addressing them by name. Otherwise say "
    "\"a person\", \"a guitarist\", \"a drummer\", etc. Never infer a name from "
    "the library's roster, the setting, or the instrument.\n"
    "- When several people are confirmed and you can't tell which one is "
    "which in the frames, don't attach a name to a specific action.\n"
    "- Name a pet only if it is tagged on this clip or clearly matches its "
    "description above; otherwise say \"a cat\".\n"
    "- Name a SONG only if it is confirmed for THIS clip above, or the "
    "transcript contains its lyrics. Never guess a song from the project name "
    "or the catalog, and don't mention songs at all otherwise.\n"
    "- Say who plays or sings what only when the frames show it.\n"
    "- Don't mention the library, project or tag names as such, and don't say "
    "what is absent (\"no song\", \"not identified\").\n"
    "- Prefer the concrete, memorable action (a gag, a mishap, a reveal) over "
    "generic activity.\n"
)

# Frames describer sampling: ~1 frame every FRAME_EVERY_SECS, clamped.
FRAME_EVERY_SECS = 4.0
MIN_FRAMES = 8
MAX_FRAMES = 24


def frame_sample_times(duration_secs: float | None) -> list[float]:
    """Evenly spaced frame times (clip seconds, frame centres) for the
    self-hosted describer: one every ~4 s, at least 8, at most 24."""
    d = float(duration_secs or 0)
    if d <= 0:
        return [0.0]
    n = max(MIN_FRAMES, min(MAX_FRAMES, round(d / FRAME_EVERY_SECS)))
    return [round(d * (i + 0.5) / n, 2) for i in range(n)]


def build_prompt(
    duration_secs: float | None,
    strategy: str = "default",
    transcript_text: str | None = None,
    signals: dict | None = None,
    library_context: dict | None = None,
    frame_times: list[float] | None = None,
) -> str:
    """Build the Gemini instruction asking for timestamped visual JSON.

    Timestamps must be seconds (numbers) measured from the start of the clip so
    they line up with the render worker's clip-local trim points.

    strategy:
      "default"     — summary + segments + highlights (describe what's on screen,
                      ignore the words spoken).
      "editorial"   — same, plus a `suggested_clips` array of ready-to-render
                      {start, end, reason} moments the model would cut for a short.
      "audio_aware" — use BOTH the audio and the video: describe the on-screen
                      action AND read the speaker's tone/emotion, with a detailed
                      `expression` field on every highlight.
      "transcript"  — like audio_aware, but the aligned transcript is supplied as
                      ground-truth text (`transcript_text`) so the model can relate
                      what is shown to what is said without mis-hearing words.
      "unified"     — superset: transcript strategy (audio+visual, expression/tone
                      on highlights) plus editorial's suggested_clips. When
                      `transcript_text` is None, degrades gracefully to audio_aware
                      behaviour (still listens to audio, no ground-truth text).

    Gemini ingests the audio track of an uploaded video by default, so "default"
    only *asks* it to ignore speech; "audio_aware"/"transcript" lean into it.

    library_context: what the library already knows (people, pets, songs,
    tags, this clip's confirmed tags) — see format_library_context. Lets the
    summary name things instead of describing strangers. When the clip is
    flagged "No real speech", the transcript is withheld entirely.

    frame_times: set for the self-hosted describer, which sees still frames
    (sent before this text, each labelled with its time) instead of the video
    and no audio. Switches the wording to frames, drops the audio-only fields
    (expression/tone) and adds STRICT_NAMING_RULES.
    """
    frames = frame_times is not None
    context_block = format_library_context(library_context)

    if transcript_is_unreliable(library_context):
        transcript_text = None
    dur = (
        f"The clip is about {duration_secs:.1f} seconds long. "
        if duration_secs and duration_secs > 0
        else ""
    )

    # "context" is the cheap, coarse pass: just a short visual note to ride
    # alongside the transcript. No segments/highlights → minimal output tokens.
    if strategy == "context":
        return (
            "You are tagging a short video clip with a brief VISUAL context note "
            "that will sit alongside its speech transcript. Watch the clip and, "
            "in 1-3 plain sentences, describe what is happening ON SCREEN: the "
            "setting/location, who or what is visible, and any notable actions or "
            f"visual events. Be concrete and concise. {dur}"
            f"{context_block}\n\n"
            "Return ONLY a JSON object (no markdown, no code fences):\n"
            '{"summary": "1-3 sentence visual description of what is on screen"}\n'
        )

    editorial = strategy in ("editorial", "unified")
    audio = strategy in ("audio_aware", "transcript", "unified") and not frames
    with_transcript = strategy in ("transcript", "unified")

    # Intro framing differs by whether we want a pure-visual or audio+visual read.
    if frames:
        intro = (
            "You are a video editor's assistant. Above are "
            f"{len(frame_times)} still frames sampled evenly from one "
            "unedited phone clip, each labelled with its time in seconds. "
            "Work out what happens across the clip from the frames and the "
            f"transcript. {dur}"
        )
    elif audio:
        intro = (
            "You are a video editor's assistant. Watch this single, unedited "
            "video clip using BOTH its audio and its visuals. Describe what is "
            "happening on screen AND how the person sounds and feels — their "
            f"tone, emotion, and energy. {dur}"
        )
    else:
        intro = (
            "You are a video editor's assistant. Watch this single, unedited "
            "video clip and describe what is happening ON SCREEN — not the words "
            f"spoken. {dur}"
        )

    # When the transcript is supplied, give it as ground truth so the model
    # doesn't have to (mis)transcribe the audio itself.
    transcript_block = ""
    if frames and with_transcript and transcript_text:
        transcript_block = (
            "\n\nHere is the time-aligned transcript of what is said in this "
            "clip (timestamps are seconds from the clip start). Use it for "
            "what is happening and why. It is machine-generated: ignore lines "
            "that look like transcription errors (e.g. a sign-off or repeated "
            "phrase over silence or music) and never repeat them:\n"
            f"{transcript_text.strip()}\n"
        )
    elif with_transcript and transcript_text:
        transcript_block = (
            "\n\nHere is the exact, time-aligned transcript of what is said in "
            "this clip (timestamps are seconds from the clip start). Treat it as "
            "ground truth for the words; use the audio only for tone/emotion and "
            "the video for everything visual. It is machine-generated: if a "
            "line doesn't match what you actually hear (e.g. a sign-off or "
            "repeated phrase over silence or music), ignore that line and never "
            "repeat it in your output:\n"
            f"{transcript_text.strip()}\n"
        )

    # highlights carry a richer `expression` field in the audio/transcript modes
    # so we actually capture the speaker's face and delivery, not just "smiles".
    if audio:
        highlight_schema = (
            '  "highlights": [\n'
            '    {"time": <seconds>, '
            '"kind": "reaction|gesture|action|pause|expression|movement|other", '
            '"description": "the visual beat", '
            '"expression": "detailed read of the face/emotion: brow, eyes, mouth, '
            'gaze direction, intensity (subtle|moderate|strong)", '
            '"tone": "how the voice sounds at this moment, if speaking"}\n'
            "  ]\n"
        )
    else:
        highlight_schema = (
            '  "highlights": [\n'
            '    {"time": <seconds>, '
            '"kind": "reaction|gesture|action|pause|expression|movement|other", '
            '"description": "the visual beat"}\n'
            "  ]\n"
        )

    suggested_schema = (
        '  ,"suggested_clips": [\n'
        '    {"start": <seconds>, "end": <seconds>, '
        '"reason": "why this makes a strong short-form clip"}\n'
        "  ]\n"
        if editorial
        else ""
    )
    suggested_rule = (
        "- suggested_clips: propose 2-4 self-contained moments (each a few "
        "seconds to ~30s) that would make strong standalone short-form clips, "
        "judged on what is VISUALLY happening.\n"
        if editorial
        else ""
    )

    if frames:
        describe_rule = (
            "- Describe only what the frames and transcript support; you see "
            "stills, so don't invent motion or sounds between them. Use the "
            "frame times for timestamps.\n"
        )
    elif audio:
        describe_rule = (
            "- Describe what you SEE (people, framing, motion, setting) and, for "
            "highlights, give a detailed read of the facial expression and vocal "
            "tone — capture the actual emotion and its intensity, not just "
            '"smiles" or "looks up".\n'
        )
    else:
        describe_rule = (
            "- Describe what you SEE (people, framing, motion, expressions, "
            "setting), not what is said.\n"
        )

    signals_block = format_signals_prompt(signals)

    if frames:
        summary_schema = (
            '  "summary": "1-2 sentences, at most 40 words: who (named only '
            'as the STRICT NAMING RULES below allow), doing what, where — '
            'written so someone searching the library would find it",\n'
        )
    else:
        summary_schema = (
            '  "summary": "one or two sentences: who (by name when known), doing '
            'what, where, and which song if any — written so someone searching '
            'the library would find it",\n'
        )

    return (
        f"{intro}"
        f"{context_block}"
        f"{transcript_block}"
        f"{signals_block}\n\n"
        "Return ONLY a JSON object (no markdown, no code fences) with this shape:\n"
        "{\n"
        f"{summary_schema}"
        '  "segments": [\n'
        '    {"start": <seconds>, "end": <seconds>, '
        '"shot": "wide|medium|close|other", "description": "what is visible"}\n'
        "  ],\n"
        f"{highlight_schema}"
        f"{suggested_schema}"
        "}\n\n"
        "Rules:\n"
        "- All timestamps are SECONDS (numbers) from the start of the clip, "
        "e.g. 12.5 — not MM:SS strings. Never collapse the timeline into "
        "fractions of a second; use the real clip duration above.\n"
        "- segments should tile the clip in order, splitting whenever the "
        "framing, subject, or activity changes.\n"
        "- highlights are the few moments a human would actually cut on: a "
        "genuine reaction, a laugh, a gesture, an action beat, eye contact with "
        "the camera, or a notable pause/stillness.\n"
        f"{suggested_rule}"
        f"{describe_rule}"
        "- If nothing notable happens, return an empty highlights array."
        + (STRICT_NAMING_RULES if frames else "")
    )


def normalize_timestamp(value: object) -> float | None:
    """Coerce a Gemini timestamp into float seconds, or None if unparseable.

    Accepts numbers, "12.6", "12.6s", "MM:SS", and "HH:MM:SS". We instruct the
    model to emit plain seconds, but tolerate the clock formats it sometimes
    falls back to so a single odd value doesn't sink a whole response.
    """
    if isinstance(value, bool):  # bool is an int subclass — reject explicitly
        return None
    if isinstance(value, (int, float)):
        return float(value) if math.isfinite(value) and value >= 0 else None
    if not isinstance(value, str):
        return None

    s = value.strip().lower().rstrip("s").strip()
    if not s:
        return None

    if ":" in s:
        parts = s.split(":")
        try:
            nums = [float(p) for p in parts]
        except ValueError:
            return None
        secs = 0.0
        for n in nums:  # H:M:S or M:S — accumulate left-to-right
            secs = secs * 60 + n
        return secs if math.isfinite(secs) and secs >= 0 else None

    if not re.fullmatch(r"\d+(\.\d+)?", s):
        return None
    f = float(s)
    return f if math.isfinite(f) and f >= 0 else None


# Gemini's input limit is 1,048,576 tokens. Measured on a 34-min clip at fps=3,
# MEDIA_RESOLUTION_HIGH: 1,781,062 tokens ≈ 868/s ≈ 3 × 279 per frame + ~32/s
# of audio. LOW is ~66 per frame. Keep headroom for the prompt + transcript.
GEMINI_INPUT_TOKEN_LIMIT = 1_048_576
_TOKENS_PER_FRAME = {
    "MEDIA_RESOLUTION_LOW": 66,
    "MEDIA_RESOLUTION_MEDIUM": 258,
    "MEDIA_RESOLUTION_HIGH": 280,
    None: 258,
}
_AUDIO_TOKENS_PER_SEC = 32
MIN_FPS = 0.2


def fit_video_sampling(
    duration_secs: float | None,
    fps: float | None,
    media_resolution: str | None,
    text_tokens: int = 0,
    budget: float = 0.85,
) -> tuple[float | None, str | None]:
    """Pick (fps, media_resolution) so a clip fits Gemini's input limit.

    Short clips keep the variant's settings. Long ones lower fps first (down
    to MIN_FPS), then drop to LOW resolution and lower fps again, so a long
    session still gets a description instead of a 400 "input token count
    exceeds the maximum". Returns fps=None only when the input was None and
    the default (1 fps) already fits.
    """
    if not duration_secs or duration_secs <= 0:
        return fps, media_resolution
    room = GEMINI_INPUT_TOKEN_LIMIT * budget - text_tokens
    per_sec = room / duration_secs - _AUDIO_TOKENS_PER_SEC

    def best(res: str | None) -> float:
        return per_sec / _TOKENS_PER_FRAME.get(res, 258)

    want = fps if fps else 1.0
    cap = best(media_resolution)
    if want <= cap:
        return fps, media_resolution
    if cap >= MIN_FPS:
        return round(cap, 2), media_resolution
    cap = best("MEDIA_RESOLUTION_LOW")
    return round(max(min(want, cap), MIN_FPS), 2), "MEDIA_RESOLUTION_LOW"


def _strip_code_fence(text: str) -> str:
    """Remove a leading/trailing ```json ... ``` fence if Gemini added one."""
    t = text.strip()
    if t.startswith("```"):
        t = re.sub(r"^```[a-zA-Z0-9]*\s*", "", t)
        t = re.sub(r"\s*```$", "", t)
    return t.strip()


def parse_visual_response(
    raw_text: str, duration_secs: float | None = None
) -> dict:
    """Parse Gemini's JSON into a normalized visual track.

    Returns {"summary", "segments", "highlights"} with every timestamp coerced
    to float seconds. Invalid rows (unparseable or non-positive-length segments)
    are dropped rather than failing the whole clip. Raises ValueError only when
    the payload isn't valid JSON at all.
    """
    try:
        data = json.loads(_strip_code_fence(raw_text))
    except (json.JSONDecodeError, TypeError) as exc:
        raise ValueError(f"Gemini did not return valid JSON: {exc}") from exc
    # Gemini occasionally wraps the object in a one-element array.
    if isinstance(data, list) and len(data) == 1 and isinstance(data[0], dict):
        data = data[0]
    if not isinstance(data, dict):
        raise ValueError("Gemini JSON was not an object")

    cap = duration_secs if (duration_secs and duration_secs > 0) else None

    segments: list[dict] = []
    for seg in data.get("segments", []) or []:
        if not isinstance(seg, dict):
            continue
        start = normalize_timestamp(seg.get("start"))
        end = normalize_timestamp(seg.get("end"))
        if start is None or end is None:
            continue
        if cap is not None:
            end = min(end, cap)
        if end <= start:
            continue
        segments.append({
            "start": round(start, 2),
            "end": round(end, 2),
            "shot": str(seg.get("shot") or "other").strip().lower(),
            "description": str(seg.get("description") or "").strip(),
        })
    segments.sort(key=lambda s: s["start"])

    highlights: list[dict] = []
    for hl in data.get("highlights", []) or []:
        if not isinstance(hl, dict):
            continue
        t = normalize_timestamp(hl.get("time"))
        if t is None:
            continue
        if cap is not None and t > cap:
            t = cap
        beat = {
            "time": round(t, 2),
            "kind": str(hl.get("kind") or "other").strip().lower(),
            "description": str(hl.get("description") or "").strip(),
        }
        # Audio-aware strategies add a detailed face/emotion read and vocal tone;
        # pass them through only when present so default output is unchanged.
        if hl.get("expression"):
            beat["expression"] = str(hl["expression"]).strip()
        if hl.get("tone"):
            beat["tone"] = str(hl["tone"]).strip()
        highlights.append(beat)
    highlights.sort(key=lambda h: h["time"])

    suggested: list[dict] = []
    for clip in data.get("suggested_clips", []) or []:
        if not isinstance(clip, dict):
            continue
        start = normalize_timestamp(clip.get("start"))
        end = normalize_timestamp(clip.get("end"))
        if start is None or end is None:
            continue
        if cap is not None:
            end = min(end, cap)
        if end <= start:
            continue
        suggested.append({
            "start": round(start, 2),
            "end": round(end, 2),
            "reason": str(clip.get("reason") or "").strip(),
        })
    suggested.sort(key=lambda c: c["start"])

    return {
        "summary": str(data.get("summary") or "").strip(),
        "segments": segments,
        "highlights": highlights,
        "suggested_clips": suggested,
    }


def format_visual_track(visual: dict) -> str:
    """Render a parsed visual track as readable text (for logs / future prompts).

    Mirrors the role of transcript.format_transcript: a compact, timestamped
    textual view of the on-screen action that a downstream picker could read
    alongside the spoken transcript.
    """
    lines: list[str] = []
    summary = visual.get("summary")
    if summary:
        lines.append(f"Summary: {summary}")
    for seg in visual.get("segments", []):
        lines.append(
            f"[{seg['start']:.1f}-{seg['end']:.1f}s | {seg.get('shot', 'other')}] "
            f"{seg.get('description', '')}"
        )
    for hl in visual.get("highlights", []):
        extra = ""
        if hl.get("expression"):
            extra += f" — face: {hl['expression']}"
        if hl.get("tone"):
            extra += f" — tone: {hl['tone']}"
        lines.append(
            f"  * {hl['time']:.1f}s ({hl.get('kind', 'other')}): "
            f"{hl.get('description', '')}{extra}"
        )
    for clip in visual.get("suggested_clips", []):
        lines.append(
            f"[suggested {clip['start']:.1f}-{clip['end']:.1f}s] "
            f"{clip.get('reason', '')}"
        )
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# Queueing: when to (re)run the canonical analysis
# ---------------------------------------------------------------------------
#
# A clip gets its description from the canonical visual analysis. Two things
# used to leave clips blank for good: (1) when the Gemini project ran out of
# prepaid credits every run failed with 402, and each new upload re-spawned a
# run for *every* clip in the project (downloading each multi-GB clip again
# only to fail); (2) nothing ever retried those clips once credits came back.
# These helpers decide, from visual_analyses rows alone, when to hold off and
# which clips a periodic sweep should retry.

# Quota/billing failures that will fail for every clip until someone tops up.
_CREDIT_ERROR_MARKERS = (
    "prepayment credits are depleted",
    "resource_exhausted",
    "quota",
)

# After a credit error, don't start new runs for this long. The hourly sweep
# then sends one probe run; if that succeeds the rest follow.
CREDIT_PAUSE_HOURS = 3.0

# A clip that fails this many times for other reasons stops being retried.
MAX_ANALYSIS_ATTEMPTS = 3

# Retry a clip's ordinary failure no sooner than this.
RETRY_AFTER_HOURS = 1.0

# A run still "analyzing" after this long died without writing back (the
# worker's own timeout is 30 min), so it no longer blocks a retry.
STALE_ANALYZING_HOURS = 2.0


def is_credit_error(error: str | None) -> bool:
    """True when an analysis error means the Gemini account is out of credit
    or quota, not that this particular clip is bad."""
    if not error:
        return False
    low = error.lower()
    return any(m in low for m in _CREDIT_ERROR_MARKERS)


def _hours_between(later: str, earlier: str) -> float:
    from datetime import datetime

    def parse(s: str) -> datetime:
        s = s.replace("Z", "+00:00")
        # Postgres can return 5- or 6-digit fractions; fromisoformat in 3.11 copes.
        return datetime.fromisoformat(s)

    return (parse(later) - parse(earlier)).total_seconds() / 3600.0


def credit_paused(recent_rows: list[dict], now_iso: str) -> bool:
    """Whether new runs should wait because the account is out of credit.

    recent_rows: the newest finished (done/error) analysis rows across all
    clips, any order, each {status, error, created_at}. Paused when the newest
    of them is a credit error younger than CREDIT_PAUSE_HOURS.
    """
    finished = [r for r in recent_rows if r.get("status") in ("done", "error")]
    if not finished:
        return False
    newest = max(finished, key=lambda r: r["created_at"])
    if newest.get("status") != "error" or not is_credit_error(newest.get("error")):
        return False
    return _hours_between(now_iso, newest["created_at"]) < CREDIT_PAUSE_HOURS


def clips_to_retry(
    clip_ids: list[str], rows: list[dict], now_iso: str,
) -> list[str]:
    """Clips that still need the canonical analysis and may be retried now.

    rows: every canonical analysis row for these clips, each
    {clip_id, status, error, created_at}. A clip is skipped when it already has
    a done or in-flight run (one stuck "analyzing" past STALE_ANALYZING_HOURS
    doesn't count), when its last failure is too recent, or when it
    has failed MAX_ANALYSIS_ATTEMPTS times for reasons other than credit
    (credit failures say nothing about the clip, so they don't count).
    """
    by_clip: dict[str, list[dict]] = {}
    for r in rows:
        by_clip.setdefault(r["clip_id"], []).append(r)
    out: list[str] = []
    for cid in clip_ids:
        rs = by_clip.get(cid, [])
        if any(r.get("status") == "done" for r in rs):
            continue
        if any(
            r.get("status") == "analyzing"
            and _hours_between(now_iso, r["created_at"]) < STALE_ANALYZING_HOURS
            for r in rs
        ):
            continue
        real_failures = [
            r for r in rs
            if r.get("status") == "error" and not is_credit_error(r.get("error"))
        ]
        if len(real_failures) >= MAX_ANALYSIS_ATTEMPTS:
            continue
        if rs:
            last = max(rs, key=lambda r: r["created_at"])
            if (
                not is_credit_error(last.get("error"))
                and _hours_between(now_iso, last["created_at"]) < RETRY_AFTER_HOURS
            ):
                continue
        out.append(cid)
    return out


def spawn_budget(recent_rows: list[dict], now_iso: str, limit: int) -> int:
    """How many analysis runs to start now.

    0 while credit-paused. 1 (a probe) when the newest finished run was a
    credit error older than the pause, so a still-empty account costs one
    failed run per sweep instead of one per clip. Otherwise `limit`.
    """
    if credit_paused(recent_rows, now_iso):
        return 0
    finished = [r for r in recent_rows if r.get("status") in ("done", "error")]
    if finished:
        newest = max(finished, key=lambda r: r["created_at"])
        if newest.get("status") == "error" and is_credit_error(newest.get("error")):
            return min(1, limit)
    return limit
