# Picture Sorter for NN Training

## Purpose

This project helps a human curate compact, reliable image datasets for camera-based vision classification. Machine-generated scores assist review; they never replace the human label.

## Read before working

Start with:

1. `README.md` for setup and the current user workflow.
2. `docs/methodology.md` when working on scoring or curation behavior.
3. `docs/current-project.md` for current architecture, capabilities, limitations, and open work.
4. `docs/data-model.md` for canonical entities and domain invariants.

`docs/changelog.md` is the version-by-version history. Do not read it whole (about 45k tokens); search it for a version number or a feature name when the rationale or the checks behind a behaviour matter.

Files in `memory/` and `plans/` may describe earlier workflows. Treat `docs/current-project.md`, `docs/data-model.md`, and active code as authoritative. Read historical files only when their rationale is relevant to the task.

## Core invariants

- Source frames are immutable and remain in
  `cameras/<camera>/unsorted/`.
- Labels, golden marks, and versions are metadata; classification does not move source frames.
- A golden is always a labeled frame and inherits that label.
- An unlabeled frame cannot be golden.
- Relabeling a golden changes its reference class to the new label.
- Labels and goldens are scoped by camera, feature, and frame.
- A feature is a named ROI; normalized ROI coordinates are stored in the SQLite `rois` table, keyed by `(camera, name)`.
- A `role="classify"` ROI defines the product classes for a camera.
- Product-specific feature identifiers use `<product>::<roi>`.
- The Chain has two steps (graph boxes carry `step`, default 1; see `plans/two-step-solution.md`). Step 1 decides OK / NG and ends in a Freeze module (a step-1 Export box); step 2 chooses the pictures. Only the labels of the last Freeze cross between them, and a line never joins boxes of different steps. A step-2 Box names detector boxes of step 1 in its settings (never by a line), takes Ingest OK / NG as the pictures it works on, and gives one upright rectangle per picture.
- Classical and ResNet scoring methods are independent opinions and must not be blended.
- Exports are reproducible outputs generated from frozen versions.

## Code boundaries

- `app/backend/api/`: FastAPI routers (thin; one per area) and `api/main.py` app factory.
- `app/backend/datamodel.py`: cameras, products, features, and frame selection.
- `app/backend/db.py`: SQLite schema and low-level persistence.
- `app/backend/labels.py`: label and golden state.
- `app/backend/classify.py`: multi-class scoring and score caching.
- `app/backend/versions.py`: freeze, revert, and export behavior.
- `app/backend/classify_view.py`, `suggest_goldens.py`, `insights.py`, `thumbs.py`: presentation-neutral Classify/Insights logic.
- `app/frontend/src/`: React + TypeScript UI (`views/`, `classify/`, `api.ts`).

Shared parts: a table, grid, list or dialog that appears on more than one page is one shared component, never a second copy. Tables are `app/frontend/src/DataTable.tsx` (the global look is in `styles.css`); the picture grid is the one shared Grid; the picture overlay is `classify/PictureViewer.tsx`. A file name on a card or in a list is `src/FileName.tsx` (one line, cut in the middle, the end kept), never a bare text node. Before writing any new table or grid, look for the shared one and use it; if it lacks something, extend it. A page still using its own `<table>` is a debt to pay down, not a pattern to copy.

Keep domain logic out of API routers and React components when practical.
Domain modules use flat imports (`import labels`) with `app/backend` on `sys.path`.

Logging: use `applog.get("area")` (`app/backend/applog.py`); never `print`. Logs live in `data/logs/` (not in Git) and are read on the Log page; tests must not call `applog.setup()` without a temp directory.

Run backend tests with `.venv/bin/python -m pytest`; frontend with `cd app/frontend && npm test && npx tsc --noEmit`.
Launch with `./run.sh` (see README). History: `plans/streamlit-to-react-fastapi-migration.md`.

## Safe working rules

- Never test against the real `cameras/` directory or
  `data/picture_sorter.db`.
- For tests and verification, set `CURATION_CAMERAS_ROOT` and
  `CURATION_DATA_DIR` to temporary directories.
- Do not modify, move, or delete real camera frames or generated exports unless the user explicitly requests it.
- Bump `VERSION` and `RELEASED` in `app/backend/appinfo.py` with every code change (patch for small changes, minor for features).
- Keep direct label/golden state transactionally consistent; deliberate history belongs in Versions.
- When changing a domain invariant, update its canonical documentation and behavior tests in the same change.
- Record each code change as one entry at the top of the first section of `docs/changelog.md` (version, what changed, tests, what was not clicked through). Change `docs/current-project.md` only when the change alters the snapshot: workflow, modules, limitations or open work.

## Git and delivery: who does what

- Claude works in a read-only clone in its own cloud session. It cannot push to this repo and does not need to say so or offer to.
- Claude delivers a version-named `git format-patch` (one commit, applied with `git am`) for every change.
- The user pulls, applies, commits and pushes himself, straight to `main`. Claude gives the git commands step by step and never pushes.
- Docs-only changes ride along with the next code patch (no version bump of their own).

What Claude delivers depends on the machine the user works on:

| Machine | Frontend | Claude delivers |
|---|---|---|
| Home Linux workstation | npm installed; the user runs `./run.sh build`, then `./run.sh` | the patch only, no dist archive |
| Work Windows laptop | no Node.js/npm | the patch plus `frontend-dist-vX.Y.Z.tar.gz` (never `.zip`: zip downloads are blocked on his side), built by Claude, whenever frontend code changed (backend-only changes need no archive) |

Ask which machine he is on if it is not clear. Per-machine details (proxy, SSH, paths) are in `docs/machines.md`.

## Stale pictures and screens (learned the hard way)

Tests here use a mocked API and a fake page, so they cannot see browser caching. Do not read "tests pass" as "the screen updates". Prevent the known failure instead of testing for it in a browser (no browser harness unless the user asks for one; it would slow development):

- **Same address, other pixels = a bug.** When a setting or choice changes what an existing address returns (`/thumb`, `/cutout`, `/picture`, any `<img src>`), the address must carry a version that changes with it. The backend supplies the key (see `dedup_view.rule_key`, `picture_key.of` for a Classifier, `setPictureVersion` in `api.ts`, `flowPictureUrl`'s `key`); the page records it before it renders the cards. Server ETags are not enough: an unchanged `src` is never requested again.
- **Before delivering a change to what the user sees,** list every place that shows the affected pictures or numbers (grid, clusters, scatter, outliers, lightbox, Chain canvas, other pages) and check each one gets the new key or a refetch. A cheap `grep` for `thumbUrl`, `frameCutoutUrl`, `flowPictureUrl` and `<img` is enough.
- **A change that makes held results wrong** (clusters, maps, mutes, stored boxes) clears them in the same step and resets the page state that shows them in the same render. Stale state beside fresh pictures is the same bug.
- **A frontend test for such a change asserts the address,** not only the call: after the change the `src` differs from before.
- **Effect order:** a parent's effect runs after its child's. When a child sets state that a parent effect then resets (the v1.137.0 zoom), defer the child's write (`setTimeout(..., 0)`) and say why in a comment.
- **Say plainly what was not clicked through in a browser** in the delivery message, and give the user a two-line check to run ("change Compares, the grid should change without leaving the page"). This replaces a browser test: the user's own click is the check, so make it short and exact.

## Context efficiency

Do not scan these by default:

- `.venv/`
- `cameras/*/unsorted/`
- `cameras/*/exports/`
- `app/**/__pycache__/`
- `app/frontend/node_modules/`, `app/frontend/dist/`
- historical plans or memory notes
- `docs/changelog.md` (search it, do not read it whole)

Inspect them only when the task specifically requires their data or history. Prefer targeted searches and relevant modules over repository-wide reads.
