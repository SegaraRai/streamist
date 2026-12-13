export type MediaPurpose = "image" | "audio" | "download";

export type MediaUrlResolver = (source: string, purpose: MediaPurpose) => string;

let resolvePlatformMediaUrl: MediaUrlResolver = (source) => source;

/** Installs the narrow platform adapter used to present authenticated media. */
export function installMediaUrlResolver(resolver: MediaUrlResolver): void {
  resolvePlatformMediaUrl = resolver;
}

/** Web is intentionally a no-op; native may map selected media to a trusted protocol. */
export function resolveMediaUrl(source: string, purpose: MediaPurpose): string {
  return resolvePlatformMediaUrl(source, purpose);
}
