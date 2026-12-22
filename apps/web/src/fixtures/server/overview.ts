import {
  EMPTY_SESSION,
  compareLibraryTracks,
  type DeviceId,
  type PlaybackDevice,
  type PlaybackSession,
  type PublicLibraryEntity,
  type TrackId,
} from "@streamist/core";

import type { PreviewScenario } from "../scenarios.ts";

/**
 * What the playback hub of a scenario says before the page connects, as the page's own preview
 * hub will say it then; null where the hub cannot be reached.
 */
export function fixtureOverview(
  scenario: PreviewScenario,
  entities: readonly PublicLibraryEntity[],
  ownDeviceId: string | null,
): { serverTime: number; devices: PlaybackDevice[]; session: PlaybackSession } | null {
  if (!scenario.online) {
    return null;
  }
  const trackIds = entities
    .filter((entity) => entity.entityType === "track")
    .toSorted(compareLibraryTracks)
    .map(({ id }) => id as TrackId);
  const playback = scenario.playback?.(trackIds) ?? null;
  const devices = scenario.devices.map((device, index) => ({
    deviceId: device.sameDevice && ownDeviceId ? (ownDeviceId as DeviceId) : device.deviceId,
    name: device.name,
    kind: device.kind,
    canPlay: device.canPlay ?? true,
    volume: device.volume ?? null,
    active: index === playback?.deviceIndex,
  }));
  const serverTime = Date.now();
  return {
    serverTime,
    devices,
    session: playback
      ? {
          ...EMPTY_SESSION,
          revision: 1,
          activeDeviceId: devices[playback.deviceIndex]?.deviceId ?? null,
          activeConnectionId: "preview",
          state: {
            ...playback.state,
            anchorAt: serverTime,
          },
        }
      : EMPTY_SESSION,
  };
}
