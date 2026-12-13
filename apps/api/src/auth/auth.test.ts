import { describe, expect, it } from "vite-plus/test";

import { authenticationOptionsForMode } from "./auth.ts";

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
