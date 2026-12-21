import { afterEach, describe, expect, it } from "vitest";
import type { OverviewCamera } from "./api";
import { rememberSort, sortCameras, storedSort } from "./overviewSort";

const cam = (camera: string, last_used: number | null, pictures = 1): OverviewCamera => ({
  camera,
  frame_count: pictures,
  picture_frame: null,
  products: [],
  classify_feature: null,
  last_used,
  kpis: { pictures, labeled: 0, goldens: 0, versions: 0, rois: 0 },
});
const names = (l: OverviewCamera[]) => l.map((c) => c.camera);
const LIST = [cam("cam10", 100, 5), cam("cam2", 300, 9), cam("camA", null, 1), cam("camB", 200, 9)];

afterEach(() => localStorage.clear());

describe("sortCameras", () => {
  it("sorts by name, numbers by value", () => {
    expect(names(sortCameras(LIST, "name"))).toEqual(["cam2", "cam10", "camA", "camB"]);
    expect(names(sortCameras(LIST, "name-desc"))).toEqual(["camB", "camA", "cam10", "cam2"]);
  });
  it("sorts by last used, a never used camera last in both directions", () => {
    expect(names(sortCameras(LIST, "used"))).toEqual(["cam2", "camB", "cam10", "camA"]);
    expect(names(sortCameras(LIST, "used-oldest"))).toEqual(["cam10", "camB", "cam2", "camA"]);
  });
  it("sorts by pictures, ties by name", () => {
    expect(names(sortCameras(LIST, "pictures"))).toEqual(["cam2", "camB", "cam10", "camA"]);
  });
  it("leaves the given list alone", () => {
    const copy = [...LIST];
    sortCameras(LIST, "used");
    expect(LIST).toEqual(copy);
  });
});

describe("remembered sort", () => {
  it("starts with the name and keeps the choice", () => {
    expect(storedSort()).toBe("name");
    rememberSort("used");
    expect(storedSort()).toBe("used");
  });
  it("ignores a stored value it does not know", () => {
    localStorage.setItem("overview-sort", "nonsense");
    expect(storedSort()).toBe("name");
  });
});
