import { describe, expect, it } from "vite-plus/test";

import type { UploadIntent } from "#lib/offline/db.ts";

import { inUploadOrder, nextUpload, plannedIntents, uploadedImports } from "./upload-plan.ts";

const file = (name: string) => new File(["x"], name);
let ids = 0;
const plan = (sourceId: string, createdAt: string, names: string[], cue = false) =>
  plannedIntents(
    {
      sourceId,
      files: names.map((name, index) =>
        cue && index
          ? {
              file: file(name),
              kind: "audio",
              cueReference: { cueFileIndex: index - 1, cueFileName: name },
            }
          : { file: file(name), kind: cue ? "cueSheet" : "audio" },
      ),
    },
    () => String((ids += 1)),
    createdAt,
  );
const complete = (intent: UploadIntent): UploadIntent => ({
  ...intent,
  status: "completed",
  sourceFileId: `file-${intent.filename}`,
});
const none = new Set<string>();

describe("upload plan", () => {
  it("uploads the files of an import in order, and imports as they were added", () => {
    const later = plan("b", "2026-01-02", ["3.flac"]);
    const first = plan("a", "2026-01-01", ["1.flac", "2.flac"]);
    const intents = [...later, ...first.toReversed()];
    expect(intents.toSorted(inUploadOrder).map(({ filename }) => filename)).toEqual([
      "1.flac",
      "2.flac",
      "3.flac",
    ]);
    expect(nextUpload(intents, none)?.filename).toBe("1.flac");
    expect(nextUpload(intents, new Set([first[0]!.id]))?.filename).toBe("2.flac");
  });

  it("holds audio back until its CUE sheet is uploaded, and goes on with other imports", () => {
    const [cue, audio] = plan("a", "2026-01-01", ["disc.cue", "disc.flac"], true) as [
      UploadIntent,
      UploadIntent,
    ];
    const other = plan("b", "2026-01-02", ["other.flac"]);
    expect(nextUpload([cue, audio, ...other], none)?.filename).toBe("disc.cue");
    const paused = { ...cue, status: "paused" as const };
    expect(nextUpload([paused, audio, ...other], none)?.filename).toBe("other.flac");
  });

  it("commits an import only once every file of it is there", () => {
    const [one, two] = plan("a", "2026-01-01", ["1.flac", "2.flac"]) as [
      UploadIntent,
      UploadIntent,
    ];
    expect(uploadedImports([complete(one), two])).toEqual([]);
    expect(uploadedImports([complete(one), { ...two, status: "failed" }])).toEqual([]);
    const files = [complete(one), complete(two)];
    expect(uploadedImports(files)).toEqual([
      { sourceId: "a", sourceFileIds: ["file-1.flac", "file-2.flac"] },
    ]);
    expect(uploadedImports(files.map((intent) => ({ ...intent, bundleCommitted: true })))).toEqual(
      [],
    );
  });

  it("does not commit a source without audio", () => {
    const [cue] = plan("a", "2026-01-01", ["disc.cue"], true);
    expect(uploadedImports([complete(cue!)])).toEqual([]);
  });
});
