import { InvitationCreatedSchema } from "@streamist/core/account";
import {
  BootstrapResponseSchema,
  GetSessionResponseSchema,
  ListJobsResponseSchema,
  ListPendingUploadsResponseSchema,
  SystemReadinessResponseSchema,
} from "@streamist/core/api";
import { ProfilesResponseSchema } from "@streamist/core/library";
import {
  BackupStatusSchema,
  RepairReportSchema,
  TRASH_RESTORE_REQUIRES,
  TrashListSchema,
  TrashRestoreResultSchema,
} from "@streamist/core/maintenance";
import {
  ArtistMergePreviewSchema,
  ArtistSplitPreviewSchema,
  LibraryCommandReceiptSchema,
} from "@streamist/core/management";
import { createUuidV7 } from "@streamist/core/primitives";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { fixtureApp } from "./app.ts";
import { resetFixtureStore } from "./store.ts";

const cookie = (scenario: string, profile = "standard") => ({
  cookie: `streamist_fixture_profile=${profile}; streamist_preview_scenario=${scenario}`,
});

describe("fixture Hono server", () => {
  beforeEach(() => {
    resetFixtureStore();
  });

  it("returns session, profiles and library in a single page response", async () => {
    const response = await fixtureApp.request("/api/bootstrap?view=home", {
      headers: cookie("alone"),
    });
    expect(response.status).toBe(200);
    const result = BootstrapResponseSchema.parse(await response.json());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.library.entities.length).toBeGreaterThan(0);
      const track = result.data.library.entities.find((entity) => entity.entityType === "track");
      expect(track?.variants.length).toBeGreaterThan(0);
    }
  });

  it("returns only the subset of a large library required by the current page", async () => {
    const response = await fixtureApp.request("/api/bootstrap?view=search&q=zzz", {
      headers: cookie("alone", "large"),
    });
    const result = BootstrapResponseSchema.parse(await response.json());
    expect(result.ok && result.data.library.part?.search).toEqual({
      query: "zzz",
      counts: { album: 0, artist: 0, playlist: 0, track: 0 },
    });
  });

  it("persists account updates across requests and resets cleanly", async () => {
    const patch = await fixtureApp.request("/api/manage/account", {
      method: "PATCH",
      headers: { "content-type": "application/json", ...cookie("alone") },
      body: JSON.stringify({ displayName: "Updated Preview", locale: "en" }),
    });
    expect(patch.status).toBe(200);

    const after = await fixtureApp.request("/api/session", { headers: cookie("alone") });
    const parsed = GetSessionResponseSchema.parse(await after.json());
    expect(parsed.ok && parsed.data.user.displayName).toBe("Updated Preview");

    const reset = await fixtureApp.request("/api/__fixtures/reset", { method: "POST" });
    expect(reset.status).toBe(200);

    const fresh = await fixtureApp.request("/api/session", { headers: cookie("alone") });
    const freshParsed = GetSessionResponseSchema.parse(await fresh.json());
    expect(freshParsed.ok && freshParsed.data.user.displayName).toBe("Local preview");
  });

  it("saves the library policy unless it changed elsewhere", async () => {
    const save = (text: string, baseVersion: number) =>
      fixtureApp.request("/api/manage/library/policy", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          ...cookie("alone"),
        },
        body: JSON.stringify({ text, baseVersion }),
      });
    expect((await save("Keep it", 0)).status).toBe(200);
    expect((await save("Overwrite it", 0)).status).toBe(409);
    const read = await fixtureApp.request("/api/manage/library/policy", {
      headers: cookie("alone"),
    });
    expect(await read.json()).toMatchObject({
      data: {
        text: "Keep it",
        version: 1,
      },
    });
    await fixtureApp.request("/api/__fixtures/reset", {
      method: "POST",
    });
  });

  it("serves instance owner, members, invitations, and backup states", async () => {
    const sessionRes = await fixtureApp.request("/api/session", {
      headers: cookie("instance-typical"),
    });
    const session = GetSessionResponseSchema.parse(await sessionRes.json());
    expect(session.ok && session.data.instanceOwner).toBe(true);

    const backupRes = await fixtureApp.request("/api/manage/instance/backups", {
      headers: cookie("instance-backup-failed"),
    });
    const backupBody = (await backupRes.json()) as { data: unknown };
    const backup = BackupStatusSchema.parse(backupBody.data);
    expect(backup.latest?.outcome).toBe("failed");

    const startBackup = () =>
      fixtureApp.request("/api/manage/instance/backups", {
        method: "POST",
        headers: cookie("instance-backup-failed"),
      });
    const startRes = await startBackup();
    expect(startRes.status).toBe(202);
    const started = BackupStatusSchema.parse(((await startRes.json()) as { data: unknown }).data);
    expect(started).toMatchObject({ latest: { outcome: "running" }, blockedBy: "running" });
    expect((await startBackup()).status).toBe(409);

    const createRes = await fixtureApp.request("/api/manage/instance/invitations", {
      method: "POST",
      headers: { "content-type": "application/json", ...cookie("instance-typical") },
      body: JSON.stringify({ username: "newbie" }),
    });
    expect(createRes.status).toBe(201);
    const created = InvitationCreatedSchema.parse(
      ((await createRes.json()) as { data: unknown }).data,
    );
    expect(created.invitation.username).toBe("newbie");
  });

  it("supports empty, typical, busy, and managed profile scenarios", async () => {
    const emptyRes = await fixtureApp.request("/api/manage/profiles", {
      headers: cookie("profiles-empty"),
    });
    const emptyProfiles = ProfilesResponseSchema.parse(
      ((await emptyRes.json()) as { data: unknown }).data,
    );
    expect(emptyProfiles.profiles).toHaveLength(1);

    const managedRes = await fixtureApp.request("/api/manage/profiles", {
      headers: cookie("profiles-managed-view"),
    });
    const managedProfiles = ProfilesResponseSchema.parse(
      ((await managedRes.json()) as { data: unknown }).data,
    );
    const active = managedProfiles.profiles.find((p) => p.id === managedProfiles.activeProfileId);
    expect(active?.kind).toBe("managed");
  });

  it("supports trash density scenarios and restore-blocked refusal", async () => {
    const busyRes = await fixtureApp.request("/api/manage/library/trash", {
      headers: cookie("trash-busy"),
    });
    const busyTrash = TrashListSchema.parse(((await busyRes.json()) as { data: unknown }).data);
    expect(busyTrash.entries.length).toBeGreaterThan(15);

    const blockedRes = await fixtureApp.request("/api/manage/library/trash/trash-track/restore", {
      method: "POST",
      headers: cookie("trash-restore-blocked"),
    });
    expect(blockedRes.status).toBe(409);
    const blockedBody = (await blockedRes.json()) as {
      error: { code: string; requires: string[] };
    };
    expect(blockedBody.error.code).toBe(TRASH_RESTORE_REQUIRES);
    // Returned as IDs so the UI can identify which parent item must be restored first.
    const ids = busyTrash.entries.map(({ id }) => id);
    expect(ids).toEqual(expect.arrayContaining(blockedBody.error.requires));
    expect(blockedBody.error.requires).toHaveLength(1);
  });

  it("restores a deleted item once and returns 404 on repeat", async () => {
    const restore = () =>
      fixtureApp.request("/api/manage/library/trash/trash-track/restore", {
        method: "POST",
        headers: cookie("trash-typical"),
      });
    const { data } = (await (await restore()).json()) as { data: unknown };
    expect(TrashRestoreResultSchema.parse(data).restored).toBe(1);
    expect((await restore()).status).toBe(404);
  });

  it("supports upload readiness, interrupted uploads, and jobs density", async () => {
    const degradedRes = await fixtureApp.request("/api/system/readiness", {
      headers: cookie("upload-degraded"),
    });
    const degraded = SystemReadinessResponseSchema.parse(await degradedRes.json());
    expect(degraded.ok && degraded.data.capabilities.mediaTransform.state).toBe("degraded");

    const pendingRes = await fixtureApp.request("/api/uploads", {
      headers: cookie("upload-busy"),
    });
    const pending = ListPendingUploadsResponseSchema.parse(await pendingRes.json());
    expect(pending.ok && pending.data.uploads.length).toBe(5);

    const emptyJobsRes = await fixtureApp.request("/api/library/jobs", {
      headers: cookie("upload-empty"),
    });
    const emptyJobs = ListJobsResponseSchema.parse(await emptyJobsRes.json());
    expect(emptyJobs.ok && emptyJobs.data.jobs.length).toBe(0);

    const cueJobsRes = await fixtureApp.request("/api/library/jobs", {
      headers: cookie("upload-embedded-cue"),
    });
    const cueJobs = ListJobsResponseSchema.parse(await cueJobsRes.json());
    expect(cueJobs.ok && cueJobs.data.jobs.length).toBe(3);
    const encodingJobId = cueJobs.ok ? cueJobs.data.jobs[0]!.id : "";
    const detailRes = await fixtureApp.request(`/api/library/jobs/${encodingJobId}`, {
      headers: cookie("upload-embedded-cue"),
    });
    const detail = (await detailRes.json()) as {
      ok: boolean;
      data: {
        status: string;
        files: {
          itemId?: string;
          failure?: { code: string } | null;
          embeddedCue?: unknown;
        }[];
      };
    };
    expect(detail.ok).toBe(true);
    const ambiguous = detail.data.files.find(
      (file) => file.failure?.code === "embedded_cue_encoding_ambiguous",
    );
    expect(ambiguous?.itemId).toBeTruthy();
    expect(ambiguous?.embeddedCue).toBeTruthy();

    const retryRes = await fixtureApp.request(`/api/library/jobs/${encodingJobId}/retry`, {
      method: "POST",
      headers: { "content-type": "application/json", ...cookie("upload-embedded-cue") },
      body: JSON.stringify({
        itemId: ambiguous?.itemId,
        embeddedCue: { mode: "encoding", encoding: "shift_jis" },
      }),
    });
    expect(retryRes.status).toBe(200);
    const afterRes = await fixtureApp.request(`/api/library/jobs/${encodingJobId}`, {
      headers: cookie("upload-embedded-cue"),
    });
    const after = (await afterRes.json()) as { ok: boolean; data: { status: string } };
    expect(after.ok && after.data.status).toBe("succeeded");
  });

  it("handles library commands, artist merge preview, and repair", async () => {
    const commandId = createUuidV7();
    const cmdRes = await fixtureApp.request("/api/manage/library/commands", {
      method: "POST",
      headers: { "content-type": "application/json", ...cookie("alone") },
      body: JSON.stringify({ commandId }),
    });
    const receipt = LibraryCommandReceiptSchema.parse(
      ((await cmdRes.json()) as { data: unknown }).data,
    );
    expect(receipt.outcome).toBe("applied");

    const snapRes = await fixtureApp.request("/api/bootstrap?view=artists", {
      headers: cookie("alone"),
    });
    const snap = BootstrapResponseSchema.parse(await snapRes.json());
    const artists = snap.ok
      ? snap.data.library.entities.filter((e) => e.entityType === "artist")
      : [];
    const mergeRes = await fixtureApp.request("/api/manage/library/artist-merge-preview", {
      method: "POST",
      headers: {
        ...cookie("alone"),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        sourceArtistId: artists[0]!.id,
        targetArtistId: artists[1]!.id,
      }),
    });
    expect(mergeRes.status).toBe(200);
    ArtistMergePreviewSchema.parse(((await mergeRes.json()) as { data: unknown }).data);

    const splitRes = await fixtureApp.request("/api/manage/library/artist-split-preview", {
      method: "POST",
      headers: { ...cookie("alone"), "content-type": "application/json" },
      body: JSON.stringify({
        sourceArtistId: artists[0]!.id,
        parts: [{ artistId: artists[1]!.id }, { artistId: artists[2]!.id }],
      }),
    });
    expect(splitRes.status).toBe(200);
    ArtistSplitPreviewSchema.parse(((await splitRes.json()) as { data: unknown }).data);

    const repairRes = await fixtureApp.request("/api/manage/library/repair", {
      method: "POST",
      headers: cookie("alone"),
    });
    RepairReportSchema.parse(((await repairRes.json()) as { data: unknown }).data);
  });

  it("handles signed-out login, registration links, OAuth errors, and scenario faults", async () => {
    const signedOut = await fixtureApp.request("/api/session", { headers: cookie("login") });
    expect(signedOut.status).toBe(401);

    const openInvite = await fixtureApp.request("/api/auth/register/invitation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "fixture-open" }),
    });
    expect(openInvite.status).toBe(200);

    const answeredOauth = await fixtureApp.request("/oauth/request/fixture-answered");
    expect(answeredOauth.status).toBe(409);

    const faultRes = await fixtureApp.request("/api/manage/account", {
      method: "PATCH",
      headers: { "content-type": "application/json", ...cookie("fault-server-error") },
      body: JSON.stringify({ displayName: "Nope" }),
    });
    expect(faultRes.status).toBe(500);
  });

  it("serves both image and silent WebM audio assets", async () => {
    const image = await fixtureApp.request("/media/fixtures/blue-hour-anime.webp");
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/webp");

    const audio = await fixtureApp.request("/media/fixtures/silence.webm");
    expect(audio.status).toBe(200);
    expect(audio.headers.get("content-type")).toBe("audio/webm");
    expect((await audio.arrayBuffer()).byteLength).toBeGreaterThan(100);
  });
});
