import { api } from "./api";
import type { LineNote } from "./chain/lineEffects";

/** What the confirmation says when pictures are erased from disk. One text for every Ingest place that does it. */
export const FOR_GOOD = [
  "Erased for good from this camera's folder, with their labels, goldens and mutes.",
  "Your original folder is not touched.",
  "This cannot be undone.",
];
/** What it says when they are only taken out of the project. */
export const KEPT = "Files, labels and goldens stay; Bring back undoes it.";

/** The confirmation for taking `count` pictures out: of the project only, or from disk too. */
export function eraseNote(count: number, disk: boolean): LineNote {
  return disk
    ? { title: `Delete ${count} picture file(s) from disk?`, lines: FOR_GOOD }
    : { title: `Remove ${count} picture(s)?`, lines: ["Every module stops seeing them, the bin included.", KEPT] };
}

/** Why these pictures cannot be erased from disk (in a frozen version or a model build), or null when they can. Nothing is changed. */
export async function blockedMessage(camera: string, frames: string[]): Promise<string | null> {
  const c = await api.ingestDeleteFiles(camera, frames, true);
  return c.blocked > 0
    ? `${c.blocked} of these picture(s) are in a frozen version or a model build (for example ${c.examples.join(", ")}), so nothing can be deleted. Delete those versions first, or pick other pictures.`
    : null;
}

/** Take the pictures out of the project, or erase them from disk too. Returns what to tell the user; throws when a file could not be deleted. */
export async function erase(camera: string, frames: string[], disk: boolean): Promise<string> {
  if (disk) {
    const r = await api.ingestDeleteFiles(camera, frames);
    if (r.failed && r.failed.length > 0) throw new Error(`Could not delete ${r.failed.length} file(s): ${r.failed.slice(0, 3).join("; ")}`);
    return `Deleted ${r.deleted ?? 0} picture file(s) from disk.`;
  }
  const r = await api.ingestRemove(camera, frames);
  return `Removed ${r.removed} picture(s).`;
}
