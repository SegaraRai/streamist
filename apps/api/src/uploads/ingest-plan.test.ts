import { describe, expect, it } from "vite-plus/test";

import { allPlannedArtifactsReady, sameDestination } from "./ingest-plan.ts";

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
      crc32: 0,
    },
    {
      artifactId: "two",
      outcome: "ready" as const,
      objectKey: "users/u/two.weba",
      byteSize: 20,
      sha256: "b".repeat(64),
      crc32: 0,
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
