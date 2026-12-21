"""Pictures removed at Ingest are hidden in every module, even the bin; nothing is deleted."""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

import config
import datamodel
import db
import ingest
import labels
from roi import ROI
from tests.api_helpers import ApiTestCase, write_frames

CAM = "camR"


class IngestRemovalTests(ApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.frames = write_frames(CAM, 4)
        datamodel.save_rois(CAM, [ROI("seal", 0, 0, 1, 1)])
        for f in self.frames[:3]:
            labels.set_label(CAM, "seal", f, "OK")
        self.base = f"/api/cameras/{CAM}/ingest"

    def test_the_overview_has_a_size_and_a_time_for_every_picture(self) -> None:
        rows = self.client.get(f"{self.base}/overview").json()["frames"]
        self.assertEqual(sorted(r["frame"] for r in rows), sorted(self.frames))
        self.assertTrue(all(r["width"] and r["height"] and r["created"] and r["removed"] is False for r in rows))

    def test_a_removed_picture_vanishes_from_the_modules_but_stays_on_disk_with_its_label(self) -> None:
        gone = self.frames[0]
        r = self.client.post(f"{self.base}/remove", json={"frames": [gone]})
        self.assertEqual(r.json(), {"removed": 1})
        self.assertNotIn(gone, [p.name for p in datamodel.list_unsorted(CAM)])
        self.assertIn(gone, [p.name for p in datamodel.list_unsorted(CAM, include_removed=True)])
        self.assertTrue((datamodel.unsorted_dir(CAM) / gone).exists())  # the source frame is untouched
        self.assertNotIn(gone, labels.current_labels(CAM, "seal"))  # counts, exports and versions do not see it
        self.assertNotIn(gone, db.deleted_frames_of(CAM))  # and it is not in the bin either
        self.assertNotIn(gone, [x["frame"] for x in self.client.get(f"{self.base}/frames").json()["frames"]])
        self.assertEqual(self.client.post(f"{self.base}/bring-back", json={"frames": [gone]}).json(), {"restored": 1})
        self.assertEqual(labels.current_labels(CAM, "seal")[gone], "OK")  # the label came back with it

    def test_keep_only_removes_every_other_picture_in_use(self) -> None:
        r = self.client.post(f"{self.base}/keep-only", json={"frames": self.frames[:1]})
        self.assertEqual(r.json(), {"removed": 3})
        self.assertEqual([p.name for p in datamodel.list_unsorted(CAM)], self.frames[:1])

    def test_unknown_pictures_are_skipped_and_the_known_ones_still_handled(self) -> None:
        r = self.client.post(f"{self.base}/remove", json={"frames": ["nope.png", self.frames[0]]})
        self.assertEqual((r.status_code, r.json()), (200, {"removed": 1}))
        self.assertEqual(self.client.post(f"{self.base}/remove", json={"frames": ["nope.png"]}).json(), {"removed": 0})
        self.assertEqual(self.client.post(f"{self.base}/bring-back", json={"frames": ["nope.png", self.frames[0]]}).json(), {"restored": 1})

    def test_a_catalog_rebuild_keeps_the_removal_and_the_sizes(self) -> None:
        self.client.get(f"{self.base}/overview")
        self.client.post(f"{self.base}/remove", json={"frames": [self.frames[1]]})
        ingest.rebuild_index(CAM)
        rows = {r["frame"]: r for r in db.frame_rows(CAM)}
        self.assertIsNotNone(rows[self.frames[1]]["removed"])
        self.assertTrue(rows[self.frames[0]]["width"])


class IngestDeleteFromDiskTests(ApiTestCase):
    """Delete from disk (v1.179.0): the app's copy goes for good, with everything stored about it; a frozen picture is refused."""

    def setUp(self) -> None:
        super().setUp()
        self.frames = write_frames(CAM, 4)
        datamodel.save_rois(CAM, [ROI("seal", 0, 0, 1, 1)])
        for f in self.frames:
            labels.set_label(CAM, "seal", f, "OK")
        labels.mark_golden(CAM, "seal", self.frames[0], "OK")
        self.base = f"/api/cameras/{CAM}/ingest"

    def test_the_file_and_everything_stored_about_it_go(self) -> None:
        gone, kept = self.frames[0], self.frames[1]
        r = self.client.post(f"{self.base}/delete-files", json={"frames": [gone]})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((r.json()["deleted"], r.json()["failed"]), (1, []))
        self.assertFalse((datamodel.unsorted_dir(CAM) / gone).exists())
        self.assertTrue((datamodel.unsorted_dir(CAM) / kept).exists())
        self.assertNotIn(gone, [x["frame"] for x in db.frame_rows(CAM)])
        self.assertNotIn(gone, labels.current_labels(CAM, "seal"))
        self.assertNotIn(gone, labels.current_goldens(CAM, "seal").get("OK", []))
        self.assertEqual(labels.current_labels(CAM, "seal")[kept], "OK")

    def test_a_removed_picture_can_be_deleted_from_disk_too(self) -> None:
        gone = self.frames[2]
        self.client.post(f"{self.base}/remove", json={"frames": [gone]})
        self.assertEqual(self.client.post(f"{self.base}/delete-files", json={"frames": [gone]}).json()["deleted"], 1)
        self.assertFalse((datamodel.unsorted_dir(CAM) / gone).exists())
        self.assertNotIn(gone, [x["frame"] for x in db.frame_rows(CAM)])

    def test_a_dry_run_changes_nothing(self) -> None:
        r = self.client.post(f"{self.base}/delete-files", json={"frames": self.frames[:2], "dry_run": True})
        self.assertEqual((r.json()["count"], r.json()["blocked"]), (2, 0))
        self.assertTrue(all((datamodel.unsorted_dir(CAM) / f).exists() for f in self.frames))
        self.assertEqual(len(db.frame_rows(CAM)), 4)

    def test_a_picture_in_a_version_is_refused_and_nothing_is_deleted(self) -> None:
        import versions  # noqa: PLC0415

        versions.freeze(CAM, "seal", "v")
        in_version = set(x["frame"] for x in self._version_items())
        self.assertTrue(in_version)
        pick = [next(iter(in_version)), *[f for f in self.frames if f not in in_version][:1]]
        dry = self.client.post(f"{self.base}/delete-files", json={"frames": pick, "dry_run": True}).json()
        self.assertEqual(dry["blocked"], 1)
        r = self.client.post(f"{self.base}/delete-files", json={"frames": pick})
        self.assertEqual(r.status_code, 409, r.text)
        self.assertIn("Nothing was deleted", r.text)
        self.assertTrue(all((datamodel.unsorted_dir(CAM) / f).exists() for f in pick))
        self.assertEqual(len(db.frame_rows(CAM)), 4)

    def _version_items(self) -> list[dict]:
        con = db.connect()
        try:
            return [dict(r) for r in con.execute("SELECT i.frame FROM version_items i JOIN versions v ON v.id=i.version_id WHERE v.camera=?", (CAM,))]
        finally:
            con.close()

    def test_an_unknown_picture_is_skipped_and_the_same_picture_can_be_ingested_again(self) -> None:
        r = self.client.post(f"{self.base}/delete-files", json={"frames": ["nope.png"]})
        self.assertEqual((r.status_code, r.json()["deleted"]), (200, 0))
        gone = self.frames[3]
        path = datamodel.unsorted_dir(CAM) / gone
        data = path.read_bytes()
        self.client.post(f"{self.base}/delete-files", json={"frames": [gone]})
        path.write_bytes(data)  # the same content again: with its row gone, the catalog takes it as new
        ingest.rebuild_index(CAM)
        self.assertIn(gone, [x["frame"] for x in db.frame_rows(CAM)])


class RebuildTests(unittest.TestCase):
    def test_a_rebuild_tells_which_picture_it_is_on(self) -> None:
        from tests.api_helpers import write_frames  # noqa: PLC0415

        with tempfile.TemporaryDirectory() as tmp:
            old = (config.CAMERAS_ROOT, config.DATA_DIR)
            config.CAMERAS_ROOT, config.DATA_DIR = Path(tmp) / "c", Path(tmp) / "d"
            try:
                write_frames("camA", 3)
                seen: list = []
                ingest.rebuild_index("camA", progress_cb=seen.append)
            finally:
                config.CAMERAS_ROOT, config.DATA_DIR = old
        self.assertEqual([p.phase for p in seen], ["hashing"] * 3 + ["persistence"])
        self.assertIn("frame_000.png", seen[0].detail)
