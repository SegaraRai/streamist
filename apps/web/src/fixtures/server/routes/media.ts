import { readFile } from "node:fs/promises";

import { Hono } from "hono";

import { fail, type FixtureEnv } from "../store.ts";

export const mediaRoutes = new Hono<FixtureEnv>().get("/fixtures/:filename", async (c) => {
  const filename = c.req.param("filename");
  if (!/^[a-z0-9-]+\.webp$/u.test(filename)) {
    return fail(c, 404, "NOT_FOUND", "Not found");
  }
  try {
    const bytes = await readFile(new URL(`../../assets/${filename}`, import.meta.url));
    return new Response(bytes, {
      headers: {
        "content-type": "image/webp",
        "cache-control": "public, max-age=3600",
      },
    });
  } catch {
    return fail(c, 404, "NOT_FOUND", "Not found");
  }
});
