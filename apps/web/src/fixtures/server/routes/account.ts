import { LibraryPolicyUpdateRequestSchema, POLICY_CONFLICT } from "@streamist/core/guidance";
import type { Profile, ProfileVisibilityRule } from "@streamist/core/library";
import { acceptedLanguages, localeSetting, resolveLocale } from "@streamist/core/locale";
import { createUuidV7 } from "@streamist/core/primitives";
import { isTokenScope, withImplied } from "@streamist/core/scopes";
import { Hono } from "hono";

import { fail, ok, readJsonBody, type FixtureEnv } from "../store.ts";

export const accountRoutes = new Hono<FixtureEnv>()
  .get("/library/policy", (c) => ok(c, c.get("state").policy))
  .put("/library/policy", async (c) => {
    const state = c.get("state");
    const update = LibraryPolicyUpdateRequestSchema.parse(await readJsonBody(c));
    if (update.baseVersion !== state.policy.version) {
      return fail(c, 409, POLICY_CONFLICT, "The library policy was changed elsewhere");
    }
    state.policy = {
      text: update.text,
      version: update.baseVersion + 1,
      updatedAt: new Date().toISOString(),
    };
    return ok(c, state.policy);
  })
  .get("/profiles", (c) => {
    const state = c.get("state");
    return ok(c, {
      profiles: state.profiles,
      activeProfileId: state.activeProfileId,
    });
  })
  .post("/profiles", async (c) => {
    const state = c.get("state");
    const body = await readJsonBody(c);
    const name =
      typeof body.name === "string" && body.name.trim() ? body.name.trim() : "New profile";
    const defaultVisibility = body.defaultVisibility === "hidden" ? "hidden" : "visible";
    const now = new Date().toISOString();
    const created: Profile = {
      id: createUuidV7(),
      name,
      kind: "managed",
      defaultVisibility,
      policyRevision: 1,
      createdAt: now,
      updatedAt: now,
    };
    state.profiles = [...state.profiles, created];
    return ok(c, created, 201);
  })
  .patch("/profiles/:id", async (c) => {
    const id = c.req.param("id");
    const state = c.get("state");
    const body = await readJsonBody(c);
    let updated: Profile | null = null;
    state.profiles = state.profiles.map((profile) => {
      if (profile.id !== id) {
        return profile;
      }
      updated = {
        ...profile,
        name: typeof body.name === "string" && body.name.trim() ? body.name.trim() : profile.name,
        defaultVisibility:
          body.defaultVisibility === "hidden" || body.defaultVisibility === "visible"
            ? body.defaultVisibility
            : profile.defaultVisibility,
        policyRevision: profile.policyRevision + 1,
        updatedAt: new Date().toISOString(),
      };
      return updated;
    });
    return updated ? ok(c, updated) : fail(c, 404, "NOT_FOUND", "Profile not found");
  })
  .delete("/profiles/:id", (c) => {
    const id = c.req.param("id");
    const state = c.get("state");
    state.profiles = state.profiles.filter(
      (profile) => profile.id !== id || profile.kind === "owner",
    );
    state.profileRules.delete(id);
    if (state.activeProfileId === id) {
      const owner = state.profiles.find((profile) => profile.kind === "owner");
      if (owner) {
        state.activeProfileId = owner.id;
      }
    }
    return ok(c, {});
  })
  .get("/profiles/:id/rules", (c) => {
    const id = c.req.param("id");
    const rules = c.get("state").profileRules.get(id) ?? [];
    return ok(c, {
      rules,
    });
  })
  .put("/profiles/:id/rules", async (c) => {
    const id = c.req.param("id");
    const body = await readJsonBody(c);
    const incoming = Array.isArray(body.rules) ? body.rules : [];
    const rules = incoming.map((rule) => ({
      ...(rule as Record<string, unknown>),
      profileId: id,
    })) as ProfileVisibilityRule[];
    c.get("state").profileRules.set(id, rules);
    return ok(c, {
      rules,
    });
  })
  .post("/profiles/active", async (c) => {
    const body = await readJsonBody(c);
    const state = c.get("state");
    const profileId = typeof body.profileId === "string" ? body.profileId : null;
    const target = state.profiles.find((profile) => profile.id === profileId);
    if (!target) {
      return fail(c, 404, "NOT_FOUND", "Profile not found");
    }
    state.activeProfileId = target.id;
    return ok(c, {
      activeProfileId: target.id,
    });
  })
  .patch("/account", async (c) => {
    const state = c.get("state");
    const body = await readJsonBody(c);
    if (typeof body.displayName === "string" && body.displayName.trim()) {
      state.session.user.displayName = body.displayName.trim();
    }
    const setting = typeof body.locale === "string" ? localeSetting(body.locale) : null;
    if (setting) {
      state.session.user.localeSetting = setting;
      state.session.user.locale = resolveLocale(
        setting,
        acceptedLanguages(c.req.header("accept-language")),
      );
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
  .put("/account/grants/:id/scopes", async (c) => {
    const id = c.req.param("id");
    const body = await readJsonBody(c);
    const chosen = Array.isArray(body.scopes) ? body.scopes.map(String).filter(isTokenScope) : [];
    const scopes = withImplied(["library:read", ...chosen]);
    const account = c.get("account");
    account.grants = account.grants.map((item) => (item.id === id ? { ...item, scopes } : item));
    return ok(c, {
      scopes,
    });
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
