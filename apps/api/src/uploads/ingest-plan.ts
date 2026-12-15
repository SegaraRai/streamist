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
    crc32?: number;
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
      /^[a-f\d]{64}$/u.test(result.sha256) &&
      Number.isInteger(result.crc32) &&
      (result.crc32 ?? -1) >= 0 &&
      (result.crc32 ?? -1) <= 0xffff_ffff
    );
  });
}
