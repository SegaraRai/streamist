import type { FileUpload } from "./file-uploads.svelte.ts";

/** An entry of a list: a stored item, or a file that is to become one. */
export type AddedItem<Item> =
  | { key: string; item: Item; upload?: undefined }
  | { key: string; upload: FileUpload; item?: undefined };

/**
 * A list of items with the files being added to it in front. One that is done gives its place to
 * the item it became, which stays there until the upload is let go of, so that nothing jumps.
 */
export function withUploads<Item extends { id: string }>(
  items: readonly Item[],
  uploads: readonly FileUpload[],
  resultOf: (upload: FileUpload) => { id: string } | undefined,
): AddedItem<Item>[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const front: AddedItem<Item>[] = [];
  for (const upload of uploads) {
    const result = resultOf(upload);
    const item = result && byId.get(result.id);
    if (item) {
      byId.delete(item.id);
      front.push({ key: upload.id, item });
    } else if (upload.status !== "done") {
      front.push({ key: upload.id, upload });
    }
    // One that is done without an item was deleted since.
  }
  return [
    ...front,
    ...items.flatMap((item) => (byId.has(item.id) ? [{ key: item.id, item }] : [])),
  ];
}
