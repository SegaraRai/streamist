import type {
  GrantSummarySchema,
  PasskeySummarySchema,
  SessionSummarySchema,
} from "@streamist/core/account";
import {
  TRASH_RETENTION_DAYS,
  type LibraryUsageSchema,
  type TrashEntry,
} from "@streamist/core/maintenance";
import { TOKEN_SCOPES } from "@streamist/core/scopes";
import type { z } from "zod";

/** Density of account sessions, grants, and passkeys in a preview scenario. */
export type PreviewAccount = "typical" | "busy" | "empty";

/** Account data displayed in Settings: sessions, connected apps, passkeys, usage, and trash. */
export interface FixtureAccount {
  sessions: z.infer<typeof SessionSummarySchema>[];
  grants: z.infer<typeof GrantSummarySchema>[];
  passkeys: z.infer<typeof PasskeySummarySchema>[];
  usage: z.infer<typeof LibraryUsageSchema>;
  /** Deleted items in the library trash. */
  trash: TrashEntry[];
}

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const at = (ago: number) => new Date(Date.now() - ago).toISOString();
const until = (ahead: number) => new Date(Date.now() + ahead).toISOString();

const CHROME_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36";
const SAFARI_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";
const FIREFOX_LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0";
const EDGE_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36 Edg/146.0.0.0";
const CHROME_ANDROID =
  "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Mobile Safari/537.36";

function session(
  id: string,
  userAgent: string | null,
  lastSeen: number,
  current = false,
): FixtureAccount["sessions"][number] {
  return {
    id,
    createdAt: at(lastSeen + 20 * DAY),
    lastSeenAt: at(lastSeen),
    expiresAt: until(30 * DAY - lastSeen),
    userAgent,
    current,
  };
}

function grant(
  id: string,
  client: FixtureAccount["grants"][number]["client"],
  name: string | null,
  scopes: string[],
  lastUsed: number,
): FixtureAccount["grants"][number] {
  return {
    id,
    client,
    name,
    scopes,
    // Native apps require all scopes; CLI and MCP agents only require `library:read`.
    ...(client.platform === "CLI" || client.platform === "MCP"
      ? { optionalScopes: TOKEN_SCOPES.filter((scope) => scope !== "library:read") }
      : {}),
    createdAt: at(lastUsed + 12 * DAY),
    lastUsedAt: at(lastUsed),
    expiresAt: until(30 * DAY - lastUsed),
    current: false,
  };
}

/** Returns `deletedAt` and `purgeAt` timestamps for an item deleted `days` ago. */
function deletedAgo(days: number) {
  const deletedAt = Date.now() - days * DAY;
  return {
    deletedAt: new Date(deletedAt).toISOString(),
    purgeAt: new Date(deletedAt + TRASH_RETENTION_DAYS * DAY).toISOString(),
  };
}

/** One trash entry per entity kind at varying ages, with the oldest one day from purge. */
function trash(): TrashEntry[] {
  return [
    {
      id: "trash-track",
      kind: "track",
      name: "Glass Weather",
      trackCount: 1,
      imageCount: 0,
      byteSize: 48_200_000,
      ...deletedAgo(0.1),
    },
    {
      id: "trash-album",
      kind: "album",
      name: "Low Tide Sessions",
      trackCount: 11,
      imageCount: 2,
      byteSize: 612_000_000,
      ...deletedAgo(2),
    },
    {
      id: "trash-playlist",
      kind: "playlist",
      name: "Late Drive",
      trackCount: 0,
      imageCount: 1,
      byteSize: 840_000,
      ...deletedAgo(9),
    },
    {
      id: "trash-image",
      kind: "image",
      name: "back-cover.jpg",
      trackCount: 0,
      imageCount: 1,
      byteSize: 2_300_000,
      ...deletedAgo(17),
    },
    {
      id: "trash-tag",
      kind: "tag",
      name: "Rainy day",
      trackCount: 0,
      imageCount: 0,
      byteSize: 0,
      ...deletedAgo(29),
    },
  ];
}

const READ = ["library:read", "playback"];
const EDIT = [...READ, "library:write", "uploads"];

function account(kind: PreviewAccount): FixtureAccount {
  const usage: FixtureAccount["usage"] = {
    revision: 1,
    entities: {
      album: 19,
      track: 192,
      artist: 14,
      playlist: 4,
    },
    sourceBytes: 6_420_000_000,
    variantBytes: 1_870_000_000,
    pendingDeletionObjects: 0,
    deletionOutbox: {
      pending: 0,
      leased: 0,
      retrying: 0,
      completed: 0,
      protected: 0,
    },
    jobs: {},
    trash: {
      entries: 5,
      bytes: 663_300_000,
    },
    records: {
      jobItems: 240,
      artifacts: 2_310,
      commandBytes: 4_800_000,
      syncEvents: 1_250,
      plays: 3_120,
    },
    lastRepair: null,
    activeRepairJob: null,
  };
  if (kind === "empty") {
    return {
      sessions: [session("session-here", CHROME_WINDOWS, 0, true)],
      grants: [],
      passkeys: [],
      usage: {
        ...usage,
        trash: {
          entries: 0,
          bytes: 0,
        },
        records: {
          jobItems: 0,
          artifacts: 0,
          commandBytes: 0,
          syncEvents: 0,
          plays: 0,
        },
      },
      trash: [],
    };
  }
  const sessions = [
    session("session-here", CHROME_WINDOWS, 0, true),
    session("session-phone", SAFARI_IPHONE, 3 * HOUR),
    session("session-laptop", FIREFOX_LINUX, 4 * DAY),
  ];
  const grants = [
    grant(
      "grant-cli",
      {
        id: "streamist-cli",
        name: "Streamist CLI",
        platform: "CLI",
        host: null,
      },
      "Desk CLI",
      EDIT,
      2 * HOUR,
    ),
    grant(
      "grant-agent",
      {
        id: "https://claude.ai/oauth/mcp-client-metadata",
        name: "Claude",
        platform: "MCP",
        host: "claude.ai",
      },
      null,
      READ,
      DAY,
    ),
    grant(
      "grant-windows",
      {
        id: "streamist-windows",
        name: "Streamist for Windows",
        platform: "Windows",
        host: null,
      },
      null,
      [...EDIT, "account:write", "signins:read", "signins:write"],
      5 * DAY,
    ),
  ];
  const passkeys: FixtureAccount["passkeys"] = [
    {
      id: "passkey-windows",
      name: "Windows Hello",
      createdAt: at(120 * DAY),
      deviceType: "singleDevice",
      backedUp: false,
      transports: ["internal"],
    },
    {
      id: "passkey-phone",
      name: "iCloud Keychain",
      createdAt: at(40 * DAY),
      deviceType: "multiDevice",
      backedUp: true,
      transports: ["internal", "hybrid"],
    },
  ];
  if (kind === "busy") {
    sessions.push(
      session("session-mac", EDGE_MAC, 9 * DAY),
      session("session-android", CHROME_ANDROID, 13 * DAY),
      session("session-unknown", null, 21 * DAY),
    );
    grants.push(
      grant(
        "grant-android",
        {
          id: "streamist-android",
          name: "Streamist for Android",
          platform: "Android",
          host: null,
        },
        "Pixel",
        [...EDIT, "account:write", "signins:read", "signins:write"],
        6 * HOUR,
      ),
      grant(
        "grant-script",
        {
          id: "streamist-cli",
          name: "Streamist CLI",
          platform: "CLI",
          host: null,
        },
        "Nightly backup script with a long name that has to wrap somewhere",
        READ,
        16 * DAY,
      ),
    );
    passkeys.push({
      id: "passkey-key",
      name: "YubiKey 5C",
      createdAt: at(300 * DAY),
      deviceType: "singleDevice",
      backedUp: false,
      transports: ["usb", "nfc"],
    });
  }
  return {
    sessions,
    grants,
    passkeys,
    usage,
    trash: trash(),
  };
}

let loaded: {
  kind: PreviewAccount;
  account: FixtureAccount;
} | null = null;

/**
 * Returns mutable account fixture state for the current scenario, persisted for the page
 * lifetime so renames, revocations, and sign-outs behave like server mutations.
 */
export function fixtureAccount(kind: PreviewAccount): FixtureAccount {
  if (loaded?.kind !== kind) {
    loaded = {
      kind,
      account: account(kind),
    };
  }
  return loaded.account;
}
