import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import JobOverlay from "./JobOverlay";
import { currentName } from "./views/IngestView";

const LONG = "3120265032634__08_M13-podvozek_PEAQ_LZ_naprava-sroub_8-ANO_MB_M13_PODVOZEK_A_2_08.12.2026 18.58.54.jpg";

test("shows the percentage, the step, the counts and the file name in one line with the whole name in the hover text", () => {
  render(<JobOverlay title="Adding pictures" step="Committing a new frame…" share={0.231} current={LONG} position="423 of 1832" counts={[{ label: "added", value: 422, tone: "good" }, { label: "errors", value: 0, tone: "bad" }]} onHide={() => undefined} />);
  expect(screen.getByText("23%")).toBeInTheDocument();
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "23");
  expect(screen.getByText("422")).toBeInTheDocument();
  expect(screen.getByText(/423 of 1832/)).toBeInTheDocument();
  expect(screen.getByTestId("job-current").querySelector("[title]")).toHaveAttribute("title", LONG);
});

test("no percentage while the size is not known", () => {
  render(<JobOverlay title="Scanning" step="Scanning…" share={null} onHide={() => undefined} />);
  expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
});

test("a click outside, Esc and the button hide it; a click inside does not", async () => {
  const hide = vi.fn();
  render(<JobOverlay title="Adding pictures" step="x" share={0.5} onHide={hide} />);
  await userEvent.click(screen.getByRole("dialog"));
  expect(hide).not.toHaveBeenCalled();
  await userEvent.click(screen.getByTestId("job-backdrop"));
  await userEvent.keyboard("{Escape}");
  await userEvent.click(screen.getByRole("button", { name: "Hide" }));
  expect(hide).toHaveBeenCalledTimes(3);
});

test("the picture in hand is what follows the position in the job's detail", () => {
  expect(currentName("423/1832 · a b.jpg")).toBe("a b.jpg");
  expect(currentName("c:\\pics")).toBe("c:\\pics");
  expect(currentName(undefined)).toBeUndefined();
});
