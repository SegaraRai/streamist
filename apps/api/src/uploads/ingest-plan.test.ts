import { describe, expect, it } from "vite-plus/test";

import {
  allPlannedArtifactsReady,
  resolveIngestCollectionIds,
  sameDestination,
} from "./ingest-plan.ts";

describe("ingest collection identity", () => {
  it("keeps album and track performers distinct for compilations", () => {
    let id = 0;
    const result = resolveIngestCollectionIds([], ["LiSA", "Aimer"], "Various Artists", () =>
      String(++id),
    );
    expect(result.primaryArtistId).toBe(result.artistIds.get("Various Artists"));
    expect(result.artistIds.get("LiSA")).not.toBe(result.primaryArtistId);
    expect(result.artistIds.size).toBe(3);
  });
  it("reuses normalized performers without inferring release identity", () => {
    const entities = [
      { entityType: "artist", id: "artist-existing", name: "Björk" },
      {
        entityType: "album",
        id: "album-existing",
        title: "Debut",
        credits: [{ artistId: "artist-existing", role: "primary" }],
      },
    ];
    let generated = 0;
    const resolved = resolveIngestCollectionIds(
      entities,
      ["  BJÖRK  "],
      null,
      () => `generated-${++generated}`,
    );

    expect(resolved.artistIds.get("  BJÖRK  ")).toBe("artist-existing");
    expect(resolved.primaryArtistId).toBe("artist-existing");
    expect(generated).toBe(0);
  });

  it("creates stable identities once per distinct planned artist", () => {
    let generated = 0;
    const resolved = resolveIngestCollectionIds([], ["One", "One", "Two"], null, () =>
      String(++generated),
    );

    expect([...resolved.artistIds.values()]).toEqual(["1", "2"]);
    expect(resolved.primaryArtistId).toBe("1");
  });
});

describe("ingest artifact finalization", () => {
  const planned = [
    { artifactId: "one", destinationObjectKey: "users/u/one.weba" },
    { artifactId: "two", destinationObjectKey: "users/u/two.weba" },
  ];
  const ready = [
    {
      artifactId: "one",
      outcome: "ready" as const,
      objectKey: "users/u/one.weba",
      byteSize: 10,
      sha256: "a".repeat(64),
    },
    {
      artifactId: "two",
      outcome: "ready" as const,
      objectKey: "users/u/two.weba",
      byteSize: 20,
      sha256: "b".repeat(64),
    },
  ];

  it("requires every planned artifact with its exact destination", () => {
    expect(allPlannedArtifactsReady(planned, ready)).toBe(true);
    expect(allPlannedArtifactsReady(planned, ready.slice(0, 1))).toBe(false);
    expect(allPlannedArtifactsReady(planned, [ready[0]!, ready[0]!])).toBe(false);
    expect(
      allPlannedArtifactsReady(planned, [
        ready[0]!,
        { ...ready[1]!, objectKey: "users/u/wrong.weba" },
      ]),
    ).toBe(false);
  });

  it("does not publish a partial failed transform", () => {
    expect(
      allPlannedArtifactsReady(planned, [
        ready[0]!,
        { artifactId: "two", outcome: "failed" as const },
      ]),
    ).toBe(false);
  });

  it("allows only explicitly optional artifacts to be discarded", () => {
    const optionalPlan = [planned[0]!, { ...planned[1]!, optional: true }];
    const discarded = {
      artifactId: "two",
      outcome: "discarded" as const,
    };
    expect(allPlannedArtifactsReady(optionalPlan, [ready[0]!, discarded])).toBe(true);
    expect(allPlannedArtifactsReady(planned, [ready[0]!, discarded])).toBe(false);
  });
});

it("preserves legacy retries and rejects retargeting a committed source", () => {
  expect(sameDestination(undefined, {})).toBe(true);
  const second = { targetAlbumId: "release", discNumber: 2 };
  expect(sameDestination(undefined, second)).toBe(false);
  expect(sameDestination(second, { ...second })).toBe(true);
  expect(sameDestination(second, { ...second, discNumber: 1 })).toBe(false);
  expect(sameDestination(second, { ...second, targetAlbumId: "reissue" })).toBe(false);
});
