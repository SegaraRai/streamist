import { z } from "zod";

import { LibrarySnapshotResponseSchema } from "../api/api.ts";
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
  /**
   * Binds a merge preview to its confirmation: the same for all calls of this caller, and not for
   * another's. It guards against skipping the preview; what the caller may do, the API checks.
   */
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

/** What a tool answers for a record that is gone. */
export const notFound = () =>
  err({
    outcome: "not_found",
  });

/** The data that the API wraps in its answers. */
export function answerData<T extends z.ZodType>(body: unknown, schema: T): z.output<T> {
  const parsed = z
    .object({
      ok: z.literal(true),
      data: schema,
    })
    .parse(body);
  return (parsed as { data: z.output<T> }).data;
}

/** Fails the tool when the API refused for a reason that the agent is not told. */
export function assertOk(response: Response): void {
  if (!response.ok) {
    throw new Error("Streamist HTTP " + response.status);
  }
}

type Method = "GET" | "PATCH" | "PUT" | "DELETE" | "POST";

/** The library's HTTP API as the tools call it. */
export type AgentClient = ReturnType<typeof agentClient>;

export function agentClient(runtime: AgentToolRuntime) {
  /** Sends a request, with a body as JSON, and leaves what its status means to the caller. */
  const send = (path: string, method: Method, body?: unknown) =>
    runtime.fetch(path, {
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

  async function request(path: string, body?: unknown): Promise<unknown> {
    const response = await send(path, body ? "POST" : "GET", body);
    assertOk(response);
    return response.json();
  }

  const snapshot = async () =>
    data(LibrarySnapshotResponseSchema.parse(await request("/library/snapshot")));

  /** Sends a change to one record; a missing one is reported, not thrown. */
  async function change(path: string, method: Method, body?: unknown) {
    const response = await send(path, method, body);
    if (response.status === 404) {
      return {
        found: false as const,
        body: null,
      };
    }
    assertOk(response);
    return {
      found: true as const,
      body: response.status === 204 ? null : ((await response.json()) as unknown),
    };
  }

  async function apply(baseRevision: number, command: unknown, createdId?: string) {
    // An edit made against an older library is refused here, not merged by the server.
    const { revision } = answerData(
      await request("/library/revision"),
      z.object({ revision: RevisionSchema }),
    );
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
    const receipt = answerData(
      await request("/manage/library/commands", envelope),
      LibraryCommandReceiptSchema,
    );
    if (receipt.outcome === "conflict" || receipt.outcome === "rejected") {
      return err(receipt);
    }
    return ok(createdId && receipt.outcome === "applied" ? { ...receipt, createdId } : receipt);
  }

  return {
    runtime,
    send,
    request,
    snapshot,
    change,
    apply,
  };
}
