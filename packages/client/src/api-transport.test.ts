import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createApiTransport,
  scopedHref,
  scopedStorageKey,
  type ClientScope,
  type RetryWait,
} from "./api-transport.ts";

const browserScope: ClientScope = {
  account: null,
  profile: undefined,
  prefix: "",
};

const nativeScope = (account: string, profile: string | null): ClientScope => ({
  account,
  profile,
  prefix: `/a/${account}/p/${profile ?? "owner"}`,
});

describe("scoped API transport", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubFetch() {
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  it("fails like fetch when the native host answers without a connection", async () => {
    vi.stubGlobal("fetch", async () => {
      return new Response("{}", { status: 502, headers: { "x-streamist-offline": "1" } });
    });
    const request = createApiTransport(nativeScope("a", null), () => null).request("/jobs");
    await expect(request).rejects.toThrow(TypeError);
  });

  it("sends the browser's selected profile as a header", async () => {
    const fetch = stubFetch();
    const profileId = "0198f4ec-7bb9-7000-8000-000000000021";
    await createApiTransport(browserScope, () => profileId).request("/library/snapshot");

    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("/api/library/snapshot");
    expect(new Headers(init?.headers).get("x-streamist-profile")).toBe(profileId);
  });

  it("names the owner's view too, so another tab's profile cookie does not apply", async () => {
    const fetch = stubFetch();
    await createApiTransport(browserScope, () => null).request("/uploads", {
      method: "POST",
    });

    const [, init] = fetch.mock.calls[0] ?? [];
    expect(new Headers(init?.headers).get("x-streamist-profile")).toBe("owner");
  });

  it("answers native requests for the scope in their path, not a selected profile", async () => {
    const fetch = stubFetch();
    const a = createApiTransport(nativeScope("a".repeat(64), null), () => "ignored");
    const b = createApiTransport(nativeScope("b".repeat(64), "p-1"), () => "ignored");
    await Promise.all([a.request("/session"), b.request("/session")]);

    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      `/a/${"a".repeat(64)}/p/owner/api/session`,
      `/a/${"b".repeat(64)}/p/p-1/api/session`,
    ]);
    for (const [, init] of fetch.mock.calls) {
      expect(new Headers(init?.headers).has("x-streamist-profile")).toBe(false);
    }
  });

  it("keeps browser keys and paths unchanged and partitions native ones", () => {
    expect(scopedStorageKey(browserScope, "streamist:profiles")).toBe("streamist:profiles");
    expect(scopedHref(browserScope, "/albums")).toBe("/albums");
    const scope = nativeScope("c".repeat(64), null);
    expect(scopedStorageKey(scope, "streamist:profiles")).toBe(
      `streamist:profiles:${"c".repeat(64)}`,
    );
    expect(scopedHref(scope, "/albums?x=1")).toBe(`/a/${"c".repeat(64)}/p/owner/albums?x=1`);
    expect(scopedHref(scope, "https://example.org/")).toBe("https://example.org/");
  });

  it("waits as long as a rate-limited request asks and tries it again", async () => {
    vi.useFakeTimers();
    const responses = [
      new Response("{}", { status: 429, headers: { "retry-after": "2" } }),
      new Response("{}", { status: 200 }),
    ];
    const fetch = vi.fn(async () => responses.shift()!);
    vi.stubGlobal("fetch", fetch);
    const waits: [RetryWait, boolean][] = [];
    const transport = createApiTransport(
      browserScope,
      () => null,
      (wait, waiting) => waits.push([wait, waiting]),
    );

    const pending = transport.request("/library", {
      method: "POST",
      body: "{}",
    });
    await vi.advanceTimersByTimeAsync(2_000);
    const response = await pending;

    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(2);
    const wait = {
      seconds: 2,
      reason: "rate_limited",
    };
    expect(waits).toEqual([
      [wait, true],
      [wait, false],
    ]);
    vi.useRealTimers();
  });

  it("waits through an update of the server, and gives up after ten minutes", async () => {
    vi.useFakeTimers();
    const updating = () =>
      new Response("{}", {
        status: 503,
        headers: {
          "retry-after": "30",
        },
      });
    const responses = [updating(), updating(), new Response("{}", { status: 200 })];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => responses.shift() ?? updating()),
    );
    const transport = createApiTransport(browserScope, () => null);

    const pending = transport.request("/uploads", {
      method: "POST",
      body: "{}",
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await pending).status).toBe(200);

    const stuck = transport.request("/uploads", {
      method: "POST",
      body: "{}",
    });
    await vi.advanceTimersByTimeAsync(600_000);
    expect((await stuck).status).toBe(503);
    vi.useRealTimers();
  });

  it("returns a refusal that asks to wait past a minute, such as the daily ceiling", async () => {
    const fetch = vi.fn(
      async () =>
        new Response("{}", {
          status: 429,
          headers: {
            "retry-after": "3600",
          },
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const response = await createApiTransport(browserScope, () => null).request("/library");

    expect(response.status).toBe(429);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
