import { describe, expect, it } from "vite-plus/test";

import { integratedLoudness, mergeLoudnessHistograms } from "./audio-analysis.ts";

const bin = (lufs: number) => Math.floor((lufs + 70) * 10);

describe("integratedLoudness", () => {
  it("gates quiet blocks relative to the mean", () => {
    // 600 blocks at about -23 LUFS and 200 at -36: the quiet ones fall below the gate.
    const loudness = integratedLoudness([
      [bin(-36), 200],
      [bin(-23), 600],
    ]);
    expect(loudness).toBeCloseTo(-22.95, 1);
  });

  it("has no loudness without blocks", () => {
    expect(integratedLoudness([])).toBeNull();
  });
});

describe("mergeLoudnessHistograms", () => {
  it("adds counts per bin in bin order", () => {
    expect(
      mergeLoudnessHistograms([
        [
          [10, 2],
          [400, 1],
        ],
        [
          [5, 1],
          [400, 3],
        ],
      ]),
    ).toEqual([
      [5, 1],
      [10, 2],
      [400, 4],
    ]);
  });
});
