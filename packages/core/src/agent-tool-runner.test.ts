import { expect, it } from "vite-plus/test";

import { agentToolHandlers } from "./agent-tool-runner.ts";
import { heldScopes } from "./scopes.ts";

function handlers(answer: () => Response) {
  const requests: { path: string; method: string | undefined; body: unknown }[] = [];
  const tools = agentToolHandlers({
    async fetch(path, init) {
      requests.push({
        path,
        method: init.method,
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return answer();
    },
    userId: "01934c3a-0000-7000-8000-000000000001",
    newId: () => "01934c3a-0000-7000-8000-000000000003",
    scopes: heldScopes({ owner: true, browser: false }),
    previewSecret: "secret",
  });
  return { tools, requests };
}

it("makes an invitation link and answers with its URL", async () => {
  const created = {
    invitation: {
      id: "i1",
      username: "guest",
      createdAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-08T00:00:00.000Z",
    },
    url: "https://streamist.example/register#code=abc",
    replaced: false,
  };
  const { tools, requests } = handlers(() => Response.json({ ok: true, data: created }));
  expect(await tools.create_invitation({ username: "guest" })).toEqual({
    value: { outcome: "created", ...created },
    isError: false,
  });
  expect(requests).toEqual([
    { path: "/manage/instance/invitations", method: "POST", body: { username: "guest" } },
  ]);
});

it("tells the agent why an invitation link was refused", async () => {
  const { tools } = handlers(() =>
    Response.json({ error: { message: "", code: "username_unavailable" } }, { status: 409 }),
  );
  expect(await tools.create_invitation({ username: "guest" })).toEqual({
    value: { outcome: "username_unavailable" },
    isError: true,
  });
});

it("revokes an invitation link, or says it is gone", async () => {
  const open = handlers(() => Response.json({ ok: true, data: { revoked: true } }));
  expect(await open.tools.revoke_invitation({ invitationId: "i/1" })).toMatchObject({
    value: { outcome: "revoked" },
  });
  expect(open.requests[0]).toMatchObject({
    path: "/manage/instance/invitations/i%2F1",
    method: "DELETE",
  });
  const gone = handlers(() => Response.json({ error: "" }, { status: 404 }));
  expect(await gone.tools.revoke_invitation({ invitationId: "i1" })).toEqual({
    value: { outcome: "not_found" },
    isError: true,
  });
});
