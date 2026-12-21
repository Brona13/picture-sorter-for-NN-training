"""Overview of every camera with its reference frame and ROIs (one request for the Overview page)."""
from __future__ import annotations

import datamodel
import db
import pipeline
import tags as camera_tags
import tools_used
from api.cameras import require_camera, require_feature
from fastapi import APIRouter

router = APIRouter()


def _kpis(camera: str, pictures: int, rois: int) -> dict:
    """Four plain numbers per camera, from three grouped queries: labelled pictures and goldens summed over the
    camera's ROIs (a picture labelled in two ROIs counts twice), and the versions that were not deleted."""
    con = db.connect()
    try:
        removed = "frame NOT IN (SELECT filename FROM frames WHERE camera=? AND removed IS NOT NULL)"
        labeled = con.execute(f"SELECT COUNT(*) FROM labels WHERE camera=? AND {removed}", (camera, camera)).fetchone()[0]
        goldens = con.execute(f"SELECT COUNT(*) FROM goldens WHERE camera=? AND {removed}", (camera, camera)).fetchone()[0]
        versions_n = con.execute("SELECT COUNT(*) FROM versions WHERE camera=? AND deleted IS NULL", (camera,)).fetchone()[0]
    finally:
        con.close()
    return {"pictures": pictures, "labeled": labeled, "goldens": goldens, "versions": versions_n, "rois": rois}


# Where a camera's work leaves a time stamp: a picture ingested, a label, golden or deletion, a changed ROI, a version made.
_ACTIVITY = (
    ("frames", "created"),
    ("labels", "updated"),
    ("goldens", "updated"),
    ("deleted_frames", "updated"),
    ("rois", "updated"),
    ("versions", "created"),
)


def last_used(camera: str) -> float | None:
    """When somebody last worked on the camera (Unix time): the newest of the stamps above, None for a camera that is empty."""
    con = db.connect()
    try:
        parts = " UNION ALL ".join(f"SELECT MAX({col}) AS t FROM {table} WHERE camera=?" for table, col in _ACTIVITY)
        row = con.execute(f"SELECT MAX(t) FROM ({parts})", (camera,) * len(_ACTIVITY)).fetchone()
    finally:
        con.close()
    return row[0] if row and row[0] is not None else None


@router.get("/overview")
def overview() -> dict:
    """One light row per camera (the Overview page): its first picture, tags, products and a few counts. No picture is
    opened and no score or verdict is computed here, so the page opens fast however many cameras there are."""
    cameras = []
    with db.shared_connection(), datamodel.render_snapshot():
        for camera in datamodel.list_cameras():
            frames = [p.name for p in datamodel.list_unsorted(camera)]
            ref = db.get_setting(camera, "reference_frame")
            if ref not in frames:
                ref = frames[0] if frames else None
            cameras.append(
                {
                    "camera": camera,
                    "frame_count": len(frames),
                    "picture_frame": ref,
                    "tags": camera_tags.get(camera),
                    "products": datamodel.products(camera),
                    "classify_feature": datamodel.classify_feature(camera),
                    "last_used": last_used(camera),
                    "kpis": _kpis(camera, len(frames), len(datamodel.load_rois(camera))),
                }
            )
    return {"cameras": cameras}


@router.get("/cameras/{camera}/pipeline")
def feature_pipeline(camera: str, feature: str) -> dict:
    """Where one ROI stands in the pipeline (for the step bar shown on the other pages)."""
    require_feature(camera, feature)
    return pipeline.stages(camera, feature)


@router.get("/cameras/{camera}/tools-used")
def camera_tools_used(camera: str) -> dict[str, bool]:
    """Which tools have left a trace on this camera (for the muted / colorful icons in the tool bar)."""
    require_camera(camera)
    return tools_used.used(camera)
