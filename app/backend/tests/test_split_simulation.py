"""Split simulation (v1.174.1): repeated random 90/10 splits of an exported set, on synthetic embeddings with a known answer."""
from __future__ import annotations

import unittest

import numpy as np

import split_simulation as ss


def two_classes(n_ok: int, n_ng: int, noise: float, seed: int = 1):
    """Unit-norm 8-d embeddings: OK around one axis, NG around another; ``noise`` makes them overlap."""
    rng = np.random.default_rng(seed)
    frames, rows, labels = [], [], {}
    for cls, count, axis in (("OK", n_ok, 0), ("NG", n_ng, 1)):
        for i in range(count):
            v = rng.normal(0, noise, 8)
            v[axis] += 1.0
            name = f"{cls}{i:03d}.png"
            frames.append(name)
            rows.append(v)
            labels[name] = cls
    return frames, np.array(rows, dtype=np.float32), labels


class RunTests(unittest.TestCase):
    def test_separated_classes_are_always_right(self):
        frames, m, labels = two_classes(20, 10, noise=0.02)
        out = ss.run(frames=frames, matrix=m, labels=labels, exported=frames, runs=30, seed=3)
        for cls in ("OK", "NG"):
            h = out["classes"][cls]["hidden"]
            self.assertEqual((h["worst"], h["typical"], h["best"], h["gap"]), (100.0, 100.0, 100.0, 0.0))
        self.assertTrue(all(p["missed"] == 0 for p in out["pictures"].values()))

    def test_hidden_count_is_a_tenth_rounded_half_up_at_least_one(self):
        self.assertEqual(ss.holdout_count(20), 2)
        self.assertEqual(ss.holdout_count(25), 3)
        self.assertEqual(ss.holdout_count(4), 1)
        frames, m, labels = two_classes(14, 6, noise=0.02)
        out = ss.run(frames=frames, matrix=m, labels=labels, exported=frames, runs=50, seed=0)
        self.assertEqual(out["hidden_per_run"], 2)
        self.assertEqual(sum(p["hidden"] for p in out["pictures"].values()), 2 * 50)
        for p in out["pictures"].values():
            self.assertEqual(p["hidden"] + p["trained"], 50)

    def test_a_class_missing_from_the_training_part_is_missed(self):
        # One NG picture among nine OK: whenever it is hidden, NG has no picture left to be recognised by.
        frames, m, labels = two_classes(9, 1, noise=0.02)
        out = ss.run(frames=frames, matrix=m, labels=labels, exported=frames, runs=50, seed=5)
        ng = out["pictures"]["NG000.png"]
        self.assertGreater(ng["hidden"], 0)
        self.assertEqual(ng["missed"], ng["hidden"])
        self.assertTrue(out["classes"]["NG"]["too_small"])
        self.assertIsNone(out["classes"]["NG"]["hidden"]["typical"])      # "add pictures first", no numbers

    def test_overlapping_classes_give_a_spread(self):
        frames, m, labels = two_classes(40, 8, noise=0.9, seed=7)
        out = ss.run(frames=frames, matrix=m, labels=labels, exported=frames, runs=50, seed=2)
        for cls in ("OK", "NG"):
            h = out["classes"][cls]["hidden"]
            if h["runs"]:
                self.assertLessEqual(h["worst"], h["typical"])
                self.assertLessEqual(h["typical"], h["best"])
                self.assertAlmostEqual(h["gap"], h["typical"] - h["worst"])
        self.assertTrue(any(p["missed"] for p in out["pictures"].values()))

    def test_same_seed_repeats_other_seed_differs(self):
        frames, m, labels = two_classes(30, 10, noise=0.8, seed=4)
        a = ss.run(frames=frames, matrix=m, labels=labels, exported=frames, runs=20, seed=11)
        b = ss.run(frames=frames, matrix=m, labels=labels, exported=frames, runs=20, seed=11)
        c = ss.run(frames=frames, matrix=m, labels=labels, exported=frames, runs=20, seed=12)
        self.assertEqual(a, b)
        self.assertNotEqual(a["pictures"], c["pictures"])

    def test_goldens_fixed_are_never_hidden_otherwise_they_can_be(self):
        frames, m, labels = two_classes(14, 6, noise=0.02)
        gold = {"OK000.png", "OK001.png", "NG000.png", "NG001.png"}
        fixed = ss.run(frames=frames, matrix=m, labels=labels, exported=frames, goldens=gold, goldens_fixed=True, runs=50, seed=1)
        free = ss.run(frames=frames, matrix=m, labels=labels, exported=frames, goldens=gold, goldens_fixed=False, runs=50, seed=1)
        self.assertTrue(all(fixed["pictures"][g]["hidden"] == 0 for g in gold))
        self.assertEqual(sum(p["hidden"] for p in fixed["pictures"].values()), 2 * 50)
        self.assertTrue(any(free["pictures"][g]["hidden"] > 0 for g in gold))
        self.assertTrue(fixed["goldens_fixed"] and not free["goldens_fixed"])

    def test_pool_is_scored_every_run_and_is_not_part_of_the_set(self):
        frames, m, labels = two_classes(20, 10, noise=0.02)
        exported = [f for f in frames if int(f[2:5]) < 8]       # 8 OK + 8 NG exported, the rest is the pool
        pool = [f for f in frames if f not in set(exported)]
        out = ss.run(frames=frames, matrix=m, labels=labels, exported=exported, pool=pool, runs=10, seed=0)
        self.assertEqual(out["exported"], 16)
        self.assertEqual(out["pool"], len(pool))
        self.assertFalse(set(out["pictures"]) & set(pool))
        for cls in ("OK", "NG"):
            self.assertEqual(out["classes"][cls]["pool"]["runs"], 10)
            self.assertEqual(out["classes"][cls]["pool"]["typical"], 100.0)

    def test_frames_without_label_or_embedding_are_dropped_and_counted(self):
        frames, m, labels = two_classes(10, 5, noise=0.02)
        extra = list(frames) + ["ghost.png", "unlabelled.png"]
        out = ss.run(frames=frames, matrix=m, labels={k: v for k, v in labels.items()}, exported=extra, runs=5)
        self.assertEqual(out["dropped"], 2)
        self.assertEqual(out["exported"], 15)

    def test_inputs_are_not_changed_and_progress_is_reported(self):
        frames, m, labels = two_classes(10, 5, noise=0.3)
        before, labels_before = m.copy(), dict(labels)
        seen = []
        ss.run(frames=frames, matrix=m, labels=labels, exported=frames, runs=7, progress=lambda d, t: seen.append((d, t)))
        np.testing.assert_array_equal(m, before)
        self.assertEqual(labels, labels_before)
        self.assertEqual(seen, [(i, 7) for i in range(1, 8)])

    def test_bad_input_is_refused(self):
        frames, m, labels = two_classes(10, 5, noise=0.1)
        with self.assertRaises(ValueError):
            ss.run(frames=frames, matrix=m, labels=labels, exported=[f for f in frames if f.startswith("OK")])
        with self.assertRaises(ValueError):
            ss.run(frames=frames, matrix=m, labels=labels, exported=frames, runs=0)
        with self.assertRaises(ValueError):
            ss.run(frames=frames, matrix=m[:-1], labels=labels, exported=frames)


if __name__ == "__main__":
    unittest.main()
