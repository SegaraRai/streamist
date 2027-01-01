import { expect, it, vi } from "vite-plus/test";

import { planSelection } from "./plan-selection.ts";

const cue = (title: BlobPart = "Disc") =>
  new File(
    ['TITLE "', title, '"\nFILE "disc.wav" WAVE\n  TRACK 01 AUDIO\n    INDEX 01 00:00:00\n'],
    "disc.cue",
  );
const file = (name: string) => new File(["x"], name);
// "漢字" in Shift_JIS reads as other ideographs in GBK.
const unclearTitle = new Uint8Array([0x8a, 0xbf, 0x8e, 0x9a]);

it("plans selected files as separate upload bundles", async () => {
  const files = [cue(), file("disc.wav"), file("disc.flac"), file("bonus.flac"), file("cover.jpg")];
  const [sheet, audio, copy, bonus, cover] = files;
  const choose = vi.fn();
  const { imports, leftOut, copies, spareCueSheets } = await planSelection(files, choose);
  expect(imports.map((planned) => planned.files.map((own) => own.file))).toEqual([
    [sheet, cover, audio],
    [bonus],
  ]);
  expect(new Set(imports.map(({ sourceId }) => sourceId)).size).toBe(2);
  expect(leftOut).toEqual([]);
  expect(copies).toEqual([copy]);
  expect(spareCueSheets).toEqual([]);
  expect(choose).not.toHaveBeenCalled();
});

it("prompts for CUE sheet encoding when detection is ambiguous", async () => {
  const files = [cue(unclearTitle), file("disc.wav")];
  const { imports } = await planSelection(files, () => Promise.resolve("shift_jis"));
  expect(imports[0]!.files[0]).toMatchObject({ kind: "cueSheet", textEncoding: "shift_jis" });
  await expect(planSelection(files, () => Promise.resolve(null))).rejects.toThrow(
    "Import cancelled",
  );
});

it("does not prompt for the encoding of a CUE sheet that a more detailed one replaces", async () => {
  const detailed = new File(
    [
      'TITLE "Disc"\nPERFORMER "Artist"\nFILE "disc.wav" WAVE\n  TRACK 01 AUDIO\n    INDEX 01 00:00:00\n',
    ],
    "disc.tag.cue",
  );
  const unclear = cue(unclearTitle);
  const choose = vi.fn();
  const { imports, spareCueSheets } = await planSelection(
    [unclear, detailed, file("disc.wav")],
    choose,
  );
  expect(imports.map((planned) => planned.files[0]!.file)).toEqual([detailed]);
  expect(spareCueSheets).toEqual([unclear]);
  expect(choose).not.toHaveBeenCalled();
});

it("reports localized errors for invalid selections", async () => {
  await expect(planSelection([file("cover.jpg")], vi.fn())).rejects.toThrow(
    "Select at least one audio file",
  );
  await expect(planSelection([cue(), file("other.wav")], vi.fn())).rejects.toThrow(
    "CUE references an unselected file: disc.wav",
  );
});
