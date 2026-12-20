import { describe, expect, it } from "vite-plus/test";

import { API_ROUTE_PATTERNS, isApiPath } from "./api-paths.ts";

describe("api-paths", () => {
  it("recognizes API prefixes and exact endpoints", () => {
    expect(isApiPath("/api/session")).toBe(true);
    expect(isApiPath("/media/user/track.weba")).toBe(true);
    expect(isApiPath("/oauth/request/abc")).toBe(true);
    expect(isApiPath("/internal/setup-link")).toBe(true);
    expect(isApiPath("/mcp")).toBe(true);
    expect(isApiPath("/.well-known/oauth-protected-resource/mcp")).toBe(true);
    expect(isApiPath("/.well-known/oauth-authorization-server")).toBe(true);
    expect(isApiPath("/healthz")).toBe(true);
    expect(isApiPath("/oauth/authorize")).toBe(true);
    expect(isApiPath("/oauth/token")).toBe(true);
    expect(isApiPath("/oauth/revoke")).toBe(true);
  });

  it("leaves web pages to the web Worker", () => {
    expect(isApiPath("/")).toBe(false);
    expect(isApiPath("/albums")).toBe(false);
    expect(isApiPath("/oauth/consent")).toBe(false);
    expect(isApiPath("/.well-known/streamist-release")).toBe(false);
  });

  it("derives Cloudflare route patterns for every API path", () => {
    expect(API_ROUTE_PATTERNS).toEqual([
      "/api/*",
      "/media/*",
      "/oauth/request/*",
      "/internal/*",
      "/mcp",
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-authorization-server*",
      "/healthz*",
      "/oauth/authorize*",
      "/oauth/token*",
      "/oauth/revoke*",
    ]);
  });
});
