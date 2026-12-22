import { useEffect, useState } from "react";
import { api, EmbedAheadState } from "./api";
import JobOverlay from "./JobOverlay";

const ACTIVE = ["queued", "running", "waiting"];

/** The state of the background embedding calculation of a camera. It is asked to run when the page opens (nothing is redone for pictures already done). */
export function useEmbedAhead(camera: string): EmbedAheadState | null {
  const [state, setState] = useState<EmbedAheadState | null>(null);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async (first: boolean) => {
      try {
        const now = first ? await api.embedAheadStart(camera) : await api.embedAheadStatus(camera);
        if (!alive) return;
        setState(now);
        if (ACTIVE.includes(now.state)) timer = setTimeout(() => void look(false), 1500);
      } catch {
        /* the calculation is a convenience: a failure to ask changes nothing the page needs */
      }
    };
    setState(null);
    void look(true);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [camera]);
  return state;
}

const boxName = (box: string) => (box.startsWith("dedup:") ? `Dedup ${box.slice(6)}` : box);

/**
 * Shows the embeddings being calculated in the background: a small bar with the count, which can be opened as the shared progress
 * overlay (and hidden again; the work goes on either way). Nothing shows when there is nothing to wait for.
 */
export default function EmbedAhead({ camera }: { camera: string }) {
  const st = useEmbedAhead(camera);
  const [overlay, setOverlay] = useState(false);
  useEffect(() => {
    if (st && !ACTIVE.includes(st.state)) setOverlay(false);
  }, [st]);
  if (!st) return null;
  if (st.state === "error") {
    return (
      <p role="alert" className="muted" data-testid="embed-ahead">
        The embeddings could not be calculated in the background: {st.error}
      </p>
    );
  }
  if (!ACTIVE.includes(st.state)) return null;
  const share = st.total > 0 ? Math.min(1, st.done / st.total) : null;
  const step = st.state === "waiting" ? "Paused for your own job. It continues right after it." : st.state === "queued" ? "Waiting for its turn" : `Embeddings of ${boxName(st.box) || "the pictures"}`;
  return (
    <div data-testid="embed-ahead" aria-live="polite" className="embed-ahead">
      <div>Embeddings are being calculated in the background.</div>
      <div>
        <progress value={share ?? undefined} max={share === null ? undefined : 1} aria-label="Embeddings calculated" />{" "}
        <span className="muted">{st.total > 0 ? `${st.done} / ${st.total}` : ""}</span>{" "}
        <button type="button" onClick={() => setOverlay(true)}>
          Show progress
        </button>
      </div>
      {overlay && (
        <JobOverlay
          title="Calculating embeddings"
          step={step}
          share={share}
          position={st.total > 0 ? `${st.done} of ${st.total}` : undefined}
          onHide={() => setOverlay(false)}
        />
      )}
    </div>
  );
}
