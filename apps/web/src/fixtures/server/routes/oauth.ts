import { TOKEN_SCOPES } from "@streamist/core/scopes";
import { Hono } from "hono";

import type { FixtureAuthorizationRequest } from "../../scenarios.ts";
import { fail, ok, type FixtureEnv } from "../store.ts";

function authorizationRequestFor(token: string): FixtureAuthorizationRequest | null {
  const optional = TOKEN_SCOPES.filter((scope) => scope !== "library:read");
  switch (token) {
    case "fixture-mcp":
      return {
        client: {
          id: "streamist-mcp-http",
          name: "Streamist MCP",
          platform: "MCP",
          host: null,
        },
        redirect: {
          host: "127.0.0.1:49152",
          local: false,
        },
        deviceName: null,
        scope: [...TOKEN_SCOPES, "offline_access"].join(" "),
        required: ["library:read"],
        optional,
        suggested: ["playback"],
      };
    case "fixture-cli":
      return {
        client: {
          id: "streamist-cli",
          name: "Streamist CLI",
          platform: "CLI",
          host: null,
        },
        redirect: {
          host: "127.0.0.1:49152",
          local: false,
        },
        deviceName: "studio-pc",
        scope: [...TOKEN_SCOPES, "offline_access"].join(" "),
        required: ["library:read"],
        optional,
        suggested: ["library:write", "playback", "uploads"],
      };
    case "fixture-metadata":
      return {
        client: {
          id: "https://agent.example/oauth/client.json",
          name: "Example Agent",
          platform: "MCP",
          host: "agent.example",
        },
        redirect: {
          host: "127.0.0.1:33418",
          local: true,
        },
        deviceName: null,
        scope: [...TOKEN_SCOPES, "offline_access"].join(" "),
        required: ["library:read"],
        optional,
        suggested: ["playback"],
      };
    case "fixture-windows":
      return {
        client: {
          id: "streamist-windows",
          name: "Streamist for Windows",
          platform: "Windows",
          host: null,
        },
        redirect: {
          host: "127.0.0.1:49152",
          local: false,
        },
        deviceName: "DESKTOP-5F2K9QX",
        scope: [...TOKEN_SCOPES, "offline_access"].join(" "),
        required: [...TOKEN_SCOPES],
        optional: [],
        suggested: [],
      };
    default:
      return null;
  }
}

export const oauthRoutes = new Hono<FixtureEnv>()
  .get("/request/:token", (c) => {
    const token = c.req.param("token");
    if (token === "fixture-answered") {
      return fail(c, 409, "CONFLICT", "Request already answered");
    }
    const details = authorizationRequestFor(token);
    return details ? ok(c, details) : fail(c, 404, "NOT_FOUND", "Not found");
  })
  .post("/request/:token/decision", (c) =>
    c.req.param("token") === "fixture-unavailable"
      ? fail(c, 503, "UNAVAILABLE", "OAuth client is unavailable")
      : ok(c, {
          redirectTo: "/",
        }),
  );
