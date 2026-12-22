"""Detector-anchored ROI: a ROI whose rectangle follows a box a detector found, per picture.

Two modes (``spec["mode"]``):

* ``box`` - the ROI *is* the found box: the axis-aligned box around the found (possibly turned) example,
  exactly, with no margin (a margin option existed until v1.115.1 and is gone). Nothing is drawn.
* ``rect`` - the user draws the rectangle (the static ROI row) on an exemplar picture (``spec["frame"]``). Where it
  lies relative to the detector's box there (centre offset and size in pixels, plus the detected angle) is read from
  the ROI's *current* rectangle (``effective``), so redrawing it needs no new anchor; the offsets stored with the
  anchor are only a snapshot for when the exemplar's box is gone. On any other picture ``rect_for`` puts the
  rectangle at the same place relative to the box found there; with ``follow_rotation`` the offset turns with the
  detected angle (the crop stays an axis-aligned rectangle: the bounding box of the turned one).

A picture without a box has no rectangle (``None``); there is no fallback to the static rectangle, which would mix
wrong crops into labels and scores. An anchor stored before the modes existed (v1.67.0) has no ``mode`` and reads as
``rect`` with its stored offsets.

Stored in the camera setting ``roi.anchor.<feature>``; the ``rois`` table and ``ROI`` are unchanged.
Angles are degrees, counter-clockwise as seen on screen (the detector's convention), the picture's y axis down.
"""
from __future__ import annotations

import json
import math

import datamodel
import db
import flow
import labels
import rotsearch
from roi import ROI

KEY_PREFIX = "roi.anchor."
MODES = ("box", "rect")


class AnchorError(ValueError):
    """The anchor cannot be set or is not valid."""


def _key(feature: str) -> str:
    return f"{KEY_PREFIX}{feature}"


def get_anchor(camera: str, feature: str, con=None) -> dict | None:
    """The stored anchor of a ROI, or ``None``. Reads through ``con`` when the caller already holds a connection.

    A Dedup box fed by a detector target (v1.99.0) has no setting of its own: the line is its anchor, in mode ``box``
    with no margin (it was 10 % until v1.115.1), so its embeddings are made from exactly the box the detector found."""
    if flow.kind_of(feature) == "dedup":
        graph = flow.load_graph(camera)
        line = next((e for e in graph["edges"] if e["target"] == feature and e.get("point") and flow.kind_of(e["source"]) == "detector"), None)
        if line is None:
            import dedup_box  # noqa: PLC0415

            src = dedup_box.source_of(camera, feature, graph)  # a box reading a Classifier whose pictures are the boxes of a target: same boxes
            spec = get_anchor(camera, src["feature"], con) if src else None
            return spec if spec and group_slots(camera, spec) else None
        return {"detector": line["source"], "target": line["point"], "mode": "box"}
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
    if not (isinstance(data, dict) and data.get("detector") and data.get("target")):
        return None
    data.setdefault("mode", "rect")
    data.pop("margin", None)  # there is no margin any more (v1.116.0): the ROI is exactly the found box
    return data


def clear_anchor(camera: str, feature: str) -> None:
    con = db.connect()
    try:
        con.execute("DELETE FROM settings WHERE camera=? AND key=?", (camera, _key(feature)))
        con.commit()
    finally:
        con.close()
    datamodel.invalidate_product_membership(camera)  # the Classifier's pictures may change (one per found box)


def drop_for_detector(camera: str, detector: str, target: str | None = None) -> list[str]:
    """Forget the anchors on a detector (or on one of its targets) that was deleted; returns the ROIs made static."""
    freed = []
    for roi in datamodel.load_rois(camera):
        spec = get_anchor(camera, roi.name)
        if spec and spec["detector"] == detector and target in (None, spec["target"]):
            clear_anchor(camera, roi.name)
            freed.append(roi.name)
    return freed


def _entry(camera: str, detector: str, target: str, frame_hash: str) -> dict | None:
    """The box the detector stored for this picture, with the crops above the detector (``rects``) it was found in."""
    entry = flow.load_stored(camera, detector)["frames"].get(frame_hash, {}).get(target)
    if not entry:
        return None
    graph = flow.load_graph(camera)
    rects = flow.input_rects(graph, detector) if detector in graph["nodes"] else []
    return {**entry, "rects": rects, **_finder(camera, rects, frame_hash)}


PIXEL_CENTRE = 0.5  # a detector reports the index of the centre pixel; a pixel i covers [i, i + 1] when rectangles are cut


def _finder(camera: str, rects: list, frame_hash: str, finder: "flow.Finder | None" = None) -> dict:
    """``{"found": ...}`` for an entry whose detector sits behind a Crop that follows a detector (else nothing)."""
    if not flow.has_follow(rects):
        return {}
    return {"found": (finder or flow.Finder(camera)).for_frame(frame_hash)}


def _on_frame(entry: dict, img_w: int, img_h: int) -> dict | None:
    """The box in the coordinates of the whole picture (a detector behind a Crop box finds it in the cropped picture),
    as a position in pixel-edge coordinates (the half pixel from pixel indices to pixel edges is added). ``None`` when
    a Crop that follows a detector has no rectangle on this picture."""
    try:
        where = flow.rect_map(entry.get("rects") or [], img_w, img_h, entry.get("found"))
    except flow.NoCrop:
        return None
    x, y = where.point(entry["x"], entry["y"])
    return {**entry, "x": x + PIXEL_CENTRE, "y": y + PIXEL_CENTRE, "angle": float(entry.get("angle", 0.0)) + where.turn}


class Source:
    """The anchoring detector's stored boxes, loaded once (scoring asks for every picture of the camera)."""

    def __init__(self, camera: str, spec: dict) -> None:
        self.target = spec["target"]
        self.slots = group_slots(camera, spec)  # the boxes of a target that looks for several elements: one sample each
        graph = flow.load_graph(camera)
        self.camera = camera
        self.rects = flow.input_rects(graph, spec["detector"]) if spec["detector"] in graph["nodes"] else []
        self.frames = flow.load_stored(camera, spec["detector"])["frames"]
        self.finder = flow.Finder(camera)

    def entry(self, frame_hash: str) -> dict | None:
        """The box on this picture. For a target with several elements the hash is a sample's (``<hash>#<n>``): box n."""
        if self.slots:
            base, number = hash_and_number(frame_hash)
            if number is None or not 1 <= number <= len(self.slots):
                return None  # a plain picture is not a sample of such an anchor
            return self._one(base, self.slots[number - 1])
        return self._one(frame_hash, self.target)

    def _one(self, frame_hash: str, target: str) -> dict | None:
        found = self.frames.get(frame_hash, {}).get(target)
        return {**found, "rects": self.rects, **_finder(self.camera, self.rects, frame_hash, self.finder)} if found else None


def entry_for(camera: str, spec: dict, frame_hash: str, source: "Source | None" = None) -> dict | None:
    """The box the anchoring detector found on this picture (or sample), or ``None``."""
    if source is not None:
        return source.entry(frame_hash)
    slots = group_slots(camera, spec)
    if slots:
        base, number = hash_and_number(frame_hash)
        if number is None or not 1 <= number <= len(slots):
            return None
        return _entry(camera, spec["detector"], slots[number - 1], base)
    return _entry(camera, spec["detector"], spec["target"], frame_hash)


def hash_and_number(frame_hash: str) -> tuple[str, int | None]:
    """``("abc", 2)`` for the hash of sample 2 of picture ``abc`` (``abc#2``); ``(hash, None)`` for a plain picture."""
    base, sep, number = frame_hash.rpartition("#")
    return (base, int(number)) if sep and number.isdigit() else (frame_hash, None)


def _image_size(camera: str, frame: str) -> tuple[int, int]:
    from PIL import Image  # noqa: PLC0415

    with Image.open(datamodel.unsorted_dir(camera) / frame) as picture:
        return picture.size


def effective(camera: str, feature: str, spec: dict, source: "Source | None" = None) -> dict:
    """``spec`` with the offsets of mode ``rect`` read from the ROI's current rectangle on the exemplar picture.
    Falls back to the stored snapshot when the exemplar, its box or the ROI is gone."""
    if spec.get("mode") != "rect" or not spec.get("frame"):
        return spec
    roi = datamodel.get_roi(camera, feature)
    key = labels.hash_map(camera).get(spec["frame"])
    entry = key and (source.entry(key) if source else _entry(camera, spec["detector"], spec["target"], key))
    if roi is None or not entry:
        return spec
    try:
        width, height = _image_size(camera, spec["frame"])
    except OSError:
        return spec
    entry = _on_frame(entry, width, height)
    if entry is None:
        return spec
    return {
        **spec,
        "angle0": float(entry["angle"]),
        "dx": round((roi.x + roi.w / 2) * width - float(entry["x"]), 2),
        "dy": round((roi.y + roi.h / 2) * height - float(entry["y"]), 2),
        "w": round(roi.w * width, 2),
        "h": round(roi.h * height, 2),
    }


def found_box(camera: str, spec: dict, frame: str) -> dict | None:
    """The detector's box on ``frame`` as a rectangle in fractions of that picture (for the ROI editor), or ``None``."""
    key = labels.hash_map(camera).get(frame)
    entry = key and _entry(camera, spec["detector"], spec["target"], key)
    if not entry:
        return None
    width, height = _image_size(camera, frame)
    entry = _on_frame(entry, width, height)
    if entry is None:
        return None
    x0, y0, x1, y1 = rotsearch.Match(entry["x"], entry["y"], entry["angle"], entry.get("score", 1.0), entry["w"], entry["h"]).bbox()
    x0, y0, x1, y1 = max(0.0, x0), max(0.0, y0), min(float(width), x1), min(float(height), y1)
    return {"x": x0 / width, "y": y0 / height, "w": (x1 - x0) / width, "h": (y1 - y0) / height}


def frame_key(spec: dict, entry: dict) -> str:
    """What about the detected box changes the rectangle on this picture (goes behind the frame hash in cache keys)."""
    angle = f",{float(entry['angle']):.2f}" if spec.get("follow_rotation") else ""
    return f"a={float(entry['x']):.2f},{float(entry['y']):.2f}{angle}"


def set_anchor(camera: str, feature: str, detector: str, target: str, frame: str | None = None, *, mode: str = "box",
               follow_rotation: bool = False,
               image_size: tuple[int, int] | None = None) -> dict:
    """Anchor ``feature`` to ``target`` of ``detector``. Mode ``box`` needs nothing more; mode ``rect`` needs ``frame``,
    the exemplar picture the ROI's rectangle is drawn on (the detector must have found the target there).
    ``image_size`` is (width, height) of that picture; read from the file when not given."""
    roi = datamodel.get_roi(camera, feature)
    if roi is None:
        raise AnchorError(f"Unknown ROI: {feature}")
    import roi_input  # noqa: PLC0415

    if roi_input.stored_input(camera, feature):
        raise AnchorError(f"{feature} reads a Picture edits box; remove that arrow first.")
    if mode not in MODES:
        raise AnchorError("The mode is box or rect.")
    graph = flow.load_graph(camera)
    node = graph["nodes"].get(detector)
    if node is None or node["kind"] not in ("detector", "box"):
        raise AnchorError("The anchor must be a detector box or a Box.")
    if node["kind"] == "box":  # a Box gives one rectangle per picture, target "box"
        group = None
        if target != "box":
            raise AnchorError("A Box has one target, box.")
    else:
        group = next((t for t in node["targets"] if t["name"] == target and flow.count_of(t) > 1), None)
        if target not in flow.all_slots(node) and group is None:
            raise AnchorError(f"The detector has no target named {target!r}.")
    if group is not None and mode != "box":
        raise AnchorError(f"{target} has several boxes: they are used together as the found boxes (mode box); pick one numbered box for a rectangle of your own.")
    anchor = {"detector": detector, "target": target, "mode": mode,
              "follow_rotation": bool(follow_rotation)}
    if mode == "rect":
        if not frame:
            raise AnchorError("Pick the picture the rectangle is drawn on.")
        key = labels.hash_map(camera).get(frame)
        if not (key and _entry(camera, detector, target, key)):
            raise AnchorError(f"The detector has not found {target!r} on {frame}; pick a picture where it did.")
        import region  # noqa: PLC0415

        if db.get_setting(camera, region.KEY_PREFIX + feature) == region.AS_IS and (get_anchor(camera, feature) or {}).get("mode") != "rect":
            # A Classifier that had no rectangle starts "my own rectangle" from the found box itself (nothing is invented), and
            # has no region until the user has placed the rectangle and saved it.
            start = found_box(camera, {"detector": detector, "target": target}, frame)
            if start:
                rois = datamodel.load_rois(camera)
                for r in rois:
                    if r.name == feature:
                        r.x, r.y, r.w, r.h = start["x"], start["y"], start["w"], start["h"]
                datamodel.save_rois(camera, rois)
                roi = datamodel.get_roi(camera, feature) or roi
            db.set_setting(camera, region.KEY_PREFIX + feature, region.OWN_PENDING)
        if image_size is not None:  # known size (no file read): compute the snapshot here
            width, height = image_size
            entry = _on_frame(_entry(camera, detector, target, key), width, height)
            if entry is None:
                raise AnchorError(f"The Crop before {detector} has no rectangle on {frame}; pick another picture.")
            anchor.update({
                "angle0": float(entry["angle"]),
                "dx": round((roi.x + roi.w / 2) * width - float(entry["x"]), 2),
                "dy": round((roi.y + roi.h / 2) * height - float(entry["y"]), 2),
                "w": round(roi.w * width, 2),
                "h": round(roi.h * height, 2),
            })
        else:
            anchor.update({k: v for k, v in effective(camera, feature, {**anchor, "frame": frame}).items() if k in ("angle0", "dx", "dy", "w", "h")})
        anchor["frame"] = frame
    db.set_setting(camera, _key(feature), json.dumps(anchor, sort_keys=True))
    datamodel.invalidate_product_membership(camera)
    return get_anchor(camera, feature) or anchor


def group_slots(camera: str, spec: dict) -> list[str] | None:
    """The numbered boxes (``hole 1``, ``hole 2``) of an anchor on a target that looks for several elements: each is a
    sample of the anchored Classifier (``<file>#<n>``, see ``samples.py``); ``None`` when it follows a single box."""
    node = flow.load_graph(camera)["nodes"].get(spec["detector"])
    target = next((t for t in (node or {}).get("targets", []) if t["name"] == spec["target"]), None)
    return flow.slot_names(target) if target and flow.count_of(target) > 1 else None


def rect_for(anchor: dict, entry: dict | None, name: str, img_w: int, img_h: int) -> ROI | None:
    """The anchored rectangle on a picture of ``img_w`` x ``img_h`` where the detector found ``entry``; ``None`` when
    there is no box or the rectangle lies completely outside the picture."""
    if not entry:
        return None
    entry = _on_frame(entry, img_w, img_h)
    if entry is None:
        return None
    if anchor.get("mode") == "box":
        x0, y0, x1, y1 = rotsearch.Match(entry["x"], entry["y"], entry["angle"], entry.get("score", 1.0), entry["w"], entry["h"]).bbox()
        x0, y0, x1, y1 = max(0.0, x0), max(0.0, y0), min(float(img_w), x1), min(float(img_h), y1)  # exactly the found box, cut at the picture's edge
        if x1 - x0 < 1 or y1 - y0 < 1:
            return None
        return ROI(name=name, x=x0 / img_w, y=y0 / img_h, w=(x1 - x0) / img_w, h=(y1 - y0) / img_h)
    dx, dy, w, h = anchor["dx"], anchor["dy"], anchor["w"], anchor["h"]
    if anchor.get("follow_rotation"):
        delta = math.radians(float(entry["angle"]) - float(anchor.get("angle0", 0.0)))
        c, s = math.cos(delta), math.sin(delta)
        dx, dy = dx * c + dy * s, -dx * s + dy * c
        w, h = abs(w * c) + abs(h * s), abs(w * s) + abs(h * c)
    cx, cy = float(entry["x"]) + dx, float(entry["y"]) + dy
    x0, y0 = max(0.0, cx - w / 2), max(0.0, cy - h / 2)
    x1, y1 = min(float(img_w), cx + w / 2), min(float(img_h), cy + h / 2)
    if x1 - x0 < 1 or y1 - y0 < 1:
        return None
    return ROI(name=name, x=x0 / img_w, y=y0 / img_h, w=(x1 - x0) / img_w, h=(y1 - y0) / img_h)


def rule_key(anchor: dict, camera: str) -> str:
    """Identifies the rule and the detector run it follows; goes into the ROI cache key (the per-frame rectangle
    goes into the frame key). In mode ``rect`` the ROI's own rectangle (already in the key) carries the offsets."""
    graph = flow.load_graph(camera)
    sig = flow.signature(graph, anchor["detector"]) if anchor["detector"] in graph["nodes"] else "gone"
    shape = "box:0.0" if anchor.get("mode") == "box" else f"rect:{anchor.get('frame', '')}"
    return f"anchor:{anchor['detector']}:{anchor['target']}:{int(bool(anchor.get('follow_rotation')))}:{shape}:{sig}"
