import { expect, it } from "vite-plus/test";

import { handlers } from "../test-fixtures.ts";

it("creates an invitation link and returns its URL", async () => {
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

it("returns the rejection code when invitation creation fails", async () => {
  const { tools } = handlers(() =>
    Response.json({ error: { message: "", code: "username_unavailable" } }, { status: 409 }),
  );
  expect(await tools.create_invitation({ username: "guest" })).toEqual({
    value: { outcome: "username_unavailable" },
    isError: true,
  });
});

it("revokes an invitation link and returns not_found when missing", async () => {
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
