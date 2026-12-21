import { useCallback, useEffect, useMemo, useState } from "react";
import { api, IngestDiskDelete, IngestOverviewFrame } from "../api";
import { allKeys, buildMatrix, cellKey, columnKeys, effects, rowKeys, toggleGroup } from "../ingestTable";
import MessageBar from "../MessageBar";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Action = "remove" | "keep" | "back";

/**
 * Pictures by size (rows) and day they came in (columns). Cells, rows, columns or the whole table are picked, then the
 * pictures are removed, kept alone (every other picture is removed) or brought back. A removed picture is hidden in every
 * module, the bin included; its file, labels and goldens stay, so bringing it back is lossless. With the *delete from disk*
 * switch on, Remove and Keep only erase the files for good instead (after a check and a warning).
 */
export default function IngestTable({ camera, revision, onChanged }: { camera: string; revision: number; onChanged: () => void }) {
  const [frames, setFrames] = useState<IngestOverviewFrame[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<Action | null>(null);
  const [fromDisk, setFromDisk] = useState(false);
  const [check, setCheck] = useState<IngestDiskDelete | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.ingestOverview(camera).then((r) => setFrames(r.frames)).catch((e: unknown) => setError(msg(e)));
  }, [camera]);
  useEffect(() => {
    setFrames(null);
    setSelected(new Set());
    setPending(null);
    setFromDisk(false);
    setCheck(null);
    setNotice(null);
    load();
  }, [camera, revision, load]);

  const matrix = useMemo(() => buildMatrix(frames ?? []), [frames]);
  const fx = useMemo(() => effects(matrix, selected), [matrix, selected]);

  if (frames === null) return <p className="muted">Loading…</p>;
  if (frames.length === 0) return <p className="muted">No pictures yet.</p>;

  // The pictures an action would erase from disk, with the switch on: Remove also takes the removed ones in the picked cells.
  const diskFrames = (action: Action | null): string[] =>
    action === "remove" ? [...fx.remove, ...fx.bringBack] : action === "keep" ? fx.keepOnlyRemove : [];

  const ask = async (action: Action) => {
    if (!(fromDisk && action !== "back")) {
      setCheck(null);
      setPending(action);
      return;
    }
    try {
      setCheck(await api.ingestDeleteFiles(camera, diskFrames(action), true)); // what is in a frozen version cannot go
      setError(null);
      setPending(action);
    } catch (e) {
      setError(msg(e));
    }
  };

  const run = async () => {
    if (!pending) return;
    const action = pending;
    const disk = fromDisk && action !== "back";
    setPending(null);
    setCheck(null);
    try {
      if (disk) {
        const r = await api.ingestDeleteFiles(camera, diskFrames(action));
        setNotice(`Deleted ${r.deleted ?? 0} picture file(s) from disk.`);
        if (r.failed && r.failed.length > 0) throw new Error(`Could not delete ${r.failed.length} file(s): ${r.failed.slice(0, 3).join("; ")}`);
      } else if (action === "remove") {
        const r = await api.ingestRemove(camera, fx.remove);
        setNotice(`Removed ${r.removed} picture(s).`);
      } else if (action === "keep") {
        const r = await api.ingestKeepOnly(camera, fx.keepOnlyKeep);
        setNotice(`Kept ${fx.keepOnlyKeep.length} picture(s), removed ${r.removed}.`);
      } else {
        const r = await api.ingestBringBack(camera, fx.bringBack);
        setNotice(`Brought back ${r.restored} picture(s).`);
      }
      setError(null);
      setSelected(new Set());
      setFromDisk(false);
      load();
      onChanged();
    } catch (e) {
      setError(msg(e));
      load();
      onChanged();
    }
  };

  const gone = diskFrames(pending).length;
  const disk = fromDisk && pending !== null && pending !== "back";
  const text: Record<Action, string> = disk
    ? {
        remove: `Delete ${gone} picture file(s) from disk? They are erased for good from this camera's folder, together with their labels, goldens and mutes. Your original folder is not touched. This cannot be undone.`,
        keep: `Keep ${fx.keepOnlyKeep.length} picture(s) and delete the other ${gone} from disk? They are erased for good from this camera's folder, together with their labels, goldens and mutes. Your original folder is not touched. This cannot be undone.`,
        back: "",
      }
    : {
        remove: `Remove ${fx.remove.length} picture(s)? Every module stops seeing them, the bin included. Files, labels and goldens stay; Bring back undoes it.`,
        keep: `Keep only ${fx.keepOnlyKeep.length} picture(s) and remove the other ${fx.keepOnlyRemove.length}? Files, labels and goldens stay; Bring back undoes it.`,
        back: `Bring back ${fx.bringBack.length} removed picture(s)?`,
      };
  const picked = selected.size > 0;
  const canRemove = picked && (fromDisk ? diskFrames("remove").length > 0 : fx.remove.length > 0);
  const canKeep = picked && fx.keepOnlyKeep.length > 0 && fx.keepOnlyRemove.length > 0;
  const blocked = disk && check !== null && check.blocked > 0;

  return (
    <div className="ingest-table" data-testid="ingest-table">
      <MessageBar kind="error" text={error} onClose={() => setError(null)} />
      <MessageBar kind="info" text={notice} onClose={() => setNotice(null)} />
      <div className="ingest-layout">
      <div className="table-scroll">
        <table aria-label="Pictures by size and day">
          <thead>
            <tr>
              <th>
                <button type="button" className="pick" aria-label="Pick everything" onClick={() => setSelected((s) => toggleGroup(s, allKeys(matrix)))}>
                  All
                </button>
              </th>
              {matrix.days.map((d) => (
                <th key={d} className="num">
                  <button type="button" className="pick" aria-label={`Pick day ${d}`} onClick={() => setSelected((s) => toggleGroup(s, columnKeys(matrix, d)))}>
                    {d}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matrix.sizes.map((size) => (
              <tr key={size}>
                <th scope="row">
                  <button type="button" className="pick" aria-label={`Pick size ${size}`} onClick={() => setSelected((s) => toggleGroup(s, rowKeys(matrix, size)))}>
                    {size}
                  </button>
                </th>
                {matrix.days.map((d) => {
                  const key = cellKey(size, d);
                  const cell = matrix.cells.get(key);
                  if (!cell) return <td key={d} className="num muted">·</td>;
                  const on = selected.has(key);
                  return (
                    <td key={d} className={on ? "num picked" : "num"}>
                      <button
                        type="button"
                        aria-pressed={on}
                        aria-label={`${size} on ${d}: ${cell.active.length} in use${cell.removed.length ? `, ${cell.removed.length} removed` : ""}`}
                        className="ingest-cell"
                        onClick={() => setSelected((s) => toggleGroup(s, [key]))}
                      >
                        {cell.active.length}
                        {cell.removed.length > 0 && <span className="muted"> +{cell.removed.length} removed</span>}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="ingest-actions" aria-label="Actions on the picked cells">
        <span className="muted">{picked ? `${selected.size} cell(s) picked` : "Pick cells, a size row or a day column."}</span>
        <button type="button" disabled={!canRemove} onClick={() => void ask("remove")}>
          Remove picked
        </button>
        <button type="button" disabled={!canKeep} onClick={() => void ask("keep")}>
          Keep only picked
        </button>
        <button type="button" disabled={!picked || fx.bringBack.length === 0} onClick={() => void ask("back")}>
          Bring back picked
        </button>
        {picked && <button type="button" onClick={() => setSelected(new Set())}>Clear</button>}
        <label className={fromDisk ? "ingest-disk on" : "ingest-disk"}>
          <input type="checkbox" role="switch" checked={fromDisk} onChange={(e) => setFromDisk(e.target.checked)} /> Also delete the files from disk
        </label>
        {fromDisk && <span className="ingest-disk-hint">Remove and Keep only erase the pictures for good. Cannot be undone.</span>}
      </div>
      </div>
      {pending && (
        <div className="chain-delete" role="alertdialog" aria-label="Confirm">
          <p>{text[pending]}</p>
          {blocked && check && (
            <p role="alert">
              {check.blocked} of these picture(s) are in a frozen version or a model build (for example {check.examples.join(", ")}), so nothing can be
              deleted. Delete those versions first, or pick other pictures.
            </p>
          )}
          <div className="line-confirm-buttons">
            <button type="button" className={pending === "back" ? undefined : "danger"} disabled={blocked} onClick={() => void run()}>
              {disk ? `Delete ${gone} file(s) from disk` : pending === "remove" ? "Remove" : pending === "keep" ? "Keep only these" : "Bring back"}
            </button>
            <button type="button" onClick={() => { setPending(null); setCheck(null); }}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}
