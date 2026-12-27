import { expect, it, vi } from "vite-plus/test";

import { registerWebMcpTools, webMcpTools, type ModelContext } from "./webmcp.ts";

const user = "01934c3a-0000-7000-8000-000000000001";
const tag = "01934c3a-0000-7000-8000-000000000002";

type Registered = Parameters<ModelContext["registerTool"]>[0];

async function register(options: { canManageLibrary?: boolean; allow?: boolean } = {}) {
  const tools = new Map<string, Registered>();
  const requests: { path: string; body: unknown }[] = [];
  const changed = vi.fn(async () => {});
  const confirm = vi.fn(async () => options.allow ?? true);
  const controller = new AbortController();
  await registerWebMcpTools(
    {
      async registerTool(tool) {
        tools.set(tool.name, tool);
      },
    },
    {
      async fetch(path, init) {
        const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
        requests.push({ path, body });
        if (path === "/library/revision") {
          return Response.json({ ok: true, data: { revision: 5 } });
        }
        return Response.json({
          ok: true,
          data: {
            commandId: (body as { commandId: string }).commandId,
            outcome: "applied",
            revision: 6,
            eventIds: [],
            errorCode: null,
          },
        });
      },
      userId: user,
      newId: () => "01934c3a-0000-7000-8000-000000000003",
      canManageLibrary: options.canManageLibrary ?? true,
      instanceOwner: true,
      confirm,
      changed,
    },
    controller.signal,
  );
  const call = (name: string, input: object) =>
    tools.get(name)!.execute(input, { signal: controller.signal });
  return { tools, requests, changed, confirm, call };
}

it("exposes tools permitted by the session, excluding remote-only uploads", () => {
  const tools = webMcpTools({ canManageLibrary: true, instanceOwner: true });
  expect(tools).toContain("delete_tag");
  expect(tools).toContain("control_playback");
  expect(tools).not.toContain("prepare_image_upload");
  expect(tools).not.toContain("finish_image_upload");
  expect(tools).toContain("create_invitation");
  const managed = webMcpTools({ canManageLibrary: false, instanceOwner: false });
  expect(managed).not.toContain("update_track");
  expect(managed.filter((name) => name.startsWith("preview_"))).toEqual([]);
  expect(managed).not.toContain("list_members");
  expect(managed).not.toContain("create_invitation");
  expect(managed).toContain("search_library");
});

it("describes tools with JSON Schema and WebMCP hints", async () => {
  const { tools } = await register();
  expect(tools.get("search_library")).toMatchObject({
    inputSchema: { type: "object", required: ["query"] },
    annotations: { readOnlyHint: true, untrustedContentHint: true, consequentialHint: false },
  });
  // WebMCP tools always target the page's active profile and do not accept a profile parameter.
  expect(tools.get("search_library")?.inputSchema).toMatchObject({
    properties: { query: {} },
  });
  expect(tools.get("search_library")?.inputSchema).not.toHaveProperty("properties.profile");
  expect(tools.get("delete_tag")?.annotations).toEqual({
    readOnlyHint: false,
    untrustedContentHint: false,
    consequentialHint: true,
  });
});

it("rejects invalid input without calling the API", async () => {
  const { call, requests } = await register();
  expect(await call("delete_tag", { tagId: "nope" })).toMatchObject({
    isError: true,
    result: { outcome: "invalid_input" },
  });
  expect(requests).toEqual([]);
});

it("makes no API call when the user declines confirmation", async () => {
  const { call, requests, confirm } = await register({ allow: false });
  expect(await call("delete_tag", { tagId: tag, baseRevision: 5 })).toEqual({
    isError: true,
    result: { outcome: "declined_by_user" },
  });
  expect(confirm).toHaveBeenCalledWith("delete_tag", { tagId: tag, baseRevision: 5 });
  expect(requests).toEqual([]);
});

it("applies a confirmed edit as the signed-in user and triggers sync", async () => {
  const { call, requests, changed } = await register();
  expect(await call("delete_tag", { tagId: tag, baseRevision: 5 })).toMatchObject({
    outcome: "applied",
  });
  expect(requests[1]).toMatchObject({
    path: "/manage/library/commands",
    body: { userId: user, baseRevision: 5, command: { type: "tag.delete", tagId: tag } },
  });
  expect(changed).toHaveBeenCalledOnce();
});

it("rejects an edit based on a stale library revision", async () => {
  const { call, requests, changed } = await register();
  expect(await call("rename_tag", { tagId: tag, baseRevision: 4, name: "New" })).toEqual({
    isError: true,
    result: { outcome: "conflict", revision: 5 },
  });
  expect(requests).toHaveLength(1);
  expect(changed).not.toHaveBeenCalled();
});
