import { expect, it } from "vite-plus/test";
import { z } from "zod";

import { AGENT_TOOLS } from "./agent-tools.ts";

it("names and describes every tool in a form both MCP and WebMCP accept", () => {
  for (const [name, tool] of Object.entries(AGENT_TOOLS)) {
    expect(name).toMatch(/^[a-z][a-z0-9_]{0,127}$/u);
    expect(tool.description.trim()).not.toBe("");
    expect(tool.readOnly && "destructive" in tool).toBe(false);
  }
});

it("converts every input to a JSON Schema object", () => {
  for (const tool of Object.values(AGENT_TOOLS)) {
    expect(z.toJSONSchema(z.object(tool.input), { io: "input" })).toMatchObject({
      type: "object",
    });
  }
});
