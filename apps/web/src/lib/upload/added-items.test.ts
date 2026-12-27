import { expect, it } from "vite-plus/test";

import { withUploads } from "./added-items.ts";
import type { FileUpload } from "./file-uploads.svelte.ts";

const upload = (id: string, status: FileUpload["status"]) => ({ id, status }) as FileUpload;
const items = [{ id: "a" }, { id: "b" }, { id: "c" }];

it("lists what is being added first, and leaves what it became in its place", () => {
  const uploads = [upload("1", "done"), upload("2", "uploading"), upload("3", "done")];
  const listed = withUploads(items, uploads, ({ id }) =>
    id === "1" ? { id: "b" } : id === "3" ? { id: "deleted since" } : undefined,
  );
  expect(listed.map(({ key, item }) => [key, item?.id])).toEqual([
    ["1", "b"],
    ["2", undefined],
    ["a", "a"],
    ["c", "c"],
  ]);
});

it("shows an image that came before its upload heard of it once", () => {
  const listed = withUploads(items, [upload("1", "processing")], () => ({ id: "c" }));
  expect(listed.map(({ item }) => item?.id)).toEqual(["c", "a", "b"]);
});
