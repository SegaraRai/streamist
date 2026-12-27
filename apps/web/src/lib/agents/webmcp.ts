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
 * Subset of the WebMCP draft API (https://webmachinelearning.github.io/webmcp/) used by the app.
 * Browsers without WebMCP support are unaffected.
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

/** Returns the browser's `document.modelContext` if available in a secure context. */
export function pageModelContext(): ModelContext | null {
  if (!isSecureContext) {
    return null;
  }
  const context = (document as Document & { modelContext?: ModelContext }).modelContext;
  return context && typeof context.registerTool === "function" ? context : null;
}

/** Host callbacks and capabilities required to execute WebMCP tools in a signed-in page. */
export interface WebMcpHost extends Pick<AgentToolRuntime, "fetch" | "userId" | "newId"> {
  /** Whether the active profile can modify the library (managed profiles are read-only). */
  canManageLibrary: boolean;
  /** Whether the account is the instance owner and can manage instance members. */
  instanceOwner: boolean;
  /** Prompts the user to approve a consequential tool call. */
  confirm(name: AgentToolName, input: unknown): Promise<boolean>;
  /** Syncs local UI state after a tool mutates the library. */
  changed(): Promise<void>;
}

/** Returns the tool names exposed by the page for the current session, excluding remote-only tools. */
export function webMcpTools({
  canManageLibrary,
  instanceOwner,
}: Pick<WebMcpHost, "canManageLibrary" | "instanceOwner">): AgentToolName[] {
  return agentToolsFor(heldScopes({ owner: instanceOwner, browser: true })).filter((name) => {
    const tool: AgentTool = AGENT_TOOLS[name];
    // Preview tools prepare write operations, which managed profiles cannot perform.
    // The policy that guides them is hidden from managed profiles.
    const changes =
      tool.scopes.includes("library:write") ||
      name.startsWith("preview_") ||
      name === "get_library_policy" ||
      name === "read_guide";
    return !tool.remoteOnly && (canManageLibrary || !changes);
  });
}

function randomSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Formats a tool result for WebMCP, wrapping errors with `{ isError: true, result }`. */
function answer({ value, isError }: AgentToolResult): unknown {
  return isError ? { isError: true, result: value } : value;
}

/**
 * Registers agent tools with the browser's WebMCP context until `signal` aborts. Tools run under
 * the current session using the same API, validation, and authorization as the UI; consequential
 * tools require user confirmation before execution.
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
      // Page tools always operate on the active profile; switching profiles happens in the UI.
      // In the native app, the page URL path determines the profile and cannot be overridden.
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
            // Library text originates from file tags and user input and must be treated as untrusted.
            untrustedContentHint: tool.effect === "read" && !tool.trusted,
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
