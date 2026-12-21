import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import DataTable, { DataColumn } from "./DataTable";

type Row = { id: string; name: string; n: number };
const rows: Row[] = [
  { id: "a", name: "alpha", n: 3 },
  { id: "b", name: "beta", n: 12 },
];
const columns: DataColumn<Row>[] = [
  { key: "name", header: "Name", rowHeader: true, cell: (r) => r.name },
  { key: "n", header: "Count", num: true, cell: (r) => r.n, cellClass: (r) => (r.n > 10 ? "picked" : undefined) },
];

test("it draws a header row and one row per item, named for screen readers", () => {
  render(<DataTable label="Things" rows={rows} rowKey={(r) => r.id} columns={columns} />);
  const table = screen.getByRole("table", { name: "Things" });
  expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Name", "Count"]);
  expect(within(table).getAllByRole("row")).toHaveLength(3);
  expect(within(table).getByRole("rowheader", { name: "alpha" })).toBeInTheDocument();
});

test("number columns are right-aligned by class and a cell can carry its own class", () => {
  render(<DataTable label="Things" rows={rows} rowKey={(r) => r.id} columns={columns} rowClass={(r) => (r.id === "a" ? "first" : undefined)} />);
  expect(screen.getByRole("columnheader", { name: "Count" })).toHaveClass("num");
  expect(screen.getByRole("cell", { name: "3" })).toHaveClass("num");
  expect(screen.getByRole("cell", { name: "3" })).not.toHaveClass("picked");
  expect(screen.getByRole("cell", { name: "12" })).toHaveClass("num", "picked");
  expect(screen.getByRole("cell", { name: "3" }).closest("tr")).toHaveClass("first");
});

test("with no rows it still shows the header", () => {
  render(<DataTable label="Empty" rows={[]} rowKey={(r: Row) => r.id} columns={columns} />);
  expect(screen.getAllByRole("columnheader")).toHaveLength(2);
  expect(screen.getAllByRole("row")).toHaveLength(1);
});
