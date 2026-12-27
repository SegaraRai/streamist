import { randomUUIDv7 } from "node:crypto";
import { readFileSync } from "node:fs";

import {
  TransformResultSchema,
  plannedArtifacts,
  type TransformCommand,
} from "@streamist/core/ingest";
import { afterEach, expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { activeEntities } from "../src/library/entities.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { audioAnalysis, data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    readonly env: Env;
    constructor(ctx: DurableObjectState, env: Env) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

afterEach(() => {
  vi.useRealTimers();
});

const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url));

/**
 * Restores a schema-27 library backup containing jobs in every state (succeeded, queued, running
 * in Workflow, failed, pending embedded-CUE encoding, and running locally). `library-27.jobs.json`
 * stores the expected job API output from schema 27.
 */
async function restore() {
  const { db, library } = await openLibrary();
  const backup = new Uint8Array(fixture("library-27.json.gz"));
  Object.assign(library.env, {
    BACKUPS: {
      get: async () => ({
        body: new Blob([backup]).stream(),
      }),
    },
  });
  const { createdAt } = data(await library.loadBackup("backup"));
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(createdAt) });
  const { userId } = activeEntities(library).find(({ entityType }) => entityType === "album") as {
    userId: string;
  };
  const caller: LibraryCaller = {
    userId,
    ownerName: "Owner",
    profileId: null,
    mediaOrigin: null,
  };
  const { jobs } = data(library.jobs({ limit: 100 }));
  const details = jobs.map(({ id }) => ({
    ...data(library.job(caller, id)),
    items: data(library.jobItems(id)).items,
  }));
  /** The job that imports the file of this name, and the command for it. */
  const jobOf = (filename: string) => {
    const job = details.find(({ files }) => files.some((file) => file.filename === filename))!;
    const { itemId } = job.files.find((file) => file.filename === filename)!;
    return { id: job.id, ...job.items.find(({ command }) => command.itemId === itemId)! };
  };
  const status = (id: string) => data(library.job(caller, id)).status;
  return {
    db,
    library,
    caller,
    details,
    jobOf,
    status,
  };
}

/** Builds a synthetic completed TransformResult for all audio artifacts in `command`. */
const resultOf = (command: TransformCommand) =>
  TransformResultSchema.parse({
    schemaVersion: 1,
    idempotencyKey: command.idempotencyKey,
    jobId: command.jobId,
    itemId: command.itemId,
    artifacts: plannedArtifacts(command)
      .filter(({ spec }) => spec.kind === "audio")
      .map(({ artifactId, destinationObjectKey }) => ({
        outcome: "ready" as const,
        artifactId,
        objectKey: destinationObjectKey,
        byteSize: 1,
        sha256: "a".repeat(64),
        crc32: 0,
        durationMs: 1_000,
        analysis: audioAnalysis(),
      })),
    source: {
      byteSize: 1,
      crc32: 0,
      sha256: "b".repeat(64),
    },
  });

it("returns identical job details after migrating from an earlier schema", async () => {
  const { db, details } = await restore();
  expect(JSON.parse(JSON.stringify(details))).toEqual(
    JSON.parse(fixture("library-27.jobs.json").toString()),
  );
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  db.close();
});

it("continues processing, retrying, and moving jobs migrated from an earlier schema", async () => {
  const { db, library, jobOf, status } = await restore();
  const sent: { itemId: string; dispatchToken?: string | undefined }[] = [];
  Object.assign(library.env, {
    TRANSFORM_QUEUE: {
      sendBatch: async (messages: { body: (typeof sent)[number] }[]) => {
        sent.push(...messages.map(({ body }) => body));
      },
    },
  });

  // In-flight Workflow and local-transcoder leases remain valid after migration.
  for (const [filename, owner] of [
    ["running.flac", "workflow:one"],
    ["computer.flac", "computer"],
  ] as const) {
    const { id, command } = jobOf(filename);
    const completion = { itemId: command.itemId, owner, result: resultOf(command) };
    expect(
      library.completeJobItem(id, {
        ...completion,
        owner: "other",
        fence: 1,
      }).ok,
    ).toBe(false);
    expect(
      data(
        library.completeJobItem(id, {
          ...completion,
          fence: 1,
        }),
      ),
    ).toEqual({
      duplicate: false,
    });
  }
  expect(status(jobOf("running.flac").id)).toBe("succeeded");
  expect(status(jobOf("computer.flac").id)).toBe("running");

  // Move remaining local item to cloud and retry failed/CUE items.
  const local = jobOf("next.flac");
  expect(data(library.moveJobToCloud(local.id)).commands).toMatchObject([
    { itemId: local.command.itemId, executor: "cloud" },
  ]);
  const failed = jobOf("failed.flac");
  expect(
    data(
      library.retryJob(failed.id, {
        itemId: failed.command.itemId,
      }),
    ).commands,
  ).toEqual([failed.command]);
  const encoding = jobOf("sjis.flac");
  const [replanned] = data(
    library.retryJob(encoding.id, {
      embeddedCue: {
        mode: "encoding",
        encoding: "shift_jis",
      },
    }),
  ).commands;
  expect(replanned?.ingestPlan?.album.title).toBe("日本");
  // Its other file still failed.
  expect(status(failed.id)).toBe("running");
  expect(status(encoding.id)).toBe("queued");

  await library.dispatchCloud();
  const waiting = jobOf("waiting.flac");
  expect(sent.map(({ itemId }) => itemId).toSorted()).toEqual(
    [waiting, local, failed, encoding].map(({ command }) => command.itemId).toSorted(),
  );
  const { dispatchToken } = sent.find(({ itemId }) => itemId === waiting.command.itemId)!;
  expect(
    data(
      library.claimJobItem(waiting.id, {
        itemId: waiting.command.itemId,
        owner: "workflow:two",
        dispatchToken,
      }),
    ),
  ).toMatchObject({
    claimed: true,
    fence: 1,
  });
  db.close();
});

it("deduplicates source commits for jobs migrated from an earlier schema", async () => {
  const { db, library, caller, details, jobOf } = await restore();
  const { id, command } = jobOf("waiting.flac");
  const source = {
    sourceId: command.sourceObjectKey.split("/").at(-2)!,
    executor: "cloud" as const,
    files: [
      {
        sourceFileId: command.sourceFileId,
        objectKey: command.sourceObjectKey,
        filename: "waiting.flac",
        kind: "audio" as const,
        sha256: null,
        cueBinding: null,
        imageOwner: null,
      },
    ],
    cueSheets: [],
  };
  const {
    files: _files,
    importedTracks: _tracks,
    items: _items,
    ...summary
  } = details.find((job) => job.id === id)!;
  expect(data(library.commitSource(caller, source))).toEqual({
    created: false,
    job: summary,
    queue: [],
  });
  expect(
    library.commitSource(caller, {
      ...source,
      executor: "local",
    }),
  ).toMatchObject({
    ok: false,
    status: 409,
  });
  expect(
    library.commitSource(caller, {
      ...source,
      files: [
        {
          ...source.files[0]!,
          sourceFileId: randomUUIDv7(),
        },
      ],
    }),
  ).toMatchObject({
    ok: false,
    status: 409,
  });
  db.close();
});
