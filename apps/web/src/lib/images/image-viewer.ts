/*
 * Geometry of the image viewer: the image sits centred in the stage, moved by an offset and
 * scaled about its centre. Scale 1 shows one image pixel per CSS pixel.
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

/** How far the viewer zooms in past actual size. */
export const MAX_SCALE = 16;

/** Formats a browser can show directly, as the media service names them. */
const VIEWABLE_FORMATS: ReadonlySet<string> = new Set([
  "jpeg",
  "png",
  "webp",
  "gif",
  "bmp",
  "avif",
  "ico",
]);

/** Whether an original in `format` can be shown as it is, without its encoded rendition. */
export function isViewableFormat(format: string | null | undefined): boolean {
  return format !== null && format !== undefined && VIEWABLE_FORMATS.has(format.toLowerCase());
}

/** The scale that shows the whole image in the stage, never enlarging a small one. */
export function fitScale(image: Size, stage: Size): number {
  if (image.width <= 0 || image.height <= 0 || stage.width <= 0 || stage.height <= 0) {
    return 1;
  }
  return Math.min(1, stage.width / image.width, stage.height / image.height);
}

/**
 * The smallest scale the viewer allows: a little under the fitted one, which leaves a margin
 * around the image, or half of a smaller image's size.
 */
export function minScale(image: Size, stage: Size): number {
  return Math.min(fitScale(image, stage) * 0.9, 0.5);
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** Keeps the image over the stage: centred along an axis it fits in, covering it along others. */
export function clampOffset(image: Size, stage: Size, scale: number, offset: Point): Point {
  const spareX = Math.max(0, (image.width * scale - stage.width) / 2);
  const spareY = Math.max(0, (image.height * scale - stage.height) / 2);
  return {
    x: spareX > 0 ? clamp(offset.x, -spareX, spareX) : 0,
    y: spareY > 0 ? clamp(offset.y, -spareY, spareY) : 0,
  };
}

/**
 * The view after scaling to `scale` with `focus` (relative to the stage centre) kept still, so
 * that what is under the pointer stays under it.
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

/** The view that shows the whole image. */
export function fittedView(image: Size, stage: Size): View {
  return { scale: fitScale(image, stage), offset: { x: 0, y: 0 } };
}

/** Whether a view is (about) the fitted one. */
export function isFitted(image: Size, stage: Size, view: View): boolean {
  return Math.abs(view.scale - fitScale(image, stage)) < 1e-3;
}
