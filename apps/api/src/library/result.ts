import { LIMIT_EXCEEDED } from "@streamist/core/limits";
import type { ContentfulStatusCode } from "hono/utils/http-status";

/** `z.treeifyError` output, typed so that it can cross RPC. */
export interface ValidationDetails {
  errors: string[];
  properties?: Record<string, ValidationDetails>;
  items?: (ValidationDetails | undefined)[];
}

/** Why the library refused a call, as the HTTP status and message a route answers with. */
export interface LibraryFailure {
  ok: false;
  status: ContentfulStatusCode;
  message: string;
  /** Validation issues, as `z.treeifyError` reports them. */
  details?: ValidationDetails;
  /** Names a refusal a client acts on, such as `limit_exceeded`. */
  code?: string;
  /** For `restore_requires`: the deletions in the trash to restore first. */
  requires?: string[];
}

/** What a library method returns: its data, or why it refused. RPC carries both as plain values. */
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

/** A refusal by one of the library's ceilings (see `LIMITS`). */
export function limitExceeded(message: string): LibraryFailure {
  return {
    ok: false,
    status: 409,
    message,
    code: LIMIT_EXCEEDED,
  };
}

/** A query whose tables could not be brought up to date: no change to the query helps. */
export function queryUnavailable(): LibraryFailure {
  return {
    ok: false,
    status: 503,
    message:
      "The query did not run: its tables could not be brought up to date with the library. Changing the query does not help. Try again later.",
    code: "query_unavailable",
  };
}

/** The HTTP answer for a refusal, shaped as `jsonError` shapes every API error. */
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

/** The HTTP answer for a result: `{ ok: true, data }`, or the refusal. */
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
