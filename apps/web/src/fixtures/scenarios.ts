import {
  startSharedQueue,
  type DeviceId,
  type PlaybackDeviceKind,
  type PlaybackState,
  type TrackId,
} from "@streamist/core";

import type { PreviewAccount } from "./account.ts";

/** A device a scenario connects to the preview hub besides this page. */
export interface PreviewDevice {
  deviceId: DeviceId;
  name: string;
  kind: PlaybackDeviceKind;
  canPlay?: boolean;
  volume?: number | null;
  /** Another tab of this page's device: it takes this page's device ID and name. */
  sameDevice?: boolean;
}

export interface PreviewPlayback {
  /** Which of the scenario's devices plays. */
  deviceIndex: number;
  state: PlaybackState;
}

export interface PreviewFault {
  /** HTTP method to match, or omit to match any method. */
  method?: string;
  /** Exact API pathname or pattern to match (e.g. `/api/manage/account`). */
  path: string | RegExp;
  status: 400 | 401 | 403 | 404 | 409 | 429 | 500 | 503;
  code: string;
  message: string;
  /** Optional simulated latency in milliseconds before responding. */
  delayMs?: number;
}

export interface PreviewScenario {
  id: string;
  title: string;
  description: string;
  /** Where the scenario opens. */
  href: string;
  /** Whether the page reaches the preview hub at all. */
  online: boolean;
  devices: readonly PreviewDevice[];
  /** What plays when the scenario starts, from the fixture library's track IDs. */
  playback?: (trackIds: readonly TrackId[]) => PreviewPlayback | null;
  /** How full the account's lists in Settings are; typical when left out. */
  account?: PreviewAccount;
  /** Simulated API failures or latency for testing error and retry UI states. */
  faults?: readonly PreviewFault[];
}

const livingRoom: PreviewDevice = {
  deviceId: "0198ad68-0e00-7000-8000-00000000a001" as DeviceId,
  name: "Living room",
  kind: "android",
  volume: 0.45,
};

const office: PreviewDevice = {
  deviceId: "0198ad68-0e00-7000-8000-00000000a002" as DeviceId,
  name: "Office PC",
  kind: "windows",
  volume: 0.8,
};

const firefox: PreviewDevice = {
  deviceId: "0198ad68-0e00-7000-8000-00000000a003" as DeviceId,
  name: "Firefox on Linux",
  kind: "web",
  volume: 1,
};

function playing(deviceIndex: number, trackIds: readonly TrackId[]): PreviewPlayback | null {
  const queueIds = trackIds.slice(0, 12);
  const current = queueIds[2] ?? queueIds[0];
  if (!current) {
    return null;
  }
  return {
    deviceIndex,
    state: {
      queue: startSharedQueue(
        { context: null, trackIds: queueIds },
        { index: queueIds.indexOf(current) },
        { shuffle: false, resolve: () => [] },
      ).wire,
      playing: true,
      positionMs: 47_000,
      repeat: "all",
      shuffled: false,
    },
  };
}

/** The states worth seeing, each one URL away. */
export const previewScenarios: readonly PreviewScenario[] = [
  {
    id: "alone",
    title: "Only this device",
    description: "Connected, with no other device open.",
    href: "/tracks",
    online: true,
    devices: [],
  },
  {
    id: "devices",
    title: "Other devices, nothing playing",
    description: "Pick a device from the player's device menu, or play here.",
    href: "/tracks",
    online: true,
    devices: [livingRoom, office, firefox],
  },
  {
    id: "remote",
    title: "Another device plays",
    description: "Living room plays; this page is its remote.",
    href: "/tracks",
    online: true,
    devices: [livingRoom, office],
    playback: (trackIds) => playing(0, trackIds),
  },
  {
    id: "tab",
    title: "Another tab plays",
    description: "Another tab of this browser plays; this page controls it.",
    href: "/tracks",
    online: true,
    devices: [{ ...firefox, sameDevice: true }, livingRoom],
    playback: (trackIds) => playing(0, trackIds),
  },
  {
    id: "offline",
    title: "Hub unreachable",
    description: "The page plays on its own and shows that it is not connected.",
    href: "/tracks",
    online: false,
    devices: [],
  },
  {
    id: "settings-busy",
    title: "Settings: many sign-ins",
    description: "Six browsers, five connected apps and three passkeys, one with a long name.",
    href: "/settings#signins",
    online: true,
    devices: [],
    account: "busy",
  },
  {
    id: "settings-empty",
    title: "Settings: a new account",
    description: "Only this browser, with no connected app, passkey or deletion.",
    href: "/settings#signins",
    online: true,
    devices: [],
    account: "empty",
  },
  {
    id: "consent-mcp",
    title: "Consent: MCP agent",
    description: "An agent asks for every scope; reads and playback start checked.",
    href: "/oauth/consent?request=fixture-mcp",
    online: true,
    devices: [],
  },
  {
    id: "consent-cli",
    title: "Consent: CLI",
    description: "The CLI asks for its usual scopes, all checked.",
    href: "/oauth/consent?request=fixture-cli",
    online: true,
    devices: [],
  },
  {
    id: "consent-metadata",
    title: "Consent: MCP client by metadata document",
    description:
      "A third-party agent named by its URL; its host shows, with a note that it runs on this computer.",
    href: "/oauth/consent?request=fixture-metadata",
    online: true,
    devices: [],
  },
  {
    id: "consent-app",
    title: "Consent: Windows app",
    description: "An app gets every scope; nothing to choose.",
    href: "/oauth/consent?request=fixture-windows",
    online: true,
    devices: [],
  },
];

export const defaultPreviewScenarioId = "alone";

/** An authorization request as `GET /oauth/request/:token` answers. */
export interface FixtureAuthorizationRequest {
  client: {
    id: string;
    name: string;
    platform: string;
    host: string | null;
  };
  redirect: {
    host: string;
    local: boolean;
  };
  scope: string;
  required: string[];
  optional: string[];
  suggested: string[];
}
