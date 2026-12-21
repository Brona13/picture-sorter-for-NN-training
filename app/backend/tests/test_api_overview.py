from __future__ import annotations

import labels
from tests.api_helpers import ApiTestCase, write_frames

BOX = {"x": 0.1, "y": 0.2, "w": 0.3, "h": 0.4}


class OverviewApiTests(ApiTestCase):
    def test_no_cameras(self) -> None:
        self.assertEqual(self.client.get("/api/overview").json(), {"cameras": []})

    def test_cameras_with_picture_frame_and_counts(self) -> None:
        frames = write_frames("camA", 3)
        write_frames("camB", 1)
        self.client.put("/api/cameras/camA/rois", json={**BOX, "name": "seal"})
        body = self.client.get("/api/overview").json()
        a, b = body["cameras"]
        self.assertEqual((a["camera"], a["frame_count"], a["picture_frame"]), ("camA", 3, frames[0]))
        self.assertEqual(a["kpis"], {"pictures": 3, "labeled": 0, "goldens": 0, "versions": 0, "rois": 1})
        self.assertEqual(b["kpis"]["rois"], 0)
        self.assertNotIn("rois", a)  # the heavy per-ROI part is gone
        self.assertNotIn("flow", a)
        self.assertNotIn("verdicts", a)

    def test_kpis_count_labels_goldens_and_versions(self) -> None:
        frames = write_frames("camA", 4)
        self.client.put("/api/cameras/camA/rois", json={**BOX, "name": "seal"})
        labels.set_label("camA", "seal", frames[0], "OK")
        labels.set_label("camA", "seal", frames[1], "NG")
        labels.mark_golden("camA", "seal", frames[0], "OK")
        kpis = self.client.get("/api/overview").json()["cameras"][0]["kpis"]
        self.assertEqual((kpis["pictures"], kpis["labeled"], kpis["goldens"], kpis["versions"]), (4, 2, 1, 0))

    def test_reference_frame_is_the_picture(self) -> None:
        frames = write_frames("camA", 3)
        self.client.put("/api/cameras/camA/reference-frame", json={"frame": frames[2]})
        self.assertEqual(self.client.get("/api/overview").json()["cameras"][0]["picture_frame"], frames[2])

    def test_last_used_is_the_newest_work_on_the_camera(self) -> None:
        frames = write_frames("camA", 2)
        write_frames("camB", 1)
        self.client.put("/api/cameras/camA/rois", json={**BOX, "name": "seal"})
        before = {c["camera"]: c["last_used"] for c in self.client.get("/api/overview").json()["cameras"]}
        self.assertIsNotNone(before["camA"])  # a ROI was drawn
        labels.set_label("camA", "seal", frames[0], "OK")
        after = {c["camera"]: c["last_used"] for c in self.client.get("/api/overview").json()["cameras"]}
        self.assertGreaterEqual(after["camA"], before["camA"])
        self.assertEqual(after["camB"], before["camB"])  # untouched

    def test_last_used_is_none_for_a_camera_with_no_work(self) -> None:
        from api.overview_api import last_used

        self.assertIsNone(last_used("nobody"))
