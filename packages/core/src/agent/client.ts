import { z } from "zod";

import { ReadEntitiesResponseSchema } from "../api/api.ts";
import {
  LibraryCommandEnvelopeSchema,
  LibraryCommandReceiptSchema,
} from "../management/management.ts";
import { RevisionSchema } from "../primitives.ts";

/** Runtime context provided by a host surface (HTTP transport, caller identity, and scopes). */
export interface AgentToolRuntime {
  /** Sends an authenticated request to an API path (without the `/api` prefix). */
  fetch(path: string, init: RequestInit): Promise<Response>;
  /** Caller's account ID, attached to every library command envelope. */
  userId: string;
  /** The scopes the caller holds. */
  scopes: ReadonlySet<string>;
  /**
   * Caller-specific secret used to sign merge preview keys so confirmations match a prior preview.
   * Prevents skipping previews; authorization is still enforced by the API.
   */
  previewSecret: string;
  newId(): string;
}

/** Structured tool response with an error flag. */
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

/** Standard error result returned when a target record does not exist. */
export const notFound = () =>
  err({
    outcome: "not_found",
  });

/** Validates and unwraps the `data` payload from an `{ ok: true, data }` API response. */
export function answerData<T extends z.ZodType>(body: unknown, schema: T): z.output<T> {
  const parsed = z
    .object({
      ok: z.literal(true),
      data: schema,
    })
    .parse(body);
  return (parsed as { data: z.output<T> }).data;
}

/** Throws an HTTP error for non-2xx API responses that are not handled as structured tool errors. */
export function assertOk(response: Response): void {
  if (!response.ok) {
    throw new Error("Streamist HTTP " + response.status);
  }
}

type Method = "GET" | "PATCH" | "PUT" | "DELETE" | "POST";

/** HTTP API client wrapper used by agent tool handlers. */
export type AgentClient = ReturnType<typeof agentClient>;

export function agentClient(runtime: AgentToolRuntime) {
  /** Sends a JSON request without asserting an OK status, letting the caller inspect the response. */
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

  /** Fetches entities by ID; when `contents` is true, also includes collection contents and entities referenced by tracks. */
  const entities = async (ids: readonly string[], { contents = false } = {}) => {
    const read = async (asked: readonly string[]) =>
      data(
        ReadEntitiesResponseSchema.parse(
          await request("/library/entities", {
            ids: asked,
            contents,
          }),
        ),
      );
    let answer = await read(ids);
    const found = [...answer.entities];
    while (answer.next !== null) {
      answer = await read(ids.slice(ids.indexOf(answer.next)));
      found.push(...answer.entities);
    }
    return {
      ...answer,
      entities: found,
    };
  };

  /** Sends a mutation for a single record, returning `{ found: false }` on 404 instead of throwing. */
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
    // Reject edits against a stale library revision instead of letting the server merge them.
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
    entities,
    change,
    apply,
  };
}
