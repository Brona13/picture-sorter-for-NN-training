import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, test, vi } from "vitest";
import OverviewView from "./OverviewView";

function install(cameras: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url === "/api/overview" ? new Response(JSON.stringify({ cameras })) : new Response("{}", { status: 404 }),
    ),
  );
}
afterEach(() => vi.unstubAllGlobals());

const kpis = (extra: object = {}) => ({ pictures: 5, labeled: 3, goldens: 1, versions: 2, rois: 2, ...extra });
const CAMS = [
  { camera: "camA", frame_count: 5, picture_frame: "f1.png", products: ["P1"], classify_feature: null, kpis: kpis() },
  { camera: "camB", frame_count: 0, picture_frame: null, products: [], classify_feature: null, kpis: kpis({ pictures: 0, labeled: 0, goldens: 0, versions: 0, rois: 0 }) },
];

test("shows each camera as a light row: its first picture and four numbers", async () => {
  install(CAMS);
  render(<OverviewView camera="camA" onSelectCamera={() => {}} />);
  expect(await screen.findByAltText("camA reference frame")).toHaveAttribute("src", "/api/cameras/camA/frames/f1.png/thumb");
  const k = screen.getByTestId("kpis-camA");
  expect(k).toHaveTextContent("5pictures");
  expect(k).toHaveTextContent("3labels");
  expect(k).toHaveTextContent("1goldens");
  expect(k).toHaveTextContent("2versions");
  expect(screen.getByText("No frames yet.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Select camera camA" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByTestId("verdict-bar")).toBeNull(); // the heavy parts are gone
  expect(screen.queryByTestId("flow-camA")).toBeNull();
});

test("a new reference frame is a new picture address", async () => {
  install(CAMS);
  const { unmount } = render(<OverviewView camera="camA" onSelectCamera={() => {}} />);
  const before = (await screen.findByAltText("camA reference frame")).getAttribute("src");
  unmount();
  install([{ ...CAMS[0], picture_frame: "f2.png" }, CAMS[1]]);
  render(<OverviewView camera="camA" onSelectCamera={() => {}} />);
  expect((await screen.findByAltText("camA reference frame")).getAttribute("src")).not.toBe(before);
});

test("clicking a camera or its picture selects that camera", async () => {
  install(CAMS);
  const onSelect = vi.fn();
  render(<OverviewView camera="camA" onSelectCamera={onSelect} />);
  await userEvent.click(await screen.findByRole("button", { name: "Select camera camB" }));
  expect(onSelect).toHaveBeenLastCalledWith("camB");
  await userEvent.click(screen.getByAltText("camA reference frame"));
  expect(onSelect).toHaveBeenLastCalledWith("camA");
});

function installTags(cameras: unknown[], over: Record<string, (init?: RequestInit) => unknown> = {}) {
  const calls: { url: string; method: string; body?: any }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(init.body as string) : undefined });
      if (over[url]) return new Response(JSON.stringify(over[url](init)), { status: 200 });
      if (url === "/api/overview") return new Response(JSON.stringify({ cameras }));
      if (url === "/api/tags") return new Response(JSON.stringify([{ tag: "trial", count: 1 }, { tag: "Line 1", count: 1 }]));
      return new Response("{}", { status: 404 });
    }),
  );
  return calls;
}

const TAGGED = [
  { ...CAMS[0], tags: ["trial", "Line 1"] },
  { ...CAMS[1], tags: ["trial"] },
];

test("tag chips filter the cameras and need all selected tags", async () => {
  installTags(TAGGED);
  render(<OverviewView camera="camA" onSelectCamera={() => {}} />);
  await screen.findByRole("region", { name: "Camera camA" });
  expect(screen.getByRole("region", { name: "Camera camB" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Line 1 (1)" }));
  expect(screen.queryByRole("region", { name: "Camera camB" })).toBeNull();
  expect(screen.getByRole("region", { name: "Camera camA" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "trial (2)" }));
  expect(screen.getByRole("region", { name: "Camera camA" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Clear filter" }));
  expect(screen.getByRole("region", { name: "Camera camB" })).toBeInTheDocument();
});

test("a tag chip can also exclude: off, require, exclude, off", async () => {
  installTags(TAGGED);
  render(<OverviewView camera="camA" onSelectCamera={() => {}} />);
  await screen.findByRole("region", { name: "Camera camA" });
  await userEvent.click(screen.getByRole("button", { name: "trial (2)" })); // require trial: both stay
  expect(screen.getByRole("region", { name: "Camera camB" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Line 1 (1)" })); // and Line 1: only camA
  expect(screen.queryByRole("region", { name: "Camera camB" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Line 1 (1)" })); // Line 1 now excluded: only camB
  expect(screen.queryByRole("region", { name: "Camera camA" })).toBeNull();
  expect(screen.getByRole("region", { name: "Camera camB" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "not Line 1 (1)" })); // off again
  expect(screen.getByRole("region", { name: "Camera camA" })).toBeInTheDocument();
});

test("removing and adding a tag on a camera saves it for that camera", async () => {
  const calls = installTags(TAGGED, { "/api/cameras/camB/tags": () => ["trial", "night"] });
  render(<OverviewView camera="camA" onSelectCamera={() => {}} />);
  const b = await screen.findByRole("region", { name: "Camera camB" });
  await userEvent.type(within(b).getByLabelText("Add tag to camB"), "night{Enter}");
  await waitFor(() => expect(calls.find((c) => c.url === "/api/cameras/camB/tags")?.body).toEqual({ tags: ["trial", "night"] }));
  await waitFor(() => expect(within(b).getByTestId("tag-night")).toBeInTheDocument());
  await userEvent.click(within(screen.getByRole("region", { name: "Camera camA" })).getByRole("button", { name: "Remove tag trial" }));
  await waitFor(() => expect(calls.filter((c) => c.url === "/api/cameras/camA/tags" && c.method === "PUT")[0].body).toEqual({ tags: ["Line 1"] }));
});

test("New camera wizard creates the camera with its tags and hands over to the app", async () => {
  const onCreated = vi.fn();
  const calls = installTags([], { "/api/cameras": () => ({ name: "cam-new", tags: ["trial"] }) });
  render(<OverviewView camera="" onSelectCamera={() => {}} onCameraCreated={onCreated} />);
  expect(await screen.findByText(/No cameras yet/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "➕ New camera" }));
  const create = screen.getByRole("button", { name: /Create and add pictures/ });
  expect(create).toBeDisabled();
  await userEvent.type(screen.getByLabelText("Camera name"), "cam new");
  await userEvent.type(screen.getByLabelText("New camera tag"), "trial,");
  await userEvent.click(create);
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith("cam-new"));
  expect(calls.find((c) => c.url === "/api/cameras" && c.method === "POST")!.body).toEqual({ name: "cam new", tags: ["trial"] });
});

describe("sorting", () => {
  const order = () => screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
  const two = [
    { camera: "camB", frame_count: 1, picture_frame: null, products: [], classify_feature: null, last_used: 1_700_000_000, kpis: kpis() },
    { camera: "camA", frame_count: 1, picture_frame: null, products: [], classify_feature: null, last_used: 1_600_000_000, kpis: kpis() },
  ];
  afterEach(() => localStorage.clear());

  it("lists by name at first, and by last used when asked; the day shows on the card", async () => {
    install(two);
    render(<OverviewView camera="" onSelectCamera={() => undefined} />);
    await screen.findByText("camA");
    expect(order()).toEqual(["camA", "camB"]);
    await userEvent.selectOptions(screen.getByLabelText(/sort by/i), "used");
    expect(order()).toEqual(["camB", "camA"]);
    expect(screen.getAllByText(/last used \d{4}-\d{2}-\d{2}/)).toHaveLength(2);
  });

  it("says never used for a camera with nothing in it", async () => {
    install([{ ...two[0], last_used: null }]);
    render(<OverviewView camera="" onSelectCamera={() => undefined} />);
    expect(await screen.findByText("never used")).toBeInTheDocument();
  });
});
