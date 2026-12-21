import type { OverviewCamera } from "./api";

export type CameraSort = "name" | "name-desc" | "used" | "used-oldest" | "pictures";

export const SORTS: { value: CameraSort; label: string }[] = [
  { value: "name", label: "Name A–Z" },
  { value: "name-desc", label: "Name Z–A" },
  { value: "used", label: "Last used, newest first" },
  { value: "used-oldest", label: "Last used, oldest first" },
  { value: "pictures", label: "Most pictures" },
];

const byName = (a: OverviewCamera, b: OverviewCamera) => a.camera.localeCompare(b.camera, undefined, { numeric: true, sensitivity: "base" });
// A camera that was never used goes last in both date orders.
const used = (c: OverviewCamera) => c.last_used ?? null;

/** The cameras in the chosen order; ties (and cameras never used) fall back to the name. Does not change the list it is given. */
export function sortCameras(cams: OverviewCamera[], how: CameraSort): OverviewCamera[] {
  const out = [...cams];
  out.sort((a, b) => {
    if (how === "name") return byName(a, b);
    if (how === "name-desc") return byName(b, a);
    if (how === "pictures") return b.kpis.pictures - a.kpis.pictures || byName(a, b);
    const ua = used(a);
    const ub = used(b);
    if (ua === null || ub === null) return ua === ub ? byName(a, b) : ua === null ? 1 : -1;
    return (how === "used" ? ub - ua : ua - ub) || byName(a, b);
  });
  return out;
}

const KEY = "overview-sort";
export const storedSort = (): CameraSort => {
  try {
    const v = localStorage.getItem(KEY);
    if (SORTS.some((s) => s.value === v)) return v as CameraSort;
  } catch { /* not remembered */ }
  return "name";
};
export const rememberSort = (how: CameraSort) => {
  try { localStorage.setItem(KEY, how); } catch { /* not remembered */ }
};
