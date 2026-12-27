import { describe, expect, it } from "vite-plus/test";

import { clampOffset, fitScale, isViewableFormat, minScale, zoomAt } from "./image-viewer.ts";

const stage = { width: 1000, height: 800 };

describe("fitScale", () => {
  it("shrinks a large image to fit the stage", () => {
    expect(fitScale({ width: 4000, height: 2000 }, stage)).toBe(0.25);
    expect(fitScale({ width: 1000, height: 1600 }, stage)).toBe(0.5);
  });

  it("does not enlarge a small image", () => {
    expect(fitScale({ width: 300, height: 300 }, stage)).toBe(1);
  });
});

describe("minScale", () => {
  it("allows zooming out to half size for an image that fits the stage", () => {
    expect(minScale({ width: 300, height: 300 }, stage)).toBe(0.5);
  });

  it("allows zooming out slightly below the fitted scale for a large image", () => {
    expect(minScale({ width: 4000, height: 2000 }, stage)).toBe(0.225);
  });
});

describe("clampOffset", () => {
  it("centres an axis that fits", () => {
    expect(clampOffset({ width: 400, height: 400 }, stage, 1, { x: 50, y: -50 })).toEqual({
      x: 0,
      y: 0,
    });
  });

  it("keeps a larger image covering the stage", () => {
    expect(clampOffset({ width: 3000, height: 3000 }, stage, 1, { x: 5000, y: -5000 })).toEqual({
      x: 1000,
      y: -1100,
    });
  });
});

describe("zoomAt", () => {
  const image = { width: 4000, height: 3200 };

  it("keeps the focal point under the pointer stationary", () => {
    const view = zoomAt(image, stage, { scale: 0.25, offset: { x: 0, y: 0 } }, 1, {
      x: 100,
      y: 50,
    });
    expect(view.scale).toBe(1);
    // Image point under the pointer before: (100 - 0) / 0.25 = 400 from the centre; after it is
    // at 400 * 1 + offset = 100.
    expect(view.offset).toEqual({ x: -300, y: -150 });
  });

  it("clamps scale to minScale and MAX_SCALE", () => {
    expect(
      zoomAt(image, stage, { scale: 1, offset: { x: 0, y: 0 } }, 100, { x: 0, y: 0 }).scale,
    ).toBe(16);
    expect(
      zoomAt(image, stage, { scale: 1, offset: { x: 0, y: 0 } }, 0.01, { x: 0, y: 0 }).scale,
    ).toBe(0.225);
  });
});

describe("isViewableFormat", () => {
  it("accepts browser-decodable formats and rejects unsupported formats", () => {
    expect(isViewableFormat("jpeg")).toBe(true);
    expect(isViewableFormat("PNG")).toBe(true);
    expect(isViewableFormat("tiff")).toBe(false);
    expect(isViewableFormat("heif")).toBe(false);
    expect(isViewableFormat(null)).toBe(false);
  });
});
