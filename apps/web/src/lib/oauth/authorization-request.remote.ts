import { form, query } from "$app/server";
import { z } from "zod";

import { pageRequest } from "#lib/server/page-api.ts";

import { AuthorizationRequestSchema, type AuthorizationRequest } from "./authorization-request.ts";

/**
 * Fetches OAuth authorization request details for the consent page, or returns the HTTP error
 * status (0 on network or parse failure).
 */
export const getAuthorizationRequest = query(
  z.string(),
  async (
    token,
  ): Promise<
    | {
        details: AuthorizationRequest;
        status: 200;
      }
    | {
        details: null;
        status: number;
      }
  > => {
    try {
      const response = await pageRequest(`/oauth/request/${encodeURIComponent(token)}`);
      if (!response?.ok) {
        return { details: null, status: response?.status ?? 0 };
      }
      const body = z
        .object({
          data: AuthorizationRequestSchema,
        })
        .parse(await response.json());
      return {
        details: body.data,
        status: 200,
      };
    } catch {
      return {
        details: null,
        status: 0,
      };
    }
  },
);

/**
 * Result of submitting an OAuth consent decision: either a redirect URL, or an error status (0 on
 * network/parse failure) along with the user's selected scopes and device name so no-JS form
 * re-renders preserve them.
 *
 * The page renders a link to `redirectTo` instead of redirecting from the form action, because
 * browsers enforce CSP `form-action` on form redirects and cannot whitelist arbitrary loopback or
 * custom-scheme client redirect URIs.
 */
export type AuthorizationAnswer =
  | {
      redirectTo: string;
    }
  | {
      redirectTo: null;
      status: number;
      scopes: string[];
      name: string;
    };

async function decide(
  token: string,
  decision: {
    accept: boolean;
    scopes: string[];
    name: string;
  },
): Promise<AuthorizationAnswer> {
  const { accept, scopes, name } = decision;
  let status = 0;
  try {
    const response = await pageRequest(`/oauth/request/${encodeURIComponent(token)}/decision`, {
      accept,
      scopes,
      name: name.trim() || null,
    });
    status = response?.status ?? 0;
    if (response?.ok) {
      const { data } = z
        .object({
          data: z.object({
            redirectTo: z.string(),
          }),
        })
        .parse(await response.json());
      return {
        redirectTo: data.redirectTo,
      };
    }
  } catch {
    // Reported as a failure below.
  }
  return {
    redirectTo: null,
    status,
    scopes,
    name,
  };
}

/** Approves the OAuth request with the selected scopes and device name. */
export const connectApp = form(
  z.object({
    request: z.string().min(1),
    // Unchecked checkboxes omit the field; default to [] so the API does not fall back to suggested scopes.
    scopes: z.array(z.string()).default([]),
    name: z.string().default(""),
  }),
  ({ request, scopes, name }) =>
    decide(request, {
      accept: true,
      scopes,
      name,
    }),
);

/** Denies the OAuth authorization request. */
export const refuseApp = form(
  z.object({
    request: z.string().min(1),
  }),
  ({ request }) =>
    decide(request, {
      accept: false,
      scopes: [],
      name: "",
    }),
);
