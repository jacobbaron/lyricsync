"""`_r2()` returns only the boto3 client; the bucket comes from R2_BUCKET_NAME.

Dec 2026: `_proxy_worker` did `r2, bucket = _r2()`, which raised before its
error handling, so every playback-proxy job died without a trace for two days.
"""
from __future__ import annotations

import ast
from pathlib import Path

APP = Path(__file__).resolve().parent.parent / "modal" / "app.py"


def test_r2_client_is_never_tuple_unpacked():
    bad = []
    for node in ast.walk(ast.parse(APP.read_text())):
        if (
            isinstance(node, ast.Assign)
            and isinstance(node.value, ast.Call)
            and isinstance(node.value.func, ast.Name)
            and node.value.func.id == "_r2"
            and any(isinstance(t, (ast.Tuple, ast.List)) for t in node.targets)
        ):
            bad.append(node.lineno)
    assert not bad, f"_r2() returns one client, not (client, bucket): app.py lines {bad}"
