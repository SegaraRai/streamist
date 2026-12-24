import { collectionKey } from "#lib/library/collection-ref.ts";

const collectionGridPaths = {
  album: new Set(["/", "/albums"]),
  artist: new Set(["/artists"]),
  playlist: new Set(["/playlists"]),
} as const;

type CollectionKind = keyof typeof collectionGridPaths;

export function detailCollectionTarget(pathname: string | undefined): string | null {
  const match = pathname?.match(/^\/(albums|artists|playlists)\/([^/]+)$/);
  if (!match) {
    return null;
  }

  const kind = match[1]?.slice(0, -1) as CollectionKind | undefined;
  const encodedId = match[2];
  if (!kind || !encodedId) {
    return null;
  }

  try {
    return collectionKey({
      kind,
      id: decodeURIComponent(encodedId),
    });
  } catch {
    return null;
  }
}

function isCollectionGrid(pathname: string | undefined, target: string): boolean {
  const separator = target.indexOf(":");
  const kind = target.slice(0, separator) as CollectionKind;
  return separator > 0 && pathname !== undefined && collectionGridPaths[kind]?.has(pathname);
}

/**
 * Restores the selected collection when browser history crosses the boundary
 * between an artwork grid and that collection's detail page.
 */
export function collectionHistoryTransitionTarget(
  fromPathname: string | undefined,
  toPathname: string | undefined,
): string | null {
  const sourceDetail = detailCollectionTarget(fromPathname);
  if (sourceDetail && isCollectionGrid(toPathname, sourceDetail)) {
    return sourceDetail;
  }

  const destinationDetail = detailCollectionTarget(toPathname);
  if (destinationDetail && isCollectionGrid(fromPathname, destinationDetail)) {
    return destinationDetail;
  }

  return null;
}
