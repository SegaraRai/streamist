import {
  GetSessionResponseSchema,
  LibrarySnapshotResponseSchema,
  ListJobsResponseSchema,
  decodeBase64UrlJson,
} from "@streamist/core";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { fixtureApp } from "./app.ts";
import { resetFixtureStore } from "./store.ts";

describe("fixture Hono server", () => {
  beforeEach(() => {
    resetFixtureStore();
  });

  it("serves schema-valid bootstrap responses for the selected profile", async () => {
    const response = await fixtureApp.request("/api/bootstrap", {
      headers: { cookie: "streamist_fixture_profile=standard" },
    });

    expect(response.status).toBe(200);
    const encodedSession = response.headers.get("x-streamist-session");
    expect(encodedSession).toBeTruthy();
    const session = GetSessionResponseSchema.parse({
      ok: true,
      data: decodeBase64UrlJson(encodedSession!),
    });
    expect(session.ok).toBe(true);

    const snapshot = LibrarySnapshotResponseSchema.parse(await response.json());
    expect(snapshot.ok).toBe(true);
    if (snapshot.ok) {
      expect(snapshot.data.entities.length).toBeGreaterThan(0);
    }
  });

  it("persists account updates across requests and resets cleanly", async () => {
    const patch = await fixtureApp.request("/api/manage/account", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName: "Updated Preview", locale: "en" }),
    });
    expect(patch.status).toBe(200);

    const after = await fixtureApp.request("/api/session");
    const parsed = GetSessionResponseSchema.parse(await after.json());
    expect(parsed.ok && parsed.data.user.displayName).toBe("Updated Preview");
    expect(parsed.ok && parsed.data.user.locale).toBe("en");

    const reset = await fixtureApp.request("/api/__fixtures/reset", { method: "POST" });
    expect(reset.status).toBe(200);

    const fresh = await fixtureApp.request("/api/session");
    const freshParsed = GetSessionResponseSchema.parse(await fresh.json());
    expect(freshParsed.ok && freshParsed.data.user.displayName).toBe("Local preview");
  });

  it("lists and deletes fixture jobs", async () => {
    const listBefore = ListJobsResponseSchema.parse(
      await (await fixtureApp.request("/api/library/jobs")).json(),
    );
    expect(listBefore.ok).toBe(true);
    if (!listBefore.ok) {
      return;
    }
    const firstId = listBefore.data.jobs[0]!.id;
    const removed = await fixtureApp.request(`/api/library/jobs/${firstId}`, { method: "DELETE" });
    expect(removed.status).toBe(200);

    const listAfter = ListJobsResponseSchema.parse(
      await (await fixtureApp.request("/api/library/jobs")).json(),
    );
    expect(listAfter.ok && listAfter.data.jobs.some(({ id }) => id === firstId)).toBe(false);
  });

  it("serves fixture artwork assets from src/fixtures/assets", async () => {
    const response = await fixtureApp.request("/media/fixtures/blue-hour-anime.webp");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
  });

  it("serves OAuth consent preview requests", async () => {
    const response = await fixtureApp.request("/oauth/request/fixture-mcp");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; data: { client: { id: string } } };
    expect(body.ok).toBe(true);
    expect(body.data.client.id).toBe("streamist-mcp-http");
  });
});
