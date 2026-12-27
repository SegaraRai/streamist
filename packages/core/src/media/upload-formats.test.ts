import { describe, expect, it } from "vite-plus/test";

import { resolveCueReference } from "../cue/cue-selection.ts";
import {
  formatForFilename,
  imageFileAccept,
  imageMediaTypes,
  isUploadMediaType,
  nameFromFilename,
  uploadFileAccept,
  uploadFormat,
  uploadKind,
  uploadMediaType,
} from "./upload-formats.ts";

describe("upload formats", () => {
  it("keeps the file pickers and MCP image types aligned with import detection", () => {
    const images = new Set<string>();
    for (const ext of uploadFileAccept.split(",")) {
      const file = {
        name: "Disc 1/cover" + ext.toUpperCase(),
        type: "",
      };
      const format = formatForFilename(file.name);
      expect(format).toBeDefined();
      expect(uploadFormat(file)).toEqual(format);
      expect(imageFileAccept.split(",").includes(ext)).toBe(format?.kind === "image");
      if (format?.kind === "image") {
        images.add(format.mediaType);
      }
    }
    expect(images).toEqual(new Set(imageMediaTypes));
  });

  it("uses a recognized suffix before a conflicting browser type, then known MIME hints", () => {
    expect(
      uploadFormat({
        name: "disc.TAK",
        type: "image/png",
      }),
    ).toEqual({
      kind: "audio",
      mediaType: "audio/x-tak",
    });
    expect(
      uploadFormat({
        name: "cover.JXL",
        type: "application/octet-stream",
      }),
    ).toEqual({
      kind: "image",
      mediaType: "image/jxl",
    });
    expect(uploadKind({ name: "disc", type: "Audio/FLAC; codecs=flac" })).toBe("audio");
    expect(uploadKind({ name: "disc.CUE", type: "text/plain" })).toBe("cueSheet");
    expect(uploadKind({ name: "disc.log", type: "audio/wav" })).toBe("supplemental");
    expect(uploadKind({ name: "01 Intro.LRC" })).toBe("supplemental");
    expect(formatForFilename("disc.flac/unknown")).toBeUndefined();
    expect(formatForFilename("file.constructor")).toBeUndefined();
  });

  it("never binds same-stem artwork, notes or unknown files as CUE audio", () => {
    const companions = [
      "disc.log",
      "disc.tiff",
      "disc.jxl",
      "disc.heic",
      "disc.pdf",
      "disc.bin",
      "disc.cue",
    ].map((name) => ({ name }));
    expect(resolveCueReference("disc.wav", companions)).toEqual({ status: "missing" });
    for (const ext of ["wv", "ape", "tta", "tak", "aif", "aiff", "oga", "caf", "mka"]) {
      const file = { name: "disc." + ext };
      expect(resolveCueReference("disc.wav", [...companions, file])).toEqual({
        status: "matched",
        file,
      });
    }
  });

  it("derives entity names from filenames without extension, truncated to the length limit", () => {
    expect(nameFromFilename("cover.front.jpg")).toBe("cover.front");
    expect(nameFromFilename(".flac")).toBe(".flac");
    expect(nameFromFilename(`${"a".repeat(600)}.flac`)).toBe("a".repeat(512));
    expect(nameFromFilename("🎵🎵🎵.flac", 2)).toBe("🎵🎵");
  });

  it("restricts resolved upload media types to known formats matching the upload kind", () => {
    expect(uploadMediaType("image", "cover.JPG", "text/html")).toBe("image/jpeg");
    expect(uploadMediaType("supplemental", "notes", "text/plain; charset=utf-8")).toBe(
      "text/plain",
    );
    expect(uploadMediaType("supplemental", "page.html", "text/html")).toBe(
      "application/octet-stream",
    );
    // Extensions belonging to another upload kind do not supply their media type.
    expect(uploadMediaType("supplemental", "cover.png", "image/svg+xml")).toBe(
      "application/octet-stream",
    );
    expect(isUploadMediaType("audio/flac")).toBe(true);
    expect(isUploadMediaType("application/octet-stream")).toBe(true);
    expect(isUploadMediaType("text/html")).toBe(false);
  });
});
