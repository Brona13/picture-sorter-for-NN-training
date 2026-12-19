import { useCallback, useEffect, useState } from "react";
import { api, SplitClassStats, SplitResult, SplitRound, SplitSpread, SplitState, SplitUnavailable } from "../api";
import { useJob } from "../useJob";
import { thumbUrl } from "./Card";
import { classColor } from "./colors";

const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 10) / 10}%`);
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Props {
  camera: string;
  feature: string;
  classes: string[];
  /** Raised by the page after a label, a golden or a refresh: the stored result is read again (and may now be stale). */
  revision: number;
  onPromoted: (frame: string, cls: string, counts: Record<string, number>) => void;
  onError: (m: string) => void;
}

/** One class's range over the runs: worst to best as a bar, typical as a dot, on a 0 to 100 % axis. */
function SpreadChart({ classes, rows, label }: { classes: string[]; rows: { cls: string; spread: SplitSpread; pool: boolean }[]; label: string }) {
  const w = 240;
  const left = 34;
  const x = (v: number) => left + (v / 100) * (w - left - 8);
  const rowH = 16;
  const h = rows.length * rowH + 22;
  return (
    <svg role="img" aria-label={label} data-testid="split-chart" width="100%" viewBox={`0 0 ${w} ${h}`}>
      {[0, 50, 100].map((t) => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={2} y2={h - 16} stroke="#ccc" strokeWidth={0.5} />
          <text x={x(t)} y={h - 4} fontSize={8} textAnchor="middle" fill="#888">
            {t}%
          </text>
        </g>
      ))}
      {rows.map((r, i) => {
        const y = 8 + i * rowH;
        const c = classColor(r.cls, classes);
        const s = r.spread;
        return (
          <g key={`${r.cls}${r.pool ? "-pool" : ""}`} data-testid={`split-bar-${r.cls}${r.pool ? "-pool" : ""}`}>
            <text x={left - 4} y={y + 3} fontSize={8} textAnchor="end" fill="#555">
              {r.cls}
              {r.pool ? " ·" : ""}
            </text>
            {s.worst !== null && s.best !== null && s.typical !== null && (
              <>
                <line x1={x(s.worst)} x2={x(s.best)} y1={y} y2={y} stroke={c} strokeWidth={r.pool ? 3 : 6} strokeOpacity={r.pool ? 0.4 : 0.75} strokeLinecap="round" />
                <circle cx={x(s.typical)} cy={y} r={3} fill="#fff" stroke={c} strokeWidth={1.5} />
                <title>{`${r.cls}${r.pool ? " (other pictures)" : ""}: worst ${pct(s.worst)}, typical ${pct(s.typical)}, best ${pct(s.best)}`}</title>
              </>
            )}
          </g>
        );
      })}
    </svg>
  );
}

/** The gap (typical minus worst) of every round, one line per class. Needs two rounds to show a trend. */
function GapTrend({ history, classes }: { history: SplitRound[]; classes: string[] }) {
  const rounds = history.slice(-12);
  const values = rounds.flatMap((r) => classes.map((c) => r.classes[c]?.gap ?? 0));
  const top = Math.max(10, ...values);
  const w = 240;
  const h = 60;
  const x = (i: number) => 6 + (rounds.length === 1 ? 0 : (i / (rounds.length - 1)) * (w - 12));
  const y = (v: number) => h - 6 - (v / top) * (h - 12);
  return (
    <svg role="img" aria-label="Gap per round" data-testid="split-trend" width="100%" viewBox={`0 0 ${w} ${h}`}>
      {classes.map((c) => {
        const pts = rounds.map((r, i) => (r.classes[c]?.gap == null ? null : `${x(i)},${y(r.classes[c].gap as number)}`)).filter((p): p is string => p !== null);
        return pts.length ? <polyline key={c} points={pts.join(" ")} fill="none" stroke={classColor(c, classes)} strokeWidth={1.5} /> : null;
      })}
      <title>{`Gap between the typical and the worst run, per round (top of the chart = ${Math.round(top)} points)`}</title>
    </svg>
  );
}

/**
 * Split simulation of a step-2 Classifier. The downstream system trains on a random 90% of the exported pictures (here: the goldens) and
 * verifies on the rest; this repeats that cut many times and shows how much the result depends on the cut. Nothing here changes a label or
 * a golden by itself: the offered extras have a Make golden button, like the Start goldens.
 */
export default function SplitPanel({ camera, feature, classes, revision, onPromoted, onError }: Props) {
  const [state, setState] = useState<SplitState | null>(null);
  const [runs, setRuns] = useState<number | null>(null);
  const [usePool, setUsePool] = useState(true);
  const [offerMode, setOfferMode] = useState<"twins" | "gaps">("twins");
  const [jobId, setJobId] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [promoted, setPromoted] = useState<Set<string>>(new Set());
  const job = useJob<SplitResult | SplitUnavailable>(jobId);
  const running = jobId !== null && (job === null || job.status === "queued" || job.status === "running");

  const load = useCallback(() => {
    api
      .splitState(camera, feature)
      .then((s) => {
        setState(s);
        setRuns((r) => r ?? s.defaults.runs);
      })
      .catch((e: unknown) => onError(msg(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera, feature]);

  useEffect(() => {
    load();
  }, [load, revision]);

  // A finished job: a result is read back through the state (it was stored), a refusal is shown as it is.
  useEffect(() => {
    if (!job) return;
    if (job.status === "error") {
      onError(job.error ?? "The split simulation failed.");
      setJobId(null);
    } else if (job.status === "done") {
      const r = job.result;
      setNote(r && !r.available ? r.message : null);
      setJobId(null);
      if (r?.available) setPromoted(new Set());
      load();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.status]);

  const run = () => {
    if (!state) return;
    const n = Math.min(state.defaults.runs_max, Math.max(state.defaults.runs_min, Math.round(runs ?? state.defaults.runs)));
    setRuns(n);
    setNote(null);
    api.splitRun(camera, feature, n, usePool).then((j) => setJobId(j.id)).catch((e: unknown) => onError(msg(e)));
  };
  const forget = () =>
    api
      .splitClear(camera, feature)
      .then(() => {
        setNote(null);
        setPromoted(new Set());
        load();
      })
      .catch((e: unknown) => onError(msg(e)));
  const promote = (frame: string, cls: string) =>
    api
      .promote(camera, feature, frame, cls)
      .then((r) => {
        setPromoted((p) => new Set(p).add(frame));
        onPromoted(frame, cls, r.counts);
      })
      .catch((e: unknown) => onError(msg(e)));

  if (!state) return <div data-testid="split-panel" />;
  const result = state.result;
  const sim = result?.simulation;
  const stale = state.stale === true;
  const resultClasses = sim ? Object.keys(sim.classes) : [];
  const statRows = (pool: boolean) =>
    resultClasses.map((c) => ({ cls: c, spread: (pool ? sim!.classes[c].pool : sim!.classes[c].hidden) as SplitSpread, pool }));
  const missed = sim
    ? Object.entries(sim.pictures)
        .filter(([, p]) => p.missed > 0)
        .sort((a, b) => b[1].missed - a[1].missed || b[1].missed / b[1].hidden - a[1].missed / a[1].hidden || a[0].localeCompare(b[0]))
        .slice(0, 6)
    : [];
  const progress = job && job.status !== "done" ? job.progress : null;
  const share = progress && Number(progress.total) > 0 ? Number(progress.done) / Number(progress.total) : undefined;
  const hasPool = !!result && result.use_pool && sim!.pool > 0;

  return (
    <div data-testid="split-panel">
      {!state.ready && (
        <p role="status" data-testid="split-not-ready">
          {state.backbone === null
            ? "No ResNet is switched on in Configuration — the simulation works on its embedding."
            : "Mark goldens of at least two classes first: the goldens are the pictures that would be exported."}
        </p>
      )}
      {state.ready && (
        <p className="muted">
          Exported = the <strong>{state.exported}</strong> golden(s) ({Object.entries(state.goldens).map(([c, n]) => `${c} ${n}`).join(", ")}); {state.pool} other
          labeled picture(s).
        </p>
      )}
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <label>
          Runs{" "}
          <input
            type="number"
            aria-label="Runs"
            style={{ width: 64 }}
            min={state.defaults.runs_min}
            max={state.defaults.runs_max}
            value={runs ?? state.defaults.runs}
            disabled={running}
            onChange={(e) => setRuns(Number(e.target.value))}
          />
        </label>
        <label>
          <input type="checkbox" checked={usePool} disabled={running} onChange={(e) => setUsePool(e.target.checked)} /> Also test the other labeled pictures
        </label>
        <button onClick={run} disabled={!state.ready || running}>
          {running ? "Running…" : result ? "Run again" : "Run"}
        </button>
        {result && (
          <button onClick={forget} disabled={running} title="Forget the stored result and the rounds">
            Forget
          </button>
        )}
      </div>
      {running && (
        <p aria-live="polite" data-testid="split-progress">
          <progress value={share === undefined ? undefined : share} max={share === undefined ? undefined : 1} />{" "}
          {progress?.phase === "embedding" ? "Reading the embeddings…" : "Simulating…"}
        </p>
      )}
      {note && (
        <p role="status" data-testid="split-note">
          {note}
        </p>
      )}
      {stale && (
        <p role="note" data-testid="split-stale">
          The goldens, labels or muted pictures changed since this run — run again to update the numbers and the extras.
        </p>
      )}

      {result && sim && (
        <div data-testid="split-result" data-outdated={stale ? "true" : "false"}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 24, alignItems: "flex-start" }}>
          <div style={{ opacity: stale ? 0.45 : 1, flex: "1 1 340px", minWidth: 0, maxWidth: 520 }}>
            <table data-testid="split-table">
              <thead>
                <tr>
                  <th>Class</th>
                  <th>Goldens</th>
                  <th title="The 5th percentile of the runs">Worst</th>
                  <th>Typical</th>
                  <th>Best</th>
                  <th title="Typical minus worst: big = the set needs more pictures">Gap</th>
                </tr>
              </thead>
              <tbody>
                {resultClasses.map((c) => {
                  const v: SplitClassStats = sim.classes[c];
                  return (
                    <tr key={c} data-testid={`split-row-${c}`}>
                      <th style={{ color: classColor(c, classes) }}>{c}</th>
                      <td>{v.exported}</td>
                      {v.too_small ? (
                        <td colSpan={4} className="muted">
                          Fewer than {state.defaults.min_per_class} goldens — add pictures first.
                        </td>
                      ) : (
                        <>
                          <td>{pct(v.hidden.worst)}</td>
                          <td>{pct(v.hidden.typical)}</td>
                          <td>{pct(v.hidden.best)}</td>
                          <td>
                            <strong>{pct(v.hidden.gap)}</strong>
                          </td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <small className="muted">
              {sim.runs} runs, each hid {sim.hidden_per_run} of {sim.exported} goldens (about 10%) and tested them against the rest. Worst = the 5th
              percentile of the runs. Seed {sim.seed}.
            </small>
            <SpreadChart
              classes={classes}
              label="Spread of the accuracy over the runs"
              rows={[...statRows(false), ...(hasPool ? statRows(true) : [])].filter((r) => !sim.classes[r.cls].too_small || r.pool)}
            />
            <small className="muted">Bar = worst to best, dot = typical{hasPool ? "; thin bars (·) = the other labeled pictures, tested in every run" : ""}.</small>
            {hasPool && (
              <table data-testid="split-pool-table">
                <thead>
                  <tr>
                    <th>Other pictures</th>
                    <th>Worst</th>
                    <th>Typical</th>
                    <th>Best</th>
                    <th>Gap</th>
                  </tr>
                </thead>
                <tbody>
                  {resultClasses.map((c) => {
                    const v = sim.classes[c].pool;
                    return (
                      <tr key={c} data-testid={`split-pool-row-${c}`}>
                        <th style={{ color: classColor(c, classes) }}>{c}</th>
                        <td>{pct(v.worst)}</td>
                        <td>{pct(v.typical)}</td>
                        <td>{pct(v.best)}</td>
                        <td>{pct(v.gap)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {state.history.length > 0 && (
            <div data-testid="split-history" style={{ flex: "1 1 280px", minWidth: 0, maxWidth: 420 }}>
              <h4 style={{ margin: "8px 0 2px" }}>Rounds</h4>
              <table aria-label="Rounds">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Goldens</th>
                    {classes.map((c) => (
                      <th key={c} style={{ color: classColor(c, classes) }}>
                        {c} gap
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {state.history.slice(-8).map((r, i, all) => (
                    <tr key={r.at + r.signature} data-testid={`split-round-${i}`}>
                      <td>{state.history.length - all.length + i + 1}</td>
                      <td>{r.exported}</td>
                      {classes.map((c) => (
                        <td key={c} style={{ textAlign: "center" }}>
                          {r.classes[c]?.too_small ? "—" : pct(r.classes[c]?.gap ?? null)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {state.history.length > 1 && <GapTrend history={state.history} classes={classes} />}
            </div>
          )}
          </div>

          {(() => {
            const twins = result.extras.twins;
            const mode = twins === undefined ? "gaps" : offerMode; // a result stored before the twins existed has only the gap list
            const list = mode === "twins" ? (twins ?? []) : result.extras.offered;
            return (
              <div data-testid="split-extras" data-mode={mode}>
                <h4 style={{ margin: "12px 0 2px" }}>
                  Extras to consider ({list.length}){" "}
                  {twins !== undefined && (
                    <select aria-label="Kind of extras" value={offerMode} onChange={(e) => setOfferMode(e.target.value as "twins" | "gaps")} style={{ fontWeight: 400 }}>
                      <option value="twins">Twins of the goldens that were missed</option>
                      <option value="gaps">Fill the biggest gaps</option>
                    </select>
                  )}
                </h4>
                <p className="muted" style={{ margin: "0 0 4px" }}>
                  {mode === "twins"
                    ? "Each is the nearest labeled look-alike of a golden that was missed when hidden, so a hidden golden leaves a similar picture in the training part. The most-missed goldens come first. You decide."
                    : "About 11% more goldens, so that a random 90% still holds what you chose. Each fills the biggest gap left in its class. You decide."}
                </p>
                {list.length === 0 ? (
                  <p className="muted" data-testid="split-no-extras">
                    {mode === "twins" ? "No golden was missed when hidden, or no look-alike is left in its class." : "No labeled picture is left to offer."}
                  </p>
                ) : (
                  <table aria-label="Extras to consider">
                    <thead>
                      <tr>
                        <th>Picture</th>
                        <th>File</th>
                        {mode === "twins" && <th>Twin of</th>}
                        <th>Class</th>
                        <th>Check</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {list.map((e) => {
                        const cls = e.class ?? "";
                        const done = promoted.has(e.frame);
                        return (
                          <tr key={e.frame} data-testid={`split-extra-${e.frame}`}>
                            <td>
                              <img src={thumbUrl(camera, e.frame, feature)} alt={e.frame} style={{ height: 64, display: "block", borderRadius: 4 }} />
                            </td>
                            <td>
                              <code>{e.frame}</code>
                            </td>
                            {mode === "twins" && (
                              <td data-testid={`split-twin-of-${e.frame}`}>
                                {e.twin_of && <img src={thumbUrl(camera, e.twin_of, feature)} alt={`golden ${e.twin_of}`} style={{ height: 64, display: "block", borderRadius: 4 }} />}
                                <small className="muted">
                                  {e.twin_of} · missed {e.missed} of {e.hidden}
                                </small>
                              </td>
                            )}
                            <td style={{ color: classColor(cls, classes) }}>{cls}</td>
                            <td>{e.suspect ? <span role="note">⚠ the nearest labeled picture is of another class — check the label</span> : ""}</td>
                            <td>
                              <button onClick={() => promote(e.frame, cls)} disabled={done}>
                                {done ? "⭐ golden" : `⭐ Make golden (${cls})`}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            );
          })()}

          {missed.length > 0 && (
            <div data-testid="split-missed" style={{ opacity: stale ? 0.45 : 1 }}>
              <h4 style={{ margin: "12px 0 2px" }}>Goldens missed most often when hidden</h4>
              <table aria-label="Goldens missed most often">
                <thead>
                  <tr>
                    <th>Picture</th>
                    <th>File</th>
                    <th>Missed</th>
                  </tr>
                </thead>
                <tbody>
                  {missed.map(([frame, p]) => (
                    <tr key={frame} data-testid={`split-missed-${frame}`}>
                      <td>
                        <img src={thumbUrl(camera, frame, feature)} alt={frame} style={{ height: 64, display: "block", borderRadius: 4 }} />
                      </td>
                      <td>
                        <code>{frame}</code>
                      </td>
                      <td>
                        missed {p.missed} of {p.hidden}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
