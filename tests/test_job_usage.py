"""`_job_usage` (modal/app.py): every background job writes one api_events row
with duration + outcome + only its *_id arguments, and logging never breaks a
job (docs/usage_logging.md)."""
from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest

from tests.test_generate_worker import app


def _capture():
    sb = MagicMock()
    rows = []
    sb.table.return_value.insert.side_effect = lambda row: rows.append(row) or MagicMock()
    return sb, rows


def test_success_row_records_ids_only():
    sb, rows = _capture()

    @app._job_usage("render")
    def worker(story_id: str, lyrics: str = "", count: int = 0):
        return "done"

    with patch.object(app, "_supabase", return_value=sb):
        assert worker("s-1", lyrics="private words", count=3) == "done"
    assert len(rows) == 1
    row = rows[0]
    assert row["route"] == "job:render" and row["source"] == "job"
    assert row["status"] == 200 and row["error"] is None
    assert row["ids"] == {"story_id": "s-1"}
    assert "private words" not in repr(row)
    assert isinstance(row["duration_ms"], int)


def test_failure_is_logged_and_reraised():
    sb, rows = _capture()

    @app._job_usage("transcribe")
    def worker(clip_id: str):
        raise RuntimeError("ffmpeg died")

    with patch.object(app, "_supabase", return_value=sb):
        with pytest.raises(RuntimeError):
            worker("c-1")
    assert rows[0]["status"] == 500
    assert rows[0]["error"].startswith("RuntimeError: ffmpeg died")
    assert rows[0]["ids"] == {"clip_id": "c-1"}


def test_logging_failure_never_breaks_the_job():
    @app._job_usage("proxy")
    def worker(clip_id: str):
        return 7

    with patch.object(app, "_supabase", side_effect=RuntimeError("no db")):
        assert worker("c-2") == 7


def test_wrapper_keeps_name_for_modal():
    @app._job_usage("x")
    def _some_worker(clip_id: str):
        """doc"""

    assert _some_worker.__name__ == "_some_worker"
    assert _some_worker.__qualname__.endswith("_some_worker")
    assert _some_worker.__doc__ == "doc"
