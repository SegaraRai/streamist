import { compareLibraryTracks, type PublicLibraryEntity } from "@streamist/core/library";
import { EMPTY_SESSION, type PlaybackDevice, type PlaybackSession } from "@streamist/core/playback";
import type { DeviceId } from "@streamist/core/primitives";

import type { PreviewScenario } from "../scenarios.ts";

/**
 * Returns the initial playback hub overview for a preview scenario before the page connects,
 * matching what the in-page preview hub will report; returns null when the scenario is offline.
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
    .map(({ id }) => id);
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
