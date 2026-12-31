import { describe, expect, it } from "vite-plus/test";

import { resolveCueReference, separateCueAudioCopies } from "./cue-selection.ts";

const file = (name: string, type = "") => ({ name, type });

describe("CUE file reference resolution", () => {
  it("prefers an exact filename even when another extension has the same stem", () => {
    const exact = file("SIRI-0003.wav", "audio/wav");
    expect(
      resolveCueReference("SIRI-0003.wav", [file("SIRI-0003.flac", "audio/flac"), exact]),
    ).toEqual({ status: "matched", file: exact });
  });

  it("accepts the only same-stem audio file when the extension differs", () => {
    const replacement = file("SIRI-0003.flac", "audio/flac");
    expect(resolveCueReference("SIRI-0003.wav", [replacement])).toEqual({
      status: "matched",
      file: replacement,
    });
  });

  it("reports a missing reference when no candidate exists", () => {
    expect(resolveCueReference("SIRI-0003.wav", [file("cover.jpg", "image/jpeg")])).toEqual({
      status: "missing",
    });
  });

  it("reports all same-stem candidates when the extension fallback is ambiguous", () => {
    const candidates = [file("SIRI-0003.flac", "audio/flac"), file("SIRI-0003.m4a", "audio/mp4")];
    expect(resolveCueReference("SIRI-0003.wav", candidates)).toEqual({
      status: "ambiguous",
      candidates,
    });
  });
});

it("separates copies of CUE audio in other formats from loose audio", () => {
  const [copy, bonus] = [{ name: "Disc.FLAC" }, { name: "bonus.flac" }];
  expect(separateCueAudioCopies([copy, bonus], ["disc.wav"])).toEqual({
    loose: [bonus],
    copies: [copy],
  });
  expect(separateCueAudioCopies([copy, bonus], [])).toEqual({ loose: [copy, bonus], copies: [] });
});
