import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import ThumbSlot from "./ThumbSlot";

const picture = () => new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" });

function setup(thumb = "") {
  const onChange = vi.fn();
  const convert = vi.fn(async () => "NEWPIC");
  render(<ThumbSlot label="camA" kind="dataset" thumb={thumb} placeholder="/ph.jpg" width={44} height={44} convert={convert} onChange={onChange} />);
  return { onChange, convert };
}

test("clicking opens a dialog; a file from the disk is shown and only an Accept changes the picture", async () => {
  const user = userEvent.setup();
  const { onChange, convert } = setup();
  await user.click(screen.getByRole("button", { name: "Thumbnail of camA" }));
  expect(screen.getByRole("dialog", { name: "Picture of camA" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Accept" })).toBeDisabled();
  await user.upload(screen.getByLabelText("Choose a picture file"), picture());
  expect(await screen.findByAltText("Chosen picture")).toBeInTheDocument();
  expect(convert).toHaveBeenCalledTimes(1);
  expect(onChange).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Accept" }));
  expect(onChange).toHaveBeenCalledWith("NEWPIC");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("Cancel and Escape leave the picture as it was", async () => {
  const user = userEvent.setup();
  const { onChange } = setup("OLD");
  await user.click(screen.getByRole("button", { name: "Thumbnail of camA" }));
  await user.upload(screen.getByLabelText("Choose a picture file"), picture());
  await screen.findByAltText("Chosen picture");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Thumbnail of camA" }));
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

test("a picture pasted while the dialog is open is shown; pasting with it closed does nothing", async () => {
  const user = userEvent.setup();
  const { convert } = setup();
  const paste = () => {
    const e = new Event("paste", { bubbles: true, cancelable: true }) as Event & { clipboardData?: unknown };
    e.clipboardData = { files: [picture()], items: [] };
    document.body.dispatchEvent(e);
  };
  paste();
  expect(convert).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Thumbnail of camA" }));
  paste();
  expect(await screen.findByAltText("Chosen picture")).toBeInTheDocument();
  expect(convert).toHaveBeenCalledTimes(1);
});

test("a picture dropped on the small area opens the dialog with it shown", async () => {
  const { convert } = setup();
  fireEvent.drop(screen.getByRole("button", { name: "Thumbnail of camA" }), { dataTransfer: { files: [picture()], types: ["Files"], items: [], getData: () => "" } });
  expect(await screen.findByRole("dialog")).toBeInTheDocument();
  await waitFor(() => expect(convert).toHaveBeenCalled());
  expect(await screen.findByAltText("Chosen picture")).toBeInTheDocument();
});

test("the placeholder can be chosen back, and a failed conversion is shown", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  const convert = vi.fn(async () => {
    throw new Error("That is not a picture I can read.");
  });
  render(<ThumbSlot label="camA" kind="collection" thumb="OLD" placeholder="/ph.png" width={54} height={36} convert={convert} onChange={onChange} />);
  await user.click(screen.getByRole("button", { name: "Thumbnail of camA" }));
  await user.upload(screen.getByLabelText("Choose a picture file"), picture());
  expect(await screen.findByRole("alert")).toHaveTextContent("not a picture");
  await user.click(screen.getByRole("button", { name: "Use the placeholder" }));
  await user.click(screen.getByRole("button", { name: "Accept" }));
  expect(onChange).toHaveBeenCalledWith("");
});
