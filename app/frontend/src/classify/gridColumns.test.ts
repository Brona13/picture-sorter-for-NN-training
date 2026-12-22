import { afterEach, expect, test } from "vitest";
import { autoColumns, readColumnMemory, rememberColumns, widthClass } from "./gridColumns";

afterEach(() => localStorage.clear());

test("window widths fall in four classes", () => {
  expect([900, 1099, 1100, 1599, 1600, 2199, 2200, 3840].map(widthClass)).toEqual(["narrow", "narrow", "normal", "normal", "wide", "wide", "xwide", "xwide"]);
});

test("Auto gives as many columns as the room allows, between 2 and 16", () => {
  expect(autoColumns(300)).toBe(2);
  expect(autoColumns(1400)).toBe(5);
  expect(autoColumns(2400)).toBe(10);
  expect(autoColumns(9000)).toBe(16);
});

test("the choice is remembered for a wide class on its own, and a bad stored value is ignored", () => {
  rememberColumns("wide", 8);
  rememberColumns("xwide", "auto");
  expect(readColumnMemory()).toEqual({ wide: 8, xwide: "auto" });
  localStorage.setItem("grid-columns", JSON.stringify({ wide: 7, xwide: "x" }));
  expect(readColumnMemory()).toEqual({});
  localStorage.setItem("grid-columns", "not json");
  expect(readColumnMemory()).toEqual({});
});
