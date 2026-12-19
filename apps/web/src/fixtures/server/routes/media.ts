import { readFile } from "node:fs/promises";

import { Hono } from "hono";

import { fail, ok, type FixtureEnv } from "../store.ts";

export const mediaRoutes = new Hono<FixtureEnv>().get("/fixtures/:filename", async (c) => {
  const filename = c.req.param("filename");
  if (!/^[a-z0-9-]+\.(?:webp|webm)$/u.test(filename)) {
    return fail(c, 404, "NOT_FOUND", "Not found");
  }
  try {
    const bytes = await readFile(new URL(`../../assets/${filename}`, import.meta.url));
    const contentType = filename.endsWith(".webm") ? "audio/webm" : "image/webp";
    return new Response(bytes, {
      headers: {
        "content-type": contentType,
        "accept-ranges": "bytes",
        "cache-control": "public, max-age=3600",
      },
    });
  } catch {
    return fail(c, 404, "NOT_FOUND", "Not found");
  }
});

export const mediaApiRoutes = new Hono<FixtureEnv>()
  .post("/links", (c) =>
    ok(c, {
      links: [
        {
          path: "/media/fixtures/silence.webm",
          url: "data:audio/webm;base64,",
          filename: "fixture-track.webm",
          mediaType: "audio/webm",
          byteSize: 1_539,
          expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
        },
      ],
    }),
  )
  .post("/archives", (c) =>
    ok(c, {
      url: "data:application/octet-stream;base64,",
      filename: "fixture-export.zip",
      byteSize: 1_539,
      fileCount: 1,
      missing: [],
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    }),
  );
