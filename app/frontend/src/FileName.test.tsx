import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import FileName from "./FileName";

test("a short name is shown whole, the full name is the hover text", () => {
  render(<FileName name="a.png" />);
  const el = screen.getByTestId("file-name");
  expect(el).toHaveTextContent("a.png");
  expect(el).toHaveAttribute("title", "a.png");
  expect(el.querySelector(".file-name-tail")).toHaveTextContent("");
});

test("a long name keeps its last characters in a part that does not shrink", () => {
  const name = "2026-12-21_10-04-33_camera-m13-podvozek-peaq-feat-07_frame_000123.png";
  render(<FileName name={name} />);
  const el = screen.getByTestId("file-name");
  expect(el).toHaveAttribute("title", name);
  expect(el.querySelector(".file-name-tail")?.textContent).toBe(name.slice(-10));
  expect(el.textContent).toBe(name);
});
