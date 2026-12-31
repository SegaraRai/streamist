import type { AgentTool, ToolInput } from "./tool.ts";
import { accountTools } from "./tools/account.ts";
import { attachmentTools } from "./tools/attachments.ts";
import { browseTools } from "./tools/browse.ts";
import { bulkTools } from "./tools/bulk.ts";
import { catalogTools } from "./tools/catalog.ts";
import { guidanceTools } from "./tools/guidance.ts";
import { imageTools } from "./tools/images.ts";
import { importTools } from "./tools/imports.ts";
import { jobTools } from "./tools/jobs.ts";
import { maintenanceTools } from "./tools/maintenance.ts";
import { playbackTools } from "./tools/playback.ts";
import { playlistTools } from "./tools/playlists.ts";
import { profileTools } from "./tools/profiles.ts";

export type { AgentTool } from "./tool.ts";

/** Server-wide instructions for agents that connect with `library:read`. */
export const AGENT_INSTRUCTIONS =
  "Streamist is the user's personal music library. Before editing metadata, call get_library_policy once to read the user's organization policy and list available guides. For questions about Streamist itself (what can be undone, what only the user can do, apps, updating), read the streamist guide with read_guide instead of guessing.";

/**
 * Agent tools shared by the MCP endpoint and WebMCP in the web app so both expose identical names,
 * descriptions, and input schemas. Each surface executes them with the same validation and
 * authorization as the UI. Ordered as presented to agents.
 */
export const AGENT_TOOLS = {
  ...browseTools,
  ...guidanceTools,
  ...playlistTools,
  ...playbackTools,
  ...catalogTools,
  ...bulkTools,
  ...importTools,
  ...imageTools,
  ...attachmentTools,
  ...jobTools,
  ...profileTools,
  ...maintenanceTools,
  ...accountTools,
} as const;

export type AgentToolName = keyof typeof AGENT_TOOLS;

/** The parsed input of a tool. */
export type AgentToolInput<Name extends AgentToolName> = ToolInput<(typeof AGENT_TOOLS)[Name]>;

/** Returns the tool names permitted by `scopes`, in display order. */
export function agentToolsFor(scopes: ReadonlySet<string>): AgentToolName[] {
  return (Object.keys(AGENT_TOOLS) as AgentToolName[]).filter((name) =>
    (AGENT_TOOLS[name] as AgentTool).scopes.every((scope) => scopes.has(scope)),
  );
}
