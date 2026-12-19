"""Split simulation of a step-2 Classifier (v1.175.0): state, run (a background job) and clear. The logic is in ``split_job``."""
from __future__ import annotations

import flow
import split_job
from api import jobs
from api.cameras import require_feature
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

router = APIRouter()


def _require_step_two(camera: str, feature: str) -> None:
    """Only a step-2 Classifier: its labels are final and its goldens are what the export sends."""
    require_feature(camera, feature)
    if flow.roi_step(camera, feature) != 2:
        raise HTTPException(status_code=409, detail="The split simulation is for a step-2 Classifier.")


class SplitBody(BaseModel):
    feature: str
    runs: int = Field(default=50, ge=split_job.RUNS_MIN, le=split_job.RUNS_MAX)
    seed: int = Field(default=split_job.DEFAULT_SEED, ge=0, le=2**31 - 1)
    #: Also classify the labelled pictures that are not golden in every run (a steadier number than 2 or 3 hidden pictures).
    use_pool: bool = True


@router.get("/cameras/{camera}/classify/split")
def split_state(camera: str, feature: str) -> dict:
    """Whether the simulation can run, the stored last result (with ``stale`` when goldens, labels or mutes changed since) and the
    history of rounds."""
    _require_step_two(camera, feature)
    return split_job.status(camera, feature)


@router.post("/cameras/{camera}/classify/split", status_code=202)
def split_run(camera: str, body: SplitBody) -> dict:
    """Run the simulation as a job. A finished job stores its result and adds a round to the history; one that cannot run (no ResNet,
    fewer than two classes with goldens) ends ``done`` with ``available: false`` and a ``message``, and stores nothing."""
    _require_step_two(camera, body.feature)

    def work(report):
        def progress(phase: str, done: int, total: int) -> None:
            report({"phase": phase, "done": done, "total": total})

        report({"phase": "embedding", "done": 0, "total": 1})
        result = split_job.compute(camera, body.feature, runs=body.runs, seed=body.seed, use_pool=body.use_pool, progress=progress)
        if result["available"]:
            result["history"] = split_job.store(camera, body.feature, result)
        return result

    return jobs.registry.submit("split_simulation", camera, work, feature=body.feature).to_dict()


@router.delete("/cameras/{camera}/classify/split")
def split_clear(camera: str, feature: str) -> dict:
    """Forget the stored result and the history of this Classifier."""
    _require_step_two(camera, feature)
    split_job.clear(camera, feature)
    return {"cleared": True}
