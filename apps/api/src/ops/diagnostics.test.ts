import { describe, expect, it } from "vite-plus/test";

import { diagnosticError, sanitizeDiagnosticMessage } from "./diagnostics.ts";

describe("job diagnostics sanitization", () => {
  it("keeps useful context without exposing signed URL credentials", () => {
    const message = sanitizeDiagnosticMessage(
      "upload failed for https://r2.example.test/output.ogg?X-Amz-Credential=user&X-Amz-Signature=secret",
    );
    expect(message).toContain("https://r2.example.test/output.ogg");
    expect(message).toContain("[query redacted]");
    expect(message).not.toContain("Credential=user");
    expect(message).not.toContain("Signature=secret");
  });

  it("normalizes unknown errors and sanitizes Error messages", () => {
    expect(diagnosticError(new TypeError("failed at https://example.test/a?token=secret"))).toEqual(
      {
        errorCode: "TypeError",
        errorMessage: "failed at https://example.test/a[query redacted]",
      },
    );
    expect(diagnosticError("container unavailable")).toEqual({
      errorCode: "unknown_error",
      errorMessage: "container unavailable",
    });
  });
});
