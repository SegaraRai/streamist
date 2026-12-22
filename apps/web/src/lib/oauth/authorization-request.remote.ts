import { query } from "$app/server";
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
