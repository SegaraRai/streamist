import { CreateMediaLinksRequestSchema } from "@streamist/core";
import { Hono } from "hono";
import { z } from "zod";

import { authenticate, requireScope, type AppEnv } from "../auth/principal.ts";
import { callerLibrary, libraryCaller } from "../library/caller.ts";
import { jsonError } from "../utils.ts";
import { attachmentDisposition, createR2Signer } from "./storage.ts";

const MEDIA_LINK_SECONDS = 15 * 60;

const ResolvedMediaLinksSchema = z.object({
  ok: z.literal(true),
  data: z.object({
    links: z.array(
      z.object({
        path: z.string(),
        objectKey: z.string(),
        filename: z.string(),
        mediaType: z.string(),
        byteSize: z.number().nullable(),
      }),
    ),
  }),
});

/** Canonical media paths and short-lived download links. */
export const media = new Hono<AppEnv>();

media.post("/api/media/links", authenticate, requireScope("library:read"), async (context) => {
  const parsed = CreateMediaLinksRequestSchema.safeParse(
    await context.req.json().catch(() => null),
  );
  if (!parsed.success) {
    return jsonError("Invalid media link request", 400);
  }
  const resolved = await callerLibrary(context).mediaLinks(libraryCaller(context), parsed.data);
  if (!resolved.ok) {
    return resolved;
  }
  const { links } = ResolvedMediaLinksSchema.parse(await resolved.json()).data;
  const sign = createR2Signer(context.env);
  const expiresAt = new Date(Date.now() + MEDIA_LINK_SECONDS * 1000).toISOString();
  return context.json({
    ok: true as const,
    data: {
      links: await Promise.all(
        links.map(async ({ objectKey, ...link }) => ({
          ...link,
          url: await sign(objectKey, "GET", {
            expiresSeconds: MEDIA_LINK_SECONDS,
            responseContentDisposition: attachmentDisposition(link.filename),
            responseContentType: link.mediaType,
          }),
          expiresAt,
        })),
      ),
    },
  });
});

media.get("/media/*", authenticate, requireScope("library:read"), (context) =>
  callerLibrary(context).media(
    libraryCaller(context),
    new URL(context.req.url).pathname,
    context.req.header("range") ?? null,
  ),
);
