"""Split simulation (v1.174.1): how stable is a chosen set of pictures when the downstream system keeps only a random 90% to train on?

The downstream system (DS) trains on a random 90% of the exported pictures and verifies on the other 10%. With 20 to 30 NG pictures
the 10% holds two or three of them, so one split says little. This module repeats the split (Monte Carlo cross-validation, repeated
random subsampling): per run it hides a random 10% of the exported set, classifies the hidden pictures against the remaining 90% in
the embedding space, and records who was right. The spread over the runs shows whether the set survives any random cut.

Everything here is a pure function of "a set of frames plus their unit-norm embedding and their labels" (``run``), so the same code
serves the Classifier of one camera now and other flows later. No database, no files, no scores: only embeddings and labels.

How a hidden picture is classified: per class, its nearest picture in the training part (cosine similarity); the class with the
nearest picture wins. That is the rule of the Classifier's confusion matrix (nearest golden per class), with the training part in
the place of the goldens. It is a proxy: DS trains a Faster R-CNN, not a nearest-picture rule, so stability here is a hint, never
proof (``plans/split-aware-simulation.md``).

A class that has no picture at all in the training part of a run cannot be predicted, so its hidden pictures count as missed: that
is exactly the harm the simulation exists to show. ``goldens_fixed`` keeps the goldens in the training part of every run (the
user's references); without it a golden can be hidden, which is what DS does, because DS does not know the goldens.
"""
from __future__ import annotations

from typing import Callable, Iterable

import numpy as np


DEFAULT_RUNS = 50
HOLDOUT = 0.10                  # the share DS hides from training (a user statement, 2026-11-24)
MIN_PER_CLASS = 5               # fewer exported pictures in a class: the simulation says "add pictures first" [Guessing]
LOW_PERCENTILE = 5.0            # "worst run" = the 5th percentile of the runs, not the single worst (decision 2026-12-19)
HIGH_PERCENTILE = 95.0          # "best run", the mirror of the worst


def holdout_count(exported: int, holdout: float = HOLDOUT) -> int:
    """How many pictures one run hides: the share, rounded half up, at least one."""
    return max(1, int(np.floor(exported * holdout + 0.5)))


def _unit_rows(matrix: np.ndarray) -> np.ndarray:
    """A float32 copy with every row of length one (a zero row stays zero). The input is never changed."""
    m = np.asarray(matrix, dtype=np.float32)
    norms = np.linalg.norm(m, axis=1, keepdims=True)
    return m / np.where(norms > 0, norms, 1.0)


def _spread(values: list[float | None]) -> dict:
    """The spread of one class's accuracy (percent) over the runs in which it had pictures to test."""
    seen = np.array([v for v in values if v is not None], dtype=np.float64)
    if seen.size == 0:
        return {"runs": 0, "worst": None, "typical": None, "best": None, "gap": None}
    worst = float(np.percentile(seen, LOW_PERCENTILE))
    typical = float(np.median(seen))
    return {
        "runs": int(seen.size),
        "worst": worst,
        "typical": typical,
        "best": float(np.percentile(seen, HIGH_PERCENTILE)),
        "gap": typical - worst,         # a big gap = the set needs padding
    }


def run(
    *,
    frames: list[str],
    matrix: np.ndarray,
    labels: dict[str, str],
    exported: Iterable[str],
    goldens: Iterable[str] = (),
    goldens_fixed: bool = False,
    pool: Iterable[str] = (),
    runs: int = DEFAULT_RUNS,
    seed: int = 0,
    holdout: float = HOLDOUT,
    progress: Callable[[int, int], None] | None = None,
) -> dict:
    """Repeat the random split ``runs`` times over the ``exported`` frames and summarise.

    ``frames`` / ``matrix``: the frame names and their embedding, one row each (rows are normalised to length one here).
    ``labels``: frame -> class. ``exported``: the set the user would export (goldens plus extras); a frame without a label or
    without an embedding is left out and counted in ``dropped``. ``goldens``: used only with ``goldens_fixed``.
    ``pool``: labelled frames that are *not* exported; every run also classifies them against the training part, which gives a
    steadier number per class than the two or three hidden pictures (a [Guessing] to check on real data).
    ``seed``: run ``i`` draws from ``default_rng([seed, i])``, so a whole simulation and every single run can be repeated.

    Returns a plain dict: ``runs``, ``seed``, ``hidden_per_run``, ``exported``, ``dropped``, ``classes`` (per class: ``exported``,
    ``too_small``, and the ``hidden`` and ``pool`` spreads with worst / typical / best / gap), ``accuracy_by_run`` and
    ``pool_accuracy_by_run`` (per class, one value per run, ``None`` when the class had nothing to test), and ``pictures`` (per
    exported frame: ``hidden`` = runs it was hidden in, ``missed`` = of those, runs it was classified wrongly, ``nearest`` = times
    it was the nearest training picture of a hidden one, ``trained`` = runs it was in the training part).
    """
    if runs < 1:
        raise ValueError("runs must be at least 1")
    if not 0.0 < holdout < 1.0:
        raise ValueError("holdout must be between 0 and 1")

    row_of = {f: i for i, f in enumerate(frames)}
    unit = _unit_rows(matrix)
    if unit.shape[0] != len(frames):
        raise ValueError("matrix must have one row per frame")

    exported_set = set(exported)
    used = sorted(f for f in exported_set if f in row_of and f in labels)
    dropped = len(exported_set) - len(used)
    classes = sorted({labels[f] for f in used})
    if len(classes) < 2:
        raise ValueError("the simulation needs exported pictures of at least two classes")
    class_index = {c: i for i, c in enumerate(classes)}

    used_rows = np.array([row_of[f] for f in used], dtype=np.int64)
    used_class = np.array([class_index[labels[f]] for f in used], dtype=np.int64)
    n = len(used)

    pool_frames = sorted(f for f in set(pool) if f in row_of and f in labels and f not in exported_set and labels[f] in class_index)
    pool_rows = np.array([row_of[f] for f in pool_frames], dtype=np.int64)
    pool_class = np.array([class_index[labels[f]] for f in pool_frames], dtype=np.int64)

    fixed = np.zeros(n, dtype=bool)
    if goldens_fixed:
        gold = set(goldens)
        fixed = np.array([f in gold for f in used], dtype=bool)
    candidates = np.flatnonzero(~fixed)          # the pictures that may be hidden
    k = min(holdout_count(n, holdout), candidates.size)

    hidden_n = np.zeros(n, dtype=np.int64)
    missed_n = np.zeros(n, dtype=np.int64)
    nearest_n = np.zeros(n, dtype=np.int64)
    trained_n = np.zeros(n, dtype=np.int64)
    by_run: dict[str, list[float | None]] = {c: [] for c in classes}
    pool_by_run: dict[str, list[float | None]] = {c: [] for c in classes}

    for i in range(runs):
        rng = np.random.default_rng([seed, i])
        hide = np.sort(rng.choice(candidates, size=k, replace=False)) if k else np.empty(0, dtype=np.int64)
        train = np.setdiff1d(np.arange(n), hide)
        trained_n[train] += 1

        train_class = used_class[train]
        present = [c for c in range(len(classes)) if (train_class == c).any()]

        def classify(rows: np.ndarray):
            """(predicted class index, position in ``train`` of the nearest picture) per row; -1 when nothing can be predicted."""
            sims = unit[rows] @ unit[used_rows[train]].T
            best = np.full((rows.size, len(classes)), -np.inf, dtype=np.float32)
            for c in present:
                best[:, c] = sims[:, train_class == c].max(axis=1)
            return best.argmax(axis=1), sims.argmax(axis=1)

        if k:
            predicted, nearest = classify(used_rows[hide])
            wrong = predicted != used_class[hide]
            hidden_n[hide] += 1
            missed_n[hide] += wrong
            np.add.at(nearest_n, train[nearest], 1)
            for c, name in enumerate(classes):
                mine = used_class[hide] == c
                by_run[name].append(float((~wrong[mine]).mean() * 100) if mine.any() else None)
        else:
            for name in classes:
                by_run[name].append(None)

        if pool_rows.size:
            predicted, _ = classify(pool_rows)
            right = predicted == pool_class
            for c, name in enumerate(classes):
                mine = pool_class == c
                pool_by_run[name].append(float(right[mine].mean() * 100) if mine.any() else None)
        else:
            for name in classes:
                pool_by_run[name].append(None)

        if progress is not None:
            progress(i + 1, runs)

    per_class = {}
    for c, name in enumerate(classes):
        count = int((used_class == c).sum())
        small = count < MIN_PER_CLASS
        per_class[name] = {
            "exported": count,
            "too_small": small,
            # a class that is too small gets no numbers, only "add pictures first"
            "hidden": _spread([None] * runs) if small else _spread(by_run[name]),
            "pool": _spread(pool_by_run[name]),
        }

    return {
        "runs": runs,
        "seed": seed,
        "hidden_per_run": k,
        "exported": n,
        "dropped": dropped,
        "pool": len(pool_frames),
        "goldens_fixed": bool(goldens_fixed),
        "classes": per_class,
        "accuracy_by_run": by_run,
        "pool_accuracy_by_run": pool_by_run,
        "pictures": {
            f: {"hidden": int(hidden_n[j]), "missed": int(missed_n[j]), "nearest": int(nearest_n[j]), "trained": int(trained_n[j])}
            for j, f in enumerate(used)
        },
    }
