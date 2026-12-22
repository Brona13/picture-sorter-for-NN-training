import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { api, IngestedFrame, IngestResult } from "../api";
import { daysOf, inPeriod, Period, timeOf } from "../ingestDays";
import IngestTable from "./IngestTable";
import LineConfirm from "../chain/LineConfirm";
import FileName from "../FileName";
import InfoTip from "../InfoTip";
import SidePanel, { PanelPortal, PanelSection } from "../SidePanel";
import { blockedMessage, erase, eraseNote } from "../ingestErase";
import FileDrop, { useKeepDroppedFilesOnPage } from "../FileDrop";
import JobOverlay from "../JobOverlay";
import ValueGrid from "./ValueGrid";
import { useJob } from "../useJob";
import MessageBar from "../MessageBar";

const PHASE_LABELS: Record<string, string> = {
  scanning: "Scanning folder for images…",
  hashing: "Hashing and staging for exact duplicate detection…",
  copying: "Committing a new frame…",
  duplicate: "Duplicate found; skipping…",
  error: "An item failed; continuing…",
  persistence: "Committing the SQLite frame catalog…",
};

/** Share of the whole ingest done (0..1), or null while the number of pictures is not known (scanning).
 *  The backend's `done`/`total` describe only the picture in hand (its bytes while hashing), so the bar uses
 *  `file_index` / `file_total` and adds the share of the current picture. */
export function overallShare(p: Record<string, unknown>): number | null {
  const count = Number(p.file_total ?? 0);
  const index = Number(p.file_index ?? 0);
  if (!(count > 0) || !(index > 0)) return null;
  const phase = String(p.phase ?? "");
  const within = phase === "hashing" || phase === "copying" ? (Number(p.total) > 0 ? Math.min(1, Number(p.done ?? 0) / Number(p.total)) : 0) : 1;
  return Math.min(1, (index - 1 + within) / count);
}

/** The picture in hand from the job's detail ("423/1832 · name.jpg", or a folder while scanning); undefined when there is none. */
export function currentName(detail: unknown): string | undefined {
  if (typeof detail !== "string" || !detail) return undefined;
  const at = detail.indexOf(" · ");
  return at >= 0 ? detail.slice(at + 3) : detail;
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const ACCEPT = ".jpg,.jpeg,.png,.bmp,.tif,.tiff,.webp";

interface Props {
  camera: string;
  /** Opened from the Chain: the way back to it. */
  onBack?: () => void;
}

export default function IngestView({ camera, onBack }: Props) {
  const [frameCount, setFrameCount] = useState<number | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  useKeepDroppedFilesOnPage();
  const [folder, setFolder] = useState("");
  // Cells picked in the sizes table: the options panel is there only while something is picked or marked for deletion.
  const [picked, setPicked] = useState(0);
  const [jobHidden, setJobHidden] = useState(false); // the progress overlay was clicked away; the job runs on
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobKind, setJobKind] = useState<"ingest" | "rebuild">("ingest");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pictures, setPictures] = useState<IngestedFrame[] | null>(null);
  const [period, setPeriod] = useState<Period>("all");
  const [newestFirst, setNewestFirst] = useState(true);
  const [tableRevision, setTableRevision] = useState(0);
  // Pictures marked for deletion in the grid (Delete key on a card), applied together from the bar above it.
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  const [fromFolder, setFromFolder] = useState(false); // also erase the files from the project folder (else only take them out of the project)
  const [confirming, setConfirming] = useState(false);
  const job = useJob<IngestResult & { tracked?: number }>(jobId);
  useEffect(() => setJobHidden(false), [jobId]);
  const running = jobId !== null && (job === null || job.status === "queued" || job.status === "running");

  const refreshCount = useCallback(() => {
    if (!camera) return;
    api
      .status(camera)
      .then((s) => setFrameCount(s.frame_count))
      .catch((e: unknown) => setError(msg(e)));
    api
      .ingestedFrames(camera)
      .then((r) => setPictures(r.frames))
      .catch((e: unknown) => setError(msg(e)));
  }, [camera]);

  useEffect(() => {
    setJobId(null);
    setNotice(null);
    setError(null);
    setPictures(null);
    setPeriod("all");
    setMarked(new Set());
    setFromFolder(false);
    setConfirming(false);
    refreshCount();
  }, [camera, refreshCount]);

  useEffect(() => {
    if (!pictures) return;
    const here = new Set(pictures.map((f) => f.frame));
    setMarked((m) => (m.size === 0 || [...m].every((f) => here.has(f)) ? m : new Set([...m].filter((f) => here.has(f)))));
  }, [pictures]);

  const mark = useCallback((frame: string, on: boolean) => {
    setMarked((m) => {
      const next = new Set(m);
      if (on) next.add(frame);
      else next.delete(frame);
      return next;
    });
  }, []);

  async function askApply() {
    if (marked.size === 0) return;
    if (!fromFolder) return setConfirming(true);
    try {
      const why = await blockedMessage(camera, [...marked]); // what is in a frozen version cannot go
      if (why) return setError(why);
      setError(null);
      setConfirming(true);
    } catch (e) {
      setError(msg(e));
    }
  }

  async function apply() {
    const frames = [...marked];
    setConfirming(false);
    try {
      setNotice(await erase(camera, frames, fromFolder));
      setError(null);
      setFromFolder(false);
    } catch (e) {
      setError(msg(e));
    }
    setMarked(new Set());
    refreshCount();
    setTableRevision((r) => r + 1);
  }

  useEffect(() => {
    if (job?.status === "done") {
      refreshCount();
      setTableRevision((r) => r + 1);
    }
  }, [job?.status, refreshCount]);

  async function start(kind: "ingest" | "rebuild", launch: () => Promise<{ id: string }>) {
    setError(null);
    setNotice(null);
    try {
      const started = await launch();
      setJobKind(kind);
      setJobId(started.id);
    } catch (e) {
      setError(msg(e));
    }
  }

  function onUpload(e: FormEvent) {
    e.preventDefault();
    if (files.length === 0) return setNotice("No files selected.");
    start("ingest", () => api.uploadFrames(camera, files));
    setFiles([]);
    (e.target as HTMLFormElement).reset();
  }

  function onFolder(e: FormEvent) {
    e.preventDefault();
    if (!folder.trim()) return setNotice("Enter a folder path.");
    start("ingest", () => api.importFolder(camera, folder.trim()));
  }

  const days = useMemo(() => daysOf(pictures ?? []), [pictures]);
  const shown = useMemo(() => {
    const rows = (pictures ?? []).filter((f) => inPeriod(f, period));
    return newestFirst ? rows : [...rows].reverse();
  }, [pictures, period, newestFirst]);

  const panelOn = picked > 0 || marked.size > 0;
  useEffect(() => {
    if (!panelOn) setFromFolder(false); // the switch is out of sight, so it must not stay on
  }, [panelOn]);

  if (!camera) return <p>Select a camera, or create one with “New camera” on the Overview page.</p>;

  const p = job?.progress ?? {};
  const phase = String(p.phase ?? "");
  const label = PHASE_LABELS[phase] ?? (phase ? phase.replace(/_/g, " ") : "Queued…");
  const share = overallShare(p);
  const latest = pictures && pictures.length ? timeOf(Math.max(...pictures.map((f) => f.created))) : null;

  const panel = (
    <PanelSection
      title="Delete"
      testId="ingest-delete"
      info="Remove and Apply take pictures out of the project: every module stops seeing them, and Bring back undoes it. With this switch on they erase the files from this camera's folder instead, for good. Your original folder is never touched."
    >
      <label className={fromFolder ? "flow-check ingest-disk on" : "flow-check ingest-disk"}>
        <input type="checkbox" role="switch" checked={fromFolder} onChange={(e) => setFromFolder(e.target.checked)} /> Also erase the files from disk
      </label>
    </PanelSection>
  );

  return (
    <SidePanel panel={panel} hidden={!panelOn}>
    <section className="ingest-page">
      <h2>Ingest — {camera}</h2>
      {onBack && (
        <p>
          <button type="button" onClick={onBack}>← Back to chain</button>
        </p>
      )}
      <MessageBar kind="error" text={error} onClose={() => setError(null)} />
      <MessageBar kind="info" text={notice} onClose={() => setNotice(null)} />
      <p className="ingest-intro">
        Frames in this camera: {frameCount ?? "…"}
        {latest && <span className="muted"> · last ingested {latest}</span>}
        <span className="muted"> · Duplicates are found by file <strong>content</strong>, not filename. Source pictures are never changed.</span>
      </p>

      <h3>1 · Add pictures</h3>
      <div className="ingest-add">
        <FileDrop
          accept={ACCEPT}
          disabled={running}
          onFiles={(dropped) => {
            setFiles(dropped);
            setNotice(null);
          }}
          onRejected={(n) => setNotice(`${n} dropped file(s) are not pictures of a known type and were left out.`)}
          className="ingest-box ingest-drop"
        >
          <form onSubmit={onUpload}>
            <h4>Upload files</h4>
            <p className="muted ingest-what">Pictures from your browser: a few at a time. Drop any number of them anywhere in this box, or choose them.</p>
            <div className="ingest-row">
              <input type="file" multiple accept={ACCEPT} aria-label="Drop or browse images" disabled={running} onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />
              <button type="submit" disabled={running}>
                ➕ Add frames
              </button>
            </div>
            {files.length > 0 && (
              <p className="ingest-ready" role="status">
                <strong>{files.length}</strong> picture{files.length === 1 ? "" : "s"} ready — press Add frames.
              </p>
            )}
          </form>
        </FileDrop>
        <form onSubmit={onFolder} className="ingest-box">
          <h4>Import a folder</h4>
          <p className="muted ingest-what">Every picture in one folder on this computer, in one go. The way to bring in many pictures.</p>
          <div className="ingest-row">
            <input value={folder} aria-label="Folder path on this computer" placeholder="Folder path on this computer" onChange={(e) => setFolder(e.target.value)} />
            <button type="submit" disabled={running}>
              Import folder
            </button>
          </div>
        </form>
      </div>

      {jobId && (
        <div aria-live="polite">
          {running && (
            <>
              <p className="ingest-running">
                <progress value={share ?? undefined} max={share === null ? undefined : 1} /> {label}
                {jobHidden && (
                  <>
                    {" "}
                    <button type="button" onClick={() => setJobHidden(false)}>
                      Show progress
                    </button>
                  </>
                )}
              </p>
              {!jobHidden && (
                <JobOverlay
                  title={jobKind === "rebuild" ? "Rebuilding the catalog" : "Adding pictures"}
                  step={label}
                  share={share}
                  current={currentName(p.detail)}
                  position={Number(p.file_total) > 0 ? `${Number(p.file_index ?? 0)} of ${Number(p.file_total)}` : undefined}
                  counts={
                    jobKind === "rebuild"
                      ? undefined
                      : [
                          { label: "added", value: Number(p.added ?? 0), tone: "good" },
                          { label: "duplicates", value: Number(p.skipped ?? 0), tone: "warn" },
                          { label: "errors", value: Number(p.errors ?? 0), tone: "bad" },
                        ]
                  }
                  onHide={() => setJobHidden(true)}
                />
              )}
            </>
          )}
          {job?.status === "error" && <p role="alert">{job.error}</p>}
          {job?.status === "done" && jobKind === "ingest" && job.result && (
            <div>
              <p role="status">
                Added <strong>{job.result.added}</strong> frame(s)
                {job.result.skipped.length > 0 &&
                  ` · skipped ${job.result.skipped.length} duplicate(s)`}
              </p>
              {job.result.skipped.length > 0 && (
                <details>
                  <summary>{job.result.skipped.length} skipped as duplicates</summary>
                  <ul>
                    {job.result.skipped.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                </details>
              )}
              {job.result.errors.length > 0 && (
                <div role="alert">
                  Errors:
                  <ul>
                    {job.result.errors.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
          {job?.status === "done" && jobKind === "rebuild" && (
            <p role="status">Rebuilt catalog: {job.result?.tracked} unique image(s) tracked.</p>
          )}
        </div>
      )}

      <h3>
        2 · Sizes and days: keep or remove
        <InfoTip label="Sizes and days">
          Pictures by size (rows) and by the day they came in (columns). Pick sizes, days or single cells; the options panel then opens on the right with Remove,
          Keep only and Bring back. A removed picture is hidden in every module and can be brought back. To erase pictures for good, switch on
          "Also delete the files from the project folder" in the panel first.
        </InfoTip>
      </h3>
      <IngestTable camera={camera} revision={tableRevision} onChanged={refreshCount} fromDisk={fromFolder} onFromDisk={setFromFolder} onPicked={setPicked} />

      <h3>3 · Ingested pictures</h3>
      {pictures === null ? (
        <p className="muted">Loading…</p>
      ) : pictures.length === 0 ? (
        <p>No pictures yet — add some above.</p>
      ) : (
        <>
          <div className="flow-nav">
            <label>
              Ingested{" "}
              <select value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
                <option value="all">All dates ({pictures.length})</option>
                <option value="today">Today</option>
                <option value="7d">Last 7 days</option>
                {days.map((d) => (
                  <option key={d.day} value={`day:${d.day}`}>
                    {d.day} ({d.count})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Order{" "}
              <select value={newestFirst ? "new" : "old"} onChange={(e) => setNewestFirst(e.target.value === "new")}>
                <option value="new">Newest first</option>
                <option value="old">Oldest first</option>
              </select>
            </label>
            <span className="muted">{shown.length} picture{shown.length === 1 ? "" : "s"}</span>
          </div>
          <PanelPortal>
            {marked.size > 0 && (
              <PanelSection
                title={`Marked for deletion (${marked.size})`}
                testId="ingest-marks"
                info="Hover a picture and press Delete to mark it, press Delete again to unmark it, or hold Delete and sweep over several. Nothing is deleted until you press Apply."
              >
                <div className="ingest-actions" role="group" aria-label="Pictures marked for deletion">
                  <button type="button" className={fromFolder ? "danger" : undefined} onClick={() => void askApply()}>
                    Apply
                  </button>
                  <button type="button" onClick={() => setMarked(new Set())}>
                    Clear marks
                  </button>
                </div>
              </PanelSection>
            )}
          </PanelPortal>
          <ValueGrid
            camera={camera}
            rows={shown.map((f) => ({ frame: f.frame, value: null, name: f.name, created: f.created }))}
            marking={{ marked, onMark: mark }}
            info={(r, where) =>
              where === "card" ? null : (
              <>
                <span>
                  ingested <strong>{r.created ? timeOf(r.created) : "?"}</strong>
                </span>
                {r.name && r.name !== r.frame && (
                  <div className="muted ingest-was" title={`came in as ${r.name}`}>
                    <span>was</span>
                    <FileName name={r.name} />
                  </div>
                )}
              </>
              )
            }
          />
          {confirming && (
            <LineConfirm
              label="Confirm"
              notes={[eraseNote(marked.size, fromFolder)]}
              confirmLabel={fromFolder ? `Delete ${marked.size} file(s) from disk` : `Remove ${marked.size}`}
              onConfirm={() => void apply()}
              onCancel={() => setConfirming(false)}
            />
          )}
        </>
      )}

      <details>
        <summary>Maintenance</summary>
        <p>
          If you added or removed images outside this app, rebuild the SQLite frame catalog so
          content checks stay accurate. The dates of pictures already known are kept.
        </p>
        <button disabled={running} onClick={() => start("rebuild", () => api.rebuildCatalog(camera))}>
          Rebuild frame catalog from disk
        </button>
      </details>
    </section>
    </SidePanel>
  );
}
