import FileName from "../FileName";
import { sampleLabel } from "../samples";
import { CardData, frameImageUrl, pictureVersionParam } from "../api";
import { methodTag } from "../methodTags";
import { classColor, clusterColor } from "./colors";
import { cursorFor, DELETE_MODE, deleteStrokeActs, isClearKey, labelPainter, markPainted, MUTE_MODE, muteStrokeActs, setDeleteStroke, setMuteStroke } from "./paint";
import { useGridCard } from "./useGridCard";
import { zoneDistanceText, zoneOffsetText } from "../zoneText";

interface Props {
  camera: string;
  feature: string;
  /** The feature whose cutout the picture shows, when it is not the one labels go to (a Dedup box fed by a detector target). */
  pictureFeature?: string;
  classes: string[];
  /** False in a Dedup box: the card only shows the class (its colour) and deletes; no label or golden buttons or keys. */
  labeling?: boolean;
  /** The golden star and key. Default: as `labeling`. A step-2 Classifier has goldens without labeling; a step-1 one has labeling without goldens. */
  goldens?: boolean;
  /** The camera-wide delete button and key (default on; a step-2 Classifier mutes instead). */
  deleting?: boolean;
  /** Where a mute holds, for the button's title. */
  muteScope?: string;
  methods: string[];
  card: CardData;
  busy: boolean;
  onLabel: (cls: string | null) => void;
  onGolden: (on: boolean) => void;
  onDelete: () => void;
  /** The M key on the card: mutes it, or takes the mute away again (Dedup grid only). */
  onMute?: () => void;
  onRestore: () => void;
  /** False when a deleted card cannot be restored from this grid (the button is then disabled and says where to restore it). */
  canRestore?: boolean;
  /** Dedup cluster browser only: marks the card the representative of its cluster. */
  isRep?: boolean;
  onSetRep?: () => void;
  /** Clicking the picture opens the full image: in the viewer when onOpen is given, else in a new tab. */
  fullSize?: boolean;
  onOpen?: () => void;
  /** Small neutral badge under the file name, e.g. an outlier score. */
  caption?: string;
  /** A line under the file name where a page has its own text (Ingest: when it came in), instead of a badge. */
  line?: React.ReactNode;
  /** The hover texts of the delete and restore buttons, for a page where the delete mark means something else than the camera-wide delete. */
  deleteHint?: string;
  restoreHint?: string;
  /** Classify only: open "Find similar" with this (labeled) frame as the seed. */
  onSimilar?: () => void;
  /** The picture the card shows instead of the feature's cut-out (the measuring pages show the whole picture). */
  thumb?: (frame: string) => string;
  /** A coloured edge for the card (a pass / fail verdict), unless it is outside or muted. */
  edgeColor?: string;
  /** More buttons after the label buttons, e.g. "Use as nominal". */
  extra?: React.ReactNode;
}

export function thumbUrl(camera: string, frame: string, feature: string) {
  return (
    `/api/cameras/${encodeURIComponent(camera)}/frames/${encodeURIComponent(frame)}/thumb` +
    `?feature=${encodeURIComponent(feature)}${pictureVersionParam(camera, feature)}`
  );
}

const badge = (bg: string): React.CSSProperties => ({
  background: bg,
  color: "#fff",
  padding: "1px 5px",
  borderRadius: 3,
  fontSize: 11,
});

/**
 * Keyboard shortcuts act on the hovered card: 1-9 pick the class in that position (again to
 * remove it), 0 or X clears, the key left of 1 (``Backquote``, whatever it prints) toggles golden, and
 * Delete soft-deletes the frame, M (Dedup grid) mutes it or takes the mute away. Held while the mouse moves over cards, the same keys sweep (see `paint.ts`).
 */
export const MAX_SHORTCUT_CLASSES = 9;

export default function Card({ camera, feature, pictureFeature, classes, labeling = true, goldens = labeling, deleting = true, muteScope = "this Dedup box", methods, card, busy, onLabel, onGolden, onDelete, onMute, onRestore, canRestore = true, isRep, onSetRep, fullSize, onOpen, caption, line, deleteHint, restoreHint, onSimilar, thumb, edgeColor, extra }: Props) {
  const { frame, label, golden, deleted, bars, leanings, cluster, edge, measure } = card;
  // Search results only: a picture outside this ROI's scope gets a red frame and cannot be labeled here until its
  // product fits (open it to change the product); a muted one gets a dark grey dashed frame.
  const outside = !!card.outside;
  // Step 2 (goldens, no labeling): the card's border has the colour of the class assigned in step 1, to compare with the methods' leaning badges.
  const assigned = !labeling && goldens && label !== null ? label : null;
  const muted = !!card.muted;
  const frameHint = outside
    ? card.product
      ? `In product ${card.product}, so outside this ROI. Open the picture to change its product.`
      : "No product yet, so outside this ROI. Open the picture to set its product."
    : muted
      ? "Muted for this ROI, so hidden from its grid. Open the picture to unmute it."
      : undefined;

  // The shared grid-card behaviour (`useGridCard`): number keys act on the card under the mouse, and holding one while moving
  // the mouse paints the cards. The page-specific part is only what a key does to a labeling card.
  const { props } = useGridCard(labelPainter, frame, {
    onKey: (e) => {
      if (onMute && (e.key === "m" || e.key === "M") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (busy || deleted || e.repeat) return true;
        markPainted(frame); // the card the key went down on is handled, and its new state is what the stroke does
        setMuteStroke(!muted);
        onMute();
        return true;
      }
      const isGoldenKey = e.code === "Backquote";
      const isDeleteKey = e.key === "Delete";
      const clear = isClearKey(e);
      if (!isGoldenKey && !isDeleteKey && !clear && !/^[0-9]$/.test(e.key)) return false;
      if (isDeleteKey && deleted) {
        // Delete on a deleted card takes the deletion away again (like M), and the stroke then restores deleted cards only.
        if (busy || !canRestore) return false;
        markPainted(frame);
        setDeleteStroke(false);
        onRestore();
        return true;
      }
      if (busy || deleted || (outside && !isDeleteKey)) return false;
      if (!isGoldenKey) markPainted(frame);
      if (isDeleteKey) {
        if (!deleting) return false;
        setDeleteStroke(true);
        onDelete();
        return true;
      }
      if (isGoldenKey ? !goldens : !labeling) return false;
      if (isGoldenKey) {
        if (label === null) return false; // a golden is always a labeled frame
        onGolden(!golden);
        return true;
      }
      if (clear) {
        if (label !== null) onLabel(null);
        return true;
      }
      const n = Number(e.key);
      if (n === 0) {
        if (label !== null) onLabel(null);
      } else {
        const cls = classes[n - 1];
        if (cls === undefined || n > MAX_SHORTCUT_CLASSES) return false;
        onLabel(label === cls ? null : cls);
      }
      return true;
    },
    // Painting: a class key labels unlabeled cards, 0 / X clear labeled non-golden ones, Delete deletes unlabeled non-golden
    // ones (a labeled picture is deleted by a single press only); a picture outside the ROI keeps its labels, so it is never swept.
    paint: (mode) => {
      if (mode === DELETE_MODE) {
        // The first card decides the stroke: it deletes normal cards (never labeled, golden or outside ones) or restores deleted ones.
        if (busy || !deleteStrokeActs(deleted)) return false;
        if (deleted) {
          if (!canRestore) return false;
          onRestore();
          return true;
        }
        if (!deleting || golden || outside || label !== null) return false;
        onDelete();
        return true;
      }
      if (busy || deleted || golden || outside) return false;
      if (mode === MUTE_MODE) {
        if (!onMute || !muteStrokeActs(muted)) return false;
        onMute();
        return true;
      }
      if (!labeling && mode !== DELETE_MODE) return false;
      const n = Number(mode);
      if (n >= 1 && (n > MAX_SHORTCUT_CLASSES || classes[n - 1] === undefined)) return false;
      if (n === 0 ? label === null : label !== null) return false;
      onLabel(n === 0 ? null : classes[n - 1]);
      return true;
    },
    cursorOf: (mode) => (mode === MUTE_MODE ? (onMute ? cursorFor(mode, classes) : null) : !labeling && mode !== DELETE_MODE ? null : cursorFor(mode, classes)), // no colour cursor where nothing is labeled, no mute cursor where nothing mutes
  });

  return (
    <li
      data-testid={`card-${frame}`}
      {...props}
      title={frameHint}
      style={{
        border: outside ? "2px solid #c62828" : muted ? "2px dashed #555" : assigned ? `3px solid ${classColor(assigned, classes)}` : edgeColor ? `2px solid ${edgeColor}` : "1px solid #ccc",
        borderRadius: 8,
        padding: outside || muted ? 5 : assigned ? 4 : edgeColor ? 5 : 6,
        listStyle: "none",
        position: "relative",
        opacity: muted && !deleted ? 0.5 : 1, // a muted card is faded as a whole (border and buttons too); a deleted one has the line instead
      }}
    >
      {deleted && (
        // A deleted card stays in place with one diagonal line across it (Restore is on the card); a muted one is faded as a whole instead.
        <svg data-testid={`deleted-line-${frame}`} aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", zIndex: 1 }}>
          <line x1="0" y1="0" x2="100" y2="100" stroke="#d32f2f" strokeWidth="3" vectorEffect="non-scaling-stroke" />
        </svg>
      )}
      {(() => {
        const img = (
          <img
            src={thumb ? thumb(frame) : thumbUrl(camera, frame, pictureFeature ?? feature)}
            alt={sampleLabel(frame)}
            loading="lazy"
            style={{ width: "100%", display: "block", borderRadius: 4 }}
          />
        );
        return fullSize ? (
          <a
            href={frameImageUrl(camera, frame)}
            target="_blank"
            rel="noreferrer"
            title="Open the full image"
            onClick={(e) => {
              // A plain click opens the viewer; ctrl/middle click still opens a tab.
              if (onOpen && e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
                e.preventDefault();
                onOpen();
              }
            }}
          >
            {img}
          </a>
        ) : (
          img
        );
      })()}

      {golden ? (
        <div style={{ margin: "2px 0 6px", fontSize: 11 }}>
          <span style={badge(classColor(golden, classes))}>⭐ {golden}</span>
          <span style={{ opacity: 0.6 }}> reference — not scored</span>
        </div>
      ) : (
        Object.keys(leanings).length > 0 && (
          <div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 4, margin: "2px 0" }}>
              {methods.map((m) => {
                const l = leanings[m];
                const tag = methodTag(m);
                // The tag says which method it is; the colour is the class it leans to (see the bars below).
                return l ? (
                  <span key={m} data-testid={`flag-${m}`} title={`${tag} leans ${l}`} aria-label={`${tag} leans ${l}`} style={badge(classColor(l, classes))}>
                    {tag}
                  </span>
                ) : (
                  <span key={m} data-testid={`flag-${m}`} title={`${tag}: no leaning yet`} aria-label={`${tag}: no leaning yet`} style={{ ...badge("#777"), opacity: 0.45 }}>
                    {tag}
                  </span>
                );
              })}
            </div>
            {bars && (
              <div>
                {bars.rows.map((r) => (
                  <div key={r.cls} style={{ display: "flex", alignItems: "center", gap: 6, margin: "2px 0" }}>
                    <span
                      title={r.cls}
                      style={{
                        width: 40,
                        flex: "none",
                        fontSize: 10,
                        opacity: r.dist === null ? 0.35 : r.leader ? 1 : 0.45,
                        fontWeight: r.leader ? 600 : 400,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {r.cls}
                    </span>
                    <span style={{ flex: 1, height: 7, borderRadius: 4, background: "rgba(128,128,128,.22)", overflow: "hidden" }}>
                      <span
                        data-testid={`bar-${r.cls}`}
                        style={{
                          display: "block",
                          height: "100%",
                          width: `${r.dist === null ? 0 : Math.max(r.rel * 100, 2)}%`,
                          background: classColor(r.cls, classes),
                          opacity: r.leader ? 1 : 0.45,
                        }}
                      />
                    </span>
                  </div>
                ))}
                <div style={{ fontSize: 10, opacity: 0.6, marginTop: 3 }}>
                  {bars.close_call ? "⚠ close call · " : ""}nov {bars.novelty.toFixed(3)}
                  {bars.margin !== null ? ` · margin ${bars.margin.toFixed(3)}` : ""}
                </div>
              </div>
            )}
          </div>
        )
      )}

      <div style={{ fontSize: 12, minWidth: 0 }}><FileName name={frame} /></div>

      {line && <div style={{ margin: "2px 0", fontSize: 13, minWidth: 0 }}>{line}</div>}

      {edge && (
        <div style={{ margin: "2px 0 4px", fontSize: 10 }} data-testid="edge-badge">
          <span
            title="Edge-angle rule: the measured angle (counter-clockwise on screen) and which side is brighter. A separate rule-based opinion, not blended with the scores."
            style={badge(edge.verdict === "pass" ? "#1a7f37" : edge.verdict === "fail" ? "#c62828" : "#777")}
          >
            ∠ {edge.angle === null ? "no edge" : `${edge.angle.toFixed(1)}° ${edge.polarity}`}
            {edge.verdict ? ` · ${edge.verdict}` : ""}
          </span>
        </div>
      )}

      {measure?.map((m, i) => (
        <div key={i} style={{ margin: "2px 0 4px", fontSize: 10 }} data-testid="measure-badge">
          <span
            title="Measurement from the chain (detector, Calculate, Evaluation). A rule-based opinion, not blended with the scores."
            style={badge(m.verdict === "pass" ? "#1a7f37" : m.verdict === "fail" ? "#c62828" : "#777")}
          >
            {m.mode === "zone"
              ? zoneOffsetText(m.point)
              : (m.value === null ? "not measured" : `${m.value.toFixed(1)}${m.unit ? ` ${m.unit}` : ""}`)}{edgeColor ? "" : ` · ${m.verdict}`/* a pass / fail edge already says it (value grids); the Classify page has no such edge */}
          </span>
          {m.mode === "zone" && m.relative && m.value !== null && (
            <div style={{ marginTop: 2 }} data-testid="measure-distance">
              <span style={badge("#555")} title="How far B lies from the nominal (the centre of the zone)">{zoneDistanceText(m.value)}</span>
            </div>
          )}
        </div>
      ))}

      {caption && (
        <div style={{ margin: "2px 0 4px", fontSize: 10 }}>
          <span style={badge("#555")}>{caption}</span>
        </div>
      )}

      {card.box && (
        <div style={{ margin: "2px 0 4px", fontSize: 10 }} data-testid="card-box">
          <span style={badge("#2b6a4a")} title="The size in pixels of the rectangle this picture is cut to (a Box). The corner numbers are in the step-2 Export.">
            ▭ {card.box[2] - card.box[0]}×{card.box[3] - card.box[1]}
          </span>
        </div>
      )}

      {cluster && (
        <div style={{ margin: "2px 0 4px", fontSize: 10 }}>
          <span style={badge(clusterColor(cluster.id))}>
            {cluster.id < 0 ? "unique" : `cluster ${cluster.id}${cluster.is_rep ? " · rep" : ""}`}
          </span>
        </div>
      )}

      <div className="card-actions">
        {labeling && classes.map((c, i) => (
          <button
            key={c}
            disabled={busy || outside || deleted}
            aria-pressed={label === c}
            title={
              (outside ? "Outside this ROI: set the picture's product first (open it). " : "") +
              (label === c ? "Click to remove the label. " : "") +
              (i < MAX_SHORTCUT_CLASSES ? `Shortcut: hover the card and press ${i + 1} (X or 0 clears). Hold the key and move the mouse over cards to paint it on unlabeled ones.` : "")
            }
            onClick={() => onLabel(label === c ? null : c)}
            style={label === c ? { background: classColor(c, classes), color: "#fff" } : undefined}
          >
            {c}
          </button>
        ))}
        {extra}
        {goldens && <button
          aria-label={golden ? "Remove golden" : "Make golden"}
          disabled={busy || label === null || outside || deleted}
          title={
            label === null
              ? "Label the frame first, then star it to make it a golden reference for that class. Shortcut: the key left of 1."
              : golden
                ? `Currently a ⭐${golden} reference — click to remove.`
                : `Mark as a golden reference for ${label}.`
          }
          onClick={() => onGolden(!golden)}
        >
          {golden ? "⭐" : "☆"}
        </button>}
        {onSetRep && (
          <button
            aria-label={isRep ? "Representative of this cluster" : "Make representative"}
            aria-pressed={!!isRep}
            disabled={busy || isRep}
            title={isRep ? "This frame stays visible in Classify; the rest of the cluster is muted on Apply." : "Keep this frame as the cluster's representative."}
            onClick={onSetRep}
            style={isRep ? { background: "#111", color: "#fff" } : undefined}
          >
            {isRep ? "◉ rep" : "○ rep"}
          </button>
        )}
        {onSimilar && (
          <button
            aria-label="Find similar"
            disabled={busy || label === null}
            title={label === null ? "Label this frame first: its label is what gets applied to the matches." : "Find unlabeled frames that look like this one and label them as a batch."}
            onClick={onSimilar}
          >
            🔍≈
          </button>
        )}
        {onMute && (
          <button
            aria-label={muted ? "Unmute frame" : "Mute frame"}
            disabled={busy || deleted}
            title={muted ? `Muted in ${muteScope}. Take the mute away (shortcut: hover and press M).` : `Mute in ${muteScope}: the picture goes on no further from here (shortcut: hover and press M). The file stays on disk.`}
            onClick={onMute}
          >
            {muted ? "↺" : "🔇"}
          </button>
        )}
        {(deleting || deleted) && <button
          aria-label={deleted ? "Restore frame" : "Delete frame"}
          disabled={busy || (deleted && !canRestore)}
          title={
            deleted
              ? restoreHint ?? (canRestore
                ? "Restore this frame — it comes back into view across every ROI on this camera."
                : "Deleted. Restore it in Classify, under Show: Deleted.")
              : deleteHint ?? "Soft-delete (camera-wide; shortcut: hover and press Delete, or hold Delete and move over unlabeled cards). The file stays on disk; Show: Deleted lists it again."
          }
          onClick={deleted ? onRestore : onDelete}
        >
          {deleted ? "↺" : "🗑"}
        </button>}
      </div>
    </li>
  );
}
