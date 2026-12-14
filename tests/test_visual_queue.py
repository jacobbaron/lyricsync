"""Unit tests for the visual-analysis queueing helpers in modal/visual.py.

Covers the out-of-credit pause (Dec 2026: Gemini prepaid credit ran out, 29
clips were left without descriptions and every upload re-ran all of them) and
which clips the hourly sweep retries.
"""
from __future__ import annotations

import sys
from pathlib import Path

_MODAL_DIR = Path(__file__).resolve().parent.parent / "modal"
if str(_MODAL_DIR) not in sys.path:
    sys.path.insert(0, str(_MODAL_DIR))

import visual  # noqa: E402

NOW = "2026-12-14T12:00:00+00:00"
CREDIT = (
    "402 RESOURCE_EXHAUSTED. {'error': {'code': 402, 'message': 'Your "
    "prepayment credits are depleted. ...', 'status': 'RESOURCE_EXHAUSTED'}}"
)


def at(hours_ago: float) -> str:
    from datetime import datetime, timedelta

    t = datetime.fromisoformat(NOW) - timedelta(hours=hours_ago)
    return t.isoformat()


def test_credit_error_detection():
    assert visual.is_credit_error(CREDIT)
    assert not visual.is_credit_error("clip not found")
    assert not visual.is_credit_error(None)


def test_paused_right_after_a_credit_error():
    rows = [
        {"status": "done", "error": None, "created_at": at(5)},
        {"status": "error", "error": CREDIT, "created_at": at(0.5)},
    ]
    assert visual.credit_paused(rows, NOW)
    assert visual.spawn_budget(rows, NOW, 20) == 0


def test_probe_one_run_once_the_pause_has_passed():
    rows = [{"status": "error", "error": CREDIT, "created_at": at(4)}]
    assert not visual.credit_paused(rows, NOW)
    assert visual.spawn_budget(rows, NOW, 20) == 1


def test_full_budget_after_a_success():
    rows = [
        {"status": "error", "error": CREDIT, "created_at": at(2)},
        {"status": "done", "error": None, "created_at": at(0.2)},
    ]
    assert visual.spawn_budget(rows, NOW, 20) == 20
    assert visual.spawn_budget([], NOW, 20) == 20


def test_ordinary_error_does_not_pause():
    rows = [{"status": "error", "error": "Gemini returned no JSON", "created_at": at(0.1)}]
    assert visual.spawn_budget(rows, NOW, 20) == 20


def test_clips_to_retry():
    rows = [
        # a: done → skip
        {"clip_id": "a", "status": "done", "error": None, "created_at": at(9)},
        # b: only credit failures, even recent and many → retry
        *[{"clip_id": "b", "status": "error", "error": CREDIT, "created_at": at(0.1)}
          for _ in range(12)],
        # c: in flight → skip
        {"clip_id": "c", "status": "analyzing", "error": None, "created_at": at(0.2)},
        # d: stuck analyzing for hours → retry
        {"clip_id": "d", "status": "analyzing", "error": None, "created_at": at(5)},
        # e: ordinary failure 10 min ago → wait
        {"clip_id": "e", "status": "error", "error": "boom", "created_at": at(0.15)},
        # f: failed 3 times for real → give up
        *[{"clip_id": "f", "status": "error", "error": "boom", "created_at": at(h)}
          for h in (9, 6, 3)],
        # g: one old ordinary failure → retry
        {"clip_id": "g", "status": "error", "error": "boom", "created_at": at(3)},
    ]
    ids = ["a", "b", "c", "d", "e", "f", "g", "h"]  # h: never analysed → retry
    assert visual.clips_to_retry(ids, rows, NOW) == ["b", "d", "g", "h"]


def test_postgres_timestamp_format_parses():
    rows = [{"status": "error", "error": CREDIT,
             "created_at": "2026-12-14 11:30:00.69919+00:00"}]
    assert visual.credit_paused(rows, NOW)


def test_no_period_schedules():
    """modal.Period restarts its timer on every deploy; main redeploys Modal
    several times an hour on busy days, so Period jobs can go hours without
    firing. Scheduled functions must use modal.Cron (wall-clock)."""
    src = (_MODAL_DIR / "app.py").read_text()
    assert "modal.Period(" not in src
