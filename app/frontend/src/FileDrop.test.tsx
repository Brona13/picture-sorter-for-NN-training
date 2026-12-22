import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import FileDrop, { acceptedFiles, useKeepDroppedFilesOnPage } from "./FileDrop";

const file = (name: string) => new File(["x"], name);
const drop = (el: HTMLElement, files: File[]) => fireEvent.drop(el, { dataTransfer: { types: ["Files"], files } });

test("a drop of many files anywhere on the box hands over all the pictures of a known type", () => {
  const onFiles = vi.fn();
  const onRejected = vi.fn();
  render(<FileDrop accept=".jpg,.png" onFiles={onFiles} onRejected={onRejected}><p>inside</p></FileDrop>);
  const files = Array.from({ length: 25 }, (_, i) => file(`p${i}.JPG`));
  drop(screen.getByText("inside"), [...files, file("notes.txt")]);
  expect(onFiles).toHaveBeenCalledTimes(1);
  expect(onFiles.mock.calls[0][0]).toHaveLength(25);
  expect(onRejected).toHaveBeenCalledWith(1);
});

test("it lights up while files are over it, and takes nothing while disabled", () => {
  const onFiles = vi.fn();
  const { rerender } = render(<FileDrop accept=".jpg" onFiles={onFiles}>x</FileDrop>);
  const box = screen.getByTestId("file-drop");
  fireEvent.dragOver(box, { dataTransfer: { types: ["Files"] } });
  expect(box.className).toContain("file-drop-over");
  fireEvent.dragLeave(box);
  expect(box.className).not.toContain("file-drop-over");
  rerender(<FileDrop accept=".jpg" disabled onFiles={onFiles}>x</FileDrop>);
  drop(screen.getByTestId("file-drop"), [file("a.jpg")]);
  expect(onFiles).not.toHaveBeenCalled();
});

test("a file dropped elsewhere on the page is not opened by the browser", () => {
  function Page() {
    useKeepDroppedFilesOnPage();
    return <p>page</p>;
  }
  render(<Page />);
  const dropped = new Event("drop", { cancelable: true }) as Event & { dataTransfer: unknown };
  dropped.dataTransfer = { types: ["Files"] };
  window.dispatchEvent(dropped);
  expect(dropped.defaultPrevented).toBe(true);
  const text = new Event("drop", { cancelable: true }) as Event & { dataTransfer: unknown };
  text.dataTransfer = { types: ["text/plain"] };
  window.dispatchEvent(text);
  expect(text.defaultPrevented).toBe(false); // other drags (the chain palette) are left alone
});

test("acceptedFiles keeps the order and ignores the case", () => {
  expect(acceptedFiles([file("b.PNG"), file("a.txt"), file("c.jpg")], ".png,.jpg").map((f) => f.name)).toEqual(["b.PNG", "c.jpg"]);
});
