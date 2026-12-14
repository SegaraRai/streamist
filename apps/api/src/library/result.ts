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
}

/** What a library method returns: its data, or why it refused. RPC carries both as plain values. */
export type LibraryResult<T> = { ok: true; data: T } | LibraryFailure;

export function ok<T>(data: T): { ok: true; data: T } {
  return { ok: true, data };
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

/** The HTTP answer for a refusal, shaped as `jsonError` shapes every API error. */
export function failureResponse(failure: LibraryFailure): Response {
  return Response.json(
    {
      error: {
        message: failure.message,
        status: failure.status,
        ...(failure.details === undefined ? {} : { details: failure.details }),
      },
    },
    { status: failure.status },
  );
}

/** The HTTP answer for a result: `{ ok: true, data }`, or the refusal. */
export function resultResponse(
  result: { ok: true; data: unknown } | LibraryFailure,
  status: ContentfulStatusCode = 200,
): Response {
  return result.ok
    ? Response.json({ ok: true, data: result.data }, { status })
    : failureResponse(result);
}
