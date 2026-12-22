import { DragEvent, ReactNode, useEffect, useState } from "react";

const carriesFiles = (e: { dataTransfer: DataTransfer | null }) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

/**
 * While a page that takes dropped files is open, a file dropped anywhere else must not make the browser open it (25 pictures
 * would open 25 tabs). Call it once on such a page; `FileDrop` is the place where the drop is taken.
 */
export function useKeepDroppedFilesOnPage(): void {
  useEffect(() => {
    const stop = (e: Event) => {
      if (carriesFiles(e as unknown as { dataTransfer: DataTransfer | null })) e.preventDefault();
    };
    window.addEventListener("dragover", stop);
    window.addEventListener("drop", stop);
    return () => {
      window.removeEventListener("dragover", stop);
      window.removeEventListener("drop", stop);
    };
  }, []);
}

/** The files of a drop that have one of the extensions of ``accept`` (".jpg,.png"), all of them, in the order dropped. */
export function acceptedFiles(files: File[], accept: string): File[] {
  const ok = accept.toLowerCase().split(",").map((x) => x.trim()).filter(Boolean);
  return files.filter((f) => ok.length === 0 || ok.some((x) => f.name.toLowerCase().endsWith(x)));
}

/**
 * A box that takes files dropped on it, any number, anywhere on the box (not only on a file input). It lights up while files
 * are over it. ``onFiles`` gets the dropped files that have an accepted extension; ``onRejected`` how many had not.
 */
export default function FileDrop({
  accept,
  disabled = false,
  onFiles,
  onRejected,
  className = "",
  children,
}: {
  accept: string;
  disabled?: boolean;
  onFiles: (files: File[]) => void;
  onRejected?: (count: number) => void;
  className?: string;
  children: ReactNode;
}) {
  const [over, setOver] = useState(false);
  const allow = (e: DragEvent) => {
    if (disabled || !carriesFiles(e)) return false;
    e.preventDefault();
    return true;
  };
  return (
    <div
      className={`${className}${over ? " file-drop-over" : ""}`}
      data-testid="file-drop"
      onDragEnter={(e) => allow(e) && setOver(true)}
      onDragOver={(e) => allow(e) && setOver(true)}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        setOver(false);
        if (!allow(e)) return;
        const all = Array.from(e.dataTransfer.files);
        const kept = acceptedFiles(all, accept);
        if (all.length > kept.length) onRejected?.(all.length - kept.length);
        if (kept.length > 0) onFiles(kept);
      }}
    >
      {children}
    </div>
  );
}
