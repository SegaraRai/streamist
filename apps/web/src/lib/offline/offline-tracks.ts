import type { ArtworkSource, Collection, Track } from "#lib/types.ts";

import type { OfflineTrack } from "./offline-store";

/** Every size of an image, since the browser chooses among them by where it shows the image. */
export function artworkFiles(artwork: ArtworkSource | undefined): string[] {
  if (!artwork) {
    return [];
  }
  const sized = (artwork.srcset ?? "").split(", ").map((source) => source.split(" ")[0] ?? "");
  return [...new Set([artwork.src, ...sized])].filter(Boolean);
}

/** Finds tracks of a library with the files that saving them offline stores. */
export function offlineTracks({
  tracks,
  collections,
}: {
  tracks: readonly Track[];
  collections: readonly Collection[];
}): (id: string) => OfflineTrack | undefined {
  const library = new Map(tracks.map((track) => [track.id, track]));
  const imagesOfTrack = new Map<string, Set<string>>();
  for (const { artwork, trackIds } of collections) {
    const files = artworkFiles(artwork);
    for (const id of files.length > 0 ? trackIds : []) {
      const images = imagesOfTrack.get(id) ?? new Set();
      for (const file of files) {
        images.add(file);
      }
      imagesOfTrack.set(id, images);
    }
  }
  return (id) => {
    const track = library.get(id);
    if (!track?.audioUrl) {
      return undefined;
    }
    const { audioUrl, variants } = track;
    return {
      id,
      url: audioUrl,
      bytes: variants?.find((variant) => variant.audioUrl === audioUrl)?.byteSize ?? 0,
      images: [...(imagesOfTrack.get(id) ?? [])].toSorted(),
    };
  };
}
