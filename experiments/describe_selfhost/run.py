"""Offline eval: self-hosted clip descriptions vs the current Gemini ones.

Prototype only — `modal run` starts an ephemeral app; nothing is deployed and
nothing is written to the database. For each clip it:

  1. (CPU) downloads the clip from R2, pulls N evenly spaced keyframes with
     ffmpeg, and loads the transcript + library context + Gemini summary that
     the latest v2 analysis already recorded (visual_analyses.debug).
  2. (GPU) asks an open vision model (Qwen3-VL via vLLM) for a 1-2 sentence
     description from the keyframes + transcript + library context.

The repo is public, so nothing about the clips is printed: results (frames,
descriptions, timings) are encrypted with results_pubkey.pem and written to
the local file given by --out. Only the holder of the private key can read it.

    modal run experiments/describe_selfhost/run.py --out results.enc
"""

from __future__ import annotations

import io
import json
import os
import subprocess
import tempfile
import time
from pathlib import Path

import modal

HERE = Path(__file__).parent
VISUAL_PY = HERE.parent.parent / "modal" / "visual.py"

CLIP_IDS = [
    "03c8badb-3e11-4c76-9a3d-1984c0beedf1",
    "9ea1b970-2694-4ecf-bd60-d2dec17a6ea8",
    "bb5d0fc6-c59f-49bf-bf39-71228ac97f9d",
    "fc31b0cd-b3b0-4b05-aede-ef90deac18d0",
    "5c43c0b4-4c2a-4bcc-b70a-f930ec2075b5",
    "7a01242e-3d6c-4ee5-afd3-cc0c944f0032",
    "4febf6a1-fcc1-4cbc-8c87-7d5a95bc88fe",
    "4d8b92f9-3e44-4e1c-9c87-9e70cbfbdbf7",
    "f5495143-89a9-4705-b00c-0651426336c0",
    "82c3ad68-886f-4075-bd60-1454b0f680db",
]

app = modal.App("lyricsync-describe-eval")
secrets = [modal.Secret.from_name("lyricsync-secrets")]

cpu_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg")
    .pip_install("boto3>=1.34", "supabase>=2.4", "pillow")
    .add_local_file(VISUAL_PY, "/root/visual.py")
)

gpu_image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install("vllm==0.11.0", "transformers==4.57.1", "pillow", "hf_transfer")
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1", "VLLM_LOGGING_LEVEL": "WARNING"})
    .add_local_file(VISUAL_PY, "/root/visual.py")
)
hf_cache = modal.Volume.from_name("lyricsync-eval-hf-cache", create_if_missing=True)

MAX_TRANSCRIPT_CHARS = 12000


def n_frames_for(duration: float) -> int:
    # ~1 frame per 4 s, at least 8, at most 24.
    return max(8, min(24, round(duration / 4)))


def frame_times(duration: float) -> list[float]:
    n = n_frames_for(duration)
    return [round(duration * (i + 0.5) / n, 2) for i in range(n)]


@app.function(image=cpu_image, secrets=secrets, cpu=2.0, memory=4096, timeout=1800)
def prepare(clip_id: str) -> dict:
    import boto3
    from supabase import create_client

    t0 = time.time()
    sb = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_ROLE_KEY"])
    clip = sb.table("clips").select(
        "id, r2_key, filename, duration_secs, visual_description, visual_description_source"
    ).eq("id", clip_id).limit(1).execute().data[0]
    va = (
        sb.table("visual_analyses")
        .select("result, debug, created_at")
        .eq("clip_id", clip_id).eq("variant", "v2").eq("status", "done")
        .order("created_at", desc=True).limit(1).execute().data
    )
    va = va[0] if va else {}
    debug = va.get("debug") or {}
    result = va.get("result") or {}

    r2 = boto3.client(
        "s3",
        endpoint_url=os.environ["R2_ENDPOINT"],
        aws_access_key_id=os.environ["CLOUDFLARE_R2_ACCESS_KEY_ID"],
        aws_secret_access_key=os.environ["CLOUDFLARE_R2_SECRET_ACCESS_KEY"],
        region_name="auto",
    )
    with tempfile.TemporaryDirectory() as td:
        vp = Path(td) / ("clip" + (Path(clip["r2_key"]).suffix or ".mp4"))
        t_dl = time.time()
        r2.download_file(os.environ["R2_BUCKET_NAME"], clip["r2_key"], str(vp))
        dl_secs = time.time() - t_dl
        duration = float(clip.get("duration_secs") or debug.get("duration_secs") or 0)
        if duration <= 0:
            out = subprocess.run(
                ["ffprobe", "-v", "error", "-show_entries", "format=duration",
                 "-of", "csv=p=0", str(vp)], capture_output=True, text=True)
            duration = float(out.stdout.strip() or 1)
        frames = []
        for t in frame_times(duration):
            fp = Path(td) / f"f_{t:.2f}.jpg"
            # -ss before -i = fast seek; long edge 768 px (autorotate is on)
            subprocess.run(
                ["ffmpeg", "-v", "error", "-y", "-ss", str(t), "-i", str(vp),
                 "-frames:v", "1", "-vf",
                 "scale='if(gt(iw,ih),768,-2)':'if(gt(iw,ih),-2,768)'",
                 "-q:v", "4", str(fp)], check=True)
            if fp.exists():
                frames.append({"t": t, "jpeg": fp.read_bytes()})

    return {
        "clip_id": clip_id,
        "filename": clip["filename"],
        "duration": duration,
        "frames": frames,
        "transcript_text": debug.get("transcript_text"),
        "library_context": debug.get("library_context"),
        "gemini": {
            "summary": result.get("summary"),
            "current_description": clip.get("visual_description"),
            "current_source": clip.get("visual_description_source"),
            "model": debug.get("model"),
            "usage": debug.get("usage"),
            "generate_secs": debug.get("generate_secs"),
            "upload_secs": debug.get("upload_secs"),
            "sampling": debug.get("sampling"),
            "analyzed_at": va.get("created_at"),
        },
        "prep_secs": round(time.time() - t0, 2),
        "download_secs": round(dl_secs, 2),
    }


STRICT_NAMES = (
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


def build_messages(item: dict) -> tuple[list[dict], str]:
    import base64
    from visual import format_library_context, transcript_is_unreliable

    ctx = item.get("library_context") or {}
    transcript = item.get("transcript_text")
    if transcript_is_unreliable(ctx):
        transcript = None
    if transcript and len(transcript) > MAX_TRANSCRIPT_CHARS:
        transcript = transcript[:MAX_TRANSCRIPT_CHARS] + "\n[transcript truncated]"

    intro = (
        "You are cataloguing a personal video library so it can be searched. "
        f"Below are {len(item['frames'])} still frames sampled evenly from one "
        f"unedited phone clip about {item['duration']:.0f} seconds long, each "
        "labelled with its time in the clip."
    )
    tail = format_library_context(ctx) + STRICT_NAMES
    if transcript:
        tail += (
            "\n\nMachine transcript of what is said (timestamps in seconds). "
            "Use it for what is happening and why; ignore lines that look like "
            "transcription errors:\n" + transcript.strip() + "\n"
        )
    tail += (
        "\n\nWrite a 1-2 sentence description: who (by name only per the rules), "
        "doing what, where, and which song if any — concrete enough that a "
        "search finds it. Describe only what the frames and transcript "
        "support. Return ONLY JSON: {\"summary\": \"...\"}"
    )

    content: list[dict] = [{"type": "text", "text": intro}]
    for f in item["frames"]:
        content.append({"type": "text", "text": f"Frame at {f['t']:.1f}s:"})
        b64 = base64.b64encode(f["jpeg"]).decode()
        content.append({"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}})
    content.append({"type": "text", "text": tail})
    return [{"role": "user", "content": content}], tail


def _parse_summary(text: str) -> str:
    s = text.strip()
    if s.startswith("```"):
        s = s.strip("`")
        s = s[s.find("{"):]
    try:
        return json.loads(s[s.find("{"): s.rfind("}") + 1])["summary"]
    except Exception:  # noqa: BLE001
        return s


class _Describer:
    model_id: str = ""

    @modal.enter()
    def load(self):
        from vllm import LLM

        t0 = time.time()
        self.llm = LLM(
            model=self.model_id,
            max_model_len=32768,
            limit_mm_per_prompt={"image": 24, "video": 0},
            gpu_memory_utilization=0.90,
            download_dir="/hf",
        )
        self.load_secs = time.time() - t0

    @modal.method()
    def describe(self, item: dict) -> dict:
        from vllm import SamplingParams

        msgs, _ = build_messages(item)
        t0 = time.time()
        out = self.llm.chat(msgs, SamplingParams(temperature=0.2, max_tokens=300))
        secs = time.time() - t0
        o = out[0]
        return {
            "summary": _parse_summary(o.outputs[0].text),
            "infer_secs": round(secs, 2),
            "prompt_tokens": len(o.prompt_token_ids or []),
            "output_tokens": len(o.outputs[0].token_ids or []),
            "load_secs": round(self.load_secs, 1),
        }


@app.cls(image=gpu_image, gpu="L40S", volumes={"/hf": hf_cache}, timeout=3600, scaledown_window=60)
class Qwen8B(_Describer):
    model_id = "Qwen/Qwen3-VL-8B-Instruct"


@app.cls(image=gpu_image, gpu="A100-80GB", volumes={"/hf": hf_cache}, timeout=3600, scaledown_window=60)
class Qwen30B(_Describer):
    model_id = "Qwen/Qwen3-VL-30B-A3B-Instruct"


def _encrypt(payload: bytes, pubkey_pem: bytes) -> bytes:
    from cryptography.fernet import Fernet
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding

    key = Fernet.generate_key()
    pub = serialization.load_pem_public_key(pubkey_pem)
    wrapped = pub.encrypt(key, padding.OAEP(
        mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
    return len(wrapped).to_bytes(4, "big") + wrapped + Fernet(key).encrypt(payload)


@app.local_entrypoint()
def main(out: str = "results.enc"):
    import base64
    import gzip

    t_all = time.time()
    items = list(prepare.map(CLIP_IDS, return_exceptions=True))
    ok = [i for i in items if isinstance(i, dict)]
    print(f"prepared {len(ok)}/{len(items)} clips",
          [type(i).__name__ for i in items if not isinstance(i, dict)])

    results = {"clips": [], "models": {}}
    for name, cls in (("qwen3-vl-8b", Qwen8B), ("qwen3-vl-30b-a3b", Qwen30B)):
        t0 = time.time()
        d = cls()
        outs = []
        for n, it in enumerate(ok, 1):
            try:
                outs.append(d.describe.remote(it))
            except Exception as exc:  # noqa: BLE001
                outs.append({"error": type(exc).__name__})
            print(f"{name}: {n}/{len(ok)}")
        results["models"][name] = {"wall_secs": round(time.time() - t0, 1), "outputs": outs}

    for idx, it in enumerate(ok):
        frames = [{"t": f["t"], "b64": base64.b64encode(f["jpeg"]).decode()} for f in it["frames"]]
        row = {k: v for k, v in it.items() if k != "frames"}
        row["frames"] = frames
        row["selfhost"] = {m: results["models"][m]["outputs"][idx] for m in results["models"]}
        results["clips"].append(row)
    for m in results["models"]:
        results["models"][m].pop("outputs")
    results["total_wall_secs"] = round(time.time() - t_all, 1)

    blob = gzip.compress(json.dumps(results).encode())
    Path(out).write_bytes(_encrypt(blob, (HERE / "results_pubkey.pem").read_bytes()))
    print(f"wrote encrypted results ({len(blob)} bytes gz)")
