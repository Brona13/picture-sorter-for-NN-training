import { useState } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import IngestTable from "./IngestTable";

const at = (iso: string) => new Date(iso).getTime() / 1000;
let calls: { url: string; method: string; body?: any }[];
let rows: any[];
let blocked: { blocked: number; in_versions: number; in_builds: number; examples: string[] };

beforeEach(() => {
  calls = [];
  blocked = { blocked: 0, in_versions: 0, in_builds: 0, examples: [] };
  rows = [
    { frame: "a", width: 1920, height: 1080, created: at("2026-10-20T09:00:00"), removed: false },
    { frame: "b", width: 1920, height: 1080, created: at("2026-10-21T09:00:00"), removed: false },
    { frame: "c", width: 640, height: 480, created: at("2026-10-21T09:00:00"), removed: false },
    { frame: "d", width: 640, height: 480, created: at("2026-10-21T09:00:00"), removed: true },
  ];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(init.body as string) : undefined });
    if (url.endsWith("/ingest/overview")) return new Response(JSON.stringify({ frames: rows }));
    if (url.endsWith("/ingest/remove") || url.endsWith("/ingest/keep-only")) return new Response(JSON.stringify({ removed: 2 }));
    if (url.endsWith("/ingest/bring-back")) return new Response(JSON.stringify({ restored: 1 }));
    if (url.endsWith("/ingest/delete-files")) {
      const body = JSON.parse(init?.body as string);
      const n = body.frames.length;
      return new Response(JSON.stringify(body.dry_run ? { count: n, ...blocked } : { count: n, deleted: n, failed: [], blocked: 0, in_versions: 0, in_builds: 0, examples: [] }));
    }
    return new Response("{}", { status: 404 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

// The page owns the one "also delete the files" switch and gives its state to the table.
function Harness({ onChanged }: { onChanged: () => void }) {
  const [disk, setDisk] = useState(false);
  return (
    <>
      <label>
        <input type="checkbox" role="switch" checked={disk} onChange={(e) => setDisk(e.target.checked)} /> Also delete the files from the project folder
      </label>
      <IngestTable camera="camA" revision={0} onChanged={onChanged} fromDisk={disk} onFromDisk={setDisk} />
    </>
  );
}

const show = async () => {
  const onChanged = vi.fn();
  render(<Harness onChanged={onChanged} />);
  await screen.findByTestId("ingest-table");
  return onChanged;
};

test("the table lists sizes by days with the counts, and shows removed pictures beside them", async () => {
  await show();
  expect(screen.getByRole("button", { name: "1920 × 1080 on 2026-10-20: 1 in use" })).toHaveTextContent("1");
  expect(screen.getByRole("button", { name: "640 × 480 on 2026-10-21: 1 in use, 1 removed" })).toHaveTextContent("+1 removed");
});

test("picking a size row and pressing Remove asks first, then removes exactly those pictures", async () => {
  const user = userEvent.setup();
  const onChanged = await show();
  expect(screen.queryByRole("button", { name: "Remove picked" })).not.toBeInTheDocument(); // nothing picked: no buttons
  await user.click(screen.getByRole("button", { name: "Pick size 640 × 480" }));
  await user.click(screen.getByRole("button", { name: "Remove picked" }));
  expect(screen.getByRole("alertdialog")).toHaveTextContent("Remove 1 picture(s)?");
  expect(calls.some((c) => c.url.endsWith("/ingest/remove"))).toBe(false); // nothing yet
  await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /^Remove/ }));
  await waitFor(() => expect(calls.find((c) => c.url.endsWith("/ingest/remove"))?.body).toEqual({ frames: ["c"] }));
  expect(onChanged).toHaveBeenCalled();
});

test("Keep only picked sends the picked pictures; Bring back sends the removed ones in the picked cells", async () => {
  const user = userEvent.setup();
  await show();
  await user.click(screen.getByRole("button", { name: "Pick day 2026-10-20" }));
  await user.click(screen.getByRole("button", { name: "Keep only picked" }));
  expect(screen.getByRole("alertdialog")).toHaveTextContent("Keep only 1 picture(s) and remove the other 2?");
  await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /^Keep only these/ }));
  await waitFor(() => expect(calls.find((c) => c.url.endsWith("/ingest/keep-only"))?.body).toEqual({ frames: ["a"] }));
  await user.click(await screen.findByRole("button", { name: "Pick day 2026-10-21" }));
  await user.click(screen.getByRole("button", { name: "Bring back picked" }));
  await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /^Bring back/ }));
  await waitFor(() => expect(calls.find((c) => c.url.endsWith("/ingest/bring-back"))?.body).toEqual({ frames: ["d"] }));
});

test("Cancel leaves everything as it is", async () => {
  const user = userEvent.setup();
  await show();
  await user.click(screen.getByRole("button", { name: "Pick everything" }));
  await user.click(screen.getByRole("button", { name: "Remove picked" }));
  await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /^Cancel/ }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(calls.some((c) => c.method === "POST")).toBe(false);
});

const switchOn = async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("switch", { name: /delete the files from the project folder/i }));

test("the buttons are a section of their own (the options panel on the page), not part of the table", async () => {
  await show();
  await userEvent.click(screen.getByRole("button", { name: "Pick size 640 × 480" }));
  const actions = screen.getByTestId("ingest-table-actions");
  expect(actions).toHaveTextContent("Picked in the table (1)");
  expect(actions).toContainElement(screen.getByRole("button", { name: "Remove picked" }));
  expect(actions).not.toContainElement(screen.getByRole("table", { name: "Pictures by size and day" }));
});

test("with the disk switch on, Remove warns, checks first, and then deletes the files (no soft remove)", async () => {
  const user = userEvent.setup();
  const onChanged = await show();
  await switchOn(user);
  await user.click(screen.getByRole("button", { name: "Pick size 640 × 480" })); // c is in use, d was already removed
  await user.click(screen.getByRole("button", { name: "Remove picked" }));
  expect(screen.getByRole("alertdialog")).toHaveTextContent("Delete 2 picture file(s) from disk?");
  expect(screen.getByRole("alertdialog")).toHaveTextContent("cannot be undone");
  expect(calls.filter((c) => c.url.endsWith("/ingest/delete-files")).map((c) => c.body.dry_run)).toEqual([true]); // only the check so far
  await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /^Delete 2 file\(s\) from disk/ }));
  await waitFor(() => expect(calls.filter((c) => c.url.endsWith("/ingest/delete-files")).map((c) => c.body)).toEqual([
    { frames: ["c", "d"], dry_run: true },
    { frames: ["c", "d"], dry_run: false },
  ]));
  expect(calls.some((c) => c.url.endsWith("/ingest/remove"))).toBe(false);
  expect(onChanged).toHaveBeenCalled();
  expect((screen.getByRole("switch", { name: /delete the files from the project folder/i }) as HTMLInputElement).checked).toBe(false); // off again
});

test("Keep only picked with the switch on deletes the pictures outside the picked cells", async () => {
  const user = userEvent.setup();
  await show();
  await switchOn(user);
  await user.click(screen.getByRole("button", { name: "Pick day 2026-10-20" }));
  await user.click(screen.getByRole("button", { name: "Keep only picked" }));
  expect(screen.getByRole("alertdialog")).toHaveTextContent("Keep 1 picture(s) and delete the other 2 from disk?");
  await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /^Delete 2 file\(s\) from disk/ }));
  await waitFor(() => expect(calls.find((c) => c.url.endsWith("/ingest/delete-files") && !c.body.dry_run)?.body.frames).toEqual(["b", "c"]));
});

test("pictures in a frozen version block the deletion: an error says so and no dialog opens", async () => {
  const user = userEvent.setup();
  blocked = { blocked: 1, in_versions: 1, in_builds: 0, examples: ["c"] };
  await show();
  await switchOn(user);
  await user.click(screen.getByRole("button", { name: "Pick everything" }));
  await user.click(screen.getByRole("button", { name: "Remove picked" }));
  expect(await screen.findByText(/1 of these picture\(s\) are in a frozen version or a model build/)).toBeInTheDocument();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(calls.filter((c) => c.url.endsWith("/ingest/delete-files")).every((c) => c.body.dry_run)).toBe(true);
});

test("the confirmation is an overlay: Esc cancels, Enter confirms", async () => {
  const user = userEvent.setup();
  await show();
  await user.click(screen.getByRole("button", { name: "Pick size 640 × 480" }));
  await user.click(screen.getByRole("button", { name: "Remove picked" }));
  expect(screen.getByRole("alertdialog")).toHaveAttribute("aria-modal", "true");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(calls.some((c) => c.method === "POST")).toBe(false);
  await user.click(screen.getByRole("button", { name: "Remove picked" }));
  await user.keyboard("{Enter}");
  await waitFor(() => expect(calls.find((c) => c.url.endsWith("/ingest/remove"))?.body).toEqual({ frames: ["c"] }));
});

test("Bring back ignores the disk switch", async () => {
  const user = userEvent.setup();
  await show();
  await switchOn(user);
  await user.click(screen.getByRole("button", { name: "Pick day 2026-10-21" }));
  await user.click(screen.getByRole("button", { name: "Bring back picked" }));
  expect(screen.getByRole("alertdialog")).toHaveTextContent("Bring back 1 removed picture(s)?");
  expect(calls.some((c) => c.url.endsWith("/ingest/delete-files"))).toBe(false);
});

test("it is a plain table with the app's look: header cells, right-aligned counts, the picked cell marked", async () => {
  const user = userEvent.setup();
  await show();
  const table = screen.getByRole("table", { name: "Pictures by size and day" });
  expect(table.querySelectorAll("thead th").length).toBe(3); // All + two days
  const cell = screen.getByRole("button", { name: "1920 × 1080 on 2026-10-20: 1 in use" }).closest("td")!;
  expect(cell).toHaveClass("num");
  expect(cell).not.toHaveClass("picked");
  await user.click(screen.getByRole("button", { name: "1920 × 1080 on 2026-10-20: 1 in use" }));
  expect(cell).toHaveClass("picked");
});
