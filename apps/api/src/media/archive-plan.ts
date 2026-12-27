import {
  albumAttachments,
  attachmentMediaPath,
  imageMediaPath,
  largestArtworkSource,
  mediaPath,
  primaryArtistId,
  trackMediaPath,
  type MediaQuality,
  type PublicImage,
  type PublicLibraryEntity,
  type PublicTrack,
} from "@streamist/core/library";

/** A stored object a `/media/...` path resolves to. */
export interface ArchiveObject {
  objectKey: string;
  size: number;
  crc32: number | null;
  /** The file's own name, whose extension the archive keeps. */
  filename: string;
  modifiedAt: Date;
}

export interface ArchiveFile extends Omit<ArchiveObject, "filename" | "crc32"> {
  /** The path inside the archive. */
  name: string;
  crc32: number;
}

export interface ArchivePlan {
  /** The archive's file name, `.zip` included. */
  filename: string;
  files: ArchiveFile[];
  /** IDs that matched no visible entity or had no file in the requested quality. */
  missing: string[];
}

// Windows reserves these device names regardless of file extension.
const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu;
const MAX_NAME_LENGTH = 120;

const segmenter = new Intl.Segmenter();

/** Splits text into user-perceived grapheme clusters so truncation never splits a character. */
function graphemes(value: string): string[] {
  return Array.from(segmenter.segment(value), ({ segment }) => segment);
}

/** Sanitizes a single path segment for cross-platform filesystem compatibility. */
export function safeName(value: string): string {
  let name = Array.from(value.normalize("NFC"), (character) => {
    const code = character.codePointAt(0) ?? 0;
    // Strip control characters and Windows-reserved path characters.
    return code < 0x20 || code === 0x7f || '<>:"/\\|?*'.includes(character) ? "_" : character;
  })
    .join("")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .replace(/[. ]+$/u, "");
  if (!name || name === "." || name === "..") {
    name = "_";
  }
  if (RESERVED_NAMES.test(name.replace(/\..*$/u, ""))) {
    name = `_${name}`;
  }
  const characters = graphemes(name);
  if (characters.length > MAX_NAME_LENGTH) {
    const extension = /\.[^.]{1,10}$/u.exec(name)?.[0] ?? "";
    name =
      characters
        .slice(0, MAX_NAME_LENGTH - graphemes(extension).length)
        .join("")
        .trimEnd() + extension;
  }
  return name;
}

function extensionOf(filename: string): string {
  return /\.[^.\\/]{1,10}$/u.exec(filename)?.[0].toLowerCase() ?? "";
}

function trackOrder(left: PublicTrack, right: PublicTrack): number {
  return (
    left.discNumber - right.discNumber ||
    left.trackNumber - right.trackNumber ||
    left.title.localeCompare(right.title)
  );
}

/**
 * Plans a ZIP archive layout for tracks and collections: albums as folders of numbered tracks with
 * artwork (and attachments for originals), artists as folders of albums, and playlists in playlist
 * order. A file shared by multiple tracks (such as a CUE-split disc image) appears once under its
 * original filename.
 */
export function planArchive(
  entities: readonly PublicLibraryEntity[],
  ids: readonly string[],
  quality: MediaQuality,
  resolve: (path: string) => ArchiveObject | null,
): ArchivePlan {
  const byId = new Map<string, PublicLibraryEntity>(entities.map((entity) => [entity.id, entity]));
  const tracks = entities.filter((entity): entity is PublicTrack => entity.entityType === "track");
  const images = entities.filter((entity): entity is PublicImage => entity.entityType === "image");
  const files: ArchiveFile[] = [];
  const missing: string[] = [];
  const usedNames = new Set<string>();
  const usedPaths = new Set<string>();

  const artistName = (credits: readonly { artistId: string; role: string }[]) => {
    const artist = byId.get(primaryArtistId(credits) ?? "");
    return artist?.entityType === "artist" ? artist.name : null;
  };

  const add = (path: string, name: (object: ArchiveObject) => string) => {
    if (usedPaths.has(path)) {
      return true;
    }
    const object = resolve(path);
    if (!object) {
      return false;
    }
    if (object.crc32 === null) {
      throw new Error(`No CRC-32 is recorded for ${object.objectKey}`);
    }
    usedPaths.add(path);
    let candidate = name(object);
    const dot = candidate.lastIndexOf(".");
    const [stem, extension] =
      dot > candidate.lastIndexOf("/")
        ? [candidate.slice(0, dot), candidate.slice(dot)]
        : [candidate, ""];
    for (let copy = 2; usedNames.has(candidate.toLowerCase()); copy++) {
      candidate = `${stem} (${String(copy)})${extension}`;
    }
    usedNames.add(candidate.toLowerCase());
    files.push({
      objectKey: object.objectKey,
      size: object.size,
      crc32: object.crc32,
      modifiedAt: object.modifiedAt,
      name: candidate,
    });
    return true;
  };

  const addArtwork = (folder: string, owner: { type: "album" | "playlist"; id: string }) => {
    const artwork = images.find(
      (image) =>
        image.role === "artwork" && image.owner.type === owner.type && image.owner.id === owner.id,
    );
    // Embedded artwork has no standalone original file; fall back to its largest variant.
    const largest = artwork ? largestArtworkSource(artwork.preview.sources) : undefined;
    const path =
      artwork && (imageMediaPath(artwork, quality) ?? (largest && mediaPath(largest.src)));
    if (path) {
      add(path, (object) => `${folder}cover${extensionOf(object.filename)}`);
    }
  };

  /** Adds tracks numbered as listed; returns whether any had a file. */
  const addTracks = (
    folder: string,
    listed: readonly PublicTrack[],
    number: (track: PublicTrack) => string,
  ) => {
    const sharing = new Map<string, number>();
    for (const track of listed) {
      const path = trackMediaPath(track, quality);
      if (path) {
        sharing.set(path, (sharing.get(path) ?? 0) + 1);
      }
    }
    let found = false;
    for (const track of listed) {
      const path = trackMediaPath(track, quality);
      if (!path) {
        continue;
      }
      found =
        add(path, (object) =>
          (sharing.get(path) ?? 0) > 1
            ? `${folder}${safeName(object.filename)}`
            : `${folder}${safeName(`${number(track)} ${track.title}${extensionOf(object.filename)}`)}`,
        ) || found;
    }
    return found;
  };

  const addAlbum = (folder: string, albumId: string, albumTracks: readonly PublicTrack[]) => {
    const ordered = albumTracks.toSorted(trackOrder);
    const discs = new Set(ordered.map(({ discNumber }) => discNumber)).size > 1;
    const digits = Math.max(2, String(Math.max(0, ...ordered.map((t) => t.trackNumber))).length);
    const found = addTracks(
      folder,
      ordered,
      (track) =>
        `${discs ? `${String(track.discNumber)}-` : ""}${String(track.trackNumber).padStart(digits, "0")}`,
    );
    if (found) {
      addArtwork(folder, {
        type: "album",
        id: albumId,
      });
    }
    if (found && quality === "original") {
      for (const attachment of albumAttachments(entities, albumId)) {
        const path = attachmentMediaPath(attachment);
        if (path) {
          add(path, () => `${folder}${safeName(attachment.name)}`);
        }
      }
    }
    return found;
  };

  const folders: string[] = [];
  for (const id of ids) {
    const entity = byId.get(id);
    let found = false;
    if (entity?.entityType === "track") {
      const path = trackMediaPath(entity, quality);
      found =
        !!path && add(path, (object) => safeName(`${entity.title}${extensionOf(object.filename)}`));
    } else if (entity?.entityType === "album") {
      const artist = artistName(entity.credits);
      const folder = safeName(artist ? `${artist} - ${entity.title}` : entity.title);
      folders.push(folder);
      found = addAlbum(
        `${folder}/`,
        entity.id,
        tracks.filter((track) => track.albumId === entity.id),
      );
    } else if (entity?.entityType === "artist") {
      const folder = safeName(entity.name);
      folders.push(folder);
      const credited = tracks.filter((track) =>
        track.credits.some((credit) => credit.artistId === entity.id),
      );
      const albums = new Map<string, PublicTrack[]>();
      for (const track of credited) {
        albums.set(track.albumId, [...(albums.get(track.albumId) ?? []), track]);
      }
      for (const [albumId, albumTracks] of albums) {
        const album = byId.get(albumId);
        const title = album?.entityType === "album" ? album.title : albumId;
        found = addAlbum(`${folder}/${safeName(title)}/`, albumId, albumTracks) || found;
      }
    } else if (entity?.entityType === "playlist") {
      const folder = safeName(entity.title);
      folders.push(folder);
      const listed = entity.entries.flatMap(({ trackId }) => {
        const track = byId.get(trackId);
        return track?.entityType === "track" ? [track] : [];
      });
      const digits = Math.max(2, String(listed.length).length);
      const position = new Map(listed.map((track, index) => [track, index + 1]));
      found = addTracks(`${folder}/`, listed, (track) =>
        String(position.get(track) ?? 0).padStart(digits, "0"),
      );
      if (found) {
        addArtwork(`${folder}/`, {
          type: "playlist",
          id: entity.id,
        });
      }
    }
    if (!found) {
      missing.push(id);
    }
  }

  return {
    filename: `${folders.length === 1 && ids.length === 1 ? folders[0]! : "Streamist"}.zip`,
    files,
    missing,
  };
}
