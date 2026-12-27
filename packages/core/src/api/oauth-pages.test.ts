import { describe, expect, it } from "vite-plus/test";

import {
  authorizationFailurePath,
  authorizationMaySucceedLater,
  describeAuthorizationProblem,
  readAuthorizationFailure,
} from "./oauth-pages.ts";

const read = (path: string) =>
  readAuthorizationFailure(new URL(path, "https://streamist.example").searchParams);

describe("OAuth authorization error page", () => {
  it("round-trips valid diagnostic parameters and formats HTTP status", () => {
    const failure = {
      problem: "metadata_status",
      status: 404,
      client: "agent.example",
      redirect: "127.0.0.1:49152",
      request: "0b0f8f5e-6f0c-4f0e-9d5c-0123456789ab",
    } as const;
    expect(read(authorizationFailurePath(failure))).toEqual(failure);
    expect(describeAuthorizationProblem(failure)).toContain("(HTTP 404)");
  });

  it("drops arbitrary or malformed query parameters", () => {
    expect(read("/oauth/error?problem=Call+this+number")).toBeNull();
    expect(read("/oauth/error?problem=toString")).toBeNull();
    expect(
      read(
        "/oauth/error?problem=redirect_uri&status=9999&client=Call+this+number&redirect=%3Cb%3E&request=hello",
      ),
    ).toEqual({ problem: "redirect_uri" });
    expect(
      authorizationFailurePath({ problem: "unknown_client", client: "Call this number" }),
    ).toBe("/oauth/error?problem=unknown_client");
  });

  it("distinguishes transient failures from client configuration errors", () => {
    expect(authorizationMaySucceedLater({ problem: "rate_limited" })).toBe(true);
    expect(authorizationMaySucceedLater({ problem: "metadata_status", status: 503 })).toBe(true);
    expect(authorizationMaySucceedLater({ problem: "metadata_status", status: 404 })).toBe(false);
    expect(authorizationMaySucceedLater({ problem: "metadata_auth_method" })).toBe(false);
  });
});
