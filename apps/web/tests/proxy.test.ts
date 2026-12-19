import { describe, expect, it, vi } from "vite-plus/test";

import { handle, isApiPath, isProtectedRoute, proxyApiRequest } from "../src/hooks.server";
import { platformResponse } from "../src/platform/web/server";

describe("API proxy", () => {
  it("recognizes API and authenticated media routes", () => {
    expect(isApiPath("/api/session")).toBe(true);
    expect(isApiPath("/media/user/track.weba")).toBe(true);
    expect(isApiPath("/albums")).toBe(false);
  });

  it("protects every classified page except the public route group", () => {
    expect(isProtectedRoute("/(app)")).toBe(true);
    expect(isProtectedRoute("/(app)/albums/[id]")).toBe(true);
    expect(isProtectedRoute("/(public)/login")).toBe(false);
    expect(isProtectedRoute("/(public)/(web)/oauth/consent")).toBe(false);
    expect(isProtectedRoute(null)).toBe(false);
  });

  it("prevents Cloudflare from retaining SSR HTML across releases", async () => {
    const response = await handle({
      event: {
        url: new URL("https://music.example.com/login"),
        locals: {},
        route: {
          id: "/(public)/login",
        },
      },
      resolve: vi.fn().mockResolvedValue(
        new Response("<!doctype html>", {
          headers: {
            "content-type": "text/html; charset=utf-8",
          },
        }),
      ),
    } as unknown as Parameters<typeof handle>[0]);

    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("reports the active Web release from the runtime binding", async () => {
    const response = await platformResponse(
      {
        url: new URL("https://music.example.com/.well-known/streamist-release"),
      } as unknown as Parameters<typeof platformResponse>[0],
      {
        WEB_RELEASE_ID: "web-release",
      },
    );

    expect(response).not.toBeNull();
    expect(await response?.json()).toEqual({
      ok: true,
      service: "streamist-web",
      releaseId: "web-release",
    });
    expect(response?.headers.get("cache-control")).toBe("no-store");
  });

  it("forwards the path, query, method, headers and body through a service binding", async () => {
    const bindingFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        headers: { "set-cookie": "streamist_session=test; Path=/; HttpOnly" },
      }),
    );
    const request = new Request("https://music.example.com/api/library/sync?after=7", {
      method: "POST",
      headers: {
        cookie: "streamist_session=existing",
        "content-type": "application/json",
      },
      body: JSON.stringify({ value: 1 }),
    });

    const response = await proxyApiRequest(request, new URL(request.url), {
      API: {
        fetch: bindingFetch,
      },
    });

    expect(bindingFetch).toHaveBeenCalledOnce();
    const forwarded = bindingFetch.mock.calls[0]?.[0] as Request;
    expect(forwarded.url).toBe("https://streamist-api.internal/api/library/sync?after=7");
    expect(forwarded.method).toBe("POST");
    expect(forwarded.headers.get("cookie")).toBe("streamist_session=existing");
    expect(await forwarded.json()).toEqual({ value: 1 });
    expect(response.headers.get("set-cookie")).toContain("streamist_session=test");
  });

  it("removes stale compression metadata after Node decodes an external API response", async () => {
    const externalFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ challenge: "test" }), {
        headers: {
          "content-encoding": "br",
          "content-length": "17",
          "content-type": "application/json",
          "transfer-encoding": "chunked",
        },
      }),
    );
    vi.stubGlobal("fetch", externalFetch);
    const request = new Request("https://dev.music.example.com/api/auth/login/options", {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: "{}",
    });

    try {
      const response = await proxyApiRequest(request, new URL(request.url), {
        API_ORIGIN: "https://music.example.com",
      });

      expect(externalFetch).toHaveBeenCalledOnce();
      const forwarded = externalFetch.mock.calls[0]?.[0] as Request;
      expect(forwarded.url).toBe("https://music.example.com/api/auth/login/options");
      expect(response.headers.has("content-encoding")).toBe(false);
      expect(response.headers.has("content-length")).toBe(false);
      expect(response.headers.has("transfer-encoding")).toBe(false);
      expect(await response.json()).toEqual({
        challenge: "test",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
