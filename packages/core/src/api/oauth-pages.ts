/*
 * The pages of the website that a sign-in with an app ends on when it does not end in the app.
 *
 * Anyone can write a link to them, so they never show words from their address: a problem is one of
 * the codes below, and the rest of what helps a report is shown only in the form it always has.
 */

/** Why an app's authorization request is not answered, in the words of a report. */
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
} as const;

export type AuthorizationProblem = keyof typeof PROBLEMS;

export interface AuthorizationFailure {
  problem: AuthorizationProblem;
  /** The HTTP status that the metadata document answered with. */
  status?: number | undefined;
  /** The client's host, or its ID when it is one of Streamist's own. */
  client?: string | undefined;
  /** The host the request wanted the person sent back to. */
  redirect?: string | undefined;
  /** Finds the request in the server's logs. */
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

/** Whether the same request may succeed a little later. */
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

/** The page that says why an app cannot be connected. */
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

/** Reads what `authorizationFailurePath` wrote, leaving out whatever it would not have written. */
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

/** How a sign-in ended that an app received on a loopback address. */
export const SIGN_IN_RESULTS = ["connected", "declined", "failed"] as const;

export type SignInResult = (typeof SIGN_IN_RESULTS)[number];

/**
 * The page an app sends the browser to once it has its tokens, or knows that it gets none. Servers
 * before 0.8 lack it, so an app asks for it first. The Windows app writes the same path in Rust.
 */
export function signInResultPath(result: SignInResult): string {
  return `/oauth/done?result=${result}`;
}
