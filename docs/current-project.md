---
name: current-project
description: Authoritative snapshot of the current purpose, architecture, capabilities, limitations, and open work; per-version history is in changelog.md
status: current
document_type: project-status
last_updated: 2026-12-22
---

# Current project

This is the authoritative snapshot of the project’s present state.

Use it to answer:

- What is the tool for?
- How does the current workflow operate?
- What has already been implemented?
- How is the active code organized?
- What limitations and open work remain?

Historical plans and memory notes explain how the project reached this state, but they do not override this document or the active code.

The history of each version (rules, tests, what was not checked) is in [[changelog]] (`docs/changelog.md`). This file describes the state now; it is not a log.

## Purpose

The tool helps a human prepare compact, reliable training datasets for camera-based vision classification.

It addresses two related problems:

1. Large camera batches contain many redundant, nearly identical frames.
2. Incorrect labels can contaminate downstream classifier training.

The machine assists by comparing ROI cutouts with trusted labeled references. The human remains responsible for product and quality labels.

The tool does not train the final classifier. It prepares data for a separate training system.

The separate training system is called **DS** in this project. It imports a zip with one or more datasets (a JSON file plus a picture folder per dataset) holding upright boxes and OK / NG classes, which the app writes (see *DS export and Models* below).

## Current workflow

The work is done on the **Chain** page, per camera, in two steps (since v1.140.0; design in `plans/two-step-solution.md`). Boxes are joined by typed lines, and a line never joins boxes of different steps.

```text
Step 1 · decide OK / NG
    Ingest → Picture edits · Detector · Calculate · Evaluation · Dedup · Merge → Classifier → Freeze
        ↓  only the OK / NG labels of the last Freeze cross over
Step 2 · choose the pictures
    Ingest OK + Ingest NG → Box → Classifier (choose goldens) → Export
        ↓
Models page, optional: the step-2 freezes of several cameras → one DS collection zip
```

- **Step 1** is where the human decides OK or NG for each picture. Modules filter, cut, find and measure the pictures; a Classifier holds the labels (set by hand, or by lines from an Evaluation's pass / fail dots). **Freeze** records every OK / NG picture as a numbered version. Step 1 does not mark goldens (the marking is hidden there).
- **Step 2** chooses which of those pictures to send on. *Ingest OK* and *Ingest NG* are the OK and NG pictures of the last Freeze; they read the frozen version, so changing step 1 changes nothing here until it is frozen again. A **Box** gives one upright rectangle per picture. A **Classifier** on the Box gets its labels from the piles (final: step 2 does not relabel) and is used to choose **goldens**, helped by *Suggested goldens* and *Suggested center*; *Mute* takes pictures that add nothing out of that Classifier. **Export** freezes the chosen pictures with their rectangles, and a freeze is exported as OK / NG folders plus `boxes.csv`, or as a DS import zip.
- Labels, goldens and versions stay metadata; source frames are never moved (invariants in `CLAUDE.md`).

The graph (boxes and lines) is stored in the camera setting `flow.graph`, the box positions in `chain.canvas`. A Classifier's region is still an ROI row in `rois`.

## Current hierarchy

The current data hierarchy is:

```text
Camera → Product → Feature/ROI → Frame label
```

Product is optional:

- Cameras without a product-classification ROI use a flat camera/feature flow.
- Cameras with a `role="classify"` ROI first assign frames to product classes.
- Product-specific quality features see only their product’s frames.
- Shared features can apply one ROI and one metadata set to several products.

See [[data-model]] for the canonical entities and invariants.

## Implemented capabilities

This section summarises what exists. Each behaviour was added in a numbered version, and [[changelog]] (`docs/changelog.md`) has the entry for it: rules, tests, and what was not checked. Most entries from v1.51.0 on were tested with a mocked API and unit tests and **not clicked through in a real browser**; an entry says where something was checked in a browser. Search the changelog for a version number or a feature name; do not read it whole.

### Cameras, Overview and tags

- **Delete a camera (v1.52.0):** each camera on the Overview has **Delete camera…**. The warning lists what goes (files and size on disk, pictures, ROIs, labels, goldens, versions, detections, other records) and the **Delete camera permanently** button stays disabled until the camera's name is typed again; the API repeats that check (`DELETE /api/cameras/{camera}?confirm=<name>`, preview at `GET /api/cameras/{camera}/delete-preview`). `db.delete_camera_rows` removes, in one transaction, every row of every table that has a `camera` column (found from the schema, so a table added later is covered), the version items and results, and the `score_cache` vectors that only this camera's pictures use (a vector another camera's identical picture also uses stays); `datamodel.delete_camera` then removes the camera folder (pictures and exports) and the in-memory caches. A camera with a queued or running job is refused (409). Irreversible: there is no trash.
- Cameras are created on the Overview page (**New camera** wizard: name, tags, then straight to Ingest); the Ingest page no longer has a create form (v1.25.0)
- Tags per camera (`tags.py`, `settings` key `tags`, `GET /api/tags`, `GET/PUT /api/cameras/{camera}/tags`, `tags` in `/api/overview` and in `POST /api/cameras`); case-insensitive, at most 20 tags of 40 characters; Overview filters by tags with combined logic: each chip cycles off → required (✓) → excluded (✕), and a camera is shown when it has every required tag and none of the excluded ones (v1.28.0) (`TagEditor.tsx`, `OverviewView.tsx`)
- The app remembers what you were working on, in this browser's `localStorage` (`lastSession.ts`, keys `picturesorter.*`): the last camera, the product and ROI per camera, and the last page (the root `/` opens it instead of the Overview). A refresh or server restart therefore resumes there; a remembered camera, product or ROI that no longer exists falls back to the first one (v1.30.0). It is per browser, not per server

### The Chain

- A canvas of boxes and lines per camera (React Flow). The palette is a vertical strip at the left edge of the canvas, with one colour and one size per box type.
- Lines are typed (`lines.py`, `flow.edge_allowed`): a line carries a set of pictures, a picture, a target point or a number, and a line that does not fit is refused with the reason. There are no automatic lines (v1.88.0). A Picture edits, Dedup or detector box with no line into it has no pictures (v1.107.0).
- A module gets a number that is never given twice, and its own `uid` (v1.148.0), so a new module does not inherit what a deleted one left behind.
- Two tabs, **Step 1** and **Step 2**, over the one stored graph. The Step 2 tab appears once step 1 has a Freeze module; it shows a warning when step 1 has no Freeze, was never frozen, or changed since its last freeze (v1.140.0). *Back to chain* from a box page returns to that box's step (v1.149.0).
- Deleting a camera needs its name typed again; the Overview lists what goes (v1.52.0).

### Step 1 modules

- **Ingest:** one per camera; see *Ingest* below.
- **Picture edits** (v1.82.0): an ordered list of steps, *Crop*, *Filter* and *Mask* (v1.136.0), each switchable. A crop can follow one target of a detector, keeping orientation or straightening the part (v1.77.0, v1.137.0). Its output picture can feed a Classifier, a Dedup box or a detector.
- **Detector** (`flow.py`, `rotsearch.py`): named targets, each with example crops drawn on a picture. The search is rotation-aware, so a part turned any way is found. A target can look for 1 to 4 similar elements (v1.108.0). A second detector can search inside the boxes the first found (cascade, v1.73.0). A target can also search inside a box of **any detector upstream** on the same picture (v1.167.0), shown on the Chain as a dashed line. Each target offers outputs (position, angle, size) to the box it feeds (v1.80.0). Runs are background jobs, stored per picture hash, and go stale when an example or setting changes. Its page has a **Position map** (v1.169.0): per target slot, a dot or heat map of where the box was found on every picture, a review zone (densest spot, drag to move and resize) with a live count of pictures outside it, a click lists the pictures near a spot, and the strip shows All / Not found / Outside. A **Pair map** (v1.170.0) measures two targets against each other with the Calculate operations and judges them like an Evaluation (band or zone, same charts), without those boxes in the Chain; its outside pictures join *Outside*. Zones and the pair are review aids only and never make the run stale (`review_pair.py`). The strip and cards are ordered **needs attention first** (v1.171.0: not found, then furthest outside, then weakest match; other orders by one signal), and each card says why (`attention.ts`). **Box values** (v1.172.0): per target, the match score with a threshold (below is weak) and, when the search turns, the box angle with a band; both join *Outside* and the order. The score threshold can also **decide** (v1.174.0, tick *Below it counts as not found*): a machine box below it counts as not found for every reader (`flow.load_stored`; stored boxes keep their scores, hand-placed boxes always count), the detector's own run stays fresh and the boxes behind it go stale (`flow.signature` with the rules). No found / not-found output dots yet (`plans/detector-thresholds-plan.md`, phases 2-3).
- **Calculate:** takes two points A and B from detector targets by lines, or through a Dedup box that reads the target (v1.161.0): the box carries the point and filters, so pictures it muted are not measured and are neither pass nor fail behind an Evaluation. Operations: angle A to B, distance, dx, dy, and *Offset of B from A* (v1.100.0).
- **Evaluation:** nominal ± tolerance (an angle wraps around, so 359° and 1° are 2° apart). Three output dots, **Pass**, **Fail** and **All** (v1.111.0), feed Dedup, Picture edits, detectors, a Classifier's class dots (pass to OK, fail to NG; v1.126.0) or an Export. It is an opinion; it never labels by itself and is never blended with other scores.
- **Dedup box** (v1.93.0): mutes and deletes pictures, and never labels (v1.115.0). Tools: Grid, Scatter, Clusters (with a sweep chart, v1.132.0) and Outliers. *Compares* chooses what the box looks at: the whole picture, a Picture edits output, or a found box (v1.138.0). It flags *View changed* and *Set changed* when boxes above it change (v1.139.0). A Dedup box can feed another Dedup box, a detector, a Picture edits box or a Classifier. Its **Muted dot** (v1.162.0) hands the pictures the box muted, and only those, to a Classifier, where they can be labeled by hand; the box's mute hides them nowhere else but its normal output. Hold **M** over cards and sweep to mute or unmute by hand (the first card decides which; v1.165.0); **Delete** works the same way (on a deleted card it restores; v1.166.0); muted cards are faded as a whole, deleted cards have a diagonal line and can be restored in place in every grid; Apply in Clusters keeps hand mutes. The Scatter maps only the pictures the box has not muted and lays the map out again without them; *Include muted* maps every picture (v1.173.0).
- **Classifier** (v1.92.0): one box per ROI, in mode *Feature* (OK / NG) or *Product* (the classes are product names). It has an input dot per class (v1.126.0). A line into it hands over its pictures (v1.120.0). A new Classifier has no rectangle: it uses the picture as it comes in, or the found box of a detector (v1.117.0), with no margin (v1.116.0). In step 1 the Classify page labels and deletes but marks no goldens (v1.143.0).
- **Merge** (v1.123.0, v1.124.0): collects the dots of Classifiers and Evaluations and passes them on as one line, with any / all logic.
- **Freeze** (a step-1 Export box): freezes every OK / NG picture as a numbered version (v1.140.0). A picture on both the OK and the NG input is left out unless the user decides it on the Freeze page (v1.163.0): the decision is for the freeze only, changes no label, is remembered and goes stale when the answers behind it change.

### Step 2 modules

- **Ingest OK / Ingest NG** (v1.141.0): the OK and NG pictures of the last Freeze, read from the frozen version. With no Freeze, or before its first freeze, a pile is empty and the box shows why.
- **Box** (v1.144.0): one upright rectangle per picture, made from one detector box or two (left and right), measured from the box edge or its centre, with four margins in pixels; with two boxes the rectangle turns with the part and is then squared off. It works only with step-1 detector boxes (not Calculate or Evaluation). Ingest OK and Ingest NG can be drawn into it (v1.147.0); with no line it works on every picture. Its page shows the rectangle and lets the margins be dragged.
- **Start goldens (v1.168.0):** step-2 Classifier options pane, per class (OK / NG), no golden or score needed, Box-rectangle ResNet embedding, human promotes; see changelog v1.168.0.
- **Classifier on a Box:** labels come from the piles and are final. It is used to choose goldens: *Suggested goldens* offers labeled pictures nearest the border between the classes, spread by diversity (v1.145.0); *Suggested center* (v1.157.0) offers the density peaks of the pictures in the current view in the ResNet embedding, one pick per look, and follows the view filter. *Mute* takes pictures out of this Classifier only (v1.143.0). Cards say the rectangle's size (v1.150.1).
- **Step-1 measurements in a step-2 viewer** (v1.164.0, `step_two_measures.py`, `classify/StepOneOverlay.tsx`): the 📐 switch in the picture viewer of a step-2 Classifier draws every step-1 Evaluation over the whole picture: the rule's zone, angle wedge, distance ring or dx / dy band, box B with its centre (point A only for a rule measured from A), green pass, red fail; no numbers and no names. It shows step 1 as it is **now**; ⚠ on the switch says step 1 changed since its last freeze. Not offered over a cutout or a Picture edits output.
- **Export** (v1.146.0): keeps what the Export box always did (OK and NG inputs from a Classifier's dots, goldens only, product folders) and adds the Box rectangles to the freeze. Exporting a version writes the OK / NG folders and `boxes.csv`; the numbers are frozen with the version, so changing the Box later does not change an exported version.

### DS export and Models

- **Pictures in DS (v1.185.0, v1.186.0):** the collection, every dataset and every class has a picture slot on the Models page (`ThumbSlot.tsx`: click opens a dialog with *Open from disk*, drop and Ctrl+V paste, preview, Accept; *Use the placeholder*). Collection and datasets are stored on the model (`ds_thumbs.py`, collection PNG 109x72, dataset JPEG 200x200), class pictures by lower-case class name and kept for classes no dataset has now. The build writes them as `AvatarImage`. Not covered: single-collection builds (`build_collection`) have no class pictures.

- **DS import zip** (v1.150.0, `ds_export.py`): from a frozen step-2 version, `datasetCollection.json` plus the folder of original pictures, with upright boxes and OK / NG classes (chosen names and colours). The Export page has a form for it (v1.150.2, v1.151.0), which remembers the last values per camera.
- **Datasets a model can be built from** (v1.152.0): the step-2 freezes that hold rectangles, with their picture sizes; a freeze with mixed sizes is marked.
- **Collection builder** (v1.153.0): several cameras' pinned freezes in one zip. Class names equal ignoring case are one class; the same picture name in two cameras is kept in both folders.
- **Models** (v1.154.0, v1.155.0): a named set of pinned freezes with a dataset name, OK / NG class names and colours for each. A build is numbered (`<model>_V01`, `_V02`, since DS refuses a repeated collection name), written to `data/models/<model>/`, and its manifest is stored in the database, because DS renames pictures on import. The **Models** page (top bar, no camera picker) edits models and builds them.
- **Shared pictures** (v1.156.0): the Models page shows how many pictures two chosen datasets share by content hash, and flags those that are OK in one and NG in the other. It only reports.

### Logging and start-up

- Structured logs (`applog.py`) go to `data/logs/` (not in Git); the **Log** page filters and sorts them and has a *Debug mode* and a *Where the time went* panel (v1.101.0 to v1.130.0).
- Start-up steps (reading the camera list, loading PyTorch, detecting the device) run in the background and are announced in the terminal; the UI shows a thin banner until the app is ready (v1.129.0, v1.131.0).

### Embeddings ahead (v1.188.0)

- `api/embed_ahead_api.py`: after an ingest that added pictures, and when the Dedup page opens, the embeddings of every Dedup box of the camera are computed in the background (per box method, pictures the box sees, deleted never) into the shared score cache, in chunks of 64; it gives way to any other queued job. `EmbedAhead.tsx` at the top of the Dedup right panel shows a bar and *Show progress* (shared `JobOverlay`). No on/off setting yet.

### Classifier picture source (v1.188.1)

- A Classifier fed through a Dedup box that stands behind a Picture edits box works on that box's cut-out (default) or on the whole picture (choice in the ROI editor, "Picture" section). `roi_input.get_input` = the stored line, else the inherited box; `stored_input` is the line only (what the chain draws).

### Ingest

- Multi-file upload through the web UI (staged to disk, ingested by a background job)
- Import from a local folder path
- SHA-256 content-based duplicate detection
- Indexed per-camera frame catalog in SQLite
- Chunk-bounded folder hashing/staging with atomic destination commits
- Transactional frame-catalog writes with checkpoints during long batches
- Phase-aware scanning, hashing/staging, commit, duplicate, error, and persistence progress
- Camera creation and index rebuilding
- Source frames stored once in the camera’s `unsorted/` directory
- **Ingest page layout (v1.70.0):** one page for everything that brings pictures in, in order: *1 · Add pictures* (upload files and import a folder side by side, with progress and the added / duplicate / error report), *2 · Ingested pictures* (the camera's pictures as the shared card grid `views/ValueGrid.tsx` with pager, columns, file-name search and the picture viewer; each card shows when it was ingested and the name it came in under), then *Maintenance* (rebuild the catalog). The **Ingested** filter narrows to All dates, Today, Last 7 days or one day (with its count); **Order** newest or oldest first (`ingestDays.ts`). The ingest time is the `created` column of `frames` (set when a picture is ingested; `ingest.rebuild_index` keeps it for known pictures, and uses the file time only for pictures it has not seen). `GET /api/cameras/{camera}/ingest/frames` lists the live pictures. **Prepared, not built:** tags on pictures (free text like the camera tags, probably a per-picture table and a tag filter next to the date filter); the date filter is where they will sit. Whether picture tags share the camera tags' vocabulary is still to be decided.

### ROI management

- Draw normalized rectangular ROIs on an ingested frame
- Pin a preferred frame as the ROI-editor background
- Edit existing rectangles by dragging or resizing
- Define quality ROIs
- Define a product-classification ROI and its product classes
- Define product-specific ROIs
- Share a camera-level quality ROI across selected products
- Delete an ROI with confirmation and purge its associated state
- The frame picker leaves out soft-deleted frames (`GET /cameras/{camera}/frames` drops them from `frames` and `total`; v1.28.0)

### Classification

- **Outliers in the View switch (v1.57.0):** the switch is now **Grid | Scatter | Outliers**. Outliers is the Outliers tool of the Dedup pages (`classify/OutlierPanel.tsx`, shared) inside Classify (`classify/ClassifyOutliers.tsx`): choose the embedding, set k, press **Score outliers**, and the ROI's pictures are listed from the most isolated one as cards to label or delete on the spot (stamped `Outliers`); a label or delete reloads Classify's counts and grid. It uses Classify's own grid settings like the Scatter view. Scatter and Outliers share the embedding choice (`classify/useDedupState.tsx`, the Dedup setting of the ROI). The scores are not kept when you switch views; press the button again.
- **Grid | Scatter switch (v1.54.0):** Classify has a **View** switch under the class counts. **Grid** (the card grid with filters, always the default) or **Scatter**: the 2D map of this ROI's pictures, where dragging a rectangle selects many at once and one click labels them all as a class (for the product ROI: the products), clears them, or deletes them, exactly as on the Scatter page. The map code is shared, not copied: `classify/ScatterWorkbench.tsx` (the `useScatterMap` hook, `ScatterMapView`, `ScatterSelection`) is used by both the Scatter page and `classify/ClassifyScatter.tsx`. A map that is already computed appears at once (`GET /api/cameras/{camera}/dedup/scatter/cached`, `scatter.is_cached`: every live picture is part of the cached layout); otherwise a **Compute map** button runs the same projection job as the Scatter page. The Scatter view has its own Embedding, projection and Colour-by (label / cluster / nothing) choices; the embedding is the Dedup setting of the ROI. A label or delete from the map reloads Classify's counts and grid. The selection under the map uses **Classify's own grid settings** (pictures per page and columns, `classify/grid-settings`), so Grid and Scatter are one setting of the ROI (v1.54.1); the Scatter page keeps its separate `dedup.grid.*` setting.

- Metadata labels; source frames do not move
- Default binary quality classes: `OK` and `NG`
- Multi-class product classification
- Per-frame labeling, by buttons or by keyboard: hover a card and press 1-9 (class in listed order; the same number again removes the label), 0 (clear label) or the key left of 1 (toggle golden)
- Bulk labeling of filtered selections
- Bulk clearing of labels in the current Show filter (all pages); goldens are kept unless explicitly included, and clearing a golden's label removes its golden mark
- Per-class golden reference marks
- Goldens and labels kept consistent transactionally in the domain API
- Pagination and configurable grid columns
- Bulk state snapshots for full grid renders and targeted per-frame reads for fragment updates
- Render-scoped frame, ROI, and product-membership snapshots with explicit mutation invalidation
- Bulk Status label, golden, and version summaries
- Filtering by label state and method disagreement
- Ranking by novelty, confidence margin, and available scoring methods
- Persistent scored-result caching using plain JSON; compression was measured and rejected as latency-neutral at current scale
- Bounded bulk cache discovery and feature-cache writes
- Bounded decoded-vector batches during candidate scoring
- Concurrent exact classical comparisons and matrix-vectorized neural comparisons
- Phase-aware refresh status covering discovery, feature preparation, comparison, persistence, and grid presentation
- Bounded encoded thumbnail caches with ROI/file-change invalidation and hit/miss diagnostics
- Visible grid-card preparation plus 24-card page-size guidance for responsive labeling
- **Painting keys and deleting in place (v1.60.0):** on every label grid (Classify and the Scatter selection, Clusters, Outliers and Insights lists, all `Card`s) **X clears like 0** (press on the hovered card, or hold and sweep; the overlay and Verdict too, with the same grey cross cursor; the Detector keeps its red cross for X) and **Delete sweeps**: hold Delete and move over cards, and each unlabeled, non-golden card is deleted (a labeled card, a golden, or a picture outside the ROI's scope is never swept, because deleting clears its labels in every ROI; a single press on a hovered card still deletes it). Sweeps still never overwrite a label. The cursor for the Delete sweep is a dark circle with a bin on every grid. **A deleted card fades and stays where it is** (no reload, nothing moves, the Restore button is on the card, the numbers above update at once and are read again when the deletes settle) until the user turns the grid: another page, page size, columns, View or search, or a new list; then it is gone. Classify does it by updating the card locally and not reloading; the client lists do it once in the shared `PictureGrid` (`ghosts`, `onRestored`; the Scatter selection and Outliers take a restored picture back, Clusters cannot, so its faded card's Restore is disabled and points to Classify's *Show: Deleted*); the Detector review (Delete now sweeps there too, on cards you have not decided) drops its deleted cards when the grid is turned, while decided cards stay until Remove decided. Typing in the search field never triggers a key.
- Painting (v1.29.0, `classify/paint.ts`, used by every `Card`): hold a class key 1-9 and move the mouse over cards; each unlabeled card entered gets that label. Labeled cards keep theirs (change them with a single press) and goldens never change. Holding 0 clears labeled non-golden cards instead. Golden has no paint mode. The cursor becomes a dot in the class colour (OK green, NG red; grey cross for 0). Only real pointer movement paints (a scroll under a still pointer does not), each card acts once per stroke, and a stroke ends on key release or window blur. No stroke-level undo
- **Shared grid behaviour (v1.49.0):** every card grid works the same way and differs only in its keys, colours and what an action does. `classify/painter.ts` (`createPainter`) is the engine for "hold a key and sweep": the held key, the once-per-stroke set, the scroll guard and the **cursor**, which is a class on the page (`html.painting`, one rule the painter adds itself, `cursor: var(--paint-cursor) !important`) so it wins over the hand cursor of links and buttons, shows the moment the key goes down with the pointer over a card (not only after a move), and stays while the key is held. `classify/useGridCard.ts` is what every card uses: hover keys (Ctrl/Alt/Meta, repeats and typing never pass) and painting, with the page's callbacks `onKey`, `paint` and `cursorOf`; a card that unmounts under the pointer releases it. `classify/CardGrid.tsx` is the layout every grid uses (pager above and below, columns, a client-side page or a server page via `serverPage`, a header slot). Painters: labels on Classify and every `PictureGrid` page (`classify/paint.ts`: keys 1-9 and 0, class-colour cursor), the Detector review (`reviewPaint.ts`: A accepts, X/Delete clears, green tick / red cross) and Verdict (keys 1 OK, 2 NG, 0 or X clear; sweeping never overrides a decision of yours; the busy state is per frame so a quick sweep skips nothing). Users of `CardGrid`: `PictureGrid` (Scatter selection, Clusters, Outliers, Insights), Classify, Verdict, `ReviewGrid`.

### Vision settings: filter, mask, detector

Per (camera, feature), edited on the Detector page; see the README section for the user view.

- Pre-processing filters (OpenCV) applied to each ROI crop before features and embeddings, with live preview
- Object mask (rectangle, circle, polygon; dark grey outside) applied after the filter when enabled
  - Since v1.136.0 the same mask also exists as a **Picture edits step** (it can follow a detector target and turn with it); this per-feature mask is still what Classify and scoring read until it is moved there.
- Exemplar-based object detector (OWL-ViT, optional dependency) that finds the object per frame; the mask is translated onto each frame's trusted detection
- Stored detections with human review: accept, adjust, clear; human boxes survive re-detection
- Everything is metadata: vectors, results, scatter and cluster caches are derived and recomputed when settings or boxes change
- Frozen versions record the settings and trusted boxes (Versions page "vision" column)

### Scoring

The application presents independent scoring opinions:

- `cpu`: HSV histogram, MSE, and SSIM combined as one classical family
- `resnet18`: cosine distance between pretrained embeddings
- `resnet50`: cosine distance between pretrained embeddings

For each method, the application can show:

- Distance to the nearest golden of each represented class
- Nearest-class leaning
- Confidence margin between the two closest classes
- Novelty relative to all represented goldens

Neural methods are optional. The classical method remains available without PyTorch.
Neural inference uses configurable batches (32 on CUDA since v1.87.0) with automatic smaller-batch
retry on runtime capacity failures, while worker threads prepare the next group of pictures. Classify and near-duplicate analysis share the
same feature-cache pipeline.

Classical SSIM retains its original formula and is evaluated concurrently across
independent candidate/reference pairs. The refresh keeps decoded golden vectors
and one bounded candidate group in memory rather than decoding the complete frame
set at once.

### Pipeline stages

- Each ROI's progress through the pipeline, derived from stored state only (no new state): dedup (optional; listed right after Ingest since v1.28.0, but it still embeds an ROI crop, so it needs an ROI), ROI, filter & detector (optional), labels, goldens, scores, edge angle (optional), augmentation (optional), version, export. Statuses: done, partial, stale (scores older than the goldens), todo; `next` is the first required stage not done
- The Overview no longer shows ROI cards or stage chips (v1.177.0); a step bar (`StepBar.tsx`) shows the same strip above the pages that work on one ROI and reloads on page, ROI or camera change
- The ROI being worked on is shared between the pages through `SharedFeature.tsx` (a context with a harmless default, so a page still works on its own); the pages with an ROI selector pick the shared ROI when they offer it and publish their choice
- `pipeline.py`, `GET /api/cameras/{camera}/pipeline?feature=`, `PipelineChips.tsx`, `StepBar.tsx`. The Overview is a light list (v1.177.0): per camera its first picture, tags, products and four counts (pictures, labels, goldens, versions), with no verdicts, chain or per-ROI data; the verdict bar is on the Verdict page

### Augmentation ranges

- Augmentation page: per frame, the object's shift (px of the ROI crop) and optionally rotation (degrees) against a reference frame; suggested ranges from the central N% of the distribution, editable and saved per ROI
- Shift from a trusted stored detection box when there is one, else phase correlation refined by an ECC alignment (a rotated frame biases phase correlation); rotation from the ECC alignment; frames with no clear match are counted as not measured
- Measures and records only: it never creates or changes an image (training-time augmentation stays out of scope). Ranges are frozen in the version statistics (`stats.augmentation`) and listed on the Versions page; exports stay without a manifest
- Settings, ranges and per-frame results are metadata in `settings` (no schema change); results are signed and recomputed when the reference frame, source, rotation option, filter or detector change; changing ranges, coverage or the class filter needs no new run
- `motion.py`, `api/motion_api.py`, `views/AugmentationView.tsx`, `classify/Histogram.tsx`. Checked on synthetic images with known shifts and rotations only; not yet calibrated on real camera frames

### Edge-angle rule

- Edge angle page: draw a line along an edge, size a band, see the straightened band with the points found and the fitted line; measure the angle (0-180°) and direction (brighter side) per frame
- A separate, rule-based opinion (no PyTorch); pass/fail against an expected angle ± tolerance and polarity, taken from an OK example; frames with no usable edge are undetermined
- Settings and per-frame results are metadata in `settings` (no schema change); results are recomputed when the line, band, points or filter change; the verdict follows the current expectation without a new run
- Classify shows a badge per measured card and the Show filters `Edge angle: pass / fail / undetermined`; a freeze records the rule in the version statistics
- The crop is shown in a shared zoom/pan viewport (`ZoomPane.tsx`, pure maths in `zoomGeometry.ts`; v1.23.0): wheel zoom at the cursor (0.5x-16x), middle-button / Space+drag / background pan, Reset, 1:1, keyboard `+ - 0`, pixel and line readout, picture-size slider, view kept across frames. The layer is resized, not scaled, so handles keep their size and normalised coordinates keep working; the view is stored as zoom plus the picture point at the box centre. Edge angle (`LineCanvas`) and every `RoiCanvas` (ROI editor and Detector) use it; in draw mode a left drag draws, so panning there is middle button or Space+drag (Space/middle are taken in the capture phase, ahead of the layer's own handlers), in edit mode dragging the background pans too. The ROI editor view is kept across frames and reset on camera/product change (v1.28.0)
- `edge_angle.py`, `api/rules_api.py`, `classify_api._edge_state`, `views/EdgeAngleView.tsx`, `LineCanvas.tsx`, `lineGeometry.ts`. Checked on synthetic images with known angles only; not yet calibrated on real camera frames

### Find similar

- Classify card action (🔍≈, ResNet methods only): unlabeled, live, unmuted frames of the feature ranked by cosine distance to a labeled seed frame, over the shared embedding cache (filter and mask apply)
- A distance slider ticks everything within a distance; ticks can be edited per picture; only the seed's label is applied, in one bulk write tagged `source="similar"`; goldens are never created
- The server re-checks each frame when applying and skips any that was deleted, labeled, or is not part of the feature since the list was made
- `neighbors.py`, `api/similar_api.py` (`POST classify/similar` job, `POST classify/label-frames`), `classify/SimilarPanel.tsx`; no stored state. Distinct from Bulk label and Auto-assign, which are golden-based

### Outlier scoring

- Dedup page panel: each live frame's mean cosine distance to its k nearest other frames (k 1-20, default 5) over the Dedup embeddings, so the feature's filter and mask apply
- Most isolated frames listed first as cards (label, golden, delete); the 2D projection can be coloured by the score
- Derived on demand (`outliers.py`, `api/outliers_api.py`, `classify/OutlierPanel.tsx`); no stored state. A review aid, not a verdict; independent of the clustering parameters

### Navigation (v1.42.0-v1.50.0)

The sidebar is gone. A top bar holds the four sections (Overview, Management, Manipulation, Export; working names), the camera and product pickers and, on the right, ⚙️. Overview and Manipulation show a second-level bar of their pages/tools under it; the section button returns to the page last open in that section. A slim fixed **status bar** at the bottom (`StatusBar.tsx`) shows camera › product › ROI on the left and the hardware badge and app version on the right. The ROI editor is a Manipulation tool (a helper for focusing on a detail), not a setup step. In Manipulation, **Scatter, Clusters, Outliers** (group label "Duplicates", `/dedup/:tool`, `/dedup` redirects to Scatter) are three separate tools in the second-level bar. The right options panel scrolls independently of the centre (`.right-panel-body`; the column height follows the measured top-bar height in `--top-h`). **Tool icons (v1.44.0):** each tool in the second-level bar has a drawn two-tone icon (`ToolIcon.tsx`), muted grey until the tool has left a trace on the camera, in its own colour after (Overview and Status are always colourful). Used means: stored settings/results (Clusters mutes or snapshot, ROIs, Detector filter/mask/detector, Edge angle rule, Augmentation settings, versions, Verdict decisions) or an action made from the tool (a label whose `labels.via`, or a delete whose `deleted_frames.source`, names it). Just opening a tool does not count. `tools_used.py` derives it on read (no stored state, no schema change), `GET /api/cameras/{camera}/tools-used`; `App.tsx` reloads it on camera change and after data changes. Scatter, Clusters, Outliers and Insights now pass `via` with their label/delete calls (optional `via` on `PUT classify/label`, `POST classify/delete` and `delete-bulk`). Limit: a frame has one label row, so a later relabel by another tool overwrites `via`, and older labels/deletes stay unattributed. **Shared picture grid (v1.45.0):** `classify/PictureGrid.tsx` is the one component behind the card grids that show a client-side list of frames: the Scatter selection, Clusters, Outliers and the Insights matrix cell. It owns the pager (above and below), the card grid, the busy state and the picture viewer, and sends every label, golden and delete through one place, stamped with the tool name (`via`). Each successful change is reported once: `onChanged(frame, card)` (label, golden, restore) or `onDeleted(frame, card)`; the tool keeps the frames, marks and page. Insights runs it with `viewer={false}` and `restorable` (its cells keep deleted cards, as before). Classify (server-paged cards with scores) and Verdict (decision cards) keep their own grids; the app-wide "something changed" event is still `DATA_CHANGED` in `api.ts` (fired by every non-GET request). Still to do from `discussions/picture-sorter-ui-navigation-handover.md`: the "frame position" part of the status bar (not found in the app; only camera/product/ROI are shown), then the other pages' options panels.

### Dedup page layout and the options panel (v1.31.0-v1.43.0)

The Dedup page is the trial ground for a new page layout; the plan is to copy it to the other pages once the user is happy with it. **None of it has been seen in a real browser by Claude, or used on the real cameras**: it is covered by tests only.

- **Options panel** (`SidePanel.tsx`): a collapsible panel on the right (`»` hides it; collapsed state is remembered in the browser for every page). It holds, top to bottom: Embedding, Feature (ROI), then the controls of the **selected tool** (Scatter, Clusters or Outliers, each with a title and an info tip; `ToolControls` in `DedupView.tsx`). The product is chosen in the top bar. A status card above the panel shows the number of frames in scope (hidden while the panel is collapsed).
- **One tool at a time:** the top bar picks the tool (v1.43.0 replaced the accordion groups and the "● active" tag). `DedupView` is one component for all three tools (one route `/dedup/:tool`), so each tool's results are kept while another is selected: switching back shows them at once. Outlier scores are discarded when the ROI or the embedding changes; a scatter map is dropped when the embedding changes and refreshed when a new clustering is made.
- **Clusters tool:** Epsilon and Min points (`WheelRange` sliders, they also answer the mouse wheel), then one line with 🔍 Cluster, ↺ (revert the sliders to the last clustering) and 🔇 (apply mute; disabled when nothing would be muted or Clusters is not active), and the line "N frame(s) will be muted". The centre has a row of equal-width tabs ("0 (12)", ... "Unique (3)") above the shared paged card grid. Each tab has a bottom line in its cluster colour (per-side border longhands; mixing `border` with `borderBottom` once made React drop the colour); the selected tab is bold with a translucent wash of its colour. The representative is the card marked "◉ rep".
- **Scatter tool:** projection (UMAP/t-SNE), Colour by (cluster / label / outlier score / nothing; falls back to labels with a note when the data does not exist), Compute projection. The map fills the centre width with a legend. `POST /dedup/scatter` takes `method` (the embedding) and needs no clustering; it returns each point's `label`, `golden`, and `cluster`/`representative` only when a clustering for that embedding is held. The frames in the dragged rectangle appear in the shared paged card grid under a button row between map and grid (class-coloured "Label N as X" in one group, a red "Delete these N frame(s)…" apart); labels, goldens and deletes made there show on the map without projecting again (`overrides` in `DedupView`).
- **Outliers tool:** k slider (wheel) and Score outliers; result cards in the centre (`useOutliers`, `OutlierControls`, `OutlierResults` in `classify/OutlierPanel.tsx`).
- **Info tips** (`InfoTip.tsx`): explanatory text moved off the page into an "i in a circle" icon in a group's title row, shown on hover or keyboard focus. The headings and paragraphs it replaced are gone, as are the "Hover a card and press 1 ..." hint lines above the card grids of Classify, Insights, Outliers and Verdict (shortcuts live in the buttons' hover hints; class buttons also say how to paint with a held key). The plan is to treat the other pages' explanatory text the same way.
- **Picture viewer (shared since v1.48.0):** `classify/PictureViewer.tsx` is the one overlay shell: browsing (◀ n / N ▶ and the arrow keys), a page toolbar slot, picture tools, the picture area (given the width the window leaves), the **file name under the picture** (selectable, wrapping; long names no longer take room at the top), a hint line, Esc, and key capture (keys are taken in the capture phase and stopped, so the cards under the overlay never act too). Pages supply `toolbar`, `tools`, `onKey` and the picture. `classify/FramePane.tsx` is the full frame in a zoom pane with an optional yellow outline (zoom and pan kept across frames); `classify/useBrowse.ts` follows the shown frame while the list shrinks (a deleted or decided frame leaves: carry on with the one in its place, close when none is left). Users: `FrameViewer.tsx` (labels, golden, delete / restore, ROI outline; used by `PictureGrid` for the Scatter selection, Clusters, Outliers and Insights, and by Classify for the cards of the page shown), `VerdictViewer` in `views/VerdictView.tsx` (1 OK, 2 NG, 0 clear), and the Detector review editor in `views/DetectorView.tsx` (an editable `RoiCanvas` on the filtered crop: Enter or A accepts and moves on, Delete or X clears, Z undoes). Clicking a card's picture opens it (Ctrl/middle click still opens a tab). Deleted frames kept on show (Classify "Deleted", Insights cells) cannot be labeled in the viewer and have a Restore button.
- **Product picker:** the product is one app-wide choice (remembered per camera), picked in the top bar on every page. No page carries its own picker (v1.42.0 removed `PRODUCT_IN_PANEL` and the Dedup panel picker).
- **Status bar right side and ⚙️ (was the sidebar foot until v1.42.0):** a hardware badge (`HardwareBadge`, from `GET /api/device` = `embedding.device_info()`: kind amd/nvidia/cpu, label, card/CPU name, compute API, and a hint when a GPU exists but the installed PyTorch cannot use it), in the bottom status bar beside the app version and date; the icon-only ⚙️ Configuration link sits at the right of the top bar (clicking it again on Configuration returns to the previous page). The badge has three looks (card picture, chip row, banner); clicking it cycles them and the choice is kept in the browser. The pictures are drawn SVGs. **The user has not yet chosen a look; the other two and the click-to-cycle are to be removed once they do.**
- **Step bar:** every successful non-GET request fires a `picturesorter:changed` window event (`api.DATA_CHANGED`); the step bar reloads its pipeline 300 ms after the last one, so the "N of M frames labeled" count follows labeling without a page change.
- **Remembered in the browser** (`lastSession.ts`, `picturesorter.*` keys): last camera, product and ROI per camera, last page, panel collapsed, hardware badge look. The root address redirects to the last page.
- **Other:** `run.sh` prefers `.venv-rocm` when it exists (`PICTURE_SORTER_VENV=.venv` forces the CPU environment). The ROI editor's delete confirmation sits inline on the right of the row. The Overview "New camera" form is one line.

### Verdicts (v1.26.0)

- One OK / NG verdict per picture (`verdicts.py`, `api/verdicts_api.py`, `views/VerdictView.tsx`, `VerdictBar.tsx`): inputs are the OK / NG labels of the quality ROIs; all equal = automatic verdict, any mix = contradiction, none = open. Derived on read; only the user's decisions are stored (`verdict_decisions`, schema v8) with a signature of the inputs, so a later label change makes the decision stale
- Labels record where they were set (`labels.via`: Classify, Classify bulk, Classify auto-assign, Dedup, Find similar, ...; older labels show "page unknown")
- Endpoints: `GET /api/cameras/{camera}/verdicts/summary`, `GET /api/cameras/{camera}/verdicts?status=&page=&per_page=`, `PUT /api/cameras/{camera}/verdicts/decision`; `/api/overview` carries the summary per camera
- **Verdict cards draw the Classifiers' rectangles; a decided card stays (v1.121.0).** Each card lists `boxes`: the rectangle every Classifier that labelled the picture uses on it (`verdicts.boxes_for`, fractions of the whole picture; an anchored one is where the detector found its box), drawn over the thumbnail in the class colour (OK green, NG red) with the Classifier name as a tag. No rectangle for a Classifier that did not label the picture, found no box, has none drawn yet, covers the whole picture, or reads a Picture edits box (its rectangle is in edited-picture terms, not mapped yet). Deciding no longer reloads the list: the card is replaced in place by the answer of `PUT /verdicts/decision`, and when it no longer matches the filter it is dimmed and stays until **Refresh** (new button) or another filter / page, which also drops it; this keeps sweep-painting (1 / 2 / 0 / X) stable. Tests: `tests/test_verdicts.py` (`VerdictBoxTests`), `views/VerdictView.test.tsx`.
- The Verdict page shows the bar (OK, NG, contradictions, stale, open, duplicates = open and muted by Dedup) and the deleted count
- Export and project versions from verdicts: see Versions below (v1.27.0). The old golden-only export of ROI versions was removed; the pipeline stage "Export" now means the latest project version was exported
- The Verdict page shows its cards like Classify (v1.29.2): the shared pager (first/prev/next/last, per page, columns) and a column grid instead of a picture-size slider, plus hover keys (1 = OK, 2 = NG, 0 = clear my decision). Verdict has no ROI, so per-page and columns are stored camera-wide (`verdict.grid.perpage` / `verdict.grid.cols`, `PUT /verdicts/grid-settings`, returned as `settings` by the listing) rather than in Classify's per-ROI setting

### Confusion matrix (formerly the Insights page)

The confusion matrix is the **first region of the options panel** of a **step-2 Classifier**, in every Classify view (Grid, Scatter, Outliers); the old *Insights* page and route were removed in v1.159.0, and the separate view in v1.160.0.

- One matrix, for **ResNet50 only** for now (`classify_view.MATRIX_METHOD`; several methods or computations are for later). `GET /cameras/{camera}/insights` (`insights.py`): rows = your label, columns = what the model says. Goldens are left out, and so are pictures muted in this Classifier, so every other labeled picture is a test of what the goldens teach. The accuracy and the pictures it could not score are shown under it.
- It is read again on **Refresh scores** (and when a label or golden changes) and greyed out with a note while `stale.goldens`, `stale.frames` or a missing ResNet50 score says the scores are older than the goldens or pictures. Where it cannot be calculated the region says why: ResNet50 off (`method_off`), goldens in one class only, no test pictures, no scores yet.
- A number in the matrix opens the **one Classify Grid** on that cell: each cell is an entry of the *Show* box (`classify_view.matrix_view_name`, offered for a step-2 Classifier, one per cell, ResNet50 only). The Show box therefore names the open cell, and *Order by*, paging, the keys and the coloured borders of step 2 are the Grid's own. OK is the positive class: a labeled OK the model calls NG is a *false negative*, a labeled NG it calls OK a *false positive*, and the entries add the plain meaning in brackets, e.g. `R50 · False negative (labeled OK, model says NG)`. With classes other than OK / NG the entry reads `R50 · A → leans B`.

These views evaluate the curation aid; they do not establish classifier accuracy.

### Versions

- Freeze labels and goldens as a numbered snapshot
- Store frame hashes, counts, notes, and available score statistics
- Keep one active version per camera and feature
- Compare version counts with the preceding version
- Replace working metadata from an earlier snapshot without deleting saved versions
- **Only goldens (v1.64.0):** a project version freezes by default only the pictures that are golden (OK / NG) in at least one ROI and have a valid verdict (`versions.project_candidates`, `labels.quality_golden_frames`; product-sorting goldens do not count); the verdict decides the class and the golden mark decides that the picture is exported. A tick box **Only goldens** (default on, `goldens_only` in `POST /project-versions`) takes every verdict picture when unticked. The version records `not_golden` (verdict pictures left out for having no golden mark) in its counts and `stats.export.goldens_only`; `GET /project-versions` returns `golden_verdicts` (what a goldens-only freeze would take now). Earlier project versions (v1.27.0-v1.63.x) contain every verdict picture.
- Project versions (v1.27.0): freeze the verdicts (`versions.freeze_project`, reserved feature `@project`, items of kind `verdict`), export OK / NG pictures into `exports/project/v<NNN>__<name>/<class>/` (`versions.export`, `GET/POST /api/cameras/{camera}/project-versions`, `POST .../{id}/export`), `ProjectVersions.tsx`. Pictures without a valid verdict are not in a version; no revert
- Verify hashes during export
- Report missing or changed source frames
- Record values measured downstream (metric name, number, day, note) against a version; compare them across versions; edit and delete entries (`version_results`, schema v7). The app only stores them: they never affect scoring, and the metrics themselves are defined by the downstream system

## Active architecture

The application is a FastAPI backend (`app/backend/`) that wraps the domain modules and serves a React + TypeScript single-page app (`app/frontend/`). The backend binds `127.0.0.1` and has no authentication: it is a local single-user tool.

### Entry point and configuration

- `app/backend/api/main.py` — FastAPI app factory; serves the built frontend (`app/frontend/dist`) with SPA fallback
- `app/backend/config.py` — paths, classes, metric families, and optional embeddings
- `app/backend/api/jobs.py` — in-memory background jobs (one worker) for ingest, scoring, clustering, projection; polled via `GET /api/jobs/{id}`

### Domain and persistence

- `app/backend/roi.py` — ROI representation and normalized cropping
- `app/backend/datamodel.py` — camera, product, feature, and frame scoping
- `app/backend/ingest.py` — import and exact duplicate detection
- `app/backend/db.py` — SQLite schema and low-level persistence
- `app/backend/labels.py` — direct label/golden state and transactional invariants
- `app/backend/versions.py` — freeze, revert, and export behavior
- `app/backend/flow.py`, `rotsearch.py`, `api/flow_api.py` — detector / Calculate / Evaluation boxes and the rotation-aware search (v1.66.0)
- `app/backend/chain.py` — the Chain canvas as a view of the ROIs: boxes, derived arrows, per-box status, layout in the `chain.canvas` setting (v1.51.0)
- `app/backend/products.py` — renaming a product with everything that carries its name (`db.rename_products`, one transaction; v1.63.0)


### Chain, step 2 and Models (backend, added after the list above)

All are flat modules in `app/backend/` (see `CLAUDE.md` for the import rule); their versions are in [[changelog]].

- `flow.py`: the Chain graph (boxes, lines, step flag, numbering and `uid`), the detector search with `rotsearch.py`, Calculate and Evaluation values. `lines.py` and `class_lines.py`: what a line carries and which lines are allowed, and the lines into a Classifier's class dots. `anchor.py`: a Classifier anchored to a detector or a Box. `step_two_measures.py`: the step-1 Evaluations a step-2 Classifier's viewer draws (v1.164.0). `masking.py`: the mask step of Picture edits.
- `dedup_box.py`, `dedup_view.py`, `dedup_basis.py`: the Dedup box, what it compares, and the fingerprint that flags changes above it.
- `piles.py`: Ingest OK / Ingest NG, read from the last Freeze. `box_module.py`: the Box and its rectangles. `export_box.py`: Freeze and Export, including the rectangles stored in a freeze.
- `ds_export.py` (with `ds_assets.py`): the DS import zip, one camera or a collection. `model_sets.py`: the datasets a model can be built from. `model_store.py` with `api/models_api.py`: saved models, numbered builds, their manifests and the overlap check; schema v11 holds `models`, `model_builds` and `model_build_items`.
- `applog.py`: structured logging; `startup.py`: the background start-up steps.

### Scoring

- `app/backend/curation.py` — classical feature extraction and distances
- `app/backend/embedding.py` — optional pretrained ResNet embeddings
- `app/backend/classify.py` — multi-class scoring and the shared persistent feature cache
- `app/backend/dedup.py` — near-duplicate embedding clustering using the shared cache
- `app/backend/outliers.py` — k-nearest-neighbour isolation score over the same embeddings
- `app/backend/pipeline.py` — the pipeline stage of each ROI, derived from stored state
- `app/backend/motion.py` — object shift/rotation measurement against a reference frame and the suggested augmentation ranges
- `app/backend/methods_config.py` — which scoring methods are active (global setting `methods.active` in `settings`, pseudo-camera `_global`); `classify.methods_available()` follows it; `api/config_api.py` serves `GET/PUT /api/config/methods` (v1.24.0)
- `app/backend/split_simulation.py` — the split simulation (v1.174.1, stage 1 of `plans/split-aware-simulation.md`; backend only): repeats the downstream system's random 90/10 split over an exported set and reports, per class, the worst (5th percentile), typical and best accuracy over the runs, and per picture how often it was hidden and missed. Pure function of frames, embedding and labels; served by `split_job.py`.
- `app/backend/split_extras.py` — the extras of the split simulation (v1.174.2, stage 2 of the same plan; backend only): per class, ranks the labelled pictures that are not exported by how much each fills a gap (farthest from the class's exported pictures, greedy so picks spread), flags pictures whose nearest labelled picture is of another class (`suspect`), and shares about 11% extras between the classes. Pure function of frames, embedding and labels; served by `split_job.py`.
- `app/backend/split_job.py` with `api/split_api.py` — the split simulation of one step-2 Classifier (v1.175.0, stage 3 of the plan; backend only): the exported set is the Classifier's goldens, the other labelled, unmuted pictures are the pool; `GET/POST/DELETE /api/cameras/{camera}/classify/split` give the state (with `stale`), run it as a job (`runs`, `seed`, `use_pool`) and clear it; the last result and the history of rounds (the trend of the gap) are kept in the camera's settings under `split.sim.<feature>`. The page is `classify/SplitPanel.tsx` (v1.176.0).
- `app/backend/model_sets.py` — the datasets a model (DS dataset collection) can be built from: step-2 freezes with rectangles, OK / NG counts and picture sizes per camera; `api/models_api.py` serves `GET /api/models/datasets` (v1.152.0; plan `plans/dataset-collection.md`)
- `app/backend/model_store.py` — saved models (pinned freezes, dataset names, classes), builds and their manifests in the database (schema v11); `api/models_api.py` serves `/api/models/...` (v1.154.0)
- `app/backend/edge_angle.py` — edge-angle measurement, verdict, settings and per-feature results (rule-based family)
- `app/backend/rotsearch.py` — rotation-aware template search (v1.65.0, plan `plans/detector-calc-chain.md` phase 1; no UI yet): finds an example crop in a picture at any turn (coarse step on a shrunk copy, fine step on the full picture, parabola for sub-step angle and sub-pixel centre), `find_targets` for named examples, `region=` to search inside another match's box. On synthetic pictures with a planted asymmetric pattern: centre error about 0.07 px, angle error about 0.2 deg, 150-250 ms per picture (250-500 px, 40-64 px example); checked with `benchmark_rotsearch.py` and on OpenCV 4.8 and 5.0. **Not checked on real camera frames.** Angle convention: degrees, counter-clockwise as seen on screen.
- `app/backend/neighbors.py` — nearest unlabeled frames to a labeled seed, and the guarded batch-apply of the seed's label
- `app/backend/classify_view.py` — presentation-neutral filtering, sorting, bars, bulk and auto-assign selection
- `app/backend/suggest_goldens.py` — most-uncertain, diversity-spread golden suggestions; `peaks` = density peaks over any frames + embedding
- `app/backend/golden_start.py` — Start goldens: first goldens per class from embeddings alone (facility location, medoid, density, cluster, farthest, boundary; coverage curve)
- `app/backend/insights.py` — per-method confusion matrices
- `app/backend/thumbs.py` — bounded-cache ROI cutout and square thumbnails
- `app/backend/preprocess.py`, `masking.py`, `vision_settings.py` — per-feature OpenCV pre-processing filters and rectangle/circle/polygon object masks (dark-grey outside) applied to ROI crops before features/embeddings (Detector page)
- **Detector review (v1.48.0, reworked v1.50.0):** v1.50.0: the cards have icon-only buttons (✓ accept, ✕ clear box, 🗑 delete picture, ↶ undo; the hover hint names the key); **Delete deletes the picture** through the same `POST classify/delete` as every page (`via` "Detector"; never painted), **X clears the box**, A/Enter accepts, Z undoes a decision or a delete (a deleted card stays in place dimmed, `ghosts`, until the grid is reseeded; undo restores the frame through `classify/restore`); painting is A and X only. `reviewList.ts` holds the filter (Needs review, Unsure, No detection, Trusted, Accepted = `human` + `reviewed`, Adjusted = `human` + `manual`, All; each with its count) and sort (least / most confident, file name, furthest / nearest to the first exemplar's centre; frames without a box last) logic; both choices are kept in `lastSession`. The review header shows only those two choices and a hover tip with the keys (the keys are no longer written out on the page). Detection runs on the **filtered** crops for both methods: `detector._filtered_crop` applies the saved filter to every frame and to the exemplar crops (tested in `FilterBeforeDetectionTests`). Earlier text: `ReviewGrid.tsx` is the queue as a paged card grid (page size and columns remembered in the browser). A decision (accept, clear, undo) shows **at once** and the card stays in place; the save runs in the background and is undone on screen if it fails (`DetectorView`: `order` = the frames in the grid, kept stable; `overrides` = decisions shown before the server confirms; `pending` guards stale list answers). **Remove decided**, leaving the step or switching Show all reseeds the grid from the server. **Painting (v1.48.1, `reviewPaint.ts`, on the shared painter since v1.49.0):** holding A (accept) or X / Delete (clear) and moving the mouse over the cards acts on every card the pointer enters, once per stroke, only on cards with a box that are not already your decision (`state` not `human`), so a sweep never overrides or clears an accepted box; the card the key was pressed on is marked handled; a scroll under a still pointer is not a sweep; the cursor shows a green tick or red cross while held. Undo (Z or the ↶ button, per card, one level) puts the frame's detections back through `POST /cameras/{camera}/vision/{feature}/detections/{frame}/restore` (`detections.restore`: rows `{x, y, w, h, conf, status}`; auto rows get the current signature). No preview is rendered for the grid (the preview hook gets no frame while only the grid is shown). Measured on temporary data: saving a decision about 6 ms and reloading the list about 7-17 ms for 200-1000 frames, so the earlier lag was the card vanishing and the queue reflowing, not the server.
- `app/backend/detector.py`, `detections.py` — exemplar-based object detector with two **methods** (`detector.method`, v1.47.0): **template matching** (default; `cv2.matchTemplate` with normalised correlation of the exemplar crop over each frame; the stored box has exactly the exemplar's size, the confidence is the correlation, up to `topk` separate peaks per exemplar, textureless exemplars skipped; about 1.5 ms per frame on the CPU, no torch or model) and **model** (OWL-ViT, optional `requirements-detector.txt`; its boxes take the exemplar's size centred on the model's own box, `sized_like_exemplar`, because the model often returns a region far bigger than the object and its confidence is relative to the frame's best box). On shifted photographs (`benchmark_detector.py --photos`) template matching found the object on every copy with 0 px error while the model's box was far off on most. Backend pluggable (tests). Run needs the model only for the model method (`vision_api.detect`). **speed (v1.45.2, v1.46.0):** the default backend encodes each exemplar once per run (`_query_embeds`, cached) and each frame once for all exemplars, takes frames in batches of `BATCH` (8), and does the non-maximum suppression in numpy (`_boxes_above_nms`) that stops after `NMS_KEEP` (10) survivors, instead of the model's per-box Python loop that synchronised with the GPU on every step. The Detector has an **input size** setting (`detector.size` in the vision settings: 768 = the model's own size, default, or 512; `vision_settings.INPUT_SIZES`; it is part of `detection_signature` only when it is not 768, so old detections stay valid) that scales the pictures before detecting: 512 is about 2.3x faster than 768 with less exact boxes (mean IoU with a planted object 0.74 against 0.92; the object was still found on every synthetic frame). Measured with `app/backend/benchmark_detector.py` (synthetic 250 x 250 frames, 3 exemplars, RX 7800 XT, ROCm, 64 frames): original code 3.1 frames/s, now 37 at 768 (same top-2 boxes as the original) and 85 at 512. `HALF = True` runs the model in half precision on a GPU (65 and 141 frames/s) but changes which boxes win on some frames (80% identical top-2 at 768), so it is off by default; batching alone added nothing measurable on this card, stored boxes with human review, and the per-frame mask offsets derived from them. Remaining work in `plans/detector-masking-plan.md` (Phase 4)

### API (`app/backend/api/`)

One thin router per area, each delegating to the domain modules above:
`cameras` (also `DELETE /cameras/{camera}` with its delete preview), `status`, `versions_api`, `ingest_api`, `frames_api` (frames and thumbnails),
`roi_api` (also the product list and product renames), `chain_api` (the Chain canvas and its layout), `classify_api` (also the whole-camera file-name search of the grid, `unmute`, live counts), `insights_api` (the matrices; their cells are Show entries of `classify_api`), `dedup_api` (also `scatter/cached`), `overview_api` (all cameras with reference frame and ROIs for the Overview page), `outliers_api`, `similar_api`, `config_api` (active scoring methods), `rules_api`, `motion_api`, `split_api` (the split simulation of a step-2 Classifier, v1.175.0), `vision_api` (filter catalogue, per-feature filter/mask/detector settings, live preview, detection job and review).

### Frontend (`app/frontend/src/`)

- `App.tsx` — top bar (title, the four sections, camera, product, hardware badge, version and ⚙️) with a second-level tool bar for sections that hold several pages and routes; `lastSession.ts` — what the browser remembers
- `SidePanel.tsx` (options panel, `PanelGroup`, `PanelSection`, `PanelPortal`: a view writes its controls into the panel), `RankContext.ts` + `RankSelect.tsx` (the top bar's *Rank using*), `CameraDelete.tsx` (delete a camera), `InfoTip.tsx`, `ProductSelect.tsx`, `WheelRange.tsx` (slider that answers the wheel), `HardwareBadge.tsx`, `StepBar.tsx`
- `api.ts` — typed API client
- `views/` — Overview, Chain, Status, Ingest, Dedup, ROI editor, Detector, Edge angle, Classify, Verdict, Augmentation, Versions (grouped into sections in `views.ts`)
- `classify/` — `SplitPanel` (the split simulation of a step-2 Classifier, in the main zone above the pictures since v1.177.1: Run, table, spread chart, rounds, extras (twins of the missed goldens, or gap-filling) and missed goldens as tables; v1.176.0), `PictureGrid` (shared paged card grid + viewer), card, bulk, clear-labels, auto-assign, suggested-goldens panels, SVG scatter (drag a rectangle to zoom and list the frames inside, optionally delete them with a note, or label them all as one of the feature's classes with the "Label N as <class>" buttons, which overwrite existing labels and keep goldens in step; right-click resets), per-day Deleted view (follows the Classify per-page / column setting and pages through the days, newest first; v1.29.1), `FrameViewer.tsx` (full-size picture overlay), cluster browser (row of cluster tabs, paged card grid per cluster with its own grid size per ROI; cards can be labeled, made golden, made representative or deleted, with the same hover keys as Classify, plus Delete)
- `views/PictureEditsPanel.tsx`, `PictureEditsWork.tsx`, `pictureEdits.ts` (`usePictureEdits`), `FilterParams.tsx` — the Picture edits box page (steps list with drag order, live Before/After picture) and the shared filter parameter controls (slider, toggle, drop-down)
- `chain/chainModel.ts` + `views/ChainView.tsx` — the Chain canvas (React Flow, `@xyflow/react`); `classify/` also holds `ClassifyKpis` (the clickable numbers), `ClassifyScatter` / `ClassifyOutliers` (the Scatter and Outliers views of Classify) over the shared `ScatterWorkbench` (map, projection job, selection) and `OutlierPanel`, `useDedupState` (embedding choice), `SearchExtras` (the viewer's Product row, Show again and the zoom-line note), `ProductNamesEditor` (rename products), `CardGrid` (also the pager's file-name search), `toolInfo`, `paint` / `painter` / `useGridCard` (sweeps)
- `RoiCanvas.tsx` + `roiGeometry.ts` — pointer-driven ROI draw/move/resize in normalised coordinates
- `views/ConfigurationView.tsx` (method checkboxes), `methodTags.ts` (CPU/R18/R50), `views.ts` (menu icons, `SECTIONS` = Overview (Overview, Status), Management (Ingest), Manipulation (Dedup, ROI editor, Detector, Edge angle, Classify, Verdict, Augmentation), Export (Versions); `CONFIG_VIEW` is the ⚙️ button at the right of the top bar)
- `ZoomPane.tsx` + `zoomGeometry.ts` — zoomable, pannable bordered picture viewport (used by `LineCanvas`; planned for the other canvases)
- `DetectorPanel.tsx` — frame strip, run bar and review panel of the tabbed Detector page (`views/DetectorView.tsx`: Filter / Detector / Review / Mask tabs, sticky save bar, shared preview); `CopyButton.tsx` — copy-to-clipboard button (Versions export path)
- `ShapeCanvas.tsx` + `shapeGeometry.ts` — editable mask shape (rectangle, circle, polygon) with drag handles
- `useJob.ts` — polls background jobs

## Storage model

```text
cameras/
  <camera>/
    unsorted/     immutable source frames
    exports/      generated version exports

data/
  picture_sorter.db
```

SQLite contains the frame/hash catalog, ROI definitions, direct current labels,
goldens, deletion and dedup-mute sets, explicit versions, settings, feature
caches, and scored-result caches. There are no event-history projections or
compatibility triggers. Images are the only camera-local file artifacts; every
piece of curation state is in the database.

## Current real-world findings

Tests on representative camera data show that many batches contain extremely similar frames.

Observed consequences include:

- ResNet embedding distances can occupy a very narrow range.
- OK/NG margins can be extremely small.
- Equal classical metric weights do not imply equal practical influence.
- SSIM currently dominates the classical family on tested data.
- MSE has contributed little to the observed ranking.
- Classical and ResNet methods provide meaningfully different opinions.

Therefore:

- Leaning is a review aid, not a calibrated prediction.
- Margin is a relative uncertainty signal, not a probability.
- Method disagreement is valuable review information.
- Bulk labeling requires human-selected thresholds and careful review.

See [[findings-real-data-method-comparison]] for the recorded measurements.

## Known limitations

### Detector

- **Template matching** (default since v1.47.0) assumes a fixed camera and an object of constant size and appearance: it copes with small light changes but not with a rotated, scaled or differently seen object. It was checked on shifted photographs and synthetic frames only, **not on the real cameras**.
- The **model** (OWL-ViT) path has been run on real frames once (275 frames, none below a 50% threshold). Its confidence is relative to each frame's best box and not calibrated, and its boxes are often much bigger than the object (the stored box now takes the exemplar's size, centred where the model put its own box, which fixes the size but not a wrong position). On shifted photographs it found the object in 0-100% of the copies depending on the picture. Check boxes in the review with *Show: All frames*.
- The mask follows the detected object by translation only; rotation and scale changes are not followed.
- Detection uses the saved settings, not unsaved edits (Run saves them first), and runs on the filtered crops of the frames and the exemplars.
- Half precision (`HALF`) is off because it changed which boxes win; the 512 input size is less exact than 768; neither was judged on real frames.

### Metric calibration

The classical metrics are nominally combined with equal weights, but their effective scales differ. The current CPU-family score is not calibrated across ROIs or datasets.

### Near-duplicate selection

Ranking by distance from goldens does not ensure diversity among the candidates selected in the same batch. Several highly ranked candidates can still be near duplicates of one another.

### Alignment and lighting

Pixel-based metrics remain sensitive to small spatial shifts and lighting changes. The current scoring pipeline does not perform explicit alignment or lighting normalization.

### Confidence interpretation

Margins are not calibrated probabilities and should not be compared blindly between unrelated ROIs or scoring methods.

### Product-aware summaries

The main hierarchy is implemented, but Status and Versions presentation still need clearer per-product grouping.

### Runtime portability

The project folder is portable, but `.venv/` is machine-specific and must be recreated after moving the project. The camera folders and SQLite database are the valuable data that must be backed up.

- Scatter projection speed: see [docs/scatter-performance.md](scatter-performance.md) (measurements, what helped and what did not).

### Downstream import (DS)

A collection written by the app from real cameras has **not** been imported into DS. What is known: a synthetic zip whose sub-datasets share one class pair imported as two classes (2026-11-03), and DS rejects a repeated collection name. Untested: duplicate sub-dataset names, whether the avatars are needed (the app writes the placeholders of a real export, `ds_assets.py`), and the same picture name in two sub-datasets. DS renames pictures and ids on import; the manifest of each build maps them back.

### Browser checks

Most behaviour from v1.51.0 on, and all of v1.152.0 to v1.157.0, was tested with a mocked API and unit tests and not clicked through in a real browser (see *Implemented capabilities*).

## Open work

### Newest (2026-12-22)

1. **Not clicked through in a browser:** the picture slots (drag from another app, clipboard), wide-window columns and page sizes, the Overview grid, embeddings ahead, 1:1 zoom memory and the Classifier "Picture" choice were tested by unit tests only.
2. **Offered, not built:** a "Not listed: camera X (no step-2 freeze with rectangles)" line on the Models page; naming the cameras hidden by "mixed sizes".
3. **Agreed, not started:** the remaining hand-written tables onto `DataTable` (Status, Versions, ProjectVersions, Models, ExportWork, Log, TimingPanel, Augmentation, SplitPanel, ClassifyInsights); thumbnail grids onto `Card`/`CardGrid`; other pages' `<progress>` bars onto `JobOverlay`; a stop button for imports (needs a backend cancel).
4. **Known gaps:** embeddings ahead has no on/off setting; collection-picture-only changes do not flag a build as changed; a Classifier fed from different Picture edits boxes uses the whole picture.

### Newest (2026-12-19)

1. **Split simulation (`plans/split-aware-simulation.md`), stages 1 to 4 built** (`split_simulation.py` v1.174.1, `split_extras.py` v1.174.2, `split_job.py` and `api/split_api.py` v1.175.0, the region `classify/SplitPanel.tsx` v1.176.0, moved to the main zone in v1.177.1), tested on synthetic data only and **not yet clicked through or run on a real camera**. To decide on real numbers: the margin for "close" in the padding rule (and with it a stop signal for the trend of the gap), whether extras next to another class should rank lower, whether the extras should favour the scarce class (today shared in proportion to the class sizes), whether to score the unexported labelled pictures (the pool is on by default). Still to decide on real numbers from a camera: the margin for "close" in the padding rule, whether goldens may be hidden in a run, whether to score the unexported labelled pictures too.

### Newest (2026-11-06)

1. **Click through v1.157.14 to v1.160.0 in a real browser:** the viewer without the gap (a Classifier on a Picture edits box with a crop and filters; hold the arrow key), *Order by: Worst fit first*, and the confusion matrix at the top of the options pane of a step-2 Classifier with real ResNet50 scores (a cell opens the Grid on its Show entry; greyed out after a golden changes; updated after Refresh scores). The tests ran on synthetic data and, for the matrix, on the classical method.
2. **Deleting modules leaves labels behind (noted, not decided):** deleting a Classifier purges its labels, but a Dedup box with no Classifier reads the pseudo-feature `whole-frame` (`dedup_box.label_source`), which no ROI deletion purges, so labels set there in earlier versions stay and colour a Dedup scatter on a "blank" canvas. Not verified on the real database (a one-off removal for `m13-podvozek-meb-feat-24` was done by hand). Options: purge `whole-frame` with the last Classifier, or a "Clear all labels" action that shows a count and asks first; the risk is wiping labels set elsewhere without noticing.
3. **Matrix, later:** several methods or computations (today only ResNet50, `classify_view.MATRIX_METHOD`); storing the matrix with a frozen version, so a freeze records what its goldens achieved.
4. **Viewer, later:** a server-side cache of rendered viewer pictures and a lighter format than full-size PNG, once the render time per picture is measured. The prefetch holds up to 160 pictures in the browser (full-size PNG bytes); not measured on real cameras.

### Newest (2026-11-04)

1. **Click through v1.152.0 to v1.157.0 in a browser:** Models page (New model, tick two cameras, Create model, Build; the zip appears under `data/models/<name>/`), shared pictures between datasets, and *Suggested center* in Classify on real pictures.
2. **Import a real multi-camera build into DS** and compare its class counts with the page totals; settle the untested DS facts listed under *Known limitations*.
3. **Not built:** deleting a model, a manifest viewer, background builds (a build is synchronous). **Parked on purpose (2026-11-03):** the model side (importing a trained `.model`, testing new pictures against it, comparing rounds); the later phases of `plans/dataset-collection.md` stay undesigned.
4. **Step 2 on real pictures,** and the open items of `memory/2026-11-02-two-step-solution-session.md` (the `memory/MEMORY.md` index names: the number convention, what NG means, real pictures).
5. **Retiring the old per-ROI Detector page and its menu item:** the mask now exists as a Picture edits step (v1.136.0), but the old masks were not moved into it and the old page was not retired (changelog v1.136.0). Not re-checked on 2026-11-04.

### Older items (kept as written before 2026-11-04, not re-checked)

Listed in recommended priority order:

0000. **Export box (built in v1.114.0, plan `plans/export-box.md`):** done: the box, its page (Freeze then Export) and the preview. Still open: the Run button for the whole Chain (comes later), a Classifier as target of an Evaluation dot, and **do not forget: retire the old Versions freeze / export (project verdict path) now that the Export box exists.**
000. **Picture edits and filters, open items (2026-10-21, session notes `memory/2026-10-21-picture-edits-session.md`):** none of v1.82.0-v1.87.0 was clicked through in a real browser by Claude or run on real cameras. **Blob detector** (agreed, not built): a detector method that takes the blobs of a filtered picture (grey, threshold, keep biggest blobs) and gives each blob's centre, axis angle and size as targets, so Calculate and Evaluation can judge axis alignment and distance (OK / NG). **Crop steps in the box that feeds an ROI** work, but the ROI editor draws on one chosen picture only and other ROIs are hidden there. **Classify speed-up (v1.87.0)** is unmeasured: compare the GPU graph and the refresh time on the RTX A2000 before and after; half precision and GPU-side preprocessing were left out because they change the vectors. A Sobel-like edge map and blob filters work on pictures of any size, but the blob size is a percent of the picture. **Picture edits with a detector behind it** is stale-aware, but a box that follows a target and feeds an ROI leaves pictures without a target with no ROI picture (no scores).

00. **Chain measurement work, open items (2026-10-19; session notes `memory/2026-10-19-chain-crop-ingest-detector-session.md` and `memory/2026-10-20-chain-lines-and-points-session.md`):** check the two-hole chain (detector, cascaded detector, Calculate, Evaluation) on the real pictures (angle precision, 175 +- 3 deg); a **reference point per detector target** (the found position is the centre of the drawn example box, so "hole plus geometry" is off the hole); a **"no anchor" badge and filter** on the Classify cards for pictures without a detector box; **tags on pictures** and the Ingest date filter (design open); a **warning for mixed picture resolutions** in one camera; straightening a turned part; dots onto a Crop; the Calculate page's geometry for points of two detectors; a detector behind an ROI / Classify with an OK / NG class filter (kept open on purpose). Two flaky tests fail under load but pass alone (`ClassifyView.test.tsx` deleted card, `test_clean_schema.py` parallel first connects).

0a. **Easy access to hidden and deleted pictures** (noted 2026-10-18): the Classify numbers now leave out deleted and muted pictures so the user works only with valid ones, but the user must keep full control of the dataset. Add one obvious place (a view on the Overview or Status page, or a small section per camera) that lists the deleted pictures (with note, time, Restore) and the muted ones per ROI (with Unmute), and shows their counts. Today deleted ones are in Classify's *Show: Deleted*, muted ones behind its *Show muted* checkbox, and either can be found by the file-name search.

0b. **Per-product outlier scoring** (proposed 2026-10-18, not built): in the Outliers view of Classify add a *Pictures* choice (All, Labeled <class>, Unlabeled) so the k nearest neighbours are searched inside one product (or OK / NG) only; the list says "Outliers among <group>, N pictures", a group too small for k says so, and the Dedup Outliers page stays on All. Needs a small backend change in `outliers.py` / `dedup_api`.

0. **Chain canvas, next steps** (`plans/chain-canvas.md`): look at the Chain page in a browser (v1.51.0-v1.57.1 were tested with a mocked API and unit tests, not clicked through), then the open items of `plans/chain-next-steps.md` (Tolerance band dragging, detector-anchored ROI); **Merge box** for A/B branches (late stage: it joins variants such as two ROIs or detectors and must never blend classical and ResNet scores); a "run the whole chain" button; the Overview rework.

1. **Look at the UI restructure, the Detector rework and everything since in a browser on real data** (v1.31.0-v1.63.2, the second half of which — the Chain page, camera delete, the Classify options panel, numbers, search, X / Delete sweeps, product rename, Rank using in the top bar — has only been tested with a mocked API; v1.31.0-v1.50.0: top bar and tool bar, status bar, tool icons, Scatter / Clusters / Outliers as tools, the shared picture viewer and card grids with painting, the Detector's method choice, the review grid with delete, undo, filter and sort) and judge it; run detection again (the default method is now template matching, so earlier detections are stale) and compare the boxes with the 768 / 512 model sizes if you keep the model. Then: choose the hardware badge look, roll the options-panel layout out to the other tools, convert their explanatory text to info tips, and decide on the parked items from `discussions/picture-sorter-ui-navigation-handover.md` (background precompute of scatter and clustering with a "ready / needs refresh" indicator, the status bar's frame position, final names for Management and Manipulation, the Detector page's remaining steps). Possible follow-up: do not drop the scatter / cluster / result caches on every accepted box when the mask is off (`vision_settings.purge_derived`).
2. **Try the 2026-10-15 tools on real data** (nothing in v1.15.0-v1.20.0 has been used on the real cameras or in a browser): Overview stage chips and the step bar, Outliers, Find similar, the edge-angle rule (angle, band width), augmentation ranges (the "not measured" counts), the downstream results form. See `memory/handover-new-tools.md`.
3. Find out which quality metrics the downstream system reports, then refine the Downstream results form (today: free-text metric names).
4. Add focused automated tests for product-scope, version, and export invariants.
5. Measure and normalize classical metric scales per representative ROI.
6. Add coverage-aware or farthest-point selection to reduce candidate redundancy.
7. Consider aligned difference views or heatmaps for faster human verification.
8. Improve per-product grouping in Status and Versions.
9. Add browser-level (end-to-end) tests for the React views; current frontend tests mock the API and cannot exercise real pointer interaction.
10. Build the `setup_torch.sh` / `setup_torch.ps1` hardware detect-or-ask helper; investigate the flaky `test_clean_schema.py::MigrationV3ToV4Tests::test_parallel_first_connects_all_succeed` ("database is locked", seen again 2026-10-18) and the occasional `DedupView.test.tsx` clustering test that fails once under the full-suite load and passes alone. See `memory/gpu-backends-rocm.md`.

Deferred (discussed, not planned): **undo of a whole sweep** (a card deleted by a sweep has Restore on it, which does not bring its labels back; a stroke-level undo with Z was proposed and not built), **frontend bundle size** (v1.51.0: 680 kB, 210 kB gzipped, so `vite build` warns above 500 kB; the Chain canvas library is most of the growth; options: raise `build.chunkSizeWarningLimit`, or load `ChainView` lazily with a dynamic `import()`; to discuss), embedding drift over time (filenames carry `dd.mm.yyyy_hh.mm.ss`), reorganizing the menu into tabs or branches, further rule-based tools (object counting, presence in a zone, colour threshold, blob area).

## Explicitly out of scope

Unless the project direction changes, the following remain outside this tool:

- Training the final production classifier
- Performing training-time image augmentation
- Automatically replacing human labels with model predictions
- Moving source frames as part of classification
- Blending classical and ResNet scores into one hidden verdict

## Running safely

Create a machine-local Python environment from the dependency files and run:

```powershell
./run.sh
```

Tests and verification must use temporary locations through:

```text
CURATION_CAMERAS_ROOT
CURATION_DATA_DIR
```

They must not mutate the real camera folders or `data/picture_sorter.db`.

## Documentation authority

For current work, read:

1. `CLAUDE.md` — concise working instructions and critical invariants
2. `docs/current-project.md` — current state and architecture
3. `docs/data-model.md` — canonical domain model
4. `docs/methodology.md` — stable scoring concepts
5. `docs/changelog.md` — version-by-version history; search it, do not read it whole

Historical rationale may be consulted from `memory/` and `plans/` when needed.

## Related documents

- [[changelog|Version-by-version history]]
- [[data-model|Canonical data model]]
- [[methodology|Scoring methodology]]
- [[findings-real-data-method-comparison|Real-data scoring findings]]
- [[flow-and-roadmap|Historical flow and roadmap]]
- [[multi-product-hierarchy|Multi-product hierarchy design]]
- [[classify-and-versioning|Classification and versioning design]]
- [[todo-roi-image-fullwidth|ROI editor sizing issue]]

## Platform status

- GPU backends: ResNet and the detector run on whatever PyTorch build is installed per machine: CPU, Nvidia CUDA, or AMD ROCm (Linux only). Device selection is automatic (`embedding.active_device()`); `embedding.device_label()` names the vendor in the UI. Windows + AMD uses the CPU build. ROCm is verified on the Linux dev machine (RX 7800 XT, `gfx1101`, torch 2.14.1+rocm7.2, no `HSA_OVERRIDE_GFX_VERSION` needed) in a separate `.venv-rocm` (git-ignored; `run.sh` prefers it when present, `PICTURE_SORTER_VENV=.venv` forces the CPU one): all backend tests pass; on 256 synthetic 320x240 frames resnet18 ran at about 678 frames/s vs 163 on CPU, resnet50 about 405 vs 59, with identical embeddings (cosine 1.0); OWL-ViT detection took about 95 ms/frame vs 367 ms on CPU with the same box. Windows + Nvidia and Windows + AMD (CPU) remain untested here. An install/detect helper script (`setup_torch.sh`/`.ps1`) is planned, not built.

- Linux: verified (development platform).
- Windows: expected to work but **untested** since the move to FastAPI + React; `run.sh` is bash-only; Windows uses `run.ps1` or the manual commands in the README section "Running on Windows". `run.ps1` mirrors `run.sh` but has never been run (written without a Windows machine).
