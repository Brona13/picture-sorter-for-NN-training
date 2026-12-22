import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { ChainNode } from "../api";
import PictureSourceSection from "./PictureSourceSection";

afterEach(() => vi.unstubAllGlobals());
const roi = (through: ChainNode["through"]) => ({ id: "roi:classifier", ref: "classifier", through }) as ChainNode;

test("nothing shows without a Picture edits box behind the Dedup box", () => {
  const { container } = render(<PictureSourceSection camera="camA" roi={roi(null)} onChanged={() => {}} onError={() => {}} />);
  expect(container).toBeEmptyDOMElement();
});

test("the cut-out is the default and the whole picture can be chosen, and back", async () => {
  const calls: { url: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init?.body)) });
    return new Response("{}");
  }));
  const onChanged = vi.fn();
  const { rerender } = render(<PictureSourceSection camera="camA" roi={roi({ box: "crop:1", via: "dedup:3", whole: false })} onChanged={onChanged} onError={() => {}} />);
  expect(screen.getByLabelText(/only the cut-out of Picture edits 1 \(through Dedup 3\)/)).toBeChecked();
  await userEvent.click(screen.getByLabelText("the whole picture"));
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  expect(calls[0]).toEqual({ url: "/api/cameras/camA/rois/classifier/input", body: { whole: true } });
  rerender(<PictureSourceSection camera="camA" roi={roi({ box: "crop:1", via: "dedup:3", whole: true })} onChanged={onChanged} onError={() => {}} />);
  expect(screen.getByLabelText("the whole picture")).toBeChecked();
  await userEvent.click(screen.getByLabelText(/only the cut-out/));
  await waitFor(() => expect(calls[1].body).toEqual({ whole: false }));
});
