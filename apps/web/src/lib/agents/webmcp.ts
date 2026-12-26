import {
  AGENT_TOOLS,
  agentToolHandlers,
  agentToolsFor,
  type AgentTool,
  type AgentToolName,
  type AgentToolResult,
  type AgentToolRuntime,
} from "@streamist/core/agent";
import { heldScopes } from "@streamist/core/scopes";
import { z } from "zod";

import { loadSearchReadings } from "#lib/search/load-readings.ts";

/**
 * The part of the WebMCP draft (https://webmachinelearning.github.io/webmcp/) that the app uses.
 * Browsers that do not offer it leave the page as it is.
 */
interface ModelContextTool {
  name: string;
  description: string;
  inputSchema: object;
  annotations: {
    readOnlyHint: boolean;
    untrustedContentHint: boolean;
    consequentialHint: boolean;
  };
  execute(input: object, options: { signal: AbortSignal }): Promise<unknown>;
}

export interface ModelContext {
  registerTool(tool: ModelContextTool, options: { signal: AbortSignal }): Promise<void>;
}

/** The page's model context, where the browser offers one to agents. */
export function pageModelContext(): ModelContext | null {
  if (!isSecureContext) {
    return null;
  }
  const context = (document as Document & { modelContext?: ModelContext }).modelContext;
  return context && typeof context.registerTool === "function" ? context : null;
}

/** What the tools need from the signed-in page. */
export interface WebMcpHost extends Pick<AgentToolRuntime, "fetch" | "userId" | "newId"> {
  /** Whether the active profile may change the library; a managed profile only reads it. */
  canManageLibrary: boolean;
  /** Whether the account owns the instance and so manages its members. */
  instanceOwner: boolean;
  /** Asks the person in the page to allow a tool that must be confirmed. */
  confirm(name: AgentToolName, input: unknown): Promise<boolean>;
  /** Shows what a tool changed. */
  changed(): Promise<void>;
}

/** The tools the page offers: what its session may do, less what an agent in a page cannot. */
export function webMcpTools({
  canManageLibrary,
  instanceOwner,
}: Pick<WebMcpHost, "canManageLibrary" | "instanceOwner">): AgentToolName[] {
  return agentToolsFor(heldScopes({ owner: instanceOwner, browser: true })).filter((name) => {
    const tool: AgentTool = AGENT_TOOLS[name];
    // A preview is of a change, which a managed profile cannot make.
    const changes = tool.scopes.includes("library:write") || name.startsWith("preview_");
    return !tool.remoteOnly && (canManageLibrary || !changes);
  });
}

function randomSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** What WebMCP returns: the tool's answer, or the answer marked as reporting a refusal. */
function answer({ value, isError }: AgentToolResult): unknown {
  return isError ? { isError: true, result: value } : value;
}

/**
 * Offers the agent tools to the browser's agent until `signal` aborts. They run as the page's own
 * session through the same API, validation and authorization as the UI; a tool that must be
 * confirmed waits for the person in the page to allow it.
 */
export async function registerWebMcpTools(
  context: ModelContext,
  host: WebMcpHost,
  signal: AbortSignal,
): Promise<void> {
  const handlers = agentToolHandlers({
    fetch: host.fetch,
    userId: host.userId,
    newId: host.newId,
    scopes: heldScopes({ owner: host.instanceOwner, browser: true }),
    previewSecret: randomSecret(),
    searchReadings: loadSearchReadings,
  });
  await Promise.all(
    webMcpTools(host).map((name) => {
      const tool: AgentTool = AGENT_TOOLS[name];
      // A page's tools act as the profile the page views; another one is a switch in the page.
      // In the native app the page's path names its profile, which a request cannot replace.
      const { profile: _, ...input } = tool.input;
      const schema = z.object(input);
      const handler = handlers[name] as (input: unknown) => Promise<AgentToolResult>;
      return context.registerTool(
        {
          name,
          description: tool.description,
          inputSchema: z.toJSONSchema(schema, { io: "input" }),
          annotations: {
            readOnlyHint: tool.effect === "read",
            // Library text comes from file tags and other people's input.
            untrustedContentHint: tool.effect === "read",
            consequentialHint: tool.confirm === true,
          },
          async execute(raw) {
            const parsed = schema.safeParse(raw);
            if (!parsed.success) {
              return answer({
                value: {
                  outcome: "invalid_input",
                  issues: z.treeifyError(parsed.error),
                },
                isError: true,
              });
            }
            if (tool.confirm && !(await host.confirm(name, parsed.data))) {
              return answer({
                value: {
                  outcome: "declined_by_user",
                },
                isError: true,
              });
            }
            const result = await handler(parsed.data);
            if (tool.scopes.includes("library:write") && !result.isError) {
              await host.changed();
            }
            return answer(result);
          },
        },
        { signal },
      );
    }),
  );
}
