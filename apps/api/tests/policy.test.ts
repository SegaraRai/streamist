import { randomUUIDv7 } from "node:crypto";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AGENT_INSTRUCTIONS } from "@streamist/core/agent";
import { LIMITS } from "@streamist/core/limits";
import { expect, it, vi } from "vite-plus/test";

import type { LibraryCaller } from "../src/library/types.ts";
import { createServer } from "../src/mcp.ts";
import { browserRequest } from "./http-fixtures.ts";
import { data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    readonly env: unknown;
    constructor(ctx: DurableObjectState, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
  WorkflowEntrypoint: Object,
}));

vi.mock("cloudflare:workflows", () => ({
  NonRetryableError: Error,
}));

const PATH = "/manage/library/policy";

async function open() {
  const { library } = await openLibrary();
  const account = { userId: randomUUIDv7(), library };
  const save = (text: string, baseVersion: number) =>
    browserRequest(account, "PUT", PATH, {
      body: JSON.stringify({
        text,
        baseVersion,
      }),
    });
  return {
    account,
    library,
    save,
  };
}

it("saves the policy without changing the library revision", async () => {
  const { account, library, save } = await open();
  const revision = library.revision();
  expect(await browserRequest(account, "GET", PATH)).toMatchObject({
    status: 200,
    body: { data: { text: "", version: 0, updatedAt: null } },
  });
  expect(await save("  Keep names as printed.\n", 0)).toMatchObject({
    status: 200,
    body: { data: { text: "Keep names as printed.", version: 1 } },
  });
  expect(await save("", 1)).toMatchObject({
    status: 200,
    body: { data: { text: "", version: 2 } },
  });
  expect(library.revision()).toBe(revision);
});

it("refuses to overwrite a newer policy or to store an oversized one", async () => {
  const { account, save } = await open();
  expect((await save("First", 0)).status).toBe(200);
  expect(await save("Second", 0)).toMatchObject({
    status: 409,
    body: { error: { code: "edit_conflict" } },
  });
  expect((await save("a".repeat(LIMITS.policyText + 1), 1)).status).toBe(400);
  expect(await browserRequest(account, "GET", PATH)).toMatchObject({
    body: { data: { text: "First", version: 1 } },
  });
});

it("forbids managed profiles from reading or updating the policy", async () => {
  const { account, library } = await open();
  const caller: LibraryCaller = {
    userId: account.userId,
    ownerName: "Owner",
    profileId: null,
    mediaOrigin: null,
  };
  const { id: profile } = data(
    library.createProfile(caller, { name: "Managed", defaultVisibility: "hidden" }),
  );
  expect((await browserRequest(account, "GET", PATH, { profile })).status).toBe(403);
  const body = JSON.stringify({ text: "Changed", baseVersion: 0 });
  expect((await browserRequest(account, "PUT", PATH, { profile, body })).status).toBe(403);
});

it("lists the guides and serves one", async () => {
  const { account } = await open();
  const list = await browserRequest(account, "GET", "/manage/guides");
  const { guides } = (list.body as { data: { guides: object[] } }).data;
  expect(guides).toContainEqual({
    id: "credits",
    title: "Crediting artists",
    summary: expect.any(String) as string,
  });
  expect(await browserRequest(account, "GET", "/manage/guides/credits")).toMatchObject({
    status: 200,
    body: { data: { id: "credits", text: expect.stringContaining("vocalist") as string } },
  });
  expect(await browserRequest(account, "GET", "/manage/guides/streamist")).toMatchObject({
    body: {
      data: {
        text: expect.stringContaining("(https://streamist.example/settings#passkeys)") as string,
      },
    },
  });
  expect((await browserRequest(account, "GET", "/manage/guides/unknown")).status).toBe(404);
});

it("includes policy instructions for MCP clients with library:read scope", async () => {
  const instructions = async (scopes: string[]) => {
    const server = createServer({
      origin: "https://streamist.example",
      token: "a".repeat(43),
      credential: "grant",
      userId: randomUUIDv7(),
      scopes: new Set(scopes),
    });
    const client = new Client({ name: "test", version: "1.0.0" });
    const [ours, theirs] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(theirs), client.connect(ours)]);
    const text = client.getInstructions();
    await client.close();
    return text;
  };
  expect(await instructions(["library:read"])).toBe(AGENT_INSTRUCTIONS);
  expect(await instructions(["playback"])).toBeUndefined();
});
