import { expect, it } from "vite-plus/test";

import { SCOPE_POLICIES, SCOPES } from "../../scopes.ts";
import { agentToolHandlers } from "../agent-tool-runner.ts";
import { AGENT_TOOLS, type AgentTool } from "../agent-tools.ts";

const credits = { id: "credits", title: "Crediting artists", summary: "How to credit" };

function handlers(text: string) {
  return agentToolHandlers({
    userId: "user",
    scopes: new Set(SCOPES),
    previewSecret: "secret",
    newId: () => "id",
    searchReadings: () => {
      throw new Error("Not searched");
    },
    fetch: async (path) => {
      const data = {
        "/manage/library/policy": { text, version: 1, updatedAt: "2026-12-01T00:00:00.000Z" },
        "/manage/guides": { guides: [credits] },
        "/manage/guides/credits": { ...credits, text: "# Crediting artists" },
      }[path];
      return data ? Response.json({ ok: true, data }) : new Response(null, { status: 404 });
    },
  });
}

it("returns the library policy and available guides", async () => {
  const { value } = await handlers("Leave genres empty.").get_library_policy({});
  expect(value).toMatchObject({ policy: "Leave genres empty.", guides: [credits] });
  expect((await handlers("").get_library_policy({})).value).toMatchObject({ policy: null });
});

it("reads a guide by ID and returns available guides when not found", async () => {
  const { read_guide: read } = handlers("");
  expect((await read({ id: "CREDITS" })).value).toMatchObject({ text: "# Crediting artists" });
  expect(await read({ id: "unknown" })).toEqual({
    value: { outcome: "not_found", guides: [credits] },
    isError: true,
  });
});

it("prevents agents from acquiring policy:write scope", () => {
  expect(SCOPE_POLICIES["policy:write"].tokens).toBe(false);
  for (const tool of Object.values(AGENT_TOOLS) as AgentTool[]) {
    expect(tool.scopes).not.toContain("policy:write");
  }
});
