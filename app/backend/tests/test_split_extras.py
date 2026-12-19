"""Extra pictures for the split simulation (v1.174.2): ranking by how much a picture fills a gap, on hand-made embeddings."""
from __future__ import annotations

import unittest

import numpy as np

import split_extras as se


def vec(angle_deg: float) -> list[float]:
    """A unit vector in the plane: pictures are placed by an angle, so distances are easy to reason about."""
    a = np.radians(angle_deg)
    return [float(np.cos(a)), float(np.sin(a))]


def world(points: dict[str, tuple[str, float]]):
    """frames, matrix, labels from ``{name: (class, angle)}``."""
    frames = list(points)
    matrix = np.array([vec(points[f][1]) for f in frames], dtype=np.float32)
    return frames, matrix, {f: points[f][0] for f in frames}


class RankTests(unittest.TestCase):
    def test_the_farthest_from_the_exported_ones_comes_first(self):
        frames, m, labels = world({
            "base": ("OK", 0), "near": ("OK", 5), "mid": ("OK", 30), "far": ("OK", 60),
            "ng": ("NG", 170),
        })
        out = se.rank(frames=frames, matrix=m, labels=labels, exported=["base", "ng"])
        self.assertEqual([e["frame"] for e in out["OK"]], ["far", "mid", "near"])
        self.assertEqual([e["rank"] for e in out["OK"]], [1, 2, 3])
        self.assertGreater(out["OK"][0]["gap"], out["OK"][1]["gap"])
        self.assertEqual(out["NG"], [])                              # nothing of NG left in the pool

    def test_a_pick_counts_as_exported_for_the_next_one(self):
        # two twins far away and one single at the other side: after one twin, the single beats the second twin.
        frames, m, labels = world({
            "base": ("OK", 0), "twinA": ("OK", 80), "twinB": ("OK", 81), "single": ("OK", -50),
            "ng": ("NG", 170),
        })
        out = se.rank(frames=frames, matrix=m, labels=labels, exported=["base", "ng"])
        order = [e["frame"] for e in out["OK"]]
        self.assertIn(order[0], ("twinA", "twinB"))
        self.assertEqual(order[1], "single")
        self.assertIn(order[2], ("twinA", "twinB"))
        self.assertLess(out["OK"][2]["gap"], 0.01)

    def test_the_gap_is_measured_within_the_class_only(self):
        # "ok_by_ng" sits right on an NG picture, but its gap is to the OK pictures, so it is far from them.
        frames, m, labels = world({
            "base": ("OK", 0), "ng": ("NG", 90), "ok_by_ng": ("OK", 88), "ok_near_base": ("OK", 10),
        })
        out = se.rank(frames=frames, matrix=m, labels=labels, exported=["base", "ng"])
        self.assertEqual([e["frame"] for e in out["OK"]], ["ok_by_ng", "ok_near_base"])

    def test_a_picture_next_to_another_class_is_flagged_suspect(self):
        frames, m, labels = world({
            "base": ("OK", 0), "ng": ("NG", 90), "ok_by_ng": ("OK", 88), "ok_clean": ("OK", 40),
        })
        out = se.rank(frames=frames, matrix=m, labels=labels, exported=["base", "ng"])
        flags = {e["frame"]: e["suspect"] for e in out["OK"]}
        self.assertTrue(flags["ok_by_ng"])
        self.assertFalse(flags["ok_clean"])

    def test_exported_unlabelled_and_unknown_frames_are_not_candidates(self):
        frames, m, labels = world({"base": ("OK", 0), "cand": ("OK", 50), "ng": ("NG", 170), "free": ("OK", 20)})
        del labels["free"]                                           # unlabelled
        out = se.rank(frames=frames, matrix=m, labels=labels, exported=["base", "ng", "ghost"], pool=["cand", "base", "free", "nope"])
        self.assertEqual([e["frame"] for e in out["OK"]], ["cand"])

    def test_the_order_of_the_frames_does_not_decide(self):
        points = {f"p{i}": ("OK", 20) for i in range(5)}             # five identical pictures: pure ties
        points.update({"base": ("OK", 0), "ng": ("NG", 170)})
        f1, m1, l1 = world(points)
        f2, m2, l2 = world(dict(reversed(list(points.items()))))
        a = se.rank(frames=f1, matrix=m1, labels=l1, exported=["base", "ng"])
        b = se.rank(frames=f2, matrix=m2, labels=l2, exported=["base", "ng"])
        self.assertEqual([e["frame"] for e in a["OK"]], [e["frame"] for e in b["OK"]])

    def test_limit_cuts_the_greedy_order(self):
        frames, m, labels = world({"base": ("OK", 0), "a": ("OK", 20), "b": ("OK", 40), "c": ("OK", 60), "ng": ("NG", 170)})
        full = se.rank(frames=frames, matrix=m, labels=labels, exported=["base", "ng"])
        cut = se.rank(frames=frames, matrix=m, labels=labels, exported=["base", "ng"], limit=2)
        self.assertEqual(cut["OK"], full["OK"][:2])

    def test_a_class_without_an_exported_picture_still_gets_a_list(self):
        frames, m, labels = world({"base": ("OK", 0), "n1": ("NG", 100), "n2": ("NG", 120)})
        out = se.rank(frames=frames, matrix=m, labels=labels, exported=["base"])
        self.assertEqual(sorted(e["frame"] for e in out["NG"]), ["n1", "n2"])
        self.assertEqual(out["NG"][0]["gap"], 1.0)                   # nothing to measure against yet: the largest gap
        self.assertLess(out["NG"][1]["gap"], 1.0)                    # the rest is spread from the first pick

    def test_bad_matrix_is_refused_and_inputs_are_not_changed(self):
        frames, m, labels = world({"base": ("OK", 0), "cand": ("OK", 50), "ng": ("NG", 170)})
        with self.assertRaises(ValueError):
            se.rank(frames=frames, matrix=m[:-1], labels=labels, exported=["base"])
        before = m.copy()
        se.rank(frames=frames, matrix=m, labels=labels, exported=["base", "ng"])
        np.testing.assert_array_equal(m, before)


class PickTests(unittest.TestCase):
    def ranked(self, counts: dict[str, int]):
        return {c: [{"frame": f"{c}{i}", "rank": i + 1, "gap": 0.5, "suspect": False} for i in range(n)] for c, n in counts.items()}

    def test_default_count_is_about_eleven_percent(self):
        self.assertEqual(se.default_count(100), 11)
        self.assertEqual(se.default_count(10), 1)
        self.assertEqual(se.default_count(1), 1)

    def test_extras_are_shared_in_proportion_to_the_exported_size(self):
        picks = se.pick(self.ranked({"NG": 20, "OK": 20}), {"OK": 70, "NG": 30}, 10)
        self.assertEqual(len(picks), 10)
        self.assertEqual(sum(p["class"] == "OK" for p in picks), 7)
        self.assertEqual(sum(p["class"] == "NG" for p in picks), 3)
        self.assertEqual([p["frame"] for p in picks if p["class"] == "NG"], ["NG0", "NG1", "NG2"])    # best-ranked first

    def test_the_remainder_goes_to_the_largest_fraction(self):
        picks = se.pick(self.ranked({"NG": 20, "OK": 20}), {"OK": 80, "NG": 20}, 3)       # 2.4 and 0.6 -> 2 OK, 1 NG
        self.assertEqual([p["class"] for p in picks].count("NG"), 1)
        self.assertEqual(len(picks), 3)

    def test_a_short_class_hands_its_share_to_the_others(self):
        picks = se.pick(self.ranked({"NG": 1, "OK": 20}), {"OK": 50, "NG": 50}, 10)
        self.assertEqual(sum(p["class"] == "NG" for p in picks), 1)
        self.assertEqual(len(picks), 10)

    def test_never_more_than_exist_and_zero_gives_nothing(self):
        self.assertEqual(len(se.pick(self.ranked({"NG": 2, "OK": 1}), {"OK": 5, "NG": 5}, 10)), 3)
        self.assertEqual(se.pick(self.ranked({"NG": 2, "OK": 1}), {"OK": 5, "NG": 5}, 0), [])
        self.assertEqual(se.pick({}, {}, 5), [])


if __name__ == "__main__":
    unittest.main()


class TwinTests(unittest.TestCase):
    def test_a_missed_golden_gets_its_nearest_look_alike_of_the_same_class(self):
        frames, m, labels = world({
            "g1": ("OK", 0), "g2": ("OK", 90), "near1": ("OK", 3), "near2": ("OK", 88), "far": ("OK", 45),
            "ng_g": ("NG", 170), "ng_near": ("NG", 172),
        })
        pictures = {"g1": {"hidden": 10, "missed": 8}, "g2": {"hidden": 10, "missed": 2}, "ng_g": {"hidden": 4, "missed": 0}}
        out = se.twins(frames=frames, matrix=m, labels=labels, exported=["g1", "g2", "ng_g"], pictures=pictures)
        self.assertEqual([(e["twin_of"], e["frame"]) for e in out], [("g1", "near1"), ("g2", "near2")])   # worst miss rate first; no twin for a never-missed golden
        self.assertEqual([e["rank"] for e in out], [1, 2])
        self.assertEqual((out[0]["missed"], out[0]["hidden"], out[0]["class"]), (8, 10, "OK"))
        self.assertGreater(out[0]["similarity"], 0.99)

    def test_a_picture_is_the_twin_of_one_golden_only(self):
        frames, m, labels = world({"g1": ("OK", 0), "g2": ("OK", 2), "only": ("OK", 1), "other": ("OK", 60), "ng": ("NG", 170)})
        pictures = {"g1": {"hidden": 10, "missed": 9}, "g2": {"hidden": 10, "missed": 8}}
        out = se.twins(frames=frames, matrix=m, labels=labels, exported=["g1", "g2", "ng"], pictures=pictures)
        self.assertEqual(len({e["frame"] for e in out}), len(out))
        self.assertEqual(out[0]["frame"], "only")
        self.assertEqual(out[1]["frame"], "other")                 # the second golden takes the next nearest, not the same picture

    def test_the_count_limits_and_a_class_without_candidates_gives_none(self):
        frames, m, labels = world({"g1": ("OK", 0), "g2": ("OK", 90), "a": ("OK", 1), "b": ("OK", 89), "ng_g": ("NG", 170)})
        pictures = {"g1": {"hidden": 5, "missed": 5}, "g2": {"hidden": 5, "missed": 4}, "ng_g": {"hidden": 5, "missed": 5}}
        out = se.twins(frames=frames, matrix=m, labels=labels, exported=["g1", "g2", "ng_g"], pictures=pictures, count=1)
        self.assertEqual(len(out), 1)
        out = se.twins(frames=frames, matrix=m, labels=labels, exported=["g1", "g2", "ng_g"], pictures=pictures)
        self.assertNotIn("ng_g", [e["twin_of"] for e in out])       # NG has nothing left in the pool

    def test_nothing_missed_means_no_twins_and_the_border_is_flagged(self):
        frames, m, labels = world({"g": ("OK", 0), "t": ("OK", 40), "ng": ("NG", 42), "ng_g": ("NG", 170)})
        self.assertEqual(se.twins(frames=frames, matrix=m, labels=labels, exported=["g", "ng_g"], pictures={"g": {"hidden": 5, "missed": 0}}), [])
        out = se.twins(frames=frames, matrix=m, labels=labels, exported=["g", "ng_g"], pictures={"g": {"hidden": 5, "missed": 3}})
        self.assertTrue(out[0]["suspect"])                           # the twin sits next to an NG picture
