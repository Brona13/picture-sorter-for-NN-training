import { useCallback, useEffect, useMemo, useState } from "react";
import { api, IngestOverviewFrame } from "../api";
import type { LineNote } from "../chain/lineEffects";
import { blockedMessage, erase, eraseNote, KEPT } from "../ingestErase";
import { allKeys, buildMatrix, cellKey, columnKeys, effects, rowKeys, toggleGroup } from "../ingestTable";
import LineConfirm from "../chain/LineConfirm";
import DataTable from "../DataTable";
import { PanelPortal, PanelSection } from "../SidePanel";
import MessageBar from "../MessageBar";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Action = "remove" | "keep" | "back";

/**
 * Pictures by size (rows) and day they came in (columns). Cells, rows, columns or the whole table are picked, then the
 * pictures are removed, kept alone (every other picture is removed) or brought back. A removed picture is hidden in every
 * module, the bin included; its file, labels and goldens stay, so bringing it back is lossless. With the page's *delete from
 * the project folder* switch on, Remove and Keep only erase the files for good instead (after a check and a warning). The buttons
 * are in the options panel (`PanelPortal`), the table stays in the page.
 */
export default function IngestTable({
  camera,
  revision,
  onChanged,
  fromDisk,
  onFromDisk,
  onPicked,
}: {
  camera: string;
  revision: number;
  onChanged: () => void;
  /** The page's one "also delete the files from the project folder" switch: Remove and Keep only erase for good while it is on. */
  fromDisk: boolean;
  onFromDisk: (on: boolean) => void;
  /** How many cells are picked, for the page to show its options panel only while something is picked. */
  onPicked?: (count: number) => void;
}) {
  const [frames, setFrames] = useState<IngestOverviewFrame[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<Action | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.ingestOverview(camera).then((r) => setFrames(r.frames)).catch((e: unknown) => setError(msg(e)));
  }, [camera]);
  useEffect(() => {
    setFrames(null);
    setSelected(new Set());
    setPending(null);
    setNotice(null);
    load();
  }, [camera, revision, load]);

  useEffect(() => onPicked?.(selected.size), [selected.size]); // eslint-disable-line react-hooks/exhaustive-deps

  const matrix = useMemo(() => buildMatrix(frames ?? []), [frames]);
  const fx = useMemo(() => effects(matrix, selected), [matrix, selected]);

  if (frames === null) return <p className="muted">Loading…</p>;
  if (frames.length === 0) return <p className="muted">No pictures yet.</p>;

  // The pictures an action would erase from disk, with the switch on: Remove also takes the removed ones in the picked cells.
  const diskFrames = (action: Action | null): string[] =>
    action === "remove" ? [...fx.remove, ...fx.bringBack] : action === "keep" ? fx.keepOnlyRemove : [];

  const ask = async (action: Action) => {
    if (!(fromDisk && action !== "back")) {
      setPending(action);
      return;
    }
    try {
      const why = await blockedMessage(camera, diskFrames(action)); // what is in a frozen version cannot go
      if (why) {
        setError(why);
        return;
      }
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
    try {
      if (disk) {
        setNotice(await erase(camera, diskFrames(action), true));
      } else if (action === "remove") {
        setNotice(await erase(camera, fx.remove, false));
      } else if (action === "keep") {
        const r = await api.ingestKeepOnly(camera, fx.keepOnlyKeep);
        setNotice(`Kept ${fx.keepOnlyKeep.length} picture(s), removed ${r.removed}.`);
      } else {
        const r = await api.ingestBringBack(camera, fx.bringBack);
        setNotice(`Brought back ${r.restored} picture(s).`);
      }
      setError(null);
      setSelected(new Set());
      onFromDisk(false);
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
  const note: Record<Action, LineNote> = disk
    ? {
        remove: eraseNote(gone, true),
        keep: { title: `Keep ${fx.keepOnlyKeep.length} picture(s) and delete the other ${gone} from disk?`, lines: eraseNote(gone, true).lines },
        back: { title: "", lines: [] },
      }
    : {
        remove: eraseNote(fx.remove.length, false),
        keep: { title: `Keep only ${fx.keepOnlyKeep.length} picture(s) and remove the other ${fx.keepOnlyRemove.length}?`, lines: [KEPT] },
        back: { title: `Bring back ${fx.bringBack.length} removed picture(s)?`, lines: [] },
      };
  const picked = selected.size > 0;
  const canRemove = picked && (fromDisk ? diskFrames("remove").length > 0 : fx.remove.length > 0);
  const canKeep = picked && fx.keepOnlyKeep.length > 0 && fx.keepOnlyRemove.length > 0;

  return (
    <div className="ingest-table" data-testid="ingest-table">
      <MessageBar kind="error" text={error} onClose={() => setError(null)} />
      <MessageBar kind="info" text={notice} onClose={() => setNotice(null)} />
      <DataTable<string>
        label="Pictures by size and day"
        rows={matrix.sizes}
        rowKey={(size) => size}
        columns={[
          {
            key: "size",
            rowHeader: true,
            header: (
              <button type="button" className="pick" aria-label="Pick everything" onClick={() => setSelected((s) => toggleGroup(s, allKeys(matrix)))}>
                All
              </button>
            ),
            cell: (size) => (
              <button type="button" className="pick" aria-label={`Pick size ${size}`} onClick={() => setSelected((s) => toggleGroup(s, rowKeys(matrix, size)))}>
                {size}
              </button>
            ),
          },
          ...matrix.days.map((d) => ({
            key: d,
            num: true,
            header: (
              <button type="button" className="pick" aria-label={`Pick day ${d}`} onClick={() => setSelected((s) => toggleGroup(s, columnKeys(matrix, d)))}>
                {d}
              </button>
            ),
            cellClass: (size: string) => (!matrix.cells.has(cellKey(size, d)) ? "muted" : selected.has(cellKey(size, d)) ? "picked" : undefined),
            cell: (size: string) => {
              const key = cellKey(size, d);
              const cell = matrix.cells.get(key);
              if (!cell) return "·";
              const on = selected.has(key);
              return (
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
              );
            },
          })),
        ]}
      />
      <PanelPortal>
        {picked && (
          <PanelSection
            title={`Picked in the table (${selected.size})`}
            testId="ingest-table-actions"
            info="Pick sizes (rows), days (columns) or single cells in the table. Remove hides the pictures in every module; Keep only hides all the others; Bring back undoes a removal. With the switch above on, Remove and Keep only erase the files instead."
          >
            <div className="ingest-actions" role="group" aria-label="Actions on the picked cells">
              <button type="button" className={fromDisk ? "danger" : undefined} disabled={!canRemove} onClick={() => void ask("remove")}>
                Remove picked
              </button>
              <button type="button" className={fromDisk ? "danger" : undefined} disabled={!canKeep} onClick={() => void ask("keep")}>
                Keep only picked
              </button>
              {fx.bringBack.length > 0 && (
                <button type="button" onClick={() => void ask("back")}>
                  Bring back picked
                </button>
              )}
              <button type="button" onClick={() => setSelected(new Set())}>
                Clear
              </button>
            </div>
          </PanelSection>
        )}
      </PanelPortal>
      {pending && (
        <LineConfirm
          label="Confirm"
          notes={[note[pending]]}
          danger={pending !== "back"}
          confirmLabel={disk ? `Delete ${gone} file(s) from disk` : pending === "remove" ? "Remove" : pending === "keep" ? "Keep only these" : "Bring back"}
          onConfirm={() => void run()}
          onCancel={() => setPending(null)}
        />
      )}
    </div>
  );
}
