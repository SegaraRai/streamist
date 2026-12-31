import { randomUUIDv7 } from "node:crypto";

import { Option, type Command } from "@commander-js/extra-typings";
import { collectionTrackIds, formatReleaseDate } from "@streamist/core/library";
import { AlbumMergeRequestSchema, ArtistSplitRequestSchema } from "@streamist/core/management";
import pc from "picocolors";

import { confirm } from "../shared/confirm.ts";
import { contextOf, type Context } from "../shared/context.ts";
import { formatBytes, formatDuration } from "../shared/format.ts";
import {
  buildPatch,
  collectDiscNumbers,
  nonNegativeInt,
  parseJsonArray,
  positiveInt,
} from "../shared/options.ts";
import { applyCommand, deleteCommand, patchOption, revisionOption, setOption } from "./edit.ts";
import {
  albumMergeLines,
  artistSplitLines,
  creditLine,
  deletedArtistsLine,
  namesOf,
  trackChange,
} from "./previews.ts";

export function registerLibrary(program: Command) {
  program
    .command("search")
    .description("Search titles, artist names and aliases")
    .argument("<query...>")
    .addOption(
      new Option("-k, --kind <kind>", "Only this kind").choices([
        "artist",
        "album",
        "playlist",
        "track",
      ] as const),
    )
    .option("--offset <n>", "Skip results", nonNegativeInt, 0)
    .option("-n, --limit <n>", "Maximum results", positiveInt, 30)
    .action(async (words, options, command) => {
      const ctx = contextOf(command);
      const found = await (
        await ctx.client()
      ).search({
        query: words.join(" "),
        kind: options.kind,
        offset: options.offset,
        limit: options.limit,
      });
      ctx.out.data(found, () => {
        ctx.out.table(found.results, [
          { header: "KIND", value: (r) => r.kind },
          { header: "ID", value: (r) => r.id },
          { header: "TITLE", value: (r) => r.title },
        ]);
        if (found.total > found.results.length) {
          ctx.out.info(
            pc.dim(`${String(found.results.length)} of ${String(found.total)}; use --offset`),
          );
        }
      });
    });

  registerTracks(program);
  registerAlbums(program);
  registerArtists(program);
}

function registerTracks(program: Command) {
  const track = program.command("track").description("Read and edit tracks");
  track
    .command("get")
    .description("Show tracks with their files")
    .argument("<trackId...>")
    .action(async (ids, _options, command) => {
      const ctx = contextOf(command);
      const client = await ctx.client();
      const { entities, revision } = await client.entities(ids);
      const tracks = new Map<string, Extract<(typeof entities)[number], { entityType: "track" }>>(
        entities.flatMap((e) => (e.entityType === "track" ? [[e.id, e] as const] : [])),
      );
      const names = namesOf(ctx.out.json ? [] : await client.named(entities));
      const found = ids.map(
        (id) =>
          tracks.get(id) ?? {
            id,
            missing: true as const,
          },
      );
      ctx.out.data({ revision, tracks: found }, () => {
        for (const entry of found) {
          if ("missing" in entry) {
            ctx.out.warn(`No track ${entry.id}`);
            continue;
          }
          ctx.out.fields([
            ["title", pc.bold(entry.title)],
            ["id", entry.id],
            ["artist", creditLine(entry.credits, names)],
            ["album", entry.albumId],
            ["position", `${String(entry.discNumber)}-${String(entry.trackNumber)}`],
            ["duration", formatDuration(entry.durationMs)],
            [
              "original",
              entry.sourceFile
                ? `${entry.sourceFile.filename} (${formatBytes(entry.sourceFile.byteSize)})`
                : "none",
            ],
            [
              "encoded",
              entry.variants
                .map((v) => `${v.purpose}:${v.format} ${formatBytes(v.byteSize)}`)
                .join(", ") || "none",
            ],
          ]);
          process.stdout.write("\n");
        }
      });
    });
  track
    .command("update")
    .description(
      "Patch one track, e.g. --set title=Intro --set trackNumber:=1; lyrics takes plain text or LRC",
    )
    .argument("<trackId>")
    .addOption(setOption())
    .addOption(patchOption())
    .addOption(revisionOption())
    .action(async (trackId, options, command) => {
      await applyCommand(
        contextOf(command),
        {
          type: "track.update",
          trackId,
          patch: buildPatch(options),
        },
        options.baseRevision,
      );
    });
  track
    .command("batch-update")
    .description(
      "Apply one edit to many tracks by ID or --query, e.g. --add-tag <id> --set genre=Jazz",
    )
    .argument("[trackId...]")
    .option(
      "-q, --query <query>",
      "Select tracks matching this text in title or artist name (supports tag: filters)",
    )
    .option(
      "--add-tag <tagId>",
      "Add a tag ID to every matched track (repeatable)",
      (value, previous: string[]) => [...previous, value],
      [] as string[],
    )
    .option(
      "--remove-tag <tagId>",
      "Remove a tag ID from every matched track (repeatable)",
      (value, previous: string[]) => [...previous, value],
      [] as string[],
    )
    .addOption(setOption())
    .addOption(patchOption())
    .addOption(revisionOption())
    .option("--dry-run", "Preview matching tracks and changes without applying them")
    .action(async (trackIds, options, command) => {
      const ctx = contextOf(command);
      if (trackIds.length > 0 && options.query) {
        throw new Error("Give track IDs or --query, not both.");
      }
      if (trackIds.length === 0 && !options.query) {
        throw new Error("Give at least one track ID or --query.");
      }
      let targets = trackIds;
      let baseRevision = options.baseRevision;
      if (options.query) {
        const {
          trackIds: matching,
          total,
          revision,
        } = await (await ctx.client()).tracksMatching(options.query);
        if (total > matching.length) {
          throw new Error(
            `The query matches ${String(total)} tracks; narrow it to at most ${String(matching.length)}.`,
          );
        }
        targets = matching;
        if (targets.length === 0) {
          ctx.out.data({ matched: 0, updated: 0, revision }, () => {
            ctx.out.info("No tracks matched.");
          });
          return;
        }
        baseRevision ??= revision;
      }
      const patch: Record<string, unknown> =
        options.set?.length || options.patch ? buildPatch(options) : {};
      if (options.addTag.length > 0) {
        patch.addTagIds = [...((patch.addTagIds as string[] | undefined) ?? []), ...options.addTag];
      }
      if (options.removeTag.length > 0) {
        patch.removeTagIds = [
          ...((patch.removeTagIds as string[] | undefined) ?? []),
          ...options.removeTag,
        ];
      }
      if (options.dryRun) {
        await previewBatch(ctx, targets, patch, baseRevision);
        return;
      }
      await applyCommand(
        ctx,
        {
          type: "track.batchUpdate",
          trackIds: targets,
          patch,
        },
        baseRevision,
      );
    });
  deleteCommand(track, {
    what: "track with its files",
    describe: async (ctx, id) => (await (await ctx.client()).entity("track", id)).title,
    command: (trackId) => ({
      type: "track.delete",
      trackId,
    }),
  });
}

/** Previews the effects of a batch track edit without applying it. */
async function previewBatch(
  ctx: Context,
  trackIds: readonly string[],
  patch: Record<string, unknown>,
  baseRevision: number | undefined,
) {
  const client = await ctx.client();
  const preview = await client.trackBatchPreview(trackIds, patch);
  if (baseRevision !== undefined && preview.revision !== baseRevision) {
    ctx.out.warn(`conflict at revision ${String(preview.revision)}`);
    process.exitCode = 1;
    return;
  }
  if (ctx.out.json) {
    ctx.out.data(preview);
    return;
  }
  const names = namesOf(await client.named(preview));
  ctx.out.table(preview.tracks, [
    {
      header: "ID",
      value: (track) => track.id,
    },
    {
      header: "TITLE",
      value: (track) => track.title,
    },
    {
      header: "CHANGE",
      value: (track) => trackChange(track, names),
    },
  ]);
  const changed = preview.tracks.filter(({ after }) => Object.keys(after).length > 0).length;
  ctx.out.info(`${String(changed)} of ${String(preview.tracks.length)} tracks would change.`);
  if (preview.deletedArtists.length > 0) {
    ctx.out.info(deletedArtistsLine(preview.deletedArtists));
  }
}

function registerAlbums(program: Command) {
  const album = program.command("album").description("Read and edit albums");
  album
    .command("list")
    .alias("ls")
    .description("List albums")
    .action(async (_options, command) => {
      const ctx = contextOf(command);
      const client = await ctx.client();
      const { entities: albums, revision } = await client.list("album");
      const names = namesOf(ctx.out.json ? [] : (await client.list("artist")).entities);
      ctx.out.data({ revision, albums }, () =>
        ctx.out.table(
          albums.toSorted((a, b) => a.title.localeCompare(b.title)),
          [
            { header: "ID", value: (a) => a.id },
            { header: "ARTIST", value: (a) => creditLine(a.credits, names) },
            { header: "TITLE", value: (a) => a.title },
          ],
        ),
      );
    });
  album
    .command("get")
    .description("Show an album with its track IDs")
    .argument("<albumId>")
    .action(async (albumId, _options, command) => {
      const ctx = contextOf(command);
      const client = await ctx.client();
      const collection = await client.entity("album", albumId);
      const { entities, revision } = await client.entities([albumId], {
        contents: true,
      });
      const trackIds = collectionTrackIds(entities, "album", albumId);
      ctx.out.data({ revision, collection, trackIds }, () => {
        const names = namesOf(entities);
        ctx.out.fields([
          ["title", pc.bold(collection.title)],
          ["id", collection.id],
          ["artist", creditLine(collection.credits, names)],
          [
            "released",
            "releaseDate" in collection && collection.releaseDate
              ? formatReleaseDate(collection.releaseDate)
              : undefined,
          ],
        ]);
        const tracks = entities
          .filter((e) => e.entityType === "track" && e.albumId === albumId)
          .flatMap((e) => (e.entityType === "track" ? [e] : []))
          .toSorted((a, b) => a.discNumber - b.discNumber || a.trackNumber - b.trackNumber);
        process.stdout.write("\n");
        ctx.out.table(tracks, [
          { header: "#", value: (t) => `${String(t.discNumber)}-${String(t.trackNumber)}` },
          { header: "ID", value: (t) => t.id },
          { header: "TIME", value: (t) => formatDuration(t.durationMs) },
          { header: "TITLE", value: (t) => t.title },
        ]);
      });
    });
  album
    .command("create")
    .description(
      'Create an album edition, e.g. --set title=Live --set credits:=\'[{"artistId":"…"}]\'',
    )
    .addOption(setOption())
    .addOption(patchOption())
    .addOption(revisionOption())
    .action(async (options, command) => {
      const albumId = randomUUIDv7();
      await applyCommand(
        contextOf(command),
        {
          ...buildPatch(options),
          type: "album.create",
          albumId,
        },
        options.baseRevision,
        albumId,
      );
    });
  album
    .command("update")
    .description("Patch an album, including credits, release date and discs")
    .argument("<albumId>")
    .addOption(setOption())
    .addOption(patchOption())
    .addOption(revisionOption())
    .action(async (albumId, options, command) => {
      await applyCommand(
        contextOf(command),
        {
          type: "album.update",
          albumId,
          patch: buildPatch(options),
        },
        options.baseRevision,
      );
    });
  album
    .command("move-tags")
    .description("Move tags from an album onto every track on that album")
    .argument("<albumId>")
    .argument("<tagId...>")
    .addOption(revisionOption())
    .action(async (albumId, tagIds, options, command) => {
      await applyCommand(
        contextOf(command),
        {
          type: "album.tags.moveToTracks",
          albumId,
          tagIds,
        },
        options.baseRevision,
      );
    });
  deleteCommand(album, {
    what: "album with its tracks, images and files",
    describe: async (ctx, id) => (await (await ctx.client()).entity("album", id)).title,
    command: (albumId) => ({
      type: "album.delete",
      albumId,
    }),
  });
  album
    .command("merge")
    .description("Move the tracks and images of <source> to <target> and delete <source>")
    .argument("<sourceAlbumId>")
    .argument("<targetAlbumId>")
    .option(
      "--disc <from:to>",
      "Remap disc <from> of <source> to disc <to> on <target> (repeatable)",
      collectDiscNumbers,
      [],
    )
    .option("-y, --yes", "Merge after the preview without asking")
    .option("--dry-run", "Show merge preview without applying changes")
    .addOption(revisionOption())
    .action(async (sourceAlbumId, targetAlbumId, options, command) => {
      const ctx = contextOf(command);
      const client = await ctx.client();
      const merge = AlbumMergeRequestSchema.parse({
        sourceAlbumId,
        targetAlbumId,
        discNumbers: options.disc,
      });
      const preview = await client.albumMergePreview(merge);
      if (options.dryRun && ctx.out.json) {
        ctx.out.data(preview);
      }
      if (!ctx.out.json) {
        for (const line of albumMergeLines(preview, namesOf(await client.named(preview)))) {
          ctx.out.info(line);
        }
      }
      if (options.dryRun) {
        return;
      }
      if (!options.yes && !(await confirm(`Delete ${preview.removedAlbum.title}?`))) {
        ctx.out.warn("Cancelled");
        process.exitCode = 1;
        return;
      }
      await applyCommand(
        ctx,
        {
          type: "album.merge",
          ...merge,
        },
        // Use the previewed revision so concurrent changes fail with a conflict.
        options.baseRevision ?? preview.revision,
      );
    });
}

function registerArtists(program: Command) {
  const artist = program.command("artist").description("Read, edit and merge artists");
  artist
    .command("list")
    .alias("ls")
    .description("List artists")
    .action(async (_options, command) => {
      const ctx = contextOf(command);
      const { entities: artists, revision } = await (await ctx.client()).list("artist");
      ctx.out.data(
        {
          revision,
          artists,
        },
        () =>
          ctx.out.table(
            artists.toSorted((a, b) => a.name.localeCompare(b.name)),
            [
              { header: "ID", value: (a) => a.id },
              { header: "NAME", value: (a) => a.name },
              { header: "ALIASES", value: (a) => (a.aliases ?? []).join(", ") },
            ],
          ),
      );
    });
  artist
    .command("get")
    .description("Show an artist with the IDs of tracks crediting them")
    .argument("<artistId>")
    .action(async (artistId, _options, command) => {
      const ctx = contextOf(command);
      const client = await ctx.client();
      const collection = await client.entity("artist", artistId);
      const { entities, revision } = await client.entities([artistId], {
        contents: true,
      });
      const trackIds = collectionTrackIds(entities, "artist", artistId);
      ctx.out.data(
        {
          revision,
          collection,
          trackIds,
        },
        () =>
          ctx.out.fields([
            ["name", pc.bold(collection.name)],
            ["id", collection.id],
            ["aliases", (collection.aliases ?? []).join(", ") || undefined],
            ["tracks", String(trackIds.length)],
          ]),
      );
    });
  artist
    .command("create")
    .description("Create an artist, e.g. --set name=Foo --set aliases:='[\"Bar\"]'")
    .addOption(setOption())
    .addOption(patchOption())
    .addOption(revisionOption())
    .action(async (options, command) => {
      const artistId = randomUUIDv7();
      await applyCommand(
        contextOf(command),
        {
          ...buildPatch(options),
          type: "artist.create",
          artistId,
        },
        options.baseRevision,
        artistId,
      );
    });
  artist
    .command("update")
    .description("Patch an artist and their aliases")
    .argument("<artistId>")
    .addOption(setOption())
    .addOption(patchOption())
    .addOption(revisionOption())
    .action(async (artistId, options, command) => {
      await applyCommand(
        contextOf(command),
        {
          type: "artist.update",
          artistId,
          patch: buildPatch(options),
        },
        options.baseRevision,
      );
    });
  deleteCommand(artist, {
    what: "unreferenced artist",
    describe: async (ctx, id) => (await (await ctx.client()).entity("artist", id)).name,
    command: (artistId) => ({
      type: "artist.delete",
      artistId,
    }),
  });
  artist
    .command("merge")
    .description("Delete <source> and move its credits, aliases and images to <target>")
    .argument("<sourceArtistId>")
    .argument("<targetArtistId>")
    .option(
      "--no-preserve-credited-as",
      "Do not keep the source name as creditedAs on migrated credits",
    )
    .option("-y, --yes", "Merge after the preview without asking")
    .option("--dry-run", "Show merge preview without applying changes")
    .action(async (sourceArtistId, targetArtistId, options, command) => {
      const ctx = contextOf(command);
      const client = await ctx.client();
      const preserveCreditedAs = options.preserveCreditedAs;
      const preview = await client.mergePreview(sourceArtistId, targetArtistId, preserveCreditedAs);
      const counts = {
        albums: preview.albums.length,
        tracks: preview.tracks.length,
        images: preview.images.length,
      };
      if (options.dryRun || ctx.out.json) {
        ctx.out.data({
          ...preview,
          counts,
        });
      }
      if (!ctx.out.json) {
        ctx.out.info(
          `Merge ${pc.bold(preview.removedArtist.name)} into ${pc.bold(preview.retainedArtist.name)}: ` +
            `${String(counts.albums)} albums, ${String(counts.tracks)} tracks, ${String(counts.images)} images change. ` +
            `Aliases become ${preview.retainedArtist.aliases.join(", ") || "(none)"}.`,
        );
      }
      if (options.dryRun) {
        return;
      }
      if (!options.yes && !(await confirm(`Delete ${preview.removedArtist.name}?`))) {
        ctx.out.warn("Cancelled");
        process.exitCode = 1;
        return;
      }
      await applyCommand(
        ctx,
        {
          type: "artist.merge",
          sourceArtistId,
          targetArtistId,
          preserveCreditedAs,
        },
        preview.revision,
      );
    });
  artist
    .command("split")
    .description('Split a combined artist (such as "A feat. B") into individual artist credits')
    .argument("<sourceArtistId>")
    .addOption(
      new Option(
        "--parts <json>",
        'Artists in order: \'[{"artistId":"…"},{"createName":"B","role":"featured","leadingJoin":" feat. "}]\'',
      )
        .argParser(parseJsonArray)
        .makeOptionMandatory(),
    )
    .addOption(
      new Option(
        "--credited-as <json>",
        "JSON array of creditedAs values to split (use null for credits without creditedAs)",
      )
        .argParser(parseJsonArray)
        .default([null] as unknown[], "[null]"),
    )
    .option("-y, --yes", "Apply the split without a confirmation prompt")
    .option("--dry-run", "Show split preview without applying changes")
    .action(async (sourceArtistId, options, command) => {
      const ctx = contextOf(command);
      const client = await ctx.client();
      const parsed = ArtistSplitRequestSchema.safeParse({
        sourceArtistId,
        creditedAs: options.creditedAs,
        parts: options.parts.map((part) =>
          typeof part === "object" && part !== null && "createName" in part && !("artistId" in part)
            ? { ...part, artistId: randomUUIDv7() }
            : part,
        ),
      });
      if (!parsed.success) {
        throw new Error(
          "Invalid input: " +
            parsed.error.issues
              .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
              .join("; "),
        );
      }
      const preview = await client.artistSplitPreview(parsed.data);
      if (options.dryRun && ctx.out.json) {
        ctx.out.data(preview);
      }
      if (!ctx.out.json) {
        for (const line of artistSplitLines(preview)) {
          ctx.out.info(line);
        }
      }
      if (options.dryRun) {
        return;
      }
      if (!options.yes && !(await confirm(`Split ${preview.sourceArtist.name}?`))) {
        ctx.out.warn("Cancelled");
        process.exitCode = 1;
        return;
      }
      await applyCommand(ctx, { type: "artist.split", ...parsed.data }, preview.revision);
    });
}
