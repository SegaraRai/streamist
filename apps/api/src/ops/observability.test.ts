import { describe, expect, it, vi } from "vite-plus/test";

import { randomToken } from "../utils.ts";
import {
  operationContext,
  operationHeaders,
  recordOperation,
  requestOperation,
  shouldLogCompletedRequest,
  structuredLog,
} from "./observability.ts";

describe("operation observability", () => {
  it("preserves a safe caller correlation identifier", () => {
    const context = operationContext(
      new Request("https://example.test", {
        headers: { "x-correlation-id": "upload:019fb612/part-1" },
      }),
      100,
    );
    expect(context).toEqual({ correlationId: "upload:019fb612/part-1", startedAt: 100 });
    expect(operationHeaders(context).get("x-correlation-id")).toBe(context.correlationId);
  });

  it("replaces unsafe identifiers without logging their contents", () => {
    vi.stubGlobal("crypto", { randomUUID: () => "019fb612-839d-7704-b54e-e95567e5380e" });
    const context = operationContext(
      new Request("https://example.test", {
        headers: { "x-correlation-id": "unsafe token value" },
      }),
    );
    expect(context.correlationId).toBe("019fb612-839d-7704-b54e-e95567e5380e");
    vi.unstubAllGlobals();
  });

  it("emits machine-readable bounded operation fields", () => {
    const log = JSON.parse(
      recordOperation(
        { correlationId: "019fb612-839d-7704-b54e-e95567e5380e", startedAt: 10 },
        "request.completed",
        { operation: "snapshot", outcome: "success", userId: undefined },
        25,
      ),
    ) as Record<string, unknown>;
    expect(log).toMatchObject({
      level: "info",
      event: "request.completed",
      correlationId: "019fb612-839d-7704-b54e-e95567e5380e",
      durationMs: 15,
      operation: "snapshot",
      outcome: "success",
    });
    expect(log).not.toHaveProperty("userId");
  });

  it("redacts tokens from the path and query in the logged operation name", () => {
    const operation = (method: string, path: string) =>
      requestOperation(new Request(`https://example.test${path}`, { method }));
    const token = randomToken();
    expect(operation("GET", `/api/media/archives/${token}`)).toBe(
      "GET /api/media/archives/[redacted]",
    );
    expect(operation("POST", `/oauth/request/${token}/decision`)).toBe(
      "POST /oauth/request/[redacted]/decision",
    );
    expect(operation("GET", `/api/playback/connect?ticket=${token}`)).toBe(
      "GET /api/playback/connect",
    );
    const track = "/api/library/tracks/019fb612-839d-7704-b54e-e95567e5380e/details";
    expect(operation("GET", track)).toBe(`GET ${track}`);
  });

  it("never serializes undefined fields", () => {
    expect(structuredLog("warn", "job.retry", { jobId: undefined })).not.toContain("jobId");
  });

  it("samples successful media requests while retaining errors and API requests", () => {
    const sampled = Array.from({ length: 1_000 }, (_, index) =>
      shouldLogCompletedRequest("/media/audio/example", 200, `correlation-${index}`),
    ).filter(Boolean);
    expect(sampled.length).toBeGreaterThan(0);
    expect(sampled.length).toBeLessThan(50);
    expect(shouldLogCompletedRequest("/media/audio/example", 500, "correlation-error")).toBe(true);
    expect(shouldLogCompletedRequest("/api/bootstrap", 200, "correlation-api")).toBe(true);
  });
});
