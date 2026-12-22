"""SQLite persistence for current curation state, snapshots, and caches.

Images and ROI geometry remain filesystem data. Everything that benefits from
indexed lookup or transactional updates lives in one SQLite database. State
tables are authoritative current values; deliberate dataset history is captured
through explicit Versions rather than implicit append-only event logs.
"""
from __future__ import annotations

import contextlib
import contextvars
import json
import re
import sqlite3
import threading
import time
from pathlib import Path

import config
import perf
import samples


SCHEMA_VERSION = 13


class DatabaseResetRequired(RuntimeError):
    """Raised when an older incompatible database must be reset explicitly."""


# Models (v1.154.0): a saved, named set of pinned step-2 freezes that is built into DS collection zips, one build per round, and the
# manifest of what went into each build. Not per camera: no ``camera`` column on purpose, so deleting a camera neither removes a
# model nor erases the record of what an earlier build contained (``source_camera`` is that record).
_MODELS_SQL = """
CREATE TABLE IF NOT EXISTS models (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    name                TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created             REAL NOT NULL,
    updated             REAL NOT NULL,
    include_without_box INTEGER NOT NULL DEFAULT 0,
    datasets_json       TEXT NOT NULL DEFAULT '[]',
    thumb               TEXT NOT NULL DEFAULT '',
    class_thumbs_json   TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS model_builds (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    model_id            INTEGER NOT NULL,
    number              INTEGER NOT NULL,
    collection_name     TEXT NOT NULL,
    created             REAL NOT NULL,
    zip_path            TEXT NOT NULL,
    written             INTEGER NOT NULL,
    include_without_box INTEGER NOT NULL DEFAULT 0,
    datasets_json       TEXT NOT NULL,
    report_json         TEXT NOT NULL,
    UNIQUE (model_id, number)
);

CREATE TABLE IF NOT EXISTS model_build_items (
    build_id      INTEGER NOT NULL,
    source_camera TEXT NOT NULL,
    version_id    INTEGER NOT NULL,
    dataset       TEXT NOT NULL,
    name          TEXT NOT NULL,
    file          TEXT NOT NULL,
    frame         TEXT NOT NULL,
    hash          TEXT NOT NULL DEFAULT '',
    class         TEXT NOT NULL,
    ds_class      TEXT,
    x1            INTEGER,
    y1            INTEGER,
    x2            INTEGER,
    y2            INTEGER,
    width         INTEGER NOT NULL,
    height        INTEGER NOT NULL,
    PRIMARY KEY (build_id, dataset, name)
);
CREATE INDEX IF NOT EXISTS idx_model_build_items_hash ON model_build_items(hash);
"""

_SCHEMA = f"""
CREATE TABLE IF NOT EXISTS frames (
    camera    TEXT NOT NULL,
    filename  TEXT NOT NULL,
    hash      TEXT NOT NULL,
    orig_name TEXT NOT NULL,
    created   REAL NOT NULL,
    removed   REAL,
    width     INTEGER,
    height    INTEGER,
    PRIMARY KEY (camera, filename),
    UNIQUE (camera, hash)
);
CREATE INDEX IF NOT EXISTS idx_frames_hash ON frames(camera, hash);

CREATE TABLE IF NOT EXISTS rois (
    camera        TEXT NOT NULL,
    name          TEXT NOT NULL,
    x             REAL NOT NULL,
    y             REAL NOT NULL,
    w             REAL NOT NULL,
    h             REAL NOT NULL,
    role          TEXT NOT NULL DEFAULT 'quality',
    classes_json  TEXT,
    products_json TEXT,
    position      INTEGER NOT NULL,
    updated       REAL NOT NULL,
    PRIMARY KEY (camera, name)
);
CREATE INDEX IF NOT EXISTS idx_rois_camera_position ON rois(camera, position);

CREATE TABLE IF NOT EXISTS labels (
    camera  TEXT NOT NULL,
    feature TEXT NOT NULL,
    frame   TEXT NOT NULL,
    hash    TEXT NOT NULL DEFAULT '',
    class   TEXT NOT NULL,
    source  TEXT NOT NULL DEFAULT 'manual',
    updated REAL NOT NULL,
    via     TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (camera, feature, frame)
);
CREATE INDEX IF NOT EXISTS idx_labels_feature ON labels(camera, feature, class);

CREATE TABLE IF NOT EXISTS goldens (
    camera  TEXT NOT NULL,
    feature TEXT NOT NULL,
    frame   TEXT NOT NULL,
    hash    TEXT NOT NULL DEFAULT '',
    class   TEXT NOT NULL,
    updated REAL NOT NULL,
    PRIMARY KEY (camera, feature, frame)
);
CREATE INDEX IF NOT EXISTS idx_goldens_feature ON goldens(camera, feature, class);

CREATE TABLE IF NOT EXISTS deleted_frames (
    camera  TEXT NOT NULL,
    frame   TEXT NOT NULL,
    hash    TEXT NOT NULL DEFAULT '',
    source  TEXT NOT NULL DEFAULT 'user',
    updated REAL NOT NULL,
    note    TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (camera, frame)
);

CREATE TABLE IF NOT EXISTS dedup_mute (
    camera     TEXT NOT NULL,
    feature    TEXT NOT NULL,
    frame      TEXT NOT NULL,
    hash       TEXT NOT NULL DEFAULT '',
    cluster_id INTEGER NOT NULL,
    source     TEXT NOT NULL DEFAULT 'dedup',
    updated    REAL NOT NULL,
    PRIMARY KEY (camera, feature, frame)
);
CREATE INDEX IF NOT EXISTS idx_dedup_mute_feature ON dedup_mute(camera, feature);

CREATE TABLE IF NOT EXISTS score_cache (
    hash    TEXT NOT NULL,
    feature TEXT NOT NULL,
    roi_key TEXT NOT NULL,
    kind    TEXT NOT NULL,
    vec     BLOB NOT NULL,
    ts      REAL NOT NULL,
    PRIMARY KEY (hash, feature, roi_key, kind)
);

CREATE TABLE IF NOT EXISTS versions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    camera      TEXT NOT NULL,
    feature     TEXT NOT NULL,
    number      INTEGER NOT NULL,
    name        TEXT NOT NULL,
    notes       TEXT NOT NULL DEFAULT '',
    created     REAL NOT NULL,
    counts_json TEXT NOT NULL DEFAULT '{{}}',
    stats_json  TEXT NOT NULL DEFAULT '{{}}',
    active      INTEGER NOT NULL DEFAULT 0,
    deleted     REAL,
    UNIQUE (camera, feature, number)
);
CREATE INDEX IF NOT EXISTS idx_versions_lookup ON versions(camera, feature, number);

CREATE TABLE IF NOT EXISTS version_items (
    version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
    frame      TEXT NOT NULL,
    hash       TEXT NOT NULL DEFAULT '',
    kind       TEXT NOT NULL,
    class      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_version_items ON version_items(version_id);

CREATE TABLE IF NOT EXISTS version_results (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    value      REAL NOT NULL,
    note       TEXT NOT NULL DEFAULT '',
    measured   TEXT NOT NULL,
    created    REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_version_results ON version_results(version_id);

CREATE TABLE IF NOT EXISTS verdict_decisions (
    camera     TEXT NOT NULL,
    frame      TEXT NOT NULL,
    hash       TEXT NOT NULL DEFAULT '',
    class      TEXT NOT NULL,
    inputs_sig TEXT NOT NULL,
    updated    REAL NOT NULL,
    PRIMARY KEY (camera, frame)
);

CREATE TABLE IF NOT EXISTS settings (
    camera TEXT NOT NULL,
    key    TEXT NOT NULL,
    value  TEXT NOT NULL,
    PRIMARY KEY (camera, key)
);

CREATE TABLE IF NOT EXISTS cluster_snapshot (
    camera  TEXT NOT NULL,
    feature TEXT NOT NULL,
    payload BLOB NOT NULL,
    ts      REAL NOT NULL,
    PRIMARY KEY (camera, feature)
);

CREATE TABLE IF NOT EXISTS scatter_cache (
    camera     TEXT NOT NULL,
    feature    TEXT NOT NULL,
    method     TEXT NOT NULL,
    backbone   TEXT NOT NULL,
    frames_sig TEXT NOT NULL,
    payload    BLOB NOT NULL,
    ts         REAL NOT NULL,
    PRIMARY KEY (camera, feature, method, backbone)
);

CREATE TABLE IF NOT EXISTS results_cache (
    camera     TEXT NOT NULL,
    feature    TEXT NOT NULL,
    roi_key    TEXT NOT NULL,
    golden_sig TEXT NOT NULL,
    frames_sig TEXT NOT NULL,
    payload    BLOB NOT NULL,
    ts         REAL NOT NULL,
    PRIMARY KEY (camera, feature, roi_key)
);

CREATE TABLE IF NOT EXISTS detections (
    camera  TEXT NOT NULL,
    feature TEXT NOT NULL,
    hash    TEXT NOT NULL,
    rank    INTEGER NOT NULL,
    x       REAL NOT NULL,
    y       REAL NOT NULL,
    w       REAL NOT NULL,
    h       REAL NOT NULL,
    conf    REAL NOT NULL,
    status  TEXT NOT NULL,
    sig     TEXT NOT NULL DEFAULT '',
    ts      REAL NOT NULL,
    PRIMARY KEY (camera, feature, hash, rank)
);

{_MODELS_SQL}
PRAGMA user_version = {SCHEMA_VERSION};
"""


def db_path() -> Path:
    return config.DATA_DIR / "picture_sorter.db"


def _has_user_tables(con: sqlite3.Connection) -> bool:
    return bool(
        con.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' "
            "AND name NOT LIKE 'sqlite_%' LIMIT 1"
        ).fetchone()
    )


class _SharedConnection:
    """The connection a ``shared_connection()`` block hands out: every call is passed on to the
    one real connection, except ``close()``, which only drops unsaved work, so the callers'
    usual open / use / close pattern keeps working while the connection stays open."""

    def __init__(self, con: sqlite3.Connection) -> None:
        self._con = con

    def close(self) -> None:
        if self._con.in_transaction:
            self._con.rollback()

    def __getattr__(self, name: str):
        return getattr(self._con, name)

    def __enter__(self):
        return self._con.__enter__()

    def __exit__(self, *exc):
        return self._con.__exit__(*exc)


# (thread id, wrapper) while a ``shared_connection()`` block is open in this context.
_shared: contextvars.ContextVar[tuple[int, _SharedConnection] | None] = contextvars.ContextVar(
    "db_shared_connection", default=None
)


@contextlib.contextmanager
def shared_connection():
    """Reuse one connection for every ``connect()`` made by this thread inside the block.

    Opening a connection costs a file open and a pragma, and a page that reads many small
    things (the Overview: a few thousand queries) paid that for every query. Other threads,
    and code outside the block, still get their own connections. Nested blocks share the outer one.
    """
    if _shared.get() is not None:
        yield
        return
    real = _open()
    token = _shared.set((threading.get_ident(), _SharedConnection(real)))
    try:
        yield
    finally:
        _shared.reset(token)
        real.close()


_WRITE_EPOCH = 0
_WRITE_VERBS = frozenset({"INSERT", "UPDATE", "DELETE", "REPLACE", "CREATE", "DROP", "ALTER"})
# Tables that hold what people decided or what was worked out from the pictures, never what the Chain reads (the graph,
# the stored detector boxes, the picture catalogue, deleted pictures). Writing to them does not change the epoch.
_EPOCH_NEUTRAL_TABLES = frozenset({"labels", "goldens", "score_cache", "dedup_mute", "cluster_snapshot", "scatter_cache"})
_WRITE_TARGET = re.compile(r"""^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+["`\[]?(\w+)""", re.IGNORECASE)


def write_epoch() -> int:
    """Counts the statements that changed what the Chain reads in this program (any connection opened by
    :func:`connect`; labels, goldens and caches do not count, anything unrecognised does). A result worked out from the
    database stays true while the number is unchanged."""
    return _WRITE_EPOCH


def _count_writes(statement: str) -> None:
    global _WRITE_EPOCH
    head = statement.lstrip()[:8].split(" ", 1)[0].upper()
    if head not in _WRITE_VERBS:
        return
    target = _WRITE_TARGET.match(statement)
    if target and target.group(1).lower() in _EPOCH_NEUTRAL_TABLES:
        return
    _WRITE_EPOCH += 1


def connect() -> sqlite3.Connection:
    """Open a short-lived connection, creating or upgrading the schema in place."""
    shared = _shared.get()
    if shared is not None and shared[0] == threading.get_ident():
        perf.count("db.connections.shared")
        return shared[1]  # type: ignore[return-value]
    return _open()


def _open() -> sqlite3.Connection:
    perf.count("db.connections")
    path = db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(str(path), timeout=30)
    con.row_factory = sqlite3.Row
    con.set_trace_callback(_count_writes)
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("PRAGMA foreign_keys=ON")
    version = int(con.execute("PRAGMA user_version").fetchone()[0])
    if version == SCHEMA_VERSION:
        return con
    # The UI fires several requests at once; without this lock they all try to
    # create/upgrade the schema together and fail with "database is locked".
    with _schema_lock:
        try:
            _bring_schema_current(con)
        except Exception:
            con.close()
            raise
    return con


_schema_lock = threading.Lock()


def _bring_schema_current(con: sqlite3.Connection) -> None:
    """Create or upgrade the schema; call with ``_schema_lock`` held."""
    # Another thread may have finished the upgrade while this one waited.
    version = int(con.execute("PRAGMA user_version").fetchone()[0])
    if version == SCHEMA_VERSION:
        return
    if version == 0 and not _has_user_tables(con):
        with perf.span("db.schema.initialize"):
            con.executescript(_SCHEMA)
        return
    while version in _MIGRATIONS and version < SCHEMA_VERSION:
        with perf.span(f"db.schema.migrate_v{version}_v{version + 1}"):
            _MIGRATIONS[version](con)
        version = int(con.execute("PRAGMA user_version").fetchone()[0])
    if version != SCHEMA_VERSION:
        raise DatabaseResetRequired(
            f"Database schema {version} is incompatible with clean schema "
            f"{SCHEMA_VERSION} and no forward migration is defined. "
            "Run `python app/backend/reset_database.py --yes` to remove metadata and "
            "caches; source images are kept."
        )


# --- schema migrations ------------------------------------------------------
def _migrate_v2_to_v3(con: sqlite3.Connection) -> None:
    """Add the ``rois`` table and backfill it from every ``cameras/<camera>/rois.json``.

    All DB writes (schema, rows, user_version bump) run inside one explicit
    ``BEGIN…COMMIT`` — a partial failure rolls the whole thing back and
    leaves ``user_version`` at 2 with the JSON files intact. Corrupt or
    malformed JSON is skipped (its file stays on disk for inspection). The
    source JSONs are unlinked **after** commit so we never end up with
    rolled-back DB rows but deleted files on disk.
    """
    to_delete: list[Path] = []
    con.execute("BEGIN")
    try:
        con.execute(
            "CREATE TABLE IF NOT EXISTS rois ("
            "camera TEXT NOT NULL, name TEXT NOT NULL, "
            "x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, h REAL NOT NULL, "
            "role TEXT NOT NULL DEFAULT 'quality', "
            "classes_json TEXT, products_json TEXT, "
            "position INTEGER NOT NULL, updated REAL NOT NULL, "
            "PRIMARY KEY (camera, name))"
        )
        con.execute(
            "CREATE INDEX IF NOT EXISTS idx_rois_camera_position "
            "ON rois(camera, position)"
        )
        now = time.time()
        root = config.CAMERAS_ROOT
        if root.exists():
            for camera_dir in sorted(p for p in root.iterdir() if p.is_dir()):
                json_path = camera_dir / "rois.json"
                if not json_path.is_file():
                    continue
                try:
                    data = json.loads(json_path.read_text(encoding="utf-8"))
                except (json.JSONDecodeError, OSError):
                    continue  # leave the file for the user to inspect
                if not isinstance(data, list):
                    continue
                camera = camera_dir.name
                for position, entry in enumerate(data):
                    if not isinstance(entry, dict) or "name" not in entry:
                        continue
                    classes = entry.get("classes") or None
                    products = entry.get("products") or None
                    con.execute(
                        "INSERT OR REPLACE INTO rois "
                        "(camera, name, x, y, w, h, role, classes_json, "
                        "products_json, position, updated) "
                        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        (
                            camera,
                            str(entry["name"]),
                            float(entry.get("x", 0.0)),
                            float(entry.get("y", 0.0)),
                            float(entry.get("w", 1.0)),
                            float(entry.get("h", 1.0)),
                            str(entry.get("role", "quality")),
                            json.dumps(list(classes)) if classes else None,
                            json.dumps(list(products)) if products else None,
                            position,
                            now,
                        ),
                    )
                to_delete.append(json_path)
        con.execute("PRAGMA user_version = 3")
        con.execute("COMMIT")
    except Exception:
        con.execute("ROLLBACK")
        raise
    for path in to_delete:
        try:
            path.unlink()
        except OSError:
            perf.count("db.migrate_v2_v3.json_unlink_failed")


def _migrate_v3_to_v4(con: sqlite3.Connection) -> None:
    """Add ``versions.deleted`` (NULL, or the time a version was deleted).

    Deleted versions stay as greyed-out history rows so their numbers are never
    reused. A database without a ``versions`` table is only re-stamped.
    """
    con.execute("BEGIN IMMEDIATE")  # write lock first, so a second process waits and re-checks
    try:
        columns = {row[1] for row in con.execute("PRAGMA table_info(versions)").fetchall()}
        if columns and "deleted" not in columns:
            con.execute("ALTER TABLE versions ADD COLUMN deleted REAL")
        con.execute("PRAGMA user_version = 4")
        con.execute("COMMIT")
    except Exception:
        con.execute("ROLLBACK")
        raise


def _migrate_v4_to_v5(con: sqlite3.Connection) -> None:
    """Add ``detections``: per-frame object boxes (auto, reviewed or manual) per feature."""
    con.execute("BEGIN IMMEDIATE")  # write lock first, so a second process waits and re-checks
    try:
        con.execute(
            "CREATE TABLE IF NOT EXISTS detections ("
            "camera TEXT NOT NULL, feature TEXT NOT NULL, hash TEXT NOT NULL, "
            "rank INTEGER NOT NULL, x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, "
            "h REAL NOT NULL, conf REAL NOT NULL, status TEXT NOT NULL, "
            "sig TEXT NOT NULL DEFAULT '', ts REAL NOT NULL, "
            "PRIMARY KEY (camera, feature, hash, rank))"
        )
        con.execute("PRAGMA user_version = 5")
        con.execute("COMMIT")
    except Exception:
        con.execute("ROLLBACK")
        raise


def _migrate_v5_to_v6(con: sqlite3.Connection) -> None:
    """Add ``deleted_frames.note``: an optional reason typed when a frame is deleted."""
    con.execute("BEGIN IMMEDIATE")
    try:
        columns = {row[1] for row in con.execute("PRAGMA table_info(deleted_frames)")}
        if columns and "note" not in columns:
            con.execute("ALTER TABLE deleted_frames ADD COLUMN note TEXT NOT NULL DEFAULT ''")
        con.execute("PRAGMA user_version = 6")
        con.execute("COMMIT")
    except Exception:
        con.execute("ROLLBACK")
        raise


def _migrate_v6_to_v7(con: sqlite3.Connection) -> None:
    """Add ``version_results``: downstream quality values recorded against a version."""
    con.execute("BEGIN IMMEDIATE")
    try:
        con.execute(
            "CREATE TABLE IF NOT EXISTS version_results ("
            "id INTEGER PRIMARY KEY AUTOINCREMENT, "
            "version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE, "
            "name TEXT NOT NULL, value REAL NOT NULL, note TEXT NOT NULL DEFAULT '', "
            "measured TEXT NOT NULL, created REAL NOT NULL)"
        )
        con.execute("CREATE INDEX IF NOT EXISTS idx_version_results ON version_results(version_id)")
        con.execute("PRAGMA user_version = 7")
        con.execute("COMMIT")
    except Exception:
        con.execute("ROLLBACK")
        raise


def _migrate_v7_to_v8(con: sqlite3.Connection) -> None:
    """Add ``labels.via`` (the page a label was set on) and ``verdict_decisions`` (the user's own verdicts)."""
    con.execute("BEGIN IMMEDIATE")
    try:
        columns = {row[1] for row in con.execute("PRAGMA table_info(labels)")}
        if columns and "via" not in columns:
            con.execute("ALTER TABLE labels ADD COLUMN via TEXT NOT NULL DEFAULT ''")
        con.execute(
            "CREATE TABLE IF NOT EXISTS verdict_decisions ("
            "camera TEXT NOT NULL, frame TEXT NOT NULL, hash TEXT NOT NULL DEFAULT '', "
            "class TEXT NOT NULL, inputs_sig TEXT NOT NULL, updated REAL NOT NULL, "
            "PRIMARY KEY (camera, frame))"
        )
        con.execute("PRAGMA user_version = 8")
        con.execute("COMMIT")
    except Exception:
        con.execute("ROLLBACK")
        raise


def _migrate_v8_to_v9(con: sqlite3.Connection) -> None:
    """Mutes belong to Dedup boxes now (v1.93.0): the per-ROI mute sets, cluster snapshots, scatter maps and the saved
    Dedup settings of the ROIs are removed (test data; the pictures, labels and goldens are not touched)."""
    con.execute("BEGIN IMMEDIATE")
    try:
        present = {row[0] for row in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        for table in ("dedup_mute", "cluster_snapshot", "scatter_cache"):
            if table in present:
                con.execute(f"DELETE FROM {table}")
        if "settings" in present:
            con.execute("DELETE FROM settings WHERE key LIKE 'dedup.%'")
        con.execute("PRAGMA user_version = 9")
        con.execute("COMMIT")
    except Exception:
        con.execute("ROLLBACK")
        raise


def _migrate_v9_to_v10(con: sqlite3.Connection) -> None:
    """Pictures can be removed at Ingest (v1.96.0): frames gain ``removed`` (epoch seconds, NULL = in use) and their size."""
    con.execute("BEGIN IMMEDIATE")
    try:
        present = {row[0] for row in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if "frames" in present:
            have = {row[1] for row in con.execute("PRAGMA table_info(frames)")}
            for column, kind in (("removed", "REAL"), ("width", "INTEGER"), ("height", "INTEGER")):
                if column not in have:
                    con.execute(f"ALTER TABLE frames ADD COLUMN {column} {kind}")
        con.execute("PRAGMA user_version = 10")
        con.execute("COMMIT")
    except Exception:
        con.execute("ROLLBACK")
        raise


def _migrate_v10_to_v11(con: sqlite3.Connection) -> None:
    """Models (v1.154.0): the ``models``, ``model_builds`` and ``model_build_items`` tables."""
    con.execute("BEGIN IMMEDIATE")
    try:
        for statement in _MODELS_SQL.split(";"):
            if statement.strip():
                con.execute(statement)
        con.execute("PRAGMA user_version = 11")
        con.execute("COMMIT")
    except Exception:
        con.execute("ROLLBACK")
        raise


def _migrate_v11_to_v12(con: sqlite3.Connection) -> None:
    """The picture of a model's DS collection (v1.185.0): ``models.thumb`` (base64 text, empty = the placeholder)."""
    con.execute("BEGIN IMMEDIATE")
    try:
        columns = {row[1] for row in con.execute("PRAGMA table_info(models)")}
        if columns and "thumb" not in columns:
            con.execute("ALTER TABLE models ADD COLUMN thumb TEXT NOT NULL DEFAULT ''")
        con.execute("PRAGMA user_version = 12")
        con.execute("COMMIT")
    except Exception:
        con.execute("ROLLBACK")
        raise


def _migrate_v12_to_v13(con: sqlite3.Connection) -> None:
    """The pictures of a model's classes (v1.186.0): ``models.class_thumbs_json`` ({class name in lower case: base64 picture})."""
    con.execute("BEGIN IMMEDIATE")
    try:
        columns = {row[1] for row in con.execute("PRAGMA table_info(models)")}
        if columns and "class_thumbs_json" not in columns:
            con.execute("ALTER TABLE models ADD COLUMN class_thumbs_json TEXT NOT NULL DEFAULT '{}'")
        con.execute("PRAGMA user_version = 13")
        con.execute("COMMIT")
    except Exception:
        con.execute("ROLLBACK")
        raise


_MIGRATIONS = {
    2: _migrate_v2_to_v3,
    3: _migrate_v3_to_v4,
    4: _migrate_v4_to_v5,
    5: _migrate_v5_to_v6,
    6: _migrate_v6_to_v7,
    7: _migrate_v7_to_v8,
    8: _migrate_v8_to_v9,
    9: _migrate_v9_to_v10,
    10: _migrate_v10_to_v11,
    11: _migrate_v11_to_v12,
    12: _migrate_v12_to_v13,
}


def reset_database() -> list[Path]:
    """Remove the exact SQLite database and sidecars; source images are untouched."""
    path = db_path()
    removed: list[Path] = []
    for candidate in (path, Path(str(path) + "-wal"), Path(str(path) + "-shm")):
        if candidate.exists():
            candidate.unlink()
            removed.append(candidate)
    return removed


# --- ROIs --------------------------------------------------------------------
def list_rois(camera: str) -> list[dict]:
    """Return every ROI defined for ``camera`` in UI order (by ``position``).

    Each row is a plain dict with keys ``name, x, y, w, h, role, classes,
    products`` — the JSON columns are decoded to Python lists (or ``None``).
    """
    con = connect()
    try:
        rows = con.execute(
            "SELECT name, x, y, w, h, role, classes_json, products_json "
            "FROM rois WHERE camera=? ORDER BY position",
            (camera,),
        ).fetchall()
    finally:
        con.close()
    return [_row_to_roi_dict(row) for row in rows]


def get_roi_row(camera: str, name: str) -> dict | None:
    """Return one ROI dict, or ``None`` if it doesn't exist."""
    con = connect()
    try:
        row = con.execute(
            "SELECT name, x, y, w, h, role, classes_json, products_json "
            "FROM rois WHERE camera=? AND name=?",
            (camera, name),
        ).fetchone()
    finally:
        con.close()
    return _row_to_roi_dict(row) if row else None


def replace_rois(camera: str, entries: list[dict]) -> None:
    """Atomically replace every ROI for ``camera`` with ``entries``.

    ``entries`` is a list of ROI dicts (as returned by :func:`list_rois`);
    their positions come from the list index so callers control ordering
    by passing them in the desired UI order.
    """
    now = time.time()
    con = connect()
    try:
        con.execute("BEGIN")
        try:
            con.execute("DELETE FROM rois WHERE camera=?", (camera,))
            for position, entry in enumerate(entries):
                classes = entry.get("classes") or None
                products = entry.get("products") or None
                con.execute(
                    "INSERT INTO rois "
                    "(camera, name, x, y, w, h, role, classes_json, "
                    "products_json, position, updated) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        camera,
                        str(entry["name"]),
                        float(entry["x"]),
                        float(entry["y"]),
                        float(entry["w"]),
                        float(entry["h"]),
                        str(entry.get("role", "quality")),
                        json.dumps(list(classes)) if classes else None,
                        json.dumps(list(products)) if products else None,
                        position,
                        now,
                    ),
                )
            con.execute("COMMIT")
        except Exception:
            con.execute("ROLLBACK")
            raise
    finally:
        con.close()


def _camera_tables(con: sqlite3.Connection) -> list[str]:
    """Every table that has a ``camera`` column, found from the schema so a table added later is covered too."""
    names = [r["name"] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
    return [n for n in names if any(c["name"] == "camera" for c in con.execute(f"PRAGMA table_info({n})"))]


def camera_row_counts(camera: str) -> dict[str, int]:
    """Rows the camera owns, per table (tables with none are left out)."""
    con = connect()
    try:
        counts = {t: con.execute(f"SELECT COUNT(*) FROM {t} WHERE camera=?", (camera,)).fetchone()[0] for t in _camera_tables(con)}
        return {t: n for t, n in counts.items() if n}
    finally:
        con.close()


def delete_camera_rows(camera: str) -> dict[str, int]:
    """Remove everything the database holds for one camera, in one transaction.

    That is every row of every table with a ``camera`` column (frames, ROIs, labels, goldens, versions with their
    items and results, settings of all pages, caches, detections ...) and the vectors in ``score_cache`` that belong
    only to this camera's pictures. That cache is keyed by picture content, so a vector that another camera's
    identical picture also uses stays.
    """
    con = connect()
    try:
        con.execute("BEGIN IMMEDIATE")
        removed: dict[str, int] = {}
        exclusive = [
            r[0]
            for r in con.execute(
                "SELECT DISTINCT hash FROM frames WHERE camera=? AND hash NOT IN (SELECT hash FROM frames WHERE camera<>?)",
                (camera, camera),
            )
        ]
        con.execute("CREATE TEMP TABLE IF NOT EXISTS camera_delete_hashes(h TEXT PRIMARY KEY)")
        con.execute("DELETE FROM camera_delete_hashes")
        con.executemany("INSERT OR IGNORE INTO camera_delete_hashes VALUES (?)", [(h,) for h in exclusive])
        # A cached vector is keyed by the picture hash, optionally followed by "@dx,dy" (an anchored mask).
        removed["score_cache"] = con.execute(
            "DELETE FROM score_cache WHERE CASE WHEN instr(hash,'@')>0 THEN substr(hash,1,instr(hash,'@')-1) ELSE hash END "
            "IN (SELECT h FROM camera_delete_hashes)"
        ).rowcount
        con.execute("DROP TABLE camera_delete_hashes")
        version_ids = "(SELECT id FROM versions WHERE camera=?)"
        removed["version_items"] = con.execute(f"DELETE FROM version_items WHERE version_id IN {version_ids}", (camera,)).rowcount
        removed["version_results"] = con.execute(f"DELETE FROM version_results WHERE version_id IN {version_ids}", (camera,)).rowcount
        for table in _camera_tables(con):
            removed[table] = con.execute(f"DELETE FROM {table} WHERE camera=?", (camera,)).rowcount
        con.commit()
        return {t: n for t, n in removed.items() if n}
    except Exception:
        con.rollback()
        raise
    finally:
        con.close()


def _remap_json(value, mapping: dict[str, str]):
    """``value`` with every dict key and every string equal to a key of ``mapping`` replaced (recursively)."""
    if isinstance(value, dict):
        return {mapping.get(k, k) if isinstance(k, str) else k: _remap_json(v, mapping) for k, v in value.items()}
    if isinstance(value, list):
        return [_remap_json(v, mapping) for v in value]
    if isinstance(value, str):
        return mapping.get(value, value)
    return value


#: Tables keyed by (camera, feature) whose rows follow a feature that is renamed.
_FEATURE_TABLES = ("labels", "goldens", "dedup_mute", "versions", "results_cache", "scatter_cache", "cluster_snapshot", "detections")


def rename_products(camera: str, classify_feature: str, renames: dict[str, str]) -> dict[str, int]:
    """Rename products of the product-sorting ROI, with everything that carries a product's name, in one transaction.

    A product's name is a class of the product-sorting ROI (its ``classes_json``, the ``class`` of its labels and goldens,
    of the version items and in the version counts), it is listed in the ``products_json`` of shared ROIs, and it is the
    prefix of the product's own ROIs (``<product>::<roi>``), which are keys of every table that holds a feature's data
    and the end of the settings keys of a feature. All of that is moved, so labels, goldens, versions, scores and the
    arrows of the chain stay connected. ``renames`` maps old to new; the caller has checked that no new name is in use.
    """
    cls_map = {old: new for old, new in renames.items()}
    cls_map.update({f"golden_{old}": f"golden_{new}" for old, new in renames.items()})
    con = connect()
    try:
        con.execute("BEGIN IMMEDIATE")
        moved: dict[str, int] = {}
        # the features that carry a product in their name
        feat_map: dict[str, str] = {}
        for row in con.execute("SELECT name FROM rois WHERE camera=?", (camera,)).fetchall():
            owner, sep, rest = row["name"].partition("::")
            if sep and owner in renames:
                feat_map[row["name"]] = f"{renames[owner]}::{rest}"
        # 1. the ROIs themselves: the product list of the product-sorting ROI, the shared ROIs' lists, the prefixed names
        for row in con.execute("SELECT name, classes_json, products_json FROM rois WHERE camera=?", (camera,)).fetchall():
            classes = json.loads(row["classes_json"]) if row["classes_json"] else None
            products = json.loads(row["products_json"]) if row["products_json"] else None
            if row["name"] == classify_feature and classes:
                classes = [renames.get(c, c) for c in classes]
            if products:
                products = [renames.get(p, p) for p in products]
            con.execute(
                "UPDATE rois SET name=?, classes_json=?, products_json=? WHERE camera=? AND name=?",
                (
                    feat_map.get(row["name"], row["name"]),
                    json.dumps(classes) if classes else None,
                    json.dumps(products) if products else None,
                    camera,
                    row["name"],
                ),
            )
        moved["rois"] = len(feat_map)
        # 2. the product as a class of the product-sorting ROI
        for old, new in renames.items():
            moved["labels"] = moved.get("labels", 0) + con.execute(
                "UPDATE labels SET class=? WHERE camera=? AND feature=? AND class=?", (new, camera, classify_feature, old)
            ).rowcount
            moved["goldens"] = moved.get("goldens", 0) + con.execute(
                "UPDATE goldens SET class=? WHERE camera=? AND feature=? AND class=?", (new, camera, classify_feature, old)
            ).rowcount
            con.execute(
                "UPDATE version_items SET class=? WHERE class=? AND version_id IN (SELECT id FROM versions WHERE camera=? AND feature=?)",
                (new, old, camera, classify_feature),
            )
        # 3. the product's own ROIs: every table keyed by feature
        for old_feature, new_feature in feat_map.items():
            for table in _FEATURE_TABLES:
                moved[table] = moved.get(table, 0) + con.execute(
                    f"UPDATE {table} SET feature=? WHERE camera=? AND feature=?", (new_feature, camera, old_feature)
                ).rowcount
            # the vector cache has no camera: copy the rows, so the old name's rows (other cameras) stay valid
            con.execute(
                "INSERT OR IGNORE INTO score_cache(hash, feature, roi_key, kind, vec, ts) "
                "SELECT hash, ?, roi_key, kind, vec, ts FROM score_cache WHERE feature=?",
                (new_feature, old_feature),
            )
        # 4. the version snapshots keep counts and statistics keyed by class and naming features
        snapshot_map = {**feat_map}
        for row in con.execute("SELECT id, feature, counts_json, stats_json FROM versions WHERE camera=?", (camera,)).fetchall():
            mapping = {**snapshot_map, **(cls_map if row["feature"] == classify_feature else {})}
            if not mapping:
                continue
            counts = json.dumps(_remap_json(json.loads(row["counts_json"]), mapping))
            stats = json.dumps(_remap_json(json.loads(row["stats_json"]), mapping))
            if counts != row["counts_json"] or stats != row["stats_json"]:
                con.execute("UPDATE versions SET counts_json=?, stats_json=? WHERE id=?", (counts, stats, row["id"]))
        # 5. settings: keys end with the feature (vision.<feature>, grid.cols.<feature>, ...); the chain layout names boxes by it
        node_map = {}
        for old_feature, new_feature in feat_map.items():
            node_map[f"roi:{old_feature}"] = f"roi:{new_feature}"
            node_map[f"classify:{old_feature}"] = f"classify:{new_feature}"
        for row in con.execute("SELECT key, value FROM settings WHERE camera=?", (camera,)).fetchall():
            key, value = row["key"], row["value"]
            new_key = key
            for old_feature, new_feature in feat_map.items():
                if key.endswith("." + old_feature):
                    new_key = key[: -len(old_feature)] + new_feature
                    break
            if key == "chain.canvas" and node_map and value:
                try:
                    value = json.dumps(_remap_json(json.loads(value), node_map), sort_keys=True)
                except ValueError:
                    pass
            if key == "flow.graph" and value:
                try:
                    graph = _remap_json(json.loads(value), node_map)  # the arrows into a renamed ROI's Evaluation pick
                    for node in (graph.get("nodes") or {}).values():  # a Dedup box reads a dot (a product) of a Classifier
                        src = node.get("source") if isinstance(node, dict) else None
                        if isinstance(src, dict):
                            if src.get("feature") == classify_feature and src.get("dot") in renames:
                                src["dot"] = renames[src["dot"]]
                            src["feature"] = feat_map.get(src.get("feature"), src.get("feature"))
                    value = json.dumps(graph, sort_keys=True)
                except (ValueError, AttributeError):
                    pass
            if new_key != key or value != row["value"]:
                con.execute("UPDATE settings SET key=?, value=? WHERE camera=? AND key=?", (new_key, value, camera, key))
        moved["features"] = len(feat_map)
        con.commit()
        return moved
    except Exception:
        con.rollback()
        raise
    finally:
        con.close()


def delete_roi_row(camera: str, name: str) -> bool:
    """Remove one ROI; return True if a row was actually deleted."""
    con = connect()
    try:
        count = con.execute(
            "DELETE FROM rois WHERE camera=? AND name=?", (camera, name)
        ).rowcount
        con.commit()
        return count > 0
    finally:
        con.close()


def _row_to_roi_dict(row: sqlite3.Row) -> dict:
    classes = json.loads(row["classes_json"]) if row["classes_json"] else None
    products = json.loads(row["products_json"]) if row["products_json"] else None
    return {
        "name": row["name"],
        "x": row["x"], "y": row["y"], "w": row["w"], "h": row["h"],
        "role": row["role"],
        "classes": classes,
        "products": products,
    }


# --- frame/content index -----------------------------------------------------
def frame_index_count(camera: str) -> int:
    con = connect()
    try:
        return int(
            con.execute("SELECT COUNT(*) FROM frames WHERE camera=?", (camera,)).fetchone()[0]
        )
    finally:
        con.close()


def frame_hash_map(camera: str) -> dict[str, str]:
    con = connect()
    try:
        rows = con.execute(
            "SELECT filename,hash FROM frames WHERE camera=?", (camera,)
        ).fetchall()
        return samples.HashMap({row["filename"]: row["hash"] for row in rows})  # also answers for sample ids
    finally:
        con.close()


def frame_rows(camera: str) -> list[dict]:
    """Every catalogued frame with its original name and the time it was ingested (epoch seconds), newest first.
    ``removed`` is the time it was removed at Ingest, or ``None``; ``width`` and ``height`` are ``None`` until measured."""
    con = connect()
    try:
        rows = con.execute(
            "SELECT filename,orig_name,created,removed,width,height FROM frames WHERE camera=? ORDER BY created DESC, filename",
            (camera,),
        ).fetchall()
        return [
            {"frame": r["filename"], "name": r["orig_name"], "created": r["created"], "removed": r["removed"],
             "width": r["width"], "height": r["height"]}
            for r in rows
        ]
    finally:
        con.close()


def removed_frames_of(camera: str) -> set[str]:
    """Pictures taken out at Ingest: hidden from every module, even the bin."""
    con = connect()
    try:
        rows = con.execute("SELECT filename FROM frames WHERE camera=? AND removed IS NOT NULL", (camera,)).fetchall()
    finally:
        con.close()
    return {row["filename"] for row in rows}


def set_frames_removed(camera: str, frames: list[str], removed: bool) -> int:
    """Take pictures out at Ingest (or bring them back). Returns how many changed."""
    if not frames:
        return 0
    con = connect()
    try:
        count = 0
        for i in range(0, len(frames), 500):
            chunk = frames[i : i + 500]
            marks = ",".join("?" for _ in chunk)
            if removed:
                sql = f"UPDATE frames SET removed=? WHERE camera=? AND filename IN ({marks}) AND removed IS NULL"
                args: tuple = (time.time(), camera, *chunk)
            else:
                sql = f"UPDATE frames SET removed=NULL WHERE camera=? AND filename IN ({marks}) AND removed IS NOT NULL"
                args = (camera, *chunk)
            count += con.execute(sql, args).rowcount
        con.commit()
        return count
    finally:
        con.close()


def frames_in_use_elsewhere(camera: str, frames: list[str]) -> dict[str, list[str]]:
    """Which of these pictures a saved result still depends on, so they must not be deleted from disk.

    ``versions``: pictures in a version (a Freeze or a step-2 freeze) that has not been deleted. ``builds``: pictures
    that went into a model build, found by picture content. Both lists hold file names, in the order given."""
    if not frames:
        return {"versions": [], "builds": []}
    con = connect()
    try:
        in_version: set[str] = set()
        in_build: set[str] = set()
        for i in range(0, len(frames), 500):
            chunk = frames[i : i + 500]
            marks = ",".join("?" for _ in chunk)
            in_version.update(
                r[0]
                for r in con.execute(
                    f"SELECT DISTINCT i.frame FROM version_items i JOIN versions v ON v.id=i.version_id "
                    f"WHERE v.camera=? AND v.deleted IS NULL AND i.frame IN ({marks})",
                    (camera, *chunk),
                )
            )
            in_build.update(
                r[0]
                for r in con.execute(
                    f"SELECT DISTINCT f.filename FROM frames f JOIN model_build_items b ON b.hash=f.hash AND b.source_camera=? "
                    f"WHERE f.camera=? AND f.filename IN ({marks})",
                    (camera, camera, *chunk),
                )
            )
        return {"versions": [f for f in frames if f in in_version], "builds": [f for f in frames if f in in_build]}
    finally:
        con.close()


def purge_frames(camera: str, frames: list[str]) -> dict[str, int]:
    """Forget these pictures completely, in one transaction: the catalog row and every label, golden, mute, bin entry,
    verdict decision and detection of the camera that belongs to them (a Classifier sample ``<file>#<n>`` counts as the
    file's), and the cached vectors of a picture no camera has any more. The files are deleted by the caller."""
    if not frames:
        return {}
    con = connect()
    try:
        con.execute("BEGIN IMMEDIATE")
        removed: dict[str, int] = {}
        hashes: set[str] = set()
        for i in range(0, len(frames), 500):
            chunk = frames[i : i + 500]
            marks = ",".join("?" for _ in chunk)
            hashes.update(r[0] for r in con.execute(f"SELECT hash FROM frames WHERE camera=? AND filename IN ({marks})", (camera, *chunk)))
        for table in _camera_tables(con):
            cols = {c["name"] for c in con.execute(f"PRAGMA table_info({table})")}
            if table == "frames":
                col = "filename"
            elif "frame" in cols:
                col = "frame"
            else:
                continue
            n = 0
            for f in frames:
                # "name#3" is a sample of the file "name"; compared by prefix, as "_" in a file name would be a LIKE wildcard
                n += con.execute(
                    f"DELETE FROM {table} WHERE camera=? AND ({col}=? OR substr({col},1,?)=?)", (camera, f, len(f) + 1, f + "#")
                ).rowcount
            if n:
                removed[table] = n
        if "detections" in {r["name"] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}:
            n = sum(con.execute("DELETE FROM detections WHERE camera=? AND hash=?", (camera, h)).rowcount for h in hashes)
            if n:
                removed["detections"] = n
        gone = [h for h in hashes if not con.execute("SELECT 1 FROM frames WHERE hash=? LIMIT 1", (h,)).fetchone()]
        n = 0
        for h in gone:  # a cached vector is keyed by the picture hash, optionally followed by "@dx,dy" (an anchored mask)
            n += con.execute("DELETE FROM score_cache WHERE hash=? OR substr(hash,1,?)=?", (h, len(h) + 1, h + "@")).rowcount
        if n:
            removed["score_cache"] = n
        con.commit()
        return removed
    except Exception:
        con.rollback()
        raise
    finally:
        con.close()


def set_frame_sizes(camera: str, sizes: dict[str, tuple[int, int]]) -> None:
    con = connect()
    try:
        con.executemany(
            "UPDATE frames SET width=?, height=? WHERE camera=? AND filename=?",
            [(w, h, camera, f) for f, (w, h) in sizes.items()],
        )
        con.commit()
    finally:
        con.close()


def frame_hash_for(camera: str, filename: str) -> str | None:
    file, number = samples.split(filename)
    con = connect()
    try:
        row = con.execute(
            "SELECT hash FROM frames WHERE camera=? AND filename=?", (camera, file)
        ).fetchone()
        if not row:
            return None
        return row["hash"] if number is None else f"{row['hash']}#{number}"
    finally:
        con.close()


def record_frame(
    camera: str,
    filename: str,
    content_hash: str,
    orig_name: str | None = None,
    created: float | None = None,
) -> None:
    con = connect()
    try:
        con.execute(
            "INSERT INTO frames(camera,filename,hash,orig_name,created) VALUES(?,?,?,?,?) "
            "ON CONFLICT(camera,filename) DO UPDATE SET hash=excluded.hash,"
            "orig_name=excluded.orig_name,created=excluded.created",
            (camera, filename, content_hash, orig_name or filename, created or time.time()),
        )
        con.commit()
    finally:
        con.close()


def replace_frame_index(camera: str, records: list[tuple[str, str, str, float]]) -> None:
    """Replace one camera's frame index. Records are hash, filename, original, created.

    Another writer (the import, a page saving something) can hold the write lock for a moment; the wait of the
    connection (30 s) is repeated a few times before this gives up, as the catalog is worth waiting for."""
    last: sqlite3.OperationalError | None = None
    for attempt in range(6):
        con = connect()
        try:
            con.execute("BEGIN IMMEDIATE")
            # what is known about a picture besides its name survives a rebuild: when it was removed, and its size
            kept = {r["filename"]: (r["removed"], r["width"], r["height"]) for r in con.execute(
                "SELECT filename,removed,width,height FROM frames WHERE camera=?", (camera,))}
            con.execute("DELETE FROM frames WHERE camera=?", (camera,))
            con.executemany(
                "INSERT INTO frames(camera,hash,filename,orig_name,created,removed,width,height) VALUES(?,?,?,?,?,?,?,?)",
                [(camera, h, filename, original, created, *kept.get(filename, (None, None, None)))
                 for h, filename, original, created in records],
            )
            con.commit()
            return
        except sqlite3.OperationalError as e:
            con.rollback()
            if "locked" not in str(e).lower() or attempt == 5:
                raise
            last = e
        except Exception:
            con.rollback()
            raise
        finally:
            con.close()
    if last:
        raise last


# --- settings ---------------------------------------------------------------
def get_setting(camera: str, key: str, default: str | None = None) -> str | None:
    perf.count("db.settings.reads")
    con = connect()
    try:
        row = con.execute(
            "SELECT value FROM settings WHERE camera=? AND key=?", (camera, key)
        ).fetchone()
        return row["value"] if row else default
    finally:
        con.close()


def set_setting(camera: str, key: str, value: str) -> None:
    con = connect()
    try:
        con.execute(
            "INSERT INTO settings(camera,key,value) VALUES(?,?,?) "
            "ON CONFLICT(camera,key) DO UPDATE SET value=excluded.value",
            (camera, key, value),
        )
        con.commit()
    finally:
        con.close()


def delete_setting(camera: str, key: str) -> None:
    con = connect()
    try:
        con.execute("DELETE FROM settings WHERE camera=? AND key=?", (camera, key))
        con.commit()
    finally:
        con.close()


# --- scored result cache ----------------------------------------------------
def load_results(camera: str, feature: str, roi_key: str) -> dict | None:
    perf.count("db.results_cache.reads")
    con = connect()
    try:
        row = con.execute(
            "SELECT golden_sig,frames_sig,payload FROM results_cache "
            "WHERE camera=? AND feature=? AND roi_key=?",
            (camera, feature, roi_key),
        ).fetchone()
    finally:
        con.close()
    if row is None:
        return None
    return {
        "golden_sig": row["golden_sig"],
        "frames_sig": row["frames_sig"],
        "payload": bytes(row["payload"]),
    }


def results_signatures(camera: str, feature: str, roi_key: str) -> tuple[str, str] | None:
    """``(golden_sig, frames_sig)`` of the stored scored results without loading the payload."""
    con = connect()
    try:
        row = con.execute(
            "SELECT golden_sig,frames_sig FROM results_cache WHERE camera=? AND feature=? AND roi_key=?",
            (camera, feature, roi_key),
        ).fetchone()
    finally:
        con.close()
    return None if row is None else (row["golden_sig"], row["frames_sig"])


def save_results(
    camera: str,
    feature: str,
    roi_key: str,
    golden_sig: str,
    frames_sig: str,
    payload: bytes,
) -> None:
    perf.count("db.results_cache.writes")
    con = connect()
    try:
        con.execute(
            "INSERT INTO results_cache(camera,feature,roi_key,golden_sig,frames_sig,payload,ts) "
            "VALUES(?,?,?,?,?,?,?) ON CONFLICT(camera,feature,roi_key) DO UPDATE SET "
            "golden_sig=excluded.golden_sig,frames_sig=excluded.frames_sig,"
            "payload=excluded.payload,ts=excluded.ts",
            (camera, feature, roi_key, golden_sig, frames_sig, payload, time.time()),
        )
        con.commit()
    finally:
        con.close()


def delete_results(camera: str, feature: str) -> int:
    con = connect()
    try:
        count = con.execute(
            "DELETE FROM results_cache WHERE camera=? AND feature=?", (camera, feature)
        ).rowcount
        con.commit()
        return count
    finally:
        con.close()


# --- dedup/scatter derived snapshots ---------------------------------------
def save_cluster_snapshot(camera: str, feature: str, payload: bytes) -> None:
    con = connect()
    try:
        con.execute(
            "INSERT INTO cluster_snapshot(camera,feature,payload,ts) VALUES(?,?,?,?) "
            "ON CONFLICT(camera,feature) DO UPDATE SET payload=excluded.payload,ts=excluded.ts",
            (camera, feature, payload, time.time()),
        )
        con.commit()
    finally:
        con.close()


def load_cluster_snapshot(camera: str, feature: str) -> bytes | None:
    con = connect()
    try:
        row = con.execute(
            "SELECT payload FROM cluster_snapshot WHERE camera=? AND feature=?",
            (camera, feature),
        ).fetchone()
        return bytes(row["payload"]) if row else None
    finally:
        con.close()


def load_scatter(camera: str, feature: str, method: str, backbone: str) -> dict | None:
    con = connect()
    try:
        row = con.execute(
            "SELECT frames_sig,payload FROM scatter_cache "
            "WHERE camera=? AND feature=? AND method=? AND backbone=?",
            (camera, feature, method, backbone),
        ).fetchone()
    finally:
        con.close()
    return (
        {"frames_sig": row["frames_sig"], "payload": bytes(row["payload"])}
        if row
        else None
    )


def save_scatter(
    camera: str,
    feature: str,
    method: str,
    backbone: str,
    frames_sig: str,
    payload: bytes,
) -> None:
    con = connect()
    try:
        con.execute(
            "INSERT INTO scatter_cache(camera,feature,method,backbone,frames_sig,payload,ts) "
            "VALUES(?,?,?,?,?,?,?) ON CONFLICT(camera,feature,method,backbone) DO UPDATE SET "
            "frames_sig=excluded.frames_sig,payload=excluded.payload,ts=excluded.ts",
            (camera, feature, method, backbone, frames_sig, payload, time.time()),
        )
        con.commit()
    finally:
        con.close()


# --- camera-wide soft deletion ---------------------------------------------
def mark_frames_deleted(
    camera: str, entries: list[tuple[str, str]], source: str = "user", note: str = ""
) -> int:
    if not entries:
        return 0
    updated = time.time()
    con = connect()
    try:
        con.executemany(
            "INSERT INTO deleted_frames(camera,frame,hash,source,updated,note) VALUES(?,?,?,?,?,?) "
            "ON CONFLICT(camera,frame) DO UPDATE SET hash=excluded.hash,"
            "source=excluded.source,updated=excluded.updated,note=excluded.note",
            [(camera, frame, h, source, updated, note) for frame, h in entries],
        )
        con.commit()
        return len(entries)
    finally:
        con.close()


def restore_frames(camera: str, frames: list[str]) -> int:
    if not frames:
        return 0
    placeholders = ",".join("?" for _ in frames)
    con = connect()
    try:
        count = con.execute(
            f"DELETE FROM deleted_frames WHERE camera=? AND frame IN ({placeholders})",
            (camera, *frames),
        ).rowcount
        con.commit()
        return count
    finally:
        con.close()


def deleted_frames_of(camera: str) -> set[str]:
    perf.count("db.deleted_state.reads")
    con = connect()
    try:
        rows = con.execute(
            "SELECT frame FROM deleted_frames WHERE camera=? ORDER BY frame", (camera,)
        ).fetchall()
    finally:
        con.close()
    perf.count("db.deleted_current.rows", len(rows))
    return {row["frame"] for row in rows}


def deleted_frames_info(camera: str) -> list[dict]:
    """Deleted frames with deletion time (epoch seconds) and note, newest first."""
    con = connect()
    try:
        rows = con.execute(
            "SELECT frame,updated,note FROM deleted_frames WHERE camera=? "
            "ORDER BY updated DESC, frame",
            (camera,),
        ).fetchall()
    finally:
        con.close()
    return [{"frame": r["frame"], "deleted_at": r["updated"], "note": r["note"]} for r in rows]


def set_deleted_note(camera: str, frame: str, note: str) -> bool:
    """Change the note of an already-deleted frame; the deletion time stays."""
    con = connect()
    try:
        count = con.execute(
            "UPDATE deleted_frames SET note=? WHERE camera=? AND frame=?", (note, camera, frame)
        ).rowcount
        con.commit()
        return count > 0
    finally:
        con.close()


def is_frame_deleted(camera: str, frame: str) -> bool:
    perf.count("db.deleted_frame_state.reads")
    con = connect()
    try:
        row = con.execute(
            "SELECT 1 FROM deleted_frames WHERE camera=? AND frame=?", (camera, frame)
        ).fetchone()
    finally:
        con.close()
    perf.count("db.deleted_frame_current.rows", 1 if row else 0)
    return row is not None


# --- feature-scoped dedup mutes --------------------------------------------
def add_dedup_mutes(
    camera: str,
    feature: str,
    entries: list[tuple[str, str, int]],
    source: str = "dedup",
) -> int:
    if not entries:
        return 0
    updated = time.time()
    con = connect()
    try:
        con.executemany(
            "INSERT INTO dedup_mute(camera,feature,frame,hash,cluster_id,source,updated) "
            "VALUES(?,?,?,?,?,?,?) ON CONFLICT(camera,feature,frame) DO UPDATE SET "
            "hash=excluded.hash,cluster_id=excluded.cluster_id,source=excluded.source,"
            "updated=excluded.updated",
            [
                (camera, feature, frame, h, cluster_id, source, updated)
                for frame, h, cluster_id in entries
            ],
        )
        con.commit()
        return len(entries)
    finally:
        con.close()


def add_dedup_unmutes(camera: str, feature: str, frames: list[str]) -> int:
    if not frames:
        return 0
    placeholders = ",".join("?" for _ in frames)
    con = connect()
    try:
        count = con.execute(
            f"DELETE FROM dedup_mute WHERE camera=? AND feature=? "
            f"AND frame IN ({placeholders})",
            (camera, feature, *frames),
        ).rowcount
        con.commit()
        return count
    finally:
        con.close()


def own_mute_sources(camera: str, feature: str) -> dict[str, str]:
    """frame -> who muted it, for the box's own mutes: ``dedup`` (a clustering Apply) or ``scatter`` (by hand: the M key, a Scatter selection)."""
    con = connect()
    try:
        rows = con.execute("SELECT frame, source FROM dedup_mute WHERE camera=? AND feature=?", (camera, feature)).fetchall()
    finally:
        con.close()
    return {r[0]: r[1] for r in rows}


def clear_dedup_mutes(camera: str, feature: str) -> int:
    con = connect()
    try:
        count = con.execute(
            "DELETE FROM dedup_mute WHERE camera=? AND feature=?", (camera, feature)
        ).rowcount
        con.commit()
        return count
    finally:
        con.close()


ROI_STEP_KEY = "roi.step."  # setting roi.step.<feature> = "2": a step-2 Classifier (absent = step 1; see flow.roi_step)
DETACHED_KEY = "roi.detached."  # setting roi.detached.<feature> = "1": a Classifier with no line from Ingest (v1.133.0: with no other input either it has no pictures)
DEDUP_INPUT_KEY = "roi.dedup."  # setting roi.dedup.<feature> = the Dedup box a Classifier reads through
DEDUP_MUTED_KEY = "roi.dedup.muted."  # setting roi.dedup.muted.<feature> = JSON list of the Dedup boxes whose Muted dot feeds the Classifier (v1.162.0)


CLASS_LINES_KEY = "class.lines."  # setting class.lines.<feature> = the lines into a Classifier's class dots (class_lines.py)


# Every setting a Classifier (a ROI) keeps under its name: ``<prefix><feature>``. A Classifier is named after the lowest free
# number, so a deleted one's name comes back for the next; none of these may outlive the ROI, or the new one arrives with the
# old one's lines. A new setting of this kind is added HERE (a test lists every ``*_KEY`` / ``KEY_PREFIX`` of the code).
FEATURE_SETTING_PREFIXES = (
    ROI_STEP_KEY, DETACHED_KEY, DEDUP_INPUT_KEY, DEDUP_MUTED_KEY, CLASS_LINES_KEY,
    "roi.anchor.", "roi.input.", "roi.region.", "vision.",
    "grid.cols.", "grid.perpage.", "dedup.method.", "dedup.epsilon.", "dedup.min_points.", "split.sim.",
)


def forget_feature_settings(camera: str, feature: str) -> int:
    """Delete everything the camera's settings hold under this Classifier's name; returns how many rows went."""
    keys = [f"{prefix}{feature}" for prefix in FEATURE_SETTING_PREFIXES]
    con = connect()
    try:
        count = con.execute(
            f"DELETE FROM settings WHERE camera=? AND key IN ({','.join('?' for _ in keys)})", (camera, *keys)
        ).rowcount
        con.commit()
        return count
    finally:
        con.close()


def dedup_inputs(camera: str, feature: str) -> list[str]:
    """The Dedup boxes a Classifier reads through: the setting holds one box id (before v1.134.0) or a JSON list."""
    raw = get_setting(camera, f"{DEDUP_INPUT_KEY}{feature}")
    if not raw:
        return []
    if raw.startswith("["):
        try:
            parsed = json.loads(raw)
        except ValueError:
            return []
        return [b for b in parsed if isinstance(b, str)] if isinstance(parsed, list) else []
    return [raw]


def set_dedup_inputs(camera: str, feature: str, boxes: list[str]) -> None:
    """Store the Dedup boxes a Classifier reads through (none removes the setting)."""
    if not boxes:
        delete_setting(camera, f"{DEDUP_INPUT_KEY}{feature}")
    else:
        set_setting(camera, f"{DEDUP_INPUT_KEY}{feature}", boxes[0] if len(boxes) == 1 else json.dumps(boxes))


def dedup_muted_inputs(camera: str, feature: str) -> list[str]:
    """The Dedup boxes whose **Muted** dot feeds a Classifier: it works on the pictures each of them muted (v1.162.0)."""
    raw = get_setting(camera, f"{DEDUP_MUTED_KEY}{feature}")
    try:
        parsed = json.loads(raw) if raw else []
    except ValueError:
        return []
    return [b for b in parsed if isinstance(b, str)] if isinstance(parsed, list) else []


def set_dedup_muted_inputs(camera: str, feature: str, boxes: list[str]) -> None:
    if not boxes:
        delete_setting(camera, f"{DEDUP_MUTED_KEY}{feature}")
    else:
        set_setting(camera, f"{DEDUP_MUTED_KEY}{feature}", json.dumps(boxes))


def feeding_boxes(camera: str, feature: str) -> list[str]:
    """The Dedup boxes whose mutes hide frames of ``feature``: the ones it reads through, and the ones with a line into a class dot."""
    boxes: list[str] = list(dedup_inputs(camera, feature))
    raw = get_setting(camera, f"{CLASS_LINES_KEY}{feature}")
    if raw:
        try:
            stored = json.loads(raw)
        except ValueError:
            stored = []
        for line in stored if isinstance(stored, list) else []:
            other = line.get("box") if isinstance(line, dict) else None
            if isinstance(other, str) and other.startswith("dedup:") and other not in boxes:
                boxes.append(other)
    return boxes


def muted_frames(camera: str, feature: str) -> set[str]:
    """Frames hidden from ``feature``: its own mutes (a Dedup box) and those of the Dedup box that feeds it."""
    perf.count("db.muted_state.reads")
    inputs = dedup_inputs(camera, feature)
    if len(inputs) >= 2:
        return _muted_with_several_inputs(camera, feature, inputs)
    owners = [feature, *feeding_boxes(camera, feature)]
    return _mutes_of(camera, owners)


def _mutes_of(camera: str, owners: list[str]) -> set[str]:
    con = connect()
    try:
        rows = con.execute(
            f"SELECT frame FROM dedup_mute WHERE camera=? AND feature IN ({','.join('?' for _ in owners)}) ORDER BY frame",
            (camera, *owners),
        ).fetchall()
    finally:
        con.close()
    perf.count("db.mute_current.rows", len(rows))
    return {row["frame"] for row in rows}


def _muted_with_several_inputs(camera: str, feature: str, inputs: list[str]) -> set[str]:
    """A Classifier fed by several Dedup boxes gets the union of what they pass: a picture is hidden only when every box
    that carries it has muted it (a picture one box muted can still arrive through another)."""
    import flow  # noqa: PLC0415  (flow imports this module)

    graph = flow.load_graph(camera)
    visible: set[str] = set()
    muted_somewhere: set[str] = set()
    for box in inputs:
        mine = _mutes_of(camera, [box])
        muted_somewhere |= mine
        if box in graph["nodes"]:
            visible |= set(flow.node_frames(camera, box, graph)) - mine
    others = [feature, *[b for b in feeding_boxes(camera, feature) if b not in inputs]]
    return (muted_somewhere - visible) | _mutes_of(camera, others)


def unmute_frames(camera: str, feature: str, frames: list[str]) -> int:
    """Show ``frames`` again in ``feature``: removed from its own mutes and from those of the Dedup box feeding it."""
    return sum(add_dedup_unmutes(camera, owner, frames) for owner in [feature, *feeding_boxes(camera, feature)])
