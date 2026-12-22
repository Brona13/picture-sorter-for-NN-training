import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import CardGrid from "./CardGrid";

const settings = { per_page: 12, cols: 4, per_page_options: [12, 24], cols_options: [3, 4] };
const names = ["blue_0.png", "blue_1.png", "red_0.png", "Red_1.png", "green_9.png"];

function Held({ items = names, perPage = 12 }: { items?: string[]; perPage?: number }) {
  const [page, setPage] = useState(1);
  return (
    <CardGrid
      items={items}
      keyOf={(f) => f}
      settings={{ ...settings, per_page: perPage }}
      onSettings={() => {}}
      page={page}
      onPage={setPage}
      where="test"
      renderCard={(f) => <li key={f} data-testid={`c-${f}`}>{f}</li>}
    />
  );
}
const shown = () => screen.queryAllByTestId(/^c-/).map((e) => e.textContent);

test("a list the grid holds is searched by file name, ignoring case, with a field next to the magnifying glass", async () => {
  const user = userEvent.setup();
  render(<Held />);
  expect(screen.queryAllByLabelText(/Search file name/)).toHaveLength(0); // closed until asked for
  await user.click(screen.getAllByRole("button", { name: "Search by file name" })[0]);
  const field = screen.getAllByLabelText(/Search file name/)[0];
  expect(field).toHaveFocus();
  await user.type(field, "RED");
  expect(shown()).toEqual(["red_0.png", "Red_1.png"]);
  expect(screen.getAllByText(/of 2$/)[0]).toBeInTheDocument();
});

test("the magnifying glass is the first button of the pager, before First, in the top and the bottom pager", async () => {
  render(<Held />);
  for (const side of ["top", "bottom"]) {
    const nav = screen.getByRole("navigation", { name: `Pagination test ${side}` });
    const buttons = within(nav).getAllByRole("button");
    expect(buttons[0]).toHaveAccessibleName("Search by file name");
    expect(buttons[1]).toHaveTextContent("First");
  }
});

test("top and bottom share one search; the field of the pager whose button was pressed takes the focus", async () => {
  const user = userEvent.setup();
  render(<Held />);
  await user.click(within(screen.getByRole("navigation", { name: "Pagination test bottom" })).getByRole("button", { name: "Search by file name" }));
  const bottom = screen.getByLabelText("Search file name test bottom");
  expect(bottom).toHaveFocus();
  await user.type(bottom, "blue");
  expect(screen.getByLabelText("Search file name test top")).toHaveValue("blue");
  expect(shown()).toEqual(["blue_0.png", "blue_1.png"]);
});

test("nothing found says so and keeps the field, no cards", async () => {
  const user = userEvent.setup();
  render(<Held />);
  await user.click(screen.getAllByRole("button", { name: "Search by file name" })[0]);
  await user.type(screen.getAllByLabelText(/Search file name/)[0], "zzz");
  expect(screen.getByText("Not found")).toBeInTheDocument();
  expect(shown()).toEqual([]);
  expect(screen.getAllByLabelText(/Search file name/)[0]).toBeInTheDocument();
  expect(screen.getAllByText("No pictures")[0]).toBeInTheDocument();
});

test("Esc, or the magnifying glass again, closes the field and clears the search", async () => {
  const user = userEvent.setup();
  render(<Held />);
  await user.click(screen.getAllByRole("button", { name: "Search by file name" })[0]);
  await user.type(screen.getAllByLabelText(/Search file name/)[0], "blue");
  expect(shown()).toHaveLength(2);
  fireEvent.keyDown(screen.getAllByLabelText(/Search file name/)[0], { key: "Escape" });
  expect(screen.queryAllByLabelText(/Search file name/)).toHaveLength(0);
  expect(shown()).toHaveLength(5);

  await user.click(screen.getAllByRole("button", { name: "Search by file name" })[0]);
  await user.type(screen.getAllByLabelText(/Search file name/)[0], "red");
  await user.click(screen.getAllByRole("button", { name: "Search by file name" })[0]);
  expect(shown()).toHaveLength(5);
});

test("a search returns to the first page", async () => {
  const user = userEvent.setup();
  const many = Array.from({ length: 30 }, (_, i) => `f_${String(i).padStart(2, "0")}.png`);
  render(<Held items={many} perPage={12} />);
  await user.click(screen.getAllByRole("button", { name: "Next ›" })[0]);
  expect(shown()[0]).toBe("f_12.png");
  await user.click(screen.getAllByRole("button", { name: "Search by file name" })[0]);
  await user.type(screen.getAllByLabelText(/Search file name/)[0], "f_2");
  expect(shown()).toHaveLength(10);
  expect(shown()[0]).toBe("f_20.png");
});

// --- a list the server pages ---
const serverPage = { page: 1, per_page: 12, n_pages: 1, total: 2 };

test("a server-paged list without a search handler has no magnifying glass", () => {
  render(
    <CardGrid items={["a.png"]} keyOf={(f) => f} serverPage={serverPage} settings={settings} onSettings={() => {}} page={1} onPage={() => {}} renderCard={(f) => <li key={f}>{f}</li>} />,
  );
  expect(screen.queryAllByRole("button", { name: "Search by file name" })).toHaveLength(0);
});

describe("a list the server searches", () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => vi.useRealTimers());

  test("with a search handler the typed text goes out after a short pause, not on every key, and the items are the server's", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(
      <CardGrid items={["x.png"]} keyOf={(f) => f} serverPage={serverPage} search={{ value: "", onChange }} settings={settings} onSettings={() => {}} page={1} onPage={() => {}} renderCard={(f) => <li key={f} data-testid={`c-${f}`}>{f}</li>} />,
    );
    await user.click(screen.getAllByRole("button", { name: "Search by file name" })[0]);
    await user.type(screen.getAllByLabelText(/Search file name/)[0], "ab ");
    expect(onChange).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("ab"); // trimmed
    expect(screen.getByTestId("c-x.png")).toBeInTheDocument(); // the server's items are shown as given
  });

  test("closing the field clears the server search at once", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(
      <CardGrid items={["x.png"]} keyOf={(f) => f} serverPage={serverPage} search={{ value: "ab", onChange }} settings={settings} onSettings={() => {}} page={1} onPage={() => {}} renderCard={(f) => <li key={f}>{f}</li>} />,
    );
    expect(screen.getAllByLabelText(/Search file name/)[0]).toHaveValue("ab"); // an active search shows its field
    await user.click(screen.getAllByRole("button", { name: "Search by file name" })[0]);
    expect(onChange).toHaveBeenCalledWith("");
  });

  test("an empty server answer for an active search says Not found", () => {
    render(
      <CardGrid items={[]} keyOf={(f: string) => f} serverPage={{ page: 1, per_page: 12, n_pages: 1, total: 0 }} search={{ value: "zzz", onChange: () => {} }} settings={settings} onSettings={() => {}} page={1} onPage={() => {}} renderCard={(f) => <li key={f}>{f}</li>} />,
    );
    expect(screen.getByText("Not found")).toBeInTheDocument();
  });
});

describe("columns on a wide window", () => {
  const widen = (px: number) => {
    Object.defineProperty(window, "innerWidth", { value: px, configurable: true });
    act(() => void window.dispatchEvent(new Event("resize")));
  };
  const columnsOf = () => (screen.getAllByRole("list")[0] as HTMLElement).style.gridTemplateColumns;
  afterEach(() => {
    localStorage.clear();
    widen(1024);
  });

  test("a normal window keeps the grid's own columns, a wide one offers Auto and numbers, remembered per width", async () => {
    const user = userEvent.setup();
    render(<Held />);
    expect(columnsOf()).toBe("repeat(4, minmax(0, 1fr))"); // 1024 px: as it always was
    expect(screen.getAllByLabelText("Columns test top")[0]).toHaveValue("4");
    widen(1920);
    const select = screen.getAllByLabelText("Columns test top")[0];
    expect(select).toHaveValue("auto");
    expect(within(select).getByRole("option", { name: /^Auto \(\d+\)$/ })).toBeInTheDocument();
    await user.selectOptions(select, "10");
    expect(columnsOf()).toBe("repeat(10, minmax(0, 1fr))");
    // Per page offers whole rows of the columns shown (10 here), and still sends the grid's own 4 columns to the server.
    cleanup();
    const settingsSeen = vi.fn();
    render(<CardGrid items={names} keyOf={(f) => f} settings={{ ...settings, per_page: 20 }} onSettings={(a, b) => settingsSeen(a, b)} page={1} onPage={() => {}} where="t2" renderCard={(f) => <li key={f}>{f}</li>} />);
    const sizes = within(screen.getAllByLabelText("Per page t2 top")[0]).getAllByRole("option").map((o) => Number(o.textContent));
    expect(sizes.every((n) => n % 10 === 0 || n === 20)).toBe(true);
    await user.selectOptions(screen.getAllByLabelText("Per page t2 top")[0], "40");
    expect(settingsSeen).toHaveBeenCalledWith(40, 4);
    cleanup();
    render(<Held />);
    widen(2560); // a very wide window has its own memory
    expect(screen.getAllByLabelText("Columns test top")[0]).toHaveValue("auto");
    widen(1920);
    expect(columnsOf()).toBe("repeat(10, minmax(0, 1fr))"); // back at the first width: what was chosen there
    widen(1024);
    expect(columnsOf()).toBe("repeat(4, minmax(0, 1fr))"); // shrunk: the grid's own setting again
  });
});
