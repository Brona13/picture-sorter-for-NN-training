import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import EmbedAhead from "./EmbedAhead";

const answers: unknown[] = [];
let calls: string[] = [];
beforeEach(() => {
  calls = [];
  answers.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      return new Response(JSON.stringify(answers.shift() ?? { state: "done", done: 5, total: 5, box: "", error: null }));
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const running = (done: number, total = 1445) => ({ state: "running", done, total, box: "dedup:1", error: null });

test("it asks for the calculation when the page opens, shows the count and keeps asking until it is done", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  answers.push(running(969), running(1200), { state: "done", done: 1445, total: 1445, box: "", error: null });
  render(<EmbedAhead camera="camA" />);
  expect(await screen.findByText("969 / 1445")).toBeInTheDocument();
  expect(calls[0]).toBe("POST /api/cameras/camA/embeddings/ahead");
  await act(async () => void (await vi.advanceTimersByTimeAsync(1600)));
  expect(await screen.findByText("1200 / 1445")).toBeInTheDocument();
  await act(async () => void (await vi.advanceTimersByTimeAsync(1600)));
  expect(screen.queryByTestId("embed-ahead")).toBeNull();
  expect(calls.filter((c) => c.startsWith("GET")).length).toBe(2);
  vi.useRealTimers();
});

test("the bar can be brought into the progress overlay and hidden again", async () => {
  answers.push(running(969));
  render(<EmbedAhead camera="camA" />);
  await userEvent.click(await screen.findByRole("button", { name: "Show progress" }));
  const dialog = screen.getByRole("dialog", { name: "Calculating embeddings" });
  expect(dialog).toHaveTextContent("969 of 1445");
  expect(dialog).toHaveTextContent("Dedup 1");
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByTestId("embed-ahead")).toBeInTheDocument();
});

test("a pause for the person's own job is said, nothing shows when there is nothing to do, a failure is shown", async () => {
  answers.push({ state: "waiting", done: 64, total: 200, box: "", error: null });
  const { unmount } = render(<EmbedAhead camera="camA" />);
  await userEvent.click(await screen.findByRole("button", { name: "Show progress" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("Paused for your own job");
  unmount();

  answers.push({ state: "unavailable", done: 0, total: 0, box: "", error: null });
  const second = render(<EmbedAhead camera="camA" />);
  await vi.waitFor(() => expect(calls.length).toBe(2));
  expect(screen.queryByTestId("embed-ahead")).toBeNull();
  second.unmount();

  answers.push({ state: "error", done: 0, total: 0, box: "", error: "RuntimeError: boom" });
  render(<EmbedAhead camera="camA" />);
  expect(await screen.findByRole("alert")).toHaveTextContent("boom");
});
