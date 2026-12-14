"""Offline eval, round 3: Qwen3-Omni (video + audio) clip descriptions.

Same 10 clips, same library context + transcript + strict naming rules as
run.py, but the model also gets the clip's audio track and a denser frame
sample (up to 96 frames), so it can hear laughter, tone and music the way
Gemini does. Prototype only: ephemeral `modal run`, nothing deployed or written
to the DB. Output is encrypted with results_pubkey.pem (the repo is public).

    modal run experiments/describe_selfhost/omni.py --out results.enc
"""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
import time
from pathlib import Path

import modal

HERE = Path(__file__).parent
VISUAL_PY = HERE.parent.parent / "modal" / "visual.py"

import sys  # noqa: E402

sys.path.insert(0, str(HERE))
from run import CLIP_IDS, STRICT_NAMES, MAX_TRANSCRIPT_CHARS, _encrypt, _parse_summary  # noqa: E402

app = modal.App("lyricsync-describe-eval-omni")
secrets = [modal.Secret.from_name("lyricsync-secrets")]

cpu_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg")
    .pip_install("boto3>=1.34", "supabase>=2.4", "cryptography")
    .add_local_file(HERE / "run.py", "/root/run.py")
    .add_local_file(VISUAL_PY, "/root/visual.py")
)
gpu_image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg")
    .pip_install("vllm", "pillow", "hf_transfer", "cryptography")
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1", "VLLM_LOGGING_LEVEL": "WARNING"})
    .add_local_file(HERE / "run.py", "/root/run.py")
    .add_local_file(VISUAL_PY, "/root/visual.py")
)
hf_cache = modal.Volume.from_name("lyricsync-eval-hf-cache", create_if_missing=True)

MAX_FRAMES = 96
SR = 16000


@app.function(image=cpu_image, secrets=secrets, cpu=4.0, memory=8192, timeout=1800)
def prepare_av(clip_id: str) -> dict:
    import boto3
    from supabase import create_client

    t0 = time.time()
    sb = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_ROLE_KEY"])
    clip = sb.table("clips").select("id, r2_key, duration_secs").eq("id", clip_id).limit(1).execute().data[0]
    va = (
        sb.table("visual_analyses").select("debug")
        .eq("clip_id", clip_id).eq("variant", "v2").eq("status", "done")
        .order("created_at", desc=True).limit(1).execute().data
    )
    debug = (va[0].get("debug") if va else None) or {}
    r2 = boto3.client(
        "s3", endpoint_url=os.environ["R2_ENDPOINT"],
        aws_access_key_id=os.environ["CLOUDFLARE_R2_ACCESS_KEY_ID"],
        aws_secret_access_key=os.environ["CLOUDFLARE_R2_SECRET_ACCESS_KEY"],
        region_name="auto",
    )
    with tempfile.TemporaryDirectory() as td:
        vp = Path(td) / ("clip" + (Path(clip["r2_key"]).suffix or ".mp4"))
        r2.download_file(os.environ["R2_BUCKET_NAME"], clip["r2_key"], str(vp))
        duration = float(clip.get("duration_secs") or debug.get("duration_secs") or 0)
        n = max(16, min(MAX_FRAMES, int(duration * 2)))
        n -= n % 2
        fps = n / max(duration, 0.5)
        fdir = Path(td) / "f"
        fdir.mkdir()
        subprocess.run(
            ["ffmpeg", "-v", "error", "-i", str(vp), "-vf",
             f"fps={fps:.5f},scale='if(gt(iw,ih),640,-2)':'if(gt(iw,ih),-2,640)'",
             "-frames:v", str(n), "-q:v", "4", str(fdir / "%04d.jpg")], check=True)
        frames = [p.read_bytes() for p in sorted(fdir.glob("*.jpg"))]
        if len(frames) % 2:
            frames = frames[:-1]
        audio = subprocess.run(
            ["ffmpeg", "-v", "error", "-i", str(vp), "-vn", "-ac", "1", "-ar", str(SR),
             "-f", "s16le", "-"], capture_output=True).stdout
    return {
        "clip_id": clip_id,
        "duration": duration,
        "frames": frames,
        "frame_interval": duration / max(len(frames), 1),
        "audio_s16": audio,
        "transcript_text": debug.get("transcript_text"),
        "library_context": debug.get("library_context"),
        "prep_secs": round(time.time() - t0, 2),
    }


def build_prompt(item: dict) -> str:
    from visual import format_library_context, transcript_is_unreliable

    ctx = item.get("library_context") or {}
    transcript = item.get("transcript_text")
    if transcript_is_unreliable(ctx):
        transcript = None
    if transcript and len(transcript) > MAX_TRANSCRIPT_CHARS:
        transcript = transcript[:MAX_TRANSCRIPT_CHARS] + "\n[transcript truncated]"
    text = (
        "You are cataloguing a personal video library so it can be searched. "
        f"Above is one unedited phone clip about {item['duration']:.0f} seconds "
        f"long: its video (one frame every {item['frame_interval']:.1f} s) and "
        "its full audio track. Use both: what you see, and what you hear "
        "(speech, laughter, tone, music)."
    )
    text += format_library_context(ctx) + STRICT_NAMES
    if transcript:
        text += (
            "\n\nMachine transcript of what is said (timestamps in seconds); "
            "trust your ears where it looks wrong:\n" + transcript.strip() + "\n"
        )
    text += (
        "\n\nWrite a 1-2 sentence description: who (by name only per the rules), "
        "doing what, where, and which song if any — concrete enough that a "
        "search finds it. Describe only what the video and audio support. "
        "Return ONLY JSON: {\"summary\": \"...\"}"
    )
    return (
        "<|im_start|>system\nYou are a helpful assistant.<|im_end|>\n"
        "<|im_start|>user\n"
        "<|vision_start|><|video_pad|><|vision_end|>"
        "<|audio_start|><|audio_pad|><|audio_end|>"
        f"{text}<|im_end|>\n<|im_start|>assistant\n"
    )


@app.cls(image=gpu_image, gpu="A100-80GB", volumes={"/hf": hf_cache}, timeout=3600, scaledown_window=60)
class Omni:
    @modal.enter()
    def load(self):
        from vllm import LLM

        t0 = time.time()
        self.llm = LLM(
            model="Qwen/Qwen3-Omni-30B-A3B-Instruct",
            max_model_len=40960,
            max_num_seqs=2,
            limit_mm_per_prompt={"video": 1, "audio": 1, "image": 0},
            gpu_memory_utilization=0.92,
            download_dir="/hf",
        )
        self.load_secs = time.time() - t0

    @modal.method()
    def describe(self, item: dict) -> dict:
        import io

        import numpy as np
        from PIL import Image
        from vllm import SamplingParams

        frames = np.stack([np.asarray(Image.open(io.BytesIO(b)).convert("RGB")) for b in item["frames"]])
        audio = np.frombuffer(item["audio_s16"], dtype=np.int16).astype(np.float32) / 32768.0
        mm = {"video": frames}
        if audio.size:
            mm["audio"] = (audio, SR)
        prompt = build_prompt(item)
        if not audio.size:
            prompt = prompt.replace("<|audio_start|><|audio_pad|><|audio_end|>", "")
        t0 = time.time()
        out = self.llm.generate(
            {"prompt": prompt, "multi_modal_data": mm},
            SamplingParams(temperature=0.2, max_tokens=300),
        )
        secs = time.time() - t0
        o = out[0]
        return {
            "summary": _parse_summary(o.outputs[0].text),
            "infer_secs": round(secs, 2),
            "prompt_tokens": len(o.prompt_token_ids or []),
            "output_tokens": len(o.outputs[0].token_ids or []),
            "load_secs": round(self.load_secs, 1),
            "n_frames": int(frames.shape[0]),
            "audio_secs": round(audio.size / SR, 1),
        }


@app.local_entrypoint()
def main(out: str = "results.enc"):
    import gzip

    t_all = time.time()
    items = list(prepare_av.map(CLIP_IDS, return_exceptions=True))
    ok = [i for i in items if isinstance(i, dict)]
    print(f"prepared {len(ok)}/{len(items)} clips",
          [type(i).__name__ for i in items if not isinstance(i, dict)])
    d = Omni()
    rows = []
    for n, it in enumerate(ok, 1):
        try:
            res = d.describe.remote(it)
            print(f"omni {n}/{len(ok)}: {res['prompt_tokens']} prompt tokens, "
                  f"{res['n_frames']} frames, {res['audio_secs']} s audio, {res['infer_secs']} s")
        except Exception as exc:  # noqa: BLE001
            res = {"error": type(exc).__name__}
            print(f"omni {n}/{len(ok)}: error {type(exc).__name__}")
        res["clip_id"] = it["clip_id"]
        res["prep_secs"] = it["prep_secs"]
        rows.append(res)
    results = {"omni": rows, "total_wall_secs": round(time.time() - t_all, 1)}
    blob = gzip.compress(json.dumps(results).encode())
    Path(out).write_bytes(_encrypt(blob, (HERE / "results_pubkey.pem").read_bytes()))
    print("wrote encrypted results")
