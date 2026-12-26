import { describe, expect, it } from "vite-plus/test";

import { repairIssueCount, repairIssueSummary, type RepairReport } from "./settings.ts";

function emptyReport(overrides: Partial<RepairReport> = {}): RepairReport {
  return {
    revision: 1,
    danglingPlaylistEntries: 0,
    danglingImageOwners: 0,
    danglingTrackAlbumIds: 0,
    danglingTrackArtistIds: 0,
    orphanVariants: 0,
    unattachedFiles: 0,
    unusedArtists: 0,
    terminalJobsMissingEntities: 0,
    missingVariantObjects: 0,
    missingSourceObjects: 0,
    unreferencedArtifactObjects: 0,
    requeuedJobs: 0,
    queuedArtifactDeletions: 0,
    outdatedImages: 0,
    queuedImageRefreshes: 0,
    outdatedMetadata: 0,
    queuedMetadataBackfills: 0,
    localRepairJobIds: [],
    objectScanTruncated: false,
    jobScanTruncated: false,
    applied: false,
    eventIds: [],
    ...overrides,
  };
}

describe("repairIssueCount", () => {
  it("returns 0 when the report has no issues", () => {
    expect(repairIssueCount(emptyReport())).toBe(0);
  });

  it("sums reference, storage, image, and metadata findings on dry-run checks", () => {
    expect(
      repairIssueCount(
        emptyReport({
          danglingPlaylistEntries: 1,
          orphanVariants: 2,
          unreferencedArtifactObjects: 3,
          outdatedImages: 4,
          outdatedMetadata: 5,
          unusedArtists: 6,
          unattachedFiles: 7,
        }),
      ),
    ).toBe(28);
  });

  it("excludes items already repaired or queued when applied is true", () => {
    const applied = emptyReport({
      applied: true,
      danglingPlaylistEntries: 2,
      orphanVariants: 1,
      unusedArtists: 2,
      unattachedFiles: 2,
      unreferencedArtifactObjects: 3,
      queuedArtifactDeletions: 3,
      outdatedImages: 2,
      queuedImageRefreshes: 2,
      outdatedMetadata: 4,
      queuedMetadataBackfills: 4,
    });
    expect(repairIssueCount(applied)).toBe(0);

    const withRemaining = emptyReport({
      applied: true,
      danglingTrackAlbumIds: 1,
      missingSourceObjects: 2,
      outdatedMetadata: 5,
      queuedMetadataBackfills: 3,
    });
    expect(repairIssueSummary(withRemaining)).toEqual({
      referenceIssues: 1,
      unattachedFiles: 0,
      unusedArtists: 0,
      storageIssues: 2,
      outdatedImages: 0,
      outdatedMetadata: 2,
      total: 5,
    });
  });
});
