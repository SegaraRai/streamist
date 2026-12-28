const correlationPattern = /^[\w.:/-]{8,128}$/u;

export interface OperationContext {
  correlationId: string;
  startedAt: number;
}

export function operationContext(request: Request, now = Date.now()): OperationContext {
  const requested = request.headers.get("x-correlation-id")?.trim();
  return {
    correlationId:
      requested && correlationPattern.test(requested) ? requested : crypto.randomUUID(),
    startedAt: now,
  };
}

export function operationHeaders(context: OperationContext): Headers {
  return new Headers({ "x-correlation-id": context.correlationId });
}

/**
 * The `operation` to log for a request: its method and path, without the tokens that some paths
 * carry. `randomToken` returns at least 43 characters; no ID in a path is that long.
 */
export function requestOperation(request: Request): string {
  const path = new URL(request.url).pathname.replace(/[A-Za-z0-9_-]{43,}/gu, "[redacted]");
  return `${request.method} ${path}`;
}

export interface LogFields {
  correlationId?: string | undefined;
  userId?: string | undefined;
  jobId?: string | undefined;
  itemId?: string | undefined;
  operation?: string | undefined;
  outcome?: string | undefined;
  durationMs?: number | undefined;
  errorCode?: string | undefined;
  errorMessage?: string | undefined;
  [key: string]: boolean | number | string | undefined;
}

export function structuredLog(
  level: "debug" | "info" | "warn" | "error",
  event: string,
  fields: LogFields = {},
): string {
  return JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    event,
    ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)),
  });
}

export function recordOperation(
  context: OperationContext,
  event: string,
  fields: LogFields = {},
  now = Date.now(),
): string {
  return structuredLog("info", event, {
    correlationId: context.correlationId,
    durationMs: Math.max(0, now - context.startedAt),
    ...fields,
  });
}

export function shouldLogCompletedRequest(
  path: string,
  status: number,
  correlationId: string,
): boolean {
  if (!path.startsWith("/media/") || status >= 400) {
    return true;
  }
  let hash = 0;
  for (const character of correlationId) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  }
  return hash % 100 === 0;
}
