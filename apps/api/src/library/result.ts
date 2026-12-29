import { LIMIT_EXCEEDED } from "@streamist/core/limits";
import { EDIT_CONFLICT } from "@streamist/core/primitives";
import type { ContentfulStatusCode } from "hono/utils/http-status";

/** `z.treeifyError` output, typed so that it can cross RPC. */
export interface ValidationDetails {
  errors: string[];
  properties?: Record<string, ValidationDetails>;
  items?: (ValidationDetails | undefined)[];
}

/** RPC-serializable failure payload mapped to an HTTP error response by route handlers. */
export interface LibraryFailure {
  ok: false;
  status: ContentfulStatusCode;
  message: string;
  /** Validation details formatted by `z.treeifyError`. */
  details?: ValidationDetails;
  /** Machine-readable error code handled by clients (e.g., `limit_exceeded`). */
  code?: string;
  /** For `restore_requires`: trash entry IDs that must be restored first. */
  requires?: string[];
}

/** Discriminated RPC return type for library Durable Object methods. */
export type LibraryResult<T> = { ok: true; data: T } | LibraryFailure;

export function ok<T>(data: T): {
  ok: true;
  data: T;
} {
  return {
    ok: true,
    data,
  };
}

export function fail(
  status: ContentfulStatusCode,
  message: string,
  details?: ValidationDetails,
): LibraryFailure {
  return details === undefined
    ? { ok: false, status, message }
    : { ok: false, status, message, details };
}

/** Returns a 409 `limit_exceeded` failure for library quota ceilings (see `LIMITS`). */
export function limitExceeded(message: string): LibraryFailure {
  return {
    ok: false,
    status: 409,
    message,
    code: LIMIT_EXCEEDED,
  };
}

/** Returns a 409 `edit_conflict` failure for an edit of something that was saved elsewhere since. */
export function editConflict(message: string): LibraryFailure {
  return {
    ok: false,
    status: 409,
    message,
    code: EDIT_CONFLICT,
  };
}

/** Returns a 503 `query_unavailable` failure when sandbox tables could not sync with the library. */
export function queryUnavailable(): LibraryFailure {
  return {
    ok: false,
    status: 503,
    message:
      "The query did not run: its tables could not be brought up to date with the library. Changing the query does not help. Try again later.",
    code: "query_unavailable",
  };
}

/** Serializes a `LibraryFailure` into a JSON HTTP error response matching `jsonError`. */
export function failureResponse(failure: LibraryFailure): Response {
  return Response.json(
    {
      error: {
        message: failure.message,
        status: failure.status,
        ...(failure.details === undefined ? {} : { details: failure.details }),
        ...(failure.code === undefined ? {} : { code: failure.code }),
        ...(failure.requires === undefined ? {} : { requires: failure.requires }),
      },
    },
    {
      status: failure.status,
    },
  );
}

/** Serializes a `LibraryResult` into `{ ok: true, data }` or an error response. */
export function resultResponse(
  result: { ok: true; data: unknown } | LibraryFailure,
  status: ContentfulStatusCode = 200,
): Response {
  if (!result.ok) {
    return failureResponse(result);
  }
  return Response.json(
    {
      ok: true,
      data: result.data,
    },
    {
      status,
    },
  );
}
