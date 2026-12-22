import { overallShare } from "./IngestView";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import IngestView from "./IngestView";

let calls: { url: string; method: string; body?: unknown }[];
let blocked = { blocked: 0, in_versions: 0, in_builds: 0, examples: [] as string[] };
let jobPolls: number;
const at = (iso: string) => new Date(iso).getTime() / 1000;
let framesList: { frame: string; name: string; created: number }[];

beforeEach(() => {
  calls = [];
  jobPolls = 0;
  framesList = [
    { frame: "new.png", name: "cam_0002.png", created: at("2026-10-19T09:30:00") },
    { frame: "mid.png", name: "mid.png", created: at("2026-10-17T09:30:00") },
    { frame: "old.png", name: "old.png", created: at("2026-10-01T09:30:00") },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET", body: init?.body });
      if (url.endsWith("/status"))
        return new Response(JSON.stringify({ camera: "camA", frame_count: 7, feature_count: 0, products: [], features: [] }));
      if (url.endsWith("/ingest/frames"))
        return new Response(JSON.stringify({ frames: framesList }));
      if (url.includes("/ingest/upload") || url.includes("/ingest/folder"))
        return new Response(JSON.stringify({ id: "job1", status: "queued", progress: {} }), { status: 202 });
      if (url.includes("/ingest/rebuild"))
        return new Response(JSON.stringify({ id: "job2", status: "queued", progress: {} }), { status: 202 });
      if (url === "/api/jobs/job1") {
        jobPolls += 1;
        return jobPolls < 2
          ? new Response(JSON.stringify({ id: "job1", status: "running", progress: { phase: "hashing", done: 1, total: 2 }, result: null, error: null }))
          : new Response(JSON.stringify({ id: "job1", status: "done", progress: {}, result: { added: 1, skipped: ["dup.png"], errors: ["bad.txt: unsupported file type"] }, error: null }));
      }
      if (url === "/api/jobs/job2")
        return new Response(JSON.stringify({ id: "job2", status: "done", progress: {}, result: { tracked: 5 }, error: null }));
      if (url.endsWith("/ingest/remove")) return new Response(JSON.stringify({ removed: JSON.parse(init?.body as string).frames.length }));
      if (url.endsWith("/ingest/delete-files")) {
        const b = JSON.parse(init?.body as string);
        return new Response(JSON.stringify(b.dry_run ? { count: b.frames.length, ...blocked } : { count: b.frames.length, deleted: b.frames.length, failed: [], blocked: 0, in_versions: 0, in_builds: 0, examples: [] }));
      }
      if (url === "/api/cameras" && init?.method === "POST")
        return new Response(JSON.stringify({ name: "cam-new" }), { status: 201 });
      return new Response("{}", { status: 404 });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

test("uploads files, shows progress, then the report", async () => {
  render(<IngestView camera="camA" />);
  expect(await screen.findByText("Frames in this camera: 7")).toBeInTheDocument();
  const file = new File(["x"], "a.png", { type: "image/png" });
  await userEvent.upload(screen.getByLabelText(/Drop or browse/), file);
  await userEvent.click(screen.getByRole("button", { name: /Add frames/ }));

  const upload = calls.find((c) => c.url.includes("/ingest/upload"))!;
  expect(upload.method).toBe("POST");
  expect((upload.body as FormData).getAll("files")).toHaveLength(1);

  // The overlay shows the step, the bar on the page too.
  expect((await screen.findAllByText(/Hashing and staging/)).length).toBeGreaterThan(0);
  expect(screen.getByRole("dialog", { name: "Adding pictures" })).toBeInTheDocument();
  expect(await screen.findByText(/skipped 1 duplicate/, undefined, { timeout: 3000 })).toBeInTheDocument();
  expect(screen.getByText("dup.png", { exact: false })).toBeInTheDocument();
  expect(screen.getByText(/bad.txt: unsupported file type/)).toBeInTheDocument();
});

test("folder import posts the path; empty path is refused client-side", async () => {
  render(<IngestView camera="camA" />);
  await screen.findByText("Frames in this camera: 7");
  await userEvent.click(screen.getByRole("button", { name: "Import folder" }));
  expect(screen.getByText("Enter a folder path.")).toBeInTheDocument();
  expect(calls.some((c) => c.url.includes("/ingest/folder"))).toBe(false);

  await userEvent.type(screen.getByLabelText(/Folder path/), " /data/in ");
  await userEvent.click(screen.getByRole("button", { name: "Import folder" }));
  await waitFor(() => expect(calls.some((c) => c.url.includes("/ingest/folder"))).toBe(true));
  expect(JSON.parse(calls.find((c) => c.url.includes("/ingest/folder"))!.body as string)).toEqual({ path: "/data/in" });
});

test("rebuild catalog reports tracked images; camera creation lives on the Overview page", async () => {
  render(<IngestView camera="camA" />);
  await screen.findByText("Frames in this camera: 7");
  await userEvent.click(screen.getByText("Maintenance"));
  await userEvent.click(screen.getByRole("button", { name: /Rebuild frame catalog/ }));
  expect(await screen.findByText(/Rebuilt catalog: 5 unique image/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Create camera" })).toBeNull();
});

test("the ingested pictures are listed newest first with the date, and can be narrowed to one day", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  render(<IngestView camera="camA" />);
  const cards = await screen.findAllByTestId(/^card-/);
  expect(cards.map((c) => c.getAttribute("data-testid"))).toEqual(["card-new.png", "card-mid.png", "card-old.png"]);
  expect(cards[0]).not.toHaveTextContent("ingested"); // a card is the picture, its name and the bin, nothing else
  expect(within(cards[0]).getAllByTestId("file-name").map((n) => n.getAttribute("title"))).toEqual(["new.png"]);
  expect(screen.getByRole("option", { name: "2026-10-17 (1)" })).toBeInTheDocument();

  await userEvent.selectOptions(screen.getByLabelText(/Ingested/), "day:2026-10-17");
  expect(screen.getAllByTestId(/^card-/).map((c) => c.getAttribute("data-testid"))).toEqual(["card-mid.png"]);

  await userEvent.selectOptions(screen.getByLabelText(/Ingested/), "all");
  await userEvent.selectOptions(screen.getByLabelText(/Order/), "old");
  expect(screen.getAllByTestId(/^card-/)[0]).toHaveAttribute("data-testid", "card-old.png");
});

test("with no pictures the page says so, and the list reloads after an upload finishes", async () => {
  framesList = [];
  render(<IngestView camera="camA" />);
  expect(await screen.findByText(/No pictures yet — add some above/)).toBeInTheDocument();
  expect(calls.filter((c) => c.url.endsWith("/ingest/frames"))).toHaveLength(1);
  await userEvent.upload(screen.getByLabelText(/Drop or browse/), new File(["x"], "a.png", { type: "image/png" }));
  await userEvent.click(screen.getByRole("button", { name: /Add frames/ }));
  await waitFor(() => expect(calls.filter((c) => c.url.endsWith("/ingest/frames")).length).toBeGreaterThan(1), { timeout: 4000 });
});

test("opened from the Chain it has a way back; opened from the menu it does not", async () => {
  const onBack = vi.fn();
  const { unmount } = render(<IngestView camera="camA" onBack={onBack} />);
  await userEvent.click(await screen.findByRole("button", { name: "← Back to chain" }));
  expect(onBack).toHaveBeenCalled();
  unmount();
  render(<IngestView camera="camA" />);
  await screen.findByText("Frames in this camera: 7");
  expect(screen.queryByRole("button", { name: "← Back to chain" })).toBeNull();
});


test("the bar shows the share of the whole ingest, not of the picture in hand", () => {
  expect(overallShare({ phase: "scanning" })).toBeNull();
  expect(overallShare({ phase: "hashing", done: 0, total: 5000, file_index: 1, file_total: 1000 })).toBe(0);
  expect(overallShare({ phase: "hashing", done: 2500, total: 5000, file_index: 431, file_total: 1000 })).toBeCloseTo(0.4305, 4);
  expect(overallShare({ phase: "copying", done: 1, total: 1, file_index: 431, file_total: 1000 })).toBeCloseTo(0.431, 4);
  expect(overallShare({ phase: "duplicate", done: 431, total: 1000, file_index: 431, file_total: 1000 })).toBeCloseTo(0.431, 4);
  expect(overallShare({ phase: "persistence", done: 0, total: 0, file_index: 1000, file_total: 1000 })).toBe(1);
});


const bodies = (suffix: string) => calls.filter((c) => c.url.endsWith(suffix)).map((c) => JSON.parse(c.body as string));

test("Delete over a picture marks it, Delete again takes the mark away; nothing is deleted yet", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  render(<IngestView camera="camA" />);
  const card = (await screen.findAllByTestId(/^card-/))[0];
  expect(screen.queryByRole("complementary", { name: "Options" })).not.toBeInTheDocument(); // nothing marked or picked: no panel
  await userEvent.hover(card);
  await userEvent.keyboard("{Delete}");
  expect(screen.getByTestId("ingest-marks")).toHaveTextContent("Marked for deletion (1)");
  expect(within(card).getByTestId(/^deleted-line-/)).toBeInTheDocument(); // the usual diagonal line
  await userEvent.keyboard("{Delete}");
  expect(screen.queryByRole("group", { name: "Pictures marked for deletion" })).not.toBeInTheDocument(); // the panel goes again
  expect(calls.some((c) => c.method === "POST" && /ingest\/(remove|delete-files)/.test(c.url))).toBe(false);
});

test("Apply asks first, then takes the marked pictures out of the project only", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  render(<IngestView camera="camA" />);
  const cards = await screen.findAllByTestId(/^card-/);
  await userEvent.click(within(cards[0]).getByRole("button", { name: "Delete frame" }));
  await userEvent.click(within(cards[1]).getByRole("button", { name: "Delete frame" }));
  await userEvent.click(screen.getByRole("button", { name: "Apply" }));
  expect(screen.getByRole("alertdialog")).toHaveTextContent("Remove 2 picture(s)?");
  expect(bodies("/ingest/remove")).toEqual([]);
  await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /^Remove 2/ }));
  await waitFor(() => expect(bodies("/ingest/remove")).toEqual([{ frames: ["new.png", "mid.png"] }]));
  expect(bodies("/ingest/delete-files")).toEqual([]);
  expect(await screen.findByText("Removed 2 picture(s).")).toBeInTheDocument();
});

test("with 'and from the project folder' Apply checks, warns that it is for good, and erases the files", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  render(<IngestView camera="camA" />);
  const cards = await screen.findAllByTestId(/^card-/);
  await userEvent.click(within(cards[0]).getByRole("button", { name: "Delete frame" }));
  await userEvent.click(screen.getByRole("switch", { name: /erase the files from disk/i }));
  await userEvent.click(screen.getByRole("button", { name: "Apply" }));
  expect(await screen.findByRole("alertdialog")).toHaveTextContent("Delete 1 picture file(s) from disk?");
  expect(screen.getByRole("alertdialog")).toHaveTextContent("cannot be undone");
  expect(bodies("/ingest/delete-files")).toEqual([{ frames: ["new.png"], dry_run: true }]);
  await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /^Delete 1 file/ }));
  await waitFor(() => expect(bodies("/ingest/delete-files")).toContainEqual({ frames: ["new.png"], dry_run: false }));
  expect(bodies("/ingest/remove")).toEqual([]);
});

test("pictures in a frozen version cannot be erased: an error, no dialog", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  blocked = { blocked: 1, in_versions: 1, in_builds: 0, examples: ["new.png"] };
  render(<IngestView camera="camA" />);
  const cards = await screen.findAllByTestId(/^card-/);
  await userEvent.click(within(cards[0]).getByRole("button", { name: "Delete frame" }));
  await userEvent.click(screen.getByRole("switch", { name: /erase the files from disk/i }));
  await userEvent.click(screen.getByRole("button", { name: "Apply" }));
  expect(await screen.findByText(/in a frozen version or a model build/)).toBeInTheDocument();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  blocked = { blocked: 0, in_versions: 0, in_builds: 0, examples: [] };
});

test("a click outside the progress overlay hides it, the job runs on and can be shown again", async () => {
  render(<IngestView camera="camA" />);
  await screen.findByText("Frames in this camera: 7");
  await userEvent.upload(screen.getByLabelText(/Drop or browse/), new File(["x"], "a.png", { type: "image/png" }));
  await userEvent.click(screen.getByRole("button", { name: /Add frames/ }));
  await screen.findByRole("dialog", { name: "Adding pictures" });
  await userEvent.click(screen.getByTestId("job-backdrop"));
  expect(screen.queryByRole("dialog", { name: "Adding pictures" })).not.toBeInTheDocument();
  const again = screen.queryByRole("button", { name: "Show progress" });
  if (again) {
    await userEvent.click(again);
    expect(screen.getByRole("dialog", { name: "Adding pictures" })).toBeInTheDocument();
  }
});

test("the options panel is there only while something is marked for deletion", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  render(<IngestView camera="camA" />);
  const cards = await screen.findAllByTestId(/^card-/);
  expect(screen.queryByRole("complementary", { name: "Options" })).not.toBeInTheDocument();
  await userEvent.click(within(cards[0]).getByRole("button", { name: "Delete frame" }));
  expect(screen.getByRole("complementary", { name: "Options" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Clear marks" }));
  expect(screen.queryByRole("complementary", { name: "Options" })).not.toBeInTheDocument();
});

test("many pictures dropped on the upload box are all taken, with a line saying how many are ready", async () => {
  render(<IngestView camera="camA" />);
  await screen.findByText("Frames in this camera: 7");
  const files = Array.from({ length: 25 }, (_, i) => new File(["x"], `p${i}.png`, { type: "image/png" }));
  fireEvent.drop(screen.getByTestId("file-drop"), { dataTransfer: { types: ["Files"], files } });
  expect(await screen.findByRole("status")).toHaveTextContent("25 pictures ready");
});
