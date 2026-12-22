import { DragEvent, useEffect, useRef, useState } from "react";

/** The first picture file of a drop or a paste, or `null`. */
export function imageFileOf(data: DataTransfer | null): File | null {
  if (!data) return null;
  const file = Array.from(data.files ?? []).find((f) => f.type.startsWith("image/"));
  if (file) return file;
  const item = Array.from(data.items ?? []).find((i) => i.kind === "file" && i.type.startsWith("image/"));
  return item?.getAsFile() ?? null;
}

/**
 * The picture of a drop: a file, or (a picture dragged out of a web page carries only its address) the picture fetched from that
 * address. A page that does not allow that gives `null`; the person then saves the picture or copies it and pastes it.
 */
export async function imageOfDrop(data: DataTransfer | null): Promise<File | null> {
  const file = imageFileOf(data);
  if (file) return file;
  const url = (data?.getData("text/uri-list") || data?.getData("text/plain") || "").split("\n")[0]?.trim();
  if (!url || !/^(https?:|data:image\/)/i.test(url)) return null;
  try {
    const blob = await (await fetch(url)).blob();
    return blob.type.startsWith("image/") ? new File([blob], "dropped", { type: blob.type }) : null;
  } catch {
    return null;
  }
}

const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));

/** A picture pasted anywhere on the page (not into a text field) goes to `onImage`; `enabled` switches it off. */
export function useImagePaste(enabled: boolean, onImage: (file: File) => void): void {
  const last = useRef(onImage);
  last.current = onImage;
  useEffect(() => {
    if (!enabled) return;
    const paste = (e: ClipboardEvent) => {
      if (typing(e.target)) return;
      const file = imageFileOf(e.clipboardData);
      if (!file) return;
      e.preventDefault();
      last.current(file);
    };
    document.addEventListener("paste", paste);
    return () => document.removeEventListener("paste", paste);
  }, [enabled]);
}

const dataUrl = (thumb: string, kind: Kind) => `data:${kind === "collection" ? "image/png" : "image/jpeg"};base64,${thumb}`;
type Kind = "collection" | "dataset";

/**
 * A small picture the user sets, e.g. the thumbnail of a dataset. The small area shows the picture (or the placeholder); clicking it
 * opens a dialog where the picture comes from the disk ("Open from disk"), a drop of a file or picture from another app, or the
 * clipboard (Ctrl+V). The chosen picture is shown there, cut to its final shape, and nothing changes until the user accepts it.
 * A picture dropped straight on the small area opens the dialog with that picture already shown. `convert` makes the final picture
 * (base64 text) from the file; `thumb` is the current one ("" = none, the placeholder shows).
 */
export default function ThumbSlot({
  label,
  thumb,
  kind,
  placeholder,
  width,
  height,
  convert,
  onChange,
}: {
  label: string;
  thumb: string;
  kind: Kind;
  placeholder: string;
  width: number;
  height: number;
  convert: (file: File) => Promise<string>;
  onChange: (thumb: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  const [pending, setPending] = useState<string | null>(null); // the picture chosen in the dialog; "" = back to the placeholder
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const take = async (file: File | null) => {
    setOpen(true);
    if (!file) {
      setFail("That holds no picture I can take. Save the picture to a file and open that, or copy the picture itself and paste it.");
      return;
    }
    setBusy(true);
    setFail(null);
    try {
      setPending(await convert(file));
    } catch (e) {
      setFail(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    setOpen(false);
    setPending(null);
    setFail(null);
    setBusy(false);
    setOver(false);
  };
  const accept = () => {
    if (pending !== null) onChange(pending);
    close();
  };
  useImagePaste(open, (f) => void take(f));
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);

  const dropHere = async (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setOver(false);
    await take(await imageOfDrop(e.dataTransfer));
  };
  const accepts = (e: DragEvent) => {
    if (Array.from(e.dataTransfer?.types ?? []).some((t) => t === "Files" || t === "text/uri-list")) {
      e.preventDefault();
      setOver(true);
    }
  };
  const shown = pending !== null ? pending : thumb;
  const preview = shown ? dataUrl(shown, kind) : placeholder;
  const ratio = width / height;

  return (
    <>
      <button
        type="button"
        aria-label={`Thumbnail of ${label}`}
        title="Click to change the picture, or drop one here"
        onClick={() => setOpen(true)}
        onDragOver={accepts}
        onDragLeave={() => setOver(false)}
        onDrop={dropHere}
        style={{
          width,
          height,
          padding: 0,
          boxSizing: "border-box",
          cursor: "pointer",
          overflow: "hidden",
          borderRadius: 4,
          border: over ? "2px dashed #4da3ff" : "1px solid #555",
          background: "#222",
          opacity: thumb ? 1 : 0.75,
        }}
      >
        <img src={thumb ? dataUrl(thumb, kind) : placeholder} alt="" draggable={false} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
      </button>
      {open && (
        <div
          role="presentation"
          onMouseDown={(e) => e.target === e.currentTarget && close()}
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000 }}
        >
          <div role="dialog" aria-modal="true" aria-label={`Picture of ${label}`} style={{ background: "#1e1e1e", border: "1px solid #555", borderRadius: 8, padding: 16, width: 420, maxWidth: "92vw" }}>
            <h3 style={{ marginTop: 0 }}>Picture of {label}</h3>
            <div
              data-testid="thumb-drop"
              onDragOver={accepts}
              onDragLeave={() => setOver(false)}
              onDrop={dropHere}
              style={{ border: `2px dashed ${over ? "#4da3ff" : "#666"}`, borderRadius: 6, padding: 12, textAlign: "center" }}
            >
              <img
                src={preview}
                alt={pending !== null ? "Chosen picture" : "Current picture"}
                style={{ width: 200, maxWidth: "100%", aspectRatio: String(ratio), objectFit: "cover", display: "block", margin: "0 auto 8px" }}
              />
              <div className="muted">{busy ? "Reading the picture…" : pending !== null ? (pending ? "This is how it will look. Press Accept to use it." : "The placeholder will be used. Press Accept.") : thumb ? "Current picture." : "No picture yet (placeholder)."}</div>
              <p style={{ margin: "8px 0 0" }}>
                <button type="button" onClick={() => input.current?.click()}>
                  Open from disk…
                </button>
              </p>
              <p className="muted" style={{ margin: "8px 0 0" }}>
                or drop a picture here, or paste one with Ctrl+V
              </p>
            </div>
            {fail && (
              <div role="alert" style={{ color: "#ff8a80", marginTop: 8 }}>
                {fail}
              </div>
            )}
            <input
              ref={input}
              type="file"
              accept="image/*"
              hidden
              aria-label="Choose a picture file"
              onChange={(e) => {
                const f = e.target.files?.[0] ?? null;
                e.target.value = "";
                if (f) void take(f);
              }}
            />
            <div style={{ display: "flex", gap: 8, marginTop: 12, justifyContent: "space-between" }}>
              <button type="button" disabled={!shown && pending === null} onClick={() => setPending("")}>
                Use the placeholder
              </button>
              <span style={{ display: "flex", gap: 8 }}>
                <button type="button" onClick={close}>
                  Cancel
                </button>
                <button type="button" disabled={pending === null || busy} onClick={accept}>
                  Accept
                </button>
              </span>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
