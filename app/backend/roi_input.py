"""A ROI that reads its picture from a Picture edits box (``crop:N``) instead of the plain frame.

The ROI is cut from the box's output: the picture after all the box's steps (crops, a followed detector target,
filters). The ROI's rectangle is then a fraction of that edited picture, not of the whole frame. A picture on which a
following crop has no box (the detector found nothing there) has no ROI picture: no vectors, scores or thumbnail, like
a detector-anchored ROI. Scores, thumbnails and detectors that read the ROI see the edited pixels.

Stored in the camera setting ``roi.input.<feature>`` as ``{"box": "crop:N"}``; the ``rois`` table is unchanged.
A ROI is either anchored to a detector or reads a Picture edits box, not both.
"""
from __future__ import annotations

import hashlib
import json

import datamodel
import db
import flow

KEY_PREFIX = "roi.input."


class RoiInputError(ValueError):
    """The ROI cannot read that box."""


def _key(feature: str) -> str:
    return f"{KEY_PREFIX}{feature}"


def stored_input(camera: str, feature: str, con=None) -> dict | None:
    """The input a ROI was given by a line from a Picture edits box (``{"box": id}``), or ``None``. Reads through ``con`` when the
    caller holds one. What the chain draws: it does not know the cut-out a Classifier gets through a Dedup box (``get_input``).

    A Dedup box (``dedup:N``) has no setting of its own: the Picture edits box a line comes from is its input."""
    if flow.kind_of(feature) == "dedup":
        graph = flow.load_graph(camera)
        parent = flow.parent_of(graph, feature) if feature in graph["nodes"] else None
        return {"box": parent} if parent and flow.kind_of(parent) == "crop" else None
    if con is None:
        raw = db.get_setting(camera, _key(feature))
    else:
        row = con.execute("SELECT value FROM settings WHERE camera=? AND key=?", (camera, _key(feature))).fetchone()
        raw = row["value"] if row else None
    if not raw:
        return None
    try:
        data = json.loads(raw)
    except (ValueError, TypeError):
        return None
    return data if isinstance(data, dict) and isinstance(data.get("box"), str) else None


def _raw(camera: str, feature: str, con=None) -> dict | None:
    raw = _setting(camera, _key(feature), con)
    try:
        data = json.loads(raw) if isinstance(raw, str) and raw else None
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def _setting(camera: str, key: str, con=None) -> str | None:
    if con is None:
        return db.get_setting(camera, key)
    row = con.execute("SELECT value FROM settings WHERE camera=? AND key=?", (camera, key)).fetchone()
    return row["value"] if row else None


def _boxes(raw, single: bool = False) -> list[str]:
    """Box ids out of a setting: a JSON list, or (``single``) one bare id as older versions stored it."""
    if not isinstance(raw, str) or not raw:
        return []
    if not raw.startswith("["):
        return [raw] if single else []
    try:
        parsed = json.loads(raw)
    except ValueError:
        return []
    return [b for b in parsed if isinstance(b, str)] if isinstance(parsed, list) else []


def _feeding(camera: str, feature: str, con=None) -> list[str]:
    """The Dedup boxes feeding a Classifier: its plain inputs, the Muted dot ones and the ones with a line into a class dot."""
    boxes = _boxes(_setting(camera, f"{db.DEDUP_INPUT_KEY}{feature}", con), single=True)
    boxes += _boxes(_setting(camera, f"{db.DEDUP_MUTED_KEY}{feature}", con))
    raw = _setting(camera, f"{db.CLASS_LINES_KEY}{feature}", con)
    try:
        lines = json.loads(raw) if isinstance(raw, str) and raw else []
    except ValueError:
        lines = []
    for line in lines if isinstance(lines, list) else []:
        other = line.get("box") if isinstance(line, dict) else None
        if isinstance(other, str) and other.startswith("dedup:"):
            boxes.append(other)
    return list(dict.fromkeys(boxes))


def whole_chosen(camera: str, feature: str, con=None) -> bool:
    """The Classifier was told to use the whole picture although a Picture edits box lies above its Dedup box."""
    return bool((_raw(camera, feature, con) or {}).get("whole"))


def through_dedup(camera: str, feature: str, con=None) -> dict | None:
    """The Picture edits box whose cut-out reaches a Classifier through the Dedup boxes feeding it: ``{"box": "crop:N", "via":
    "dedup:M"}``, or ``None`` when no Dedup box feeds it, a box has no Picture edits box above it (Dedup boxes may be chained), or the
    boxes disagree. A Classifier that follows a detector never has one."""
    if flow.kind_of(feature) == "dedup":
        return None
    feeding = _feeding(camera, feature, con)
    if not feeding:
        return None
    import anchor  # noqa: PLC0415

    if anchor.get_anchor(camera, feature, con):
        return None
    graph = flow.load_graph(camera)
    found: set[tuple[str, str]] = set()
    for box in dict.fromkeys(feeding):
        cur, seen = box, set()
        while flow.kind_of(cur) == "dedup" and cur in graph["nodes"] and cur not in seen:
            seen.add(cur)
            parent = flow.parent_of(graph, cur)
            if parent and flow.kind_of(parent) == "crop":
                found.add((parent, box))
                break
            cur = parent or ""
        else:
            return None  # this box does not stand behind a Picture edits box
    crops = {c for c, _ in found}
    if len(crops) != 1:
        return None
    return {"box": next(iter(crops)), "via": sorted(b for _, b in found)[0]}


def get_input(camera: str, feature: str, con=None) -> dict | None:
    """The Picture edits box a ROI is cut from: its own line (``stored_input``), else the one above the Dedup box that feeds it
    (v1.188.0: the cut-out follows the pictures through the Dedup box), unless the whole picture was chosen for it."""
    stored = stored_input(camera, feature, con)
    if stored or flow.kind_of(feature) == "dedup" or whole_chosen(camera, feature, con):
        return stored
    found = through_dedup(camera, feature, con)
    return {"box": found["box"]} if found else None


def set_whole(camera: str, feature: str, whole: bool) -> None:
    """Choose the whole picture for a Classifier whose cut-out would come through a Dedup box (``False``: back to the cut-out)."""
    if whole:
        db.set_setting(camera, _key(feature), json.dumps({"whole": True}))
    elif whole_chosen(camera, feature):
        clear_input(camera, feature)


def clear_input(camera: str, feature: str) -> None:
    con = db.connect()
    try:
        con.execute("DELETE FROM settings WHERE camera=? AND key=?", (camera, _key(feature)))
        con.commit()
    finally:
        con.close()


def all_inputs(camera: str) -> dict[str, str]:
    """feature -> box id for every ROI of the camera that reads a box."""
    out = {}
    for roi in datamodel.load_rois(camera):
        spec = stored_input(camera, roi.name)
        if spec:
            out[roi.name] = spec["box"]
    return out


def drop_for_box(camera: str, box: str) -> list[str]:
    """Forget the inputs on a box that was deleted; returns the ROIs that read the whole picture again."""
    freed = []
    for feature, b in all_inputs(camera).items():
        if b == box:
            clear_input(camera, feature)
            freed.append(feature)
    return freed


def problem(graph: dict, box: str) -> str | None:
    """Why a ROI cannot read ``box`` in ``graph`` (``None`` when it can)."""
    if box not in graph["nodes"] or flow.kind_of(box) != "crop":
        return "that is not a Picture edits box."
    return None


def set_input(camera: str, feature: str, box: str) -> dict:
    roi = datamodel.get_roi(camera, feature)
    if roi is None:
        raise RoiInputError(f"Unknown ROI: {feature}")
    import anchor  # noqa: PLC0415

    if anchor.get_anchor(camera, feature):
        raise RoiInputError(f"{feature} is anchored to a detector; remove that arrow first.")
    why = problem(flow.load_graph(camera), box)
    if why:
        raise RoiInputError(f"{feature} cannot read {box}: {why}")
    if not stored_input(camera, feature):  # its rectangle was drawn on the whole frame: start from the whole edited picture
        rois = datamodel.load_rois(camera)
        for r in rois:
            if r.name == feature:
                r.x, r.y, r.w, r.h = 0.0, 0.0, 1.0, 1.0
        datamodel.save_rois(camera, rois)
    spec = {"box": box}
    db.set_setting(camera, _key(feature), json.dumps(spec))
    return spec


def _rects(camera: str, feature: str, graph: dict | None = None) -> list | None:
    spec = get_input(camera, feature)
    if not spec:
        return None
    graph = graph or flow.load_graph(camera)
    if problem(graph, spec["box"]):
        return None  # the box is gone (deleting it frees the ROI, so this is only a stale read)
    return flow.output_rects(graph, spec["box"])


def edited(camera: str, feature: str, image, frame: str):
    """``image`` (the whole frame ``frame``) after the ROI's input box; unchanged when it has none. Raises
    ``FileNotFoundError`` when a following crop has no box on this picture (callers treat that as "no picture")."""
    if flow.kind_of(feature) == "dedup":  # a Dedup box with a view of its own (v1.138.0): the chosen part, original pixels
        import dedup_view  # noqa: PLC0415

        viewed = dedup_view.cut(camera, feature, image, frame)
        if viewed is not None:
            return viewed
    rects = _rects(camera, feature)
    if rects is None:
        return image
    try:
        return flow.apply_rects(image, rects, flow._found_for(camera, rects, frame))[0]
    except flow.NoCrop as exc:
        raise FileNotFoundError(str(exc)) from exc


def rule_key(camera: str, feature: str, con=None) -> str:
    """Part of the ROI's cache key: changes when the box's steps (or a followed detector) change. Empty without an input."""
    spec = get_input(camera, feature, con)
    if not spec:
        if flow.kind_of(feature) == "dedup":
            import dedup_view  # noqa: PLC0415

            return dedup_view.rule_key(camera, feature)  # the view a Dedup box chose itself ("" without one)
        return ""
    graph = flow.load_graph(camera)
    rects = _rects(camera, feature, graph) or []
    material = [
        {**r, "sig": flow.signature(graph, flow.step_follow(r)["detector"])} if flow.step_follow(r) and flow.step_follow(r)["detector"] in graph["nodes"] else r
        for r in rects
    ]
    return "pe=" + hashlib.sha1(json.dumps(material, sort_keys=True, default=str).encode()).hexdigest()[:12]


def tuple_part(camera: str, feature: str) -> str:
    """The sixth element of a thumbnail's ROI tuple (empty without an input): camera, feature and the rule key."""
    key = rule_key(camera, feature)
    return f"{camera}\t{feature}\t{key}" if key else ""


def edited_for_tuple(part: str, image, frame: str):
    camera, feature, _ = part.split("\t")
    return edited(camera, feature, image, frame)
