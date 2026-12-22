import { form, query } from "$app/server";
import { z } from "zod";

import { pageRequest } from "#lib/server/page-api.ts";

import { AuthorizationRequestSchema, type AuthorizationRequest } from "./authorization-request.ts";

/**
 * What the app that opened the consent page asks for, or the status that refused to say; 0 when
 * there was no answer to read.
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
 * Where to send the person back to, or the status that refused the answer (0 when there was none)
 * with what they had chosen, so that a page rendered again without scripts keeps it.
 *
 * The page links to `redirectTo` instead of the form redirecting there: browsers apply the
 * `form-action` policy to such a redirect, and an app's loopback or custom-scheme address is not
 * one the policy can list.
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

/** Connects the app with the chosen permissions. */
export const connectApp = form(
  z.object({
    request: z.string().min(1),
    // Checkboxes send nothing when none is checked. The API must still hear that nothing was
    // chosen: without a list it grants the suggested permissions.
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

/** Tells the app that the person does not want to connect it. */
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
