type Destination = {
  targetAlbumId?: string | undefined;
  discNumber?: number | undefined;
};

export function sameDestination(original: Destination | undefined, requested: Destination) {
  return (
    original?.targetAlbumId === requested.targetAlbumId &&
    original?.discNumber === requested.discNumber
  );
}

export function resolveIngestCollectionIds(
  entities: ReadonlyArray<Record<string, unknown>>,
  artistNames: readonly string[],
  albumPerformer: string | null,
  createId: () => string,
): {
  artistIds: Map<string, string>;
  primaryArtistId: string;
} {
  const normalize = (value: string) => value.normalize("NFKC").trim().toLocaleLowerCase("en-US");
  const existingArtists = new Map<string, string>();
  for (const entity of entities) {
    if (
      entity.entityType === "artist" &&
      typeof entity.id === "string" &&
      typeof entity.name === "string"
    ) {
      existingArtists.set(normalize(entity.name), entity.id);
    }
  }
  const artistIds = new Map<string, string>();
  const representative = albumPerformer ?? artistNames[0] ?? "Unknown Artist";
  for (const name of [representative, ...artistNames]) {
    if (!artistIds.has(name)) {
      const normalized = normalize(name);
      const id = existingArtists.get(normalized) ?? createId();
      existingArtists.set(normalized, id);
      artistIds.set(name, id);
    }
  }
  return {
    artistIds,
    primaryArtistId: artistIds.get(representative)!,
  };
}

export function allPlannedArtifactsReady(
  planned: ReadonlyArray<{
    artifactId: string;
    destinationObjectKey: string;
    optional?: boolean;
  }>,
  results: ReadonlyArray<{
    artifactId: string;
    outcome: "ready" | "failed" | "discarded";
    objectKey?: string;
    byteSize?: number;
    sha256?: string;
  }>,
): boolean {
  if (planned.length !== results.length) {
    return false;
  }
  const plans = new Map(planned.map((artifact) => [artifact.artifactId, artifact]));
  const seen = new Set<string>();
  return results.every((result) => {
    const artifact = plans.get(result.artifactId);
    if (!artifact || seen.has(result.artifactId)) {
      return false;
    }
    seen.add(result.artifactId);
    if (result.outcome === "discarded") {
      return artifact.optional === true;
    }
    return (
      result.outcome === "ready" &&
      result.objectKey === artifact.destinationObjectKey &&
      Number.isSafeInteger(result.byteSize) &&
      (result.byteSize ?? -1) >= 0 &&
      typeof result.sha256 === "string" &&
      /^[a-f\d]{64}$/u.test(result.sha256)
    );
  });
}
