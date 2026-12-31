import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  applyArtistMerge,
  cachedAppData,
  getArtistMergePreview,
  ApiRequestError,
  requestJson,
  retryJob,
} from "./api.ts";
import { ClientContext } from "./client-context.svelte";

vi.mock("#lib/offline/db.ts", () => ({
  databaseFor: () => ({
    state: { get: async () => ({ revision: 5, updatedAt: "2026-01-01T00:00:00.000Z" }) },
    entities: { toArray: async () => [] },
  }),
}));

const client = new ClientContext({ account: null, profile: undefined, prefix: "" });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("API client", () => {
  it("sends credentials and JSON content type for request bodies", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await requestJson(client, "/example", { method: "POST", body: JSON.stringify({ value: 1 }) });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/example");
    expect(init.credentials).toBe("include");
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
  });

  it("does not force a content type when no body is present", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await requestJson(client, "/example");

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).has("content-type")).toBe(false);
  });

  it("returns null for an empty 204 response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));

    await expect(requestJson(client, "/empty")).resolves.toBeNull();
  });

  it("opens the saved library without asking the server", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const user = {
      id: "01900000-0000-7000-8000-000000000001",
      username: "alex",
      displayName: "Alex",
      locale: "en",
      localeSetting: "auto",
      revision: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const session = { user, revision: 5, instanceOwner: true, serverVersion: "1" };
    const saved = new Map([["streamist:last-session", JSON.stringify(session)]]);
    vi.stubGlobal("localStorage", { getItem: (key: string) => saved.get(key) ?? null });
    const profiles = { profiles: [], activeProfileId: "p" };

    await expect(cachedAppData(client, profiles)).resolves.toMatchObject({
      disconnected: true,
      profiles,
      session: { user: { username: "alex" } },
      librarySnapshot: { revision: 5 },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("retries a failed job through its authenticated endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await retryJob(client, "019fb612-839d-7704-b54e-e95567e5380e");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/library/jobs/019fb612-839d-7704-b54e-e95567e5380e/retry",
      expect.objectContaining({ method: "POST", credentials: "include" }),
    );
  });

  it("throws a typed error with the server error payload", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: { code: "conflict" } }), {
          status: 409,
          headers: { "content-type": "application/json" },
        }),
      ),
    );

    const failure = requestJson(client, "/conflict");
    await expect(failure).rejects.toBeInstanceOf(ApiRequestError);
    await expect(failure).rejects.toMatchObject({
      status: 409,
    });
  });
});

describe("artist merge confirmation", () => {
  const source = "019fb612-839d-7704-b54e-e95567e5380e";
  const target = "019fb612-839d-7704-b54e-e95567e5380f";
  const preview = {
    revision: 42,
    removedArtist: { id: source, name: "A", aliases: [], description: "", sortName: null },
    retainedArtist: { id: target, name: "B", aliases: ["A"], previousAliases: [] },
    albums: [],
    tracks: [],
    images: [],
  };
  it("submits only the reviewed direction and never retries at the newer revision", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          ok: true,
          data: preview,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          ok: true,
          data: {
            commandId: source,
            outcome: "conflict",
            revision: 43,
            eventIds: [],
            errorCode: "revision_conflict",
          },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const review = await getArtistMergePreview(client, source, target);
    expect(await applyArtistMerge(client, source, review)).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({
      sourceArtistId: source,
      targetArtistId: target,
      preserveCreditedAs: true,
    });
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toMatchObject({
      baseRevision: 42,
      command: { type: "artist.merge", sourceArtistId: source, targetArtistId: target },
    });
  });
  it("discards previews for another direction", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ok: true, data: preview })));
    await expect(getArtistMergePreview(client, target, source)).rejects.toThrow();
  });
});
