import { entityKey, type Entity } from "@streamist/core/library";
import {
  LibraryCommandEnvelopeSchema,
  LibraryCommandPlanError,
  LibraryCommandReceiptSchema,
  libraryCommandReadScope,
  planLibraryCommand,
  type LibraryCommand,
  type LibraryCommandEnvelope,
  type LibraryCommandReceipt,
  type PlannedEntityWrite,
} from "@streamist/core/management";
import { UserIdSchema } from "@streamist/core/primitives";
import { z } from "zod";

import { artistsLeftUnused } from "./artist-cleanup.ts";
import { wakeDeletionConsumer } from "./deletion.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { entitiesByKeys, entitiesByTypes } from "./entities.ts";
import { entityWriter } from "./entity-writes.ts";
import { hideRevealedTracks, requestedProfile, visibleAlbumTracks } from "./profiles.ts";
import copyMergedAlbumRules from "./queries/commands/copy-merged-album-rules.sql";
import getMutationReceipt from "./queries/commands/get-mutation-receipt.sql";
import hasEntityRow from "./queries/commands/has-entity-row.sql";
import insertMutationReceiptIgnore from "./queries/commands/insert-mutation-receipt-ignore.sql";
import insertMutationReceipt from "./queries/commands/insert-mutation-receipt.sql";
import { recordEntityRedirect } from "./redirects.ts";
import { relatedEntities } from "./related-entities.ts";
import { fail, ok, type LibraryResult } from "./result.ts";
import { sourceFilesLeftUnused } from "./source-cleanup.ts";
import { currentRevision } from "./store.ts";
import { isTrashedCommand, recordTrash } from "./trash.ts";
import type { LibraryCaller } from "./types.ts";

export function entitiesForCommand(lib: LibraryDurableObject, command: LibraryCommand): Entity[] {
  const { keys, related, scanTypes } = libraryCommandReadScope(command);
  const found = new Map<string, Entity>();
  for (const entity of [
    ...entitiesByTypes(lib, scanTypes),
    ...entitiesByKeys(lib, keys),
    ...relatedEntities(lib, related),
  ]) {
    found.set(entityKey(entity.entityType, entity.id), entity);
  }
  return [...found.values()];
}

/** Computes all writes for `command` (its direct plan plus unused source-file and artist cleanups). */
export function commandWrites(
  lib: LibraryDurableObject,
  command: LibraryCommand,
  userId: string,
): { entities: Entity[]; writes: PlannedEntityWrite[] } {
  const entities = entitiesForCommand(lib, command);
  const { writes } = planLibraryCommand(
    entities,
    command,
    UserIdSchema.parse(userId),
    new Date().toISOString(),
  );
  const unusedArtists = artistsLeftUnused(lib, writes, {
    trashed: isTrashedCommand(command),
  });
  const deleted = new Set(unusedArtists.map(({ entityId }) => entityId));
  return {
    entities,
    writes: [
      // A split takes aliases from an artist that may then be unused.
      ...writes.filter((write) => write.type !== "put" || !deleted.has(write.entity.id)),
      ...sourceFilesLeftUnused(lib, writes),
      ...unusedArtists,
    ],
  };
}

export function executeLibraryCommand(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  body: unknown,
): LibraryResult<LibraryCommandReceipt> {
  const { userId } = caller;
  const parsed = LibraryCommandEnvelopeSchema.safeParse(body);
  if (!parsed.success) {
    return fail(400, "Invalid request", z.treeifyError(parsed.error));
  }
  const envelope = parsed.data;
  if (envelope.userId !== userId) {
    return fail(403, "Library owner mismatch");
  }
  // Managed profiles have read-only access to their filtered view and cannot mutate the library.
  if (requestedProfile(lib, caller).kind !== "owner") {
    return fail(403, "A managed profile cannot change the library");
  }
  const prior = getMutationReceipt.runSync(lib.sql, { mutationId: envelope.commandId });
  if (prior) {
    const receipt = JSON.parse(prior.receipt) as Record<string, unknown>;
    return ok(
      LibraryCommandReceiptSchema.parse({
        ...receipt,
        outcome: "duplicate",
      }),
    );
  }
  const revision = currentRevision(lib);
  if (envelope.baseRevision !== revision) {
    const receipt = {
      commandId: envelope.commandId,
      outcome: "conflict",
      revision,
      eventIds: [],
      errorCode: "revision_conflict",
    };
    return ok(LibraryCommandReceiptSchema.parse(receipt));
  }
  try {
    assertCreatedIdUnused(lib, envelope.command);
    const { writes } = commandWrites(lib, envelope.command, envelope.userId);
    return ok(LibraryCommandReceiptSchema.parse(commitCommandPlan(lib, envelope, writes)));
  } catch (error) {
    const errorCode =
      error instanceof LibraryCommandPlanError ? error.code : "command_execution_failed";
    const receipt = {
      commandId: envelope.commandId,
      outcome: "rejected",
      revision: currentRevision(lib),
      eventIds: [],
      errorCode,
    };
    storeCommandReceipt(lib, envelope.commandId, receipt);
    return ok(LibraryCommandReceiptSchema.parse(receipt));
  }
}

/**
 * Rejects creation commands that reuse a previously deleted entity ID. Because the planner only
 * reads live entities, reusing a deleted ID would overwrite the row and break trash restoration.
 */
function assertCreatedIdUnused(lib: LibraryDurableObject, command: LibraryCommand): void {
  const created =
    command.type === "artist.create"
      ? command.artistId
      : command.type === "album.create"
        ? command.albumId
        : command.type === "playlist.create"
          ? command.playlistId
          : command.type === "tag.create"
            ? command.tagId
            : null;
  if (created && hasEntityRow.runSync(lib.sql, { entityId: created }) !== null) {
    throw new LibraryCommandPlanError("already_exists");
  }
}

export function storeCommandReceipt(
  lib: LibraryDurableObject,
  commandId: string,
  receipt: object,
): void {
  insertMutationReceiptIgnore.runSync(lib.sql, {
    mutationId: commandId,
    receipt: JSON.stringify(receipt),
    createdAt: Date.now(),
  });
}

/**
 * Copies profile visibility rules from a merged source album onto its tracks before the source
 * album is deleted, unless the track already has its own rule or the target album has the same
 * rule. Prevents a hidden album's tracks from becoming visible under the target album.
 */
function keepMergedAlbumRules(
  lib: LibraryDurableObject,
  sourceAlbumId: string,
  targetAlbumId: string,
): void {
  copyMergedAlbumRules.runSync(lib.sql, {
    updatedAt: Date.now(),
    sourceAlbumId,
    targetAlbumId,
  });
}

export function commitCommandPlan(
  lib: LibraryDurableObject,
  envelope: LibraryCommandEnvelope,
  writes: readonly PlannedEntityWrite[],
): unknown {
  let revision = currentRevision(lib);
  const eventIds: string[] = [];
  // Soft-deleted entities go to the trash; retain their R2 objects until the trash entry is purged.
  const trashed = isTrashedCommand(envelope.command);
  const merge = envelope.command.type === "album.merge" ? envelope.command : null;
  lib.ctx.storage.transactionSync(() => {
    const visibleBefore =
      merge && visibleAlbumTracks(lib, [merge.sourceAlbumId, merge.targetAlbumId]);
    if (isTrashedCommand(envelope.command)) {
      recordTrash(lib, envelope.commandId, envelope.command, writes);
    }
    if (envelope.command.type === "album.merge") {
      keepMergedAlbumRules(lib, envelope.command.sourceAlbumId, envelope.command.targetAlbumId);
      recordEntityRedirect(
        lib,
        "album",
        envelope.command.sourceAlbumId,
        envelope.command.targetAlbumId,
        envelope.command.discNumbers,
      );
    } else if (envelope.command.type === "artist.merge") {
      recordEntityRedirect(
        lib,
        "artist",
        envelope.command.sourceArtistId,
        envelope.command.targetArtistId,
      );
    } else if (envelope.command.type === "artist.split") {
      const { sourceArtistId, parts } = envelope.command;
      if (writes.some((write) => write.type === "delete" && write.entityId === sourceArtistId)) {
        recordEntityRedirect(lib, "artist", sourceArtistId, parts[0]!.artistId);
      }
    }
    const writer = entityWriter(lib);
    for (const write of writes) {
      eventIds.push(writer.write(write, trashed ? undefined : "entity_deleted"));
    }
    if (merge && visibleBefore) {
      // Ensure merging album/tag rules never reveals previously hidden tracks to a managed profile.
      hideRevealedTracks(lib, merge.targetAlbumId, visibleBefore);
    }
    revision = writer.finish();
    const receipt = {
      commandId: envelope.commandId,
      outcome: "applied",
      revision,
      eventIds,
      errorCode: null,
    };
    insertMutationReceipt.runSync(lib.sql, {
      mutationId: envelope.commandId,
      receipt: JSON.stringify(receipt),
      createdAt: Date.now(),
    });
  });
  if (trashed || writes.some((write) => write.type === "delete" && Boolean(write.objectKey))) {
    wakeDeletionConsumer(lib);
  }
  return {
    commandId: envelope.commandId,
    outcome: "applied",
    revision,
    eventIds,
    errorCode: null,
  };
}
