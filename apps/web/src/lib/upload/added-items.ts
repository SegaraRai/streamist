import type { FileUpload } from "./file-uploads.svelte.ts";

/** List entry representing either a stored library item or an in-progress upload. */
export type AddedItem<Item> =
  | { key: string; item: Item; upload?: undefined }
  | { key: string; upload: FileUpload; item?: undefined };

/**
 * Prepends active uploads ahead of stored `items`. Once an upload completes, its slot is replaced
 * in place by the resulting library item until the upload is settled, preventing layout jumps.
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
    // Completed uploads with no matching library item were deleted after creation.
  }
  return [
    ...front,
    ...items.flatMap((item) => (byId.has(item.id) ? [{ key: item.id, item }] : [])),
  ];
}
