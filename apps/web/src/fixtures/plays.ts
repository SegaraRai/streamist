import type { PlaySummary } from "@streamist/core/playback";

import { fixtureEntitiesFor, fixtureUuid } from "./entities.ts";
import type { FixtureProfileId } from "./profiles.ts";

/** Generates several days of synthetic play history for a fixture profile, including occasional skips. */
export function fixturePlays(profile: FixtureProfileId): PlaySummary[] {
  const tracks = fixtureEntitiesFor(profile).flatMap((entity) =>
    entity.entityType === "track" ? [entity] : [],
  );
  const artists = new Map(
    fixtureEntitiesFor(profile).flatMap((entity) =>
      entity.entityType === "artist" ? [[entity.id as string, entity.name] as const] : [],
    ),
  );
  const devices = ["web", "android", "windows"] as const;
  return Array.from({ length: tracks.length ? 70 : 0 }, (_, index) => {
    const track = tracks[(index * 7) % tracks.length]!;
    return {
      playId: fixtureUuid("play", String(index)),
      trackId: track.id,
      trackTitle: track.title,
      artistName: artists.get(track.credits[0]?.artistId ?? "") ?? "",
      startedAt: Date.now() - (index + 1) * 47 * 60_000,
      listenedMs: index % 5 === 3 ? Math.min(18_000, track.durationMs) : track.durationMs,
      durationMs: track.durationMs,
      deviceKind: devices[Math.floor(index / 9) % devices.length]!,
    };
  });
}
