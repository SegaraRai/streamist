const urlPattern = /https?:\/\/[^\s"'<>]+/giu;
const credentialPattern = /((?:x-amz-signature|x-amz-credential|x-amz-security-token)=)[^&\s]+/giu;

export function sanitizeDiagnosticMessage(message: string): string {
  return message
    .replace(urlPattern, (candidate) => {
      try {
        const url = new URL(candidate);
        const hadSensitiveSuffix = Boolean(url.search || url.hash);
        url.search = "";
        url.hash = "";
        return `${url.toString()}${hadSensitiveSuffix ? "[query redacted]" : ""}`;
      } catch {
        return "[URL redacted]";
      }
    })
    .replace(credentialPattern, "$1[redacted]");
}

export function diagnosticError(error: unknown): { errorCode: string; errorMessage: string } {
  const message =
    error instanceof Error ? error.message : typeof error === "string" ? error : "Unknown error";
  return {
    errorCode: error instanceof Error ? error.name : "unknown_error",
    errorMessage: sanitizeDiagnosticMessage(message),
  };
}
