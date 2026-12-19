---
name: split-aware-simulation
description: Plan for a per-camera shuffle simulation of the downstream 90/10 split, in the step-2 Classifier options pane, plus a mathematically chosen top-up of about 10 percent extra pictures. Stages 1 to 4 (backend functions, job and API, the options-panel region) built in v1.174.1 to v1.176.0.
status: agreed 2026-12-19; stages 1 to 4 built (v1.174.1, v1.174.2, v1.175.0, v1.176.0), stage 5 is docs and what the user finds on a real camera
document_type: plan
last_updated: 2026-12-19
---

# Split-aware simulation: plan (agreed with the user by voice 2026-12-19; stages 1 to 4 built)

Tags: [Certain] seen in notes or code docs, [Likely] strong inference, [Guessing] gap-filling. Source of the idea: `discussions/session-handover-2026-11-24-split-aware-dataset-strategy.md`.

## Why
- Downstream (DS) trains on a random 90% and verifies on the other 10% of the exported pictures [Certain, user statement 2026-11-24].
- The user had assumed 100% training and exported as few pictures as possible.
- First rounds are about 100 to 150 pictures, roughly 20 to 30 NG. A random 10% then holds 2 to 3 NG pictures, so the verification score is mostly luck [Certain, arithmetic].
- To make downstream's 90% equal the set chosen today, add about 11% more pictures (1 / 0.9). Reshuffling adds no pictures [Certain].

## Decisions (user, voice, 2026-12-19)
1. **Per camera**, not across cameras. Reason: nobody can check whether DS splits per sub-dataset or per collection. The per-dataset reading is a [Guessing]. If it later turns out to be per collection, a Models-page version is the follow-up.
2. **Lives in the step-2 Classifier** (first the options pane, moved in v1.177.1 to the main zone above the pictures: it is a working area, too wide for the pane). It reads frozen labels, goldens and cached ResNet50 embeddings there.
3. **50 reshuffles by default, adjustable.** 50 is a guess, not a calculated value. With 20 to 30 NG pictures the spread stays wide; more runs steady the average, not the answer.
4. **Summary:** small table plus one spread chart, never a single score.
   - Per class: worst, typical and best accuracy across runs. A big gap between worst and typical means the set needs padding.
   - Per picture: how often it was misclassified when held out, and how often it served as a golden.
5. **Runs as a background job** with a progress bar, like the scatter projection. Embeddings are cached, so only the golden-versus-test comparison repeats.
6. **The goldens are the exported set; about 11% extra pictures are added from the labeled pool by a mathematical ranking.** The user approves each one (ranked hint, human decides, accepting = *Promote* to golden), like *Suggested goldens*.
7. The user wants to try it and test, then judge.

## Algorithm (built in `split_simulation.py`, v1.174.1)
1. Exported set = goldens + approved extras. Extras count defaults to about 11% of the goldens, adjustable (stage 2 and 4; stage 1 takes the set as given).
2. Per run: hide a random 10% of the exported set (rounded half up, at least one), the other 90% is the "training part". Run `i` draws from `default_rng([seed, i])`, so the whole simulation and every single run can be repeated.
3. Classify each hidden picture by its nearest training picture per class (cosine similarity, ResNet50 embedding of the Box rectangle): the rule of the confusion matrix, with the training part in the place of the goldens. A class with no picture in the training part of a run cannot be predicted: its hidden pictures count as missed.
4. Repeat for N runs (default 50). Per class: worst (5th percentile), typical (median), best (95th percentile) of the accuracy over the runs that hid a picture of the class, and the gap typical minus worst. Per picture: runs hidden, runs missed, times it was the nearest training picture, runs trained on.
5. Switches: `goldens_fixed` keeps the goldens in every training part (default off, the faithful setting: DS does not know the goldens). `pool` = labelled pictures that are not exported; each run also classifies them, giving a steadier per-class number than 2 to 3 hidden pictures.
6. A class with fewer than 5 exported pictures (`MIN_PER_CLASS`, a [Guessing]) gets no numbers: "add pictures first".

Technique name: repeated random subsampling / Monte Carlo cross-validation [Certain].

## Open decisions (settle at the computer)
- **Do goldens fall into the held-out part in a run? (mostly settled, v1.175.0):** in the app the step-2 Export sends the goldens only (`export_box`), so every exported picture is a golden and an accepted extra is a golden too (*Promote*). Fixing "the goldens" would leave nothing to hide, so the Classifier simulation hides any exported picture, which is also what DS does (it does not know the goldens). The `goldens_fixed` switch stays in `split_simulation.run` for flows whose exported set is not all goldens. Still open: whether the user wants "core" goldens that are never hidden (a separate mark, not built).
- **Test power:** with 2 to 3 held-out NG per run the per-run number is coarse. [Guessing] Also score the labeled pool pictures that are not exported, in every run, to get a steadier signal. Decide after seeing real spreads.
- **How extras are ranked (agreed, voice 2026-12-19):** rank candidates by how much they fill a gap, meaning far from every picture already in the set, within each class. The user approves each one, like the Suggested goldens panel. Reuse ideas from `golden_start.py` and `suggest_goldens.py` (not read in this session). Risk: far-away pictures may be outliers or mislabeled, hence human approval.
- **Padding rule (agreed in principle, voice 2026-12-19):** add pictures until the worst run is close to the typical run. "Worst run" means the 5th percentile of the runs (agreed, voice 2026-12-19), not the single worst, because with 2 to 3 held-out NG one unlucky cut is mostly noise. Start with about 11% extra. The margin for "close" is not chosen; set it at the computer from real numbers.
- **Iterative loop and stop signal:** the user expects to repeat: run, check the gap, add suggested extras, run again. Show the gap per round as a trend. If the gap stops shrinking after a few rounds, the message is "you need more real NG pictures", not more padding. With 20 to 30 NG pictures some spread always stays [Likely].
- **Frozen versions:** run on the current labels or on a frozen step-2 freeze? [Guessing] current Classifier state first, freeze later.
- Per-class minimum size: with fewer than a handful of pictures per class the simulation should say "add pictures first" instead of printing numbers.

## Stages (each = one version, one patch)
1. **Backend function** (built, v1.174.1) `split_simulation.py`: takes pictures, labels, embedding, N, extras count, seed, goldens switch. Pure function over "a set of pictures in an ROI plus an embedding" so other flows can reuse it (north-star guidance). Unit tests on synthetic embeddings with known separation (`tests/test_split_simulation.py`). Not run on real pictures yet.
2. **Extras ranking** (built, v1.174.2) `split_extras.py`: per class, greedy farthest-point ranking of the unexported labelled pictures against the class's exported ones, a `suspect` flag (nearest labelled picture is of another class), proportional sharing of about 11% extras. Does not reuse `suggest_goldens.py` (other question), only the name-hash tie-break. Tests: `tests/test_split_extras.py`.
3. **Background job + API** (built, v1.175.0) `split_job.py`, `api/split_api.py`: `GET` state (can it run, goldens per class, stored result with `stale`, history), `POST` job (`runs`, `seed`, `use_pool`), `DELETE`. Step-2 Classifier only. The exported set is the Classifier's goldens (the step-2 Export sends goldens only), so accepting an extra = *Promote*; the `goldens_fixed` switch is not offered there. Result and history of rounds are stored in the camera's settings (`split.sim.<feature>`). Tests: `tests/test_split_job.py`.
4. **UI region** (built, v1.176.0) `classify/SplitPanel.tsx` in the main zone of a step-2 Classifier, above the pictures (a collapsible section; v1.177.1, first under the confusion matrix in the options panel): Runs, the pool switch, Run / Forget, progress, the table (worst, typical, best, gap), the spread chart, the rounds with the gap trend, the extras with *Make golden*, the goldens missed most. Greyed out with a note when stale. Tests: `SplitPanel.test.tsx` and one in `ClassifyView.test.tsx`. Not clicked through yet.
5. **Docs and delivery:** `docs/current-project.md`, `docs/changelog.md`, bump `appinfo.py`, patch plus `frontend-dist-vX.Y.Z.zip` (work laptop has no npm). State plainly what was not clicked through.

## Limits
- The simulation uses ResNet50 embeddings with nearest-golden logic. Downstream trains Faster R-CNN. Stability here is a proxy, not proof [Certain].
- With few NG pictures the honest answer will often be "add NG first" [Likely].
- Not validated against a real DS round. A later check: compare the simulation's prediction with the actual DS verification score of a round.
- Related parked work: importing the trained model and adding only what it gets wrong (`plans/dataset-collection-plan.md`, phases 2 to 4). The two are complementary.

## Experiment log (real data, 2026-12-19)
Dataset: one camera, step-1 freeze 501 OK / 43 NG (544 pictures); step-2 Classifier with 146 goldens (NG 32, OK 114) and 389 other labelled pictures. Seed 0, 50 runs, pool on.

**Round set 1, hypothesis A: gap-filling extras raise the hidden-golden score / shrink the gap.** Six rounds, goldens 133 to 146. Final: hidden goldens NG worst 0% / typical 8.3% / best 50%, OK 23.1 / 41.7 / 57.1 (gap 18.6); the other labelled pictures NG 100%, OK 97.8 / 99.2 / 99.7. OK gap by round 15.4, 24.6, 18, 28.2, 21.8, 18.6 (no trend); NG gap 0 until round 6 (worst equals typical = always missed; a small gap at a low level is not stability). Result: **A not supported** [Likely; one dataset, one seed, about 3 hidden NG per run]. Reading [Likely]: goldens are chosen to differ, so a hidden golden has no look-alike left in the rest; the other pictures are ordinary and are matched. The set covers the labelled pictures (about 99%).

**Hypothesis B (built v1.178.0): twins.** Adding the nearest labelled look-alike of the most-missed goldens raises the hidden-golden typical accuracy. Decide before the round: success = hidden-golden typical accuracy of OK clearly above 41.7% after about 15 twins (Runs 200 for the comparison), and the other-pictures rows stay at 97% or more. Otherwise B is dead as well. NG cannot be judged: only about 11 NG pictures are left outside the goldens; NG means "needs more real NG pictures". Watch the typical level, not the gap.

**Not tested, the one that matters:** whether the simulation predicts DS. Compare it with the DS verification score of a real round. The proxy is nearest-picture matching on ResNet50; DS trains Faster R-CNN, so 8% NG in the proxy may be far too harsh [Likely].
