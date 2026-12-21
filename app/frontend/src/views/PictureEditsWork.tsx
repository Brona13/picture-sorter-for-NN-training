import { useEffect, useMemo, useRef, useState } from "react";
import { api, flowPictureUrl, FlowBox, FlowCrop, FlowEdit, FlowFollow } from "../api";
import CardGrid from "../classify/CardGrid";
import FramePane from "../classify/FramePane";
import { PagerSettings } from "../classify/Pager";
import { isPageSize } from "../classify/gridSizes";
import PictureSizeSlider, { usePictureSize } from "../PictureSize";
import RoiCanvas from "../RoiCanvas";
import { Box, MIN_SIZE } from "../roiGeometry";
import ShapeCanvas from "../ShapeCanvas";
import { FIT_VIEW, View, viewForRect } from "../zoomGeometry";
import type { PictureEdits } from "./pictureEdits";
import FileName from "../FileName";

const STRIP_WINDOW = 60; // as on the Detector page
const GRID_OPTIONS = { per_page_options: [12, 24, 48, 96], cols_options: [3, 4, 5, 6, 8] };
const GRID_STORE = "flow.pictureEditsGrid";
function storedGrid(): { per_page: number; cols: number } {
  try {
    const raw = JSON.parse(localStorage.getItem(GRID_STORE) ?? "{}");
    if (isPageSize(raw.per_page) && GRID_OPTIONS.cols_options.includes(raw.cols)) return raw;
  } catch { /* the grid still works without the remembered size */ }
  return { per_page: 24, cols: 4 };
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

const boxOf = (rect: [number, number, number, number] | null | undefined): Box | null => (rect ? { x: rect[0], y: rect[1], w: rect[2], h: rect[3] } : null);

/** The value after `ms` without a change: a slider dragged across a big picture asks the server for the last position only. */
function useDebounced<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setShown(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return shown;
}

/**
 * The steps up to and including `index`, with that step blank (no rectangle, default parameters): the picture that
 * *enters* the step does not depend on the step itself, so drawing or tuning it must not reload that picture.
 */
export function entering(steps: FlowEdit[], index: number): FlowEdit[] {
  return steps.slice(0, index + 1).map((s, i) => {
    if (i < index) return s;
    if (s.op === "crop") return { ...s, rect: null };
    if (s.op === "mask") return { ...s, shape: null, turn: undefined, rel: undefined, anchor: undefined };
    return { ...s, params: {} };
  });
}

type Props = {
  camera: string;
  nodeId: string;
  detail: FlowCrop;
  edits: PictureEdits;
  onError: (e: string | null) => void;
};

/**
 * The work area of a Picture Edits box: the big picture of the selected step, live. A filter shows what it does to the
 * picture (**Before** / **After** toggle, one zoom for both); a crop step is drawn on the picture that enters it
 * (**Before**) and shows the cut-out (**After**). Zoom, pan and the picture size are shared with the ROI editor's canvas.
 */
export default function PictureEditsWork({ camera, nodeId, detail, edits, onError }: Props) {
  const { steps } = edits;
  const [size, setSize] = usePictureSize("flow.cropSize", 900, 200, 1600);
  const [frames, setFrames] = useState<string[]>([]);
  const [hasInput, setHasInput] = useState(true);
  const [frame, setFrame] = useState("");
  const [view, setView] = useState<View>(FIT_VIEW);
  const [grid, setGrid] = useState(storedGrid);
  const [page, setPage] = useState(1);
  const strip = useRef<HTMLDivElement | null>(null);
  const top = useRef<HTMLDivElement | null>(null);
  const step = steps.find((s) => s.id === edits.selected) ?? null;
  const index = step ? steps.indexOf(step) : -1;
  const [show, setShow] = useState<"before" | "after">("before");
  const follow = detail.follow ?? null;
  const followIndex = follow ? steps.findIndex((s) => s.id === detail.follow_step) : -1;
  const isFollowStep = !!follow && step?.id === detail.follow_step;
  const missing = useMemo(() => new Set(follow?.missing ?? []), [follow?.missing]);
  const straight = isFollowStep && follow?.mode === "straighten"; // the picture is shown turned back by the found angle: the rectangle is drawn on the upright part

  useEffect(() => setShow(step?.op === "filter" ? "after" : "before"), [step?.id, step?.op]); // a filter is judged by its result, a crop or a mask is drawn first
  useEffect(() => edits.setFrame(frame), [frame]); // eslint-disable-line react-hooks/exhaustive-deps
  // A mask that follows a target was drawn on one picture: selecting its step goes there (as the crop that follows a target does), so it can be edited.
  const maskFrame = step?.op === "mask" && follow ? (step.frame ?? null) : null;
  useEffect(() => { if (maskFrame && frames.includes(maskFrame)) setFrame(maskFrame); }, [step?.id, maskFrame, frames.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setView(FIT_VIEW), [nodeId]);
  useEffect(() => {
    api.flowNodeFrames(camera, nodeId).then((r) => {
      setFrames(r.frames);
      setHasInput(r.has_input);
      setFrame((cur) => (r.frames.includes(cur) ? cur
        : follow?.frame && r.frames.includes(follow.frame) ? follow.frame
        : follow ? r.frames.find((f) => !follow.missing.includes(f)) ?? r.frames[0] ?? ""
        : r.reference_frame && r.frames.includes(r.reference_frame) ? r.reference_frame : r.frames[0] ?? ""));
    }).catch((e) => onError(msg(e)));
  }, [camera, nodeId, detail.input_box]); // eslint-disable-line react-hooks/exhaustive-deps

  const live = useDebounced(steps, 120);
  const liveIndex = step ? live.findIndex((s) => s.id === step.id) : -1;
  const stepUrl = (stage: "input" | "output", extra: { size?: number; straighten?: boolean } = {}): string => {
    if (!frame) return "";
    if (!step || liveIndex < 0) return flowPictureUrl(camera, nodeId, frame, { key: detail.crops, ...extra });
    return flowPictureUrl(camera, nodeId, frame, {
      step: step.id, stage, key: detail.crops, steps: stage === "input" ? entering(live, liveIndex) : live.slice(0, liveIndex + 1), ...extra,
    });
  };
  // Behind the step that follows a detector target there is no picture where the target was not found.
  const blocked = (stage: "input" | "output") => !!follow && !!frame && missing.has(frame) && index >= 0 && (stage === "output" ? index >= followIndex : index > followIndex);

  const at = frames.indexOf(frame);
  const edge = useMemo(() => new Set(follow?.edge_frames ?? []), [follow?.edge_frames]);
  useEffect(() => {
    (strip.current?.querySelector('[aria-current="true"]') as HTMLElement | null)?.scrollIntoView?.({ inline: "center", block: "nearest" });
  }, [frame]);
  const start = Math.max(0, Math.min(at - STRIP_WINDOW / 2, frames.length - STRIP_WINDOW));
  const strip60 = frames.slice(start, start + STRIP_WINDOW);
  const statusOf = (f: string) => (missing.has(f) ? "review" : edge.has(f) ? "review" : "ok");
  const thumbUrl = (f: string, px: number) => flowPictureUrl(camera, nodeId, f, { size: px, key: detail.crops });
  const gridSettings: PagerSettings = { ...grid, ...GRID_OPTIONS };
  const changeGrid = (per_page: number, cols: number) => {
    setGrid({ per_page, cols });
    setPage(1);
    try { localStorage.setItem(GRID_STORE, JSON.stringify({ per_page, cols })); } catch { /* not remembered */ }
  };
  const canvasMode = !!step && step.op === "crop" && show === "before";
  const maskMode = !!step && step.op === "mask" && show === "before";
  // A placed mask is edited on the picture it was drawn on; on another one only its result is shown.
  const maskElsewhere = maskMode && !!follow && !!step && step.op === "mask" && !!step.rel && !!step.frame && step.frame !== frame;
  const title = step ? `Step ${index + 1} · ${step.op === "filter" ? edits.filters[step.name]?.label ?? step.name : step.op === "mask" ? "Mask" : "Crop"}` : "No step selected";

  return (
    <div className="flow-work" data-testid="crop-work" ref={top}>
      <div className="flow-nav">
        <span role="group" aria-label="Show" style={{ display: "inline-flex", border: "1px solid var(--border)", borderRadius: "var(--radius)", overflow: "hidden" }}>
          {(["before", "after"] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={show === v}
              disabled={!step}
              onClick={() => setShow(v)}
              style={{ border: 0, borderRadius: 0, padding: "4px 10px", background: show === v ? "var(--accent)" : "var(--panel)", color: show === v ? "var(--accent-fg)" : "var(--fg)", fontWeight: show === v ? 600 : 400 }}
            >
              {v === "before" ? "Before" : "After"}
            </button>
          ))}
        </span>
        <PictureSizeSlider value={size} onChange={setSize} min={200} max={1600} />
      </div>
      <p className="muted" data-testid="pe-hint">
        <strong>{title}.</strong>{" "}
        {!step
          ? "Add a step on the right. The picture shown is the one that enters this box."
          : step.op === "filter"
            ? show === "after" ? "The picture after this filter, live as you change it. Switch to Before to compare; the zoom stays." : "The picture as it enters this filter."
            : step.op === "mask"
              ? show === "after"
                ? "The picture after this mask: everything outside the shape is dark grey."
                : maskElsewhere ? `This mask was drawn on ${step.frame}. Pick that picture to change it; After shows where it lies on this one.` : "Choose a shape on the right, then drag it into place. It is saved a moment after the last change."
            : show === "after"
              ? "The picture after this crop."
              : isFollowStep ? "" : "Drag on the picture to draw the crop rectangle, or drag the rectangle to move it or a corner or edge to resize it; it is saved when you let go. Wheel zooms, middle button or Space + drag pans."}
      </p>
      {!frame ? (
        <p className="flow-empty">{hasInput ? "No pictures reach this box yet: add some in Ingest, or check what the box before it passes on." : "Nothing is drawn into this box, so it has no pictures. Draw a line into it on the Chain."}</p>
      ) : canvasMode && step && isFollowStep && follow ? (
        <FollowCanvas camera={camera} nodeId={nodeId} frame={frame} frames={frames} detail={detail} follow={follow} size={size} view={view} setView={setView} url={stepUrl("input", { straighten: straight })} straight={!!straight} edits={edits} onError={onError} />
      ) : maskMode && step && step.op === "mask" && blocked("input") ? (
        <p className="flow-missing" role="status">{follow?.detector} found no {follow?.target} on this picture, so there is no picture here at this step. Pick a picture where it did.</p>
      ) : maskMode && step && step.op === "mask" && !maskElsewhere ? (
        <MaskCanvas step={step} size={size} url={stepUrl("input")} edits={edits} frame={frame} />
      ) : maskElsewhere && step ? (
        <FramePane camera={camera} frame={frame} width={size} imageUrl={stepUrl("output")} view={view} onViewChange={setView} />
      ) : canvasMode && step && step.op === "crop" ? (
        <StaticCanvas camera={camera} nodeId={nodeId} frame={frame} step={step} size={size} view={view} setView={setView} url={stepUrl("input")} edits={edits} blocked={blocked("input")} />
      ) : blocked(show === "after" ? "output" : "input") ? (
        <p className="flow-missing" role="status">{follow?.detector} found no {follow?.target} on this picture, so there is no picture here at this step.</p>
      ) : (
        <FramePane camera={camera} frame={frame} width={size} imageUrl={stepUrl(show === "after" ? "output" : "input")} view={view} onViewChange={setView} />
      )}
      {canvasMode && step?.op === "crop" && !isFollowStep && step.rect && !blocked("output") && (
        <div>
          <h4>Result</h4>
          <img src={stepUrl("output", { size: 360 })} alt={`${frame} cropped`} style={{ maxWidth: "100%", border: "1px solid var(--border)" }} />
        </div>
      )}

      {frames.length > 0 && (
        <>
          <div className="flow-nav">
            <button type="button" disabled={at <= 0} onClick={() => setFrame(frames[at - 1])}>‹ Previous</button>
            <button type="button" disabled={at < 0 || at >= frames.length - 1} onClick={() => setFrame(frames[at + 1])}>Next ›</button>
            <span className="muted">{at >= 0 ? `${at + 1} / ${frames.length} · ${frame}` : ""}</span>
            {frame && missing.has(frame) && <span className="flow-missing">{follow?.detector} found no {follow?.target} here.</span>}
            {frame && edge.has(frame) && <span className="flow-missing">The rectangle reaches past the edge of this picture.</span>}
          </div>
          <div className="flow-strip" ref={strip} aria-label="Pictures">
            {strip60.map((f) => (
              <button key={f} type="button" aria-label={`Show ${f}`} aria-current={f === frame} title={f} className={`flow-thumb ${statusOf(f)}`} onClick={() => setFrame(f)}>
                <img src={thumbUrl(f, 96)} alt="" loading="lazy" />
              </button>
            ))}
          </div>
          <section data-testid="pictures-grid" aria-label="Pictures of this box">
            <div className="flow-nav"><strong>Pictures</strong></div>
            <CardGrid
              items={frames}
              keyOf={(f) => f}
              settings={gridSettings}
              onSettings={changeGrid}
              page={page}
              onPage={setPage}
              where="pictures"
              container="div"
              renderCard={(f) => (
                <article
                  data-testid={`picture-${f}`}
                  aria-current={f === frame}
                  style={{ border: "1px solid var(--border)", outline: f === frame ? "2px solid var(--fg)" : undefined, borderRadius: "var(--radius)", background: "var(--panel)", padding: 6, minWidth: 0, boxSizing: "border-box" }}
                >
                  <button
                    type="button"
                    aria-label={`Load ${f} in the canvas`}
                    title="Load this picture in the canvas above"
                    onClick={(e) => { e.currentTarget.blur(); setFrame(f); top.current?.scrollIntoView?.({ block: "start", behavior: "smooth" }); }}
                    style={{ display: "block", width: "100%", padding: 0, border: 0, background: "none", lineHeight: 0, cursor: "pointer" }}
                  >
                    <img src={thumbUrl(f, 200)} alt="" loading="lazy" style={{ width: "100%", display: "block" }} />
                  </button>
                  <div style={{ fontSize: 12, margin: "4px 0 2px", minWidth: 0 }}><FileName name={f} /></div>
                  <div style={{ fontSize: 12 }}>
                    {missing.has(f) ? <span className="flow-missing">✗ {follow?.target} not found</span> : edge.has(f) ? <span className="flow-missing">past the edge</span> : <span className="muted">✓</span>}
                  </div>
                </article>
              )}
            />
          </section>
        </>
      )}
    </div>
  );
}

/** A mask step: the shape over the picture that enters it. Every change shows at once and is saved a moment after the last one. */
function MaskCanvas({ step, size, url, edits, frame }: { step: Extract<FlowEdit, { op: "mask" }>; size: number; url: string; edits: PictureEdits; frame: string }) {
  return (
    <div data-frame={frame} data-testid="mask-canvas">
      <ShapeCanvas imageUrl={url} shape={step.shape} onChange={(shape) => edits.setShape(step.id, shape)} width={size} />
    </div>
  );
}

/** A fixed crop step drawn on the picture that enters it. Saved on release. */
function StaticCanvas({ frame, step, size, view, setView, url, edits, blocked }: {
  camera: string; nodeId: string; frame: string; step: Extract<FlowEdit, { op: "crop" }>; size: number; view: View; setView: (v: View) => void; url: string; edits: PictureEdits; blocked: boolean;
}) {
  const [box, setBox] = useState<Box | null>(boxOf(step.rect));
  const latest = useRef<Box | null>(box);
  const dirty = useRef(false);
  useEffect(() => { setBox(boxOf(step.rect)); latest.current = boxOf(step.rect); }, [step.rect, step.id]);

  const change = (b: Box) => {
    latest.current = b;
    dirty.current = true;
    setBox(b);
  };
  // Saved on release: a drag that ends (draw, move or resize) stores the rectangle as it is now.
  const release = () => {
    if (!dirty.current) return;
    dirty.current = false;
    const b = latest.current;
    if (!b || b.w < MIN_SIZE || b.h < MIN_SIZE) { setBox(boxOf(step.rect)); return; }
    edits.setRect(step.id, [b.x, b.y, b.w, b.h]);
  };
  if (blocked) return <p className="flow-missing" role="status">There is no picture here: the crop before this step has no rectangle on it.</p>;
  return (
    <div onPointerUpCapture={release} onPointerCancelCapture={release} data-frame={frame}>
      <RoiCanvas imageUrl={url} mode={box ? "edit" : "draw"} box={box} onChange={change} width={size} view={view} onViewChange={setView} />
    </div>
  );
}

/** Size of a picture in pixels once it has loaded (null while loading or when it cannot be loaded). */
function usePictureSize2(url: string): { w: number; h: number } | null {
  const [size, setSize] = useState<{ src: string; w: number; h: number } | null>(null);
  const same = size && size.src === url ? size : null; // the state object itself: a new object every render would restart the effects that depend on it
  useEffect(() => {
    if (!url) return;
    let current = true;
    const img = new Image();
    img.onload = () => { if (current && img.naturalWidth) setSize({ src: url, w: img.naturalWidth, h: img.naturalHeight }); };
    img.src = url;
    return () => { current = false; };
  }, [url]);
  return same;
}

/**
 * The crop step that follows one target of a detector. The page shows the whole picture the detector works on, with the
 * box the detector found for the target (green outline). The rectangle is drawn once; on every other picture it is shown at the
 * same place next to the found target, so moving through the pictures shows what the step will cut. Saved on release.
 */
function FollowCanvas({ camera, nodeId, frame, frames, detail, follow, size, view, setView, url, straight, edits, onError }: {
  camera: string; nodeId: string; frame: string; frames: string[]; detail: FlowCrop; follow: FlowFollow; size: number; view: View; setView: (v: View) => void; url: string; straight: boolean; edits: PictureEdits; onError: (e: string | null) => void;
}) {
  const [found, setFound] = useState<Record<string, Record<string, FlowBox>>>({});
  const [box, setBox] = useState<Box | null>(null);
  const latest = useRef<Box | null>(null);
  const dirty = useRef(false);
  const pixels = usePictureSize2(url);
  const target = found[frame]?.[follow.target];

  useEffect(() => {
    let current = true;
    api.flowBoxes(camera, follow.detector).then((b) => { if (current) setFound(b.boxes); }).catch((e) => onError(msg(e)));
    return () => { current = false; };
  }, [camera, follow.detector, follow.missing.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Where the rectangle lies on this picture: the drawn size and offset, next to the target found here (as the cut does).
  useEffect(() => {
    if (!pixels || !target || !follow.size || !follow.offset) { setBox(null); latest.current = null; return; }
    const [w, h] = follow.size;
    const x = target.x + 0.5 + follow.offset[0] - w / 2;
    const y = target.y + 0.5 + follow.offset[1] - h / 2;
    const b = { x: x / pixels.w, y: y / pixels.h, w: w / pixels.w, h: h / pixels.h };
    setBox(b);
    latest.current = b;
  }, [pixels, target, follow.size, follow.offset]);

  // The view shows the found box large: it fits when a picture with a found target comes on (so paging through the pictures
  // shows each part at the same size) and again on the button; a zoom or pan made by hand stays until the next picture.
  // The fit waits one tick: opening the box resets the view to the whole picture in the page's own effect, which runs after this one.
  const fitted = useRef("");
  const fitToTarget = () => {
    if (!target || !pixels) return;
    setView(viewForRect({ x: target.x + 0.5 - target.w / 2, y: target.y + 0.5 - target.h / 2, w: target.w, h: target.h }, pixels, size, Math.round(size * 0.75)));
  };
  useEffect(() => {
    const key = `${nodeId}|${frame}`;
    if (!target) { fitted.current = ""; return; }
    if (!pixels || fitted.current === key) return;
    const timer = window.setTimeout(() => { fitted.current = key; fitToTarget(); }, 0);
    return () => window.clearTimeout(timer);
  }, [nodeId, frame, target, pixels]); // eslint-disable-line react-hooks/exhaustive-deps

  const change = (b: Box) => { latest.current = b; dirty.current = true; setBox(b); };
  const release = () => {
    if (!dirty.current) return;
    dirty.current = false;
    const b = latest.current;
    if (!b || !pixels || b.w * pixels.w < 2 || b.h * pixels.h < 2) return;
    void edits.update({ follow: { frame, rect: [b.x * pixels.w, b.y * pixels.h, b.w * pixels.w, b.h * pixels.h] } });
  };

  const others = target && pixels ? [{ name: follow.target, box: { x: (target.x + 0.5 - target.w / 2) / pixels.w, y: (target.y + 0.5 - target.h / 2) / pixels.h, w: target.w / pixels.w, h: target.h / pixels.h } }] : [];
  const drawn = !!follow.size;
  const stepId = detail.follow_step;
  return (
    <>
      <p className="muted">
        {!target
          ? `${follow.detector} found no ${follow.target} on this picture, so there is no crop here. Pick a picture where it did.`
          : drawn
            ? "The green outline is the target the detector found. Drag the rectangle to move it, or a corner or edge to resize it; every picture is cut at the same place next to its target. Saved when you let go."
            : "The green outline is the target the detector found. Drag on the picture to draw the rectangle once; it then follows the target on every picture."}
        {" The view zooms to the found box on every picture; Fit to found box brings it back after your own zoom."}
        {straight && " The picture is shown turned back by the found angle, as the cut will be."}
      </p>
      <div onPointerUpCapture={release} onPointerCancelCapture={release} style={target ? undefined : { opacity: 0.55, pointerEvents: "none" }} data-step={stepId ?? undefined}>
        <RoiCanvas imageUrl={url} mode={box ? "edit" : "draw"} box={box} onChange={change} others={others} width={size} view={view} onViewChange={setView} />
      </div>
      <p>
        <button type="button" disabled={!target || !pixels} onClick={fitToTarget} title="Zoom to the box the detector found on this picture">Fit to found box</button>{" "}
        <button type="button" disabled={!drawn} onClick={() => void edits.update({ follow: null })}>Clear rectangle</button>
      </p>
      {drawn && target && frames.length > 0 && (
        <div>
          <h4>Result</h4>
          <img src={flowPictureUrl(camera, nodeId, frame, { step: stepId ?? undefined, stage: "output", size: 360, key: [detail.crops, follow.size, follow.offset] })} alt={`${frame} cropped`} style={{ maxWidth: "100%", border: "1px solid var(--border)" }} />
        </div>
      )}
    </>
  );
}
