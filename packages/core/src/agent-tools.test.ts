import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { AGENT_TOOLS, agentToolsFor } from "./agent-tools.ts";
import { SCOPES } from "./scopes.ts";

it("names and describes every tool in a form both MCP and WebMCP accept", () => {
  for (const [name, tool] of Object.entries(AGENT_TOOLS)) {
    expect(name).toMatch(/^[a-z][a-z0-9_]{0,127}$/u);
    expect(tool.description.trim()).not.toBe("");
    // Some clients cut longer descriptions, and every one is read on each session: detail that
    // does not fit belongs in a tool's answer, as get_library_schema holds query_library's tables.
    expect(tool.description.length, name).toBeLessThanOrEqual(1024);
    expect(tool.scopes.length).toBeGreaterThan(0);
  }
});

it("converts every input to a JSON Schema object", () => {
  for (const tool of Object.values(AGENT_TOOLS)) {
    expect(z.toJSONSchema(z.object(tool.input), { io: "input" })).toMatchObject({
      type: "object",
    });
  }
});

describe("agentToolsFor", () => {
  it("offers every tool to a caller with every scope", () => {
    expect(agentToolsFor(new Set(SCOPES))).toEqual(Object.keys(AGENT_TOOLS));
  });

  it("offers what a partial grant allows instead of nothing", () => {
    expect(agentToolsFor(new Set(["playback"]))).toEqual([
      "get_playback",
      "get_playback_queue",
      "control_playback",
      "transfer_playback",
    ]);
    expect(agentToolsFor(new Set(["uploads"]))).toEqual([
      "prepare_import_upload",
      "finish_import_upload",
      "commit_import",
      "finish_image_upload",
    ]);
    expect(agentToolsFor(new Set(["library:read", "uploads"]))).toContain("prepare_image_upload");
    expect(agentToolsFor(new Set(["library:read"]))).not.toContain("update_track");
    expect(agentToolsFor(new Set(["account:write"]))).toEqual(["update_account"]);
    expect(agentToolsFor(new Set(["signins:read"]))).toEqual(["list_signins"]);
    expect(agentToolsFor(new Set(["signins:read", "signins:write"]))).toEqual([
      "list_signins",
      "rename_app",
      "disconnect_app",
      "sign_out_browser",
    ]);
  });
});
