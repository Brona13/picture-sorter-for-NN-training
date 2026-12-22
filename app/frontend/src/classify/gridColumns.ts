import { useEffect, useState } from "react";

/**
 * How many columns a picture grid has on a big screen. Up to a normal window (below 1600 px) a grid has the columns of its
 * own setting, as it always had. On a wide window (1600 px and more) and a very wide one (2200 px and more) the choice is
 * **Auto** (as many columns as the room allows) or a number, and it is remembered for that size of window separately: shrink
 * the window and the grid goes back to its own setting, widen it and the choice made at that width is back.
 */
export type WidthClass = "narrow" | "normal" | "wide" | "xwide";
export type ColumnChoice = "auto" | number;

export const widthClass = (width: number): WidthClass => (width < 1100 ? "narrow" : width < 1600 ? "normal" : width < 2200 ? "wide" : "xwide");
export const isRoomy = (c: WidthClass) => c === "wide" || c === "xwide";

/** The column counts offered on a wide window, next to Auto. */
export const WIDE_COLS = [4, 5, 6, 8, 10, 12, 14, 16];

const CARD_MIN = 230; // px: the narrowest card that is still comfortable to look at
const GAP = 8;

/** The columns that fit in `width` px, between 2 and 16. */
export const autoColumns = (width: number): number => Math.max(2, Math.min(16, Math.floor((width + GAP) / (CARD_MIN + GAP))));

const KEY = "grid-columns";
export type ColumnMemory = Partial<Record<WidthClass, ColumnChoice>>;

export function readColumnMemory(): ColumnMemory {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>;
    const out: ColumnMemory = {};
    for (const c of ["wide", "xwide"] as const) {
      const v = raw[c];
      if (v === "auto" || (typeof v === "number" && WIDE_COLS.includes(v))) out[c] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function rememberColumns(c: WidthClass, choice: ColumnChoice): ColumnMemory {
  const next = { ...readColumnMemory(), [c]: choice };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* not remembered */
  }
  return next;
}

/** The class of the window now, kept up to date while it is resized. */
export function useWidthClass(): WidthClass {
  const [c, setC] = useState<WidthClass>(() => widthClass(window.innerWidth));
  useEffect(() => {
    const on = () => setC(widthClass(window.innerWidth));
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return c;
}
