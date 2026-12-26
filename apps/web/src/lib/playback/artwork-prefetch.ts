import type { Track } from "@streamist/client";
import { pickArtworkSource } from "@streamist/core/library";

const MAX_CACHE_ENTRIES = 16;
const SMTC_MAX_DIMENSION = 512;

/**
 * Prefetches artwork for the current and neighboring tracks into the browser cache, and on
 * Windows native converts AVIF artwork to a compact JPEG data URL for SMTC (which otherwise
 * requires the Windows AV1 Video Extension).
 */
export class ArtworkPrefetcher {
  readonly #prefetched = new Set<string>();
  readonly #converted = new Map<string, string>();
  readonly #inFlight = new Set<string>();

  /** Returns the converted JPEG data URL if already cached for `track`. */
  convertedFor(track: Track | null | undefined): string | undefined {
    const id = track?.artwork?.id;
    return id ? this.#converted.get(id) : undefined;
  }

  /** Returns the converted JPEG data URL of an artwork. */
  converted(id: string): string | undefined {
    return this.#converted.get(id);
  }

  /**
   * Warms the browser image cache for `tracks` and, when `convertForSmtc` is set, converts their
   * artwork to a JPEG data URL. `onConverted` is called with the artwork ID once ready.
   */
  prefetch(
    tracks: readonly (Track | null | undefined)[],
    options: {
      convertForSmtc?: boolean;
      onConverted?: (artworkId: string) => void;
    } = {},
  ): void {
    if (typeof Image === "undefined") {
      return;
    }
    for (const track of tracks) {
      const artwork = track?.artwork;
      const source = artwork ? pickArtworkSource(artwork.sources, 640) : undefined;
      if (!artwork || !source) {
        continue;
      }
      const id = artwork.id;
      if (!this.#prefetched.has(id)) {
        this.#rememberPrefetched(id);
        const preload = new Image();
        preload.decoding = "async";
        preload.src = source.src;
      }
      if (
        options.convertForSmtc &&
        !this.#converted.has(id) &&
        !this.#inFlight.has(id) &&
        typeof document !== "undefined"
      ) {
        this.#inFlight.add(id);
        void convertImageToJpegDataUrl(source.src, SMTC_MAX_DIMENSION)
          .then((dataUrl) => {
            if (dataUrl) {
              this.#rememberConverted(id, dataUrl);
              options.onConverted?.(id);
            }
          })
          .finally(() => {
            this.#inFlight.delete(id);
          });
      }
    }
  }

  #rememberPrefetched(id: string): void {
    this.#prefetched.add(id);
    if (this.#prefetched.size > MAX_CACHE_ENTRIES * 2) {
      const oldest = this.#prefetched.values().next().value;
      if (oldest) {
        this.#prefetched.delete(oldest);
      }
    }
  }

  #rememberConverted(id: string, dataUrl: string): void {
    this.#converted.delete(id);
    this.#converted.set(id, dataUrl);
    if (this.#converted.size > MAX_CACHE_ENTRIES) {
      const oldest = this.#converted.keys().next().value;
      if (oldest) {
        this.#converted.delete(oldest);
      }
    }
  }
}

async function convertImageToJpegDataUrl(src: string, maxSide: number): Promise<string | null> {
  try {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    await new Promise<void>((resolve, reject) => {
      img.addEventListener(
        "load",
        () => {
          resolve();
        },
        { once: true },
      );
      img.addEventListener(
        "error",
        () => {
          reject(new Error("Image load failed"));
        },
        { once: true },
      );
      img.src = src;
    });
    const naturalWidth = img.naturalWidth;
    const naturalHeight = img.naturalHeight;
    if (!naturalWidth || !naturalHeight) {
      return null;
    }
    const scale = Math.min(1, maxSide / Math.max(naturalWidth, naturalHeight));
    const width = Math.max(1, Math.round(naturalWidth * scale));
    const height = Math.max(1, Math.round(naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return null;
    }
    ctx.drawImage(img, 0, 0, width, height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.9);
    return dataUrl.startsWith("data:image/jpeg;base64,") ? dataUrl : null;
  } catch {
    return null;
  }
}
