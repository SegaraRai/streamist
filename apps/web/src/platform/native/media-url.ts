import type { MediaPurpose } from "@streamist/client/media";

const NATIVE_MEDIA_ORIGIN = "http://streamist-media.localhost";
const IMAGE_PATH = /^\/media\/image\/[A-Za-z0-9_-]+$/;

/** The path of a media file, such as `/media/image/{id}`, in any URL a page loads it through. */
export function mediaPath(url: string): string {
  const { pathname } = new URL(url);
  return pathname.slice(pathname.lastIndexOf("/media/"));
}

/** Maps an image to the host protocol, under the scope `prefix` the host answers it for. */
export function resolveNativeMediaUrl(
  source: string,
  purpose: MediaPurpose,
  prefix: string,
): string {
  if (purpose !== "image") {
    return source;
  }
  try {
    const sourceUrl = new URL(source);
    if (
      sourceUrl.protocol !== "https:" ||
      !IMAGE_PATH.test(sourceUrl.pathname) ||
      sourceUrl.search ||
      sourceUrl.hash
    ) {
      return source;
    }

    // This is an application route, not a filesystem path. Do not use convertFileSrc here:
    // it percent-encodes path separators and previously produced broken (then double-encoded)
    // Android image URLs. The privileged protocol accepts only this literal canonical path.
    return `${NATIVE_MEDIA_ORIGIN}${prefix}${sourceUrl.pathname}`;
  } catch {
    // Relative or malformed input must not be promoted to the privileged native protocol.
    return source;
  }
}
