import { useEffect, useRef } from "react";
import FileName from "./FileName";

export interface JobCount {
  label: string;
  value: number;
  /** The chip colour: good (green), warn (amber), bad (red). */
  tone: "good" | "warn" | "bad";
}

/**
 * A background job's progress as an overlay: a colourful bar with the percentage, the step in words, the item in hand
 * (a file name never widens the dialog, see `FileName`) and a few coloured counts. A click outside it, Esc or the button
 * hides it; the job keeps running, and the page shows what is left of it. Shared by every page that tracks a long job.
 */
export default function JobOverlay({
  title,
  step,
  share,
  current,
  position,
  counts,
  onHide,
}: {
  title: string;
  /** What is being done, in words. */
  step: string;
  /** 0..1, or null while the size of the job is not known (the bar then runs back and forth). */
  share: number | null;
  /** The item in hand, usually a file name. */
  current?: string;
  /** "423 of 1832", when known. */
  position?: string;
  counts?: JobCount[];
  onHide: () => void;
}) {
  const hide = useRef(onHide);
  hide.current = onHide;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      hide.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const percent = share === null ? null : Math.round(share * 100);
  return (
    <div className="job-backdrop" onClick={onHide} data-testid="job-backdrop">
      <div className="job-overlay" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="job-head">
          <strong>{title}</strong>
          {percent !== null && <span className="job-percent">{percent}%</span>}
        </div>
        <div
          className={share === null ? "job-bar indeterminate" : "job-bar"}
          role="progressbar"
          aria-label={title}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent ?? undefined}
        >
          <div className="job-bar-fill" style={share === null ? undefined : { width: `${percent}%` }} />
        </div>
        <div className="job-step">
          {step}
          {position && <span className="muted"> · {position}</span>}
        </div>
        {current && (
          <div className="job-current" data-testid="job-current">
            <FileName name={current} />
          </div>
        )}
        {counts && counts.length > 0 && (
          <div className="job-counts">
            {counts.map((c) => (
              <span key={c.label} className={`job-chip ${c.tone}${c.value === 0 ? " zero" : ""}`}>
                <strong>{c.value}</strong> {c.label}
              </span>
            ))}
          </div>
        )}
        <div className="job-foot">
          <span className="muted">Click outside to hide this. The import keeps running.</span>
          <button type="button" onClick={onHide}>
            Hide
          </button>
        </div>
      </div>
    </div>
  );
}
