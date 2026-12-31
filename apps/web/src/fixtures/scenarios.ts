import {
  startSharedQueue,
  type PlaybackDeviceKind,
  type PlaybackState,
} from "@streamist/core/playback";
import type { DeviceId, TrackId } from "@streamist/core/primitives";

import type { PreviewAccount } from "./account.ts";

/** Remote device connected to the preview hub alongside the current page. */
export interface PreviewDevice {
  deviceId: DeviceId;
  name: string;
  kind: PlaybackDeviceKind;
  canPlay?: boolean;
  volume?: number | null;
  /** Simulates another tab on the same device by reusing this page's device ID and name. */
  sameDevice?: boolean;
}

export interface PreviewPlayback {
  /** Index into `devices` identifying the currently playing device. */
  deviceIndex: number;
  state: PlaybackState;
}

export type PreviewCategory =
  | "playback"
  | "settings"
  | "trash"
  | "profiles"
  | "instance"
  | "upload"
  | "auth"
  | "errors";

export type PreviewDensity = "empty" | "typical" | "busy";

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
  category: PreviewCategory;
  density?: PreviewDensity;
  title: string;
  description: string;
  /** Initial route path for the scenario. */
  href: string;
  /** Whether the page can connect to the preview hub. */
  online: boolean;
  devices: readonly PreviewDevice[];
  /** Initial playback state derived from the fixture library's track IDs. */
  playback?: (trackIds: readonly TrackId[]) => PreviewPlayback | null;
  /** Density of account sessions, grants, and passkeys in Settings; defaults to `"typical"`. */
  account?: PreviewAccount;
  /** Whether another device keeps saving the library policy while the page is open. */
  savesPolicyElsewhere?: boolean;
  /** Library check / repair state shown in Settings → Library. */
  repair?: "clean" | "issues" | "large-backfill" | "running";
  /** Whether this fixture scenario simulates native local conversion availability. */
  localConversion?: boolean;
  /** Simulated app update check result; omit when update checks are unavailable (browser). */
  appUpdate?: {
    version: string;
    installs: boolean;
    reopens: boolean;
  } | null;
  /** Whether the server has a newer release than the page (browser). */
  pageOutdated?: boolean;
  /** Trash list density, or `"restore-blocked"` to simulate a deleted parent blocking restore. */
  trash?: PreviewDensity | "restore-blocked";
  /** Profile management density, or viewing the app as a managed profile. */
  profiles?: PreviewDensity | "managed";
  /** Instance management density and backup outcome; implies instanceOwner unless non-owner. */
  instance?: PreviewDensity | "backup-failed" | "backup-running" | "backup-ok" | "non-owner";
  /** Upload queue, import jobs, interrupted uploads, and mediaTransform readiness. */
  uploads?: PreviewDensity | "degraded" | "deploying" | "embedded-cue";
  /** Whether to seed in-progress file uploads (one per status) on the viewed item. */
  addsFiles?: boolean;
  /** Whether the fixture server acts as signed out (401 on session/bootstrap) for `/login`. */
  signedOut?: boolean;
  /** Simulated API failures or latency for testing error and retry UI states. */
  faults?: readonly PreviewFault[];
}

export const previewCategories: readonly { id: PreviewCategory; label: string }[] = [
  { id: "playback", label: "Playback" },
  { id: "settings", label: "Settings" },
  { id: "trash", label: "Trash" },
  { id: "profiles", label: "Profiles" },
  { id: "instance", label: "Instance" },
  { id: "upload", label: "Upload & Imports" },
  { id: "auth", label: "Auth & OAuth" },
  { id: "errors", label: "Errors & Faults" },
];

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

/** Predefined UI preview scenarios addressable by URL. */
export const previewScenarios: readonly PreviewScenario[] = [
  // Playback
  {
    id: "alone",
    category: "playback",
    density: "typical",
    title: "Only this device",
    description: "Connected, with no other device open.",
    href: "/tracks",
    online: true,
    devices: [],
  },
  {
    id: "devices",
    category: "playback",
    density: "typical",
    title: "Other devices, nothing playing",
    description: "Pick a device from the player's device menu, or play here.",
    href: "/tracks",
    online: true,
    devices: [livingRoom, office, firefox],
  },
  {
    id: "remote",
    category: "playback",
    density: "typical",
    title: "Another device plays",
    description: "Living room plays; this page is its remote.",
    href: "/tracks",
    online: true,
    devices: [livingRoom, office],
    playback: (trackIds) => playing(0, trackIds),
  },
  {
    id: "tab",
    category: "playback",
    density: "typical",
    title: "Another tab plays",
    description: "Another tab of this browser plays; this page controls it.",
    href: "/tracks",
    online: true,
    devices: [{ ...firefox, sameDevice: true }, livingRoom],
    playback: (trackIds) => playing(0, trackIds),
  },
  {
    id: "offline",
    category: "playback",
    density: "empty",
    title: "Hub unreachable",
    description: "The page plays on its own and shows that it is not connected.",
    href: "/tracks",
    online: false,
    devices: [],
  },

  // Settings
  {
    id: "settings-empty",
    category: "settings",
    density: "empty",
    title: "New account",
    description: "Only this browser, with no connected app, passkey, or deletion.",
    href: "/settings#signins",
    online: true,
    devices: [],
    account: "empty",
  },
  {
    id: "settings-typical",
    category: "settings",
    density: "typical",
    title: "Typical account",
    description: "Three browsers, three connected apps, and two passkeys.",
    href: "/settings#signins",
    online: true,
    devices: [],
    account: "typical",
  },
  {
    id: "settings-busy",
    category: "settings",
    density: "busy",
    title: "Many sign-ins",
    description: "Six browsers, five connected apps, and three passkeys, one with a long name.",
    href: "/settings#signins",
    online: true,
    devices: [],
    account: "busy",
  },
  {
    id: "settings-changed-elsewhere",
    category: "settings",
    title: "Changes on another device",
    description:
      "Another device saves the library policy every ten seconds. Edit it to see what happens to an edit meanwhile.",
    href: "/settings#policy",
    online: true,
    devices: [],
    savesPolicyElsewhere: true,
  },
  {
    id: "settings-repair-clean",
    category: "settings",
    density: "typical",
    title: "Library check: healthy",
    description: "Last weekly check completed with no issues found.",
    href: "/settings#library",
    online: true,
    devices: [],
    account: "typical",
    repair: "clean",
  },
  {
    id: "settings-repair-issues",
    category: "settings",
    density: "typical",
    title: "Library check: issues found",
    description:
      "Broken references, unused files, outdated images, and metadata backfill ready to repair.",
    href: "/settings#library",
    online: true,
    devices: [],
    account: "typical",
    repair: "issues",
  },
  {
    id: "settings-repair-local",
    category: "settings",
    density: "typical",
    title: "Library check: issues (local conversion)",
    description:
      "Issues found with local conversion available, showing the repair split button and local import setting.",
    href: "/settings#library",
    online: true,
    devices: [],
    account: "typical",
    repair: "issues",
    localConversion: true,
  },
  {
    id: "settings-update",
    category: "settings",
    title: "App update: available",
    description: "The Windows app found a new version, which it can install.",
    href: "/settings#about",
    online: true,
    devices: [],
    account: "typical",
    appUpdate: {
      version: "0.0.0-preview",
      installs: true,
      reopens: true,
    },
  },
  {
    id: "settings-update-android",
    category: "settings",
    title: "App update: Android",
    description: "The Android app found a new version, after which the user opens it again.",
    href: "/settings#about",
    online: true,
    devices: [],
    account: "typical",
    appUpdate: {
      version: "0.0.0-preview",
      installs: true,
      reopens: false,
    },
  },
  {
    id: "settings-update-older-server",
    category: "settings",
    title: "App update: older server",
    description: "The Windows app found a version that its server does not run yet.",
    href: "/settings#about",
    online: true,
    devices: [],
    account: "typical",
    appUpdate: {
      version: "99.0.0",
      installs: true,
      reopens: true,
    },
  },
  {
    id: "settings-update-portable",
    category: "settings",
    title: "App update: portable, older server",
    description: "The portable Windows app found a version that its server does not run yet.",
    href: "/settings#about",
    online: true,
    devices: [],
    account: "typical",
    appUpdate: {
      version: "99.0.0",
      installs: false,
      reopens: false,
    },
  },
  {
    id: "settings-page-outdated",
    category: "settings",
    title: "App update: open page",
    description:
      "The server was updated while the page was open. Links load the page again unless something plays.",
    href: "/settings",
    online: true,
    devices: [],
    account: "typical",
    pageOutdated: true,
  },
  {
    id: "settings-update-none",
    category: "settings",
    title: "App update: none",
    description: "The Windows app runs the latest version.",
    href: "/settings#about",
    online: true,
    devices: [],
    account: "typical",
    appUpdate: null,
  },
  {
    id: "settings-repair-large-backfill",
    category: "settings",
    density: "busy",
    title: "Library check: large backfill",
    description: "Many files needing metadata backfill, showing the local CLI tip on web.",
    href: "/settings#library",
    online: true,
    devices: [],
    account: "typical",
    repair: "large-backfill",
  },
  {
    id: "settings-repair-running",
    category: "settings",
    density: "busy",
    title: "Library repair in progress",
    description: "An active repair/backfill job is running and polling progress in Settings.",
    href: "/settings#library",
    online: true,
    devices: [],
    account: "typical",
    repair: "running",
  },

  // Trash
  {
    id: "trash-empty",
    category: "trash",
    density: "empty",
    title: "Empty trash",
    description: "No deleted items waiting for purge.",
    href: "/trash",
    online: true,
    devices: [],
    trash: "empty",
  },
  {
    id: "trash-typical",
    category: "trash",
    density: "typical",
    title: "Typical trash",
    description: "One deletion of each kind at different ages.",
    href: "/trash",
    online: true,
    devices: [],
    trash: "typical",
  },
  {
    id: "trash-busy",
    category: "trash",
    density: "busy",
    title: "Many deleted items",
    description: "24 deleted entries across tracks, albums, playlists, images, and tags.",
    href: "/trash",
    online: true,
    devices: [],
    trash: "busy",
  },
  {
    id: "trash-restore-blocked",
    category: "trash",
    density: "typical",
    title: "Restore blocked by parent",
    description: "Restoring an item reports required parent deletions first.",
    href: "/trash",
    online: true,
    devices: [],
    trash: "restore-blocked",
  },

  // Profiles
  {
    id: "profiles-empty",
    category: "profiles",
    density: "empty",
    title: "Owner profile only",
    description: "No managed profiles created yet.",
    href: "/profiles",
    online: true,
    devices: [],
    profiles: "empty",
  },
  {
    id: "profiles-typical",
    category: "profiles",
    density: "typical",
    title: "Owner + 2 managed profiles",
    description: "Work BGM and Kids Room profiles with visibility rules.",
    href: "/profiles",
    online: true,
    devices: [],
    profiles: "typical",
  },
  {
    id: "profiles-busy",
    category: "profiles",
    density: "busy",
    title: "Many managed profiles",
    description: "Owner plus 8 managed profiles with varied defaults and rules.",
    href: "/profiles",
    online: true,
    devices: [],
    profiles: "busy",
  },
  {
    id: "profiles-managed-view",
    category: "profiles",
    density: "typical",
    title: "Viewing as managed profile",
    description: "Read-only navigation with Upload, Settings, Trash, and Profiles hidden.",
    href: "/",
    online: true,
    devices: [],
    profiles: "managed",
  },

  // Instance
  {
    id: "instance-empty",
    category: "instance",
    density: "empty",
    title: "Owner only, clean backup",
    description: "Single owner member, no open invitations, backup succeeded.",
    href: "/instance",
    online: true,
    devices: [],
    instance: "empty",
  },
  {
    id: "instance-typical",
    category: "instance",
    density: "typical",
    title: "Members, invitations & partial backup",
    description: "3 members, 2 open invitations, and a partial backup warning.",
    href: "/instance",
    online: true,
    devices: [],
    instance: "typical",
  },
  {
    id: "instance-busy",
    category: "instance",
    density: "busy",
    title: "Many members & invitations",
    description: "12 members and 6 open invitations.",
    href: "/instance",
    online: true,
    devices: [],
    instance: "busy",
  },
  {
    id: "instance-backup-failed",
    category: "instance",
    density: "typical",
    title: "Backup failed",
    description: "Latest backup failed with an error message.",
    href: "/instance",
    online: true,
    devices: [],
    instance: "backup-failed",
  },
  {
    id: "instance-backup-running",
    category: "instance",
    density: "typical",
    title: "Backup running",
    description: "A daily backup is currently in progress.",
    href: "/instance",
    online: true,
    devices: [],
    instance: "backup-running",
  },
  {
    id: "instance-non-owner",
    category: "instance",
    density: "empty",
    title: "Non-owner view",
    description: "Regular member opening /instance sees the owner-only notice.",
    href: "/instance",
    online: true,
    devices: [],
    instance: "non-owner",
  },

  // Upload & Imports
  {
    id: "upload-empty",
    category: "upload",
    density: "empty",
    title: "Empty import history",
    description: "No queued uploads, no jobs, and no interrupted uploads.",
    href: "/upload",
    online: true,
    devices: [],
    uploads: "empty",
  },
  {
    id: "upload-typical",
    category: "upload",
    density: "typical",
    title: "Active queue, jobs & interrupted uploads",
    description: "Mixed running/failed/local jobs, active queue, and interrupted uploads.",
    href: "/upload",
    online: true,
    devices: [],
    uploads: "typical",
  },
  {
    id: "upload-busy",
    category: "upload",
    density: "busy",
    title: "Many jobs & interrupted uploads",
    description: "24 import jobs and 5 interrupted uploads from another device.",
    href: "/upload",
    online: true,
    devices: [],
    uploads: "busy",
  },
  {
    id: "upload-embedded-cue",
    category: "upload",
    density: "typical",
    title: "Embedded CUE sheets (encoding & errors)",
    description:
      "Embedded CUE imports needing text encoding confirmation, invalid CUE recovery, and out-of-range CUE.",
    href: "/upload",
    online: true,
    devices: [],
    uploads: "embedded-cue",
  },
  {
    id: "upload-degraded",
    category: "upload",
    density: "typical",
    title: "Media processing unavailable",
    description: "Shows the degraded readiness banner and disables cloud upload.",
    href: "/upload",
    online: true,
    devices: [],
    uploads: "degraded",
  },
  {
    id: "upload-deploying",
    category: "upload",
    density: "typical",
    title: "Media processing deploying",
    description: "Shows the deploying readiness banner while containers start.",
    href: "/upload",
    online: true,
    devices: [],
    uploads: "deploying",
  },
  {
    id: "upload-item-files",
    category: "upload",
    density: "typical",
    title: "Files being added to an album",
    description: "Images and attachments waiting, uploading, processing and failed.",
    // First fixture album, which includes gallery images and attachments.
    href: "/albums/f8213918-61e6-7aa4-b875-d21edec57268/files",
    online: true,
    devices: [],
    addsFiles: true,
  },

  // Auth & OAuth
  {
    id: "login",
    category: "auth",
    density: "typical",
    title: "Sign-in page",
    description: "Signed-out view of /login with passkey sign-in.",
    href: "/login",
    online: false,
    devices: [],
    signedOut: true,
  },
  {
    id: "register-open",
    category: "auth",
    density: "typical",
    title: "Register: open invitation",
    description: "Invitation link that lets the invitee choose a username.",
    href: "/register#code=fixture-open",
    online: false,
    devices: [],
    signedOut: true,
  },
  {
    id: "register-fixed",
    category: "auth",
    density: "typical",
    title: "Register: fixed username",
    description: "Invitation link pre-bound to a specific username.",
    href: "/register#code=fixture-fixed",
    online: false,
    devices: [],
    signedOut: true,
  },
  {
    id: "register-expired",
    category: "auth",
    density: "empty",
    title: "Register: expired link",
    description: "Invalid or expired invitation code error state.",
    href: "/register#code=fixture-expired",
    online: false,
    devices: [],
    signedOut: true,
  },
  {
    id: "consent-mcp",
    category: "auth",
    density: "typical",
    title: "Consent: MCP agent",
    description: "An agent asks for every scope; reads and playback start checked.",
    href: "/oauth/consent?request=fixture-mcp",
    online: true,
    devices: [],
  },
  {
    id: "consent-cli",
    category: "auth",
    density: "typical",
    title: "Consent: CLI",
    description: "The CLI asks for its usual scopes, all checked.",
    href: "/oauth/consent?request=fixture-cli",
    online: true,
    devices: [],
  },
  {
    id: "consent-metadata",
    category: "auth",
    density: "typical",
    title: "Consent: third-party MCP client",
    description: "Metadata-document client with host verification and localhost note.",
    href: "/oauth/consent?request=fixture-metadata",
    online: true,
    devices: [],
  },
  {
    id: "consent-app",
    category: "auth",
    density: "typical",
    title: "Consent: Windows app",
    description: "First-party app gets every scope with nothing optional.",
    href: "/oauth/consent?request=fixture-windows",
    online: true,
    devices: [],
  },
  {
    id: "consent-expired",
    category: "auth",
    density: "empty",
    title: "Consent: expired request (404)",
    description: "Expired authorization request error state.",
    href: "/oauth/consent?request=fixture-expired",
    online: true,
    devices: [],
  },
  {
    id: "consent-answered",
    category: "auth",
    density: "empty",
    title: "Consent: already answered (409)",
    description: "Duplicate authorization attempt error state.",
    href: "/oauth/consent?request=fixture-answered",
    online: true,
    devices: [],
  },
  {
    id: "consent-code",
    category: "auth",
    density: "typical",
    title: "Consent: code to copy",
    description: "The code for a CLI that this browser cannot reach, such as one over SSH.",
    href: "/oauth/code?code=q7Zr0nWm3xVtB5yLk2JdPfGs8HcTa1UeRi6OvNbXwE4&state=fixture",
    online: true,
    devices: [],
  },
  {
    id: "connect-error",
    category: "auth",
    density: "typical",
    title: "Connect: refused app",
    description: "An app whose metadata Streamist does not accept, with details to report.",
    href: "/oauth/error?problem=metadata_auth_method&client=agent.example&redirect=agent.example&request=0b0f8f5e-6f0c-4f0e-9d5c-0123456789ab",
    online: true,
    devices: [],
  },
  {
    id: "connect-error-later",
    category: "auth",
    density: "typical",
    title: "Connect: try again later",
    description: "The metadata of an app could not be fetched for now.",
    href: "/oauth/error?problem=metadata_status&status=503&client=agent.example&redirect=agent.example&request=0b0f8f5e-6f0c-4f0e-9d5c-0123456789ab",
    online: true,
    devices: [],
  },
  {
    id: "connect-done",
    category: "auth",
    density: "typical",
    title: "Connect: done",
    description: "Where the CLI and the Windows app send the browser after signing in.",
    href: "/oauth/done?result=connected",
    online: true,
    devices: [],
  },
  {
    id: "connect-failed",
    category: "auth",
    density: "empty",
    title: "Connect: failed",
    description: "The app got no tokens after the consent.",
    href: "/oauth/done?result=failed",
    online: true,
    devices: [],
  },
  {
    id: "offline-page",
    category: "auth",
    density: "empty",
    title: "Offline fallback page",
    description: "Dedicated /offline screen shown when navigation fails offline.",
    href: "/offline",
    online: false,
    devices: [],
  },

  // Errors & Faults
  {
    id: "fault-rate-limited",
    category: "errors",
    density: "typical",
    title: "Rate limited (429)",
    description: "Simulates 429 Too Many Requests on account/library actions.",
    href: "/settings",
    online: true,
    devices: [],
    faults: [
      {
        path: /^\/api\/manage\//u,
        status: 429,
        code: "RATE_LIMITED",
        message: "Too many requests",
      },
    ],
  },
  {
    id: "fault-unavailable",
    category: "errors",
    density: "typical",
    title: "Service unavailable (503)",
    description: "Simulates 503 Service Unavailable on settings and repair.",
    href: "/settings",
    online: true,
    devices: [],
    faults: [
      {
        path: /^\/api\/manage\/account/u,
        status: 503,
        code: "SERVICE_UNAVAILABLE",
        message: "Service temporarily unavailable",
      },
    ],
  },
  {
    id: "fault-command-conflict",
    category: "errors",
    density: "typical",
    title: "Library edit conflict (409)",
    description: "Simulates a revision conflict when editing library metadata.",
    href: "/albums",
    online: true,
    devices: [],
    faults: [
      {
        method: "POST",
        path: "/api/manage/library/commands",
        status: 409,
        code: "CONFLICT",
        message: "Library revision conflict",
      },
    ],
  },
  {
    id: "fault-server-error",
    category: "errors",
    density: "typical",
    title: "Server error on save (500)",
    description: "Simulates a 500 error when saving account or running repair.",
    href: "/settings",
    online: true,
    devices: [],
    faults: [
      {
        method: "PATCH",
        path: "/api/manage/account",
        status: 500,
        code: "INTERNAL_ERROR",
        message: "Simulated server failure",
      },
      {
        method: "POST",
        path: "/api/manage/library/repair",
        status: 500,
        code: "INTERNAL_ERROR",
        message: "Simulated repair failure",
      },
    ],
  },
  {
    id: "error-404",
    category: "errors",
    density: "empty",
    title: "Not found page (404)",
    description: "Opens +error.svelte in its 404 state.",
    href: "/non-existent-fixture-page",
    online: true,
    devices: [],
  },
];

export const defaultPreviewScenarioId = "alone";

/** Authorization request payload returned by `GET /oauth/request/:token`. */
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
  deviceName: string | null;
  scope: string;
  required: string[];
  optional: string[];
  suggested: string[];
}
