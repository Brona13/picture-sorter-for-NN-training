"""Extra pictures for the split simulation (v1.174.2): which labelled pictures, not exported yet, would fill the biggest gaps of a class.

The downstream system keeps only a random 90% of the exported pictures to train on (``split_simulation.py``). To make any random 90%
cover what the user needs, the exported set is topped up by about 11% with pictures from the labelled pool. This module ranks that pool.

Rule (decided with the user 2026-12-19): within each class, a candidate is worth the more the **farther it is from every picture of
its class that is exported already**. Ranking is greedy farthest-point sampling, so once a candidate is picked it counts as exported
for the next one and the picks do not become five near-identical pictures of the same gap.

A far picture may also be an outlier or a wrong label, so every pick says whether its **nearest labelled picture belongs to another
class** (``suspect``): such a picture lies on the border or may be mislabelled. The list is a hint; the user approves each extra, as
with Suggested goldens, and no label is ever changed here.

Pure functions of "frames, their unit-norm embedding and their labels"; no database, no files. Ties (equal gaps to 6 decimals) are
broken by a hash of the file name, never by the order the files happen to be in.
"""
from __future__ import annotations

import hashlib
from typing import Iterable

import numpy as np

import split_simulation

EXTRA_SHARE = 1.0 / (1.0 - split_simulation.HOLDOUT) - 1.0      # about 0.111: the 11%


def default_count(exported: int) -> int:
    """About 11% extra (so that DS's 90% equals the set chosen today), rounded half up, at least one."""
    return max(1, int(np.floor(exported * EXTRA_SHARE + 0.5)))


def _name_key(frame: str) -> int:
    return int.from_bytes(hashlib.sha1(frame.encode("utf-8")).digest()[:6], "big")


def rank(
    *,
    frames: list[str],
    matrix: np.ndarray,
    labels: dict[str, str],
    exported: Iterable[str],
    pool: Iterable[str] | None = None,
    limit: int | None = None,
) -> dict[str, list[dict]]:
    """Per class, the pool pictures of that class, the one that fills the biggest gap first.

    ``exported``: the set as it is now (goldens plus extras already accepted). ``pool``: the candidates; ``None`` = every labelled
    frame with an embedding that is not exported. ``limit``: at most this many per class (the greedy order is cut there).

    Each entry: ``frame``, ``rank`` (1 = first), ``gap`` (0 to 1, the cosine distance, halved, to the nearest picture of the class that
    is exported or ranked before it), ``suspect`` (the nearest labelled picture, exported or pool, is of another class). A class
    with no exported picture has no gap to measure at first: its first pick (chosen by name hash) gets the largest gap, and the
    rest are spread from it by the same rule.
    """
    row_of = {f: i for i, f in enumerate(frames)}
    unit = split_simulation._unit_rows(matrix)
    if unit.shape[0] != len(frames):
        raise ValueError("matrix must have one row per frame")

    exported_set = {f for f in exported if f in row_of and f in labels}
    if pool is None:
        candidates = {f for f in frames if f in labels and f not in exported_set}
    else:
        candidates = {f for f in pool if f in row_of and f in labels and f not in exported_set}

    everyone = sorted(exported_set | candidates)                    # every labelled picture that takes part in the "suspect" test
    every_rows = np.array([row_of[f] for f in everyone], dtype=np.int64)
    every_class = np.array([labels[f] for f in everyone])

    out: dict[str, list[dict]] = {}
    for cls in sorted({labels[f] for f in exported_set | candidates}):
        cand = sorted(f for f in candidates if labels[f] == cls)
        base = sorted(f for f in exported_set if labels[f] == cls)
        if not cand:
            out[cls] = []
            continue
        cand_rows = np.array([row_of[f] for f in cand], dtype=np.int64)
        names = np.array([_name_key(f) for f in cand], dtype=np.int64)
        if base:
            near = (unit[cand_rows] @ unit[[row_of[f] for f in base]].T).max(axis=1)
        else:
            near = np.full(cand_rows.size, -1.0, dtype=np.float32)      # the largest possible gap
        taken = np.zeros(cand_rows.size, dtype=bool)
        picks: list[dict] = []
        for place in range(cand_rows.size if limit is None else min(limit, cand_rows.size)):
            gap = np.where(taken, -np.inf, (1.0 - near) / 2.0)
            order = np.lexsort((names, -np.round(gap, 6)))
            best = int(order[0])
            taken[best] = True
            row = cand_rows[best]
            sims = unit[every_rows] @ unit[row]
            sims[every_rows == row] = -np.inf                           # a picture is not its own neighbour
            nearest_class = every_class[int(sims.argmax())] if np.isfinite(sims.max()) else cls
            picks.append({
                "frame": cand[best],
                "rank": place + 1,
                "gap": float(gap[best]),
                "suspect": bool(nearest_class != cls),
            })
            near = np.maximum(near, unit[cand_rows] @ unit[row])
        out[cls] = picks
    return out


def pick(ranked: dict[str, list[dict]], exported_per_class: dict[str, int], count: int) -> list[dict]:
    """The ``count`` extras to offer: shared between the classes in proportion to their exported size (largest remainder, ties by
    class name), each class's best-ranked first. A class with fewer candidates than its share gives what it has; the rest goes to
    the other classes, one at a time in class-name order. Each entry is a ``rank`` entry plus ``class``."""
    classes = sorted(ranked)
    total = sum(exported_per_class.get(c, 0) for c in classes)
    count = max(0, count)
    if not classes or count == 0:
        return []
    weight = {c: (exported_per_class.get(c, 0) / total if total else 1.0 / len(classes)) for c in classes}
    quota = {c: int(np.floor(count * weight[c])) for c in classes}
    left = count - sum(quota.values())
    by_remainder = sorted(classes, key=lambda c: (-(count * weight[c] - quota[c]), c))
    for c in by_remainder[:left]:
        quota[c] += 1
    take = {c: min(quota[c], len(ranked[c])) for c in classes}
    spare = count - sum(take.values())
    while spare > 0:
        grew = False
        for c in classes:
            if spare > 0 and take[c] < len(ranked[c]):
                take[c] += 1
                spare -= 1
                grew = True
        if not grew:
            break
    return [dict(entry, **{"class": c}) for c in classes for entry in ranked[c][:take[c]]]
