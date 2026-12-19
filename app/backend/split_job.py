"""Split simulation of one step-2 Classifier (v1.175.0): the data, the stored result and the history of its rounds.

``split_simulation.run`` and ``split_extras.rank`` are pure functions of frames, embeddings and labels. This module feeds them from a
step-2 Classifier and keeps what they found, in the camera's settings (one key per Classifier), so the page can show the last result
and the gap of every round.

What is "exported" here: the step-2 Export sends the **goldens** of the Classifier (``export_box``: goldens only), so the exported set
is the set of its goldens, and accepting an extra means promoting it to golden with the existing *Promote* action; this module never
changes a label or a golden. The pictures that are labelled, not muted and not golden are the pool: the candidates for extras, and
(``use_pool``) a steadier test set for every run. ``goldens_fixed`` of the simulation is not offered here: with every exported picture
a golden, fixing the goldens would leave nothing to hide.

A round is one computation. Two computations over the same goldens, labels and embedding replace each other in the history (same
seed, same answer); a new golden set adds a round. A stored result is **stale** when the goldens, the labels, the muted pictures or
the embedding changed since it was computed.
"""
from __future__ import annotations

import datetime
import hashlib
import json
from typing import Callable

import db
import dedup
import labels
import split_extras
import split_simulation
import suggest_goldens

import applog

_log = applog.get("split_job")

RUNS_MIN, RUNS_MAX = 5, 500
DEFAULT_SEED = 0                # fixed, so that two rounds differ only by their goldens, not by the dice
EXTRAS_DEPTH = 15               # how many ranked extras are kept per class
MAX_HISTORY = 30
KEY = "split.sim."              # + the feature: one settings row per Classifier; listed in db.FEATURE_SETTING_PREFIXES, so deleting the Classifier forgets it


def _key(feature: str) -> str:
    return f"{KEY}{feature}"


def visible_labels(camera: str, feature: str) -> dict[str, str]:
    """The labelled pictures this Classifier shows: not deleted (``labels``) and not muted."""
    hidden = db.muted_frames(camera, feature)
    return {f: c for f, c in labels.current_labels(camera, feature).items() if f not in hidden}


def golden_frames(camera: str, feature: str, lab: dict[str, str]) -> dict[str, str]:
    """``{frame: class}`` of the goldens that are shown (a golden carries its label's class)."""
    return {f: lab[f] for fs in labels.current_goldens(camera, feature).values() for f in fs if f in lab}


def signature(lab: dict[str, str], gold: dict[str, str], backbone: str | None) -> str:
    """A digest of everything a result depends on: the shown labels, the goldens and the embedding."""
    h = hashlib.blake2b(digest_size=12)
    h.update(repr((backbone, sorted(lab.items()), sorted(gold.items()))).encode("utf-8"))
    return h.hexdigest()


# --- stored result and history -----------------------------------------------------------------------------------------------

def load(camera: str, feature: str) -> dict:
    """``{"result": dict | None, "history": list}``; a missing or unreadable row is an empty store."""
    raw = db.get_setting(camera, _key(feature))
    if raw:
        try:
            data = json.loads(raw)
            return {"result": data.get("result"), "history": list(data.get("history") or [])}
        except (ValueError, AttributeError, TypeError):
            applog.warn_once(_log, f"split-store-{camera}-{feature}", "unreadable split simulation store for %s/%s, it is ignored", camera, feature)
    return {"result": None, "history": []}


def clear(camera: str, feature: str) -> None:
    db.delete_setting(camera, _key(feature))


def round_of(result: dict) -> dict:
    """The compact line a round leaves in the history: what the trend of the gap needs."""
    sim = result["simulation"]
    return {
        "at": result["at"],
        "signature": result["signature"],
        "exported": sim["exported"],
        "runs": sim["runs"],
        "seed": sim["seed"],
        "use_pool": result["use_pool"],
        "classes": {
            c: {
                "exported": v["exported"],
                "too_small": v["too_small"],
                "worst": v["hidden"]["worst"],
                "typical": v["hidden"]["typical"],
                "gap": v["hidden"]["gap"],
                "pool_typical": v["pool"]["typical"],
                "pool_gap": v["pool"]["gap"],
            }
            for c, v in sim["classes"].items()
        },
    }


def store(camera: str, feature: str, result: dict) -> list[dict]:
    """Keep ``result`` as the last one and add its round to the history (replacing the last round when the signature and the settings
    are the same); returns the history."""
    history = load(camera, feature)["history"]
    line = round_of(result)
    if history and (history[-1]["signature"], history[-1]["runs"], history[-1]["seed"], history[-1]["use_pool"]) == (line["signature"], line["runs"], line["seed"], line["use_pool"]):
        history[-1] = line
    else:
        history.append(line)
    history = history[-MAX_HISTORY:]
    db.set_setting(camera, _key(feature), json.dumps({"result": result, "history": history}))
    return history


# --- the state the page needs before anything runs -----------------------------------------------------------------------------

def status(camera: str, feature: str) -> dict:
    """What the options pane shows before a run: can it run, what is stored, is it stale."""
    backbone = suggest_goldens._diversity_backbone()
    lab = visible_labels(camera, feature)
    gold = golden_frames(camera, feature, lab)
    per_class: dict[str, int] = {}
    for cls in gold.values():
        per_class[cls] = per_class.get(cls, 0) + 1
    stored = load(camera, feature)
    result = stored["result"]
    now = signature(lab, gold, backbone)
    return {
        "backbone": backbone,
        "ready": backbone is not None and len(per_class) >= 2,
        "exported": len(gold),
        "goldens": per_class,
        "pool": len(lab) - len(gold),
        "defaults": {"runs": split_simulation.DEFAULT_RUNS, "runs_min": RUNS_MIN, "runs_max": RUNS_MAX, "seed": DEFAULT_SEED,
                     "min_per_class": split_simulation.MIN_PER_CLASS, "extras_share": split_extras.EXTRA_SHARE},
        "result": result,
        "stale": None if result is None else result.get("signature") != now,
        "history": stored["history"],
    }


# --- the computation -----------------------------------------------------------------------------------------------------------

def unavailable(reason: str, message: str) -> dict:
    return {"available": False, "reason": reason, "message": message}


def compute(
    camera: str,
    feature: str,
    *,
    runs: int = split_simulation.DEFAULT_RUNS,
    seed: int = DEFAULT_SEED,
    use_pool: bool = True,
    progress: Callable[[str, int, int], None] | None = None,
) -> dict:
    """Run the simulation over the goldens of the Classifier and rank the extras. Nothing is stored here (see ``store``).

    ``progress(phase, done, total)``: phase ``embedding`` while the embeddings are read (cached ones are quick), then ``simulating``.
    Returns ``{"available": False, "reason", "message"}`` when it cannot run (no ResNet, fewer than two classes with goldens)."""
    if not RUNS_MIN <= runs <= RUNS_MAX:
        raise ValueError(f"runs must be between {RUNS_MIN} and {RUNS_MAX}")
    backbone = suggest_goldens._diversity_backbone()
    if backbone is None:
        return unavailable("no_embedding", "The split simulation needs a ResNet embedding (switched off in Configuration or not installed).")
    lab = visible_labels(camera, feature)
    gold = golden_frames(camera, feature, lab)
    if len({c for c in gold.values()}) < 2:
        return unavailable("need_goldens", "Mark goldens of at least two classes first: the goldens are the pictures that would be exported.")

    def embedding_progress(done: int, total: int) -> None:
        if progress is not None:
            progress("embedding", done, total)

    kept, matrix = dedup.fetch_embeddings(camera, feature, sorted(lab), backbone, embedding_progress)
    if matrix.shape[0] == 0:
        return unavailable("no_embedding", "No picture of this Classifier could be read.")
    exported = [f for f in gold if f in set(kept)]
    pool = [f for f in kept if f not in gold] if use_pool else []

    def simulating(done: int, total: int) -> None:
        if progress is not None:
            progress("simulating", done, total)

    try:
        sim = split_simulation.run(
            frames=kept, matrix=matrix, labels=lab, exported=exported, pool=pool, runs=runs, seed=seed, progress=simulating,
        )
    except ValueError:
        return unavailable("need_goldens", "Mark goldens of at least two classes first: the goldens are the pictures that would be exported.")
    ranked = split_extras.rank(frames=kept, matrix=matrix, labels=lab, exported=exported, limit=EXTRAS_DEPTH)
    count = split_extras.default_count(sim["exported"])
    offered = split_extras.pick(ranked, {c: v["exported"] for c, v in sim["classes"].items()}, count)
    twins = split_extras.twins(frames=kept, matrix=matrix, labels=lab, exported=exported, pictures=sim["pictures"], count=count)
    return {
        "available": True,
        "camera": camera,
        "feature": feature,
        "backbone": backbone,
        "signature": signature(lab, gold, backbone),
        "at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "use_pool": use_pool,
        "simulation": sim,
        "extras": {"count": count, "offered": offered, "ranked": ranked, "twins": twins},
    }
