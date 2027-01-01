/*
 * Web landing pages for app sign-in flows that terminate in the browser.
 *
 * Because anyone can craft URLs to these pages, free-form query text is never rendered:
 * error codes must match the enum below and diagnostic fields must match strict formats.
 */

/** Outcome of a loopback OAuth sign-in flow. */
export const SIGN_IN_RESULTS = ["connected", "declined", "failed"] as const;

export type SignInResult = (typeof SIGN_IN_RESULTS)[number];

/** Human-readable descriptions for each OAuth authorization failure code. */
const PROBLEMS = {
  unknown_client: "The client ID is not known, nor the URL of a metadata document",
  redirect_uri: "The client did not register the redirect URI",
  rate_limited: "Too many requests",
  metadata_unreachable: "The client's metadata document could not be fetched",
  metadata_status: "The client's metadata document answered with an error",
  metadata_too_large: "The client's metadata document is larger than 5 KB",
  metadata_not_json: "The client's metadata document is not a JSON object",
  metadata_client_id: "The client_id in the metadata document does not match its URL",
  metadata_secret: "The client's metadata document contains a client secret",
  metadata_keys: "The client's metadata document contains both jwks and jwks_uri",
  metadata_auth_method: "The client must support the token endpoint authentication method none",
  metadata_grant_type: "The client must use the authorization code grant",
  metadata_response_type: "The client must use the code response type",
  metadata_redirect_uris:
    "The client's metadata document registers no HTTPS or loopback redirect URI",
  invalid_request: "The client must send response_type=code, state and a PKCE S256 challenge",
  invalid_target: "The client must request exactly this server's MCP endpoint as the resource",
  invalid_scope: "The client requested an unknown scope",
} as const;

export type AuthorizationProblem = keyof typeof PROBLEMS;

export interface AuthorizationFailure {
  problem: AuthorizationProblem;
  /** HTTP status returned when fetching the client metadata document. */
  status?: number | undefined;
  /** Client hostname, or client ID for built-in Streamist clients. */
  client?: string | undefined;
  /** Hostname of the requested redirect URI. */
  redirect?: string | undefined;
  /** Server request correlation ID for log lookup. */
  request?: string | undefined;
}

const forms = {
  status: /^[1-5]\d{2}$/u,
  client: /^(?=.{1,253}(?::|$))[a-z\d-]+(?:\.[a-z\d-]+)*(?::\d{1,5})?$/u,
  redirect: /^(?=.{1,253}(?::|$))[a-z\d-]+(?:\.[a-z\d-]+)*(?::\d{1,5})?$/u,
  request: /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u,
} as const;

export function describeAuthorizationProblem({
  problem,
  status,
}: Pick<AuthorizationFailure, "problem" | "status">): string {
  return status === undefined ? PROBLEMS[problem] : `${PROBLEMS[problem]} (HTTP ${String(status)})`;
}

/** Returns true if the failure is transient and retrying the same request may succeed. */
export function authorizationMaySucceedLater({
  problem,
  status = 0,
}: Pick<AuthorizationFailure, "problem" | "status">): boolean {
  return (
    problem === "rate_limited" ||
    problem === "metadata_unreachable" ||
    (problem === "metadata_status" && (status === 429 || status >= 500))
  );
}

/** Builds the `/oauth/error` path with validated diagnostic query parameters. */
export function authorizationFailurePath(failure: AuthorizationFailure): string {
  const query = new URLSearchParams({ problem: failure.problem });
  for (const [name, form] of Object.entries(forms)) {
    const value = String(failure[name as keyof typeof forms] ?? "");
    if (form.test(value)) {
      query.set(name, value);
    }
  }
  return `/oauth/error?${query.toString()}`;
}

/** Parses validated failure parameters produced by `authorizationFailurePath`, ignoring invalid fields. */
export function readAuthorizationFailure(
  query: Pick<URLSearchParams, "get">,
): AuthorizationFailure | null {
  const problem = query.get("problem") ?? "";
  if (!Object.hasOwn(PROBLEMS, problem)) {
    return null;
  }
  const read = (name: keyof typeof forms) => {
    const value = query.get(name) ?? "";
    return forms[name].test(value) ? value : undefined;
  };
  const status = read("status");
  return {
    problem: problem as AuthorizationProblem,
    status: status === undefined ? undefined : Number(status),
    client: read("client"),
    redirect: read("redirect"),
    request: read("request"),
  };
}

/**
 * Builds the `/oauth/done` path that an app redirects the browser to after sign-in completes.
 * The Windows app constructs the same path in Rust.
 */
export function signInResultPath(result: SignInResult): string {
  return `/oauth/done?result=${result}`;
}
