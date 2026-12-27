import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  AGENT_INSTRUCTIONS,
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
  /** Rate-limit identifier for the OAuth grant, which persists across token renewals. */
  credential: string;
  /** Account ID owning the bearer token. */
  userId: string;
  /** Scopes held by the caller's token; tools requiring other scopes are not registered. */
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

  const server = new McpServer(
    {
      name: "streamist",
      title: "Streamist",
      version: packageJson.version,
    },
    scopes.has("library:read")
      ? {
          instructions: AGENT_INSTRUCTIONS,
        }
      : {},
  );

  const handlers = agentToolHandlers({
    fetch: (path, init) =>
      transport(new URL("/api" + path, url), {
        ...init,
        // Workers reject redirect: "error" without a compatibility flag. Use "manual" so any 3xx
        // response has ok === false and is reported as a tool failure.
        redirect: "manual",
        headers: {
          ...(init.headers as Record<string, string>),
          Authorization: "Bearer " + token,
        },
      }),
    userId,
    scopes,
    // Bind merge preview keys to the grant rather than the access token so another client cannot
    // confirm the merge, while still surviving access token rotation between calls.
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
      // Unauthenticated requests only receive auth metadata; rate-limit by IP address.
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

    // Allow any grant that enables at least one tool; request library:read if none are available.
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
      // Mark internal API calls so rate limiting counts only the outer MCP request.
      transport: (url, init) => dispatch(markInternalRequest(new Request(url, init)), context.env),
    });
  });

  return routes;
}
