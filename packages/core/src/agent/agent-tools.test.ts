import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { SCOPES } from "../scopes.ts";
import { AGENT_TOOLS, agentToolsFor } from "./agent-tools.ts";

it("names and describes every tool in a form both MCP and WebMCP accept", () => {
  for (const [name, tool] of Object.entries(AGENT_TOOLS)) {
    expect(name).toMatch(/^[a-z][a-z0-9_]{0,127}$/u);
    expect(tool.description.trim()).not.toBe("");
    // Some clients truncate longer descriptions, and all descriptions are loaded each session;
    // detailed reference data belongs in tool responses (e.g., get_library_schema for query_library).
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

it("keeps field descriptions through optional, nullable and default wrappers", () => {
  const schema = (name: keyof typeof AGENT_TOOLS) =>
    JSON.stringify(z.toJSONSchema(z.object(AGENT_TOOLS[name].input), { io: "input" }));
  expect(schema("update_track")).toContain("The library revision of the latest read");
  expect(schema("update_album")).toContain("Text shown before this credit");
  expect(schema("update_album")).toContain("write 01 for the parts beyond precision");
  expect(schema("control_playback")).toContain("right after the current track");
  expect(schema("control_playback")).toContain("Where play starts when no device plays");
  expect(schema("finish_import_upload")).toContain("The ETag header the part's PUT answered");
  expect(schema("set_profile_rules")).toContain("include shows the subject");
});

describe("agentToolsFor", () => {
  it("offers every tool to a caller with every scope", () => {
    expect(agentToolsFor(new Set(SCOPES))).toEqual(Object.keys(AGENT_TOOLS));
  });

  it("returns only the tools permitted by a partial scope grant", () => {
    expect(agentToolsFor(new Set(["playback"]))).toEqual([
      "get_playback",
      "get_playback_queue",
      "control_playback",
      "transfer_playback",
    ]);
    expect(agentToolsFor(new Set(["uploads"]))).toEqual([
      "prepare_import_upload",
      "renew_upload_urls",
      "finish_import_upload",
      "commit_import",
      "finish_image_upload",
      "finish_attachment_upload",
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
