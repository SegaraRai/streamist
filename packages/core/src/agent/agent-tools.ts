import type { AgentTool, ToolInput } from "./tool.ts";
import { accountTools } from "./tools/account.ts";
import { attachmentTools } from "./tools/attachments.ts";
import { browseTools } from "./tools/browse.ts";
import { bulkTools } from "./tools/bulk.ts";
import { catalogTools } from "./tools/catalog.ts";
import { imageTools } from "./tools/images.ts";
import { importTools } from "./tools/imports.ts";
import { jobTools } from "./tools/jobs.ts";
import { maintenanceTools } from "./tools/maintenance.ts";
import { playbackTools } from "./tools/playback.ts";
import { playlistTools } from "./tools/playlists.ts";
import { profileTools } from "./tools/profiles.ts";

export type { AgentTool } from "./tool.ts";

/**
 * The tools that agents use on a library, shared by the MCP endpoint and WebMCP in the web app so
 * both offer the same names, descriptions and inputs. Each surface runs them its own way, with
 * the same validation and authorization as the UI. Listed in the order agents see them.
 */
export const AGENT_TOOLS = {
  ...browseTools,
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

/** The tools a caller holding `scopes` can use, in the order agents see them. */
export function agentToolsFor(scopes: ReadonlySet<string>): AgentToolName[] {
  return (Object.keys(AGENT_TOOLS) as AgentToolName[]).filter((name) =>
    (AGENT_TOOLS[name] as AgentTool).scopes.every((scope) => scopes.has(scope)),
  );
}
