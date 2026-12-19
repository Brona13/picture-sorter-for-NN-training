"""Split simulation of a step-2 Classifier (v1.175.0): the data, the stored result, the history and the three routes.

The Classifier's labels, goldens, mutes and embeddings are mocked (synthetic embeddings with a known answer); the settings store, the
job registry and the router are real, on temporary directories."""
from __future__ import annotations

import json
import unittest
from contextlib import ExitStack
from unittest import mock

import db
import labels
import split_job
import split_simulation as ss
from tests.api_helpers import ApiTestCase, wait_for_job
from tests.test_split_simulation import two_classes

CAM, FEAT = "camA", "seal"


class World:
    """20 OK and 10 NG pictures with embeddings; goldens: the first 8 OK and the first 6 NG. Mutable, so a test can change it."""

    def __init__(self):
        self.frames, self.matrix, self.labels = two_classes(20, 10, noise=0.3, seed=3)
        self.goldens = {"OK": [f"OK{i:03d}.png" for i in range(8)], "NG": [f"NG{i:03d}.png" for i in range(6)]}
        self.muted: set[str] = set()
        self.backbone: str | None = "resnet50"
        self.row = {f: i for i, f in enumerate(self.frames)}

    def fetch(self, camera, feature, frames, backbone, progress_cb=None):
        kept = [f for f in frames if f in self.row]
        if progress_cb:
            progress_cb(len(kept), len(kept))
        return kept, self.matrix[[self.row[f] for f in kept]]

    def patches(self):
        return [
            mock.patch.object(labels, "current_labels", side_effect=lambda c, f: dict(self.labels)),
            mock.patch.object(labels, "current_goldens", side_effect=lambda c, f: {k: list(v) for k, v in self.goldens.items() if v}),
            mock.patch.object(db, "muted_frames", side_effect=lambda c, f: set(self.muted)),
            mock.patch.object(split_job.dedup, "fetch_embeddings", side_effect=self.fetch),
            mock.patch.object(split_job.suggest_goldens, "_diversity_backbone", side_effect=lambda: self.backbone),
        ]


class JobCase(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.world = World()
        stack = ExitStack()
        self.addCleanup(stack.close)
        for p in self.world.patches():
            stack.enter_context(p)


class ComputeTests(JobCase):
    def test_the_goldens_are_the_exported_set_and_the_rest_is_the_pool(self):
        out = split_job.compute(CAM, FEAT, runs=10, seed=1)
        self.assertTrue(out["available"])
        sim = out["simulation"]
        self.assertEqual(sim["exported"], 14)
        self.assertEqual(sim["pool"], 16)
        self.assertEqual({c: v["exported"] for c, v in sim["classes"].items()}, {"NG": 6, "OK": 8})
        self.assertEqual(sim["runs"], 10)
        golden = {f for fs in self.world.goldens.values() for f in fs}
        self.assertEqual(set(sim["pictures"]), golden)
        offered = {e["frame"] for e in out["extras"]["offered"]}
        self.assertTrue(offered and not offered & golden)
        self.assertEqual(len(offered), out["extras"]["count"])
        self.assertEqual(out["extras"]["count"], 2)                      # about 11% of 14
        for t in out["extras"]["twins"]:                                 # look-alikes of missed goldens, never an exported picture
            self.assertIn(t["twin_of"], out["simulation"]["pictures"])
            self.assertNotIn(t["frame"], out["simulation"]["pictures"])
            self.assertLessEqual(len(out["extras"]["twins"]), out["extras"]["count"])

    def test_without_the_pool_no_pool_numbers(self):
        out = split_job.compute(CAM, FEAT, runs=10, use_pool=False)
        self.assertEqual(out["simulation"]["pool"], 0)
        self.assertIsNone(out["simulation"]["classes"]["OK"]["pool"]["typical"])

    def test_the_same_seed_gives_the_same_answer(self):
        a = split_job.compute(CAM, FEAT, runs=10, seed=4)
        b = split_job.compute(CAM, FEAT, runs=10, seed=4)
        for r in (a, b):
            r.pop("at")
        self.assertEqual(a, b)

    def test_muted_pictures_are_left_out_everywhere(self):
        self.world.muted = {"OK019.png", "NG009.png", "OK000.png"}        # two pool pictures and one golden
        out = split_job.compute(CAM, FEAT, runs=10)
        self.assertEqual(out["simulation"]["exported"], 13)
        self.assertEqual(out["simulation"]["pool"], 14)
        listed = {e["frame"] for v in out["extras"]["ranked"].values() for e in v}
        self.assertFalse(listed & self.world.muted)

    def test_it_says_why_it_cannot_run(self):
        self.world.backbone = None
        self.assertEqual(split_job.compute(CAM, FEAT)["reason"], "no_embedding")
        self.world.backbone = "resnet50"
        self.world.goldens = {"OK": ["OK000.png", "OK001.png"], "NG": []}
        out = split_job.compute(CAM, FEAT)
        self.assertEqual((out["available"], out["reason"]), (False, "need_goldens"))

    def test_runs_out_of_range_is_refused(self):
        for bad in (split_job.RUNS_MIN - 1, split_job.RUNS_MAX + 1):
            with self.assertRaises(ValueError):
                split_job.compute(CAM, FEAT, runs=bad)

    def test_progress_names_its_phases(self):
        seen = []
        split_job.compute(CAM, FEAT, runs=7, progress=lambda p, d, t: seen.append((p, d, t)))
        self.assertEqual(seen[0][0], "embedding")
        self.assertEqual(seen[-1], ("simulating", 7, 7))

    def test_the_signature_changes_with_goldens_labels_and_mutes(self):
        base = split_job.compute(CAM, FEAT, runs=5)["signature"]
        self.world.goldens["OK"].append("OK010.png")
        with_golden = split_job.compute(CAM, FEAT, runs=5)["signature"]
        self.world.muted = {"OK019.png"}
        with_mute = split_job.compute(CAM, FEAT, runs=5)["signature"]
        self.assertEqual(len({base, with_golden, with_mute}), 3)


class StoreTests(JobCase):
    def stored(self, **kw):
        result = split_job.compute(CAM, FEAT, runs=kw.pop("runs", 10), **kw)
        return result, split_job.store(CAM, FEAT, result)

    def test_status_before_any_run(self):
        st = split_job.status(CAM, FEAT)
        self.assertTrue(st["ready"])
        self.assertEqual((st["exported"], st["pool"], st["goldens"]), (14, 16, {"OK": 8, "NG": 6}))
        self.assertIsNone(st["result"])
        self.assertIsNone(st["stale"])
        self.assertEqual(st["history"], [])
        self.assertEqual(st["defaults"]["runs"], 50)

    def test_a_stored_result_is_fresh_until_something_changes(self):
        self.stored()
        self.assertIs(split_job.status(CAM, FEAT)["stale"], False)
        self.world.goldens["NG"].append("NG006.png")
        self.assertIs(split_job.status(CAM, FEAT)["stale"], True)

    def test_the_same_round_replaces_the_last_a_new_golden_set_adds_one(self):
        _, h = self.stored()
        self.assertEqual(len(h), 1)
        _, h = self.stored()
        self.assertEqual(len(h), 1)
        self.world.goldens["NG"].append("NG006.png")
        _, h = self.stored()
        self.assertEqual([r["exported"] for r in h], [14, 15])
        _, h = self.stored(seed=9)                                        # other seed = other round
        self.assertEqual(len(h), 3)

    def test_a_round_keeps_what_the_trend_needs(self):
        _, h = self.stored()
        line = h[0]["classes"]["NG"]
        self.assertEqual(set(line), {"exported", "too_small", "worst", "typical", "gap", "pool_typical", "pool_gap"})
        self.assertEqual(line["exported"], 6)

    def test_the_history_is_capped(self):
        for i in range(split_job.MAX_HISTORY + 5):
            self.stored(seed=i)
        self.assertEqual(len(split_job.load(CAM, FEAT)["history"]), split_job.MAX_HISTORY)

    def test_an_unreadable_store_is_an_empty_one(self):
        db.set_setting(CAM, split_job._key(FEAT), "{not json")
        self.assertEqual(split_job.load(CAM, FEAT), {"result": None, "history": []})

    def test_clear_forgets_everything(self):
        self.stored()
        split_job.clear(CAM, FEAT)
        self.assertEqual(split_job.load(CAM, FEAT), {"result": None, "history": []})

    def test_deleting_the_classifier_forgets_the_result_and_the_history(self):
        self.stored()
        self.assertGreaterEqual(db.forget_feature_settings(CAM, FEAT), 1)
        self.assertEqual(split_job.load(CAM, FEAT), {"result": None, "history": []})

    def test_the_stored_row_is_json(self):
        self.stored()
        data = json.loads(db.get_setting(CAM, split_job._key(FEAT)))
        self.assertEqual(set(data), {"result", "history"})


class RouteTests(JobCase):
    def setUp(self):
        super().setUp()
        from api import split_api

        self.step = 2
        for p in (
            mock.patch.object(split_api, "require_feature"),
            mock.patch.object(split_api.flow, "roi_step", side_effect=lambda c, f: self.step),
        ):
            p.start()
            self.addCleanup(p.stop)
        self.url = f"/api/cameras/{CAM}/classify/split"

    def run_job(self, **body):
        r = self.client.post(self.url, json={"feature": FEAT, **body})
        self.assertEqual(r.status_code, 202, r.text)
        return wait_for_job(self.client, r.json()["id"])

    def test_only_a_step_two_classifier(self):
        self.step = 1
        self.assertEqual(self.client.get(self.url, params={"feature": FEAT}).status_code, 409)
        self.assertEqual(self.client.post(self.url, json={"feature": FEAT}).status_code, 409)
        self.assertEqual(self.client.delete(self.url, params={"feature": FEAT}).status_code, 409)

    def test_state_run_state_clear(self):
        before = self.client.get(self.url, params={"feature": FEAT}).json()
        self.assertTrue(before["ready"])
        self.assertIsNone(before["result"])
        job = self.run_job(runs=10)
        self.assertEqual(job["status"], "done", job)
        self.assertEqual(job["kind"], "split_simulation")
        self.assertTrue(job["result"]["available"])
        self.assertEqual(len(job["result"]["history"]), 1)
        after = self.client.get(self.url, params={"feature": FEAT}).json()
        self.assertEqual(after["result"]["simulation"]["runs"], 10)
        self.assertIs(after["stale"], False)
        self.assertEqual(len(after["history"]), 1)
        self.assertEqual(self.client.delete(self.url, params={"feature": FEAT}).json(), {"cleared": True})
        self.assertIsNone(self.client.get(self.url, params={"feature": FEAT}).json()["result"])

    def test_a_new_golden_makes_the_result_stale_and_the_next_run_a_new_round(self):
        self.run_job(runs=10)
        self.world.goldens["OK"].append("OK010.png")
        self.assertIs(self.client.get(self.url, params={"feature": FEAT}).json()["stale"], True)
        self.run_job(runs=10)
        state = self.client.get(self.url, params={"feature": FEAT}).json()
        self.assertIs(state["stale"], False)
        self.assertEqual([r["exported"] for r in state["history"]], [14, 15])

    def test_a_run_that_cannot_run_stores_nothing(self):
        self.world.goldens = {"OK": ["OK000.png"], "NG": []}
        job = self.run_job(runs=10)
        self.assertEqual(job["status"], "done")
        self.assertEqual((job["result"]["available"], job["result"]["reason"]), (False, "need_goldens"))
        state = self.client.get(self.url, params={"feature": FEAT}).json()
        self.assertFalse(state["ready"])
        self.assertIsNone(state["result"])

    def test_bad_numbers_are_422(self):
        for body in ({"runs": 1}, {"runs": 501}, {"seed": -1}):
            self.assertEqual(self.client.post(self.url, json={"feature": FEAT, **body}).status_code, 422, body)


if __name__ == "__main__":
    unittest.main()
