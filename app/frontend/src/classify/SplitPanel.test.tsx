import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import SplitPanel from "./SplitPanel";

let calls: { url: string; method: string; body?: any }[];
let state: any;
let jobReply: any;

const spread = (worst: number, typical: number, best: number) => ({ runs: 50, worst, typical, best, gap: typical - worst });
const empty = { runs: 0, worst: null, typical: null, best: null, gap: null };
const result = (over: any = {}) => ({
  available: true,
  signature: "sig1",
  at: "2026-12-19T10:00:00+00:00",
  backbone: "resnet50",
  use_pool: true,
  simulation: {
    runs: 50, seed: 0, hidden_per_run: 2, exported: 14, dropped: 0, pool: 16,
    classes: {
      NG: { exported: 6, too_small: false, hidden: spread(33.3, 100, 100), pool: spread(80, 90, 95) },
      OK: { exported: 8, too_small: false, hidden: spread(100, 100, 100), pool: spread(95, 97, 100) },
    },
    pictures: { "ng1.png": { hidden: 5, missed: 3, nearest: 1, trained: 45 }, "ok1.png": { hidden: 6, missed: 0, nearest: 4, trained: 44 } },
    ...over.simulation,
  },
  extras: {
    count: 2,
    offered: [
      { frame: "x1.png", rank: 1, gap: 0.3, suspect: false, class: "NG" },
      { frame: "x2.png", rank: 1, gap: 0.2, suspect: true, class: "OK" },
    ],
    ranked: {},
  },
  ...over.top,
});
const round = (exported: number, ngGap: number | null, tooSmall = false) => ({
  at: `2026-12-19T10:0${exported % 10}:00+00:00`, signature: `s${exported}`, exported, runs: 50, seed: 0, use_pool: true,
  classes: {
    NG: { exported: 6, too_small: tooSmall, worst: 50, typical: 50 + (ngGap ?? 0), gap: ngGap, pool_typical: 90, pool_gap: 10 },
    OK: { exported: 8, too_small: false, worst: 100, typical: 100, gap: 0, pool_typical: 97, pool_gap: 2 },
  },
});
const base = () => ({
  backbone: "resnet50", ready: true, exported: 14, goldens: { OK: 8, NG: 6 }, pool: 16,
  defaults: { runs: 50, runs_min: 5, runs_max: 500, seed: 0, min_per_class: 5, extras_share: 0.111 },
  result: null, stale: null, history: [],
});

beforeEach(() => {
  calls = [];
  state = base();
  jobReply = { id: "j1", kind: "split_simulation", camera: "camA", feature: "seal", status: "done", progress: {}, result: result(), error: null };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(init.body as string) : undefined });
    if (url.includes("/classify/split") && method === "GET") return new Response(JSON.stringify(state));
    if (url.includes("/classify/split") && method === "POST") {
      // a finished run is stored: the next read of the state has it
      if (jobReply.result?.available) state = { ...state, result: jobReply.result, stale: false, history: [...state.history, round(14, 20)] };
      return new Response(JSON.stringify({ ...jobReply, status: "queued", result: null }), { status: 202 });
    }
    if (url.includes("/classify/split") && method === "DELETE") {
      state = { ...state, result: null, stale: null, history: [] };
      return new Response(JSON.stringify({ cleared: true }));
    }
    if (url.includes("/jobs/j1")) return new Response(JSON.stringify(jobReply));
    if (url.includes("/classify/promote")) return new Response(JSON.stringify({ card: {}, counts: { OK: 9, NG: 7 } }));
    return new Response("{}", { status: 404 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const mount = (revision = 0) => {
  const onPromoted = vi.fn();
  const onError = vi.fn();
  const view = render(<SplitPanel camera="camA" feature="seal" classes={["OK", "NG"]} revision={revision} onPromoted={onPromoted} onError={onError} />);
  return { onPromoted, onError, view };
};
const posts = () => calls.filter((c) => c.url.includes("/classify/split") && c.method === "POST");

test("without a ResNet it says so and cannot run", async () => {
  state = { ...base(), backbone: null, ready: false };
  mount();
  expect((await screen.findByTestId("split-not-ready")).textContent).toContain("No ResNet");
  expect((screen.getByRole("button", { name: "Run" }) as HTMLButtonElement).disabled).toBe(true);
});

test("without goldens of two classes it asks for them", async () => {
  state = { ...base(), ready: false, goldens: { OK: 3 } };
  mount();
  expect((await screen.findByTestId("split-not-ready")).textContent).toContain("goldens of at least two classes");
});

test("a run sends the settings, shows the table with worst, typical, best and gap, and nothing is promoted by itself", async () => {
  mount();
  await screen.findByText(/golden\(s\)/);
  expect(screen.getByText(/NG 6/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Run" }));
  await screen.findByTestId("split-result");
  expect(posts()).toHaveLength(1);
  expect(posts()[0].body).toEqual({ feature: "seal", runs: 50, use_pool: true });
  const ng = screen.getByTestId("split-row-NG").textContent!;
  expect(ng).toContain("33.3%");
  expect(ng).toContain("100%");
  expect(ng).toContain("66.7%"); // the gap
  expect(screen.getByTestId("split-pool-row-NG").textContent).toContain("90%");
  expect(screen.getByText(/2 of 14 goldens/)).toBeTruthy();
  expect(screen.getByTestId("split-chart")).toBeTruthy();
  expect(calls.filter((c) => c.url.includes("/classify/promote"))).toHaveLength(0);
});

test("the number of runs is kept within the limits and the pool can be switched off", async () => {
  mount();
  await screen.findByText(/golden\(s\)/);
  fireEvent.change(screen.getByLabelText("Runs"), { target: { value: "9999" } });
  fireEvent.click(screen.getByLabelText(/Also test the other labeled pictures/));
  fireEvent.click(screen.getByRole("button", { name: "Run" }));
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect(posts()[0].body).toEqual({ feature: "seal", runs: 500, use_pool: false });
});

test("a class with too few goldens gets no numbers, only 'add pictures first'", async () => {
  const r = result({ simulation: { classes: { NG: { exported: 3, too_small: true, hidden: empty, pool: spread(70, 80, 90) }, OK: { exported: 8, too_small: false, hidden: spread(100, 100, 100), pool: spread(95, 97, 100) } } } });
  state = { ...base(), result: r, stale: false };
  mount();
  const row = await screen.findByTestId("split-row-NG");
  expect(row.textContent).toContain("add pictures first");
  expect(row.textContent).not.toContain("%");
});

test("a result older than the goldens is greyed out with a note, and the button says Run again", async () => {
  state = { ...base(), result: result(), stale: true, history: [round(14, 20)] };
  mount();
  expect((await screen.findByTestId("split-stale")).textContent).toContain("run again");
  expect(screen.getByTestId("split-result").getAttribute("data-outdated")).toBe("true");
  expect(screen.getByRole("button", { name: "Run again" })).toBeTruthy();
});

test("an extra shows its picture by an address with the Classifier, warns about a border picture and promotes only on click", async () => {
  state = { ...base(), result: result(), stale: false };
  const { onPromoted } = mount();
  const x2 = await screen.findByTestId("split-extra-x2.png");
  const src = x2.querySelector("img")!.getAttribute("src")!;
  expect(src).toContain("/api/cameras/camA/frames/x2.png/thumb");
  expect(src).toContain("feature=seal");
  expect(x2.textContent).toContain("check the label");
  expect(screen.getByTestId("split-extra-x1.png").textContent).not.toContain("check the label");
  expect(calls.filter((c) => c.url.includes("/classify/promote"))).toHaveLength(0);

  fireEvent.click(screen.getByRole("button", { name: "⭐ Make golden (OK)" }));
  await waitFor(() => expect(onPromoted).toHaveBeenCalledWith("x2.png", "OK", { OK: 9, NG: 7 }));
  const promote = calls.find((c) => c.url.includes("/classify/promote"))!;
  expect(promote.body).toEqual({ feature: "seal", frame: "x2.png", cls: "OK" });
  await waitFor(() => expect((screen.getByRole("button", { name: "⭐ golden" }) as HTMLButtonElement).disabled).toBe(true));
});

test("the rounds are listed, and the trend of the gap needs two of them", async () => {
  state = { ...base(), result: result(), stale: false, history: [round(14, 40)] };
  const { view } = mount();
  await screen.findByTestId("split-round-0");
  expect(screen.queryByTestId("split-trend")).toBeNull();
  view.unmount();
  state = { ...base(), result: result(), stale: false, history: [round(14, 40), round(15, 25), round(16, null, true)] };
  mount();
  await screen.findByTestId("split-round-2");
  expect(screen.getByTestId("split-round-0").textContent).toContain("40%");
  expect(screen.getByTestId("split-round-1").textContent).toContain("25%");
  expect(screen.getByTestId("split-round-2").textContent).toContain("—"); // a class too small has no gap
  expect(screen.getByTestId("split-trend")).toBeTruthy();
});

test("the goldens missed most often are listed", async () => {
  state = { ...base(), result: result(), stale: false };
  mount();
  const m = await screen.findByTestId("split-missed-ng1.png");
  expect(m.textContent).toContain("missed 3 of 5");
  expect(screen.queryByTestId("split-missed-ok1.png")).toBeNull(); // never missed
});

test("a run that cannot run shows its message and keeps nothing", async () => {
  jobReply = { ...jobReply, result: { available: false, reason: "need_goldens", message: "Mark goldens of at least two classes first." } };
  mount();
  await screen.findByText(/golden\(s\)/);
  fireEvent.click(screen.getByRole("button", { name: "Run" }));
  expect((await screen.findByTestId("split-note")).textContent).toContain("Mark goldens");
  expect(screen.queryByTestId("split-result")).toBeNull();
});

test("a failed job is reported", async () => {
  jobReply = { ...jobReply, status: "error", result: null, error: "boom" };
  const { onError } = mount();
  await screen.findByText(/golden\(s\)/);
  fireEvent.click(screen.getByRole("button", { name: "Run" }));
  await waitFor(() => expect(onError).toHaveBeenCalledWith("boom"));
});

test("Forget clears the stored result", async () => {
  state = { ...base(), result: result(), stale: false, history: [round(14, 20)] };
  mount();
  await screen.findByTestId("split-result");
  fireEvent.click(screen.getByRole("button", { name: "Forget" }));
  await waitFor(() => expect(screen.queryByTestId("split-result")).toBeNull());
  expect(calls.some((c) => c.method === "DELETE" && c.url.includes("feature=seal"))).toBe(true);
});

test("a new revision of the page (a golden promoted elsewhere) reads the state again", async () => {
  const { view } = mount(0);
  await screen.findByText(/golden\(s\)/);
  const before = calls.filter((c) => c.method === "GET").length;
  view.rerender(<SplitPanel camera="camA" feature="seal" classes={["OK", "NG"]} revision={1} onPromoted={vi.fn()} onError={vi.fn()} />);
  await waitFor(() => expect(calls.filter((c) => c.method === "GET").length).toBe(before + 1));
});

test("twins are offered by default beside the golden they copy; the choice switches to the gap-filling list", async () => {
  const r = result();
  r.extras.twins = [{ frame: "t1.png", rank: 1, gap: 0, suspect: false, class: "NG", twin_of: "ng1.png", similarity: 0.97, missed: 3, hidden: 5 }];
  state = { ...base(), result: r, stale: false };
  mount();
  const t1 = await screen.findByTestId("split-extra-t1.png");
  expect(screen.getByTestId("split-extras").getAttribute("data-mode")).toBe("twins");
  expect(t1.textContent).toContain("ng1.png · missed 3 of 5");
  expect(screen.getByTestId("split-twin-of-t1.png").querySelector("img")!.getAttribute("src")).toContain("/frames/ng1.png/thumb");
  expect(screen.queryByTestId("split-extra-x1.png")).toBeNull();
  fireEvent.change(screen.getByLabelText("Kind of extras"), { target: { value: "gaps" } });
  expect(await screen.findByTestId("split-extra-x1.png")).toBeTruthy();
  expect(screen.queryByTestId("split-extra-t1.png")).toBeNull();
});

test("no twins says so; a result stored before the twins existed shows the gap list without a choice", async () => {
  const r = result();
  r.extras.twins = [];
  state = { ...base(), result: r, stale: false };
  const { view } = mount();
  expect((await screen.findByTestId("split-no-extras")).textContent).toContain("No golden was missed");
  view.unmount();
  state = { ...base(), result: result(), stale: false };
  mount();
  await screen.findByTestId("split-extra-x1.png");
  expect(screen.queryByLabelText("Kind of extras")).toBeNull();
});
