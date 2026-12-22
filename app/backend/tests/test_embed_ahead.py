"""Embeddings calculated in the background before they are asked for (v1.188.0)."""
from __future__ import annotations

import unittest
from unittest import mock

from api import embed_ahead_api as ahead
from api import jobs

PLAN = [("dedup:1", "resnet50", [f"a{i}.png" for i in range(150)]), ("dedup:2", "resnet18", [f"b{i}.png" for i in range(10)])]


class EmbedAheadTests(unittest.TestCase):
    def setUp(self) -> None:
        ahead._state.clear()

    def test_every_box_is_done_in_groups_and_the_state_counts_all_pictures(self) -> None:
        calls: list[tuple[str, str, int]] = []

        def fetch(camera, feature, frames, method, progress):
            calls.append((feature, method, len(frames)))
            progress(len(frames), len(frames))

        with mock.patch.object(ahead, "_plan", return_value=PLAN), mock.patch.object(ahead.dedup, "fetch_embeddings", fetch), \
                mock.patch.object(jobs.registry, "waiting", return_value=0):
            ahead._set("camA", state=ahead.QUEUED)
            seen: list[dict] = []
            out = ahead._work("camA", seen.append)
        self.assertEqual(out, {"embedded": 160})
        self.assertEqual(calls, [("dedup:1", "resnet50", 64), ("dedup:1", "resnet50", 64), ("dedup:1", "resnet50", 22), ("dedup:2", "resnet18", 10)])
        self.assertEqual(ahead.status("camA"), {"state": ahead.DONE, "done": 160, "total": 160, "box": "", "error": None})
        self.assertEqual(seen[-1], {"phase": "embedding", "done": 160, "total": 160})

    def test_it_gives_way_to_a_job_the_person_queued_and_continues_behind_it(self) -> None:
        calls: list[int] = []
        waiting = iter([0, 1])  # nothing waits before the first group; a job waits before the second

        def fetch(camera, feature, frames, method, progress):
            calls.append(len(frames))
            progress(len(frames), len(frames))

        with mock.patch.object(ahead, "_plan", return_value=PLAN), mock.patch.object(ahead.dedup, "fetch_embeddings", fetch), \
                mock.patch.object(jobs.registry, "waiting", lambda: next(waiting)), mock.patch.object(ahead, "_continue") as cont:
            out = ahead._work("camA", lambda p: None)
        self.assertEqual(out, {"yielded": True})
        self.assertEqual(calls, [64])
        cont.assert_called_once_with("camA")
        self.assertEqual(ahead.status("camA")["state"], ahead.WAITING)
        self.assertEqual(ahead.status("camA")["done"], 64)

    def test_nothing_is_started_without_an_embedding_to_use(self) -> None:
        with mock.patch.object(ahead.embedding, "backbones", return_value=[]), mock.patch.object(ahead, "_continue") as cont:
            self.assertEqual(ahead.schedule("camA")["state"], ahead.UNAVAILABLE)
        cont.assert_not_called()

    def test_a_running_calculation_is_not_started_twice(self) -> None:
        ahead._set("camA", state=ahead.RUNNING, done=5, total=9)
        with mock.patch.object(ahead.embedding, "backbones", return_value=["resnet50"]), \
                mock.patch.object(ahead.methods_config, "active_backbones", return_value=["resnet50"]), mock.patch.object(ahead, "_continue") as cont:
            self.assertEqual(ahead.schedule("camA")["done"], 5)
        cont.assert_not_called()

    def test_a_failure_is_kept_for_the_page_and_does_not_raise(self) -> None:
        with mock.patch.object(ahead, "_plan", side_effect=RuntimeError("boom")):
            out = ahead._guarded("camA", lambda p: None)
        self.assertEqual(out, {"error": "boom"})
        self.assertEqual(ahead.status("camA")["state"], ahead.ERROR)
        self.assertIn("boom", ahead.status("camA")["error"])


class JobsWaitingTests(unittest.TestCase):
    def test_waiting_counts_the_queued_jobs_only(self) -> None:
        import threading

        reg = jobs.JobRegistry()
        gate = threading.Event()
        reg.submit("demo", "camA", lambda report: gate.wait(5))
        reg.submit("demo", "camA", lambda report: None)
        self.assertEqual(reg.waiting(), 1)
        gate.set()
