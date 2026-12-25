import { z } from "zod";

import { LibrarySnapshotResponseSchema } from "../api.ts";
import {
  LibraryCommandEnvelopeSchema,
  LibraryCommandReceiptSchema,
} from "../management/management.ts";
import { RevisionSchema } from "../primitives.ts";
import type { SearchReadings } from "../search/index.ts";

/** What a surface gives the tools: its way to the HTTP API and who calls. */
export interface AgentToolRuntime {
  /** Sends a request to the API path (without `/api`) as the caller. */
  fetch(path: string, init: RequestInit): Promise<Response>;
  /** The caller's account, which every library command names. */
  userId: string;
  /** The scopes the caller holds. */
  scopes: ReadonlySet<string>;
  /** Binds a merge preview to its confirmation; known only to this caller. */
  previewSecret: string;
  newId(): string;
  /** What search_library finds text by its reading with. */
  searchReadings(): SearchReadings | Promise<SearchReadings>;
}

/** A tool's answer, and whether it reports that nothing was done. */
export interface AgentToolResult {
  value: unknown;
  isError: boolean;
}

const RevisionResponseSchema = z.object({
  ok: z.literal(true),
  data: z.object({
    revision: RevisionSchema,
  }),
});

export function data<T>(response: { ok: true; data: T } | { ok: false }): T {
  if (!response.ok) {
    throw new Error("Streamist rejected the request");
  }
  return response.data;
}

export function ok(value: unknown): AgentToolResult {
  return {
    value,
    isError: false,
  };
}

export function err(value: unknown): AgentToolResult {
  return {
    value,
    isError: true,
  };
}

/** The data of a profile answer, which the library's result wraps. */
export function profileAnswer<T extends z.ZodType>(body: unknown, schema: T): z.output<T> {
  const parsed = z
    .object({
      ok: z.literal(true),
      data: schema,
    })
    .parse(body);
  return (parsed as { data: z.output<T> }).data;
}

/** The library's HTTP API as the tools call it. */
export type AgentClient = ReturnType<typeof agentClient>;

export function agentClient(runtime: AgentToolRuntime) {
  async function request(path: string, body?: unknown): Promise<unknown> {
    const response = await runtime.fetch(path, {
      method: body ? "POST" : "GET",
      ...(body
        ? {
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
          }
        : {}),
    });
    if (!response.ok) {
      throw new Error("Streamist HTTP " + response.status);
    }
    return response.json();
  }

  const snapshot = async () =>
    data(LibrarySnapshotResponseSchema.parse(await request("/library/snapshot")));

  /** Sends a change to a sign-in; a missing one is reported, not thrown. */
  async function change(
    path: string,
    method: "GET" | "PATCH" | "PUT" | "DELETE" | "POST",
    body?: unknown,
  ) {
    const response = await runtime.fetch(path, {
      method,
      ...(body
        ? {
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
          }
        : {}),
    });
    if (response.status === 404) {
      return {
        found: false as const,
        body: null,
      };
    }
    if (!response.ok) {
      throw new Error("Streamist HTTP " + response.status);
    }
    return {
      found: true as const,
      body: response.status === 204 ? null : ((await response.json()) as unknown),
    };
  }

  async function apply(baseRevision: number, command: unknown, createdId?: string) {
    // An edit made against an older library is refused here, not merged by the server.
    const { revision } = RevisionResponseSchema.parse(await request("/library/revision")).data;
    if (revision !== baseRevision) {
      return err({
        outcome: "conflict",
        revision,
      });
    }
    const envelope = LibraryCommandEnvelopeSchema.parse({
      commandId: runtime.newId(),
      userId: runtime.userId,
      baseRevision,
      createdAt: new Date().toISOString(),
      command,
    });
    const receipt = z
      .object({
        ok: z.literal(true),
        data: LibraryCommandReceiptSchema,
      })
      .parse(await request("/manage/library/commands", envelope)).data;
    if (receipt.outcome === "conflict" || receipt.outcome === "rejected") {
      return err(receipt);
    }
    return ok(createdId && receipt.outcome === "applied" ? { ...receipt, createdId } : receipt);
  }

  return { runtime, request, snapshot, change, apply };
}
