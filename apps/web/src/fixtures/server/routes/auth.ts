import { Hono } from "hono";

import { fail, ok, readJsonBody, type FixtureEnv } from "../store.ts";

export const authRoutes = new Hono<FixtureEnv>()
  .post("/logout", (c) => ok(c, {}))
  .post("/register/invitation", async (c) => {
    const body = await readJsonBody(c);
    const code = typeof body.code === "string" ? body.code.trim() : "";
    if (code === "fixture-expired" || !code) {
      return fail(c, 404, "NOT_FOUND", "Invitation not found or expired");
    }
    if (code === "fixture-fixed") {
      return c.json({
        username: "mira",
        owner: false,
      });
    }
    return c.json({
      username: null,
      owner: false,
    });
  })
  .post("/register/options", (c) =>
    fail(c, 409, "USERNAME_TAKEN", "Simulated registration conflict in fixture mode"),
  )
  .post("/login/options", (c) =>
    fail(c, 401, "UNAUTHORIZED", "Passkey ceremony is simulated in fixture mode"),
  );
