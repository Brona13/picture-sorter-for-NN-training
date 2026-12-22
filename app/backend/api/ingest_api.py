"""Ingest endpoints: upload / folder import / rebuild catalog / create camera."""
from __future__ import annotations

import dataclasses
import re
import shutil
import tempfile
from pathlib import Path

import config
import datamodel
import db
import ingest
import tags as camera_tags
from api import jobs
from api.cameras import require_camera
from fastapi import APIRouter, HTTPException, UploadFile
from pydantic import BaseModel

router = APIRouter()


class FolderRequest(BaseModel):
    path: str


class CameraRequest(BaseModel):
    name: str
    tags: list[str] = []


def _ingest_job(camera: str, run, cleanup=None) -> dict:
    """Queue an ingest job. ``run(progress_cb)`` returns an ``IngestResult``."""

    def work(report):
        try:
            result = run(lambda p: report(dataclasses.asdict(p)))
        finally:
            if cleanup:
                cleanup()
        if result.n_added:  # the new pictures' embeddings are calculated behind this job, so Dedup finds them ready
            try:
                from api import embed_ahead_api  # noqa: PLC0415 - imported here: that module imports the Dedup API

                embed_ahead_api.schedule(camera)
            except Exception:  # noqa: BLE001 - never let the background work fail an ingest that went through
                pass
        return {
            "added": result.n_added,
            "skipped": result.skipped,
            "errors": result.errors,
        }

    return jobs.registry.submit("ingest", camera, work).to_dict()


@router.post("/cameras", status_code=201)
def create_camera(body: CameraRequest) -> dict:
    name = re.sub(r"[^A-Za-z0-9._-]+", "-", body.name.strip()).strip("-.")
    if not name:
        raise HTTPException(status_code=422, detail="Enter a valid camera name.")
    try:
        cleaned = camera_tags.clean(body.tags)
    except camera_tags.TagError as e:
        raise HTTPException(status_code=422, detail=str(e))
    if name in datamodel.list_cameras():
        raise HTTPException(status_code=409, detail=f"A camera named {name} already exists (spaces and special characters in a name become \"-\"). Choose another name.")
    db.delete_camera_rows(name)  # leftovers of a camera whose folder was removed outside the app: a new camera starts empty
    datamodel.ensure_camera_dirs(name)
    if cleaned:
        camera_tags.set_tags(name, cleaned)
    return {"name": name, "tags": cleaned}


@router.get("/cameras/{camera}/ingest/frames")
def ingested_frames(camera: str) -> dict:
    """Every picture of the camera (deleted ones left out) with the file name it came in under and when it was
    ingested (epoch seconds), newest first."""
    require_camera(camera)
    ingest.ensure_index(camera)
    deleted = db.deleted_frames_of(camera)
    return {"frames": [r for r in db.frame_rows(camera) if r["frame"] not in deleted and r["removed"] is None]}


@router.get("/cameras/{camera}/ingest/overview")
def overview(camera: str) -> dict:
    """Every picture of the camera with its size and ingest time, and whether it was removed at Ingest (for the table of
    sizes and days). Pictures in the bin are left out: they are not the Ingest's business."""
    require_camera(camera)
    ingest.ensure_index(camera)
    ingest.measure_sizes(camera)
    deleted = db.deleted_frames_of(camera)
    return {"frames": [
        {"frame": r["frame"], "created": r["created"], "width": r["width"], "height": r["height"], "removed": r["removed"] is not None}
        for r in db.frame_rows(camera) if r["frame"] not in deleted
    ]}


class FramesBody(BaseModel):
    frames: list[str]


def _known(camera: str, frames: list[str]) -> list[str]:
    """The pictures the camera knows. One it does not know (gone since the page loaded, deleted elsewhere) is skipped, not an
    error: the person can do nothing about it, and the rest of the pictures should still be handled."""
    known = {r["frame"] for r in db.frame_rows(camera)}
    return [f for f in frames if f in known]


def _changed(camera: str, gone: list[str] | None = None) -> None:
    datamodel.invalidate_frames(camera)
    if gone:
        from api import dedup_api  # noqa: PLC0415  (a held clustering drops the pictures that left)

        dedup_api.drop_deleted(camera, gone)


@router.post("/cameras/{camera}/ingest/remove")
def remove(camera: str, body: FramesBody) -> dict:
    """Take pictures out of the camera: every module stops seeing them (the files, labels and goldens stay; Bring back undoes it)."""
    require_camera(camera)
    frames = _known(camera, body.frames)
    n = db.set_frames_removed(camera, frames, True)
    _changed(camera, frames)
    return {"removed": n}


@router.post("/cameras/{camera}/ingest/keep-only")
def keep_only(camera: str, body: FramesBody) -> dict:
    """Keep only these pictures: every other picture in use is removed."""
    require_camera(camera)
    keep = set(_known(camera, body.frames))
    deleted = db.deleted_frames_of(camera)
    rest = [r["frame"] for r in db.frame_rows(camera) if r["removed"] is None and r["frame"] not in keep and r["frame"] not in deleted]
    n = db.set_frames_removed(camera, rest, True)
    _changed(camera, rest)
    return {"removed": n}


class DeleteFilesBody(BaseModel):
    frames: list[str]
    dry_run: bool = False


@router.post("/cameras/{camera}/ingest/delete-files")
def delete_files(camera: str, body: DeleteFilesBody) -> dict:
    """Delete these pictures from disk, for good: the file in the camera's own folder (the folder a picture was imported
    from is never touched) and everything the camera stored about it (labels, goldens, mutes, ...). Not undoable.

    Refused as a whole (409) while any of them is in a version or a model build that still exists; ``dry_run`` only
    says what would happen, so the page can show it before the user confirms."""
    require_camera(camera)
    frames = list(dict.fromkeys(_known(camera, body.frames)))
    blocked = db.frames_in_use_elsewhere(camera, frames)
    n_blocked = len(set(blocked["versions"]) | set(blocked["builds"]))
    info = {
        "count": len(frames),
        "blocked": n_blocked,
        "in_versions": len(blocked["versions"]),
        "in_builds": len(blocked["builds"]),
        "examples": sorted(set(blocked["versions"]) | set(blocked["builds"]))[:5],
    }
    if body.dry_run:
        return info
    if n_blocked:
        raise HTTPException(
            status_code=409,
            detail=f"{n_blocked} of these picture(s) are in a frozen version or a model build ({', '.join(info['examples'])}"
            f"{', ...' if n_blocked > len(info['examples']) else ''}). Nothing was deleted.",
        )
    folder = datamodel.unsorted_dir(camera)
    failed: list[str] = []
    gone: list[str] = []
    for f in frames:
        try:
            (folder / f).unlink(missing_ok=True)
            gone.append(f)
        except OSError as e:
            failed.append(f"{f}: {e.strerror or e}")
    rows = db.purge_frames(camera, gone)
    _changed(camera, gone)
    return {**info, "deleted": len(gone), "failed": failed, "rows": rows}


@router.post("/cameras/{camera}/ingest/bring-back")
def bring_back(camera: str, body: FramesBody) -> dict:
    require_camera(camera)
    n = db.set_frames_removed(camera, _known(camera, body.frames), False)
    _changed(camera)
    return {"restored": n}


@router.post("/cameras/{camera}/ingest/upload", status_code=202)
def upload(camera: str, files: list[UploadFile]) -> dict:
    require_camera(camera)
    if not files:
        raise HTTPException(status_code=422, detail="No files selected.")
    # The request's temp files vanish when it ends, so stage them for the job.
    staging = Path(tempfile.mkdtemp(prefix="picture-sorter-upload-"))
    items: list[tuple[str, Path]] = []
    rejected: list[str] = []
    try:
        for i, f in enumerate(files):
            name = Path(f.filename or "").name
            suffix = Path(name).suffix.lower()
            if suffix not in config.IMAGE_EXTENSIONS:
                rejected.append(f"{name or '(unnamed)'}: unsupported file type")
                continue
            staged = staging / f"{i:06d}{suffix}"
            with staged.open("wb") as out:
                shutil.copyfileobj(f.file, out, length=1024 * 1024)
            items.append((name, staged))
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise

    def run(cb):
        result = ingest.ingest_files(camera, items, progress_cb=cb, total=len(items))
        result.errors[:0] = rejected
        return result

    return _ingest_job(camera, run, cleanup=lambda: shutil.rmtree(staging, ignore_errors=True))


@router.post("/cameras/{camera}/ingest/folder", status_code=202)
def import_folder(camera: str, body: FolderRequest) -> dict:
    require_camera(camera)
    if not body.path.strip():
        raise HTTPException(status_code=422, detail="Enter a folder path.")
    return _ingest_job(
        camera, lambda cb: ingest.ingest_folder(camera, body.path.strip(), progress_cb=cb)
    )


@router.post("/cameras/{camera}/ingest/rebuild", status_code=202)
def rebuild(camera: str) -> dict:
    require_camera(camera)

    def work(report):
        return {"tracked": len(ingest.rebuild_index(camera, progress_cb=lambda p: report(dataclasses.asdict(p))))}

    return jobs.registry.submit("rebuild_index", camera, work).to_dict()
