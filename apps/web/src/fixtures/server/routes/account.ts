import { Hono } from "hono";

import { ok, readJsonBody, type FixtureEnv } from "../store.ts";

export const accountRoutes = new Hono<FixtureEnv>()
  .get("/profiles", (c) => {
    const state = c.get("state");
    return ok(c, {
      profiles: state.profiles,
      activeProfileId: state.activeProfileId,
    });
  })
  .patch("/account", async (c) => {
    const state = c.get("state");
    const body = await readJsonBody(c);
    if (typeof body.displayName === "string" && body.displayName.trim()) {
      state.session.user.displayName = body.displayName.trim();
    }
    if (typeof body.locale === "string" && body.locale.trim()) {
      state.session.user.locale = body.locale.trim();
    }
    state.session.user.revision += 1;
    state.session.user.updatedAt = new Date().toISOString();
    return ok(c, {
      user: state.session.user,
    });
  })
  .get("/account/sessions", (c) =>
    ok(c, {
      sessions: [...c.get("account").sessions],
    }),
  )
  .delete("/account/sessions/:id", (c) => {
    const id = c.req.param("id");
    const account = c.get("account");
    account.sessions = account.sessions.filter((item) => item.id !== id);
    return ok(c, {
      revokedCurrent: false,
    });
  })
  .get("/account/grants", (c) =>
    ok(c, {
      grants: [...c.get("account").grants],
    }),
  )
  .patch("/account/grants/:id", async (c) => {
    const id = c.req.param("id");
    const body = await readJsonBody(c);
    const name = typeof body.name === "string" ? body.name : null;
    const account = c.get("account");
    account.grants = account.grants.map((item) => (item.id === id ? { ...item, name } : item));
    return ok(c, {});
  })
  .delete("/account/grants/:id", (c) => {
    const id = c.req.param("id");
    const account = c.get("account");
    account.grants = account.grants.filter((item) => item.id !== id);
    return ok(c, {
      revokedCurrent: false,
    });
  })
  .get("/account/passkeys", (c) =>
    ok(c, {
      passkeys: [...c.get("account").passkeys],
    }),
  )
  .patch("/account/passkeys/:id", async (c) => {
    const id = c.req.param("id");
    const body = await readJsonBody(c);
    const name = typeof body.name === "string" ? body.name : "";
    const account = c.get("account");
    account.passkeys = account.passkeys.map((item) => (item.id === id ? { ...item, name } : item));
    return ok(c, {});
  })
  .delete("/account/passkeys/:id", (c) => {
    const id = c.req.param("id");
    const account = c.get("account");
    account.passkeys = account.passkeys.filter((item) => item.id !== id);
    return ok(c, {});
  });
