import { randomUUIDv7 } from "node:crypto";

import type { Command } from "@commander-js/extra-typings";

import { contextOf } from "../shared/context.ts";
import { applyCommand, deleteCommand, revisionOption } from "./edit.ts";

export function registerTags(program: Command) {
  const tag = program.command("tag").description("List, create, rename and delete tags");
  tag
    .command("list")
    .alias("ls")
    .description("List tags with direct album and track counts")
    .action(async (_options, command) => {
      const ctx = contextOf(command);
      const { entities, revision } = await (await ctx.client()).snapshot();
      const counts = new Map<string, { albums: number; tracks: number }>();
      for (const entity of entities) {
        if (entity.entityType === "album" || entity.entityType === "track") {
          for (const tagId of entity.tagIds) {
            const count = counts.get(tagId) ?? { albums: 0, tracks: 0 };
            count[entity.entityType === "album" ? "albums" : "tracks"] += 1;
            counts.set(tagId, count);
          }
        }
      }
      const tags = entities.flatMap((e) =>
        e.entityType === "tag"
          ? [{ id: e.id, name: e.name, ...(counts.get(e.id) ?? { albums: 0, tracks: 0 }) }]
          : [],
      );
      ctx.out.data({ revision, tags }, () =>
        ctx.out.table(
          tags.toSorted((a, b) => a.name.localeCompare(b.name)),
          [
            { header: "ID", value: (t) => t.id },
            { header: "ALBUMS", value: (t) => t.albums },
            { header: "TRACKS", value: (t) => t.tracks },
            { header: "NAME", value: (t) => t.name },
          ],
          "No tags.",
        ),
      );
    });
  tag
    .command("create")
    .description("Create a tag; names are unique regardless of case and width")
    .argument("<name>")
    .addOption(revisionOption())
    .action(async (name, options, command) => {
      const tagId = randomUUIDv7();
      await applyCommand(
        contextOf(command),
        {
          type: "tag.create",
          tagId,
          name,
        },
        options.baseRevision,
        tagId,
      );
    });
  tag
    .command("rename")
    .description("Rename a tag while preserving album, track, and profile rule associations")
    .argument("<tagId>")
    .argument("<name>")
    .addOption(revisionOption())
    .action(async (tagId, name, options, command) => {
      await applyCommand(
        contextOf(command),
        {
          type: "tag.update",
          tagId,
          patch: { name },
        },
        options.baseRevision,
      );
    });
  deleteCommand(tag, {
    what: "tag, removing it from every album and track",
    describe: async (ctx, id) => (await (await ctx.client()).entity("tag", id)).name,
    command: (tagId) => ({
      type: "tag.delete",
      tagId,
    }),
  });
}
