"""Embeddings calculated before they are asked for (v1.188.0).

After an ingest (and when the Dedup page opens) the embeddings of every Dedup box of a camera are calculated in the background, with the
embedding that box uses, so that clustering, outliers and the map find them ready. The results go to the same cache everything else
reads (``classify.fetch_vectors``), keyed by the picture's content and the box's crop: a picture already done is not done again, so
more pictures later only cost the new ones, and nothing has to be "recalculated". The work is done in small groups; when the person
starts a job of their own (Cluster, Score outliers...), the job gives way after the current group and continues behind it.
"""
from __future__ import annotations

import threading

import applog
import dedup
import dedup_box
import embedding
import methods_config
from api import dedup_api, jobs
from api.cameras import require_camera
from fastapi import APIRouter

router = APIRouter()
_log = applog.get("embed_ahead")

CHUNK = 64  # pictures per group; the job looks for waiting jobs between groups
IDLE, QUEUED, RUNNING, WAITING, DONE, ERROR, UNAVAILABLE = "idle", "queued", "running", "waiting", "done", "error", "unavailable"

_lock = threading.Lock()
_state: dict[str, dict] = {}  # camera -> what the page shows


def _set(camera: str, **changes) -> dict:
    with _lock:
        cur = _state.setdefault(camera, {"state": IDLE, "done": 0, "total": 0, "box": "", "error": None})
        cur.update(changes)
        return dict(cur)


def status(camera: str) -> dict:
    with _lock:
        return dict(_state.get(camera) or {"state": IDLE, "done": 0, "total": 0, "box": "", "error": None})


def _plan(camera: str) -> list[tuple[str, str, list[str]]]:
    """(box, embedding, pictures) for every Dedup box that has pictures and an embedding switched on."""
    active = methods_config.active_backbones()
    plan = []
    for box in dedup_box.boxes(camera):
        method = dedup_api._saved_params(camera, box, active)["method"]
        if method not in active:
            continue
        frames = dedup.live_frames(camera, box)
        if frames:
            plan.append((box, method, frames))
    return plan


def _work(camera: str, report) -> dict:
    plan = _plan(camera)
    total = sum(len(f) for _, _, f in plan)
    base = 0
    _set(camera, state=RUNNING, done=0, total=total, error=None)
    for box, method, frames in plan:
        for start in range(0, len(frames), CHUNK):
            if jobs.registry.waiting():  # the person queued something: give way, continue behind it
                _set(camera, state=WAITING, done=base + start)
                _continue(camera)
                return {"yielded": True}
            chunk = frames[start : start + CHUNK]

            def progress(done: int, _total: int, at=base + start) -> None:
                _set(camera, done=at + done, box=box)
                report({"phase": "embedding", "done": at + done, "total": total})

            dedup.fetch_embeddings(camera, box, chunk, method, progress)
        base += len(frames)
        _set(camera, done=base)
    _set(camera, state=DONE, done=total, total=total, box="")
    return {"embedded": total}


def _continue(camera: str) -> None:
    jobs.registry.submit("embed_ahead", camera, lambda report: _guarded(camera, report))


def _guarded(camera: str, report) -> dict:
    try:
        return _work(camera, report)
    except Exception as exc:  # noqa: BLE001 - background work: show it, never break the person's own jobs
        _log.exception("embedding ahead failed")
        _set(camera, state=ERROR, error=f"{type(exc).__name__}: {exc}")
        return {"error": str(exc)}


def schedule(camera: str) -> dict:
    """Start (or leave running) the background calculation for a camera. Nothing happens without an embedding to calculate."""
    if not embedding.backbones() or not methods_config.active_backbones():
        return _set(camera, state=UNAVAILABLE)
    with _lock:
        if (_state.get(camera) or {}).get("state") in (QUEUED, RUNNING, WAITING):
            return dict(_state[camera])
    out = _set(camera, state=QUEUED, done=0, total=0, error=None)
    _continue(camera)
    return out


@router.post("/cameras/{camera}/embeddings/ahead", status_code=202)
def start(camera: str) -> dict:
    """Calculate the camera's missing embeddings in the background (a no-op when that is already going on)."""
    require_camera(camera)
    return schedule(camera)


@router.get("/cameras/{camera}/embeddings/ahead")
def get_status(camera: str) -> dict:
    require_camera(camera)
    return status(camera)
