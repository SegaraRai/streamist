/*
 * Geometry helpers for the image viewer. Images are centered in the stage, translated by `offset`,
 * and scaled around their center. A scale of 1 renders one image pixel per CSS pixel.
 */

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface View {
  scale: number;
  offset: Point;
}

/** Maximum zoom factor above 1:1 actual size. */
export const MAX_SCALE = 16;

/** Media-service format names that browsers can decode directly. */
const VIEWABLE_FORMATS: ReadonlySet<string> = new Set([
  "jpeg",
  "png",
  "webp",
  "gif",
  "bmp",
  "avif",
  "ico",
]);

/** Returns whether an original image in `format` can be displayed directly without an encoded rendition. */
export function isViewableFormat(format: string | null | undefined): boolean {
  return format !== null && format !== undefined && VIEWABLE_FORMATS.has(format.toLowerCase());
}

/** Returns the scale that fits the entire image inside the stage without upscaling small images. */
export function fitScale(image: Size, stage: Size): number {
  if (image.width <= 0 || image.height <= 0 || stage.width <= 0 || stage.height <= 0) {
    return 1;
  }
  return Math.min(1, stage.width / image.width, stage.height / image.height);
}

/**
 * Returns the minimum allowed zoom scale: 90% of the fitted scale (leaving a margin around large
 * images) or 0.5x for smaller images.
 */
export function minScale(image: Size, stage: Size): number {
  return Math.min(fitScale(image, stage) * 0.9, 0.5);
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** Clamps pan offset so axes smaller than the stage stay centered and larger axes cover the stage. */
export function clampOffset(image: Size, stage: Size, scale: number, offset: Point): Point {
  const spareX = Math.max(0, (image.width * scale - stage.width) / 2);
  const spareY = Math.max(0, (image.height * scale - stage.height) / 2);
  return {
    x: spareX > 0 ? clamp(offset.x, -spareX, spareX) : 0,
    y: spareY > 0 ? clamp(offset.y, -spareY, spareY) : 0,
  };
}

/**
 * Computes the new view after zooming to `scale` while keeping `focus` (relative to the stage
 * center) stationary under the pointer.
 */
export function zoomAt(image: Size, stage: Size, view: View, scale: number, focus: Point): View {
  const next = clamp(scale, minScale(image, stage), Math.max(MAX_SCALE, fitScale(image, stage)));
  const ratio = next / view.scale;
  return {
    scale: next,
    offset: clampOffset(image, stage, next, {
      x: focus.x - (focus.x - view.offset.x) * ratio,
      y: focus.y - (focus.y - view.offset.y) * ratio,
    }),
  };
}

/** Returns the centered view that fits the entire image inside the stage. */
export function fittedView(image: Size, stage: Size): View {
  return { scale: fitScale(image, stage), offset: { x: 0, y: 0 } };
}

/** Returns whether `view` is within floating-point tolerance of the fitted scale. */
export function isFitted(image: Size, stage: Size, view: View): boolean {
  return Math.abs(view.scale - fitScale(image, stage)) < 1e-3;
}
