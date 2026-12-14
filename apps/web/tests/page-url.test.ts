import type { RequestEvent } from "@sveltejs/kit";
import { describe, expect, it } from "vite-plus/test";

import { pageUrlOf } from "../src/lib/server/bootstrap";

function requestEvent(url: string, isRemoteRequest: boolean, referer?: string): RequestEvent {
  return {
    url: new URL(url),
    isRemoteRequest,
    request: new Request(url, { headers: referer ? { referer } : {} }),
  } as unknown as RequestEvent;
}

describe("page URL of a request", () => {
  const page = "http://streamist.localhost/a/" + "0".repeat(64) + "/p/owner/albums";

  it("is the request URL for a page", () => {
    expect(pageUrlOf(requestEvent(page, false)).href).toBe(page);
  });

  it("is the same-origin referrer for a remote query, which names no page", () => {
    const endpoint = "http://streamist.localhost/_app/remote/abc/getAppData";
    expect(pageUrlOf(requestEvent(endpoint, true, page)).href).toBe(page);
  });

  it("ignores a missing or cross-origin referrer", () => {
    const endpoint = "https://music.example.com/_app/remote/abc/getAppData";
    expect(pageUrlOf(requestEvent(endpoint, true)).href).toBe(endpoint);
    expect(pageUrlOf(requestEvent(endpoint, true, "https://evil.example/albums")).href).toBe(
      endpoint,
    );
  });
});
