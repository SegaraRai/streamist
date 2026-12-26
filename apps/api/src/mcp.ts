import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  AGENT_TOOLS,
  agentToolHandlers,
  agentToolsFor,
  type AgentTool,
  type AgentToolResult,
} from "@streamist/core/agent";
import { TOKEN_SCOPES } from "@streamist/core/scopes";
import { searchReadings } from "@streamist/core/search";
import { Hono } from "hono";

import packageJson from "../package.json" with { type: "json" };
import { tokenPrincipal, type AppEnv } from "./auth/principal.ts";
import { applicationOrigins } from "./auth/security.ts";
import type { Env } from "./env.ts";
import { refuseLargeBody } from "./ops/body-limit.ts";
import {
  clientAddress,
  limitDaily,
  limitPrincipal,
  markInternalRequest,
  rateLimitedResponse,
  withinRateLimit,
} from "./ops/rate-limit.ts";
import { jsonError, uuidV7 } from "./utils.ts";

type Options = {
  origin: string;
  token: string;
  /** Names the app's grant, which outlives the tokens it renews. */
  credential: string;
  /** The account the token belongs to. */
  userId: string;
  /** The scopes of the caller's token; tools that need others are not offered. */
  scopes?: ReadonlySet<string>;
  transport?: (url: URL, init: RequestInit) => Promise<Response>;
};

export function createServer({
  origin,
  token,
  credential,
  userId,
  scopes = new Set(),
  transport = fetch,
}: Options) {
  if (!URL.canParse(origin) || !/^[A-Za-z0-9_-]{43}$/u.test(token)) {
    throw new Error("Check STREAMIST_ORIGIN and STREAMIST_ACCESS_TOKEN");
  }

  const url = new URL(origin);
  if (
    url.username ||
    url.password ||
    url.href !== url.origin + "/" ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    )
  ) {
    throw new Error("Expected an HTTPS origin or local HTTP origin");
  }

  const server = new McpServer({
    name: "streamist",
    title: "Streamist",
    version: packageJson.version,
  });

  const handlers = agentToolHandlers({
    fetch: (path, init) =>
      transport(new URL("/api" + path, url), {
        ...init,
        // Workers refuse "error" without a compatibility flag. A redirect is never an answer
        // here: its 3xx response is not ok, so the tool reports it as a failure.
        redirect: "manual",
        headers: {
          ...(init.headers as Record<string, string>),
          Authorization: "Bearer " + token,
        },
      }),
    userId,
    scopes,
    // A preview key binds to the grant, so another app cannot confirm the merge. The token would
    // not do: some clients renew it between almost any two calls.
    previewSecret: credential,
    newId: uuidV7,
    searchReadings: () => searchReadings,
  });

  for (const name of agentToolsFor(scopes)) {
    const tool: AgentTool = AGENT_TOOLS[name];
    const handler = handlers[name] as (input: unknown) => Promise<AgentToolResult>;
    server.registerTool(
      name,
      {
        description: tool.description,
        inputSchema: tool.input,
        annotations:
          tool.effect === "read"
            ? {
                readOnlyHint: true,
                openWorldHint: false,
              }
            : {
                destructiveHint: tool.effect === "destructive",
                readOnlyHint: false,
                openWorldHint: false,
              },
      },
      async (input) => {
        const { value, isError } = await handler(input);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(value),
            },
          ],
          isError,
        };
      },
    );
  }
  return server;
}

export async function serveMcp(request: Request, options: Options) {
  const server = createServer(options);
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}

/**
 * The MCP endpoint and its protected-resource metadata. Tools call the HTTP API through
 * `dispatch` with the agent's own token, so they pass the same validation and scopes.
 */
export function mcpRoutes(dispatch: (request: Request, env: Env) => Promise<Response>) {
  const routes = new Hono<AppEnv>();

  routes.get("/.well-known/oauth-protected-resource/mcp", (context) =>
    context.json({
      resource: new URL("/mcp", context.env.APP_ORIGIN).href,
      authorization_servers: [context.env.APP_ORIGIN],
      scopes_supported: [...TOKEN_SCOPES, "offline_access"],
      bearer_methods_supported: ["header"],
    }),
  );

  routes.all("/mcp", async (context) => {
    const origin = context.env.APP_ORIGIN;
    const source = context.req.header("Origin");
    if (
      source !== undefined &&
      !applicationOrigins(origin, context.env.DEVELOPMENT_ORIGIN).includes(source)
    ) {
      return jsonError("Untrusted request origin", 403);
    }

    // Agents authenticate with a token only: a browser cookie must never drive tools.
    const principal = await tokenPrincipal(context.req.raw, context.env);
    if (!principal) {
      // Without a token the endpoint only explains how to get one; it is counted by address.
      if (
        !(await withinRateLimit(
          context.env,
          "RATE_LIMIT_PUBLIC",
          `mcp:${clientAddress(context.req.raw)}`,
        ))
      ) {
        return rateLimitedResponse();
      }
    } else {
      const limited = limitDaily(context, principal) ?? (await limitPrincipal(context, principal));
      if (limited) {
        return limited;
      }
    }

    const metadata = new URL("/.well-known/oauth-protected-resource/mcp", origin).href;
    if (!principal) {
      return new Response(null, {
        status: 401,
        headers: {
          "WWW-Authenticate": `Bearer resource_metadata="${metadata}"`,
          "Cache-Control": "no-store",
        },
      });
    }

    // Whatever the account holder granted works as far as it goes; a grant that leaves no tool
    // asks for more.
    if (agentToolsFor(principal.scopes).length === 0) {
      return new Response(null, {
        status: 403,
        headers: {
          "WWW-Authenticate": `Bearer error="insufficient_scope", scope="library:read", resource_metadata="${metadata}"`,
          "Cache-Control": "no-store",
        },
      });
    }

    if (context.req.method !== "POST") {
      return new Response(null, { status: 405, headers: { Allow: "POST" } });
    }

    const refused = await refuseLargeBody(context);
    if (refused) {
      return refused;
    }

    return serveMcp(context.req.raw, {
      origin,
      token: context.req.header("Authorization")!.slice(7),
      credential: principal.credential,
      userId: principal.user.id,
      scopes: principal.scopes,
      // The tool's own API requests were counted here, as one MCP request.
      transport: (url, init) => dispatch(markInternalRequest(new Request(url, init)), context.env),
    });
  });

  return routes;
}
