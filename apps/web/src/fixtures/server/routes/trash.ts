import { TRASH_RESTORE_REQUIRES } from "@streamist/core/maintenance";
import { Hono } from "hono";

import { fail, ok, type FixtureEnv } from "../store.ts";

export const trashRoutes = new Hono<FixtureEnv>()
  .get("/usage", (c) => ok(c, c.get("account").usage))
  .get("/trash", (c) =>
    ok(c, {
      entries: [...c.get("state").trash],
    }),
  )
  .delete("/trash", (c) => {
    const trash = c.get("state").trash;
    const purged = trash.length;
    trash.splice(0, trash.length);
    return ok(c, { purged });
  })
  .post("/trash/:id/restore", (c) => {
    if (c.get("scenario").trash === "restore-blocked") {
      return fail(c, 409, TRASH_RESTORE_REQUIRES, "Restore parent deletions first", {
        requires: ["trash-album"],
      });
    }
    const id = c.req.param("id");
    const trash = c.get("state").trash;
    const index = trash.findIndex((item) => item.id === id);
    if (index < 0) {
      return fail(c, 404, "NOT_FOUND", "Not found");
    }
    trash.splice(index, 1);
    return ok(c, {
      revision: c.get("state").revision,
      restored: 1,
    });
  })
  .post("/trash/:id/originals", (c) =>
    ok(c, {
      url: "data:application/octet-stream;base64,",
      filename: "fixture-originals.zip",
      byteSize: 0,
      fileCount: 1,
      missing: [],
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    }),
  )
  .delete("/trash/:id", (c) => {
    const id = c.req.param("id");
    const trash = c.get("state").trash;
    const index = trash.findIndex((item) => item.id === id);
    if (index >= 0) {
      trash.splice(index, 1);
      return ok(c, { purged: 1 });
    }
    return ok(c, { purged: 0 });
  });
