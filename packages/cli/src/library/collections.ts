import { randomUUIDv7 } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";

import { Argument, Option, type Command } from "@commander-js/extra-typings";
import {
  CommitUploadSourceResponseSchema,
  CompleteUploadResponseSchema,
  CreateUploadApiResponseSchema,
} from "@streamist/core/api";
import { CreateUploadRequestSchema } from "@streamist/core/ingest";
import { albumAttachments } from "@streamist/core/library";
import { formatForFilename, imageFileAccept } from "@streamist/core/media";
import pc from "picocolors";

import { contextOf } from "../shared/context.ts";
import { formatBytes } from "../shared/format.ts";
import { buildPatch } from "../shared/options.ts";
import { sha256File, uploadFile } from "../upload/upload.ts";
import { applyCommand, deleteCommand, patchOption, revisionOption, setOption } from "./edit.ts";

const OWNER_TYPES = ["album", "artist", "playlist"] as const;

export function registerCollections(program: Command) {
  registerPlaylists(program);
  registerImages(program);
  registerAttachments(program);
}

function registerPlaylists(program: Command) {
  const playlist = program.command("playlist").description("Read and edit playlists");
  playlist
    .command("list")
    .alias("ls")
    .description("List playlists")
    .action(async (_options, command) => {
      const ctx = contextOf(command);
      const { entities: playlists, revision } = await (await ctx.client()).list("playlist");
      ctx.out.data({ revision, playlists }, () =>
        ctx.out.table(playlists, [
          { header: "ID", value: (p) => p.id },
          { header: "TRACKS", value: (p) => p.entries.length },
          { header: "TITLE", value: (p) => p.title },
        ]),
      );
    });
  playlist
    .command("get")
    .description("Show a playlist with its ordered entries")
    .argument("<playlistId>")
    .action(async (playlistId, _options, command) => {
      const ctx = contextOf(command);
      const client = await ctx.client();
      const found = await client.entity("playlist", playlistId);
      const { entities, revision } = await client.entities(
        ctx.out.json ? [playlistId] : [playlistId, ...found.entries.map(({ trackId }) => trackId)],
      );
      ctx.out.data({ revision, playlist: found }, () => {
        const titles = new Map(
          entities.flatMap((e) => (e.entityType === "track" ? [[e.id, e.title] as const] : [])),
        );
        ctx.out.fields([
          ["title", pc.bold(found.title)],
          ["id", found.id],
          ["description", found.description ?? undefined],
        ]);
        process.stdout.write("\n");
        ctx.out.table(
          found.entries.map((entry, index) => ({ ...entry, index })),
          [
            { header: "#", value: (t) => t.index + 1 },
            { header: "ENTRY", value: (t) => t.id },
            { header: "TRACK", value: (t) => t.trackId },
            { header: "TITLE", value: (t) => titles.get(t.trackId) ?? pc.dim("(missing)") },
          ],
          "Empty playlist.",
        );
      });
    });
  playlist
    .command("create")
    .description("Create a playlist, optionally with tracks")
    .argument("<title>")
    .argument("[trackId...]")
    .option("-d, --description <text>")
    .addOption(revisionOption())
    .action(async (title, trackIds, options, command) => {
      const playlistId = randomUUIDv7();
      await applyCommand(
        contextOf(command),
        {
          type: "playlist.create",
          playlistId,
          title,
          trackIds,
          ...(options.description === undefined ? {} : { description: options.description }),
        },
        options.baseRevision,
        playlistId,
      );
    });
  playlist
    .command("update")
    .description("Edit the title or description")
    .argument("<playlistId>")
    .addOption(setOption())
    .addOption(patchOption())
    .addOption(revisionOption())
    .action(async (playlistId, options, command) => {
      await applyCommand(
        contextOf(command),
        { type: "playlist.update", playlistId, patch: buildPatch(options) },
        options.baseRevision,
      );
    });
  playlist
    .command("add")
    .description("Append tracks to a playlist (duplicates are allowed)")
    .argument("<playlistId>")
    .argument("<trackId...>")
    .addOption(revisionOption())
    .action(async (playlistId, trackIds, options, command) => {
      await applyCommand(
        contextOf(command),
        { type: "playlist.tracks.add", playlistId, trackIds },
        options.baseRevision,
      );
    });
  playlist
    .command("remove")
    .alias("rm")
    .description("Remove entries from the playlist without deleting music")
    .argument("<playlistId>")
    .argument("<entryId...>")
    .addOption(revisionOption())
    .action(async (playlistId, entryIds, options, command) => {
      await applyCommand(
        contextOf(command),
        { type: "playlist.entries.remove", playlistId, entryIds },
        options.baseRevision,
      );
    });
  playlist
    .command("move")
    .description("Move one entry before or after another")
    .argument("<playlistId>")
    .argument("<entryId>")
    .option("--before <entryId>")
    .option("--after <entryId>")
    .addOption(revisionOption())
    .action(async (playlistId, entryId, options, command) => {
      if (!options.before === !options.after) {
        throw new Error("Give exactly one of --before or --after.");
      }
      await applyCommand(
        contextOf(command),
        {
          type: "playlist.entries.reorder",
          playlistId,
          entryId,
          ...(options.before ? { beforeId: options.before } : { afterId: options.after }),
        },
        options.baseRevision,
      );
    });
  deleteCommand(playlist, {
    what: "playlist (its tracks stay)",
    describe: async (ctx, id) => (await (await ctx.client()).entity("playlist", id)).title,
    command: (playlistId) => ({
      type: "playlist.delete",
      playlistId,
    }),
  });
}

function registerImages(program: Command) {
  const image = program.command("image").description("List, upload and assign artwork");
  const ownerType = () => new Argument("<ownerType>").choices(OWNER_TYPES);
  image
    .command("list")
    .alias("ls")
    .description("List images of an album, artist or playlist")
    .addArgument(ownerType())
    .argument("<ownerId>")
    .action(async (type, id, _options, command) => {
      const ctx = contextOf(command);
      const { entities, revision } = await (
        await ctx.client()
      ).entities([id], {
        contents: true,
      });
      const images = entities.flatMap((e) =>
        e.entityType === "image" && e.owner.type === type && e.owner.id === id ? [e] : [],
      );
      ctx.out.data(
        {
          revision,
          images: images.map((e) => ({
            id: e.id,
            name: e.name,
            role: e.role,
            width: e.width,
            height: e.height,
            hasOriginal: e.downloadPath !== null,
          })),
        },
        () =>
          ctx.out.table(images, [
            { header: "ID", value: (e) => e.id },
            { header: "ROLE", value: (e) => e.role ?? pc.dim("-") },
            { header: "SIZE", value: (e) => `${String(e.width)}x${String(e.height)}` },
            { header: "NAME", value: (e) => e.name },
          ]),
      );
    });
  image
    .command("upload")
    .description("Stage a new image without replacing current artwork; prints the job")
    .addArgument(ownerType())
    .argument("<ownerId>")
    .argument("<file>", `Image file (${imageFileAccept})`)
    .option("--name <name>", "Image name (default: the file name)")
    .action(async (type, id, file, options, command) => {
      const ctx = contextOf(command);
      const format = formatForFilename(file);
      if (format?.kind !== "image") {
        throw new Error(`Expected an image file (${imageFileAccept}).`);
      }
      const client = await ctx.client();
      await client.entity(type, id);
      const [info, sha256] = await Promise.all([stat(file), sha256File(file)]);
      const body = CreateUploadRequestSchema.parse({
        filename: basename(file),
        mediaType: format.mediaType,
        byteSize: info.size,
        sha256,
        kind: "image",
        imageOwner: { type, id },
        imageName: options.name ?? basename(file, extname(file)),
        imageRole: null,
      });
      const created = CreateUploadApiResponseSchema.parse(
        await client.api.json("/api/uploads", { body }),
      );
      if (!created.ok || created.data.mode !== "single") {
        throw new Error("Streamist did not return an upload URL");
      }
      const { sourceId, sourceFileId, uploadUrl } = created.data;
      ctx.out.info(`Uploading ${basename(file)}`);
      await client.api.put(uploadUrl, new Uint8Array(await readFile(file)));
      const path = `/api/uploads/${sourceId}`;
      const completed = CompleteUploadResponseSchema.parse(
        await client.api.json(`${path}/${sourceFileId}/complete`, {
          body: {
            sourceFileId,
            sha256,
            parts: [],
          },
        }),
      );
      if (!completed.ok) {
        throw new Error("Streamist rejected the upload");
      }
      let job;
      if (completed.data.outcome === "queued") {
        job = completed.data.job;
      } else {
        const committed = CommitUploadSourceResponseSchema.parse(
          await client.api.json(`${path}/commit`, {
            body: {
              sourceFileIds: [sourceFileId],
              transcode: "cloud",
            },
          }),
        );
        if (!committed.ok) {
          throw new Error("Streamist rejected the upload");
        }
        job = committed.data.job;
      }
      ctx.out.data({ job }, () => ctx.out.success(`Queued job ${job.id}`));
    });
  image
    .command("role")
    .description(
      "Assign an existing image as artwork or artist heroBackground; pass 'none' to clear",
    )
    .addArgument(ownerType())
    .argument("<ownerId>")
    .addArgument(new Argument("<role>").choices(["artwork", "heroBackground"] as const))
    .argument("<imageId>", "Image ID, or none")
    .addOption(revisionOption())
    .action(async (type, id, role, imageId, options, command) => {
      await applyCommand(
        contextOf(command),
        {
          type: "image.role.replace",
          owner: { type, id },
          role,
          imageId: imageId === "none" ? null : imageId,
        },
        options.baseRevision,
      );
    });
  image
    .command("rename")
    .description("Rename an image")
    .argument("<imageId>")
    .argument("<name>")
    .addOption(revisionOption())
    .action(async (imageId, name, options, command) => {
      await applyCommand(
        contextOf(command),
        {
          type: "image.update",
          imageId,
          patch: {
            name,
          },
        },
        options.baseRevision,
      );
    });
  image
    .command("move")
    .description("Move an image to another album, artist or playlist")
    .argument("<imageId>")
    .addArgument(ownerType())
    .argument("<ownerId>")
    .addOption(
      new Option("--role <role>", "Role to assign on the target owner").choices([
        "artwork",
        "heroBackground",
      ] as const),
    )
    .addOption(revisionOption())
    .action(async (imageId, type, id, options, command) => {
      await applyCommand(
        contextOf(command),
        {
          type: "image.move",
          imageId,
          owner: {
            type,
            id,
          },
          ...(options.role ? { role: options.role } : {}),
        },
        options.baseRevision,
      );
    });
  deleteCommand(image, {
    what: "image with its file",
    describe: async (ctx, id) => (await (await ctx.client()).entity("image", id)).name,
    command: (imageId) => ({
      type: "image.delete",
      imageId,
    }),
  });
}

function registerAttachments(program: Command) {
  const attachment = program
    .command("attachment")
    .description("List, add, and manage album attachments (such as rip logs and booklets)");
  attachment
    .command("list")
    .alias("ls")
    .description("List attachments of an album (use their IDs with the download command)")
    .argument("<albumId>")
    .action(async (albumId, _options, command) => {
      const ctx = contextOf(command);
      const client = await ctx.client();
      await client.entity("album", albumId);
      const { entities, revision } = await client.entities([albumId], {
        contents: true,
      });
      const attachments = albumAttachments(entities, albumId).map(({ id, name, sourceFile }) => ({
        id,
        name,
        mediaType: sourceFile?.mediaType ?? null,
        byteSize: sourceFile?.byteSize ?? null,
      }));
      ctx.out.data({ revision, attachments }, () =>
        ctx.out.table(attachments, [
          { header: "ID", value: (a) => a.id },
          { header: "SIZE", value: (a) => formatBytes(a.byteSize) },
          { header: "NAME", value: (a) => a.name },
        ]),
      );
    });
  attachment
    .command("add")
    .description("Attach non-media files to an album unchanged")
    .argument("<albumId>")
    .argument("<file...>", "Non-audio, non-image files (e.g., rip logs, notes, PDF booklets)")
    .action(async (albumId, files, _options, command) => {
      const ctx = contextOf(command);
      const client = await ctx.client();
      await client.entity("album", albumId);
      // Validate all files up front so an invalid file does not leave the upload partially applied.
      for (const file of files) {
        const { size } = await stat(file);
        if (size === 0) {
          throw new Error(`${file} is empty.`);
        }
        const checked = CreateUploadRequestSchema.safeParse({
          filename: basename(file),
          byteSize: size,
          attachmentAlbumId: albumId,
        });
        if (!checked.success) {
          throw new Error(
            `${file}: ${checked.error.issues.map(({ message }) => message).join("; ")}`,
          );
        }
      }
      const added: { id: string; file: string }[] = [];
      for (const file of files) {
        ctx.out.info(`Uploading ${basename(file)}`);
        const { completed } = await uploadFile(client.api, file, {
          attachmentAlbumId: albumId,
        });
        if (completed.outcome !== "attached") {
          throw new Error(`Streamist did not attach ${basename(file)}`);
        }
        added.push({
          id: completed.attachmentId,
          file: basename(file),
        });
      }
      ctx.out.data({ attachments: added }, () => {
        for (const { id, file } of added) {
          ctx.out.success(`Attached ${file} (${id})`);
        }
      });
    });
  attachment
    .command("rename")
    .description("Rename an attachment (preserve the file extension used for downloads)")
    .argument("<attachmentId>")
    .argument("<name>")
    .addOption(revisionOption())
    .action(async (attachmentId, name, options, command) => {
      await applyCommand(
        contextOf(command),
        {
          type: "attachment.update",
          attachmentId,
          patch: {
            name,
          },
        },
        options.baseRevision,
      );
    });
  attachment
    .command("move")
    .description("Move an attachment to another album")
    .argument("<attachmentId>")
    .argument("<albumId>")
    .addOption(revisionOption())
    .action(async (attachmentId, albumId, options, command) => {
      await applyCommand(
        contextOf(command),
        {
          type: "attachment.move",
          attachmentId,
          albumId,
        },
        options.baseRevision,
      );
    });
  deleteCommand(attachment, {
    what: "attachment with its file",
    describe: async (ctx, id) => (await (await ctx.client()).entity("attachment", id)).name,
    command: (attachmentId) => ({
      type: "attachment.delete",
      attachmentId,
    }),
  });
}
