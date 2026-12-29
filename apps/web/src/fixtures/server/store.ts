import type { InvitationSummarySchema, MemberSummarySchema } from "@streamist/core/account";
import type { Session } from "@streamist/core/api";
import type { LibraryPolicy } from "@streamist/core/guidance";
import type { PendingUploadSchema, PublicJobDetail } from "@streamist/core/ingest";
import type { Profile, ProfileVisibilityRule } from "@streamist/core/library";
import {
  TRASH_RETENTION_DAYS,
  type BackupStatus,
  type TrashEntry,
} from "@streamist/core/maintenance";
import type { PlaySummary } from "@streamist/core/playback";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod";

import { fixtureAccount, type FixtureAccount } from "../account.ts";
import { fixtureUuid } from "../entities.ts";
import { fixturePlays } from "../plays.ts";
import { fixtureBackups, fixtureJobDetails, type FixtureProfileId } from "../profiles.ts";
import type { PreviewScenario } from "../scenarios.ts";

export const FIXTURE_EPOCH = "2026-07-31T12:00:00.000Z";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();

export type FixtureMember = z.infer<typeof MemberSummarySchema>;
export type FixtureInvitation = z.infer<typeof InvitationSummarySchema>;
export type FixturePendingUpload = z.infer<typeof PendingUploadSchema>;

export interface FixtureProfileState {
  session: Session;
  profiles: Profile[];
  activeProfileId: Profile["id"];
  profileRules: Map<string, ProfileVisibilityRule[]>;
  jobs: Map<string, PublicJobDetail>;
  pendingUploads: FixturePendingUpload[];
  members: FixtureMember[];
  invitations: FixtureInvitation[];
  backups: BackupStatus;
  trash: TrashEntry[];
  policy: LibraryPolicy;
  /** Play history entries ordered most recent first. */
  plays: PlaySummary[];
  revision: number;
}

export interface FixtureEnv {
  Variables: {
    profile: FixtureProfileId;
    scenario: PreviewScenario;
    state: FixtureProfileState;
    account: FixtureAccount;
  };
}

const stateCache = new Map<string, FixtureProfileState>();
const accountCache = new Map<string, FixtureAccount>();

function buildProfiles(
  profile: FixtureProfileId,
  mode: PreviewScenario["profiles"],
): {
  profiles: Profile[];
  activeProfileId: Profile["id"];
  profileRules: Map<string, ProfileVisibilityRule[]>;
} {
  const ownerId = fixtureUuid("profile", `${profile}:owner`);
  const owner: Profile = {
    id: ownerId,
    name: "Owner",
    kind: "owner",
    defaultVisibility: "visible",
    policyRevision: 1,
    createdAt: FIXTURE_EPOCH,
    updatedAt: FIXTURE_EPOCH,
  };
  const profileRules = new Map<string, ProfileVisibilityRule[]>();

  if (!mode || mode === "empty") {
    return { profiles: [owner], activeProfileId: ownerId, profileRules };
  }

  const managedSpecs: { key: string; name: string; defaultVisibility: "visible" | "hidden" }[] =
    mode === "busy"
      ? [
          { key: "work", name: "Work BGM", defaultVisibility: "hidden" },
          { key: "kids", name: "Kids Room", defaultVisibility: "hidden" },
          { key: "living", name: "Living Room Speaker", defaultVisibility: "visible" },
          { key: "car", name: "Car Audio", defaultVisibility: "visible" },
          { key: "sleep", name: "Late Night & Ambient", defaultVisibility: "hidden" },
          { key: "guests", name: "Guest Mode", defaultVisibility: "hidden" },
          { key: "studio", name: "Studio Reference", defaultVisibility: "visible" },
          { key: "commute", name: "Commute Offline Set", defaultVisibility: "hidden" },
        ]
      : [
          { key: "work", name: "Work BGM", defaultVisibility: "hidden" },
          { key: "living", name: "Living Room", defaultVisibility: "visible" },
        ];

  const managed: Profile[] = managedSpecs.map((spec, index) => ({
    id: fixtureUuid("profile", `${profile}:${spec.key}`),
    name: spec.name,
    kind: "managed",
    defaultVisibility: spec.defaultVisibility,
    policyRevision: index + 1,
    createdAt: ago((index + 1) * DAY),
    updatedAt: ago((index + 1) * HOUR),
  }));

  const firstManaged = managed[0];
  if (firstManaged) {
    profileRules.set(firstManaged.id, [
      {
        profileId: firstManaged.id,
        subjectType: "tag",
        subjectId: fixtureUuid("tag", "g1") as ProfileVisibilityRule["subjectId"],
        effect: "include",
      } as ProfileVisibilityRule,
    ]);
  }

  return {
    profiles: [owner, ...managed],
    activeProfileId: mode === "managed" && firstManaged ? firstManaged.id : ownerId,
    profileRules,
  };
}

function embeddedCueJobs(): Map<string, PublicJobDetail> {
  const map = new Map<string, PublicJobDetail>();
  const job1 = fixtureUuid("job", "embedded-cue-encoding") as PublicJobDetail["id"];
  const item1a = fixtureUuid("job-item", "embedded-cue-disc1") as NonNullable<
    PublicJobDetail["files"][number]["itemId"]
  >;
  const item1b = fixtureUuid("job-item", "embedded-cue-disc2") as NonNullable<
    PublicJobDetail["files"][number]["itemId"]
  >;
  map.set(job1, {
    id: job1,
    label: "Disc 1.flac + 1 more",
    firstFilename: "Disc 1.flac",
    fileCount: 2,
    kind: "ingest",
    status: "partially_succeeded",
    executor: "cloud",
    progress: { processed: 2, total: 2, percent: 100 },
    requestedAt: ago(15 * 60_000),
    startedAt: ago(15 * 60_000 - 2_000),
    finishedAt: ago(14 * 60_000),
    updatedAt: ago(14 * 60_000),
    files: [
      {
        itemId: item1a,
        filename: "Disc 1.flac",
        kind: "audio",
        status: "succeeded",
        attempt: 1,
        failure: null,
        updatedAt: ago(14 * 60_000),
      },
      {
        itemId: item1b,
        filename: "Disc 2.flac",
        kind: "audio",
        status: "failed",
        attempt: 1,
        failure: {
          code: "embedded_cue_encoding_ambiguous",
          retryable: true,
        },
        embeddedCue: {
          encoding: "shift_jis",
          readings: [
            {
              encoding: "shift_jis",
              text: [
                'PERFORMER "海辺の楽団"',
                'TITLE "夜明けの港 Disc 2"',
                'FILE "CDImage.wav" WAVE',
                "  TRACK 01 AUDIO",
                '    TITLE "霧の防波堤"',
                "    INDEX 01 00:00:00",
                "  TRACK 02 AUDIO",
                '    TITLE "一番船の汽笛"',
                "    INDEX 01 04:12:00",
              ].join("\n"),
            },
            {
              encoding: "euc-jp",
              text: [
                'PERFORMER "鮴仼偺妝抃"',
                'TITLE "柤柧偗偺峠 Disc 2"',
                'FILE "CDImage.wav" WAVE',
                "  TRACK 01 AUDIO",
                '    TITLE "柤偺杊攇捇"',
                "    INDEX 01 00:00:00",
                "  TRACK 02 AUDIO",
                '    TITLE "堦斣慏偺婘揓"',
                "    INDEX 01 04:12:00",
              ].join("\n"),
            },
            {
              encoding: "windows-1252",
              text: [
                'PERFORMER "ŠC•Ó‚ÌŠy’c"',
                'TITLE "–é–¾‚¯‚Ì‘` Disc 2"',
                'FILE "CDImage.wav" WAVE',
                "  TRACK 01 AUDIO",
                '    TITLE "–¶‚Ì–h”g’ñ"',
                "    INDEX 01 00:00:00",
                "  TRACK 02 AUDIO",
                '    TITLE "ˆê”Ô‘D‚Ì‹@“J"',
                "    INDEX 01 04:12:00",
              ].join("\n"),
            },
          ],
        },
        updatedAt: ago(14 * 60_000),
      },
    ],
    importedTracks: [],
  });

  const job2 = fixtureUuid("job", "embedded-cue-invalid") as PublicJobDetail["id"];
  const item2 = fixtureUuid("job-item", "embedded-cue-invalid") as NonNullable<
    PublicJobDetail["files"][number]["itemId"]
  >;
  map.set(job2, {
    id: job2,
    label: "live-bootleg.wv",
    firstFilename: "live-bootleg.wv",
    fileCount: 1,
    kind: "ingest",
    status: "failed",
    executor: "cloud",
    progress: { processed: 1, total: 1, percent: 100 },
    requestedAt: ago(30 * 60_000),
    startedAt: ago(30 * 60_000 - 2_000),
    finishedAt: ago(29 * 60_000),
    updatedAt: ago(29 * 60_000),
    files: [
      {
        itemId: item2,
        filename: "live-bootleg.wv",
        kind: "audio",
        status: "failed",
        attempt: 1,
        failure: {
          code: "embedded_cue_invalid",
          retryable: true,
        },
        updatedAt: ago(29 * 60_000),
      },
    ],
    importedTracks: [],
  });

  const job3 = fixtureUuid("job", "embedded-cue-range") as PublicJobDetail["id"];
  const item3 = fixtureUuid("job-item", "embedded-cue-range") as NonNullable<
    PublicJobDetail["files"][number]["itemId"]
  >;
  map.set(job3, {
    id: job3,
    label: "01-single-with-album-cue.flac",
    firstFilename: "01-single-with-album-cue.flac",
    fileCount: 1,
    kind: "ingest",
    status: "failed",
    executor: "local",
    progress: { processed: 1, total: 1, percent: 100 },
    requestedAt: ago(45 * 60_000),
    startedAt: ago(45 * 60_000 - 2_000),
    finishedAt: ago(44 * 60_000),
    updatedAt: ago(44 * 60_000),
    files: [
      {
        itemId: item3,
        filename: "01-single-with-album-cue.flac",
        kind: "audio",
        status: "failed",
        attempt: 1,
        failure: {
          code: "embedded_cue_out_of_range",
          retryable: true,
        },
        updatedAt: ago(44 * 60_000),
      },
    ],
    importedTracks: [],
  });

  return map;
}

function buildJobs(mode: PreviewScenario["uploads"]): Map<string, PublicJobDetail> {
  if (mode === "empty") {
    return new Map();
  }
  if (mode === "embedded-cue") {
    return embeddedCueJobs();
  }
  const map = new Map<string, PublicJobDetail>(
    Object.entries(fixtureJobDetails).map(([id, detail]) => [id, structuredClone(detail)]),
  );
  if (mode === "busy") {
    const template = [...map.values()][0]!;
    for (let index = 1; index <= 18; index += 1) {
      const id = fixtureUuid("job", `busy-${String(index)}`) as PublicJobDetail["id"];
      const status =
        index % 5 === 0
          ? "failed"
          : index % 4 === 0
            ? "partially_succeeded"
            : index % 3 === 0
              ? "running"
              : "succeeded";
      map.set(id, {
        ...structuredClone(template),
        id,
        label: `Archive Disc ${String(index).padStart(2, "0")}.flac + 6 more`,
        status,
        progress: {
          processed: status === "running" ? 3 : 7,
          total: 7,
          percent: status === "running" ? 43 : 100,
        },
        requestedAt: ago(index * HOUR),
        updatedAt: ago(index * HOUR - 5 * 60_000),
      });
    }
  }
  return map;
}

function buildPendingUploads(mode: PreviewScenario["uploads"]): FixturePendingUpload[] {
  if (!mode || mode === "empty" || mode === "embedded-cue") {
    return [];
  }
  const names =
    mode === "busy"
      ? [
          "01-harbor-fog.flac",
          "02-night-ferry.flac",
          "03-distant-bell.wav",
          "04-rain-on-glass.flac",
          "cover-scan-600dpi.png",
        ]
      : ["01-harbor-fog.flac", "cover-scan.jpg"];
  return names.map((filename, index) => ({
    sourceId: fixtureUuid("source", `pending-${String(index)}`) as FixturePendingUpload["sourceId"],
    sourceFileId: fixtureUuid(
      "source-file",
      `pending-${String(index)}`,
    ) as FixturePendingUpload["sourceFileId"],
    mode: "multipart",
    uploadId: `fixture-upload-${String(index + 1)}`,
    filename,
    kind: filename.endsWith(".png") || filename.endsWith(".jpg") ? "image" : "audio",
    cueBinding: null,
    mediaType: filename.endsWith(".png")
      ? "image/png"
      : filename.endsWith(".jpg")
        ? "image/jpeg"
        : "audio/flac",
    byteSize: 42_000_000 + index * 11_500_000,
    createdAt: ago((index + 2) * HOUR),
    lastActivityAt: ago((index + 1) * HOUR),
    uploadUrl: null,
    expiresAt: null,
    checkpointedParts: [],
  }));
}

function buildInstance(
  userId: Session["user"]["id"],
  mode: PreviewScenario["instance"],
): {
  instanceOwner: boolean;
  members: FixtureMember[];
  invitations: FixtureInvitation[];
  backups: BackupStatus;
} {
  const instanceOwner = mode !== undefined && mode !== "non-owner";
  const ownerMember: FixtureMember = {
    id: userId,
    username: "preview",
    displayName: "Local preview",
    owner: true,
    createdAt: ago(180 * DAY),
    lastActiveAt: ago(5 * 60_000),
  };

  if (!mode || mode === "empty" || mode === "non-owner") {
    return {
      instanceOwner,
      members: [ownerMember],
      invitations: [],
      backups: {
        latest: {
          startedAt: ago(4 * HOUR),
          finishedAt: ago(4 * HOUR - 62_000),
          outcome: "succeeded",
          libraries: 1,
          failures: [],
          error: null,
        },
        lastSucceededAt: ago(4 * HOUR - 62_000),
        nextRunAt: ahead(20 * HOUR),
        blockedBy: null,
      },
    };
  }

  const extraMemberCount = mode === "busy" ? 11 : 2;
  const members: FixtureMember[] = [
    ownerMember,
    ...Array.from({ length: extraMemberCount }, (_, index) => ({
      id: fixtureUuid("member", String(index + 1)),
      username: index === 0 ? "mira" : index === 1 ? "nacre" : `listener${String(index + 1)}`,
      displayName:
        index === 0 ? "Mira Vale" : index === 1 ? "Nacre" : `Listener ${String(index + 1)}`,
      owner: false,
      createdAt: ago((120 - index * 7) * DAY),
      lastActiveAt: index === 1 ? null : ago((index + 1) * 3 * HOUR),
    })),
  ];

  const invitationCount = mode === "busy" ? 6 : 2;
  const invitations: FixtureInvitation[] = Array.from({ length: invitationCount }, (_, index) => ({
    id: fixtureUuid("invitation", String(index + 1)),
    username: index % 2 === 0 ? `guest-${String(index + 1)}` : null,
    createdAt: ago((index + 1) * DAY),
    expiresAt: ahead((7 - index) * DAY),
  }));

  let backups: BackupStatus = structuredClone(fixtureBackups);
  if (mode === "backup-failed") {
    backups = {
      latest: {
        startedAt: ago(2 * HOUR),
        finishedAt: ago(2 * HOUR - 18_000),
        outcome: "failed",
        libraries: 0,
        failures: [],
        error: "R2 bucket write failed: access denied",
      },
      lastSucceededAt: ago(3 * DAY),
      nextRunAt: ahead(22 * HOUR),
      blockedBy: null,
    };
  } else if (mode === "backup-running") {
    backups = {
      latest: {
        startedAt: ago(45_000),
        finishedAt: null,
        outcome: "running",
        libraries: 1,
        failures: [],
        error: null,
      },
      lastSucceededAt: ago(24 * HOUR),
      nextRunAt: ahead(24 * HOUR),
      blockedBy: "running",
    };
  } else if (mode === "backup-ok") {
    backups = {
      latest: {
        startedAt: ago(3 * HOUR),
        finishedAt: ago(3 * HOUR - 80_000),
        outcome: "succeeded",
        libraries: members.length,
        failures: [],
        error: null,
      },
      lastSucceededAt: ago(3 * HOUR - 80_000),
      nextRunAt: ahead(21 * HOUR),
      blockedBy: null,
    };
  }

  return { instanceOwner, members, invitations, backups };
}

function buildTrash(account: FixtureAccount, mode: PreviewScenario["trash"]): TrashEntry[] {
  if (mode === "empty") {
    return [];
  }
  const base = structuredClone(account.trash);
  if (mode !== "busy") {
    return base;
  }
  const kinds: TrashEntry["kind"][] = ["track", "album", "playlist", "image", "tag"];
  const extra: TrashEntry[] = Array.from({ length: 19 }, (_, index) => {
    const deletedAt = Date.now() - (index + 1) * DAY;
    const kind = kinds[index % kinds.length]!;
    return {
      id: `trash-busy-${String(index + 1)}`,
      kind,
      name:
        kind === "album"
          ? `Deleted Album Volume ${String(index + 1)}`
          : kind === "track"
            ? `Deleted Recording ${String(index + 1)}`
            : kind === "playlist"
              ? `Old Mix ${String(index + 1)}`
              : kind === "image"
                ? `scan-${String(index + 1)}.jpg`
                : `Unused Tag ${String(index + 1)}`,
      trackCount: kind === "album" ? 10 : kind === "track" ? 1 : 0,
      imageCount: kind === "image" || kind === "album" ? 1 : 0,
      byteSize: kind === "tag" ? 0 : 18_400_000 * ((index % 5) + 1),
      deletedAt: new Date(deletedAt).toISOString(),
      purgeAt: new Date(deletedAt + TRASH_RETENTION_DAYS * DAY).toISOString(),
    };
  });
  return [...base, ...extra];
}

function createState(profile: FixtureProfileId, scenario: PreviewScenario): FixtureProfileState {
  const userId = fixtureUuid("user", profile) as Session["user"]["id"];
  const account = fixtureAccount(scenario.account ?? "typical");
  const { profiles, activeProfileId, profileRules } = buildProfiles(profile, scenario.profiles);
  const { instanceOwner, members, invitations, backups } = buildInstance(userId, scenario.instance);

  return {
    session: {
      user: {
        id: userId,
        username: "preview",
        displayName: "Local preview",
        locale: "ja",
        localeSetting: "ja",
        revision: 1,
        createdAt: FIXTURE_EPOCH,
        updatedAt: FIXTURE_EPOCH,
      },
      revision: 1,
      instanceOwner,
      serverVersion: "0.0.0-fixture",
    },
    profiles,
    activeProfileId,
    profileRules,
    jobs: buildJobs(scenario.uploads),
    pendingUploads: buildPendingUploads(scenario.uploads),
    members,
    invitations,
    backups,
    trash: buildTrash(account, scenario.trash),
    policy: {
      text: "",
      version: 0,
      updatedAt: null,
    },
    plays: fixturePlays(profile),
    revision: 1,
  };
}

export function getFixtureProfileState(
  profile: FixtureProfileId,
  scenario: PreviewScenario,
): FixtureProfileState {
  const key = `${profile}:${scenario.id}`;
  let state = stateCache.get(key);
  if (!state) {
    state = createState(profile, scenario);
    stateCache.set(key, state);
  }
  return state;
}

function buildRepairReport(
  revision: number,
  mode: PreviewScenario["repair"],
  applied: boolean,
): NonNullable<FixtureAccount["usage"]["lastRepair"]>["report"] {
  if (mode === "clean") {
    return {
      revision,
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
      applied,
      eventIds: [],
    };
  }
  if (mode === "large-backfill" || mode === "running") {
    return {
      revision,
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
      outdatedImages: 6,
      queuedImageRefreshes: applied ? 6 : 0,
      outdatedMetadata: 42,
      queuedMetadataBackfills: applied ? 42 : 0,
      localRepairJobIds: [],
      objectScanTruncated: false,
      jobScanTruncated: false,
      applied,
      eventIds: [],
    };
  }
  if (mode === "issues") {
    return {
      revision,
      danglingPlaylistEntries: 2,
      danglingImageOwners: 0,
      danglingTrackAlbumIds: 0,
      danglingTrackArtistIds: 0,
      orphanVariants: 1,
      unattachedFiles: 0,
      unusedArtists: applied ? 0 : 5,
      terminalJobsMissingEntities: 0,
      missingVariantObjects: 0,
      missingSourceObjects: 0,
      unreferencedArtifactObjects: 3,
      requeuedJobs: 0,
      queuedArtifactDeletions: applied ? 3 : 0,
      outdatedImages: 2,
      queuedImageRefreshes: applied ? 2 : 0,
      outdatedMetadata: 4,
      queuedMetadataBackfills: applied ? 4 : 0,
      localRepairJobIds: [],
      objectScanTruncated: false,
      jobScanTruncated: false,
      applied,
      eventIds: [],
    };
  }
  return {
    revision,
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
    unreferencedArtifactObjects: 2,
    requeuedJobs: 0,
    queuedArtifactDeletions: applied ? 2 : 0,
    outdatedImages: 0,
    queuedImageRefreshes: 0,
    outdatedMetadata: 0,
    queuedMetadataBackfills: 0,
    localRepairJobIds: [],
    objectScanTruncated: false,
    jobScanTruncated: false,
    applied,
    eventIds: [],
  };
}

export function buildFixtureRepairReport(
  scenario: PreviewScenario,
  revision: number,
  applied: boolean,
): NonNullable<FixtureAccount["usage"]["lastRepair"]>["report"] {
  return buildRepairReport(revision, scenario.repair, applied);
}

export function getFixtureAccountState(scenario: PreviewScenario): FixtureAccount {
  const existing = accountCache.get(scenario.id);
  if (existing) {
    return existing;
  }
  const base = fixtureAccount(scenario.account ?? "typical");
  const usage: FixtureAccount["usage"] = {
    ...base.usage,
    lastRepair:
      scenario.repair !== undefined
        ? {
            checkedAt: ago(scenario.repair === "running" ? 5 * 60_000 : 12 * HOUR),
            applied: scenario.repair === "running",
            trigger: scenario.repair === "clean" ? "scheduled" : "manual",
            report: buildRepairReport(
              base.usage.revision,
              scenario.repair,
              scenario.repair === "running",
            ),
          }
        : null,
    activeRepairJob:
      scenario.repair === "running"
        ? {
            jobId: fixtureUuid("job", "fixture-repair-running"),
            totalItems: 48,
            completedItems: 18,
            failedItems: 0,
            runningItems: 2,
            pendingItems: 28,
          }
        : null,
  };
  const created: FixtureAccount = { ...base, usage };
  accountCache.set(scenario.id, created);
  return created;
}

/** Resets all in-memory fixture mutations back to their initial state. */
export function resetFixtureStore(): void {
  stateCache.clear();
  accountCache.clear();
}

export function ok<T>(c: Context<FixtureEnv>, data: T, status: ContentfulStatusCode = 200) {
  return c.json({ ok: true, data }, status);
}

export function fail(
  c: Context<FixtureEnv>,
  status: ContentfulStatusCode,
  code: string,
  message: string,
  extra?: Record<string, unknown>,
) {
  return c.json({ ok: false, error: { code, message, ...extra } }, status);
}

export async function readJsonBody(c: Context<FixtureEnv>): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await c.req.json();
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
