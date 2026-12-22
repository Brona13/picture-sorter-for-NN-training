import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { api, OverviewCamera } from "../api";
import CameraDelete from "../CameraDelete";
import { timeOf } from "../ingestDays";
import { CameraSort, rememberSort, SORTS, sortCameras, storedSort } from "../overviewSort";
import TagEditor from "../TagEditor";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

const chip = {
  display: "inline-block",
  padding: "0 7px",
  borderRadius: 9,
  fontSize: 11,
  background: "var(--hover)",
  color: "var(--fg)",
  marginRight: 4,
} as const;

/** The camera's first (reference) picture as a small whole-frame thumbnail; the address names the frame, so a new
 *  reference frame is a new address. */
function CameraPicture({ cam, onSelect }: { cam: OverviewCamera; onSelect: () => void }) {
  if (!cam.picture_frame) return <p style={{ color: "var(--muted)" }}>No frames yet.</p>;
  return (
    <img
      src={`/api/cameras/${encodeURIComponent(cam.camera)}/frames/${encodeURIComponent(cam.picture_frame)}/thumb`}
      alt={`${cam.camera} reference frame`}
      loading="lazy"
      onClick={onSelect}
      style={{ width: 200, maxWidth: "100%", display: "block", border: "1px solid var(--border)", cursor: "pointer" }}
    />
  );
}

/** A number and what it counts. */
function Kpi({ value, label }: { value: number; label: string }) {
  return (
    <div style={{ minWidth: 70 }}>
      <div style={{ fontSize: 22, fontWeight: 600, lineHeight: 1.1 }}>{value}</div>
      <div style={{ fontSize: 12, color: "var(--muted)" }}>{label}</div>
    </div>
  );
}

/**
 * Every camera as one light row: its first picture, tags, products and four numbers (pictures, labels, goldens,
 * versions). Clicking a camera makes it the active one. The detail lives on the other pages.
 */
export default function OverviewView({
  camera,
  onSelectCamera,
  onCameraCreated,
  onCameraDeleted,
}: {
  camera: string;
  onSelectCamera: (camera: string) => void;
  /** Called after a camera was created from the wizard (select it and go and add pictures). */
  onCameraCreated?: (name: string) => void;
  onCameraDeleted?: (name: string) => void;
}) {
  const [cams, setCams] = useState<OverviewCamera[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [allTags, setAllTags] = useState<string[]>([]);
  // Tag filter: a camera must have every included tag and none of the excluded ones.
  const [include, setInclude] = useState<string[]>([]);
  const [exclude, setExclude] = useState<string[]>([]);
  const [sort, setSort] = useState<CameraSort>(storedSort);
  const [wizard, setWizard] = useState(false);
  const [newName, setNewName] = useState("");
  const [newTags, setNewTags] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);

  const loadTags = useCallback(() => {
    api
      .tags()
      .then((t) => setAllTags(t.map((x) => x.tag)))
      .catch(() => setAllTags([])); // suggestions are a convenience
  }, []);

  useEffect(() => {
    api
      .overview()
      .then((r) => setCams(r.cameras))
      .catch((e: unknown) => setError(msg(e)));
    loadTags();
  }, [loadTags]);

  const tagCounts = useMemo(() => {
    const counts = new Map<string, { tag: string; count: number }>();
    for (const c of cams ?? [])
      for (const t of c.tags ?? []) {
        const k = t.toLowerCase();
        counts.set(k, { tag: counts.get(k)?.tag ?? t, count: (counts.get(k)?.count ?? 0) + 1 });
      }
    return [...counts.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }, [cams]);

  async function saveTags(cam: string, tags: string[]) {
    setFormError(null);
    try {
      const saved = await api.setCameraTags(cam, tags);
      setCams((list) => (list ?? []).map((c) => (c.camera === cam ? { ...c, tags: saved } : c)));
      loadTags();
    } catch (e) {
      setFormError(msg(e));
    }
  }

  async function createCamera(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    try {
      const created = await api.createCamera(newName, newTags);
      setWizard(false);
      setNewName("");
      setNewTags([]);
      onCameraCreated?.(created.name);
    } catch (err) {
      setFormError(msg(err));
    }
  }

  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const tagState = (tag: string): "include" | "exclude" | "off" =>
    include.some((t) => same(t, tag)) ? "include" : exclude.some((t) => same(t, tag)) ? "exclude" : "off";
  // Each click moves a tag on: off → include → exclude → off.
  const cycleFilter = (tag: string) => {
    const st = tagState(tag);
    setInclude((f) => (st === "include" ? f.filter((t) => !same(t, tag)) : st === "off" ? [...f, tag] : f));
    setExclude((f) => (st === "include" ? [...f, tag] : st === "exclude" ? f.filter((t) => !same(t, tag)) : f));
  };
  const shown = sortCameras(
    (cams ?? []).filter((c) => {
      const has = (f: string) => (c.tags ?? []).some((t) => same(t, f));
      return include.every(has) && !exclude.some(has);
    }),
    sort,
  );

  if (error) return <p role="alert">{error}</p>;
  if (!cams) return <p>Loading…</p>;

  return (
    <section>
      <h2>Overview</h2>
      <p>Every camera with its first picture and a few counts. Click a camera to select it in the menu.</p>
      {formError && <p role="alert">{formError}</p>}
      <p>
        <button aria-expanded={wizard} onClick={() => setWizard((w) => !w)}>
          ➕ New camera
        </button>
      </p>
      {wizard && (
        <form
          onSubmit={createCamera}
          aria-label="New camera"
          style={{ border: "1px solid var(--border)", borderRadius: "var(--radius)", background: "var(--panel)", padding: 12, margin: "8px 0", display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}
        >
          <label>
            Camera name <input value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus />
          </label>
          <span style={{ flex: "1 1 280px", minWidth: 0 }}>
            Tags <TagEditor tags={newTags} suggestions={allTags} onChange={setNewTags} label="New camera tag" />
          </span>
          <span style={{ display: "flex", gap: 8 }}>
            <button type="submit" disabled={!newName.trim()}>
              Create and add pictures →
            </button>
            <button type="button" onClick={() => setWizard(false)}>
              Cancel
            </button>
          </span>
        </form>
      )}
      {cams.length > 1 && (
        <p style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <label>
            Sort by{" "}
            <select
              value={sort}
              onChange={(e) => {
                const how = e.target.value as CameraSort;
                setSort(how);
                rememberSort(how);
              }}
            >
              {SORTS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        </p>
      )}
      {tagCounts.length > 0 && (
        <p aria-label="Filter by tag" style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          <span>Tags:</span>
          {tagCounts.map(({ tag, count }) => {
            const st = tagState(tag);
            return (
              <button
                key={tag}
                aria-pressed={st !== "off"}
                aria-label={st === "exclude" ? `not ${tag} (${count})` : `${tag} (${count})`}
                title={st === "off" ? "Click to require this tag" : st === "include" ? "Required — click to exclude it instead" : "Excluded — click to clear"}
                onClick={() => cycleFilter(tag)}
                style={
                  st === "include"
                    ? { background: "var(--info-bg)", borderColor: "var(--accent)" }
                    : st === "exclude"
                      ? { background: "var(--danger-bg, #f7c1c1)", borderColor: "var(--danger, #c33)", textDecoration: "line-through" }
                      : undefined
                }
              >
                {st === "include" ? "✓ " : st === "exclude" ? "✕ " : ""}
                {tag} ({count})
              </button>
            );
          })}
          {(include.length > 0 || exclude.length > 0) && (
            <button
              onClick={() => {
                setInclude([]);
                setExclude([]);
              }}
            >
              Clear filter
            </button>
          )}
          <small style={{ opacity: 0.7 }}>click: require ✓ → exclude ✕ → off</small>
        </p>
      )}
      {cams.length === 0 && <p>No cameras yet — use “New camera” above.</p>}
      {cams.length > 0 && shown.length === 0 && <p>No camera matches the tag filter.</p>}
      <div className="camera-grid">
        {shown.map((cam) => {
          const selected = cam.camera === camera;
          return (
            <section
              key={cam.camera}
              aria-label={`Camera ${cam.camera}`}
              style={{
                border: `2px solid ${selected ? "var(--accent)" : "var(--border)"}`,
                borderRadius: "var(--radius)",
                background: "var(--panel)",
                padding: 12,
                minWidth: 0,
              }}
            >
              <header className="camera-head">
                <div className="camera-head-top">
                  <h3 title={cam.camera}>{cam.camera}</h3>
                  <span className="muted camera-head-used" title="The latest picture ingested, label, golden, deletion, ROI change or version of this camera">
                    {cam.last_used ? `last used ${timeOf(cam.last_used)}` : "never used"}
                  </span>
                  <button aria-pressed={selected} aria-label={`Select camera ${cam.camera}`} onClick={() => onSelectCamera(cam.camera)}>
                    {selected ? "✓ Selected" : "Select"}
                  </button>
                  <CameraDelete
                    camera={cam.camera}
                    onDeleted={(name) => {
                      setCams((list) => (list ?? []).filter((c) => c.camera !== name));
                      loadTags();
                      onCameraDeleted?.(name);
                    }}
                  />
                </div>
                <div className="camera-head-tags">
                  {cam.products.length > 0 && <span style={chip}>products: {cam.products.join(", ")}</span>}
                  <TagEditor tags={cam.tags ?? []} suggestions={allTags} onChange={(t) => void saveTags(cam.camera, t)} label={`Add tag to ${cam.camera}`} />
                </div>
              </header>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 20, marginTop: 10, alignItems: "center" }}>
                <CameraPicture cam={cam} onSelect={() => onSelectCamera(cam.camera)} />
                <div data-testid={`kpis-${cam.camera}`} style={{ display: "flex", flexWrap: "wrap", gap: 20 }}>
                  <Kpi value={cam.kpis.pictures} label="pictures" />
                  <Kpi value={cam.kpis.labeled} label="labels" />
                  <Kpi value={cam.kpis.goldens} label="goldens" />
                  <Kpi value={cam.kpis.versions} label="versions" />
                </div>
              </div>
            </section>
          );
        })}
      </div>
    </section>
  );
}
