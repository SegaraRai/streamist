import { formatForFilename, uploadKind } from "@streamist/core/media";

export function groupUploadSelection<
  T extends { name: string; type?: string; webkitRelativePath?: string },
>(files: readonly T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const file of files) {
    const path = file.webkitRelativePath ?? "";
    const folder = path.slice(0, path.lastIndexOf("/") + 1);
    if (
      folder &&
      (path.split("/").some((part) => part.startsWith(".")) ||
        (uploadKind(file) === "supplemental" && !formatForFilename(file.name)))
    ) {
      continue;
    }
    const group = groups.get(folder) ?? [];
    group.push(file);
    groups.set(folder, group);
  }
  return [...groups]
    .filter(
      ([folder, group]) =>
        !folder ||
        group.some((file) => uploadKind(file) === "audio" || uploadKind(file) === "cueSheet"),
    )
    .map(([, group]) => group);
}
