import { describe, expect, it, vi } from "vite-plus/test";

import type { Env } from "../env.ts";
import { auth, authenticationOptionsForMode } from "./auth.ts";

const options = {
  challenge: "challenge",
  rpId: "streamist.test",
  userVerification: "required" as const,
  allowCredentials: [
    {
      id: "credential",
      type: "public-key" as const,
      transports: ["internal" as const],
    },
  ],
};

describe("passkey authentication modes", () => {
  it("leaves the normal passkey request unchanged", () => {
    expect(authenticationOptionsForMode(options, "default")).toBe(options);
  });

  it("prefers a nearby phone and makes the credential reachable over hybrid transport", () => {
    expect(authenticationOptionsForMode(options, "hybrid")).toEqual({
      ...options,
      hints: ["hybrid"],
      allowCredentials: [
        {
          ...options.allowCredentials[0],
          transports: ["hybrid", "internal"],
        },
      ],
    });
  });

  it("does not duplicate an existing hybrid transport", () => {
    const result = authenticationOptionsForMode(
      {
        ...options,
        allowCredentials: [
          {
            id: "credential",
            type: "public-key",
            transports: ["internal", "hybrid"],
          },
        ],
      },
      "hybrid",
    );

    expect(result.allowCredentials?.[0]?.transports).toEqual(["hybrid", "internal"]);
  });
});

describe("discoverable passkey login and request validation", () => {
  it("issues login options without a username or allowCredentials", async () => {
    const queries: string[] = [];
    const env = {
      RP_ID: "streamist.test",
      ACCOUNTS: {
        batch: async () => [],
        prepare: vi.fn((sql: string) => {
          queries.push(sql);
          const bound = {
            first: async () => null,
            all: async () => ({ results: [] }),
            run: async () => ({ meta: { changes: 1 } }),
          };
          return { ...bound, bind: () => bound };
        }),
      },
    } as unknown as Env;

    const response = await auth.request("/login/options", { method: "POST", body: "{}" }, env);
    expect(response.status).toBe(200);
    const body = await response.json<{
      challengeId: string;
      options: { rpId: string; allowCredentials?: unknown };
    }>();
    expect(body.challengeId).toBeTruthy();
    expect(body.options.rpId).toBe("streamist.test");
    expect(body.options.allowCredentials).toBeUndefined();
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain("INSERT INTO auth_challenges");
  });

  it("returns 400 on malformed JSON across unauthenticated auth routes", async () => {
    const env = { RP_ID: "streamist.test" } as Env;
    for (const path of [
      "/register/invitation",
      "/register/options",
      "/register/verify",
      "/login/options",
      "/login/verify",
    ]) {
      const response = await auth.request(
        path,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{malformed",
        },
        env,
      );
      expect(response.status, path).toBe(400);
    }
  });
});
