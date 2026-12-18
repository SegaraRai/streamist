import { CreateMediaArchiveRequestSchema, CreateMediaLinksRequestSchema } from "@streamist/core";
import { Hono, type Context } from "hono";

import { authenticate, requireScope, type AppEnv } from "../auth/principal.ts";
import { callerLibrary, libraryCaller } from "../library/caller.ts";
import { failureResponse } from "../library/result.ts";
import type { LibraryCaller } from "../library/types.ts";
import { structuredLog } from "../ops/observability.ts";
import { limitByAddress, limitSigning } from "../ops/rate-limit.ts";
import { jsonError, randomToken, sha256 } from "../utils.ts";
import type { ArchiveFile, ArchivePlan } from "./archive-plan.ts";
import { attachmentDisposition, createR2Signer } from "./storage.ts";
import { createZip, type ZipEntry } from "./zip.ts";

const MEDIA_LINK_SECONDS = 15 * 60;
const ARCHIVE_LINK_SECONDS = 15 * 60;

/** Canonical media paths and short-lived download links. */
export const media = new Hono<AppEnv>();

media.post(
  "/api/media/links",
  authenticate,
  requireScope("library:read"),
  limitSigning,
  async (context) => {
    const parsed = CreateMediaLinksRequestSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return jsonError("Invalid media link request", 400);
    }
    const resolved = await callerLibrary(context).mediaLinks(libraryCaller(context), parsed.data);
    if (!resolved.ok) {
      return failureResponse(resolved);
    }
    const { links } = resolved.data;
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
  },
);

media.get("/media/*", authenticate, requireScope("library:read"), (context) =>
  callerLibrary(context).media(
    libraryCaller(context),
    new URL(context.req.url).pathname,
    context.req.header("range") ?? null,
  ),
);

/** The archive's files as ZIP entries, each read from R2 only when the stream reaches it. */
function archiveEntries(bucket: R2Bucket, files: readonly ArchiveFile[]): ZipEntry[] {
  return files.map((file) => ({
    name: file.name,
    size: file.size,
    crc32: file.crc32,
    modifiedAt: new Date(file.modifiedAt),
    open: async () => {
      const object = await bucket.get(file.objectKey);
      if (!object) {
        throw new Error(`Missing object ${file.objectKey}`);
      }
      if (object.size !== file.size) {
        throw new Error(`Object ${file.objectKey} is not the recorded size`);
      }
      return object.body;
    },
  }));
}

/**
 * Lays out a ZIP archive of tracks and collections and returns a short-lived link to it. The
 * link goes to the browser's download manager, so the archive never has to fit in memory.
 */
media.post(
  "/api/media/archives",
  authenticate,
  requireScope("library:read"),
  limitSigning,
  async (context) => {
    const parsed = CreateMediaArchiveRequestSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return jsonError("Invalid media archive request", 400);
    }
    const caller = libraryCaller(context);
    const planned = await callerLibrary(context).mediaArchive(caller, parsed.data);
    if (!planned.ok) {
      return failureResponse(planned);
    }
    return archiveLink(context, caller, parsed.data, planned.data);
  },
);

/** What an archive link was made for: library media, or the originals a deletion in the trash holds. */
type ArchiveRequest =
  | {
      ids: string[];
      quality: string;
    }
  | {
      trashId: string;
    };

/**
 * Stores a link to an archive, keeping only a hash of its token, and answers with it. The link
 * lays out the archive again when it is opened, so it serves what is there by then.
 */
export async function archiveLink(
  context: Context<AppEnv>,
  caller: LibraryCaller,
  request: ArchiveRequest,
  { files, filename, missing }: ArchivePlan,
): Promise<Response> {
  const token = randomToken();
  const now = Date.now();
  const expiresAt = now + ARCHIVE_LINK_SECONDS * 1000;
  await context.env.ACCOUNTS.prepare(
    `INSERT INTO media_archive_links(token_hash, user_id, profile_id, request, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      await sha256(token),
      caller.userId,
      caller.profileId,
      JSON.stringify(request),
      now,
      expiresAt,
    )
    .run();
  return context.json({
    ok: true as const,
    data: {
      url: new URL(`/api/media/archives/${token}`, context.req.url).href,
      filename,
      byteSize: createZip(archiveEntries(context.env.MEDIA, files)).size,
      fileCount: files.length,
      missing,
      expiresAt: new Date(expiresAt).toISOString(),
    },
  });
}

/**
 * Streams an archive a link was made for. The library is read again, so the archive holds what
 * the profile can see now; every file's CRC-32 is known, so nothing is held back to compute it.
 */
media.get(
  "/api/media/archives/:token",
  limitByAddress("RATE_LIMIT_PUBLIC", "archive"),
  async (context) => {
    const token = context.req.param("token");
    if (!/^[A-Za-z0-9_-]{43}$/u.test(token)) {
      return jsonError("Not found", 404);
    }
    const link = await context.env.ACCOUNTS.prepare(
      `SELECT link.user_id, link.profile_id, link.request,
            users.display_name, users.durable_object_name
       FROM media_archive_links AS link
       JOIN users ON users.id = link.user_id
      WHERE link.token_hash = ? AND link.expires_at > ?`,
    )
      .bind(await sha256(token), Date.now())
      .first<{
        user_id: string;
        profile_id: string | null;
        request: string;
        display_name: string;
        durable_object_name: string;
      }>();
    if (!link) {
      return jsonError("This export link has expired", 404);
    }
    const caller: LibraryCaller = {
      userId: link.user_id,
      ownerName: link.display_name,
      profileId: link.profile_id,
      mediaOrigin: null,
    };
    const request = JSON.parse(link.request) as ArchiveRequest;
    const library = context.env.LIBRARIES.getByName(link.durable_object_name);
    // Originals in the trash are served only while it still holds them: a purge ends the link.
    const planned =
      "trashId" in request
        ? await library.trashOriginals(caller, request.trashId)
        : await library.mediaArchive(caller, request);
    if (!planned.ok) {
      return failureResponse(planned);
    }
    const archive = createZip(archiveEntries(context.env.MEDIA, planned.data.files));
    const { readable, writable } = new FixedLengthStream(archive.size);
    archive.write(writable).catch((error: unknown) => {
      console.warn(
        structuredLog("warn", "media.archive_interrupted", {
          errorCode: error instanceof Error ? error.name : "unknown",
        }),
      );
    });
    return new Response(readable, {
      headers: {
        "content-type": "application/zip",
        "content-length": String(archive.size),
        "content-disposition": attachmentDisposition(planned.data.filename),
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  },
);
